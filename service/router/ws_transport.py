"""Low-latency 60Hz WebSocket & Unified Hub Control-Plane Transport (:8771).

Supports channel-scoped subscriptions over a single persistent localhost WebSocket:
- `/?channel=frames` (default, 100% backwards compatible): raw 60Hz SpatialFrame JSON
  broadcasts with latest-frame-wins backpressure (`maxsize=2`) + inbound frame ingest.
- `/?channel=control`: unified Hub control-plane push (`hub.snapshot` on connect, plus
  live `hub.blackmagic`, `defaults_updated`, `projects_updated`, `models_updated`, and
  `router_updated` events on a dedicated non-dropping queue, zero video frames).
- `/?channel=all`: both control-plane snapshots/events AND 60Hz tracking frames.

Security & restart hygiene:
- Enforces `origin_checker(origin)` on browser WS handshakes (`403 Forbidden` for
  untrusted Origins; permits missing Origin for native/CLI/iOS clients).
- Uses `websocket.request.path` (`websockets >= 14`) and binds with `reuse_address=True`
  so back-to-back `--replace` restarts never hit `Errno 48`.
- Gracefully degrades (no-op) if `websockets` is not installed in a stdlib-only Python env.
"""
from __future__ import annotations

import asyncio
from http import HTTPStatus
import json
import threading
from typing import Any, Callable
import urllib.parse


class WsTransport:
    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8771,
        on_ingest_cb: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        origin_checker: Callable[[str], bool] | None = None,
        on_control_connect_cb: Callable[[], dict[str, Any] | None] | None = None,
        on_subscriptions_changed_cb: Callable[[dict[str, Any]], None] | None = None,
        on_osc_publish_cb: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self._on_ingest_cb = on_ingest_cb
        self._origin_checker = origin_checker
        self._on_control_connect_cb = on_control_connect_cb
        self._on_subscriptions_changed_cb = on_subscriptions_changed_cb
        self._on_osc_publish_cb = on_osc_publish_cb
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._async_stop: asyncio.Event | None = None
        self._stop_event = threading.Event()
        self._ready_event = threading.Event()
        self._clients: set[Any] = set()
        self._frame_queues: dict[Any, asyncio.Queue[str]] = {}
        self._control_queues: dict[Any, asyncio.Queue[str]] = {}
        self._field_queues: dict[Any, asyncio.Queue[bytes]] = {}
        self._client_subs: dict[Any, dict[str, Any]] = {}
        self.active = False
        self.bound_port: int = 0
        self.available = self._check_available()

    @staticmethod
    def _check_available() -> bool:
        try:
            import websockets  # noqa: F401
            return True
        except Exception:
            return False

    def start(self) -> bool:
        if not self.available:
            return False
        if self.active:
            return True
        self._stop_event.clear()
        self._ready_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True, name="tracker-ws-hub")
        self._thread.start()
        self._ready_event.wait(timeout=2.0)
        return self.active

    def stop(self) -> None:
        self._stop_event.set()
        self.active = False
        loop = self._loop
        ev = self._async_stop
        if loop is not None and loop.is_running() and ev is not None:
            try:
                loop.call_soon_threadsafe(ev.set)
            except Exception:
                pass
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=1.5)

    def subscription_summary(self) -> dict[str, Any]:
        """Aggregates active WS client subscription masks for demand-driven Hub cooking."""
        wants_fields = bool(self._field_queues)
        any_omit_b64 = False
        any_full_json = False
        field_specs: dict[str, Any] = {}
        for ws in list(self._frame_queues.keys()):
            sub = self._client_subs.get(ws) or {}
            if sub.get("omitLegacyBase64"):
                any_omit_b64 = True
            else:
                any_full_json = True
        for sub in list(self._client_subs.values()):
            f = sub.get("fields")
            if isinstance(f, dict) and f:
                wants_fields = True
                field_specs.update(f)
        return {
            "wantsBinaryFields": wants_fields,
            "fieldsClients": len(self._field_queues),
            "anyOmitLegacyBase64": any_omit_b64,
            "anyFullJsonFrames": any_full_json,
            "fieldSpecs": field_specs,
        }

    def has_field_subscribers(self) -> bool:
        return bool(self._field_queues)

    def broadcast_serialized(self, payload: str, lean_payload: str | None = None) -> None:
        """Called synchronously from `PerceptionRouter._broadcast()` with pre-serialized 60Hz frame JSON."""
        loop = self._loop
        if not self.active or loop is None or not loop.is_running() or not self._frame_queues:
            return
        try:
            loop.call_soon_threadsafe(self._enqueue_frames, payload, lean_payload)
        except Exception:
            pass

    def broadcast_fields_binary(self, stfd_bytes: bytes) -> None:
        """Broadcasts an `STFD/1` binary field packet to all `?channel=fields` / `frames+fields` clients."""
        loop = self._loop
        if not self.active or loop is None or not loop.is_running() or not self._field_queues or not stfd_bytes:
            return
        try:
            loop.call_soon_threadsafe(self._enqueue_fields, stfd_bytes)
        except Exception:
            pass

    def broadcast_control_serialized(self, payload: str) -> None:
        """Broadcasts a control-plane JSON event to all `?channel=control` and `?channel=all` WS clients."""
        loop = self._loop
        if not self.active or loop is None or not loop.is_running() or not self._control_queues:
            return
        try:
            loop.call_soon_threadsafe(self._enqueue_control, payload)
        except Exception:
            pass

    def _enqueue_frames(self, payload: str, lean_payload: str | None = None) -> None:
        for ws, q in list(self._frame_queues.items()):
            sub = self._client_subs.get(ws) or {}
            msg = lean_payload if (lean_payload is not None and sub.get("omitLegacyBase64")) else payload
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(msg)
            except Exception:
                pass

    def _enqueue_fields(self, stfd_bytes: bytes) -> None:
        for q in list(self._field_queues.values()):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(stfd_bytes)
            except Exception:
                pass

    def _enqueue_control(self, payload: str) -> None:
        for q in list(self._control_queues.values()):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(payload)
            except Exception:
                pass

    def status(self) -> dict[str, Any]:
        return {
            "available": self.available,
            "active": self.active,
            "port": self.bound_port,
            "clients": len(self._clients),
            "controlClients": len(self._control_queues),
            "fieldsClients": len(self._field_queues),
            "controlChannel": "control",
            "fieldsChannel": "fields",
            "binaryFieldsProtocol": "STFD/1",
        }

    @staticmethod
    def _resolve_channel(websocket: Any) -> str:
        req = getattr(websocket, "request", None)
        raw_path = getattr(req, "path", None) or getattr(websocket, "path", "/") or "/"
        parsed = urllib.parse.urlsplit(str(raw_path))
        qs = urllib.parse.parse_qs(parsed.query)
        ch = (qs.get("channel", ["frames"])[0] or "frames").strip().lower().replace(" ", "+").replace(",", "+")
        return ch if ch in ("frames", "control", "all", "fields", "frames+fields") else "frames"

    def _run_loop(self) -> None:
        import websockets

        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop

        def _process_request(connection: Any, request: Any) -> Any:
            if self._origin_checker is None:
                return None
            headers = getattr(request, "headers", None)
            origin = str(headers.get("Origin") or "").strip() if headers is not None else ""
            if origin and not self._origin_checker(origin):
                return connection.respond(HTTPStatus.FORBIDDEN, "Origin not allowed\n")
            return None

        async def _handler(websocket: Any) -> None:
            channel = self._resolve_channel(websocket)
            wants_frames = channel in ("frames", "all", "frames+fields")
            wants_control = channel in ("control", "all")
            wants_fields = channel in ("fields", "frames+fields")

            frame_q: asyncio.Queue[str] | None = asyncio.Queue(maxsize=2) if wants_frames else None
            ctrl_q: asyncio.Queue[str] | None = asyncio.Queue(maxsize=32) if wants_control else None
            field_q: asyncio.Queue[bytes] | None = asyncio.Queue(maxsize=1) if wants_fields else None
            send_lock = asyncio.Lock()

            self._clients.add(websocket)
            self._client_subs[websocket] = {
                "omitLegacyBase64": False,
                "fields": {"profile": "gpu-hq"} if wants_fields else None,
            }
            if frame_q is not None:
                self._frame_queues[websocket] = frame_q
            if ctrl_q is not None:
                self._control_queues[websocket] = ctrl_q
            if field_q is not None:
                self._field_queues[websocket] = field_q

            def _notify_subs_changed() -> None:
                if self._on_subscriptions_changed_cb is not None:
                    try:
                        self._on_subscriptions_changed_cb(self.subscription_summary())
                    except Exception:
                        pass

            _notify_subs_changed()

            async def _safe_send(data: str | bytes) -> None:
                async with send_lock:
                    await websocket.send(data)

            async def _drain_queue(q: asyncio.Queue[Any]) -> None:
                try:
                    while not self._stop_event.is_set():
                        msg = await q.get()
                        await _safe_send(msg)
                except Exception:
                    pass

            async def _receiver() -> None:
                try:
                    async for raw in websocket:
                        if not isinstance(raw, str):
                            continue
                        try:
                            parsed = json.loads(raw)
                        except ValueError:
                            continue
                        if not isinstance(parsed, dict):
                            continue
                        msg_type = parsed.get("type")
                        if msg_type == "ping":
                            if ctrl_q is not None:
                                try:
                                    ctrl_q.put_nowait(json.dumps({"type": "pong"}))
                                except asyncio.QueueFull:
                                    pass
                            continue
                        if msg_type == "subscribe":
                            sub = self._client_subs.setdefault(websocket, {})
                            if isinstance(parsed.get("omitLegacyBase64"), bool):
                                sub["omitLegacyBase64"] = parsed["omitLegacyBase64"]
                            if isinstance(parsed.get("fields"), dict):
                                sub["fields"] = dict(parsed["fields"])
                            elif parsed.get("fields") is None and "fields" in parsed:
                                sub["fields"] = None
                            if isinstance(parsed.get("modalities"), list):
                                sub["modalities"] = [str(m) for m in parsed["modalities"]]
                            if isinstance(parsed.get("signals"), list):
                                sub["signals"] = [str(s) for s in parsed["signals"]]
                            _notify_subs_changed()
                            await _safe_send(json.dumps({"type": "subscribed", "ok": True}))
                            continue
                        if msg_type == "osc.publish":
                            if self._on_osc_publish_cb is not None:
                                self._on_osc_publish_cb(parsed)
                            continue
                        if self._on_ingest_cb is not None:
                            self._on_ingest_cb(parsed)
                except Exception:
                    pass

            tasks: set[asyncio.Task[Any]] = set()
            try:
                # Guarantee hub.snapshot is ALWAYS delivered as frame #1 before draining
                # any updates queued in ctrl_q during snapshot construction (preventing a
                # late snapshot from ever overwriting newer state).
                if wants_control and self._on_control_connect_cb is not None:
                    snap = await asyncio.to_thread(self._on_control_connect_cb)
                    if isinstance(snap, dict):
                        await _safe_send(json.dumps(snap))

                tasks.add(asyncio.create_task(_receiver()))
                if frame_q is not None:
                    tasks.add(asyncio.create_task(_drain_queue(frame_q)))
                if ctrl_q is not None:
                    tasks.add(asyncio.create_task(_drain_queue(ctrl_q)))
                if field_q is not None:
                    tasks.add(asyncio.create_task(_drain_queue(field_q)))

                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            except Exception:
                pass
            finally:
                for t in tasks:
                    t.cancel()
                self._clients.discard(websocket)
                self._frame_queues.pop(websocket, None)
                self._control_queues.pop(websocket, None)
                self._field_queues.pop(websocket, None)
                self._client_subs.pop(websocket, None)
                _notify_subs_changed()

        async def _serve() -> None:
            stop_ev = asyncio.Event()
            self._async_stop = stop_ev
            try:
                async with websockets.serve(
                    _handler,
                    self.host,
                    self.port,
                    process_request=_process_request,
                    reuse_address=True,
                    ping_interval=30,
                    ping_timeout=60,
                ) as srv:
                    sockets = getattr(srv, "sockets", None) or []
                    if sockets:
                        self.bound_port = int(sockets[0].getsockname()[1])
                    else:
                        self.bound_port = self.port
                    self.active = True
                    self._ready_event.set()
                    if not self._stop_event.is_set():
                        await stop_ev.wait()
            except Exception:
                self.active = False
                self._ready_event.set()
            finally:
                self._async_stop = None

        try:
            loop.run_until_complete(_serve())
        except Exception:
            pass
        finally:
            self.active = False
            self._ready_event.set()
            try:
                loop.close()
            except Exception:
                pass
            self._loop = None
