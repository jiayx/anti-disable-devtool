// Registered only for enabled origins, in MAIN at document_start.
(() => {
  'use strict';

  const stats = { blockedCalls: 0, releasedEvents: 0, version: null };
  const nativeAssign = Object.assign;
  const apply = Reflect.apply;
  const describe = Object.getOwnPropertyDescriptor;
  const sourceOf = Function.prototype.call.bind(Function.prototype.toString);
  const protectedExports = new WeakSet();

  function blocked() {
    stats.blockedCalls++;
    return { success: false, reason: 'blocked by Anti Disable DevTool' };
  }

  function guardExport(fn) {
    // Keep the real export's properties (including the detector enum and helpers).
    // Never invoke the original initializer, even via new or a bound reference.
    const guarded = new Proxy(fn, { apply: blocked, construct: blocked });
    protectedExports.add(guarded);
    return guarded;
  }

  function isInitializer(fn) {
    // First check function text, so unrelated callable proxies/getters aren't queried.
    const source = sourceOf(fn);
    return source.includes('isRunning') && source.includes('detectors') &&
      source.includes('already running') &&
      describe(fn, 'isRunning')?.value === false &&
      describe(fn, 'isSuspend')?.value === false &&
      typeof describe(fn, 'isDevToolOpened')?.value === 'function' &&
      typeof describe(fn, 'DetectorType')?.value === 'object';
  }

  // 0.3.x calls the result of Object.assign directly for [disable-devtool-auto],
  // before assigning window.DisableDevtool. CommonJS bundles may never assign it.
  Object.assign = {
    assign(target, source) {
      const result = apply(nativeAssign, this, arguments);
      if (typeof target !== 'function' || arguments.length !== 2 || !isInitializer(result)) {
        return result;
      }
      const version = describe(result, 'version')?.value;
      if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) {
        stats.version = version;
      }
      return guardExport(result);
    },
  }.assign;

  // Fallback for direct global assignments from differently packaged builds.
  let current;
  Object.defineProperty(window, 'DisableDevtool', {
    configurable: true,
    enumerable: true,
    get() { return current; },
    set(value) {
      current = typeof value === 'function' && !protectedExports.has(value)
        ? guardExport(value) : value;
    },
  });

  function isShortcut(event) {
    const { ctrlKey, metaKey, altKey, shiftKey } = event;
    if (event.code === 'F12' || event.key === 'F12') return true;
    if (!ctrlKey && !metaKey) return false;
    const key = (event.code || event.key || '').replace(/^Key/, '').toUpperCase();
    if (ctrlKey && !metaKey && !altKey) {
      return shiftKey ? ['I', 'J', 'C'].includes(key) : key === 'U';
    }
    if (metaKey && !ctrlKey) {
      return altKey && !shiftKey ? ['I', 'J', 'C', 'U'].includes(key)
        : !altKey && shiftKey && key === 'C';
    }
    return false;
  }

  function release(event) {
    if (!isShortcut(event)) return;
    if (event.type === 'keydown' && !event.repeat) stats.releasedEvents++;
    event.stopImmediatePropagation();
  }

  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, release, true);
  }

  Object.defineProperty(window, '__antiDisableDevtool', {
    configurable: true,
    value: Object.freeze({ getStats: () => ({ ...stats }) }),
  });
})();
