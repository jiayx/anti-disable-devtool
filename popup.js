const $ = id => document.getElementById(id);
const toggle = $('enable-protection');
const refresh = $('refresh');
const reload = $('reload');


$('version').textContent = 'v' + chrome.runtime.getManifest().version;

const mac = navigator.userAgentData.platform === 'macOS';
for (const row of document.querySelectorAll('[data-keys]')) {
  for (const key of (mac ? row.dataset.mac : row.dataset.keys).split(' ')) {
    const kbd = document.createElement('kbd');
    kbd.textContent = key;
    row.append(kbd);
  }
}

function getSite(tab) {
  if (!tab?.url || !/^https?:\/\//.test(tab.url)) return null;
  const url = new URL(tab.url);
  if (url.hostname === 'chromewebstore.google.com' ||
      (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'))) return null;
  return { tabId: tab.id, origin: url.origin, host: url.host };
}

// This runs in the top frame. Only return bounded, display-only data to the popup.
function readActivity(origin) {
  if (location.origin !== origin) return null;
  const stats = window.__antiDisableDevtool?.getStats?.();
  if (!stats || !Number.isSafeInteger(stats.blockedCalls) || stats.blockedCalls < 0 ||
      !Number.isSafeInteger(stats.releasedEvents) || stats.releasedEvents < 0) return null;
  return {
    blockedCalls: stats.blockedCalls,
    releasedEvents: stats.releasedEvents,
    version: typeof stats.version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(stats.version)
      ? stats.version : null,
  };
}

const states = {
  on: ['保护已开启', '切换保护会自动刷新当前页面'],
  off: ['保护已关闭', '切换保护会自动刷新当前页面'],
  stale: ['等待刷新', '设置已保存，刷新后在本页生效。'],
  loading: ['正在刷新', '刷新完成后生效'],
  unsupported: ['此页不可用', '请在普通 HTTP 或 HTTPS 网页上使用。'],
  error: ['无法读取页面', '请检查站点权限，或重新打开弹窗。'],
};

function render(state, enabled, stats, error) {
  const [title, notice] = states[state];
  document.body.dataset.state = state;
  $('status').textContent = error ?? title;
  $('notice').textContent = notice;
  toggle.checked = enabled;
  toggle.disabled = !['on', 'off', 'stale'].includes(state);
  refresh.disabled = state === 'unsupported';
  reload.hidden = state !== 'stale';
  reload.disabled = false;
  $('detected').textContent = stats?.version ? 'disable-devtool ' + stats.version : '';
  $('blocked').textContent = stats?.blockedCalls ?? '—';
  $('released').textContent = stats?.releasedEvents ?? '—';
}

async function inspect(site) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: site.tabId, frameIds: [0] },
    world: 'MAIN',
    func: readActivity,
    args: [site.origin],
  });
  return frame?.result;
}

function bindSite(site) {
  $('host').textContent = site.host;
  $('host').title = site.origin;
  let enabled = false;
  let revision = 0;

  // A fast reload can complete before tabs.reload resolves. Only the latest
  // request may update the popup, including when navigation interrupts a read.
  async function run(action, next) {
    const request = ++revision;
    toggle.disabled = refresh.disabled = reload.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        tabId: site.tabId, origin: site.origin, action, enabled: next,
      });
      if (request !== revision) return;
      if (!result) throw new Error('Site settings unavailable');
      enabled = result.enabled;
      if (action !== 'get') {
        render(result.reloading ? 'loading' : 'stale', enabled);
        return;
      }
      const stats = await inspect(site);
      if (request !== revision) return;
      const state = Boolean(stats) !== enabled ? 'stale' : enabled ? 'on' : 'off';
      render(state, enabled, stats);
    } catch {
      if (request === revision) {
        render('error', enabled, null, action === 'get' ? undefined : '未能应用设置');
      }
    }
  }

  toggle.addEventListener('change', () => run('set', toggle.checked));
  reload.addEventListener('click', () => run('reload'));
  refresh.addEventListener('click', () => run('get'));
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (site.tabId === tabId && info.status === 'complete') run('get');
  });
  run('get');
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const site = getSite(tab);
  if (site) bindSite(site);
  else render('unsupported', false);
}

init().catch(() => render('error', false, null, '无法读取标签页'));
