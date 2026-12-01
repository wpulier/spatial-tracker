"""Low-latency 60Hz WebSocket Transport (:8771) hooking directly into PerceptionRouter._broadcast().

Zero duplicate Blackmagic/camera loops:
- Subscribes to `router.add_broadcast_listener()` so every SSE/native-ANE/VMC/Blackmagic frame
  is fanned out immediately to connected WebSocket clients with latest-frame-wins backpressure.
- Also accepts inbound JSON frame patches on `/ws/ingest` (or any client message) so companion
  iOS/Python workers can stream 60Hz skeletal telemetry over a persistent socket without HTTP
  per-frame overhead.
- Gracefully degrades (no-op) if `websockets` is not installed in a stdlib-only Python env.
"""
from __future__ import annotations

import asyncio
import json
import threading
from typing import Any, Callable


class WsTransport:
    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8771,
        on_ingest_cb: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self._on_ingest_cb = on_ingest_cb
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._async_stop: asyncio.Event | None = None
        self._stop_event = threading.Event()
        self._ready_event = threading.Event()
        self._clients: set[Any] = set()
        self._client_queues: dict[Any, asyncio.Queue[str]] = {}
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
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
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

    def broadcast_serialized(self, payload: str) -> None:
        """Called synchronously from `PerceptionRouter._broadcast()` with pre-serialized JSON."""
        loop = self._loop
        if not self.active or loop is None or not loop.is_running() or not self._client_queues:
            return
        try:
            loop.call_soon_threadsafe(self._enqueue_all, payload)
        except Exception:
            pass

    def _enqueue_all(self, payload: str) -> None:
        for q in list(self._client_queues.values()):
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
        }

    def _run_loop(self) -> None:
        import websockets

        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop

        async def _handler(websocket: Any) -> None:
            q: asyncio.Queue[str] = asyncio.Queue(maxsize=2)
            self._clients.add(websocket)
            self._client_queues[websocket] = q

            async def _sender() -> None:
                try:
                    while not self._stop_event.is_set():
                        msg = await q.get()
                        await websocket.send(msg)
                except Exception:
                    pass

            async def _receiver() -> None:
                try:
                    async for raw in websocket:
                        if not isinstance(raw, str) or not self._on_ingest_cb:
                            continue
                        try:
                            parsed = json.loads(raw)
                        except ValueError:
                            continue
                        if isinstance(parsed, dict):
                            self._on_ingest_cb(parsed)
                except Exception:
                    pass

            sender_task = asyncio.create_task(_sender())
            receiver_task = asyncio.create_task(_receiver())
            try:
                await asyncio.wait(
                    {sender_task, receiver_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
            finally:
                sender_task.cancel()
                receiver_task.cancel()
                self._clients.discard(websocket)
                self._client_queues.pop(websocket, None)

        async def _serve() -> None:
            stop_ev = asyncio.Event()
            self._async_stop = stop_ev
            try:
                async with websockets.serve(_handler, self.host, self.port) as srv:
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
