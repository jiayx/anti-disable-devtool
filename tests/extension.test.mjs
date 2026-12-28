import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';

const root = process.env.EXTENSION_PATH || process.cwd();
const upstream = await readFile('node_modules/disable-devtool/disable-devtool.min.js', 'utf8');
const origin = 'https://app.example.test';
const pages = {
  '/control': '<script src="/vendor.js"></script><script>DisableDevtool({detectors:[],clearLog:false})</script>',
  '/': '<script disable-devtool-auto disable-select disable-copy src="/vendor.js"></script>',
  '/manual': `<script src="/vendor.js"></script><script>
      window.result = DisableDevtool({disableCopy:true, disableSelect:true});
      window.after = true;
    </script>`,
  '/bundle': `<script>
    (function(module, exports) {
      ${upstream}
      const lib = module.exports;
      window.result = lib({ disableMenu: true });
      window.running = lib.isRunning;
    })({}, {});
    window.after = true;
  </script>`,
  '/frames': '<iframe src="/"></iframe><iframe src="https://other.example.test/empty"></iframe><iframe srcdoc="<p>hello</p>"></iframe>',
  '/empty': '',
};

async function launch(profile) {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root],
  });
  context.setDefaultTimeout(8000);
  await context.route(/^https?:/, async route => {
    if (!new URL(route.request().url()).hostname.endsWith('.example.test')) return route.abort();
    const path = new URL(route.request().url()).pathname;
    if (path === '/vendor.js') {
      await route.fulfill({ contentType: 'text/javascript', body: upstream });
    } else {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script>window.early=!!window.__antiDisableDevtool</script>' + (pages[path] ?? ''),
      });
    }
  });
  return context;
}

test('Chrome MV3 — real extension with the published disable-devtool build', { timeout: 60000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'anti-ddt-'));
  let context = await launch(profile);
  t.after(async () => {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  });
  const popup = context.pages()[0];
  await popup.goto('chrome://extensions/');
  const id = await popup.locator('extensions-item').filter({ hasText: 'Anti Disable DevTool' }).first().getAttribute('id');
  const popupUrl = 'chrome-extension://' + id + '/popup.html';
  let tab = await context.newPage();
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  const open = async () => {
    await tab.bringToFront();
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.body.dataset.state !== 'loading');
    return popup.getAttribute('body', 'data-state');
  };
  const toggle = async state => {
    await Promise.all([tab.waitForEvent('load'), popup.getByRole('switch').click()]);
    await popup.waitForFunction(s => document.body.dataset.state === s, state);
  };
  const shot = async name => {
    if (process.env.POPUP_SHOTS) {
      await popup.locator('body').screenshot({ path: join(process.env.POPUP_SHOTS, name + '.png'), animations: 'disabled' });
    }
  };

  await tab.goto(origin + '/control');
  assert.equal(await open(), 'off');
  await shot('off');
  assert.equal(await tab.evaluate(() => window.early), false);
  assert.equal(await tab.evaluate(() => window.dispatchEvent(new Event('contextmenu', { cancelable: true }))), false);
  await toggle('on');
  await tab.goto(origin);
  assert.equal(await open(), 'on');
  await shot('on');
  assert.equal(await popup.textContent('#blocked'), '1');
  assert.match(await popup.textContent('#detected'), /0\.3\.9/);
  await popup.locator('summary').click();
  await shot('keys');

  await t.test('auto start is stopped before the first script, without breaking the public API', async () => {
    assert.deepEqual(await tab.evaluate(() => ({
      early, version: DisableDevtool.version, running: DisableDevtool.isRunning,
      opened: DisableDevtool.isDevToolOpened(), size: DisableDevtool.DetectorType.Size,
      menu: window.dispatchEvent(new Event('contextmenu', { cancelable: true })),
      copy: window.dispatchEvent(new Event('copy', { cancelable: true })),
    })), {early: true, version: '0.3.9', running: false, opened: false, size: 2, menu: true, copy: true});
  });

  await t.test('manual and bundled initialization leave the rest of the script intact', async () => {
    for (const path of ['/manual', '/bundle']) {
      await tab.goto(origin + path);
      assert.deepEqual(await tab.evaluate(() => [
        result.success, after, window.running ?? DisableDevtool.isRunning,
        __antiDisableDevtool.getStats().blockedCalls,
      ]), [false, true, false, 1]);
    }
  });

  await t.test('dynamic auto-start and reassigned globals', async () => {
    await tab.goto(origin + '/empty');
    await tab.evaluate(() => new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor.js';
      s.setAttribute('disable-devtool-auto', '');
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load fixture'));
      document.head.append(s);
    }));
    assert.deepEqual(await tab.evaluate(() => {
      window.DisableDevtool = () => { throw Error('must not run'); };
      const result = DisableDevtool();
      return [result.success, __antiDisableDevtool.getStats().blockedCalls];
    }), [false, 2]);
  });

  await t.test('native page interactions, timers, Function, and ordinary Object.assign still work', async () => {
    await tab.goto(origin + '/empty');
    assert.deepEqual(await tab.evaluate(async () => {
      const events = [];
      const isOpen = true;
      const isRunning = true;
      document.oncopy = () => events.push('copy');
      document.addEventListener('contextmenu', e => {
        if (isOpen) { e.preventDefault(); events.push('menu'); }
      });
      document.dispatchEvent(new Event('copy', {bubbles: true}));
      const menu = document.dispatchEvent(new Event('contextmenu', {cancelable: true}));
      await new Promise(resolve => setTimeout(() => { if (isRunning) resolve(); }, 0));
      const fn = () => true;
      const assigned = Object.assign(fn, {isRunning, isSuspend: false, isDevToolOpened() {}});
      const script = document.createElement('script');
      script.textContent = 'window.note="disable-devtool"';
      document.head.appendChild(script);
      return [events, menu, assigned === fn, new Function('const isOpen = true; return isOpen')(), window.note];
    }), [['copy', 'menu'], false, true, true, 'disable-devtool']);
  });

  await t.test('shortcuts are counted once while normal editing and save shortcuts still reach the app', async () => {
    assert.deepEqual(await tab.evaluate(() => {
      document.onkeydown = e => e.preventDefault();
      const send = options => document.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, ...options,
      }));
      return [send({key: 'F12'}), send({code: 'KeyI', ctrlKey: true, shiftKey: true}),
        send({code: 'KeyU', metaKey: true, altKey: true}), send({key: 'u', ctrlKey: true}),
        send({key: 's', ctrlKey: true}), send({key: 'c', metaKey: true}),
        send({key: 'F12', repeat: true}), __antiDisableDevtool.getStats().releasedEvents];
    }), [true,true,true,true,false,false,true,4]);
    assert.equal(await open(), 'on');
    assert.equal(await popup.textContent('#released'), '4');
  });

  await t.test('registration is scoped by scheme, host, port and frame origin', async () => {
    await tab.goto(origin + '/frames');
    for (const frame of tab.frames()) {
      assert.equal(await frame.evaluate(() => !!window.__antiDisableDevtool),
        !frame.url().includes('other.example.test'), frame.url());
    }
    assert.equal(tab.frames().length, 4);
    for (const other of [origin + ':8443', 'http://app.example.test', 'https://other.example.test']) {
      await tab.goto(other + '/empty');
      assert.equal(await tab.evaluate(() => window.early), false);
      assert.equal(await open(), 'off');
    }
  });

  await t.test('multiple sites and an older tab waiting for reload', async () => {
    const other = origin + ':8443/empty';
    const older = await context.newPage();
    await older.goto(other);
    await tab.goto(other);
    assert.equal(await open(), 'off');
    await toggle('on');
    assert.equal(await tab.evaluate(() => window.early), true);
    await tab.goto(origin + '/empty');
    assert.equal(await tab.evaluate(() => window.early), true);
    const original = tab;
    tab = older;
    assert.equal(await open(), 'stale');
    await shot('stale');
    await Promise.all([tab.waitForEvent('load'), popup.locator('#reload').click()]);
    await popup.waitForSelector('body[data-state="on"]');
    await toggle('off');
    assert.equal(await tab.evaluate(() => window.early), false);
    await older.close();
    tab = original;
    await tab.reload();
    assert.equal(await tab.evaluate(() => window.early), true);
  });

  await t.test('failed storage writes restore the registration and leave the page alone', async () => {
    assert.equal(await open(), 'on');
    const worker = context.serviceWorkers().find(w => w.url().endsWith('/background.js'));
    await worker.evaluate(() => {
      const storage = chrome.storage.local;
      const original = storage.set;
      storage.set = async () => {
        storage.set = original;
        throw Error('simulated storage failure');
      };
    });
    await tab.evaluate(() => window.notReloaded = true);
    await popup.getByRole('switch').click();
    await popup.waitForSelector('body[data-state="error"]');
    assert.ok(await popup.getByRole('switch').isChecked());
    assert.ok(await tab.evaluate(() => window.notReloaded));
    assert.deepEqual(await popup.evaluate(async () =>
      (await chrome.scripting.getRegisteredContentScripts()).map(rule => rule.matches)
    ), [[origin + ':443/*']]);
    await popup.locator('#refresh').click();
    await popup.waitForSelector('body[data-state="on"]');
  });

  await t.test('a stale popup cannot change or reload another active tab', async () => {
    assert.equal(await open(), 'on');
    const other = await context.newPage();
    await other.goto('https://other.example.test/empty');
    await other.bringToFront();
    await other.evaluate(() => window.notReloaded = true);
    await popup.getByRole('switch').click();
    await popup.waitForSelector('body[data-state="error"]');
    assert.ok(await other.evaluate(() => window.notReloaded));
    assert.deepEqual(await popup.evaluate(async () => (await chrome.storage.local.get('origins')).origins), [origin]);
    await other.close();
    assert.equal(await open(), 'on');
  });

  await t.test('page messages and storage cannot overwrite browser settings', async () => {
    await tab.goto(origin + '/empty');
    await tab.evaluate(() => {
      localStorage.clear();
      window.postMessage({__from:'ext', action:'saveConfig',payload:{enabled:false}},'*');
    });
    await tab.reload();
    assert.equal(await tab.evaluate(() => window.early), true);
  });

  await t.test('unsupported pages have a disabled switch', async () => {
    await tab.goto('about:blank');
    assert.equal(await open(), 'unsupported');
    assert.ok(await popup.getByRole('switch').isDisabled());
    await shot('unsupported');
  });

  await context.close();
  context = await launch(profile);
  context.on('weberror', error => errors.push(error.error().message));
  tab = context.pages()[0];
  const reopened = await context.newPage();
  await reopened.goto(popupUrl);
  await reopened.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 1);
  await tab.bringToFront();
  await tab.goto(origin + '/control');
  assert.equal(await tab.evaluate(() => window.early), true, 'persists across Chrome restarts');
  await reopened.reload();
  await reopened.waitForSelector('body[data-state="on"]');
  await Promise.all([tab.waitForEvent('load'), reopened.getByRole('switch').click()]);
  assert.equal(await tab.evaluate(() => window.early), false);
  assert.deepEqual(errors, []);
});
