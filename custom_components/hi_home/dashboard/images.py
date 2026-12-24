"""注册集成自带素材的静态路径，不向用户 www 目录复制文件。"""
from pathlib import Path

from homeassistant.components.http import StaticPathConfig


def remote_image_static_path(component_dir: Path) -> StaticPathConfig:
    """只暴露 images 子目录，避免证书与其他组件文件成为公开资源。"""
    return StaticPathConfig("/hi_home_images", str(component_dir / "images"), False)
