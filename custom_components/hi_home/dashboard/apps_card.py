"""电视应用图标的鉴权视图；不创建、更新或清理 Lovelace 配置。"""
from pathlib import Path
import re

from aiohttp import web

from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

from ..apps import icon_content_type
from ..const import APP_ICON_DIR, APP_ICON_MAX_BYTES, APP_ICON_URL_PREFIX


class AppIconView(HomeAssistantView):
    """只向已登录用户提供私有缓存中的栅格图片。"""

    url = f"{APP_ICON_URL_PREFIX}/{{cache_key}}/{{filename}}"
    name = "api:hi_home:icons"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._root = Path(hass.config.path(".storage")) / APP_ICON_DIR

    def _read_icon(self, cache_key: str, filename: str) -> bytes:
        """所有路径解析、文件检查及读取均在线程池内执行。"""
        root = self._root.resolve()
        path = (root / cache_key / filename).resolve(strict=True)
        if path.parent != root / cache_key:
            raise ValueError("图标路径不在设备缓存目录内")
        with path.open("rb") as stream:
            data = stream.read(APP_ICON_MAX_BYTES + 1)
        if len(data) > APP_ICON_MAX_BYTES or icon_content_type(data) is None:
            raise ValueError("不是有效的栅格图标")
        return data

    async def get(self, request: web.Request, cache_key: str, filename: str) -> web.Response:
        """鉴权由 HomeAssistantView 执行；URL 仅允许固定长度哈希。"""
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key) or not re.fullmatch(
            r"[0-9a-f]{64}\.png", filename
        ):
            raise web.HTTPNotFound
        try:
            data = await self._hass.async_add_executor_job(self._read_icon, cache_key, filename)
        except (OSError, ValueError):
            raise web.HTTPNotFound from None
        return web.Response(
            body=data,
            content_type=icon_content_type(data),
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )
