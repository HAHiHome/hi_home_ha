"""TV Control - 通过 MQTT+TLS 直连电视内嵌 Broker 的集成（HomeLink 服务）."""
import asyncio
import hashlib
import logging
from pathlib import Path

import voluptuous as vol

from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState, HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .apps import AppListManager
from .dashboard import AppIconView, remote_image_static_path
from .const import (
    APP_LAUNCH_TYPE_AUTO,
    APP_LAUNCH_TYPE_PACKAGE,
    CONF_APP_ID,
    CONF_DEVICE_ID,
    CONF_HOST,
    CONF_LAUNCH_TYPE,
    CONF_MQTT_PASSWORD,
    CONF_MQTT_USERNAME,
    CONF_PORT,
    DOMAIN,
    KEY_MAP,
    MQTT_PORT,
    MQTT_TOPIC_COMMAND,
    SERVICE_LAUNCH_APP,
    SERVICE_REFRESH_APPS,
    SERVICE_SEND_COMMAND,
)

_LOGGER = logging.getLogger(__name__)

PLATFORMS = ["remote", "media_player"]

# 本集成只通过配置条目（config entry）添加，不支持 YAML 配置；
# hassfest 要求实现了 async_setup 的集成声明 CONFIG_SCHEMA。
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

# 服务参数校验：放在 Python 注册侧才会真正生效（services.yaml 仅是 UI 元数据）
SCHEMA_SEND_COMMAND = vol.Schema(
    {
        vol.Required(CONF_DEVICE_ID): cv.string,
        vol.Required("command"): cv.string,
    }
)
SCHEMA_LAUNCH_APP = vol.Schema(
    {
        vol.Required(CONF_DEVICE_ID): cv.string,
        vol.Required(CONF_APP_ID): cv.string,
        vol.Optional(CONF_LAUNCH_TYPE, default=APP_LAUNCH_TYPE_AUTO): vol.In(
            [APP_LAUNCH_TYPE_AUTO, APP_LAUNCH_TYPE_PACKAGE]
        ),
    }
)
SCHEMA_REFRESH_APPS = vol.Schema({vol.Required(CONF_DEVICE_ID): cv.string})


def _find_entry_data(hass: HomeAssistant, target: str) -> dict | None:
    """按 device_id 或实体 entity_id 查找配置项运行时数据.

    target 三种格式都接受:
      · device_id 精确匹配（后端 MQTT topic 拼接用）
      · remote 实体 entity_id（data["entity"]，传输控按键）
      · media_player 实体 entity_id（data["media_player_entity_id"]，
        启动应用/刷新列表最常用的写法）

    注意：一个配置项会创建两个实体（remote + media_player），
    两个都要能命中，否则用户从状态页复制哪个都可能落空。
    """
    for data in hass.data.get(DOMAIN, {}).values():
        if isinstance(data, dict) and data.get(CONF_DEVICE_ID) == target:
            return data

    for data in hass.data.get(DOMAIN, {}).values():
        if not isinstance(data, dict):
            continue
        # remote 实体（遥控器）
        entity = data.get("entity")
        if entity is not None and entity.entity_id == target:
            return data
        # media_player 实体（应用列表/启动应用）
        if data.get("media_player_entity_id") == target:
            return data
    return None


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the TV Control component."""
    hass.data.setdefault(DOMAIN, {})
    if not hass.data[DOMAIN].get("_api_registered"):
        hass.http.register_view(AppIconView(hass))
        hass.data[DOMAIN]["_api_registered"] = True

    # 启动完成后再尝试注册模块；配置条目加载时也会调用，注册锁保证只完成一次。
    async def _setup_frontend(_event=None):
        await _async_register_frontend(hass)

    if hass.state == CoreState.running:
        await _setup_frontend()
    else:
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, _setup_frontend)

    return True


def _frontend_module_url(frontend_dir: Path) -> str:
    """在线程池读取前端模块并生成内容版本，避免重启升级后继续加载旧入口。"""
    digest = hashlib.sha256()
    digest.update(b"hi_home.js")
    digest.update((frontend_dir / "hi_home.js").read_bytes())
    return f"/hi_home_static/hi_home.js?v={digest.hexdigest()[:12]}"


async def _async_register_frontend(hass: HomeAssistant) -> None:
    """通过官方前端扩展加载模块，不读取或修改 Lovelace 配置与资源集合。"""
    domain_data = hass.data.setdefault(DOMAIN, {})
    async with domain_data.setdefault("_frontend_lock", asyncio.Lock()):
        if domain_data.get("_frontend_registered"):
            return

        component_dir = Path(__file__).parent
        frontend_dir = component_dir / "frontend"
        try:
            module_url = await hass.async_add_executor_job(_frontend_module_url, frontend_dir)
        except OSError as exc:
            _LOGGER.warning("[Frontend] 读取前端模块失败: %s", exc)
            return

        if not domain_data.get("_static_registered"):
            try:
                await hass.http.async_register_static_paths(
                    [
                        StaticPathConfig("/hi_home_static", str(frontend_dir), False),
                        remote_image_static_path(component_dir),
                    ]
                )
                domain_data["_static_registered"] = True
            except Exception as exc:  # noqa: BLE001
                _LOGGER.warning("[Frontend] 注册静态路径失败: %s", exc)
                return

        try:
            frontend.add_extra_js_url(hass, module_url)
        except Exception as exc:  # noqa: BLE001
            _LOGGER.warning("[Frontend] 注册前端模块失败: %s", exc)
            return
        # 模块属于整个集成；卸载某台电视不移除，避免影响其他电视与现有卡片。
        domain_data["_frontend_url"] = module_url
        domain_data["_frontend_registered"] = True
        _LOGGER.info("[Frontend] 自定义卡片模块已注册: %s", module_url)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up TV Control from a config entry."""
    hass.data.setdefault(DOMAIN, {})

    # 注册集成自带的前端资源（自定义遥控器卡片），只需在首次加载时执行一次。
    await _async_register_frontend(hass)

    device_id = entry.data[CONF_DEVICE_ID]
    host = entry.data[CONF_HOST]
    mqtt_username = entry.data[CONF_MQTT_USERNAME]
    mqtt_password = entry.data[CONF_MQTT_PASSWORD]
    port = entry.data.get(CONF_PORT, MQTT_PORT)  # mDNS TXT port，37771 为保底值
    # 新指令集：sendkey topic 固定，不再按 device_id 拼接
    command_topic = MQTT_TOPIC_COMMAND

    # app_manager：应用列表缓存与 getapps/launchapp 调度（remote 建连后注入发布通道）
    # 先把上次成功获取的应用列表从 .storage 恢复出来，电视离线或 MQTT 未连通时
    # 实体 source_list 与仪表盘应用宫格仍可展示最后一次数据，而不是空占位。
    app_manager = AppListManager(hass, device_id)
    await app_manager.async_load_cache()

    # 存储配置数据，供 remote 平台创建实体时使用
    hass.data[DOMAIN][entry.entry_id] = {
        CONF_DEVICE_ID: device_id,
        CONF_HOST: host,
        CONF_MQTT_USERNAME: mqtt_username,
        CONF_MQTT_PASSWORD: mqtt_password,
        "port": port,
        "command_topic": command_topic,
        "app_manager": app_manager,
    }

    # 注册发送指令的服务
    async def handle_send_command(call) -> None:
        """处理发送指令的服务调用.

        通过查找对应的实体来发送指令，统一出口。
        target 字段同时接受 device_id 和 entity_id 两种格式，
        具体匹配顺序见 _find_entry_data。
        """
        target = call.data[CONF_DEVICE_ID]
        command = call.data["command"]

        # 按键名归一：命中映射表的取表内值，目前只有历史别名 KEY_RETURNS 会被改成 KEY_BACK
        if command in KEY_MAP:
            payload = KEY_MAP[command]
            if payload != command:
                _LOGGER.info("Key mapped: %s -> %s", command, payload)
        else:
            # 不在映射表中的按键，原样发送并记录警告便于排查
            _LOGGER.warning("Unknown key '%s', sending as-is", command)
            payload = command

        entry_data = _find_entry_data(hass, target)
        if entry_data is None:
            # 抛异常而不是静默 return：前端“执行动作”会直接红字提示，
            # 避免用户以为指令发了而电视没反应
            raise HomeAssistantError(
                f"未找到电视 {target}（可填 device_id、remote.xxx 或 media_player.xxx）"
            )

        entity = entry_data.get("entity")
        if entity is None:
            raise HomeAssistantError(f"电视 {target} 的遥控实体尚未就绪")

        _LOGGER.info("Sending command to TV %s: %s", target, payload)
        await entity.async_send_command([payload])

    async def handle_launch_app(call) -> None:
        """处理启动应用的服务调用（app_id 支持应用名或包名，不支持深链）."""
        target = call.data[CONF_DEVICE_ID]
        app_id = call.data[CONF_APP_ID]
        launch_type = call.data.get(CONF_LAUNCH_TYPE, APP_LAUNCH_TYPE_AUTO)

        entry_data = _find_entry_data(hass, target)
        if entry_data is None:
            raise HomeAssistantError(
                f"未找到电视 {target}（可填 device_id、remote.xxx 或 media_player.xxx）"
            )

        manager = entry_data.get("app_manager")
        if manager is None:
            raise HomeAssistantError(f"电视 {target} 的应用管理器尚未就绪")

        _LOGGER.info("Launching app on TV %s: %s (%s)", target, app_id, launch_type)
        if not await manager.async_launch_app(app_id, launch_type):
            raise HomeAssistantError(
                f"启动应用失败：电视 {target} 的连接尚未就绪（请检查连接状态）"
            )

    async def handle_refresh_apps(call) -> None:
        """处理刷新应用列表的服务调用：重新发 getapps 并等待回推."""
        target = call.data[CONF_DEVICE_ID]

        entry_data = _find_entry_data(hass, target)
        if entry_data is None:
            raise HomeAssistantError(
                f"未找到电视 {target}（可填 device_id、remote.xxx 或 media_player.xxx）"
            )

        manager = entry_data.get("app_manager")
        if manager is None:
            raise HomeAssistantError(f"电视 {target} 的应用管理器尚未就绪")

        if not await manager.async_request_apps():
            _LOGGER.warning("TV %s did not report app list", target)

    if not hass.services.has_service(DOMAIN, SERVICE_SEND_COMMAND):
        hass.services.async_register(
            DOMAIN, SERVICE_SEND_COMMAND, handle_send_command, schema=SCHEMA_SEND_COMMAND
        )
    if not hass.services.has_service(DOMAIN, SERVICE_LAUNCH_APP):
        hass.services.async_register(
            DOMAIN, SERVICE_LAUNCH_APP, handle_launch_app, schema=SCHEMA_LAUNCH_APP
        )
    if not hass.services.has_service(DOMAIN, SERVICE_REFRESH_APPS):
        hass.services.async_register(
            DOMAIN, SERVICE_REFRESH_APPS, handle_refresh_apps, schema=SCHEMA_REFRESH_APPS
        )

    # 转发到平台，创建实体
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        hass.data[DOMAIN].pop(entry.entry_id, None)
    return unload_ok


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """迁移旧版本配置项.

    版本 5 之前的条目补齐 port（电视端 mDNS TXT 广播的 MQTT 端口），
    旧条目一律按 37771 保底值；已废弃的仪表盘字段不再新增，旧条目原有字段保留。
    """
    if entry.version >= 5:
        return True

    data = {**entry.data}
    data.setdefault(CONF_PORT, MQTT_PORT)

    hass.config_entries.async_update_entry(entry, data=data, version=5)
    _LOGGER.info("Migrated hi_home config entry %s to version 5", entry.entry_id)
    return True
