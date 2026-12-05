#!/usr/bin/env python3
"""Standalone Spatial Perception Router & Isolated Blackmagic Tracker Server (:8770).

Zero coupling to any downstream application:
- HTTP + SSE Router API: 127.0.0.1:8770 (owner: "tracker")
- Isolated Blackmagic SRT ingest: UDP :9720 (platform "Tracker SRT")
- Isolated Settings XML server: :8772 (/00-Tracker-Mac.xml)
- Full CORS + Chrome Private Network Access (Access-Control-Allow-Private-Network: true)
  + OPTIONS preflight across EVERY endpoint (including /api/video.mjpeg & /api/stream).
- Supports --replace (shuts down only verified owner=="tracker" on --port).
"""
from __future__ import annotations

import argparse
import base64
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import json
import mimetypes
import os
from pathlib import Path
import queue
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse

SERVICE_DIR = Path(__file__).resolve().parent
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

from blackmagic import TrackerBlackmagicIngest, TrackerPhoneError
from camera_room import CameraRoomStore
from datasets.http_api import DatasetHttpApi
from datasets.vault import DatasetVault
from trainer.http_api import TrainerHttpApi
from proposals import ProposalsInbox
from qr import svg as render_qr_svg
from router.engine_router import (
    PerceptionRouter,
    compute_project_defaults_hash,
    resolve_tracker_data_dir,
)
from router.hub_logs import HubLogRing, get_hub_logs, set_hub_logs
from router.field_codec import STFD_MIME, pack_stfd_packet, strip_dense_base64
from router.vmc_bridge import VmcOscBridge
from router.ws_transport import WsTransport
from scripts.fetch_models import download_model, list_models

SERVICE_VERSION = 3
DEFAULT_DATA_DIR = resolve_tracker_data_dir()
DEFAULT_PID_FILE = DEFAULT_DATA_DIR / "tracker-bridge.pid"
DEFAULT_PHONE_STATE_FILE = DEFAULT_DATA_DIR / "tracker-blackmagic-phone.json"


def _probe_runtime_git_identity() -> dict[str, object]:
    """Capture the exact repo commit & dirty state of the running :8770 server at boot."""
    repo_root = SERVICE_DIR.parent
    info: dict[str, object] = {
        "gitCommit": None,
        "gitCommitFull": None,
        "gitBranch": None,
        "gitDirty": None,
        "serviceTreeHash": None,
        "startedAtIso": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    try:
        r_full = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        if r_full.returncode == 0 and r_full.stdout.strip():
            full_sha = r_full.stdout.strip()
            info["gitCommitFull"] = full_sha
            info["gitCommit"] = full_sha[:12]
        r_branch = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        if r_branch.returncode == 0 and r_branch.stdout.strip():
            info["gitBranch"] = r_branch.stdout.strip()
        r_tree = subprocess.run(
            ["git", "rev-parse", "HEAD:service"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        if r_tree.returncode == 0 and r_tree.stdout.strip():
            info["serviceTreeHash"] = r_tree.stdout.strip()[:16]
        r_stat = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        if r_stat.returncode == 0:
            info["gitDirty"] = bool(r_stat.stdout.strip())
    except Exception:
        pass
    return info


RUNTIME_GIT_IDENTITY = _probe_runtime_git_identity()


def resolve_studio_dist_dir(override: Path | None = None) -> Path:
    if override is not None:
        return override
    env_dir = os.environ.get("SPATIAL_TRACKER_STUDIO_DIST", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    standalone = SERVICE_DIR.parent / "studio" / "dist"
    if standalone.is_dir():
        return standalone
    monorepo = SERVICE_DIR.parent.parent / "packages" / "spatial-tracker" / "studio" / "dist"
    if monorepo.is_dir():
        return monorepo
    return standalone


STUDIO_UNBUILT_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Spatial Tracker Studio</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #06080e; color: #f8fafc; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    .card { max-width: 520px; padding: 28px; border-radius: 18px; border: 1px solid rgba(255,255,255,0.12); background: #0b0f18; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0 0 14px; font-size: 13px; color: rgba(255,255,255,0.68); line-height: 1.5; }
    code { display: block; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,0.06); color: #6ee7b7; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Spatial Tracker Studio bundle not built yet</h1>
    <p>The local Spatial Perception Router (<code>:8770</code>) is live, but the static Studio UI bundle has not been compiled yet.</p>
    <code>make studio-build</code>
  </div>
</body>
</html>
"""

LOCAL_ORIGIN = re.compile(
    r"^(?:http://(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?|https://[a-z0-9-]+(?:\.vercel\.app|\.netlify\.app))$"
)
LOOPBACK_ORIGIN = re.compile(
    r"^https?://(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$"
)


def origin_allowed(origin: str) -> bool:
    if not origin:
        return False
    if LOCAL_ORIGIN.match(origin):
        return True
    extra = os.environ.get("SPATIAL_TRACKER_ALLOWED_ORIGINS", "")
    if extra:
        allowed = {item.strip().rstrip("/") for item in extra.split(",") if item.strip()}
        if origin.rstrip("/") in allowed:
            return True
    return False


def control_origin_allowed(origin: str) -> bool:
    """Strict loopback-only origin check for disk/subprocess-mutating Hub control routes."""
    if not origin:
        return False
    if LOOPBACK_ORIGIN.match(origin):
        return True
    extra = os.environ.get("SPATIAL_TRACKER_ALLOWED_ORIGINS", "")
    if extra:
        allowed = {item.strip().rstrip("/") for item in extra.split(",") if item.strip()}
        if origin.rstrip("/") in allowed:
            return True
    return False


def _probe_local_http(host: str, port: int, path: str = "/api/health", timeout: float = 1.0) -> dict | None:
    try:
        conn = http.client.HTTPConnection(host, port, timeout=timeout)
        conn.request("GET", path)
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        if resp.status >= 400:
            return None
        parsed = json.loads(raw.decode("utf-8", "replace"))
        return parsed if isinstance(parsed, dict) else None
    except (OSError, http.client.HTTPException, ValueError):
        return None


def _pid_alive(pid: int) -> bool:
    if pid <= 1 or pid == os.getpid():
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    # On POSIX/macOS, an already-exited unreaped child (zombie 'Z') still answers kill(pid, 0).
    try:
        res = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=0.4,
            check=False,
        )
        stat = (res.stdout or "").strip()
        if not stat or stat.startswith("Z"):
            return False
    except Exception:
        pass
    return True


def _can_bind_tcp(host: str, port: int) -> bool:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((host, port))
            return True
    except OSError:
        return False


def _resolve_existing_pid(pid_file: Path, existing_health: dict | None = None) -> int | None:
    if isinstance(existing_health, dict):
        raw_pid = existing_health.get("pid")
        if isinstance(raw_pid, int) and raw_pid > 1 and raw_pid != os.getpid():
            return raw_pid
    try:
        if pid_file.is_file():
            pid = int(pid_file.read_text(encoding="utf-8").strip())
            if pid > 1 and pid != os.getpid():
                return pid
    except (OSError, ValueError):
        pass
    return None


def _request_tracker_shutdown(
    host: str,
    port: int,
    pid_file: Path,
    *,
    existing_health: dict | None = None,
    timeout_s: float = 4.0,
) -> None:
    old_pid = _resolve_existing_pid(pid_file, existing_health)
    try:
        conn = http.client.HTTPConnection(host, port, timeout=1.0)
        conn.request("POST", "/api/shutdown", body=b"{}", headers={"Content-Type": "application/json"})
        resp = conn.getresponse()
        resp.read()
        conn.close()
    except (OSError, http.client.HTTPException):
        pass

    start_mono = time.monotonic()
    deadline = start_mono + max(1.0, timeout_s)
    sent_term = False
    sent_kill = False
    while time.monotonic() < deadline:
        port_free = _can_bind_tcp(host, port)
        pid_gone = old_pid is None or not _pid_alive(old_pid)
        if port_free and pid_gone:
            return
        elapsed = time.monotonic() - start_mono
        if old_pid is not None and not pid_gone:
            if not sent_term and elapsed >= 1.2:
                sent_term = True
                try:
                    os.kill(old_pid, signal.SIGTERM)
                except OSError:
                    pass
            elif not sent_kill and elapsed >= 2.8:
                sent_kill = True
                try:
                    os.kill(old_pid, signal.SIGKILL)
                except OSError:
                    pass
        time.sleep(0.08)


def build_health_payload(
    ingest: TrackerBlackmagicIngest,
    router: PerceptionRouter,
    port: int,
    vmc: VmcOscBridge | None,
    ws: WsTransport | None,
    resolved_studio_dir: Path,
    hub_logs: HubLogRing | None = None,
) -> dict:
    cad = ingest.cadence()
    active_logs = hub_logs or get_hub_logs()
    return {
        "ok": True,
        "owner": "tracker",
        "version": SERVICE_VERSION,
        "gitCommit": RUNTIME_GIT_IDENTITY["gitCommit"],
        "gitCommitFull": RUNTIME_GIT_IDENTITY["gitCommitFull"],
        "gitBranch": RUNTIME_GIT_IDENTITY["gitBranch"],
        "gitDirty": RUNTIME_GIT_IDENTITY["gitDirty"],
        "serviceTreeHash": RUNTIME_GIT_IDENTITY["serviceTreeHash"],
        "startedAtIso": RUNTIME_GIT_IDENTITY["startedAtIso"],
        "pid": os.getpid(),
        "bootId": ingest.boot_id,
        "port": port,
        "wsPort": ws.bound_port if (ws and ws.active) else None,
        "controlWsChannel": "control" if (ws and ws.active) else None,
        "fieldsWsChannel": "fields" if (ws and ws.active) else None,
        "binaryFieldsProtocol": "STFD/1" if (ws and ws.active) else None,
        "vmcPort": vmc.bound_port if (vmc and vmc.active) else None,
        "srtPort": ingest.srt_port,
        "settingsPort": ingest.active_settings_port or ingest.settings_port,
        "settingsServerReady": ingest.settings_server_ok,
        "capabilities": router.capabilities(),
        "cameraState": "live" if ingest.is_live() else ingest.state,
        "cameraLive": ingest.is_live(),
        "blackmagicActive": ingest.is_control_active(),
        "ffmpegAvailable": ingest._ffmpeg_bin is not None or ingest.ffmpeg_running(),
        "ffmpegRunning": ingest.ffmpeg_running(),
        "frameCount": ingest.latest_seq,
        "captureFrames": ingest.capture_frames,
        "lastFrameAgeSeconds": ingest.last_frame_age_seconds(),
        "fps": cad.get("fps") or ingest.fps,
        "cadence": cad,
        "lastError": ingest.last_error or None,
        "phone": ingest.phone_snapshot(),
        "nativeCamera": router.native_camera_status(),
        "vmc": vmc.status() if vmc else {"listening": False},
        "osc": router.get_osc_status(),
        "ws": ws.status() if ws else {"active": False},
        "workers": router.worker_status(),
        "logSummary": active_logs.summary(),
        "settingsUrl": ingest.settings_url(),
        "settingsFilename": ingest.settings_filename(),
        "studioUrl": f"http://127.0.0.1:{port}/studio",
        "studioReady": (resolved_studio_dir / "index.html").is_file(),
        "projectCount": router.project_count(),
    }


def make_handler(
    ingest: TrackerBlackmagicIngest,
    router: PerceptionRouter,
    port: int,
    shutdown_cb=None,
    vmc: VmcOscBridge | None = None,
    ws: WsTransport | None = None,
    studio_dist_dir: Path | None = None,
    hub_logs: HubLogRing | None = None,
    datasets_dir: Path | None = None,
    proposals_dir: Path | None = None,
    spawn_parent_dir: Path | None = None,
    trainer_api_ref: list[Any] | None = None,
):
    resolved_studio_dir = resolve_studio_dist_dir(studio_dist_dir)
    active_logs = hub_logs or get_hub_logs()
    camera_rooms = CameraRoomStore()
    proposals_inbox = ProposalsInbox(proposals_dir)
    active_vault = DatasetVault(datasets_dir)
    datasets_api = DatasetHttpApi(
        vault=active_vault,
        broadcast_event=lambda ev, payload: router.broadcast_control_event(
            {"type": ev, **payload, "updatedAtMs": int(time.time() * 1000)}
        ),
        log_event=lambda lvl, src, ev, msg: active_logs.record(lvl, src, ev, msg),
        defaults_store=router,
    )
    trainer_api = TrainerHttpApi(
        router=router,
        vault_root=active_vault.root,
        data_dir=getattr(router, "_custom_models_data_dir", None),
    )
    if trainer_api_ref is not None:
        trainer_api_ref.append(trainer_api)

    class TrackerHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        disable_nagle_algorithm = True

        def log_message(self, _fmt: str, *_args) -> None:
            return

        def _send_cors_pna(self) -> None:
            origin = (self.headers.get("Origin") if self.headers else None) or ""
            if origin_allowed(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            else:
                self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Range, X-SpatialTracker, X-Spatial-Params, X-MicroscopeMind",
            )
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")
            self.send_header("Access-Control-Max-Age", "600")

        def _require_trusted_control_request(self) -> bool:
            """Blocks cross-site CSRF & non-loopback Origins on disk/subprocess-mutating Hub endpoints.

            When a browser Origin header is present, both `control_origin_allowed(origin)` (strict
            loopback or explicit SPATIAL_TRACKER_ALLOWED_ORIGINS — never wildcard *.vercel.app)
            AND the custom `X-SpatialTracker: control` header (forcing a CORS preflight) are mandatory.
            """
            origin = (self.headers.get("Origin") if self.headers else None) or ""
            origin = origin.strip()
            if origin:
                if not control_origin_allowed(origin):
                    self._send_json(
                        {"ok": False, "error": "Origin not allowed"},
                        HTTPStatus.FORBIDDEN,
                    )
                    return False
                ctrl_hdr = (self.headers.get("X-SpatialTracker") if self.headers else None) or ""
                if ctrl_hdr.strip().lower() != "control":
                    self._send_json(
                        {"ok": False, "error": "Missing required X-SpatialTracker: control header"},
                        HTTPStatus.FORBIDDEN,
                    )
                    return False
            return True

        def send_response(self, code: int, message: str | None = None) -> None:
            self._response_started = True
            super().send_response(code, message)

        def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
            if getattr(self, "_response_started", False):
                return
            try:
                err_text = message or HTTPStatus(code).phrase
            except ValueError:
                err_text = message or f"HTTP {code}"
            try:
                self._send_json({"ok": False, "error": err_text}, HTTPStatus(code))
            except Exception:
                try:
                    super().send_error(code, message, explain)
                except Exception:
                    pass

        def _send_internal_error(self, exc: Exception) -> None:
            tb_text = traceback.format_exc()
            req_method = getattr(self, "command", "HTTP") or "HTTP"
            req_path = urllib.parse.urlsplit(getattr(self, "path", "/") or "/").path
            active_logs.record(
                "error",
                "http",
                "internal_error",
                f"{req_method} {req_path} -> {type(exc).__name__}: {exc}",
                detail=tb_text[-1800:] if tb_text else None,
            )
            if getattr(self, "_response_started", False):
                return
            try:
                self._send_json(
                    {"ok": False, "error": f"Router internal error: {type(exc).__name__}: {exc}"},
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    _skip_error_log=True,
                )
            except (BrokenPipeError, ConnectionResetError, OSError):
                return

        def _send_json(
            self,
            payload: dict,
            status: HTTPStatus = HTTPStatus.OK,
            *,
            extra_headers: dict[str, str] | None = None,
            _skip_error_log: bool = False,
        ) -> None:
            code = int(status)
            if code >= 400 and not _skip_error_log:
                req_method = getattr(self, "command", "HTTP") or "HTTP"
                req_path = urllib.parse.urlsplit(getattr(self, "path", "/") or "/").path
                err_msg = str(payload.get("error") or HTTPStatus(code).phrase) if isinstance(payload, dict) else ""
                active_logs.record(
                    "error" if code >= 500 else "warn",
                    "http",
                    f"http_{code}",
                    f"{req_method} {req_path} -> {code}: {err_msg}",
                )
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self._send_cors_pna()
            if extra_headers:
                for hk, hv in extra_headers.items():
                    self.send_header(hk, hv)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> dict:
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                return {}
            if length <= 0:
                return {}
            raw = self.rfile.read(min(length, 4_000_000))
            try:
                parsed = json.loads(raw.decode("utf-8", "replace"))
                return parsed if isinstance(parsed, dict) else {}
            except ValueError:
                return {}

        def do_OPTIONS(self) -> None:
            self._response_started = False
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors_pna()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            self._response_started = False
            try:
                self._handle_get()
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:
                self._send_internal_error(exc)

        def _handle_get(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)

            if path == "/api/health":
                self._send_json(build_health_payload(ingest, router, port, vmc, ws, resolved_studio_dir, active_logs))
                return

            if datasets_api.handle_get(self, path, query):
                return

            if trainer_api.handle_get(self, path, query):
                return

            if path == "/api/logs":
                try:
                    limit = int(query.get("limit", ["100"])[0])
                except ValueError:
                    limit = 100
                try:
                    since_seq = int(query.get("sinceSeq", ["0"])[0])
                except ValueError:
                    since_seq = 0
                level = (query.get("level", [""])[0] or "").strip() or None
                source = (query.get("source", [""])[0] or "").strip() or None
                summary = active_logs.summary()
                entries = active_logs.query(limit=limit, level=level, source=source, since_seq=since_seq)
                self._send_json(
                    {
                        "ok": True,
                        "logPath": summary["logPath"],
                        "totalRecorded": summary["total"],
                        "warnings": summary["warnings"],
                        "errors": summary["errors"],
                        "lastSeq": summary["lastSeq"],
                        "entries": entries,
                    }
                )
                return

            if path in ("/api/router", "/api/config"):
                self._send_json(router.get_router_state())
                return

            if path == "/api/profiles":
                self._send_json(router.get_profiles())
                return

            if path == "/api/defaults":
                self._send_json(router.get_defaults())
                return

            if path == "/api/projects":
                self._send_json(router.list_projects())
                return

            if path.startswith("/api/projects/"):
                rest = urllib.parse.unquote(path[len("/api/projects/"):]).strip("/")
                if rest.endswith("/readout"):
                    pid = rest[:-len("/readout")].strip("/")
                    if pid and "/" not in pid:
                        self._send_json(router.get_project_readout(pid), _skip_error_log=True)
                        return
                if rest.endswith("/exemplars"):
                    pid = rest[:-len("/exemplars")].strip("/")
                    if pid and "/" not in pid:
                        from trainer.exemplar_packs import list_exemplars

                        self._send_json(list_exemplars(pid, router._custom_models_data_dir))
                        return
                if "/exemplars/" in rest and rest.endswith("/image"):
                    parts = [p for p in rest.split("/") if p]
                    if len(parts) == 4 and parts[1] == "exemplars" and parts[3] == "image":
                        from trainer.exemplar_packs import get_exemplar_image_path

                        img_p = get_exemplar_image_path(parts[0], parts[2], router._custom_models_data_dir)
                        if img_p is None or not img_p.is_file():
                            self._send_json({"ok": False, "error": "Exemplar image not found"}, HTTPStatus.NOT_FOUND)
                            return
                        raw_img = img_p.read_bytes()
                        ctype = "image/png" if img_p.suffix.lower() == ".png" else "image/jpeg"
                        self.send_response(HTTPStatus.OK)
                        self._send_cors_pna()
                        self.send_header("Content-Type", ctype)
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Content-Length", str(len(raw_img)))
                        self.end_headers()
                        self.wfile.write(raw_img)
                        return
                if rest and "/" not in rest:
                    res = router.get_project(rest)
                    self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                    return

            if path == "/api/camera-room":
                code = (query.get("room") or query.get("r") or [""])[0]
                if not code:
                    self._send_json({"ok": False, "error": "Missing room code"}, HTTPStatus.BAD_REQUEST)
                    return
                room = camera_rooms.get_room(code)
                if not room:
                    self._send_json({"ok": False, "error": "Tracker room not found or expired"}, HTTPStatus.NOT_FOUND)
                    return
                self._send_json({"ok": True, "room": room})
                return

            if path == "/api/proposals":
                res = proposals_inbox.list_proposals(
                    source_project=(query.get("project") or query.get("sourceProject") or [None])[0],
                    kind=(query.get("kind") or [None])[0],
                    status=(query.get("status") or [None])[0],
                )
                self._send_json(res)
                return

            if path.startswith("/api/proposals/"):
                prop_id = urllib.parse.unquote(path[len("/api/proposals/"):]).strip("/")
                if prop_id and "/" not in prop_id:
                    st_code, res = proposals_inbox.get_proposal(prop_id)
                    self._send_json(res, HTTPStatus(st_code))
                    return

            if path == "/api/models":
                self._send_json({"ok": True, "models": list_models()})
                return

            if path == "/api/audit":
                self._send_json(router.get_audit_report())
                return

            if path == "/api/vmc/status":
                self._send_json(vmc.status() if vmc else {"ok": True, "listening": False, "inboundLive": False})
                return

            if path == "/api/osc":
                self._send_json(router.get_osc_status())
                return

            if path == "/api/stage/calibration":
                rig_id = (query.get("rigId") or [None])[0]
                project_id = (query.get("projectId") or [None])[0]
                self._send_json(router.get_stage_calibration(rig_id=rig_id, project_id=project_id))
                return

            if path == "/api/doctor":
                if query.get("quiet", ["0"])[0] not in ("1", "true"):
                    ingest.touch_active()
                self._send_json(ingest.doctor())
                return

            if path == "/api/phone":
                if query.get("quiet", ["0"])[0] not in ("1", "true"):
                    ingest.touch_active()
                self._send_json(ingest.phone_snapshot())
                return

            if path == "/api/settings.xml":
                xml_bytes = ingest.settings_xml().encode("utf-8")
                fname = ingest.settings_filename()
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "application/xml; charset=utf-8")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(xml_bytes)))
                self.end_headers()
                self.wfile.write(xml_bytes)
                return

            if path == "/api/settings-qr.svg":
                settings_url = ingest.settings_url()
                if not settings_url:
                    self._send_json(
                        {"ok": False, "error": "No LAN/USB address or XML settings server available"},
                        HTTPStatus.SERVICE_UNAVAILABLE,
                    )
                    return
                svg_bytes = render_qr_svg(settings_url).encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Settings-Url", settings_url)
                self.send_header("Content-Length", str(len(svg_bytes)))
                self.end_headers()
                self.wfile.write(svg_bytes)
                return

            if path in ("/api/snapshot.jpg", "/snapshot.jpg"):
                _seq, frame, _at = ingest.get_latest_frame()
                if not frame:
                    self._send_json({"ok": False, "error": "No tracker frame available yet"}, HTTPStatus.SERVICE_UNAVAILABLE)
                    return
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(frame)))
                self.end_headers()
                self.wfile.write(frame)
                return

            if path in ("/api/video.mjpeg", "/iphone.mjpeg"):
                ingest.touch_active()
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "multipart/x-mixed-replace;boundary=trackerbridge")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.send_header("X-Bridge-Boot", ingest.boot_id)
                self.end_headers()
                self.close_connection = True
                last_seen = 0
                last_sent = time.monotonic()
                try:
                    self.wfile.write(b"--trackerbridge\r\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    return
                with ingest.condition:
                    ingest.readers += 1
                try:
                    while not ingest.stop_event.is_set():
                        last_seen, frame, taken_at = ingest.wait_for_frame(last_seen, timeout=2.0)
                        if not frame:
                            if time.monotonic() - last_sent >= 12.0:
                                return
                            continue
                        header = (
                            b"Content-Type: image/jpeg\r\n"
                            + f"X-Frame-Seq: {last_seen}\r\nX-Frame-At: {taken_at:.4f}\r\nContent-Length: {len(frame)}\r\n\r\n".encode("ascii")
                        )
                        self.wfile.write(b"".join((header, frame, b"\r\n--trackerbridge\r\n")))
                        self.wfile.flush()
                        last_sent = time.monotonic()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    with ingest.condition:
                        ingest.readers -= 1
                return

            if path == "/api/events":
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                try:
                    self.wfile.write(b": connected\n\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    return
                sub = router.subscribe_control()
                try:
                    while not ingest.stop_event.is_set():
                        try:
                            payload = sub.get(timeout=15.0)
                            self.wfile.write(f"data: {payload}\n\n".encode("utf-8"))
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                finally:
                    router.unsubscribe_control(sub)
                return

            if path == "/studio" or path.startswith("/studio/"):
                if path == "/studio":
                    qs = f"?{parsed.query}" if parsed.query else ""
                    self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                    self.send_header("Location", f"/studio/{qs}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                index_file = resolved_studio_dir / "index.html"
                if not index_file.is_file():
                    body_bytes = STUDIO_UNBUILT_HTML.encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(body_bytes)))
                    self.end_headers()
                    self.wfile.write(body_bytes)
                    return
                rel = urllib.parse.unquote(path[len("/studio/"):]).lstrip("/")
                root_resolved = resolved_studio_dir.resolve()
                target_file = (root_resolved / rel).resolve() if rel else index_file.resolve()
                if not target_file.is_relative_to(root_resolved):
                    self._send_json({"ok": False, "error": "Forbidden"}, HTTPStatus.FORBIDDEN)
                    return
                if not target_file.is_file():
                    # SPA fallback for client routes; return 404 for missing static asset files
                    if "." in Path(rel).name:
                        self._send_json({"ok": False, "error": "Asset not found"}, HTTPStatus.NOT_FOUND)
                        return
                    target_file = index_file.resolve()
                data = target_file.read_bytes()
                ctype, _enc = mimetypes.guess_type(str(target_file))
                if target_file.suffix == ".js" or target_file.suffix == ".mjs":
                    ctype = "application/javascript; charset=utf-8"
                elif target_file.suffix == ".css":
                    ctype = "text/css; charset=utf-8"
                elif target_file.suffix == ".html":
                    ctype = "text/html; charset=utf-8"
                elif target_file.suffix == ".wasm":
                    ctype = "application/wasm"
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", ctype or "application/octet-stream")
                self.send_header(
                    "Cache-Control",
                    "no-store" if target_file.name == "index.html" else "public, max-age=31536000, immutable",
                )
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/stream":
                self.send_response(HTTPStatus.OK)
                self._send_cors_pna()
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                # Immediate SSE handshake comment so EventSource opens cleanly without waiting for first frame
                try:
                    self.wfile.write(b": connected\n\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    return
                sub = router.subscribe()
                try:
                    while not ingest.stop_event.is_set():
                        try:
                            payload = sub.get(timeout=15.0)
                            self.wfile.write(f"data: {payload}\n\n".encode("utf-8"))
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                finally:
                    router.unsubscribe(sub)
                return

            self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:
            self._response_started = False
            try:
                self._handle_post()
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:
                self._send_internal_error(exc)

        def _handle_post(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)

            if datasets_api.handle_post(self, path, query):
                return

            # Fast Zero-Base64 Binary JPEG Inference Endpoint (`POST /api/infer-bin`)
            if path == "/api/infer-bin":
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                except ValueError:
                    self._send_json({"ok": False, "error": "Invalid Content-Length header"}, HTTPStatus.BAD_REQUEST)
                    return
                if length <= 0 or length > 8_000_000:
                    self._send_json({"ok": False, "error": "Invalid binary JPEG payload length"}, HTTPStatus.BAD_REQUEST)
                    return
                jpeg_bytes = self.rfile.read(length)
                if len(jpeg_bytes) != length:
                    self._send_json({"ok": False, "error": "Truncated binary JPEG payload"}, HTTPStatus.BAD_REQUEST)
                    return
                meta_raw = self.headers.get("X-Spatial-Params") or "{}"
                try:
                    meta = json.loads(meta_raw)
                    if not isinstance(meta, dict):
                        meta = {}
                except ValueError:
                    meta = {}
                tasks_raw = meta.get("tasks")
                tasks = [str(t) for t in tasks_raw] if isinstance(tasks_raw, list) else None
                engines_raw = meta.get("engines")
                engines = (
                    {str(k): str(v) for k, v in engines_raw.items() if isinstance(k, str) and isinstance(v, str)}
                    if isinstance(engines_raw, dict)
                    else None
                )
                mirror_x = meta.get("mirrorX") if isinstance(meta.get("mirrorX"), bool) else None
                edge_thresh = meta.get("edgeThreshold") if isinstance(meta.get("edgeThreshold"), (int, float)) else None
                broadcast = bool(meta.get("broadcast", False))
                dark_boost = meta.get("darkRoomBoost") if isinstance(meta.get("darkRoomBoost"), bool) else None
                prompts_raw = meta.get("openVocabPrompts")
                prompts = [str(p) for p in prompts_raw] if isinstance(prompts_raw, list) else None
                mp_raw = meta.get("modelParams")
                model_params = mp_raw if isinstance(mp_raw, dict) else None
                sigs_raw = meta.get("requestedSignals")
                req_sigs = [str(s) for s in sigs_raw] if isinstance(sigs_raw, list) else None
                hm_raw = meta.get("helperModalities")
                helper_mods = [str(m) for m in hm_raw] if isinstance(hm_raw, list) else None
                sfid_raw = meta.get("sourceFrameId")
                source_frame_id = int(sfid_raw) if isinstance(sfid_raw, (int, float)) and not isinstance(sfid_raw, bool) else None
                cts_raw = meta.get("captureTsMs")
                capture_ts_ms = float(cts_raw) if isinstance(cts_raw, (int, float)) and not isinstance(cts_raw, bool) else None
                fp_raw = meta.get("fieldProfile")
                field_profile = str(fp_raw).strip().lower() if isinstance(fp_raw, str) and fp_raw.strip() else None
                accept_hdr = str(self.headers.get("Accept") or "").lower()
                wants_stfd = STFD_MIME in accept_hdr
                if wants_stfd:
                    if field_profile is None:
                        field_profile = "gpu-hq"
                    patch_out, planes_out = router.infer_jpeg_with_planes(
                        jpeg_bytes,
                        tasks=tasks,
                        engines=engines,
                        mirror_x=mirror_x,
                        edge_threshold=edge_thresh,
                        broadcast=broadcast,
                        dark_room_boost=dark_boost,
                        open_vocab_prompts=prompts,
                        model_params=model_params,
                        requested_signals=req_sigs,
                        helper_modalities=helper_mods,
                        source_frame_id=source_frame_id,
                        capture_ts_ms=capture_ts_ms,
                        field_profile=field_profile,
                    )
                    json_patch = strip_dense_base64(patch_out) if meta.get("omitLegacyBase64") else patch_out
                    stfd_body = pack_stfd_packet(
                        planes_out,
                        source_frame_id=int(source_frame_id or 0),
                        capture_ts_ms=float(capture_ts_ms or 0.0),
                        patch=json_patch,
                    )
                    self.send_response(HTTPStatus.OK)
                    self._send_cors_pna()
                    self.send_header("Content-Type", STFD_MIME)
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(stfd_body)))
                    self.end_headers()
                    self.wfile.write(stfd_body)
                else:
                    patch_out = router.infer_jpeg(
                        jpeg_bytes,
                        tasks=tasks,
                        engines=engines,
                        mirror_x=mirror_x,
                        edge_threshold=edge_thresh,
                        broadcast=broadcast,
                        dark_room_boost=dark_boost,
                        open_vocab_prompts=prompts,
                        model_params=model_params,
                        requested_signals=req_sigs,
                        helper_modalities=helper_mods,
                        source_frame_id=source_frame_id,
                        capture_ts_ms=capture_ts_ms,
                        field_profile=field_profile,
                    )
                    self._send_json(patch_out)
                return

            # Dedicated large-body handler for external ONNX detector imports (up to 256 MB,
            # supporting both raw `application/octet-stream` binary uploads and base64 JSON!)
            if path == "/api/trainer/models/import":
                if not self._require_trusted_control_request():
                    self.close_connection = True
                    return
                raw_len = self.headers.get("Content-Length")
                try:
                    length = int(raw_len or "0")
                except ValueError:
                    length = 0
                max_onnx_bytes = 256 * 1024 * 1024
                if length <= 0 or length > max_onnx_bytes:
                    self.close_connection = True
                    self._send_json(
                        {"ok": False, "error": f"ONNX upload size must be between 1 byte and {max_onnx_bytes // (1024 * 1024)} MB"},
                        HTTPStatus.REQUEST_ENTITY_TOO_LARGE if length > max_onnx_bytes else HTTPStatus.BAD_REQUEST,
                        extra_headers={"Connection": "close"},
                    )
                    return
                raw_payload = self.rfile.read(length)
                ctype = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in ctype:
                    try:
                        import_body = json.loads(raw_payload.decode("utf-8"))
                        if not isinstance(import_body, dict):
                            import_body = {}
                    except Exception as exc:
                        self._send_json({"ok": False, "error": f"Invalid JSON upload: {exc}"}, HTTPStatus.BAD_REQUEST)
                        return
                else:
                    qs = urllib.parse.parse_qs(parsed.query)
                    raw_in_sz = (qs.get("inputSize") or [""])[0].strip()
                    import_body = {
                        "projectId": (qs.get("projectId") or ["studio"])[0],
                        "modelName": (qs.get("modelName") or ["imported-detector"])[0],
                        "classes": (qs.get("classes") or [""])[0],
                        "outputFormat": (qs.get("outputFormat") or ["auto"])[0],
                        **({"inputSize": int(raw_in_sz)} if raw_in_sz.isdigit() else {}),
                        "_rawOnnxBytes": raw_payload,
                    }
                trainer_api.handle_post(self, path, import_body)
                return

            body = self._read_json_body()

            if path in ("/api/router", "/api/config"):
                self._send_json(router.update_router(body))
                return

            if path == "/api/frame":
                self._send_json(router.ingest_external_frame(body))
                return

            if path == "/api/infer":
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                use_latest = bool(body.get("useLatestFrame", False))
                if "," in raw_b64 and raw_b64.startswith("data:"):
                    raw_b64 = raw_b64.split(",", 1)[1]
                if raw_b64:
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid base64 JPEG payload"}, HTTPStatus.BAD_REQUEST)
                        return
                elif use_latest:
                    jpeg_bytes = router.get_latest_jpeg()
                    if not jpeg_bytes:
                        self._send_json({"ok": False, "error": "No live camera frame buffered yet"}, HTTPStatus.SERVICE_UNAVAILABLE)
                        return
                else:
                    self._send_json({"ok": False, "error": "Missing jpegBase64 payload"}, HTTPStatus.BAD_REQUEST)
                    return
                tasks_raw = body.get("tasks")
                tasks = [str(t) for t in tasks_raw] if isinstance(tasks_raw, list) else None
                engines_raw = body.get("engines")
                engines = (
                    {str(k): str(v) for k, v in engines_raw.items() if isinstance(k, str) and isinstance(v, str)}
                    if isinstance(engines_raw, dict)
                    else None
                )
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                edge_thresh = body.get("edgeThreshold") if isinstance(body.get("edgeThreshold"), (int, float)) else None
                broadcast = bool(body.get("broadcast", False))
                dark_boost = body.get("darkRoomBoost") if isinstance(body.get("darkRoomBoost"), bool) else None
                prompts_raw = body.get("openVocabPrompts")
                prompts = [str(p) for p in prompts_raw] if isinstance(prompts_raw, list) else None
                mp_raw = body.get("modelParams")
                model_params = mp_raw if isinstance(mp_raw, dict) else None
                sigs_raw = body.get("requestedSignals")
                req_sigs = [str(s) for s in sigs_raw] if isinstance(sigs_raw, list) else None
                hm_raw = body.get("helperModalities")
                helper_mods = [str(m) for m in hm_raw] if isinstance(hm_raw, list) else None
                sfid_raw = body.get("sourceFrameId")
                source_frame_id = int(sfid_raw) if isinstance(sfid_raw, (int, float)) and not isinstance(sfid_raw, bool) else None
                cts_raw = body.get("captureTsMs")
                capture_ts_ms = float(cts_raw) if isinstance(cts_raw, (int, float)) and not isinstance(cts_raw, bool) else None
                self._send_json(
                    router.infer_jpeg(
                        jpeg_bytes,
                        tasks=tasks,
                        engines=engines,
                        mirror_x=mirror_x,
                        edge_threshold=edge_thresh,
                        broadcast=broadcast,
                        dark_room_boost=dark_boost,
                        open_vocab_prompts=prompts,
                        model_params=model_params,
                        requested_signals=req_sigs,
                        helper_modalities=helper_mods,
                        source_frame_id=source_frame_id,
                        capture_ts_ms=capture_ts_ms,
                    )
                )
                return

            if path == "/api/warmup":
                raw_engines = body.get("engines") if isinstance(body, dict) else None
                engine_list = [str(e) for e in raw_engines] if isinstance(raw_engines, list) else None
                res = router.warmup_engines(engine_list)
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.INTERNAL_SERVER_ERROR)
                return

            if path.startswith("/api/trainer"):
                if trainer_api.handle_post(self, path, body if isinstance(body, dict) else {}):
                    return

            if path == "/api/profiles":
                res = router.save_profile(body)
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/defaults":
                res = router.save_defaults(body)
                if res.get("ok"):
                    active_logs.record("info", "server", "defaults_saved", "Saved Studio defaults")
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/projects/register":
                reg_body = dict(body) if isinstance(body, dict) else body
                origin = (self.headers.get("Origin") or "").strip()
                if origin and not control_origin_allowed(origin) and isinstance(reg_body, dict):
                    # Non-loopback origins may never set or retarget local filesystem paths on this machine
                    reg_body.pop("repoPath", None)
                    reg_body.pop("defaultsPath", None)
                res = router.register_project(reg_body)
                if res.get("ok"):
                    proj_id = str((reg_body if isinstance(reg_body, dict) else {}).get("id") or (reg_body if isinstance(reg_body, dict) else {}).get("name") or "project")
                    active_logs.record("info", "server", "project_registered", f"Registered project '{proj_id}'")
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/projects/spawn":
                if not self._require_trusted_control_request():
                    return
                if not isinstance(body, dict):
                    self._send_json({"ok": False, "error": "Body must be a JSON object"}, HTTPStatus.BAD_REQUEST)
                    return
                slug = str(body.get("slug") or "").strip().lower()
                if not re.match(r"^[a-z0-9][a-z0-9-]{1,48}$", slug):
                    self._send_json(
                        {"ok": False, "error": "Invalid project slug (use lowercase kebab-case, 2-49 chars)"},
                        HTTPStatus.BAD_REQUEST,
                    )
                    return
                tracker_repo = SERVICE_DIR.parent.resolve()
                parent_dir = (spawn_parent_dir or tracker_repo.parent).resolve()
                target_dir = (parent_dir / slug).resolve()
                if target_dir.parent != parent_dir or target_dir == tracker_repo:
                    self._send_json({"ok": False, "error": "Invalid target workspace path"}, HTTPStatus.BAD_REQUEST)
                    return
                if target_dir.exists():
                    self._send_json(
                        {"ok": False, "conflict": True, "error": f"Project folder already exists: {target_dir}"},
                        HTTPStatus.CONFLICT,
                    )
                    return

                # Use strict `--flag=value` syntax so user strings starting with `--` can never inject CLI flags
                script_path = tracker_repo / "scripts" / "create-project.mjs"
                cmd = ["node", str(script_path), slug]
                if isinstance(body.get("name"), str) and body["name"].strip():
                    cmd.append(f"--name={body['name'].strip()[:80]}")
                if isinstance(body.get("description"), str) and body["description"].strip():
                    cmd.append(f"--description={body['description'].strip()[:240]}")
                if isinstance(body.get("blueprint"), str) and body["blueprint"].strip():
                    cmd.append(f"--blueprint={body['blueprint'].strip()[:64]}")
                if isinstance(body.get("template"), str) and body["template"].strip():
                    cmd.append(f"--template={body['template'].strip()[:32]}")
                if isinstance(body.get("runtimeMode"), str) and body["runtimeMode"].strip():
                    cmd.append(f"--runtime-mode={body['runtimeMode'].strip()[:24]}")
                if isinstance(body.get("port"), int) and 1024 <= int(body["port"]) <= 65535:
                    cmd.append(f"--port={int(body['port'])}")
                if isinstance(body.get("categories"), list) and body["categories"]:
                    cats_csv = ",".join(str(c).strip() for c in body["categories"] if isinstance(c, str) and c.strip())
                    if cats_csv:
                        cmd.append(f"--categories={cats_csv}")
                if isinstance(body.get("models"), dict) and body["models"]:
                    models_csv = ",".join(
                        f"{str(k).strip()}={str(v).strip()}"
                        for k, v in body["models"].items()
                        if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip()
                    )
                    if models_csv:
                        cmd.append(f"--models={models_csv}")
                if isinstance(body.get("productionModels"), dict) and body["productionModels"]:
                    pm_csv = ",".join(
                        f"{str(k).strip()}={'null' if v is None else str(v).strip()}"
                        for k, v in body["productionModels"].items()
                        if isinstance(k, str) and k.strip() and (v is None or (isinstance(v, str) and v.strip()))
                    )
                    if pm_csv:
                        cmd.append(f"--production-models={pm_csv}")
                if isinstance(body.get("actions"), list) and body["actions"]:
                    acts_csv = ",".join(str(a).strip() for a in body["actions"] if isinstance(a, str) and a.strip())
                    if acts_csv:
                        cmd.append(f"--actions={acts_csv}")
                if isinstance(body.get("recipe"), dict):
                    cmd.append(f"--recipe-json={json.dumps(body['recipe'])}")
                if body.get("noGit") is True:
                    cmd.append("--no-git")
                if body.get("noSymlink") is True:
                    cmd.append("--no-symlink")
                # Always pin authoritative target_dir LAST so no earlier flag could override it
                cmd.append(f"--dir={target_dir}")

                try:
                    proc = subprocess.run(
                        cmd,
                        cwd=str(tracker_repo),
                        capture_output=True,
                        text=True,
                        timeout=30.0,
                        check=False,
                    )
                except Exception as exc:
                    self._send_json({"ok": False, "error": f"Project spawner failed: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)
                    return

                if proc.returncode != 0:
                    err_msg = (proc.stderr or proc.stdout or f"create-project exited {proc.returncode}").strip()
                    self._send_json({"ok": False, "error": err_msg[-600:]}, HTTPStatus.BAD_REQUEST)
                    return

                try:
                    spawned = json.loads(proc.stdout)
                except Exception as exc:
                    self._send_json({"ok": False, "error": f"Invalid spawner output: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)
                    return

                cfg_out = spawned.get("project") if isinstance(spawned, dict) else {}
                defaults_rel = str(cfg_out.get("defaultsPath") or "src/tracker-project.defaults.json")
                defaults_doc: dict[str, Any] = {}
                try:
                    dpath = (target_dir / defaults_rel).resolve()
                    dpath.relative_to(target_dir)
                    if dpath.is_file():
                        parsed_doc = json.loads(dpath.read_text(encoding="utf-8"))
                        if isinstance(parsed_doc, dict):
                            defaults_doc = parsed_doc
                except Exception:
                    defaults_doc = {}

                reg_payload: dict[str, Any] = {
                    "id": cfg_out.get("id") or slug,
                    "name": cfg_out.get("name") or slug,
                    "description": cfg_out.get("description") or "",
                    "url": f"http://127.0.0.1:{cfg_out.get('port', 5175)}/",
                    "categories": cfg_out.get("categories") or ["hands"],
                    "recommendedModels": cfg_out.get("models") or {},
                    "productionModels": cfg_out.get("productionModels") or {},
                    "actions": cfg_out.get("actions") or [],
                    "repoPath": str(target_dir),
                    "defaultsPath": defaults_rel,
                    "qaDir": "qa",
                    "surfaces": ["main"],
                }
                if isinstance(cfg_out.get("recipe"), dict):
                    reg_payload["defaultRecipe"] = cfg_out["recipe"]
                if isinstance(defaults_doc.get("calibrationOverrides"), dict):
                    reg_payload["defaultCalibration"] = defaults_doc["calibrationOverrides"]
                if isinstance(defaults_doc.get("interactionConfig"), dict):
                    reg_payload["defaultInteractionConfig"] = defaults_doc["interactionConfig"]
                if isinstance(defaults_doc.get("coordinateGraph"), dict):
                    reg_payload["defaultCoordinateGraph"] = defaults_doc["coordinateGraph"]
                if defaults_doc:
                    reg_payload["bundledHash"] = compute_project_defaults_hash(defaults_doc)

                tpl_name = str(cfg_out.get("template") or "vite-react")
                if tpl_name == "headless-python":
                    spawn_cmds = {
                        "install": f"cd {target_dir} && python3 -m pip install -r requirements.txt",
                        "dev": f"cd {target_dir} && python3 main.py",
                    }
                elif tpl_name == "nextjs-app":
                    spawn_cmds = {
                        "install": f"cd {target_dir} && cat README.md",
                        "dev": f"cd {target_dir} && npm run dev",
                    }
                else:
                    spawn_cmds = {
                        "install": f"cd {target_dir} && npm install",
                        "dev": f"cd {target_dir} && npm run dev",
                    }

                reg_res = router.register_project(reg_payload)
                active_logs.record("info", "server", "project_spawned", f"Spawned standalone project '{slug}' at {target_dir}")
                self._send_json(
                    {
                        "ok": True,
                        "projectId": slug,
                        "repoPath": str(target_dir),
                        "port": cfg_out.get("port", 5175),
                        "blueprintId": cfg_out.get("blueprintId"),
                        "filesWritten": spawned.get("filesWritten", []),
                        "commands": spawn_cmds,
                        "project": reg_res.get("project"),
                        "projects": reg_res.get("projects"),
                    },
                    HTTPStatus.OK,
                )
                return

            if path.startswith("/api/projects/"):
                rest = urllib.parse.unquote(path[len("/api/projects/"):]).strip("/")
                if rest.endswith("/heartbeat"):
                    pid = rest[:-len("/heartbeat")].strip("/")
                    res = router.heartbeat_project(pid, url=body.get("url") if isinstance(body, dict) else None)
                    self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                    return
                if rest.endswith("/write-defaults"):
                    if not self._require_trusted_control_request():
                        return
                    pid = rest[:-len("/write-defaults")].strip("/")
                    if pid and "/" not in pid:
                        res = router.write_project_defaults_to_repo(pid, body if isinstance(body, dict) else {})
                        status_code = HTTPStatus(int(res.get("status", 200 if res.get("ok") else 400)))
                        if res.get("ok"):
                            active_logs.record(
                                "info",
                                "server",
                                "project_defaults_synced",
                                f"Wrote project defaults for '{pid}' (hash={res.get('bundledHash')})",
                            )
                        self._send_json(res, status_code)
                        return
                if rest.endswith("/reload-defaults"):
                    if not self._require_trusted_control_request():
                        return
                    pid = rest[:-len("/reload-defaults")].strip("/")
                    if pid and "/" not in pid:
                        res = router.reload_project_defaults_from_repo(pid)
                        status_code = HTTPStatus(int(res.get("status", 200 if res.get("ok") else 400)))
                        if res.get("ok"):
                            active_logs.record(
                                "info",
                                "server",
                                "project_defaults_reloaded",
                                f"Reloaded project defaults for '{pid}' from disk (hash={res.get('bundledHash')})",
                            )
                        self._send_json(res, status_code)
                        return
                if rest.endswith("/readout"):
                    # Silent ~10Hz live readout relay: never logs to hub.jsonl!
                    pid = rest[:-len("/readout")].strip("/")
                    if pid and "/" not in pid:
                        readout_obj = body.get("readout") if isinstance(body, dict) and isinstance(body.get("readout"), dict) else body
                        res = router.relay_project_readout(pid, readout_obj if isinstance(readout_obj, dict) else None)
                        self._send_json(
                            res,
                            HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST,
                            _skip_error_log=True,
                        )
                        return
                if rest.endswith("/exemplars"):
                    if not self._require_trusted_control_request():
                        return
                    pid = rest[:-len("/exemplars")].strip("/")
                    if pid and "/" not in pid:
                        from trainer.exemplar_packs import add_exemplar, list_exemplars

                        raw_b64 = str(body.get("imageBase64") or body.get("jpegBase64") or "").strip()
                        img_bytes: bytes | None = None
                        if raw_b64:
                            if "," in raw_b64 and raw_b64.startswith("data:"):
                                raw_b64 = raw_b64.split(",", 1)[1]
                            try:
                                img_bytes = base64.b64decode(raw_b64, validate=True)
                            except Exception:
                                self._send_json({"ok": False, "error": "Invalid imageBase64"}, HTTPStatus.BAD_REQUEST)
                                return
                        else:
                            img_bytes = router.get_latest_jpeg()
                            if img_bytes and body.get("mirrorX") is True:
                                try:
                                    import cv2
                                    import numpy as np

                                    arr = np.frombuffer(img_bytes, dtype=np.uint8)
                                    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                                    if bgr is not None and bgr.size > 0:
                                        ok_enc, buf = cv2.imencode(".jpg", cv2.flip(bgr, 1), [int(cv2.IMWRITE_JPEG_QUALITY), 90])
                                        if ok_enc:
                                            img_bytes = buf.tobytes()
                                except Exception:
                                    pass
                        if not img_bytes:
                            self._send_json(
                                {"ok": False, "error": "No reference frame supplied and no live frame available"},
                                HTTPStatus.BAD_REQUEST,
                            )
                            return
                        bbox_raw = body.get("bboxNorm") or body.get("bbox")
                        if not isinstance(bbox_raw, (dict, list)):
                            self._send_json({"ok": False, "error": "bboxNorm {x,y,w,h} is required"}, HTTPStatus.BAD_REQUEST)
                            return
                        label = str(body.get("label") or "").strip()
                        if not label:
                            self._send_json({"ok": False, "error": "Exemplar label is required"}, HTTPStatus.BAD_REQUEST)
                            return
                        try:
                            item = add_exemplar(
                                pid,
                                image_bytes=img_bytes,
                                bbox_norm=bbox_raw,
                                label=label,
                                threshold=float(body.get("threshold") or 0.30),
                                source_clip_id=body.get("sourceClipId"),
                                time_sec=float(body["timeSec"]) if isinstance(body.get("timeSec"), (int, float)) else None,
                                data_dir=router._custom_models_data_dir,
                            )
                        except ValueError as exc:
                            self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                            return
                        activate_flag = body.get("activate", True)
                        load_res = None
                        if activate_flag is not False:
                            load_res = router.load_exemplar_pack(
                                pid,
                                engine_id=str(body.get("engineId") or "").strip() or None,
                                data_dir=router._custom_models_data_dir,
                            )
                        pack = list_exemplars(pid, router._custom_models_data_dir)
                        self._send_json({"ok": True, "item": item, "pack": pack, "loadResult": load_res})
                        return
                if rest.endswith("/exemplars/activate"):
                    if not self._require_trusted_control_request():
                        return
                    pid = rest[:-len("/exemplars/activate")].strip("/")
                    if pid and "/" not in pid:
                        from trainer.exemplar_packs import list_exemplars

                        clear = bool(body.get("clear", False)) or (body.get("active") is False)
                        eng_id = str(body.get("engineId") or "").strip() or None
                        load_res = router.load_exemplar_pack(
                            pid,
                            clear=clear,
                            engine_id=eng_id,
                            data_dir=router._custom_models_data_dir,
                        )
                        pack = list_exemplars(pid, router._custom_models_data_dir)
                        self._send_json({"ok": True, "pack": pack, "loadResult": load_res})
                        return
                if "/exemplars/" in rest:
                    parts = [p for p in rest.split("/") if p]
                    if len(parts) == 3 and parts[1] == "exemplars":
                        if not self._require_trusted_control_request():
                            return
                        from trainer.exemplar_packs import (
                            get_active_exemplar_pack,
                            list_exemplars,
                            sanitize_slug,
                            update_exemplar,
                        )

                        pid, ex_id = parts[0], parts[2]
                        updated = update_exemplar(
                            pid,
                            ex_id,
                            label=str(body["label"]) if "label" in body and body["label"] is not None else None,
                            threshold=float(body["threshold"]) if isinstance(body.get("threshold"), (int, float)) else None,
                            data_dir=router._custom_models_data_dir,
                        )
                        if updated is None:
                            self._send_json({"ok": False, "error": f"Exemplar '{ex_id}' not found"}, HTTPStatus.NOT_FOUND)
                            return
                        active = get_active_exemplar_pack(router._custom_models_data_dir)
                        if active and active.get("projectId") == sanitize_slug(pid, "studio"):
                            router.load_exemplar_pack(
                                pid,
                                engine_id=active.get("engineId"),
                                data_dir=router._custom_models_data_dir,
                            )
                        self._send_json({"ok": True, "item": updated, "pack": list_exemplars(pid, router._custom_models_data_dir)})
                        return
                if rest and "/" not in rest:
                    res = router.update_project(rest, body)
                    self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                    return

            if path == "/api/camera-room":
                st_code, res = camera_rooms.handle_post(body)
                self._send_json(res, HTTPStatus(st_code))
                return

            if path == "/api/proposals":
                st_code, res = proposals_inbox.create_proposal(body)
                if res.get("ok"):
                    prop = res.get("proposal") or {}
                    active_logs.record(
                        "info",
                        "proposals",
                        "proposal_created",
                        f"New {prop.get('kind')} proposal '{prop.get('id')}' from {prop.get('sourceProject')}",
                    )
                    router.broadcast_control_event(
                        {
                            "type": "proposals_updated",
                            "proposalId": prop.get("id"),
                            "updatedAtMs": int(time.time() * 1000),
                        }
                    )
                self._send_json(res, HTTPStatus(st_code))
                return

            if path.startswith("/api/proposals/"):
                prop_id = urllib.parse.unquote(path[len("/api/proposals/"):]).strip("/")
                if prop_id and "/" not in prop_id:
                    st_code, res = proposals_inbox.update_proposal(prop_id, body)
                    if res.get("ok"):
                        router.broadcast_control_event(
                            {
                                "type": "proposals_updated",
                                "proposalId": prop_id,
                                "updatedAtMs": int(time.time() * 1000),
                            }
                        )
                    self._send_json(res, HTTPStatus(st_code))
                    return

            if path == "/api/registry/register":
                res = router.register_external(body)
                if res.get("ok"):
                    router.broadcast_control_event(
                        {"type": "router_updated", "updatedAtMs": int(time.time() * 1000)}
                    )
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/profiles/apply":
                pid = str(body.get("profileId") or body.get("id") or "").strip()
                res = router.apply_profile(pid)
                self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                return

            if path == "/api/models/install":
                key = str(body.get("key") or body.get("model") or "").strip()
                if not key:
                    self._send_json({"ok": False, "error": "Missing model key"}, HTTPStatus.BAD_REQUEST)
                    return
                res = download_model(key)
                res["models"] = list_models()
                res["engines"] = router.engine_catalog()
                if res.get("ok"):
                    active_logs.record("info", "server", "model_install", f"Installed model weights '{key}'")
                    router.broadcast_control_event(
                        {"type": "models_updated", "key": key, "updatedAtMs": int(time.time() * 1000)}
                    )
                else:
                    active_logs.record(
                        "warn",
                        "server",
                        "model_install",
                        f"Model install '{key}' did not complete: {res.get('error') or 'manual export required'}",
                    )
                self._send_json(res, HTTPStatus.OK if res.get("ok") or res.get("manualExportRequired") else HTTPStatus.BAD_GATEWAY)
                return

            if path == "/api/vlm/query":
                prompt = str(body.get("prompt") or "").strip()
                engine_id = str(body.get("engineId") or "").strip() or None
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                self._send_json(router.query_vlm(prompt=prompt, jpeg_bytes=jpeg_bytes, engine_id=engine_id))
                return

            if path == "/api/audio":
                self._send_json(router.update_audio(body))
                return

            if path == "/api/ground":
                prompt = str(body.get("prompt") or "").strip()
                engine_id = str(body.get("engineId") or "").strip() or None
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                click_raw = body.get("clickPoint")
                click_point = (
                    {"x": float(click_raw["x"]), "y": float(click_raw["y"])}
                    if isinstance(click_raw, dict)
                    and isinstance(click_raw.get("x"), (int, float))
                    and isinstance(click_raw.get("y"), (int, float))
                    else None
                )
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                res = router.query_grounding(
                    prompt=prompt,
                    jpeg_bytes=jpeg_bytes,
                    engine_id=engine_id,
                    mirror_x=mirror_x,
                    click_point=click_point,
                )
                self._send_json(res, HTTPStatus.OK)
                return

            if path == "/api/objects/exemplar":
                bbox_raw = body.get("bbox")
                if isinstance(bbox_raw, dict):
                    bbox = {
                        "x": float(bbox_raw.get("x", 0.3)),
                        "y": float(bbox_raw.get("y", 0.3)),
                        "w": float(bbox_raw.get("w", 0.2)),
                        "h": float(bbox_raw.get("h", 0.2)),
                    }
                elif isinstance(bbox_raw, (list, tuple)) and len(bbox_raw) >= 4:
                    x1 = max(0.0, min(1.0, float(bbox_raw[0])))
                    y1 = max(0.0, min(1.0, float(bbox_raw[1])))
                    x2 = max(0.0, min(1.0, float(bbox_raw[2])))
                    y2 = max(0.0, min(1.0, float(bbox_raw[3])))
                    bbox = {
                        "x": min(x1, x2),
                        "y": min(y1, y2),
                        "w": max(0.01, abs(x2 - x1)),
                        "h": max(0.01, abs(y2 - y1)),
                    }
                else:
                    bbox = None
                label = str(body.get("label") or "exemplar").strip()
                clear = bool(body.get("clear", False))
                engine_id = str(body.get("engineId") or "").strip() or None
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                self._send_json(
                    router.set_object_exemplar(
                        bbox=bbox,
                        label=label,
                        clear=clear,
                        jpeg_bytes=jpeg_bytes,
                        engine_id=engine_id,
                        mirror_x=mirror_x,
                    )
                )
                return

            if path == "/api/scene3d/export-ply":
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                self._send_json(router.export_scene3d_ply(jpeg_bytes=jpeg_bytes, mirror_x=mirror_x))
                return

            if path == "/api/track/seed":
                x = float(body.get("x", 0.5))
                y = float(body.get("y", 0.5))
                w = float(body.get("w", 0.14))
                h = float(body.get("h", 0.14))
                clear = bool(body.get("clear", False))
                engine_id = str(body.get("engineId") or "").strip() or None
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                self._send_json(
                    router.seed_point_track(
                        x, y, w, h, clear=clear, jpeg_bytes=jpeg_bytes, engine_id=engine_id, mirror_x=mirror_x
                    )
                )
                return

            if path == "/api/scene3d/capture":
                engine_id = str(body.get("engineId") or "").strip() or None
                mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                raw_b64 = str(body.get("jpegBase64") or "").strip()
                jpeg_bytes = None
                if raw_b64:
                    if "," in raw_b64 and raw_b64.startswith("data:"):
                        raw_b64 = raw_b64.split(",", 1)[1]
                    try:
                        jpeg_bytes = base64.b64decode(raw_b64, validate=True)
                    except Exception:
                        self._send_json({"ok": False, "error": "Invalid jpegBase64"}, HTTPStatus.BAD_REQUEST)
                        return
                self._send_json(router.capture_scene3d(jpeg_bytes=jpeg_bytes, engine_id=engine_id, mirror_x=mirror_x))
                return

            if path == "/api/speech/transcribe":
                self._send_json(router.transcribe_audio(body))
                return

            if path == "/api/benchmarks/run":
                self._send_json(router.run_quick_benchmark())
                return

            if path == "/api/workers/recycle":
                pool_name = str(body.get("pool") or "all").strip() or "all"
                active_logs.record("info", "server", "workers_recycle", f"Recycled ML workers (pool='{pool_name}')")
                self._send_json(router.recycle_workers(pool_name))
                return

            if path == "/api/phone-host":
                host = str(body.get("host") or "").strip()
                phone = ingest.set_phone_host(host or None)
                ok = bool(phone.get("reachable")) or not host
                self._send_json({"ok": ok, "phone": phone, "doctor": ingest.doctor()})
                return

            if path == "/api/discover":
                res = ingest.discover_now()
                self._send_json(res)
                return

            if path == "/api/restart":
                reset_q = query.get("reset", ["0"])[0] in ("1", "true", "yes")
                reset = reset_q or bool(body.get("reset", False))
                active_logs.record("info", "server", "ingest_restart", f"Restarted camera ingest (reset={reset})")
                self._send_json(ingest.restart(reset_phone_stream=reset))
                return

            if path == "/api/blackmagic/mode":
                active = bool(body.get("active", True))
                self._send_json(ingest.set_active(active))
                return

            if path == "/api/phone":
                action = str(query.get("do", [""])[0] or body.get("action") or "").strip()
                if not action:
                    self._send_json({"ok": False, "error": "Missing Blackmagic camera action"}, HTTPStatus.BAD_REQUEST)
                    return
                val_raw = query.get("value", [None])[0]
                if val_raw is None and "value" in body and body.get("value") is not None:
                    val_raw = str(body.get("value"))
                try:
                    phone = ingest.act(action, val_raw)
                    self._send_json({"ok": True, "phone": phone, "doctor": ingest.doctor()})
                except (ValueError, TypeError) as exc:
                    self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                except TrackerPhoneError as exc:
                    status = (
                        HTTPStatus.SERVICE_UNAVAILABLE
                        if "not reachable" in str(exc).lower()
                        else HTTPStatus.BAD_GATEWAY
                    )
                    self._send_json({"ok": False, "error": str(exc)}, status)
                return

            if path == "/api/camera/projector-preset":
                shutter_denom = int(body.get("shutterDenom") or 120)
                iso = int(body.get("iso") or 1600)
                wb_kelvin = int(body.get("wbKelvin") or 5000)
                host_override = str(body.get("host") or "").strip() or None
                res = ingest.apply_projector_room_preset(
                    shutter_denom=shutter_denom,
                    iso=iso,
                    wb_kelvin=wb_kelvin,
                    host=host_override,
                )
                self._send_json(res, HTTPStatus.OK)
                return

            if path == "/api/vmc/output":
                if not vmc:
                    self._send_json({"ok": False, "error": "VMC/OSC bridge disabled"}, HTTPStatus.SERVICE_UNAVAILABLE)
                    return
                enabled = bool(body.get("enabled", True))
                out_host = str(body.get("host") or "").strip() or None
                out_port_raw = body.get("port")
                out_port = int(out_port_raw) if isinstance(out_port_raw, (int, float)) else None
                self._send_json(vmc.configure_output(enabled=enabled, host=out_host, port=out_port))
                return

            if path == "/api/vmc/send":
                if not vmc:
                    self._send_json({"ok": False, "error": "VMC/OSC bridge disabled"}, HTTPStatus.SERVICE_UNAVAILABLE)
                    return
                sent = vmc.send_avatar_vmc(
                    root_pos=body.get("rootPositionM") if isinstance(body.get("rootPositionM"), dict) else None,
                    root_quat=body.get("rootRotationQuat") if isinstance(body.get("rootRotationQuat"), list) else None,
                    bones=body.get("bones") if isinstance(body.get("bones"), dict) else None,
                    blendshapes=body.get("blendshapes") if isinstance(body.get("blendshapes"), dict) else None,
                )
                self._send_json({"ok": True, "sent": sent})
                return

            if path == "/api/osc":
                self._send_json(router.configure_osc(body))
                return

            if path == "/api/osc/publish":
                channels = body.get("channels")
                if not isinstance(channels, dict):
                    self._send_json({"ok": False, "error": "Expected 'channels' dict"}, HTTPStatus.BAD_REQUEST)
                    return
                self._send_json(router.publish_osc_bus(channels))
                return

            if path == "/api/stage/calibration":
                rig_id = (query.get("rigId") or [None])[0]
                project_id = (query.get("projectId") or [None])[0]
                self._send_json(router.save_stage_calibration(body, rig_id=rig_id, project_id=project_id))
                return

            if path == "/api/native-camera":
                action = str(body.get("action") or "start").strip().lower()
                if action == "stop":
                    self._send_json(router.stop_native_camera())
                else:
                    tasks_raw = body.get("tasks")
                    tasks = [str(t) for t in tasks_raw] if isinstance(tasks_raw, list) else None
                    mirror_x = body.get("mirrorX") if isinstance(body.get("mirrorX"), bool) else None
                    sigs_raw = body.get("requestedSignals")
                    req_sigs = [str(s) for s in sigs_raw] if isinstance(sigs_raw, list) else None
                    max_h_raw = body.get("maxHands")
                    max_hands = int(max_h_raw) if isinstance(max_h_raw, (int, float)) else None
                    self._send_json(
                        router.start_native_camera(
                            tasks=tasks,
                            mirror_x=mirror_x,
                            requested_signals=req_sigs,
                            max_hands=max_hands,
                        )
                    )
                return

            if path == "/api/shutdown":
                if self.headers.get("Origin"):
                    self._send_json({"ok": False, "error": "Shutdown is loopback-CLI only"}, HTTPStatus.FORBIDDEN)
                    return
                self._send_json({"ok": True, "shuttingDown": True})
                if shutdown_cb:
                    threading.Thread(target=shutdown_cb, daemon=True).start()
                return

            self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)

        def _drain_unread_body(self, max_bytes: int = 4_000_000) -> bool:
            if (self.headers.get("Transfer-Encoding") or "").strip():
                return False
            raw_len = self.headers.get("Content-Length")
            if raw_len is None:
                return True
            try:
                length = int(raw_len)
            except ValueError:
                return False
            if length < 0 or length > max_bytes:
                return False
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    return False
                remaining -= len(chunk)
            return True

        def do_PATCH(self) -> None:
            self._response_started = False
            try:
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                if path.startswith("/api/projects/"):
                    pid = urllib.parse.unquote(path[len("/api/projects/"):]).strip("/")
                    if pid and "/" not in pid and pid != "register":
                        body = self._read_json_body()
                        res = router.update_project(pid, body)
                        self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                        return
                drained = self._drain_unread_body()
                extra: dict[str, str] = {"Allow": "GET, POST, OPTIONS"}
                if not drained:
                    self.close_connection = True
                    extra["Connection"] = "close"
                self._send_json(
                    {"ok": False, "error": f"Method PATCH not allowed for {path}"},
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    extra_headers=extra,
                )
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:
                self._send_internal_error(exc)

        def do_DELETE(self) -> None:
            self._response_started = False
            try:
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                if datasets_api.handle_delete(self, path):
                    return
                if trainer_api.handle_delete(self, path):
                    return
                if path.startswith("/api/projects/"):
                    rest = urllib.parse.unquote(path[len("/api/projects/"):]).strip("/")
                    if "/exemplars/" in rest:
                        parts = [p for p in rest.split("/") if p]
                        if len(parts) == 3 and parts[1] == "exemplars":
                            if not self._require_trusted_control_request():
                                return
                            from trainer.exemplar_packs import (
                                delete_exemplar,
                                get_active_exemplar_pack,
                                list_exemplars,
                                sanitize_slug,
                            )

                            pid, ex_id = parts[0], parts[2]
                            ok_del = delete_exemplar(pid, ex_id, router._custom_models_data_dir)
                            if not ok_del:
                                self._send_json({"ok": False, "error": f"Exemplar '{ex_id}' not found"}, HTTPStatus.NOT_FOUND)
                                return
                            pack = list_exemplars(pid, router._custom_models_data_dir)
                            active = get_active_exemplar_pack(router._custom_models_data_dir)
                            if active and active.get("projectId") == sanitize_slug(pid, "studio"):
                                router.load_exemplar_pack(
                                    pid,
                                    clear=(len(pack.get("items") or []) == 0),
                                    engine_id=active.get("engineId"),
                                    data_dir=router._custom_models_data_dir,
                                )
                            self._send_json({"ok": True, "deletedId": ex_id, "pack": pack})
                            return
                    pid = rest
                    if pid and "/" not in pid:
                        res = router.delete_project(pid)
                        if res.get("ok"):
                            active_logs.record("info", "server", "project_deleted", f"Deleted project '{pid}'")
                        self._send_json(res, HTTPStatus.OK if res.get("ok") else HTTPStatus.NOT_FOUND)
                        return
                self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:
                self._send_internal_error(exc)

    return TrackerHandler


class TrackerThreadingServer(ThreadingHTTPServer):
    request_queue_size = 64
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            return
        if exc is not None:
            get_hub_logs().record(
                "error",
                "http",
                "server_error",
                f"Socket error from {client_address}: {type(exc).__name__}: {exc}",
                detail=traceback.format_exc()[-1800:],
            )
        super().handle_error(request, client_address)


def create_server(
    host: str = "127.0.0.1",
    port: int = 8770,
    srt_port: int = 9720,
    settings_port: int = 8772,
    ws_port: int = 8771,
    vmc_port: int = 39539,
    phone_state_path: Path | None = None,
    profiles_path: Path | None = None,
    projects_path: Path | None = None,
    studio_dist_dir: Path | None = None,
    explicit_phone_host: str | None = None,
    allow_usb: bool = False,
    datasets_dir: Path | None = None,
    spawn_parent_dir: Path | None = None,
    excluded_hosts: set[str] | None = None,
    enable_srt: bool = True,
    enable_ws: bool = True,
    enable_vmc: bool = True,
    worker_mode: str | None = None,
    log_dir: Path | None = None,
    proposals_dir: Path | None = None,
):
    resolved_log_dir = log_dir
    if resolved_log_dir is None:
        if profiles_path is not None:
            resolved_log_dir = profiles_path.parent / "logs"
        elif projects_path is not None:
            resolved_log_dir = projects_path.parent / "logs"
        elif phone_state_path is not None and phone_state_path.parent != DEFAULT_DATA_DIR:
            resolved_log_dir = phone_state_path.parent / "logs"
        else:
            resolved_log_dir = resolve_tracker_data_dir() / "logs"
    hub_logs = HubLogRing(resolved_log_dir)
    set_hub_logs(hub_logs)

    ingest = TrackerBlackmagicIngest(
        srt_port=srt_port,
        settings_port=settings_port,
        phone_state_path=phone_state_path,
        explicit_phone_host=explicit_phone_host,
        allow_usb=allow_usb,
        excluded_hosts=excluded_hosts,
    )
    router = PerceptionRouter(
        frame_provider=ingest,
        profiles_path=profiles_path,
        projects_path=projects_path,
        worker_mode=worker_mode,
    )

    vmc: VmcOscBridge | None = None
    if enable_vmc:
        vmc = VmcOscBridge(
            listen_host="0.0.0.0",
            listen_port=vmc_port,
            on_frame_cb=router.ingest_external_frame,
        )
        vmc.start()
        router.attach_vmc_bridge(vmc)

    resolved_studio_dir = resolve_studio_dist_dir(studio_dist_dir)
    ws_ref: list[WsTransport | None] = [None]

    def _build_control_snapshot() -> dict:
        router_state = router.get_router_state()
        defaults_res = router.get_defaults()
        projects_res = router.list_projects()
        return {
            "type": "hub.snapshot",
            "bootId": ingest.boot_id,
            "updatedAtMs": int(time.time() * 1000),
            "health": build_health_payload(ingest, router, port, vmc, ws_ref[0], resolved_studio_dir, hub_logs),
            "doctor": ingest.doctor(),
            "engines": router_state.get("engines") or [],
            "models": list_models(),
            "defaults": defaults_res.get("defaults"),
            "projects": projects_res.get("projects") or [],
        }

    def _emit_blackmagic_update() -> None:
        router.broadcast_control_event(
            {
                "type": "hub.blackmagic",
                "bootId": ingest.boot_id,
                "updatedAtMs": int(time.time() * 1000),
                "health": build_health_payload(ingest, router, port, vmc, ws_ref[0], resolved_studio_dir, hub_logs),
                "doctor": ingest.doctor(),
            }
        )

    ws: WsTransport | None = None
    if enable_ws:
        ws = WsTransport(
            host=host,
            port=ws_port,
            on_ingest_cb=router.ingest_external_frame,
            origin_checker=origin_allowed,
            on_control_connect_cb=_build_control_snapshot,
            on_subscriptions_changed_cb=router.update_ws_subscriptions,
            on_osc_publish_cb=router.publish_osc_bus,
        )
        ws_ref[0] = ws
        if ws.start():
            router.add_frame_variant_listener(ws.broadcast_serialized)
            router.add_binary_field_listener(ws.broadcast_fields_binary)
            router.add_control_listener(ws.broadcast_control_serialized)

    ingest.add_state_listener(_emit_blackmagic_update)
    ingest.start(enable_srt=enable_srt)
    router.start()

    server_ref: list[TrackerThreadingServer] = []
    trainer_api_ref: list[Any] = []
    shutdown_started = threading.Event()
    shutdown_done = threading.Event()
    cleanup_lock = threading.Lock()
    cleanup_done = False

    def _run_shutdown_sequence() -> None:
        nonlocal cleanup_done
        try:
            # Release listening sockets FIRST so `--replace` can rebind :8770/:8771/:8772
            # immediately without waiting for heavy MLX/PyTorch/ONNX weight teardowns.
            if server_ref:
                srv = server_ref[0]
                try:
                    srv.shutdown()
                except Exception:
                    pass
                try:
                    srv.server_close()
                except Exception:
                    pass
            with cleanup_lock:
                if cleanup_done:
                    return
                cleanup_done = True
                hub_logs.record("info", "server", "shutdown", f"Shutting down Spatial Perception Router (bootId={ingest.boot_id})")
                ingest.remove_state_listener(_emit_blackmagic_update)
                if ws is not None:
                    router.remove_broadcast_listener(ws.broadcast_serialized)
                    router.remove_frame_variant_listener(ws.broadcast_serialized)
                    router.remove_binary_field_listener(ws.broadcast_fields_binary)
                    router.remove_control_listener(ws.broadcast_control_serialized)
                    ws.stop()
                if vmc is not None:
                    vmc.stop()
                ingest.stop()
                for tapi in trainer_api_ref:
                    try:
                        tapi.stop()
                    except Exception:
                        pass
                router.stop()
        finally:
            shutdown_done.set()

    def shutdown(_signum=None, _frame=None) -> None:
        if shutdown_started.is_set():
            return
        shutdown_started.set()
        if threading.current_thread() is threading.main_thread():
            threading.Thread(target=_run_shutdown_sequence, daemon=True, name="tracker-shutdown").start()
        else:
            _run_shutdown_sequence()

    shutdown.started = shutdown_started  # type: ignore[attr-defined]
    shutdown.wait = shutdown_done.wait  # type: ignore[attr-defined]

    server = TrackerThreadingServer(
        (host, port),
        make_handler(
            ingest,
            router,
            port,
            shutdown_cb=shutdown,
            vmc=vmc,
            ws=ws,
            studio_dist_dir=studio_dist_dir,
            hub_logs=hub_logs,
            datasets_dir=datasets_dir,
            proposals_dir=proposals_dir,
            spawn_parent_dir=spawn_parent_dir,
            trainer_api_ref=trainer_api_ref,
        ),
    )
    server_ref.append(server)
    bound_port = server.server_address[1]
    hub_logs.record(
        "info",
        "server",
        "boot",
        f"Spatial Perception Router v{SERVICE_VERSION} listening on {host}:{bound_port} "
        f"(bootId={ingest.boot_id}, capabilities={len(router.capabilities())})",
    )
    return server, ingest, router, shutdown


def main() -> None:
    parser = argparse.ArgumentParser(description="Standalone Spatial Perception Router Service (:8770)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--srt-port", type=int, default=9720)
    parser.add_argument("--settings-port", type=int, default=8772)
    parser.add_argument("--ws-port", type=int, default=8771)
    parser.add_argument("--vmc-port", type=int, default=39539)
    parser.add_argument("--no-ws", action="store_true", help="Disable WebSocket transport")
    parser.add_argument("--no-vmc", action="store_true", help="Disable VMC/OSC UDP receiver")
    parser.add_argument("--phone-host", default=None, help="Explicit Wi-Fi iPhone IP for Tracker SRT")
    parser.add_argument("--exclude-host", action="append", default=[], help="Phone IP to skip during discovery")
    parser.add_argument("--allow-usb", action="store_true", help="Enable USB 172.20.10.1 probing (default on)")
    parser.add_argument("--no-usb", action="store_true", help="Disable USB 172.20.10.1 probing")
    parser.add_argument("--pid-file", default=str(DEFAULT_PID_FILE))
    parser.add_argument("--phone-state-file", default=str(DEFAULT_PHONE_STATE_FILE))
    parser.add_argument("--replace", action="store_true", help="Replace existing tracker service on --port")
    parser.add_argument(
        "--worker-mode",
        choices=("subprocess", "inproc"),
        default=None,
        help="ML inference isolation mode (default: subprocess split realtime/heavy pools)",
    )
    args = parser.parse_args()

    pid_file = Path(args.pid_file)
    existing = _probe_local_http(args.host, args.port)
    if existing is not None:
        if existing.get("owner") == "tracker":
            if not args.replace:
                print(f"Spatial Perception Router already running on http://{args.host}:{args.port}", flush=True)
                return
            _request_tracker_shutdown(args.host, args.port, pid_file, existing_health=existing)
        else:
            print(f"Port {args.port} is owned by another service ({existing.get('owner')}).", file=sys.stderr)
            sys.exit(1)

    excluded = set(args.exclude_host or [])

    server, ingest, router, shutdown = create_server(
        host=args.host,
        port=args.port,
        srt_port=args.srt_port,
        settings_port=args.settings_port,
        ws_port=args.ws_port,
        vmc_port=args.vmc_port,
        phone_state_path=Path(args.phone_state_file),
        explicit_phone_host=args.phone_host,
        allow_usb=not bool(args.no_usb),
        excluded_hosts=excluded,
        enable_srt=True,
        enable_ws=not bool(args.no_ws),
        enable_vmc=not bool(args.no_vmc),
        worker_mode=args.worker_mode,
    )

    try:
        pid_file.parent.mkdir(parents=True, exist_ok=True)
        pid_file.write_text(str(os.getpid()), encoding="utf-8")
    except OSError:
        pass

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)
    if hasattr(signal, "SIGHUP") and not sys.stdin.isatty():
        signal.signal(signal.SIGHUP, signal.SIG_IGN)

    print(
        f"Spatial Perception Router v{SERVICE_VERSION} listening on http://{args.host}:{args.port} "
        f"(SRT :{args.srt_port}, XML :{args.settings_port}, capabilities={','.join(router.capabilities())})",
        flush=True,
    )
    if os.environ.get("SPATIAL_TRACKER_SKIP_BOOT_WARMUP", "").strip() not in ("1", "true", "yes"):
        def _boot_warmup() -> None:
            try:
                res = router.warmup_engines()
                if res.get("ok"):
                    print(f"[warmup] Pre-warmed core fast-lane engines in {res.get('totalMs', 0)}ms", flush=True)
            except Exception:
                pass
        threading.Thread(target=_boot_warmup, name="tracker-boot-warmup", daemon=True).start()
    try:
        server.serve_forever(poll_interval=0.1)
    finally:
        started_ev = getattr(shutdown, "started", None)
        if started_ev is None or not started_ev.is_set():
            shutdown()
        wait_fn = getattr(shutdown, "wait", None)
        if callable(wait_fn):
            wait_fn(timeout=3.0)
            ingest.stop()
            router.stop()


if __name__ == "__main__":
    main()
