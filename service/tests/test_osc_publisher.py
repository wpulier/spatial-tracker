"""Unit & integration tests for Phase 4 Split-Namespace OSC Publisher & Canonical Signal Parity."""
from __future__ import annotations

import http.client
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest

SERVICE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_DIR.parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from router.osc_publisher import (
    CANONICAL_RAW_SIGNAL_KEYS,
    OSC_BUS_NAMESPACE,
    OSC_RAW_NAMESPACE,
    OscPublisher,
    extract_raw_signals_from_frame,
)
from router.vmc_bridge import parse_osc_packet
from server import create_server


class TestOscPublisherAndParity(unittest.TestCase):
    def test_canonical_signal_manifest_parity(self) -> None:
        manifest_path = REPO_ROOT / "manifest" / "canonical-signals.json"
        spec = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(spec["rawNamespace"], OSC_RAW_NAMESPACE)
        self.assertEqual(spec["busNamespace"], OSC_BUS_NAMESPACE)
        self.assertEqual(list(CANONICAL_RAW_SIGNAL_KEYS), [c["key"] for c in spec["rawChannels"]])

    def test_extract_raw_signals_matches_canonical_schema(self) -> None:
        lms = [{"x": 0.5, "y": 0.5, "z": 0.0} for _ in range(25)]
        lms[0] = {"x": 0.5, "y": 0.2, "z": -0.1}
        lms[11] = {"x": 0.4, "y": 0.4, "z": 0.0}
        lms[12] = {"x": 0.6, "y": 0.4, "z": 0.0}
        lms[23] = {"x": 0.44, "y": 0.7, "z": 0.0}
        lms[24] = {"x": 0.56, "y": 0.7, "z": 0.0}
        hand_lms_l = [{"x": 0.25, "y": 0.35, "z": -0.05} for _ in range(21)]
        hand_lms_r = [{"x": 0.75, "y": 0.45, "z": 0.02} for _ in range(21)]
        frame = {
            "hands": [
                {
                    "handedness": "Left",
                    "landmarks": hand_lms_l,
                    "indexTip": {"x": 0.25, "y": 0.35},
                    "pinchRatio": 0.18,
                    "palmFacing": 0.9,
                },
                {
                    "handedness": "Right",
                    "landmarks": hand_lms_r,
                    "indexTip": {"x": 0.75, "y": 0.45},
                    "pinchRatio": 0.88,
                    "palmFacing": -0.4,
                },
            ],
            "pose": {"landmarks": lms},
            "face": {
                "yawDeg": 12.5,
                "pitchDeg": -4.2,
                "rollDeg": 1.5,
                "blendshapes": {"jawOpen": 0.65},
            },
            "depth": {"subjectDepthNorm": 0.62, "subjectDepthM": 1.45},
            "optics": {"kelvin": 5200, "sharpness": 0.88},
            "audio": {"rmsDb": -24.5, "vadProb": 0.91},
            "biometrics": {"breathingRpm": 14.2, "bpm": 72.0},
            "motionFlow": {"magnitude": 0.31, "meanVx": 0.04, "meanVy": -0.02, "divergence": 0.11, "curl": -0.08},
            "timing": {"sourceFrameId": 42},
        }
        sigs = extract_raw_signals_from_frame(frame)
        for key in CANONICAL_RAW_SIGNAL_KEYS:
            self.assertIn(key, sigs)
        self.assertAlmostEqual(sigs["face.bs.jawOpen"], 0.65, places=4)
        self.assertAlmostEqual(sigs["pose.hipCenter.x"], 0.5, places=4)

    def test_udp_bundle_split_namespaces_rate_limit_and_prefix_filter(self) -> None:
        rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        rx.bind(("127.0.0.1", 0))
        rx.settimeout(2.0)
        rx_port = rx.getsockname()[1]
        pub = OscPublisher(enabled=True, host="127.0.0.1", port=rx_port, max_hz=10.0)
        try:
            frame = {
                "depth": {"subjectDepthNorm": 0.72},
                "timing": {"sourceFrameId": 7},
            }
            sent1 = pub.publish_raw_frame(frame, now_mono=10.0)
            self.assertEqual(sent1, 2)
            # Within 100ms window @ 10Hz -> rate-limited to 0
            sent_rate_limited = pub.publish_raw_frame(frame, now_mono=10.02)
            self.assertEqual(sent_rate_limited, 0)

            pkt, _ = rx.recvfrom(65535)
            decoded = dict((addr, args[0]) for addr, args in parse_osc_packet(pkt))
            self.assertAlmostEqual(decoded["/st/raw/depth.subjectNorm"], 0.72, places=3)
            self.assertAlmostEqual(decoded["/st/raw/timing.sourceFrameId"], 7.0, places=3)

            # Client-pushed /st/bus/* channels
            bus_sent = pub.publish_bus_channels({"controls.pinchStrength": 0.91, "custom.filtered": 0.42})
            self.assertEqual(bus_sent, 2)
            pkt2, _ = rx.recvfrom(65535)
            decoded2 = dict((addr, args[0]) for addr, args in parse_osc_packet(pkt2))
            self.assertAlmostEqual(decoded2["/st/bus/controls.pinchStrength"], 0.91, places=3)
            self.assertAlmostEqual(decoded2["/st/bus/custom.filtered"], 0.42, places=3)

            # Prefix filter
            pub.configure({"prefixes": ["controls."]})
            bus_sent2 = pub.publish_bus_channels({"controls.pinchStrength": 0.5, "other.val": 1.0})
            self.assertEqual(bus_sent2, 1)
            pkt3, _ = rx.recvfrom(65535)
            decoded3 = dict((addr, args[0]) for addr, args in parse_osc_packet(pkt3))
            self.assertEqual(list(decoded3.keys()), ["/st/bus/controls.pinchStrength"])
        finally:
            pub.close()
            rx.close()

    def test_http_osc_endpoints_and_control_event_broadcast(self) -> None:
        rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        rx.bind(("127.0.0.1", 0))
        rx.settimeout(2.0)
        rx_port = rx.getsockname()[1]

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            server, _ingest, router, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                enable_srt=False,
                enable_ws=False,
                enable_vmc=False,
                profiles_path=td_path / "profiles.json",
                projects_path=td_path / "projects.json",
                phone_state_path=td_path / "phone.json",
                log_dir=td_path / "logs",
            )
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            control_events: list[dict] = []
            router.add_control_listener(lambda raw: control_events.append(json.loads(raw)))
            try:
                # 1) GET /api/osc default disabled
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                conn.request("GET", "/api/osc")
                resp = conn.getresponse()
                data = json.loads(resp.read().decode("utf-8"))
                conn.close()
                self.assertEqual(resp.status, 200)
                self.assertFalse(data["enabled"])

                # 2) POST /api/osc enable -> broadcasts osc_updated control event
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                body = json.dumps({"enabled": True, "host": "127.0.0.1", "port": rx_port, "maxHz": 60})
                conn.request("POST", "/api/osc", body=body, headers={"Content-Type": "application/json"})
                resp = conn.getresponse()
                cfg = json.loads(resp.read().decode("utf-8"))
                conn.close()
                self.assertEqual(resp.status, 200)
                self.assertTrue(cfg["enabled"])
                self.assertEqual(cfg["port"], rx_port)
                self.assertTrue(any(ev.get("type") == "osc_updated" for ev in control_events))

                # 3) POST /api/osc/publish relays /st/bus/* over UDP
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                pub_body = json.dumps({"channels": {"controls.pointer.x": 0.33}})
                conn.request("POST", "/api/osc/publish", body=pub_body, headers={"Content-Type": "application/json"})
                resp = conn.getresponse()
                pub_res = json.loads(resp.read().decode("utf-8"))
                conn.close()
                self.assertEqual(resp.status, 200)
                self.assertEqual(pub_res["sent"], 1)

                pkt, _ = rx.recvfrom(65535)
                decoded = dict((addr, args[0]) for addr, args in parse_osc_packet(pkt))
                self.assertAlmostEqual(decoded["/st/bus/controls.pointer.x"], 0.33, places=3)

                # 4) /api/health advertises osc status block
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                conn.request("GET", "/api/health")
                resp = conn.getresponse()
                health = json.loads(resp.read().decode("utf-8"))
                conn.close()
                self.assertIn("osc", health)
                self.assertTrue(health["osc"]["enabled"])
            finally:
                server.shutdown()
                server.server_close()
                shutdown()
                rx.close()


if __name__ == "__main__":
    unittest.main()
