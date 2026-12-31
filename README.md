# HiHome (hi_home)

Home Assistant custom integration for TVs running the HomeLink service: automatic LAN discovery, PIN-based pairing, MQTT over TLS remote control, app launcher, and an automatically loaded remote card with a post-binding notification guiding manual addition.

把运行 **HomeLink** 服务的电视接入 Home Assistant 的自定义集成：局域网自动发现、PIN 码安全配对、MQTT over TLS 加密遥控、真实应用列表与启动，并在绑定完成后通过通知提示用户从卡片选择器手动添加「HiHome 遥控器」；不会自动修改用户仪表盘。

## 功能特性

- **自动发现**：自动扫描局域网内运行 HomeLink 的电视，无需手动填写 IP；未广播或扫描不到时可手动输入 IP 继续绑定
- **安全配对**：在电视端查看 PIN 码即可完成绑定，配对后通信自动加密
- **遥控实体（remote）**：提供遥控实体，显示连接状态，断线自动重连
- **遥控器卡片**：集成自动加载自定义卡片模块，无需手动配置资源；绑定完成后通过 Home Assistant 通知提示前往仪表盘卡片选择器手动添加 **HiHome 遥控器**，不会自动改动仪表盘
- **图标隐私**：应用图标存储在私有缓存中，只有登录后才能读取；素材不再复制到用户的 `www` 目录
- **媒体播放器实体（media_player）**：展示电视真实应用列表，可直接选应用启动；电视离线时显示上次缓存的列表
- **三个服务**：`send_command`（发送按键）、`launch_app`（启动应用）、`refresh_apps`（刷新应用列表），详见下文「服务说明」

> Requires the HomeLink TV app **1.00.00.026.0** or newer (minimum supported and verified version). The matching TV APK is publicly available in this repository's [release 1.0.3 assets](https://github.com/HAHiHome/hi_home_ha/releases/download/1.0.3/HomeLink-1.00.00.026.0.apk).

## 环境要求

- Home Assistant（Home Assistant OS / Supervised / Container 均可）
- 电视与 Home Assistant 在**同一局域网**（网络需允许 UDP 5353 多播；Docker 用户请使用 host 网络模式）
- 电视端已安装并运行 **HomeLink** 服务，版本 **不低于 1.00.00.026.0**（最低支持并验证的公开版本；电视端应用显示为 **HiHome**，也可从「Hi投屏」的 **HomeAssistant** 卡片进入）
  - 该版本使用本集成所需的 `/hi_home_ha/...` MQTT topic；旧版本仍使用旧 topic，可能表现为能发现电视、能通过 PIN 绑定，但按键和应用列表均无响应
  - **获取方式**：从本仓库 Release 公开下载 [HomeLink-1.00.00.026.0.apk](https://github.com/HAHiHome/hi_home_ha/releases/download/1.0.3/HomeLink-1.00.00.026.0.apk)，在电视上安装或更新后打开
  - **支持范围**：面向海信 Android 电视（Android 7.0 / API 24 及以上）；目前实机验证为中国大陆地区的海信 Android 电视（mDNS 上报型号 `VIDAA_TV`）。其它海信 Android 型号与地区未验证；非 Android 电视、其它品牌电视或不允许安装该应用的固件不支持

## 安装

### 方式一：HACS（推荐）

1. 打开 HACS → 右上角菜单（⋮）→ **自定义仓库 / Custom repositories**
2. 仓库地址填入 `https://github.com/HAHiHome/hi_home_ha`，类别选择 **集成 / Integration**
3. 添加后在 HACS 中搜索 **HiHome** 安装
4. 重启 Home Assistant

### 方式二：手动安装

1. 在本仓库 Releases 页面下载最新版本
2. 将 `custom_components/hi_home` 整个文件夹放入你的 `config/custom_components/` 目录
3. 重启 Home Assistant

## 配置使用

1. 设置 → 设备与服务 → 添加集成 → 搜索 **HiHome**
2. 等待自动扫描（约 5 秒），在列表中选中要添加的电视
3. 在电视端打开「Hi投屏」应用，选择 **HomeAssistant** 卡片，查看 PIN 码并填入表单
4. 完成绑定，相关实体可在自动化中使用。绑定不会修改仪表盘，完成后会收到一条 Home Assistant 通知，提示前往仪表盘卡片选择器手动添加 **HiHome 遥控器**
5. 按下一节步骤添加遥控器卡片

绑定后大约 5~10 秒，电视会自动同步应用列表，媒体播放器实体与仪表盘中的应用宫格随之刷新。

## 添加遥控器卡片

1. 安装或升级后重启 Home Assistant，再刷新浏览器页面。集成会自动加载 HiHome 卡片模块，无需开启高级模式、手动添加资源或填写 YAML
2. 打开要添加遥控器的仪表盘，点击右上角编辑 → 添加卡片
3. 在卡片选择器中搜索或选择 **HiHome 遥控器**
4. 在图形化配置的下拉框中选择刚绑定的电视并保存，无需手写实体 ID；卡片内显示电视名称，始终保留「遥控器 / 应用」页签；暂无应用时显示中文提示，收到列表后自动恢复宫格

原 **HiHome 添加遥控器分区** 卡片已从卡片选择器移除；若旧仪表盘中还保存了它，请手动删除该卡片，不影响已有的 HiHome 遥控器卡片。

模块自动加载不等于自动添加卡片。设备页的系统「添加到仪表盘」仍生成 HA 默认卡片；要使用自定义遥控器，请从卡片选择器手动选择 **HiHome 遥控器**。集成不会创建、修改或删除用户的仪表盘与卡片。

也可直接手动添加卡片：

```yaml
type: custom:hi_home-remote
entity: remote.your_tv
media_player: media_player.your_tv
```

优先通过 UI 下拉框选择电视，集成会自动填入 `entity` 与 `media_player`。手工 YAML 也可只填 `entity`，卡片会尝试通过同电视的公开状态关联媒体实体，兼容实体分别改名。标题优先使用可选 `title`，未指定时使用关联实体的显示名称。

卡片始终限制在自身分区内；已移除全视图覆盖，旧 `full_bleed` 配置会被忽略，不再查找或操作 HA 内部视图容器。

### 从旧版升级

- 已有仪表盘及卡片全部保留，不会自动迁移、替换或删除；旧版手动添加的「HiHome 添加遥控器分区」卡片已不再注册，请手动删除该过期卡片
- 旧版手动添加的 HiHome JS 资源不会被自动修改；无需再次添加。确认自动加载正常后，可在 HA 的资源设置中自行移除对应 HiHome 资源，保留其他资源
- 模块通过官方 `frontend.add_extra_js_url()` 加载；不会写入 Lovelace 资源集合。某台电视卸载不会移除共享模块，避免影响其他电视的卡片
- 老缓存中应用名仍可恢复；旧 `/local/` 图标 URL 不再使用，电视再次回推图标后自动保存到 `.storage/hi_home/icons/<设备哈希>/`
- **旧版遗留的 `www/hi_home/apps` 文件仍可能被未登录访问。**请先备份并核对该目录，确认都是旧集成生成的图标后手动清理；新版不会自动删除用户目录中的文件
- 旧版孤儿仪表盘文件不再由集成直接改写，若存在空白视图，请通过 HA 编辑界面恢复

## 常见问题


| 现象                         | 排查方向                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 扫描不到电视（5 秒内无响应） | 电视端只在 HomeLink 服务运行后才对外广播；确认电视已开机、HomeLink 已打开，且 HA 与电视同网段、允许 UDP 5353 多播（Docker 需 host 网络；诊断时可核对 mDNS 服务） |
| 发现到设备但提示不可用       | 该设备广播的端口没有在监听，可用`nc -zv <电视IP> 37771` 验证；全部设备都不可达时会转入手动输入 IP                                                                |
| PIN 码验证失败               | 回到电视端「Hi投屏」应用，选择 HomeAssistant 卡片重新查看 PIN 码后再试                                                                                           |
| 能完成绑定但按键、应用列表无响应 | 电视端 HomeLink 版本低于 1.00.00.026.0，仍在使用旧 MQTT topic；请按「环境要求」升级到公开提供的版本后重试                                                            |
| 该电视已绑定、无法再次添加   | 已绑定的电视不会出现在可选列表里（会转入手动输入 IP 表单并列出已绑定设备）；如需重新绑定，先在「设置 → 设备与服务」删除该条目                                   |
| 应用列表为空或应用宫格不刷新 | 确认 MQTT 已连接；在开发者工具中调用`hi_home.refresh_apps` 手动刷新。若电视离线，会展示上一次成功获取的缓存列表，电视恢复后自动切回实时数据                      |
| 绑定后没有看到提示或找不到卡片 | 查看 Home Assistant 右下角通知，确认已按提示手动添加；首次安装或升级后请刷新浏览器页面，让卡片模块加载后才会出现在卡片选择器。若旧仪表盘中还保留「HiHome 添加遥控器分区」卡片，请手动删除 |

## 服务说明

### `hi_home.send_command`


| 字段        | 必填 | 说明                                                           |
| ----------- | ---- | -------------------------------------------------------------- |
| `device_id` | 是   | 目标电视的 device_id 或 entity_id                              |
| `command`   | 是   | 按键名称，如`KEY_OK`、`KEY_POWER`、`KEY_UP`、`KEY_VOLUMEUP` 等 |

支持的按键：`KEY_POWER`、`KEY_HOME`、`KEY_MENU`、`KEY_BACK`（返回）、`KEY_RETURNS`、`KEY_JUBAO`、`KEY_VOLUMEDOWN`、`KEY_VOLUMEUP`、`KEY_MUTE`、`KEY_UP`、`KEY_DOWN`、`KEY_LEFT`、`KEY_RIGHT`、`KEY_OK`、`KEY_SOURCE`、`KEY_AV`

### `hi_home.launch_app`


| 字段        | 必填 | 说明                                         |
| ----------- | ---- | -------------------------------------------- |
| `device_id` | 是   | 目标电视的 device_id 或 entity_id            |
| `app_id`    | 是   | 应用名（如爱奇艺）或包名（`com.qiyi.video`） |

### `hi_home.refresh_apps`

仅需 `device_id`（目标电视的 device_id 或 entity_id），重新拉取应用列表并更新实体状态，前端卡片据此刷新宫格，不改写仪表盘。

## 反馈

使用中遇到问题，欢迎在本仓库 [Issues](https://github.com/HAHiHome/hi_home_ha/issues) 中反馈。

## 维护者

发版流程（改 `manifest.json` 版本号 → 两个 CI 全绿 → 发布 GitHub Release）与 HACS 默认收录的 PR 提交流程、CI 失败对照表，见 [CONTRIBUTING.md](CONTRIBUTING.md)。
