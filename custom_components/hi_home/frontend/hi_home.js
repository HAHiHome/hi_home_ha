/**
 * HiHome 自定义遥控器卡片
 *
 * 用法：
 *   type: custom:hi_home-remote
 *   entity: remote.hitv_xxxx
 *   # 通常不需要配置 media_player：卡片会按同设备公开状态自动关联；
 *   # UI 添加卡片时通过下拉框选择电视即可自动填入两个实体。
 */
const HTV_IMG_VER = "v4";
const htvImg = (name) => `/hi_home_images/remote/${name}.png?${HTV_IMG_VER}`;

// 页签选中态记忆：同一浏览器再次打开仪表盘时停留在上次的页签
const HTV_TAB_STORAGE_KEY = "hi_home:tab";

// 电视离线（remote 实体为 unavailable）时的默认提示。
// 实体 attributes.connection_status 只能区分到「不可达」时使用：
// 电视已关机，或与 Home Assistant 不在同一局域网。
const HTV_OFFLINE_HINT =
  "设备已离线，请确保 Home Assistant 与电视处于同一局域网，打开电视后再试。";

// 电视端绑定失效（auth_failed / tls_failed），或 HiHome 服务未运行
// （service_down，通常是卸载后绑定关系随之失效）：都需要用户重新绑定。
const HTV_REBIND_HINT = "电视的绑定信息已失效，请重新绑定电视后再试。";

// toast 停留时长：够看清整句，又不至于挡住下面的按键
const HTV_TOAST_DURATION = 5000;

// 浮层 toast 的 id / 类名。用自研浮层而不是 HA 自带的 hass-notification：
// 后者是单行 nowrap 的底部黑条，长文案在小屏手机上会溢出屏幕两侧。
const HTV_TOAST_ID = "hi-home-toast";
const HTV_TOAST_STYLE_ID = "hi-home-toast-style";

const CARD_TAG = "hi_home-remote";
const EDITOR_TAG = "hi_home-remote-editor";

// 模块级单例：连点按键时只更新同一条提示并重新计时，不再叠加多条
let htvToastTimer = null;

function htvInjectToastStyle() {
  if (!document.body || document.getElementById(HTV_TOAST_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = HTV_TOAST_STYLE_ID;
  style.textContent = `
    .hi-home-toast {
      position: fixed;
      left: 50%;
      bottom: calc(32px + env(safe-area-inset-bottom, 0px));
      transform: translateX(-50%);
      max-width: min(88vw, 420px);
      box-sizing: border-box;
      padding: 10px 14px;
      border-radius: 12px;
      background: rgba(0, 0, 0, 0.82);
      color: #fff;
      font-size: 13px;
      line-height: 1.45;
      text-align: center;
      /* 超宽文案换行并居中，避免小屏被裁掉 */
      white-space: normal;
      word-break: break-word;
      /* 纯提示：不拦截点击，连点按键不会点到提示本身 */
      pointer-events: none;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
      z-index: 9999;
      opacity: 0;
      transition: opacity 0.18s ease;
    }
    .hi-home-toast[data-visible="true"] {
      opacity: 1;
    }
  `;
  document.body.appendChild(style);
}

/** 显示一条提示；同一时刻全局只有一条，重复调用只刷新文案与倒计时. */
function htvShowToast(message) {
  if (!document.body) return;
  htvInjectToastStyle();

  let el = document.getElementById(HTV_TOAST_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = HTV_TOAST_ID;
    el.className = "hi-home-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.dataset.visible = "true";

  clearTimeout(htvToastTimer);
  htvToastTimer = setTimeout(() => {
    const current = document.getElementById(HTV_TOAST_ID);
    if (!current) return;
    current.dataset.visible = "false";
    // 淡出结束后移除，避免 body 上长期挂一个不可见节点
    setTimeout(() => current.remove(), 250);
  }, HTV_TOAST_DURATION);
}

class HiHomeRemoteCard extends HTMLElement {
  constructor() {
    super();
    this._config = {};
    this._hass = null;
    this._wrapper = null;
    this._appsSignature = "";
    this._activeTab = "remote";
    this._iconObjectUrls = new Map();
    this._iconRequests = new Map();
    this._iconGeneration = 0;
    try {
      const saved = window.localStorage.getItem(HTV_TAB_STORAGE_KEY);
      if (saved === "apps" || saved === "remote") this._activeTab = saved;
    } catch (ignored) {
      /* 隐私模式禁用 localStorage 时忽略 */
    }
    console.log("[hi_home] custom element constructed");
  }

  setConfig(config) {
    console.log("[hi_home] setConfig:", JSON.stringify(config));
    if (!config || !config.entity) {
      throw new Error("请配置 entity（remote 实体 ID）");
    }
    this._config = config;
    // 把渲染异常转成卡片内的可见文本，而不是让 Lovelace 只显示"配置错误"
    try {
      this._render();
    } catch (err) {
      this._renderError(err, "setConfig");
    }
  }

  set hass(hass) {
    this._hass = hass;
    console.log("[hi_home] set hass, entity=", this._config.entity, "states keys count=", Object.keys(hass.states || {}).length);
    // 应用列表变化时局部刷新底部应用宫格，避免整卡重绘
    if (this._config.entity && this._wrapper) {
      try {
        this._updateTitle();
        const sig = this._appsListSignature();
        if (sig !== this._appsSignature) {
          this._appsSignature = sig;
          this._renderApps();
        }
      } catch (err) {
        console.error("[hi_home] _renderApps failed", err);
      }
    }
  }

  connectedCallback() {
    try {
      this._render();
    } catch (err) {
      this._renderError(err, "connectedCallback");
    }
  }

  disconnectedCallback() {
    this._releaseAppIcons();
  }

  /** 拦截 Safari/iOS 的双指缩放手势（gesture 事件 + 多指 touchmove）。 */
  _preventZoom(el) {
    const blockMultiTouch = (e) => {
      if (e.touches && e.touches.length > 1) e.preventDefault();
    };
    el.addEventListener("touchstart", blockMultiTouch, { passive: false });
    el.addEventListener("touchmove", blockMultiTouch, { passive: false });
    el.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
    el.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });
  }

  _renderError(err, where) {
    const message = err && err.message ? err.message : String(err);
    console.error(`[hi_home] render failed at ${where}:`, err);
    try {
      const root = this.shadowRoot || this.attachShadow({ mode: "open" });
      root.innerHTML = "";
      const box = document.createElement("div");
      box.style.cssText =
        "padding:12px;font-size:12px;line-height:1.5;color:#b00020;" +
        "white-space:pre-wrap;word-break:break-all;";
      box.textContent =
        `[hi_home-remote] ${where} 渲染失败：${message}`;
      root.appendChild(box);
    } catch (ignored) {
      /* shadow root 不可用时只能依赖 console */
    }
  }

  _render() {
    if (!this._config.entity) return;
    const entityId = this._config.entity;

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        --htv-text: var(--primary-text-color, #333333);
        --htv-muted: var(--secondary-text-color, #888888);
        --htv-gap: 16px;
        /* 禁止长按选中文字 / 弹出系统长按菜单，避免按住按键时出现异常暗块与提示 */
        -webkit-user-select: none;
        user-select: none;
        -webkit-touch-callout: none;
        -webkit-tap-highlight-color: transparent;
        /* 禁止 iPad/Safari 双击放大与双指缩放手势 */
        touch-action: manipulation;
      }
      .htv-remote {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0;
        padding: 23px 16px calc(28px + env(safe-area-inset-bottom, 0px));
        font-family: var(--paper-font-body1_-_font-family, inherit);
        color: var(--htv-text);
        touch-action: manipulation;
        /* 设计稿背景直接写在卡片自身，不依赖 HA 主题；半透明按钮叠加在浅色渐变上呈现玻璃质感 */
        background: linear-gradient(180deg, #DAE2E6 0%, #CAD4D6 100%);
        border-radius: 0;
        box-sizing: border-box;
      }
      .htv-row {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        width: 100%;
        max-width: 303px;
        gap: 0;
      }
      .htv-row-volume {
        margin-bottom: 40px;
      }
      .htv-row-top {
        margin-bottom: 39px;
      }
      .htv-row-bottom {
        margin-top: 45px;
      }
      .htv-cell {
        display: flex;
        flex-direction: column;
        align-items: center;
        /* 图标与文字的间距完全由 .htv-label 的 margin 控制，这里不留额外间隙 */
        gap: 0;
        flex: 0 0 auto;
      }
      .htv-row-volume .htv-cell {
        width: 100%;
      }
      .htv-img-btn {
        position: relative;
        width: 51px;
        height: 51px;
        border-radius: 50%;
        border: 1px solid #FFFFFF;
        background: rgba(255, 255, 255, 0.60);
        box-shadow: 0 6px 20px 0 rgba(0, 0, 0, 0.15);
        padding: 0;
        cursor: pointer;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        transition: transform 0.08s ease, background 0.08s ease;
      }
      .htv-img-btn:active, .htv-img-btn.active {
        transform: scale(0.94);
        background: rgba(255, 255, 255, 0.82);
      }
      /* 素材为 03 Res 提供的 60x60 透明底字形，按钮底色与阴影由 CSS 绘制 */
      .htv-img-btn img {
        position: absolute;
        top: 50%;
        left: 50%;
        width: 30px;
        height: 30px;
        transform: translate(-50%, -50%);
        object-fit: contain;
        display: block;
        pointer-events: none;
        transition: transform 0.08s ease, opacity 0.08s ease;
      }
      .htv-img-btn.active img {
        transform: translate(-50%, -50%) scale(0.9);
        opacity: 0.72;
      }
      .htv-label {
        font-size: 12px;
        line-height: 16.5px;
        margin-top: 5px;
        color: #666666;
        text-align: center;
        white-space: nowrap;
      }
      .htv-title {
        width: 100%;
        margin: 0 0 20px;
        color: var(--htv-text);
        font-size: 20px;
        line-height: 1.4;
        text-align: center;
        overflow-wrap: anywhere;
      }
      .htv-apps-empty {
        margin: 24px 0;
        color: var(--htv-muted);
        line-height: 1.6;
        text-align: center;
      }
      /* 顶部页签：遥控器 / 应用，切换时只显示一个面板，避免上下滑动 */
      .htv-tabs {
        display: flex;
        width: 100%;
        max-width: 303px;
        margin-bottom: 24px;
      }
      .htv-tabs[hidden] {
        display: none;
      }
      .htv-tab {
        flex: 1;
        position: relative;
        padding: 0 0 9px;
        border: none;
        background: transparent;
        color: #404242;
        font-family: inherit;
        font-size: 17px;
        line-height: 24px;
        font-weight: 400;
        text-align: center;
        cursor: pointer;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
      }
      .htv-tab.active {
        color: #404242;
        font-weight: 500;
      }
      .htv-tab.active::after {
        content: "";
        position: absolute;
        left: 50%;
        bottom: 0;
        width: 18px;
        height: 3px;
        transform: translateX(-50%);
        border-radius: 3px;
        background: #404242;
      }
      .htv-pane {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0;
        width: 100%;
      }
      .htv-pane[hidden] {
        display: none;
      }
      /* 应用宫格：4 列，图标 60px，行距 30px（对齐 02 Layout 设计稿） */
      .htv-apps {
        width: 100%;
        max-width: 321px;
        display: grid;
        grid-template-columns: repeat(4, 60px);
        justify-content: space-between;
        column-gap: 0;
        row-gap: 30px;
      }
      .htv-app {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
        background: transparent;
        border: none;
        padding: 0;
        cursor: pointer;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        transition: transform 0.06s ease;
      }
      .htv-app:active, .htv-app.active {
        transform: scale(0.94);
      }
      .htv-app-icon {
        width: 60px;
        height: 60px;
        border-radius: 15px;
        object-fit: cover;
        display: block;
      }
      .htv-app-name {
        font-size: 12px;
        line-height: 16.5px;
        color: #666666;
        text-align: center;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .htv-volume {
        position: relative;
        width: 100%;
        height: 51px;
        flex: 0 0 auto;
        border-radius: 26px;
        border: 1px solid #FFFFFF;
        background: rgba(255, 255, 255, 0.60);
        box-shadow: 0 6px 20px 0 rgba(0, 0, 0, 0.15);
        box-sizing: border-box;
      }
      .htv-volume-zone {
        position: absolute;
        top: 0;
        bottom: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        touch-action: manipulation;
        -webkit-user-select: none;
        user-select: none;
        -webkit-touch-callout: none;
      }
      .htv-volume-zone img {
        width: 30px;
        height: 30px;
        object-fit: contain;
        display: block;
        pointer-events: none;
        transition: transform 0.08s ease, opacity 0.08s ease;
      }
      .htv-volume-zone.active img {
        transform: scale(0.86);
        opacity: 0.65;
      }
      .htv-volume-minus { left: 0; width: 33%; border-radius: 26px 0 0 26px; }
      .htv-volume-mute   { left: 33%; width: 34%; }
      .htv-volume-plus   { right: 0; width: 33%; border-radius: 0 26px 26px 0; }
      .htv-dpad {
        position: relative;
        width: 240px;
        height: 240px;
        border-radius: 71px;
        border: 1px solid #FFFFFF;
        background: rgba(255, 255, 255, 0.40);
        box-sizing: border-box;
        flex-shrink: 0;
      }
      .htv-dpad-zone {
        position: absolute;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        border-radius: 50%;
        background: transparent;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        transition: transform 0.08s ease, opacity 0.08s ease, background 0.08s ease;
      }
      .htv-dpad-zone:active, .htv-dpad-zone.active {
        background: transparent;
        opacity: 0.6;
      }
      /* 方向键用 CSS 折线箭头绘制，颜色与 03 Res 图标一致 */
      .htv-dpad-arrow::before {
        content: "";
        width: 11px;
        height: 11px;
        border-top: 3px solid #B3B9C0;
        border-right: 3px solid #B3B9C0;
        border-radius: 1px;
      }
      .htv-dpad-up::before { transform: rotate(-45deg); }
      .htv-dpad-down::before { transform: rotate(135deg); }
      .htv-dpad-left::before { transform: rotate(-135deg); }
      .htv-dpad-right::before { transform: rotate(45deg); }
      .htv-dpad-up    { top: 2%; left: 50%; transform: translateX(-50%); width: 34%; height: 26%; }
      .htv-dpad-down  { bottom: 2%; left: 50%; transform: translateX(-50%); width: 34%; height: 26%; }
      .htv-dpad-left  { left: 2%; top: 50%; transform: translateY(-50%); width: 26%; height: 34%; }
      .htv-dpad-right { right: 2%; top: 50%; transform: translateY(-50%); width: 26%; height: 34%; }
      .htv-dpad-ok {
        top: 50%; left: 50%; transform: translate(-50%, -50%);
        width: 44%; height: 44%;
        background: rgba(255, 255, 255, 0.50);
        border: 1px solid #FFFFFF;
        box-shadow: 0 6px 20px 0 rgba(0, 0, 0, 0.15);
      }
      .htv-dpad-ok:active, .htv-dpad-ok.active {
        background: rgba(255, 255, 255, 0.72);
        opacity: 1;
      }
      .htv-dpad-ok-img {
        width: 30px;
        height: 30px;
        object-fit: contain;
        display: block;
        pointer-events: none;
      }
      .htv-dpad-ok.active .htv-dpad-ok-img {
        transform: scale(0.9);
        opacity: 0.7;
      }
    `;

    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    root.innerHTML = "";
    root.appendChild(style);

    const wrapper = document.createElement("div");
    wrapper.className = "htv-remote";

    const title = document.createElement("h2");
    title.className = "htv-title";
    title.textContent = this._cardTitle();

    // 两个页签始终保留；无应用时在应用页说明当前状态。
    const tabs = document.createElement("div");
    tabs.className = "htv-tabs";
    const remoteTab = this._makeTab("遥控器", "remote");
    const appsTab = this._makeTab("应用", "apps");
    tabs.appendChild(remoteTab);
    tabs.appendChild(appsTab);

    // 面板一：遥控器按键区
    const remotePane = document.createElement("div");
    remotePane.className = "htv-pane htv-pane-remote";

    // 第一行：整条音量胶囊
    const rowVolume = document.createElement("div");
    rowVolume.className = "htv-row htv-row-volume";
    rowVolume.appendChild(this._makeVolumePill(entityId));

    // 第二行：电源 | 信号源 | 设置
    const rowTop = document.createElement("div");
    rowTop.className = "htv-row htv-row-top";
    const powerBtn = this._makeImgBtn("电源", "ic_power", entityId, () => { this._togglePower(entityId); });
    powerBtn.title = "电视在线时发送电源键（开关机切换）";
    rowTop.appendChild(powerBtn);
    rowTop.appendChild(this._makeImgBtn("信号源", "ic_source", entityId, { domain: "remote", service: "send_command", command: "KEY_SOURCE" }));
    rowTop.appendChild(this._makeImgBtn("设置", "ic_settings", entityId, { domain: "remote", service: "send_command", command: "KEY_SETTINGS" }));

    // 方向键盘（CSS 背景 + 透明热区）
    const dpad = this._makeDpad(entityId);

    // 底部：返回 | 首页 | 菜单
    const rowBottom = document.createElement("div");
    rowBottom.className = "htv-row htv-row-bottom";
    rowBottom.appendChild(this._makeImgBtn("返回", "ic_back", entityId, { domain: "remote", service: "send_command", command: "KEY_BACK" }));
    rowBottom.appendChild(this._makeImgBtn("首页", "ic_home", entityId, { domain: "remote", service: "send_command", command: "KEY_HOME" }));
    rowBottom.appendChild(this._makeImgBtn("菜单", "ic_menu", entityId, { domain: "remote", service: "send_command", command: "KEY_MENU" }));

    remotePane.appendChild(rowVolume);
    remotePane.appendChild(rowTop);
    remotePane.appendChild(dpad);
    remotePane.appendChild(rowBottom);

    // 面板二：应用宫格（由 _renderApps 填充）
    const appsPane = document.createElement("div");
    appsPane.className = "htv-pane htv-pane-apps";

    wrapper.appendChild(title);
    wrapper.appendChild(tabs);
    wrapper.appendChild(remotePane);
    wrapper.appendChild(appsPane);

    root.appendChild(wrapper);
    this._preventZoom(wrapper);
    this._wrapper = wrapper;
    this._titleEl = title;
    this._tabsEl = tabs;
    this._remoteTab = remoteTab;
    this._appsTab = appsTab;
    this._remotePane = remotePane;
    this._appsPane = appsPane;
    this._switchTab(this._activeTab);
    this._renderApps();
    this._appsSignature = this._appsListSignature();
  }

  _makeTab(label, name) {
    const tab = document.createElement("button");
    tab.className = "htv-tab";
    tab.setAttribute("type", "button");
    tab.textContent = label;
    tab.addEventListener("click", () => this._switchTab(name));
    return tab;
  }

  _switchTab(name) {
    if (!this._remotePane || !this._appsPane) return;
    this._activeTab = name;
    const isApps = name === "apps";
    this._remotePane.hidden = isApps;
    this._appsPane.hidden = !isApps;
    this._remoteTab.classList.toggle("active", !isApps);
    this._appsTab.classList.toggle("active", isApps);
    try {
      window.localStorage.setItem(HTV_TAB_STORAGE_KEY, name);
    } catch (ignored) {
      /* 隐私模式禁用 localStorage 时忽略 */
    }
  }

  _makeSpacer() {
    const cell = document.createElement("div");
    cell.className = "htv-cell";
    cell.style.visibility = "hidden";
    const btn = document.createElement("div");
    btn.className = "htv-img-btn";
    cell.appendChild(btn);
    return cell;
  }

  _makeImgBtn(label, name, entityId, action) {
    const cell = document.createElement("div");
    cell.className = "htv-cell";

    const btn = document.createElement("button");
    btn.className = "htv-img-btn";
    btn.setAttribute("type", "button");
    btn.setAttribute("aria-label", label);

    const img = document.createElement("img");
    img.src = htvImg(name);
    img.alt = label;
    img.draggable = false;
    btn.appendChild(img);

    const labelEl = document.createElement("div");
    labelEl.className = "htv-label";
    labelEl.textContent = label;

    cell.appendChild(btn);
    cell.appendChild(labelEl);

    if (!action) return cell;

    this._bindPress(btn, () => {
      if (typeof action === "function") {
        action();
        return;
      }
      this._callService(action.domain, action.service, action.command, entityId);
    });

    return cell;
  }

  _togglePower(entityId) {
    const stateObj = this._hass && this._hass.states[entityId];
    const isOn = !!stateObj && stateObj.state === "on";
    console.log("[hi_home] _togglePower entity=", entityId, "state=", stateObj ? stateObj.state : "NO_STATE", "isOn=", isOn);
    if (!isOn) {
      // 电视关机后 HomeLink 内嵌 MQTT Broker 不存在，按键无法送达；
      // 本集成不提供远程开机能力，直接提示用户。
      this._notifyOffline();
      return;
    }
    // 在线时发 KEY_POWER，电视侧是开关机切换语义
    this._callService("remote", "turn_off", null, entityId);
  }

  /** 实体状态是否为不可用（unavailable / unknown）；实体不存在返回 false. */
  _entityUnavailable(entityId) {
    const stateObj = this._hass && this._hass.states
      ? this._hass.states[entityId]
      : null;
    if (!stateObj) return false;
    return stateObj.state === "unavailable" || stateObj.state === "unknown";
  }

  /** 卡片主实体（remote）是否离线：不存在或不可用都算. */
  _remoteOffline() {
    const entityId = this._config.entity;
    if (!entityId || !this._hass || !this._hass.states) return true;
    return !this._hass.states[entityId] || this._entityUnavailable(entityId);
  }

  /** 连接状态细分：优先取始终可用的 media_player 实体（remote 离线时
   *  HA 会隐藏其额外属性），再兜底 remote 实体。 */
  _connectionStatus() {
    const candidates = [
      this._mediaPlayerEntityId ? this._mediaPlayerEntityId() : null,
      this._config && this._config.entity,
    ];
    for (const entityId of candidates) {
      const stateObj =
        entityId && this._hass && this._hass.states
          ? this._hass.states[entityId]
          : null;
      const status =
        stateObj && stateObj.attributes
          ? stateObj.attributes.connection_status
          : "";
      if (status) return status;
    }
    return "";
  }

  /** 按连接失败原因选择离线提示文案. */
  _offlineHint() {
    const status = this._connectionStatus();
    if (
      status === "auth_failed" ||
      status === "tls_failed" ||
      status === "service_down"
    ) {
      return HTV_REBIND_HINT;
    }
    return HTV_OFFLINE_HINT;
  }

  /** 弹「设备已离线」提示（文案按失败原因区分）. */
  _notifyOffline() {
    this._notify(this._offlineHint());
  }

  /**
   * 弹出提示。
   *
   * 走自研浮层（见 htvShowToast）：水平居中、超长自动换行、全局单例。
   * 不用 HA 的 hass-notification——它是单行 nowrap 的黑条，长文案在小屏会溢出，
   * 且每次调用都新增一条，连点会叠成一片。
   */
  _notify(message) {
    console.log("[hi_home] toast:", message);
    htvShowToast(message);
  }

  _makeVolumePill(entityId) {
    const cell = document.createElement("div");
    cell.className = "htv-cell";

    const wrapper = document.createElement("div");
    wrapper.className = "htv-volume";

    const makeZone = (cls, label, icon, command) => {
      const zone = document.createElement("div");
      zone.className = `htv-volume-zone ${cls}`;
      zone.setAttribute("role", "button");
      zone.setAttribute("aria-label", label);
      const img = document.createElement("img");
      img.src = htvImg(icon);
      img.alt = label;
      img.draggable = false;
      zone.appendChild(img);
      this._bindPress(zone, () => {
        this._callService("remote", "send_command", command, entityId);
      });
      return zone;
    };

    wrapper.appendChild(makeZone("htv-volume-minus", "音量减", "ic_volume_minus", "KEY_VOLUMEDOWN"));
    wrapper.appendChild(makeZone("htv-volume-mute", "静音", "ic_volume_mute", "KEY_MUTE"));
    wrapper.appendChild(makeZone("htv-volume-plus", "音量加", "ic_volume_plus", "KEY_VOLUMEUP"));
    cell.appendChild(wrapper);

    return cell;
  }

  _makeDpad(entityId) {
    const dpad = document.createElement("div");
    dpad.className = "htv-dpad";

    const zones = [
      { cls: "htv-dpad-up htv-dpad-arrow", command: "KEY_UP", label: "上" },
      { cls: "htv-dpad-left htv-dpad-arrow", command: "KEY_LEFT", label: "左" },
      { cls: "htv-dpad-ok", command: "KEY_OK", label: "确认", img: "ic_ok" },
      { cls: "htv-dpad-right htv-dpad-arrow", command: "KEY_RIGHT", label: "右" },
      { cls: "htv-dpad-down htv-dpad-arrow", command: "KEY_DOWN", label: "下" },
    ];

    zones.forEach((z) => {
      const zone = document.createElement("div");
      zone.className = `htv-dpad-zone ${z.cls}`;
      zone.setAttribute("role", "button");
      zone.setAttribute("tabindex", "0");
      zone.setAttribute("aria-label", z.label);

      if (z.img) {
        const img = document.createElement("img");
        img.className = "htv-dpad-ok-img";
        img.src = htvImg(z.img);
        img.alt = z.label;
        img.draggable = false;
        zone.appendChild(img);
      }

      this._bindPress(zone, () => {
        this._callService("remote", "send_command", z.command, entityId);
      });

      dpad.appendChild(zone);
    });

    return dpad;
  }

  _mediaPlayerEntityId() {
    if (this._config.media_player) return this._config.media_player;
    const remoteId = this._config.entity;
    if (!remoteId?.startsWith("remote.")) return null;
    const states = this._hass?.states || {};
    // 读取本集成公开的实体状态关联，支持两种实体被分别改名，不访问 HA 内部注册表。
    const matches = Object.keys(states).filter((id) => id.startsWith("media_player.")
      && states[id].attributes?.remote_entity_id === remoteId);
    if (matches.length) return matches.length === 1 ? matches[0] : null;
    const legacyId = remoteId.replace("remote.", "media_player.");
    const owner = states[legacyId]?.attributes?.remote_entity_id;
    return owner && owner !== remoteId ? null : legacyId;
  }

  _cardTitle() {
    const states = this._hass?.states || {};
    const mpId = this._mediaPlayerEntityId();
    const values = [this._config.title, states[mpId]?.attributes?.friendly_name,
      states[this._config.entity]?.attributes?.friendly_name];
    return values.find((value) => typeof value === "string" && value.trim()) || "电视遥控器";
  }

  _updateTitle() {
    if (this._titleEl) this._titleEl.textContent = this._cardTitle();
  }

  _currentApps() {
    const mpId = this._mediaPlayerEntityId();
    const apps = this._hass?.states?.[mpId]?.attributes?.apps;
    return Array.isArray(apps) ? apps.filter((app) => app && typeof app.name === "string"
      && typeof app.package === "string" && app.name && app.package) : [];
  }

  _appsListSignature() {
    const mpId = this._mediaPlayerEntityId();
    const state = this._hass?.states?.[mpId];
    return JSON.stringify([mpId, !!state, state?.state,
      this._currentApps().map((app) => [app.package, app.name, app.icon_url || ""])]);
  }

  _renderApps() {
    if (!this._appsPane) return;
    this._releaseAppIcons();
    const apps = this._currentApps();

    this._appsTab.hidden = false;
    this._tabsEl.hidden = false;
    this._appsPane.replaceChildren();
    const mpId = this._mediaPlayerEntityId();
    if (!apps.length) {
      const empty = document.createElement("p");
      empty.className = "htv-apps-empty";
      empty.setAttribute("role", "status");
      const states = this._hass?.states || {};
      // remote 与 media_player 实体都不存在：通常是对应电视已被删除，
      // 卡片是用户手动加进仪表盘的，集成不会自动清理，只能提示手动移除。
      const entitiesMissing = !states[this._config.entity] && !states[mpId];
      empty.textContent = entitiesMissing
        ? "未找到对应的电视实体，可能已删除该设备，请在仪表盘编辑模式中移除此卡片。"
        : !states[mpId]
          ? "电视的应用信息尚未就绪，请稍后重试。"
          : "尚未获取应用列表，请确认电视已开机，稍后重试。";
      this._appsPane.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "htv-apps";
    this._appsPane.appendChild(grid);
    apps.forEach((app) => grid.appendChild(this._makeAppBtn(app, mpId)));
  }

  _makeAppBtn(app, mpId) {
    const btn = document.createElement("button");
    btn.className = "htv-app";
    btn.setAttribute("type", "button");
    btn.setAttribute("aria-label", app.name);

    const img = document.createElement("img");
    img.className = "htv-app-icon";
    img.src = htvImg("ic_menu");
    if (app.icon_url) this._loadAppIcon(img, app.icon_url);
    img.alt = app.name;
    img.loading = "lazy";

    const name = document.createElement("div");
    name.className = "htv-app-name";
    name.textContent = app.name;

    btn.appendChild(img);
    btn.appendChild(name);

    this._bindPress(btn, () => {
      this._callService("media_player", "select_source", { source: app.name }, mpId);
    });
    return btn;
  }

  _releaseAppIcons() {
    this._iconGeneration += 1;
    for (const url of this._iconObjectUrls.values()) URL.revokeObjectURL(url);
    for (const request of this._iconRequests.values()) request.controller.abort();
    this._iconObjectUrls.clear();
    this._iconRequests.clear();
  }

  async _loadAppIcon(img, path) {
    // img.src 不会自动携带 HA 鉴权信息；只允许请求本集成的同源私有接口。
    if (!/^\/api\/hi_home\/icons\/[0-9a-f]{64}\/[0-9a-f]{64}\.png(?:\?v=[0-9a-f]{8})?$/.test(path)
      || !this._hass?.fetchWithAuth) return;
    const generation = this._iconGeneration;
    let request = this._iconRequests.get(path);
    if (!request) {
      const controller = new AbortController();
      const promise = (async () => {
        const response = await this._hass.fetchWithAuth(path, { signal: controller.signal });
        if (!response.ok) throw new Error("应用图标读取失败");
        const blob = await response.blob();
        if (!["image/png", "image/jpeg", "image/webp"].includes(blob.type) || blob.size > 262144) return null;
        if (generation !== this._iconGeneration) return null;
        const url = URL.createObjectURL(blob);
        this._iconObjectUrls.set(path, url);
        return url;
      })();
      request = { controller, promise };
      this._iconRequests.set(path, request);
    }
    try {
      const url = await request.promise;
      if (url && generation === this._iconGeneration) img.src = url;
    } catch (ignored) {
      // 未授权、缓存缺失或卡片已卸载时保留通用图标，不回退到公开 /local/ URL。
    }
  }

  _bindPress(el, callback, opts = {}) {
    const isNativeButton = el.tagName === "BUTTON";
    const activate = () => {
      el.classList.add("active");
      if (opts.onActivate) opts.onActivate();
    };
    const deactivate = () => {
      el.classList.remove("active");
      if (opts.onDeactivate) opts.onDeactivate();
    };

    // 命令只在 click 里发一次。
    // 旧实现同时绑了 pointerdown / touchstart / click，一次点击会触发 2~3 次：
    // 鼠标是 pointerdown+click，触摸是 pointerdown+touchstart+click，
    // 表现为同一条指令被执行多次。
    const onPress = (e) => {
      console.log("[hi_home] press event:", e.type, "on", el.getAttribute("aria-label") || el.className);
      activate();
      callback();
      setTimeout(deactivate, 120);
    };
    el.addEventListener("click", onPress);

    // 按下/抬起的视觉反馈：只切换高亮，不发命令
    el.addEventListener("pointerdown", activate);
    el.addEventListener("pointerup", deactivate);
    el.addEventListener("pointerleave", deactivate);
    el.addEventListener("pointercancel", deactivate);

    // 键盘：原生 button 的 Enter/Space 会自动合成 click，只给 div[role=button] 补
    if (!isNativeButton) {
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onPress(e);
        }
      });
    }
  }

  _callService(domain, service, payload, entityId) {
    console.log("[hi_home] _callService domain=", domain, "service=", service, "payload=", payload, "entityId=", entityId, "hass ready=", !!this._hass);
    if (!this._hass) {
      this._notifyOffline();
      return;
    }
    // 离线拦截要放在前端：HA 核心对 unavailable 实体会直接拒绝标准实体服务，
    // 集成侧方法根本不会执行，只在日志里留一条 WARNING，用户看到的就是「点了没反应」。
    // 判据以卡片主实体（remote）为准——media_player 没有 available 属性，
    // 电视离线时它仍是 on/off，不能用来判断在线状态。
    const offlineEntity = this._remoteOffline()
      ? this._config.entity
      : this._entityUnavailable(entityId)
      ? entityId
      : null;
    if (offlineEntity) {
      console.log("[hi_home] 实体离线，跳过服务调用", offlineEntity);
      this._notifyOffline();
      return;
    }
    const serviceData =
      payload && typeof payload === "object"
        ? payload
        : payload
        ? { command: payload }
        : {};
    this._hass.callService(domain, service, serviceData, { entity_id: entityId });
  }

  static getConfigElement() {
    return document.createElement(EDITOR_TAG);
  }

  static getStubConfig(hass) {
    const states = hass?.states || {};
    const pair = Object.entries(states).find(([id, state]) => id.startsWith("media_player.")
      && state.attributes?.remote_entity_id?.startsWith("remote.")
      && states[state.attributes.remote_entity_id]);
    const entity = pair?.[1].attributes.remote_entity_id
      || Object.keys(states).find((id) => id.startsWith("remote.") && states[id].attributes?.connection_status);
    const config = { type: "custom:hi_home-remote", entity: entity || "remote.tv" };
    if (pair) config.media_player = pair[0];
    return config;
  }

  getCardSize() {
    return 8;
  }
}

/** 添加/编辑卡片时的图形化配置：只需从下拉框选择电视，不用手写 YAML 实体 ID. */
class HiHomeRemoteCardEditor extends HTMLElement {
  constructor() {
    super();
    this._config = {};
    this._hass = null;
    this._signature = "";
  }

  setConfig(config) {
    this._config = config || {};
    this._signature = "";
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  connectedCallback() {
    this._render();
  }

  _tvOptions() {
    const states = this._hass?.states || {};
    const options = [];
    const byRemote = new Map();
    for (const [id, state] of Object.entries(states)) {
      if (!id.startsWith("media_player.")) continue;
      const remoteId = state.attributes?.remote_entity_id;
      if (typeof remoteId !== "string" || !remoteId.startsWith("remote.") || !states[remoteId]) {
        continue;
      }
      if (byRemote.has(remoteId)) continue;
      const name = state.attributes?.friendly_name
        || states[remoteId].attributes?.friendly_name
        || remoteId;
      const item = { remoteId, mediaId: id, name };
      byRemote.set(remoteId, item);
      options.push(item);
    }
    const current = this._config?.entity;
    if (current && states[current] && !byRemote.has(current)) {
      options.push({
        remoteId: current,
        mediaId: null,
        name: states[current].attributes?.friendly_name || current,
      });
    }
    options.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
    const counts = new Map();
    options.forEach((option) => counts.set(option.name, (counts.get(option.name) || 0) + 1));
    return options.map((option) => ({
      ...option,
      label: counts.get(option.name) > 1
        ? `${option.name}（${option.remoteId}）`
        : option.name,
    }));
  }

  _render() {
    if (!this._hass) return;
    const options = this._tvOptions();
    const current = this._config?.entity || "";
    const signature = JSON.stringify([
      current,
      options.map((option) => [option.remoteId, option.mediaId, option.label]),
    ]);
    if (signature === this._signature) return;
    this._signature = signature;

    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    root.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = `
      :host { display: block; }
      .htv-editor { display: flex; flex-direction: column; gap: 8px; padding: 4px 0 8px; }
      .htv-editor-label { font-size: 14px; color: var(--primary-text-color, #212121); }
      .htv-editor-select { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--divider-color, #ccc); background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121); font: inherit; font-size: 14px; }
      .htv-editor-help { font-size: 12px; line-height: 1.5; color: var(--secondary-text-color, #727272); }
    `;
    const wrap = document.createElement("div");
    wrap.className = "htv-editor";
    const label = document.createElement("label");
    label.className = "htv-editor-label";
    label.textContent = "选择电视";
    const select = document.createElement("select");
    select.className = "htv-editor-select";
    select.setAttribute("aria-label", "选择电视");
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = options.length ? "请选择一台电视" : "未发现已绑定的 HiHome 电视";
    select.appendChild(placeholder);
    options.forEach((option) => {
      const el = document.createElement("option");
      el.value = option.remoteId;
      el.textContent = option.label;
      select.appendChild(el);
    });
    select.value = options.some((option) => option.remoteId === current) ? current : "";
    select.addEventListener("change", () => {
      const remoteId = select.value;
      if (!remoteId) return;
      const option = options.find((item) => item.remoteId === remoteId);
      const nextConfig = {
        ...this._config,
        type: "custom:hi_home-remote",
        entity: remoteId,
      };
      if (option?.mediaId) nextConfig.media_player = option.mediaId;
      else delete nextConfig.media_player;
      this._config = nextConfig;
      this._signature = "";
      this.dispatchEvent(new CustomEvent("config-changed", {
        detail: { config: nextConfig },
        bubbles: true,
        composed: true,
      }));
    });
    const help = document.createElement("div");
    help.className = "htv-editor-help";
    help.textContent = "选择已绑定的电视即可，对应的遥控器与媒体实体会自动关联。";
    wrap.appendChild(label);
    wrap.appendChild(select);
    wrap.appendChild(help);
    root.appendChild(style);
    root.appendChild(wrap);
  }
}

// add_extra_js_url 与 lovelace resources 可能各加载一次，重复 define 会抛
// NotSupportedError 并让整套卡片注册回滚，这里做幂等保护。
function registerHiHomeCard() {
  // HA 2026 前端启动时会把原生 customElements 替换成自己的 polyfill registry。
  // 本模块由 add_extra_js_url 提前加载，若抢在 app.js 之前 define，注册会落在旧
  // registry 上，随后卡片选择器报 "Custom element not found"。等 HA 启动后再注册。
  if (!window.CustomElementRegistryPolyfill && !customElements.get("home-assistant")) {
    return false;
  }
  if (!customElements.get(CARD_TAG)) {
    customElements.define(CARD_TAG, HiHomeRemoteCard);
  }
  if (!customElements.get(EDITOR_TAG)) {
    customElements.define(EDITOR_TAG, HiHomeRemoteCardEditor);
  }
  return true;
}

if (!registerHiHomeCard()) {
  let attempts = 0;
  const timer = setInterval(() => {
    attempts += 1;
    if (registerHiHomeCard() || attempts >= 600) clearInterval(timer);
  }, 50);
  window.addEventListener?.("load", () => {
    if (registerHiHomeCard()) clearInterval(timer);
  }, { once: true });
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "hi_home-remote")) {
  window.customCards.push({
    type: "hi_home-remote",
    name: "HiHome 遥控器",
    description: "HiHome 自定义遥控器卡片",
    preview: false,
  });
}
