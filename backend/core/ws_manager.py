"""Thread-safe async WebSocket connection and progress event broadcaster."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Dict, List, Optional, Set

from fastapi import WebSocket

logger = logging.getLogger("omnicut.ws")


class WebSocketManager:
    def __init__(self) -> None:
        self._connections: Set[WebSocket] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._last_emit_by_task: Dict[str, float] = {}
        self._throttle_interval_sec: float = 0.08  # ~12.5 FPS updates max per task

    def set_event_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections.add(websocket)
        logger.info("WebSocket client connected (%d active)", len(self._connections))

    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.discard(websocket)
        logger.info("WebSocket client disconnected (%d active)", len(self._connections))

    async def broadcast(self, message: Dict[str, Any]) -> None:
        if not self._connections:
            return
        stale: List[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._connections.discard(ws)

    def broadcast_from_thread(
        self,
        message: Dict[str, Any],
        *,
        throttle_key: Optional[str] = None,
        force: bool = False,
    ) -> None:
        """Schedule a WebSocket broadcast safely from a background worker thread."""
        if not self._loop or self._loop.is_closed():
            return

        if throttle_key and not force:
            now = time.monotonic()
            last = self._last_emit_by_task.get(throttle_key, 0.0)
            if (now - last) < self._throttle_interval_sec:
                return
            self._last_emit_by_task[throttle_key] = now
        elif throttle_key and force:
            self._last_emit_by_task[throttle_key] = time.monotonic()

        asyncio.run_coroutine_threadsafe(self.broadcast(message), self._loop)


ws_manager = WebSocketManager()
