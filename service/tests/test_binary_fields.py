"""Unit tests for Phase 2a Binary GPU Field Plane (`STFD/1`), subscription masks & mixed-client WS."""
from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.request

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from router.field_codec import (
    STFD_MIME,
    StfdCodecError,
    pack_stfd_packet,
    strip_dense_base64,
    unpack_stfd_packet,
)
from router.engine_router import PerceptionRouter
from router.ws_transport import WsTransport
from server import create_server


class TestBinaryFieldsCodecAndTransport(unittest.TestCase):
    def test_stfd_pack_unpack_alignment_and_patch(self) -> None:
        normals = bytes(range(9))  # odd byte length to exercise 8-byte alignment
        depth_u16 = struct.pack("<4H", 0, 1024, 32768, 65535)
        alpha_r8 = bytes([0, 64, 192, 255])

        packet = pack_stfd_packet(
            [
                ({"kind": "normals", "width": 3, "height": 1, "format": "rgb8"}, normals),
                ({"kind": "depth", "width": 2, "height": 2, "format": "r16u", "meta": {"mode": "metric"}}, depth_u16),
                ({"kind": "segAlpha", "width": 2, "height": 2, "format": "r8"}, alpha_r8),
            ],
            frame_seq=19,
            source_frame_id=101,
            capture_ts_ms=5555.25,
            patch={"ok": True, "activeEngines": {"depth": "backend:da2-metric-indoor"}},
        )
        header, planes = unpack_stfd_packet(packet)
        self.assertEqual(header["v"], 1)
        self.assertEqual(header["frameSeq"], 19)
        self.assertEqual(header["sourceFrameId"], 101)
        self.assertAlmostEqual(header["captureTsMs"], 5555.25, places=2)
        self.assertEqual(header["patch"]["ok"], True)
        self.assertEqual(len(planes), 3)
        for desc, _raw in planes:
            self.assertEqual(desc["offset"] % 8, 0)
        self.assertEqual(planes[0][1], normals)
        self.assertEqual(planes[1][1], depth_u16)
        self.assertEqual(planes[2][1], alpha_r8)

        with self.assertRaises(StfdCodecError):
            unpack_stfd_packet(b"BAD!00000000")

    def test_strip_dense_base64_preserves_original_frame(self) -> None:
        frame = {
            "frameSeq": 5,
            "depth": {"width": 96, "height": 54, "gridBase64": "AAAA", "subjectDepthNorm": 0.6},
            "normals": {"width": 96, "height": 54, "rgbBase64": "BBBB"},
            "segmentation": {
                "width": 128,
                "height": 72,
                "gridBase64": "CCCC",
                "foregroundRgbBase64": "DDDD",
                "coverage": 0.35,
            },
        }
        lean = strip_dense_base64(frame)
        self.assertNotIn("gridBase64", lean["depth"])
        self.assertEqual(lean["depth"]["subjectDepthNorm"], 0.6)
        self.assertNotIn("rgbBase64", lean["normals"])
        self.assertNotIn("gridBase64", lean["segmentation"])
        self.assertNotIn("foregroundRgbBase64", lean["segmentation"])
        self.assertEqual(lean["segmentation"]["coverage"], 0.35)
        # Original frame untouched
        self.assertEqual(frame["depth"]["gridBase64"], "AAAA")
        self.assertEqual(frame["segmentation"]["foregroundRgbBase64"], "DDDD")

    def test_infer_bin_accept_stfd_and_ws_fields_subscription_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            server, _ingest, router, shutdown = create_server(
                host="127.0.0.1",
                port=0,
                ws_port=0,
                enable_srt=False,
                enable_ws=True,
                enable_vmc=False,
                phone_state_path=p / "phone.json",
                profiles_path=p / "profiles.json",
                projects_path=p / "projects.json",
                worker_mode="inproc",
                log_dir=p / "logs",
            )
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                # 1. /api/health advertises STFD/1 fields channel
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5) as r:
                    health = json.loads(r.read().decode("utf-8"))
                ws_port = health.get("wsPort")
                if ws_port:
                    self.assertEqual(health.get("fieldsWsChannel"), "fields")
                    self.assertEqual(health.get("binaryFieldsProtocol"), "STFD/1")

                # 2. POST /api/infer-bin with Accept: application/x-stfd returns STFD binary packet
                tiny_jpg = base64.b64decode(
                    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////"
                    "//////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAA"
                    "AAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
                )
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/infer-bin",
                    data=tiny_jpg,
                    headers={
                        "Content-Type": "image/jpeg",
                        "Accept": STFD_MIME,
                        "X-SpatialTracker": "control",
                        "X-Spatial-Params": json.dumps(
                            {
                                "tasks": ["preprocess"],
                                "sourceFrameId": 88,
                                "captureTsMs": 2000.0,
                                "fieldProfile": "gpu-hq",
                            }
                        ),
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertIn(STFD_MIME, resp.headers.get("Content-Type", ""))
                    raw = resp.read()
                hdr, _planes = unpack_stfd_packet(raw)
                self.assertEqual(hdr["sourceFrameId"], 88)
                self.assertTrue(hdr["patch"]["ok"])

                # 3. WS mixed-client subscription + binary ?channel=fields delivery
                if ws_port:
                    import websockets

                    async def _run_ws() -> None:
                        ws_base = f"ws://127.0.0.1:{ws_port}"
                        self.assertEqual(router.get_active_field_profile(), "legacy")
                        async with (
                            websockets.connect(f"{ws_base}/?channel=frames") as ws_legacy,
                            websockets.connect(f"{ws_base}/?channel=frames+fields") as ws_gpu,
                        ):
                            await ws_gpu.send(
                                json.dumps(
                                    {
                                        "type": "subscribe",
                                        "omitLegacyBase64": True,
                                        "fields": {"depth": "256x144:r16u"},
                                    }
                                )
                            )
                            ack = json.loads(await asyncio.wait_for(ws_gpu.recv(), timeout=3.0))
                            self.assertEqual(ack.get("type"), "subscribed")
                            self.assertEqual(router.get_active_field_profile(), "gpu-hq")

                            fake_depth_bytes = struct.pack("<4H", 100, 200, 300, 400)
                            router.ingest_external_frame(
                                {
                                    "depth": {
                                        "width": 2,
                                        "height": 2,
                                        "gridBase64": "AAAA",
                                        "mode": "relative",
                                        "subjectDepthNorm": 0.5,
                                    },
                                    "timing": {
                                        "sourceFrameId": 99,
                                        "captureTsMs": 1234.0,
                                        "videoFrameIndexed": True,
                                    },
                                },
                                binary_planes=[
                                    (
                                        {"kind": "depth", "width": 2, "height": 2, "format": "r16u"},
                                        fake_depth_bytes,
                                    )
                                ],
                            )

                            # Legacy client receives full JSON with gridBase64 intact
                            legacy_msg = json.loads(await asyncio.wait_for(ws_legacy.recv(), timeout=3.0))
                            self.assertEqual(legacy_msg["depth"]["gridBase64"], "AAAA")

                            # GPU client receives BOTH lean JSON (no gridBase64) AND binary STFD packet
                            got_text = None
                            got_bin = None
                            for _ in range(2):
                                item = await asyncio.wait_for(ws_gpu.recv(), timeout=3.0)
                                if isinstance(item, bytes):
                                    got_bin = item
                                else:
                                    got_text = json.loads(item)
                            self.assertIsNotNone(got_text)
                            self.assertNotIn("gridBase64", got_text["depth"])
                            self.assertIsNotNone(got_bin)
                            bh, bplanes = unpack_stfd_packet(got_bin)
                            self.assertEqual(bh["sourceFrameId"], 99)
                            self.assertEqual(bplanes[0][0]["kind"], "depth")
                            self.assertEqual(bplanes[0][1], fake_depth_bytes)

                        # After GPU client disconnects, Hub drops back to legacy demand profile
                        deadline = time.monotonic() + 2.0
                        while time.monotonic() < deadline and router.get_active_field_profile() != "legacy":
                            await asyncio.sleep(0.05)
                        self.assertEqual(router.get_active_field_profile(), "legacy")

                    asyncio.run(_run_ws())
            finally:
                server.shutdown()
                server.server_close()
                shutdown()


if __name__ == "__main__":
    unittest.main()
