"""HiHome 前端辅助接口：应用图标鉴权视图与遥控器素材路径；不读写仪表盘。"""
from .apps_card import AppIconView
from .images import remote_image_static_path

__all__ = ["AppIconView", "remote_image_static_path"]
