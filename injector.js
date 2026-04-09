// 该脚本在页面主世界最早期执行，优先解除常见的 devtool/右键/复制等限制。

(function() {
  'use strict';

  const CONFIG_KEY = 'antiDisableDevtoolConfig';
  const DEBUG_KEY = 'antiDisableDevtoolDebug';
  const BLOCKED_TIMER_BASE = 1000000000;
  const INLINE_HANDLER_PROTOS = [
    window,
    Window.prototype,
    Document.prototype,
    Element.prototype,
    HTMLElement.prototype,
  ];
  const INLINE_HANDLER_NAMES = [
    'oncontextmenu',
    'onselectstart',
    'ondragstart',
    'oncopy',
    'oncut',
    'onpaste',
    'onkeydown',
    'onkeyup',
    'onkeypress',
  ];
  const UNBLOCKED_EVENT_TYPES = new Set([
    'contextmenu',
    'selectstart',
    'dragstart',
    'copy',
    'cut',
    'paste',
  ]);
  const DEVTOOL_KEY_PATTERNS = [
    (event) => event.key === 'F12' || event.code === 'F12' || event.keyCode === 123,
    (event) => event.ctrlKey && event.shiftKey && ['I', 'J', 'C'].includes(normalizeKey(event)),
    (event) => event.metaKey && event.altKey && ['I', 'J', 'C'].includes(normalizeKey(event)),
    (event) => event.metaKey && event.shiftKey && normalizeKey(event) === 'C',
    (event) => (event.ctrlKey || event.metaKey) && normalizeKey(event) === 'U',
    (event) => event.ctrlKey && normalizeKey(event) === 'S',
  ];
  const SCRIPT_KEYWORDS = [
    'disable-devtool',
    'disabledevtool',
    'disable devtool',
    'DisableDevtool',
    'ondevtoolopen',
    'ondevtoolclose',
  ];
  const CALLBACK_KEYWORDS = [
    'disable-devtool',
    'disabledevtool',
    'DisableDevtool',
    'ondevtoolopen',
    'ondevtoolclose',
    'devtool',
    'devtools',
    'isSuspend',
    'clearLog',
    'rewriteHTML',
    'detector',
    'eruda',
    'vconsole',
    'debugger',
  ];
  const RUNTIME_GUARD_KEYWORDS = [
    'preventDefault',
    'returnValue=!1',
    'returnValue = !1',
    'checkWindowSizeUneven',
    'outerWidth',
    'innerWidth',
  ];

  let config = null;
  let initialized = false;
  let fakeTimerId = BLOCKED_TIMER_BASE;
  const stats = {
    blockedScripts: 0,
    blockedListeners: 0,
    blockedTimers: 0,
    releasedEvents: 0,
    blockedDynamicCode: 0,
  };

  function isDebugEnabled() {
    if (window.__antiDisableDevtoolDebug === undefined) {
      window.__antiDisableDevtoolDebug = localStorage.getItem(DEBUG_KEY) === 'true';
    }
    return window.__antiDisableDevtoolDebug;
  }

  function log(message, ...args) {
    if (isDebugEnabled()) {
      console.log(`[Anti-Disable-DevTool] ${message}`, ...args);
    }
  }

  function error(message, ...args) {
    console.error(`[Anti-Disable-DevTool] ${message}`, ...args);
  }

  function normalizeKey(event) {
    return String(event.code || event.key || '').replace(/^Key/, '').toUpperCase();
  }

  function listenerSource(listener) {
    if (!listener) return '';

    try {
      if (typeof listener === 'function') {
        return Function.prototype.toString.call(listener);
      }
      if (typeof listener.handleEvent === 'function') {
        return Function.prototype.toString.call(listener.handleEvent);
      }
    } catch (_err) {}

    return '';
  }

  function normalizeSourceText(value) {
    return String(value || '')
      .replace(/\s+/g, '')
      .toLowerCase()
      .replace(/antidisabledevtool/g, '');
  }

  function sourceContainsKeyword(source, keywords) {
    const normalized = normalizeSourceText(source);
    return keywords.some((keyword) => normalized.includes(normalizeSourceText(keyword)));
  }

  function isDevtoolShortcut(event) {
    return DEVTOOL_KEY_PATTERNS.some((matcher) => {
      try {
        return matcher(event);
      } catch (_err) {
        return false;
      }
    });
  }

  function shouldReleaseEvent(event) {
    if (!event) return false;
    if (UNBLOCKED_EVENT_TYPES.has(event.type)) return true;
    if (event.type === 'keydown' || event.type === 'keyup' || event.type === 'keypress') {
      return isDevtoolShortcut(event);
    }
    return false;
  }

  function isSuspiciousListener(type, listener) {
    const source = listenerSource(listener);
    if (!source) return false;

    if (type === 'contextmenu' || type === 'selectstart' || type === 'copy' || type === 'cut' || type === 'paste' || type === 'dragstart') {
      return source.includes('preventDefault') || sourceContainsKeyword(source, CALLBACK_KEYWORDS);
    }

    if (type === 'keydown' || type === 'keyup' || type === 'keypress') {
      return sourceContainsKeyword(source, CALLBACK_KEYWORDS) ||
        ((sourceContainsKeyword(source, RUNTIME_GUARD_KEYWORDS) || /return\s+!1/.test(source)) &&
          /(which|keyCode|ctrlKey|shiftKey|metaKey|altKey|preventDefault)/.test(source)) ||
        /key(Code)?\s*={0,3}\s*123/.test(source) ||
        /F12/.test(source) ||
        /(ctrlKey|metaKey).*(shiftKey).*[IJC]/i.test(source) ||
        /(ctrlKey|metaKey).*[U]/i.test(source);
    }

    if (type === 'resize') {
      return sourceContainsKeyword(source, CALLBACK_KEYWORDS) ||
        sourceContainsKeyword(source, RUNTIME_GUARD_KEYWORDS);
    }

    return false;
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return null;

      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;

      return {
        enabled: parsed.enabled === true,
        strategy: parsed.strategy || 'unlockAll',
      };
    } catch (err) {
      error('读取配置失败', err);
      return null;
    }
  }

  function saveConfig(nextConfig) {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(nextConfig));
      return true;
    } catch (err) {
      error('保存配置失败', err);
      return false;
    }
  }

  function protectDefineProperty() {
    const originalDefineProperty = Object.defineProperty;

    Object.defineProperty = function(target, property, descriptor) {
      if (property === 'isProd') {
        log('强制将 isProd 锁定为 false');
        descriptor = {
          configurable: descriptor?.configurable ?? false,
          enumerable: descriptor?.enumerable ?? true,
          writable: false,
          value: false,
        };
      }

      return originalDefineProperty.call(Object, target, property, descriptor);
    };
  }

  function installCaptureGuards() {
    const releaseEvent = (event) => {
      if (!shouldReleaseEvent(event)) return;

      stats.releasedEvents += 1;
      event.stopImmediatePropagation();
      log(`已放行事件: ${event.type}`);
    };

    const eventTypes = [
      'keydown',
      'keyup',
      'keypress',
      'contextmenu',
      'selectstart',
      'copy',
      'cut',
      'paste',
      'dragstart',
    ];

    eventTypes.forEach((type) => {
      window.addEventListener(type, releaseEvent, true);
      document.addEventListener(type, releaseEvent, true);
    });
  }

  function installListenerGuard() {
    const originalAddEventListener = EventTarget.prototype.addEventListener;

    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (isSuspiciousListener(type, listener)) {
        stats.blockedListeners += 1;
        log(`拦截监听器: ${type}`, listenerSource(listener));
        return;
      }

      return originalAddEventListener.call(this, type, listener, options);
    };
  }

  function installInlineHandlerGuards() {
    INLINE_HANDLER_PROTOS.forEach((target) => {
      if (!target) return;

      INLINE_HANDLER_NAMES.forEach((property) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, property);
        if (descriptor && descriptor.configurable === false) return;

        const storageKey = Symbol(`anti-disable-devtool:${property}`);
        Object.defineProperty(target, property, {
          configurable: true,
          enumerable: descriptor?.enumerable ?? false,
          get() {
            return this[storageKey] || null;
          },
          set(value) {
            const type = property.slice(2);
            if (typeof value === 'function' && isSuspiciousListener(type, value)) {
              stats.blockedListeners += 1;
              this[storageKey] = null;
              log(`拦截内联处理器: ${property}`);
              return;
            }
            this[storageKey] = value;
          },
        });
      });
    });
  }

  function shouldBlockDynamicCode(source) {
    if (!source) return false;
    return sourceContainsKeyword(source, CALLBACK_KEYWORDS);
  }

  function installDynamicCodeGuard() {
    const OriginalFunction = window.Function;

    window.Function = new Proxy(OriginalFunction, {
      apply(target, thisArg, args) {
        if (args.length && shouldBlockDynamicCode(args[args.length - 1])) {
          stats.blockedDynamicCode += 1;
          log('拦截可疑 Function 调用');
          return function() {};
        }

        return Reflect.apply(target, thisArg, args);
      },
      construct(target, args, newTarget) {
        if (args.length && shouldBlockDynamicCode(args[args.length - 1])) {
          stats.blockedDynamicCode += 1;
          log('拦截可疑 Function 构造');
          return function() {};
        }

        return Reflect.construct(target, args, newTarget);
      },
    });
  }

  function installTimerGuard() {
    const originalSetInterval = window.setInterval;
    const originalSetTimeout = window.setTimeout;

    function isBlockedTimerCallback(callback) {
      if (typeof callback === 'string') {
        return shouldBlockDynamicCode(callback);
      }

      return shouldBlockDynamicCode(listenerSource(callback));
    }

    function nextFakeTimerId() {
      fakeTimerId += 1;
      return fakeTimerId;
    }

    window.setInterval = function(callback, delay, ...args) {
      if (isBlockedTimerCallback(callback)) {
        stats.blockedTimers += 1;
        log('拦截可疑 setInterval');
        return nextFakeTimerId();
      }

      return originalSetInterval.call(this, callback, delay, ...args);
    };

    window.setTimeout = function(callback, delay, ...args) {
      if (isBlockedTimerCallback(callback)) {
        stats.blockedTimers += 1;
        log('拦截可疑 setTimeout');
        return nextFakeTimerId();
      }

      return originalSetTimeout.call(this, callback, delay, ...args);
    };
  }

  function installWindowSizeGuard() {
    const baselineOuterWidth = window.outerWidth - window.innerWidth;
    const baselineOuterHeight = window.outerHeight - window.innerHeight;

    function overrideGetter(target, property, getter) {
      const descriptor = Object.getOwnPropertyDescriptor(target, property);
      if (descriptor && descriptor.configurable === false) return;

      Object.defineProperty(target, property, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get: getter,
      });
    }

    overrideGetter(window, 'outerWidth', () => window.innerWidth + baselineOuterWidth);
    overrideGetter(window, 'outerHeight', () => window.innerHeight + baselineOuterHeight);
  }

  function sanitizeDisableDevtoolExport(value) {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
      return createDisableDevtoolStub();
    }

    const target = value;
    const noop = () => false;
    const patches = {
      isSuspend: false,
      isRunning: false,
      isDevToolOpened: false,
      ondevtoolopen: null,
      ondevtoolclose: null,
      stop: noop,
      toggle: noop,
      clear: noop,
      isOpen: noop,
      isDevToolOpen: noop,
    };

    Object.keys(patches).forEach((key) => {
      try {
        target[key] = patches[key];
      } catch (_err) {}
    });

    return target;
  }

  function createDisableDevtoolStub() {
    const stub = function() {
      return stub;
    };

    return sanitizeDisableDevtoolExport(stub);
  }

  function installDisableDevtoolStub() {
    let currentValue = createDisableDevtoolStub();

    Object.defineProperty(window, 'DisableDevtool', {
      configurable: true,
      enumerable: true,
      get() {
        return currentValue;
      },
      set(value) {
        currentValue = sanitizeDisableDevtoolExport(value);
        log('已接管 window.DisableDevtool');
      },
    });
  }

  function isSuspiciousScript(node) {
    if (!(node instanceof HTMLScriptElement)) return false;

    const src = node.src || '';
    const text = node.textContent || '';
    return sourceContainsKeyword(src, SCRIPT_KEYWORDS) || sourceContainsKeyword(text, SCRIPT_KEYWORDS);
  }

  function neutralizeScript(node) {
    if (!isSuspiciousScript(node) || node.__antiDisableDevtoolBlocked) {
      return node;
    }

    node.__antiDisableDevtoolBlocked = true;
    stats.blockedScripts += 1;
    log('拦截可疑脚本', node.src || '[inline]');

    try {
      const replacement = document.createElement('script');
      replacement.type = 'javascript/blocked';
      replacement.textContent = '';
      replacement.__antiDisableDevtoolBlocked = true;
      return replacement;
    } catch (_err) {
      return document.createComment('anti-disable-devtool blocked script');
    }
  }

  function installScriptGuard() {
    const originalAppendChild = Node.prototype.appendChild;
    const originalInsertBefore = Node.prototype.insertBefore;
    const originalReplaceChild = Node.prototype.replaceChild;

    Node.prototype.appendChild = function(node) {
      return originalAppendChild.call(this, neutralizeScript(node));
    };

    Node.prototype.insertBefore = function(node, referenceNode) {
      return originalInsertBefore.call(this, neutralizeScript(node), referenceNode);
    };

    Node.prototype.replaceChild = function(newChild, oldChild) {
      return originalReplaceChild.call(this, neutralizeScript(newChild), oldChild);
    };

    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLScriptElement) {
            neutralizeScript(node);
            return;
          }

          if (node instanceof Element) {
            node.querySelectorAll('script').forEach(neutralizeScript);
          }
        });
      });
    });

    const startObserve = () => {
      if (!document.documentElement) {
        window.setTimeout(startObserve, 0);
        return;
      }

      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
      document.querySelectorAll('script').forEach(neutralizeScript);
    };

    startObserve();
  }

  function exposeHelpers() {
    window.__antiDisableDevtool = {
      getStats() {
        const snapshot = { ...stats };
        console.table(snapshot);
        return snapshot;
      },
      releaseAll() {
        return 'Anti Disable DevTool guards are active';
      },
    };
  }

  function installGuards() {
    protectDefineProperty();
    installCaptureGuards();
    installListenerGuard();
    installInlineHandlerGuards();
    installDynamicCodeGuard();
    installTimerGuard();
    installWindowSizeGuard();
    installDisableDevtoolStub();
    installScriptGuard();
    exposeHelpers();
  }

  function init(nextConfig) {
    if (initialized) return;

    config = nextConfig;
    if (!config.enabled) {
      log('当前网站未启用保护');
      return;
    }

    installGuards();
    initialized = true;
    log(`统一解封模式已启用: ${config.strategy}`);
  }

  function main() {
    const currentConfig = loadConfig();
    if (!currentConfig) {
      log('没有找到配置，默认不启用保护');
      return;
    }

    init(currentConfig);
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || data?.__from !== 'ext') return;

    switch (data.action) {
      case 'saveConfig':
        saveConfig(data.payload);
        window.postMessage({ __from: 'page', action: 'ack', __replyTo: data.__reqId, payload: true }, '*');
        break;
      case 'getConfig': {
        const currentConfig = loadConfig();
        window.postMessage({ __from: 'page', action: 'ack', __replyTo: data.__reqId, payload: currentConfig }, '*');
        break;
      }
      default:
        break;
    }
  });

  main();
})();
