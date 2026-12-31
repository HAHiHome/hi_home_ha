# 维护者指南（Contributing）

本文档面向仓库维护者，说明本集成的**发版流程**、**HACS 收录 PR 流程**，以及 CI 校验的常见失败与修法。面向使用者的安装/配置说明见 [README](README.md)。

---

## 1. 仓库结构与硬性约定

```
custom_components/hi_home/
├── manifest.json          # 必须：domain/name 在最前，其余键按字母序
├── strings.json           # 英文基准（唯一文案源）
├── translations/
│   ├── en.json            # 与 strings.json 内容保持一致
│   └── zh-Hans.json       # 简体中文翻译
├── brand/                 # 品牌图片，规范见 1.1
├── services.yaml          # 服务 UI 元数据（非必需，缺失不影响 CI）
└── *.py
hacs.json                  # 至少含 name
LICENSE                    # 必须是 OSI 认可、GitHub 可识别的许可证
.github/workflows/         # hacs.yml + hassfest.yml
```

不可违反的几条：

- `manifest.json` 的键顺序必须是 `domain` → `name` → 其余**字母序**，否则 hassfest 报 `Manifest keys are not sorted correctly`
- 实现了 `async_setup` 就必须定义 `CONFIG_SCHEMA`（本集成用 `cv.config_entry_only_config_schema(DOMAIN)`）
- 集成不读写、不自动修改用户仪表盘，也不操作 `hass.data["lovelace"]`、私有集合或 Lovelace 存储；遥控器卡片只能由用户在卡片选择器中手动添加
- 翻译文案**不能出现 `<` / `>`**（hassfest 的 HTML 检查会把 `<TV name>` 之类当成标签）
- 本集成只能有一个 `custom_components/<domain>/` 目录，全部文件必须在里面
- HACS Action **不要加 `ignore`**：默认收录要求零 error、零 ignore
- `manifest.json` 里**同一个键不能出现两次**：JSON 允许重复键但后者静默覆盖前者，hassfest 只报排序错、不报重复，合并冲突后极易留下两个 `version`

### 1.1 brand 图片规范

HA 2026.3.0 起支持集成自带 `brand/` 目录，优先级高于 [home-assistant/brands](https://github.com/home-assistant/brands) 仓库。

| 文件名 | 尺寸 | 用途 |
|---|---|---|
| `icon.png` | 256×256 | 必需，列表/卡片图标 |
| `icon@2x.png` | 512×512 | 高分屏图标 |
| `dark_icon.png` | 256×256 | 深色模式图标 |
| `dark_icon@2x.png` | 512×512 | 深色模式高分屏 |
| `logo.png` | 横版，宽 > 高 | 详情页标志 |
| `logo@2x.png` | 2 倍 | 同上高分屏 |
| `dark_logo.png` / `dark_logo@2x.png` | 同上 | 深色模式横版 |

要点：

- 只接受 **PNG**，不接受 SVG
- `hassfest` 的检查项是 `BRAND_IMAGES`。本仓库 CI 里它是 warning；但 **hacs/default 对新收录的集成把该 warning 当 error**（`checks.yml` 里 grep 到 `[WARNING] [BRAND_IMAGES]` 直接 `exit 1`）
- 缺 `logo*` 会回退到 `icon*`，缺 `dark_*` 会回退到非 dark 版本，因此**只提供 `icon.png` 也不会失败**
- 内容完全相同的文件不算冗余（`dark_icon@2x.png` 与 `icon@2x.png` 用同一张图是允许的）

---

## 2. 提发版前：本地自检

```bash
# 1) manifest 合法性 + 键顺序
python3 -c "
import json
m=json.load(open('custom_components/hi_home/manifest.json'))
k=list(m.keys())
print('JSON OK, domain/name first:', k[0]=='domain' and k[1]=='name')
print('rest alphabetical:', k[2:]==sorted(k[2:]))
print('version:', m['version'])
"

# 2) 语法
python3 -m py_compile custom_components/hi_home/__init__.py

# 3) 三份翻译文件 key 路径、占位符、HTML 三重一致
python3 -c "
import json,re
def paths(d,p=''):
    r=set()
    for k,v in d.items():
        q=p+'/'+k; r.add(q); r|=paths(v,q) if isinstance(v,dict) else set()
    return r
def leaves(d,p=''):
    o={}
    for k,v in d.items():
        o.update(leaves(v,p+'/'+k) if isinstance(v,dict) else {p+'/'+k:v})
    return o
fs=['custom_components/hi_home/strings.json',
    'custom_components/hi_home/translations/en.json',
    'custom_components/hi_home/translations/zh-Hans.json']
ds=[json.load(open(f,encoding='utf-8')) for f in fs]
base=paths(ds[0])
for f,d in zip(fs,ds):
    ph=sorted(set(re.findall(r'\{(\w+)\}',json.dumps(d,ensure_ascii=False))))
    html=[k for k,v in leaves(d).items() if isinstance(v,str) and ('<' in v or '>' in v)]
    print(f, '| symdiff:', sorted(paths(d)^base), '| placeholders:', ph, '| html-like:', html)
print('en == strings:', ds[0]==ds[1])
"
```

```bash
# 4) brand 图片规格（尺寸、色彩模式、是否真为 PNG）
python3 -c "
from PIL import Image
import pathlib
for p in sorted(pathlib.Path('custom_components/hi_home/brand').glob('*.png')):
    im=Image.open(p)
    print(f'{p.name:20s} {im.size[0]}x{im.size[1]} {im.mode} {im.format}')
"
```

四项都干净（`symdiff` 为 `[]`、`html-like` 为 `[]`、`en == strings: True`、brand 全为 256 或 512 的 PNG）再提发版。

---

## 3. 发版流程

### 3.1 常规发版（每次更新都走一遍）

1. 修改 `custom_components/hi_home/manifest.json` 的 `version`（如 `1.0.0` → `1.0.1`），完成 3.5 的发布前验收，并在 Release notes 中写明升级注意事项
2. 提交并推送 `main`
3. 等两个 workflow 变绿：
   - `HACS Action`（`.github/workflows/hacs.yml`）
   - `Hassfest`（`.github/workflows/hassfest.yml`）
4. **在同一提交上**发布 GitHub Release（见 3.2）
5. 发布后核对 tag 指向的提交里版本号正确

> 顺序不能颠倒：HACS 官方要求"先让 Action 跑绿，再创建完整 Release"。

### 3.2 创建 Release

Releases → **Draft a new release**：

| 字段 | 填法 |
|---|---|
| Choose a tag | 输入与 manifest 一致的版本（`1.0.0` 或 `v1.0.0`），选 **Create new tag ... on publish** |
| Target | `main` |
| Release title | `HiHome <version>` |
| Previous tag / Generate release notes | 保持 `Auto`，首次发版不用点生成 |
| Description | 见下方模板 |
| Attach binaries | 留空（HACS 直接从 tag 源码取 `custom_components/`） |
| Release label | 选 `None`，**不要勾 Pre-release** |
| Set as the latest release | 保持默认（首次发布自动成为 latest） |

Release notes 模板：

```markdown
## HiHome <version>

### Highlights
- ...

### Installation
HACS -> Custom repositories -> `https://github.com/HAHiHome/hi_home_ha` -> category **Integration**

### Requirements
- The TV runs the HomeLink service (HiHome TV app) **1.00.00.026.0 or newer** and is on the same LAN as Home Assistant
- Publicly available TV APK: https://github.com/HAHiHome/hi_home_ha/releases/download/1.0.3/HomeLink-1.00.00.026.0.apk
- UDP 5353 multicast allowed (Docker users need host networking)

### 升级注意事项
- 旧版 `config/www/hi_home/apps` 图标可能仍可被未登录访问；先备份并核对，只人工清理确认属于旧集成的文件，新版不自动删除用户目录
- 绑定仅创建实体和凭据，不会读写或自动修改仪表盘；绑定成功后通过 Home Assistant 通知提示用户从卡片选择器手动添加 **HiHome 遥控器**
- 卡片模块自动加载，无需手动添加资源；安装或升级后重启 HA 并刷新浏览器，再从仪表盘卡片选择器手动添加 **HiHome 遥控器**
- 旧版「HiHome 添加遥控器分区」卡片已从选择器移除，若旧仪表盘中保存过该卡片，请手动删除
- 已移除全视图覆盖，旧 `full_bleed` 配置被忽略；其他分区不会被遥控器背景覆盖
```

按实际发布版本更新以上说明；代码已移除 `full_bleed` 的内部 DOM 依赖，但模块自动加载及卡片渲染仍需真实 HA 验收，不得把本地隔离测试写成实机通过。

### 3.3 发版后核对

```bash
git fetch origin --tags --quiet
git ls-remote --tags origin                      # 应出现 refs/tags/<version>
git show <version>:custom_components/hi_home/manifest.json | grep version
```

三条必须一致：远端 tag 存在、tag 指向通过两个 CI 且完成验收的发布提交、tag 内 `version` 与 tag 名对应。

### 3.4 版本号与 tag 约定

- `manifest.json` 的 `version` 是 HACS 判断"是否有更新"的依据，Release tag 必须与之一致
- tag 风格（`1.0.0` 或 `v1.0.0`）任选，但**必须长期统一**，HACS 两种都能解析
- 只有 tag、没有 Release：HACS 会退化为用默认分支 commit 短哈希当版本，收录检查的 `Check releases` 也会失败

### 3.5 发布前验收与升级注意事项

逐项记录目标 HA 版本、待发布提交、测试结果和证据；以下清单是验收要求，不表示已经通过。

| 检查项 | 发布前验收 | 限制与注意事项 |
|---|---|---|
| 自带静态素材 | 在真实 HA 不手动添加资源，重启并刷新浏览器；确认自动加载 `/hi_home_static/hi_home.js?v=<内容版本>`，只有 HiHome 遥控器卡片出现在选择器中，`/hi_home_images/remote/` 素材加载成功 | Python 仅调用官方 `frontend.add_extra_js_url()`；不写 Lovelace 资源集合或用户 `www`；仅暴露 `frontend/` 和 `images/`，不得暴露组件根目录或证书 |
| 应用图标鉴权 | 确认图标写入 `.storage/hi_home/icons`；登录后可读取有效图标，未登录直接请求 `/api/hi_home/icons/...` 被拒绝（401）；旧 `/local/` URL 不再复用 | 本地替身测试不能证明真实 HA 的 HTTP 鉴权已经生效 |
| 旧版公开图标 | 升级前备份并核对旧 `config/www/hi_home/apps`，确认哪些文件由旧集成生成；人工清理后确认对应旧 URL 不再可访问 | 新代码不再写入 `www` 不代表旧文件已消失；禁止整目录盲删或由集成自动删除用户文件 |
| 绑定后提示与手动添加卡片 | 新绑定成功后创建一条持久通知，提示前往仪表盘卡片选择器手动添加 **HiHome 遥控器**；对比绑定前后配置，确认集成未修改任何仪表盘或卡片 | 仅调用 Home Assistant 通知，不读写 Lovelace、不自动创建分区；失败、重复绑定、重载、重启均不发送新通知；`manifest.json` 不再声明 `lovelace` / `websocket_api`；旧添加助手卡片不注册 |
| 电视标题与应用入口 | 确认卡片显示电视名称；两种页签始终可见；空列表显示中文提示，收到应用后自动恢复宫格；分别改名两种实体后仍关联正确电视 | 只在自有卡片内显示标题，不改用户已有分区标题；通过自有公开状态属性 `remote_entity_id` 关联，不读取 HA 内部注册表；应用名称变化应局部刷新 |
| 卡片范围与旧 `full_bleed` | 在包含其他卡片的视图中验证遥控器局限于自身分区；旧配置仍有 `full_bleed: true` 时也不遮挡其他卡片 | 全视图覆盖、内部视图容器查找及其 ResizeObserver 已删除；不修改用户旧 YAML，旧开关被忽略 |
| 文件系统操作 | 证书检查、SSL 构建、图标读写和路径检查在线程池执行；真实 HA 运行时检查日志，无相关阻塞 I/O 告警 | 不恢复旧孤儿仪表盘文件迁移、后台扫盘或清理用户 section 的逻辑 |

本次本地核验记录：源码版本为 `1.0.3`，`python3 -m py_compile` 与 manifest/翻译 JSON 校验通过；该轮按维护者要求未重新运行 `HomeAssistant/test` 隔离测试套件。以后发版须重新运行并更新记录。本地通过不代表真实 HA、电视、HTTP 鉴权、HACS / Hassfest CI 或 GitHub Release 已完成。

自动加载的额外验收：模块读取和内容版本计算在线程池执行；并发启动/多设备加载只注册一次；失败后可重试；卸载一台电视不移除共享模块。旧手动 HiHome 资源不得自动删改，应测试旧资源与自动入口共存时卡片不重复注册。资源 URL 可访问不等于模块已执行，必须确认浏览器请求和 `customElements.get("hi_home-remote")` 正常、`customElements.get("hi_home-dashboard-setup")` 未注册，且卡片选择器不再列出旧添加助手；安全模式不作为自定义模块加载验收环境。

发布判定：完成上述验收并如实说明剩余风险 → 提交并推送 → 等待同一发布提交的两个 CI 全绿 → 创建完整 Release → 核对 tag / 版本 / 提交。测试后若又修改源码，应重新验收和运行 CI。

---

## 4. 提 PR 到 hacs/default（首次收录）

前置：仓库 public、未 archived、Issues 开启、Description 已填、Topics 非空、两个 Action 绿、已发 Release。

> 仓库**可以**继续放在组织 `HAHiHome` 下，HACS 对仓库归属没有限制。
> 限制只发生在 fork 这一步：必须用**个人账号**（`HiHomeHA`）fork `hacs/default` 并提 PR。
> 原因是组织账号 fork 出来的 PR 无法勾选「Allow edits by maintainers」，维护者改不动你的 PR，会被直接关闭。

### 4.0 首次提 PR 速查（八条硬规则）

| # | 规则 | 违反后果 |
|---|---|---|
| 1 | **不接受 `master` 分支**：head 必须是新建的独立分支（如 `add-hi-home`） | `hacs-bot` 约 4 秒内 `CHANGES_REQUESTED` + 关闭，CI 一项都没跑 |
| 2 | **push 只能推自己的 fork**：`https://github.com/HiHomeHA/add-hi-home.git` | 对 `hacs/default` 没有写权限，push 直接 403；也不需要申请权限 |
| 3 | **提 PR 必须用 compare 网址**，格式固定不可省账号前缀 | URL 写成 `:master` 又变回 master 分支提交，秒被关 |
| 4 | 创建页面右下角勾 **Allow edits by maintainers** | `Editable PR` 检查失败，且已创建的 PR 无法补勾 |
| 5 | 模板 Links 段三个 `<>` 必须换成真实链接 | 按模板原文 “it will be closed” 处理 |
| 6 | 标题固定为 `Adds new integration [HAHiHome/hi_home_ha]` | 维护者需手工改标题，白白多一轮来回 |
| 7 | 模板 6 条 checklist 全部勾成 `[x]` | 模板原文会关闭 |
| 8 | 未经维护者明确要求，不主动请求 review 或 @ 催审；不点 Convert to draft、不点 Update branch（复审例外见 4.10） | 催审违反模板要求；后两者会被忽视或产生多余 merge commit |

#### 网址对照表

| 用途 | 正确 | 错误 |
|---|---|---|
| **push 目标（fork 仓库）** | `https://github.com/HiHomeHA/add-hi-home.git` | `https://github.com/hacs/default.git`（主仓库永远只读） |
| 新建分支 | fork 首页分支下拉框 → **Create branch: add-hi-home from 'master'** | 直接在 `master` 上改完就提 PR |
| **提 PR（compare 网址）** | `https://github.com/hacs/default/compare/master...HiHomeHA:add-hi-home?expand=1` | `https://github.com/hacs/default/compare/master...HiHomeHA:master?expand=1` |
| 检查 fork 状态 | `https://github.com/HiHomeHA/add-hi-home/branches` | — |

compare 网址三段含义：`hacs/default`（目标仓库）+ `master`（目标分支）+ `HiHomeHA:add-hi-home`（**来源账号:来源分支**）。冒号左边是 fork 所属账号，不能省，也不能写成 `master`。

> 不要向 `hacs/default` 发起 push，也不要尝试申请写权限：HACS 的协作模型是 fork + PR，主仓库对所有人只读。你推送的一切只进入自己的 fork，要让上游知道只能开 PR。

### 4.1 必须从独立分支提交，不能直接用 master

`hacs-bot` 监听 `pull_request.opened`，一旦发现 head 是 fork 的默认分支（`master`），会立即提交 `CHANGES_REQUESTED` review 并关闭 PR，全程 4 秒左右，CI 根本来不及跑。review 原文：

> **Do not submit PRs from your `master` branch.** Please create a new branch and submit your PR from that branch instead.

正确顺序：

1. 用**个人 GitHub 账号**（`HiHomeHA`）fork `hacs/default`
2. 编辑 `integration` 文件并 commit 到 `master`（网页编辑即可）
3. fork 首页点分支下拉框 → 输入新分支名 `add-hi-home` → **Create branch: add-hi-home from 'master'**（此时两分支指向同一 commit，diff 不变）
4. 用 `https://github.com/hacs/default/compare/master...HiHomeHA:add-hi-home?expand=1` 提 PR

compare URL 里必须是 `...<账号>:<新分支>`。写成 `:master` 就会在数秒后被关。**已提交的 PR 无法更换 head 分支**，只能关掉按上述流程重提。

### 4.2 编辑 integration 文件

根目录 `integration` 是 **JSON 数组**（每行一个带引号的 `"owner/repo"`），不是纯文本列表：

```json
"HAHiHome/hi_home_ha",
```

- 按 **case-insensitive 字母序**（Python `str.casefold`）插入，本条目应落在 `"HAEdwin/homeassistant-apsystems_ecu_reader"` 之后、`"halilyildiz/vestel-smart-life-home-assistant"` 之前（不要写死行号，文件每月都在增长）
- 不要追加到文件末尾
- 改完必须仍是合法 JSON 数组：`lint.yml` 的 `JQ` 和 `JSON schema` 两个 job 会独立校验
- 网页编辑会自动给文件末尾补换行，diff 因此多出一行 `\ No newline at end of file` 噪声，**不影响任何检查，不要为它折腾**

### 4.3 PR 标题与正文

标题格式对齐已合并的同类 PR：

```
Adds new integration [HAHiHome/hi_home_ha]
```

正文必须包含模板的 6 条 checklist 和 `## Links` 段的三个真实链接。**Links 留 `<>` 空占位符会被关闭**：你勾了「已在 links 区提供链接」却没提供，属于虚假陈述。

```markdown
## Checklist

- [x] I've read the [publishing documentation](https://hacs.xyz/docs/publish/start).
- [x] I've added the [HACS action](https://hacs.xyz/docs/publish/action) to my repository.
- [x] (For integrations only) I've added the [hassfest action](https://developers.home-assistant.io/blog/2020/04/16/hassfest/) to my repository.
- [x] The actions are passing without any disabled checks in my repository.
- [x] I've added a link to the action run on my repository below in the links section.
- [x] I've created a new release of the repository after the validation actions were run successfully.

## Links

Link to current release: https://github.com/HAHiHome/hi_home_ha/releases/tag/1.0.0
Link to successful HACS action (without the `ignore` key): https://github.com/HAHiHome/hi_home_ha/actions/runs/<HACS_RUN_ID>
Link to successful hassfest action (if integration): https://github.com/HAHiHome/hi_home_ha/actions/runs/<HASSFEST_RUN_ID>
```

`RUN_ID` 取 Actions 页面 URL 里 `/runs/` 后面的数字，必须是 conclusion 为 `success` 的那次。`:master` 之外的坑还有一个：把整段 PR 模板写进 commit message，commit message 只要一行短标题即可。

可选的说明段落写在 checklist 之前：

```markdown
## Adding a new default integration

- Repository: https://github.com/HAHiHome/hi_home_ha
- Integration: HiHome (`hi_home`)
- Category: Integration
- Latest release: https://github.com/HAHiHome/hi_home_ha/releases/tag/1.0.0

Custom integration for TVs running the HomeLink service: mDNS discovery,
PIN pairing, MQTT over TLS remote control, app launcher, and dashboard remote card.
It does not override any core integration.

I am the owner/maintainer of this repository.
```

### 4.4 创建前最后一步

创建 PR 页面**右下角**的 **Allow edits by maintainers** 必须勾上。`checks.yml` 有独立的 `Editable PR` job 读 `maintainer_can_modify`，为 `false` 时直接 `exit`。

### 4.5 提交后的状态判读

| 现象 | 含义 | 要不要处理 |
|---|---|---|
| `Checks` 显示 0、右侧 `N workflows awaiting approval` | 首次向该仓库贡献，GitHub 要求有写权限的人先批准 workflow | **不用管**，等维护者 Approve |
| `Review required` / `Merging is blocked` | 需要维护者 approve，正常流程 | 不用管 |
| `This branch is out-of-date with the base branch` | 上游 master 比 fork 时新 | **不要点 Update branch**，hacs 用 squash 合并 |
| `mergeable_state: unstable` | 有必需 check 尚未报告 | 正常 |
| bot 在数秒内关闭 PR | 命中 master 分支规则或 Links 空 | 按 4.1 / 4.3 修好后重提 |

首次提交后应出现的检查（`checks.yml` 10 项 + `lint.yml` 3 项）：`Preflight`、`Owner`、`Editable PR`、`Releases`、`Removed repository`、`Existing repository`、`Core domain conflict`、`Hassfest`、`HACS action`、`Action checks completed`、`JQ`、`JSON schema`、`Sorted`。

### 4.6 本地自检已提交的内容

提 PR 前或等审核期间，直接校验 fork 分支里的文件，避免被 `Sorted` 打回：

```bash
python3 -c "
import json, urllib.request
url='https://raw.githubusercontent.com/HiHomeHA/add-hi-home/add-hi-home/integration'
data=json.load(urllib.request.urlopen(url))
print('类型:', type(data).__name__, '| 条目数:', len(data))
print('全为字符串:', all(isinstance(x,str) for x in data))
i=data.index('HAHiHome/hi_home_ha')
print('插入位置:', data[i-1], '->', data[i], '->', data[i+1])
bad=[j for j in range(1,len(data)) if data[j-1].casefold() > data[j].casefold()]
print('排序违规:', len(bad), bad[:5])
"
```

期望输出 `排序违规: 0`，且前后两条分别是 `HAEdwin/homeassistant-apsystems_ecu_reader` 和 `halilyildiz/vestel-smart-life-home-assistant`。

### 4.7 关键检查项的判定逻辑

| 检查 | 判定依据 | 本仓库的结论 |
|---|---|---|
| `Owner` | `repo_owner == PR 作者` 走快速通道；否则要求 PR 作者出现在仓库 contributors 里，且提交数 ≥ 第一名 / 3 | 仓库在组织 `HAHiHome` 下、PR 用个人账号 `HiHomeHA`，快速通道不命中；但 `HiHomeHA` 是唯一 contributor（16 次提交），兜底通过 |
| `Editable PR` | `maintainer_can_modify` 必须为 `true` | 勾 Allow edits 即可 |
| `Releases` | 必须有 published 的 full release（非 draft、非 prerelease） | tag `1.0.0` 满足 |
| `Removed repository` | 发布者不能出现在 `REMOVED_PUBLISHERS` | 不在 |
| `Sorted` | `content == sorted(content, key=str.casefold)` | 0 违规 |
| `JQ` / `JSON schema` | `integration` 必须是 `list[str]` | 全部为字符串 |
| `Hassfest` | 额外把 `[WARNING] [BRAND_IMAGES]` 当 error | brand 图符合 1.1 |

`Preflight` 依赖 bot 打的 `New default repository` 标签判定 `run_type`；标签未打时后续 job 会 skip（skip 不算失败）。

### 4.8 不要做的事

| 行为 | 后果 |
|---|---|
| 未经维护者明确要求，请求 review / @ 催审 | 模板原话：`DO NOT REQUEST REVIEWS, THAT IS JUST RUDE`；维护者明确要求整改后重新请求 review 时，按 4.10 执行 |
| 提交前 checklist 没勾完 | 模板原话会关闭 |
| Links 段留 `<>` | 会被关闭 |
| 点 `Convert to draft` | draft PR 会被忽略，不进审核队列 |
| 关掉重开以「刷新」 | 只增加噪音，排队时间从头算 |

### 4.9 排队

PR 排队可能数月；若被标记为 draft，按要求修完再点 ready for review。被合并后不必再次申请，后续发版走 GitHub Release 自动更新。

审核会重跑的检查：brands、core domain conflict、manifest、hacs-validation、HACS manifest、archived、releases、owner、**license**、repository（description / issues / topics）。

### 4.10 收到修改要求后的复审

[PR #16177](https://github.com/hacs/default/pull/16177) 的维护者已明确要求：解决问题后发布新 Release，再重新请求 review。这是 4.0 / 4.8 默认禁止主动催审的例外，不适用于其他未获明确指示的 PR。

1. 按 3.5 核验静态素材、私有图标、手动添加卡片提示及线程池 I/O；明确列出旧 `www` 图标的处理结果、自动模块加载与旧 `full_bleed` 兼容的验收结果
2. 完成真实 HA 验收，提交并推送修复；等待同一发布提交的 HACS Action 和 Hassfest 全绿后，发布包含修复的新完整 Release
3. 更新原 PR 的 Release 链接及两次成功 Action 的链接；逐条说明四项审核意见对应的改动与验证证据，未验收项不得声称通过
4. 按维护者指示在原 PR 重新请求 review；不要关闭重开以刷新队列，不要额外 @ 催促

本地修改、版本号更新或测试通过均不能替代新 Release。未提交、未发布、未实机验收的状态必须单独记录；维护此文档不代表已执行部署、提交、发布或请求 review。

---

## 5. CI 失败对照表

| 报错 | 根因 | 修法 |
|---|---|---|
| `Manifest keys are not sorted correctly` | manifest 键顺序错 | `domain`、`name` 之后全部字母序 |
| `the string should not contain HTML at ...` | 翻译文案含 `<` `>` | 改成文字描述，别用尖括号占位 |
| `Using component lovelace but it's not in 'dependencies'` | 代码用到但未声明 | manifest `dependencies` 加 `lovelace` |
| `Integrations which implement 'async_setup' must define CONFIG_SCHEMA` | 缺 CONFIG_SCHEMA | 加 `cv.config_entry_only_config_schema(DOMAIN)` |
| `The repository has no description` | 仓库 Description 空 | 仓库首页 About → 齿轮 → Description |
| `The repository has no valid topics` | Topics 为空 | 逐个输入 topic **按回车**变成标签，再点 Save changes（整串粘贴会被当成一个 topic 而报 50 字符限制） |
| `integration manifest has no categories`（warning） | 未声明分类 | `"categories": ["media_entertainment.tv_streaming", "buttons_remotes"]`，放 `codeowners` 之前 |
| `Check releases` 失败 | 只有 tag 没有 Release | 发正式 Release |
| bot 数秒内关闭 PR，review 为 `Do not submit PRs from your master branch` | PR head 是 fork 的 `master` | 从 `master` 新建分支后重提，见 4.1 |
| bot 关闭 PR，模板 Links 段仍是 `<>` | 未提供 release / action run 链接 | 填三个真实链接，见 4.3 |
| `Sorted` 失败 | `integration` 未按 `str.casefold` 排序 | 插到 `HAEdwin/...` 与 `halilyildiz/...` 之间 |
| `Editable PR` 失败 | PR 未勾 Allow edits by maintainers | 创建时勾选；已创建的无法补勾，只能重提 |

---

## 6. 翻译维护规范

- `strings.json` 是**英文基准**，所有 key 以它为准
- `translations/en.json` 必须与 `strings.json` 内容完全一致
- `translations/zh-Hans.json` 覆盖同样 key 集合，**占位符（如 `{bound_section}`、`{context_section}`）必须逐字一致**
- 占位符由 Python 侧 `description_placeholders` 传入，改动前先读 `config_flow.py` 确认实际传参名，避免"文案里有、代码里没有"
- 修改任何一份翻译文件前**先重读三份文件的当前内容**，不要基于上一轮的记忆改（跨轮改文案最容易出现 key/占位符漂移）

---

## 附录：发现与连接实现

本节记录 README 中刻意省略的实现细节，供维护者改代码时对照。**所有常量以 `discovery.py` / `const.py` 为准**，此处若与代码不一致，以代码为准并回来更新本文档。

### 1. mDNS 发现

- 服务类型：`_hitv-homelink-mqtt._tcp.local.`（`discovery.py` 的 `MDNS_SERVICE_TYPE`）
  - **大小写敏感**：python-zeroconf 对服务类型大小写敏感，电视端实际广播为全小写；改动此处必须同步 `manifest.json` 的 `zeroconf` 声明，否则发现直接失效
- 收包窗口：绑定阶段 `MDNS_TIMEOUT = 5.0s`，重连阶段 `MDNS_TIMEOUT_RECONNECT = 3.0s`（重连要快，避免拖慢恢复）
- 单条记录补全 SRV/TXT/A 的超时：`MDNS_INFO_TIMEOUT = 3000ms`
- 去重：同一台电视可能以多个实例名广播，最终按 `host` 去重
- 配置流程侧：`manifest.json` 的 `zeroconf` 触发被动发现，`config_flow.py` 的 `async_step_zeroconf` 处理广播

### 2. TXT 字段

| TXT key | 常量 | 含义 | 缺失时的行为 |
|---|---|---|---|
| `id` | `TXT_DEVICE_ID` | deviceId，作为 config entry 的 `unique_id` | **整条记录被丢弃**，不进入候选列表 |
| `tv_name` | `TXT_TV_NAME` | 电视名称（用户自设），用于展示 | 回退到 mDNS 实例名 |
| `port` | `TXT_PORT` | MQTT Broker 实际监听端口 | 回退 SRV 端口，再回退 `MQTT_PORT = 37771` |
| `md` | `TXT_MODEL` | `Build.MODEL` | 存为候选设备的 `model` 字段，缺失为空串 |
| `ver` | `TXT_VERSION` | payload 版本 | 未使用 |

`sh` / `pver` / `txts` 由电视端维护，HA 侧不读取。

### 3. 端口优先级与探活

- 端口优先级：**TXT `port` > SRV 端口 > `MQTT_PORT`（37771）**；非法值（非 0–65535 的整数）一律回退 37771
- `async_filter_homelink()` 对每台候选按各自端口做一次 TCP 连接探测，超时 `PORT_PROBE_TIMEOUT = 5.0s`，不可达的设备被剔除
- 全部候选都不可达时，配置流程转入手动输入 IP 表单（保留继续绑定的入口）

### 4. MQTT 连接与 topic

- 传输：MQTT over TLS，`client.pem` / `certificate.pem` 打包在集成目录内；账号密码由 PIN 码派生
- 主要 topic（`const.py`）：

| 方向 | topic 常量 | 实际 topic |
|---|---|---|
| HA→TV 按键 | `MQTT_TOPIC_COMMAND` | `/hi_home_ha/tv/homelink_cmd/actions/sendkey` |
| HA→TV 遗嘱 | `MQTT_TOPIC_LASTWILL` | `/hi_home_ha/tv/homelink_cmd/actions/lastwill` |
| HA→TV 请求应用列表 | `MQTT_TOPIC_GETAPPS` | `/hi_home_ha/tv/homelink_cmd/actions/getapps` |
| HA→TV 启动应用 | `MQTT_TOPIC_LAUNCHAPP` | `/hi_home_ha/tv/homelink_cmd/actions/launchapp` |
| HA→TV 请求 deviceId | `MQTT_TOPIC_GET_DEVICE_ID` | `/hi_home_ha/tv/homelink_cmd/actions/getdeviceinfo` |
| TV→HA deviceId | `MQTT_TOPIC_DEVICE_ID` | `/hi_home_ha/smart_box/homelink/data/deviceinfo` |
| TV→HA 应用列表 | `MQTT_TOPIC_APPS` | `/hi_home_ha/smart_box/homelink/data/apps` |

> 订阅侧实际只用一条通配 `MQTT_TOPIC_UPLINK_WILDCARD = "/hi_home_ha/smart_box/#"`：既命中上面两条下行 topic，也兼容电视端带 device_id 的分段变体，同时不会收到本端自己发布的 `tv/` 子树下行 topic。
> 所有 topic 都**不含 device_id**：Broker 内嵌在每台电视里，一条 TCP 连接天然只对应一台电视。
> 前缀 `/hi_home_ha` 属电视端 wire contract，**HA 侧修改时必须同步电视端 HomeLink 的发布/订阅前缀**，否则指令无法路由。
> 支持 `/hi_home_ha` 的电视端 HomeLink 最低支持版本为 **1.00.00.026.0**，其公开 APK 随 [1.0.3 Release](https://github.com/HAHiHome/hi_home_ha/releases/download/1.0.3/HomeLink-1.00.00.026.0.apk) 提供。
