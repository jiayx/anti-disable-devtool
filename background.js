// chrome.storage.local is the source of truth. Chrome may discard dynamic
// registrations on extension updates or when reloading an unpacked extension.
const id = 'protect-sites';

function pattern(origin) {
  const url = new URL(origin);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== origin) {
    throw new Error('Expected an HTTP(S) origin');
  }
  // An omitted port would also match every non-standard port on this host.
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return url.protocol + '//' + url.hostname + ':' + port + '/*';
}

async function reconcile(origins) {
  const matches = origins.map(pattern).sort();
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (!matches.length) {
    if (current) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  } else if (!current) {
    await chrome.scripting.registerContentScripts([{
      id, matches, js: ['injector.js'], allFrames: true, matchOriginAsFallback: true,
      world: 'MAIN', runAt: 'document_start', persistAcrossSessions: true,
    }]);
  } else if (matches.length !== current.matches.length ||
      current.matches.sort().some((match, index) => match !== matches[index])) {
    await chrome.scripting.updateContentScripts([{ id, matches }]);
  }
}

async function checkTab({ tabId, origin }) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || tab.pendingUrl || new URL(tab.url).origin !== origin) {
    throw new Error('Tab changed');
  }
}

async function save(origins, origin, enabled) {
  const next = origins.filter(item => item !== origin);
  if (enabled) next.push(origin);
  await reconcile(next);
  try {
    await chrome.storage.local.set({ origins: next });
  } catch (error) {
    await reconcile(origins);
    throw error;
  }
}

async function reloadTab(site, enabled) {
  try {
    await checkTab(site);
    await chrome.tabs.reload(site.tabId);
    return { enabled, reloading: true };
  } catch {
    return { enabled, reloading: false };
  }
}

// Serialize startup, updates and changes from separate windows. The lock
// releases automatically even when a storage or scripting call fails.
function withOrigins(operation) {
  return navigator.locks.request('site-settings', async () => {
    const { origins } = await chrome.storage.local.get({ origins: [] });
    return operation(origins);
  });
}

function restore() {
  return withOrigins(reconcile).catch(error => console.error('Could not restore sites', error));
}

async function handle(message, origins) {
  await checkTab(message);
  const { origin, enabled, action } = message;
  switch (action) {
    case 'get':
      return { enabled: origins.includes(origin) };
    case 'set':
      if (typeof enabled !== 'boolean') throw new TypeError('Invalid site setting');
      await save(origins, origin, enabled);
      return reloadTab(message, enabled);
    case 'reload':
      await reconcile(origins);
      return reloadTab(message, origins.includes(origin));
    default:
      throw new Error('Unknown action');
  }
}

chrome.runtime.onInstalled.addListener(restore);
chrome.runtime.onStartup.addListener(restore);
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  withOrigins(origins => handle(message, origins)).then(respond, () => respond(null));
  return true;
});
