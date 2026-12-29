// ServiceNow Watcher – background service worker

const DEFAULTS = {
  instance: '',                       // np. https://firma.service-now.com
  listUrl: '',                        // wklejony link do listy (opcjonalnie)
  table: 'wm_task',                   // tabela do sprawdzania
  query: 'active=true',               // encoded query (możesz wkleić "Copy query" z listy)
  states: 'Pending Dispatch, Assigned', // stany do obserwowania (puste = wszystko z zapytania)
  onlyMine: false,                    // dodatkowo tylko "Assigned to = ja"
  assignmentGroups: '',               // nazwy Assignment group, po przecinku
  dispatchGroups: '',                 // nazwy Dispatch group, po przecinku
  intervalMin: 2,                     // co ile minut sprawdzać
  notify: true,                       // powiadomienia systemowe o nowych
  keepAlive: true,                    // podtrzymuj sesję ServiceNow
  autoRelogin: true                   // po wygaśnięciu sesji spróbuj zalogować w tle (SSO)
};

const KEEPALIVE_MIN = 10;             // co ile minut "pingować" ServiceNow
const RELOGIN_COOLDOWN_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FIELDS = 'sys_id,number,short_description,state,assigned_to,assignment_group,dispatch_group,priority,sys_updated_on';
let polling = false;

async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

function baseUrl(s) {
  return (s.instance || '').trim().replace(/\/+$/, '');
}

// ---------- harmonogram ----------
async function setup() {
  const s = await getSettings();
  const period = Math.max(0.5, Number(s.intervalMin) || 2);
  await chrome.alarms.clear('poll');
  chrome.alarms.create('poll', { periodInMinutes: period, delayInMinutes: 0.05 });
  await chrome.alarms.clear('keepalive');
  if (s.keepAlive) chrome.alarms.create('keepalive', { periodInMinutes: KEEPALIVE_MIN, delayInMinutes: KEEPALIVE_MIN });
  await updateBadge();
}

chrome.runtime.onInstalled.addListener(async (d) => {
  await setup();
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(setup);
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  if (changes.instance) await chrome.storage.local.remove(['snToken', 'items', 'seen']);
  await setup();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'poll') poll();
  if (a.name === 'keepalive') keepAlive();
});

// Podtrzymanie sesji: wczytanie zwykłej strony UI odświeża licznik bezczynności
// (samo REST API nie zawsze to robi). Przy okazji odświeża token g_ck.
async function keepAlive() {
  const s = await getSettings();
  const base = baseUrl(s);
  if (!base || !s.keepAlive) return;
  try {
    const r = await fetch(base + '/navpage.do', { credentials: 'include', cache: 'no-store' });
    const m = (await r.text()).match(/g_ck\s*=\s*['"]([a-f0-9]{20,})['"]/i);
    if (m) await chrome.storage.local.set({ snToken: m[1] });
  } catch (e) { /* offline – spróbujemy następnym razem */ }
}

// ---------- autoryzacja (sesja z przeglądarki) ----------
function doFetch(url, token) {
  const headers = { Accept: 'application/json' };
  if (token) headers['X-UserToken'] = token;
  return fetch(url, { credentials: 'include', headers, cache: 'no-store' });
}

async function tokenFromTab(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: () => (typeof window.g_ck === 'string' && window.g_ck ? window.g_ck : null)
    });
    return results.map((r) => r.result).find(Boolean) || null;
  } catch (e) {
    return null; // np. karta jest akurat na stronie logowania SSO (inna domena)
  }
}

// Po wygaśnięciu sesji: otwiera ServiceNow w karcie w tle. Jeśli logowanie
// firmowe (SSO) jest jeszcze ważne, sesja odnowi się sama i karta się zamknie.
// Jeśli trzeba wpisać hasło/MFA – karta zostaje otwarta do zalogowania.
async function reloginViaTab(base) {
  const st = await chrome.storage.local.get({ lastRelogin: 0, reloginTabId: null });
  if (st.reloginTabId) {
    try { await chrome.tabs.get(st.reloginTabId); return null; } catch (e) { /* karta zamknięta */ }
  }
  if (Date.now() - st.lastRelogin < RELOGIN_COOLDOWN_MS) return null;

  const tab = await chrome.tabs.create({ url: base + '/navpage.do', active: false });
  await chrome.storage.local.set({ lastRelogin: Date.now(), reloginTabId: tab.id });
  for (let i = 0; i < 20; i++) {
    await sleep(1500);
    const tok = await tokenFromTab(tab.id);
    if (tok) {
      await chrome.storage.local.set({ snToken: tok, reloginTabId: null });
      try { await chrome.tabs.remove(tab.id); } catch (e) { /* już zamknięta */ }
      return tok;
    }
  }
  return null; // karta zostaje – użytkownik musi się zalogować
}

async function refreshToken(base) {
  // 1) token g_ck z klasycznej strony ServiceNow (bez otwierania karty)
  for (const path of ['/navpage.do', '/home.do']) {
    try {
      const r = await fetch(base + path, { credentials: 'include', cache: 'no-store' });
      const html = await r.text();
      const m = html.match(/g_ck\s*=\s*['"]([a-f0-9]{20,})['"]/i);
      if (m) {
        await chrome.storage.local.set({ snToken: m[1] });
        return m[1];
      }
    } catch (e) { /* próbuj dalej */ }
  }
  // 2) z otwartej karty ServiceNow
  try {
    const tabs = await chrome.tabs.query({ url: base + '/*' });
    for (const tab of tabs) {
      try {
        const tok = await tokenFromTab(tab.id);
        if (tok) {
          await chrome.storage.local.set({ snToken: tok });
          return tok;
        }
      } catch (e) { /* karta bez dostępu */ }
    }
  } catch (e) { /* brak kart */ }
  return null;
}

async function snFetch(base, url) {
  let { snToken } = await chrome.storage.local.get('snToken');
  let res = await doFetch(url, snToken);
  const isJson = (r) => (r.headers.get('content-type') || '').includes('json');
  if (res.status === 401 || res.status === 403 || (res.ok && !isJson(res))) {
    snToken = await refreshToken(base);
    if (snToken) res = await doFetch(url, snToken);
  }
  if (res.status === 401 || res.status === 403 || (res.ok && !isJson(res))) {
    const s = await getSettings();
    if (s.autoRelogin) {
      snToken = await reloginViaTab(base);
      if (snToken) res = await doFetch(url, snToken);
    }
  }
  if (res.status === 401 || res.status === 403 || (res.ok && !isJson(res))) {
    throw new Error('Brak sesji – zaloguj się do ServiceNow w Edge i kliknij Odśwież.');
  }
  if (!res.ok) throw new Error(`ServiceNow zwrócił błąd ${res.status}`);
  return res.json();
}

// ---------- sprawdzanie ----------
function buildUrl(s) {
  const base = baseUrl(s);
  const parts = [];
  if (s.query && s.query.trim()) parts.push(s.query.trim());
  if (s.onlyMine) parts.push('assigned_to=javascript:gs.getUserID()');
  // grupy: Assignment group LUB Dispatch group (jeśli podane obie)
  const list = (v) => (v || '').split(',').map((x) => x.trim()).filter(Boolean).join(',');
  const ag = list(s.assignmentGroups);
  const dg = list(s.dispatchGroups);
  if (ag && dg) parts.push(`assignment_group.nameIN${ag}^ORdispatch_group.nameIN${dg}`);
  else if (ag) parts.push(`assignment_group.nameIN${ag}`);
  else if (dg) parts.push(`dispatch_group.nameIN${dg}`);
  parts.push('ORDERBYDESCsys_updated_on');
  const params = new URLSearchParams({
    sysparm_query: parts.join('^'),
    sysparm_display_value: 'true',
    sysparm_exclude_reference_link: 'true',
    sysparm_fields: FIELDS,
    sysparm_limit: '200'
  });
  return `${base}/api/now/table/${encodeURIComponent(s.table.trim())}?${params}`;
}

function listLink(s) {
  if (s.listUrl) return s.listUrl;
  const q = s.query ? `?sysparm_query=${encodeURIComponent(s.query)}` : '';
  return `${baseUrl(s)}/${s.table.trim()}_list.do${q}`;
}

function wantedStates(s) {
  return (s.states || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const s = await getSettings();
    const base = baseUrl(s);
    if (!base) {
      await chrome.storage.local.set({ status: { ok: false, msg: 'Ustaw adres ServiceNow w opcjach.', at: Date.now() } });
      await updateBadge();
      return;
    }
    const data = await snFetch(base, buildUrl(s));
    const wanted = wantedStates(s);
    const table = s.table.trim();
    const items = (data.result || [])
      .filter((r) => !wanted.length || wanted.includes(String(r.state || '').trim().toLowerCase()))
      .map((r) => ({
        id: r.sys_id,
        key: `${r.sys_id}|${r.state || ''}|${r.assigned_to || ''}`,
        number: r.number || r.sys_id,
        desc: r.short_description || '',
        state: r.state || '',
        assignedTo: r.assigned_to || '',
        group: r.assignment_group || '',
        dispatchGroup: r.dispatch_group || '',
        priority: r.priority || '',
        updated: r.sys_updated_on || '',
        url: `${base}/${table}.do?sys_id=${r.sys_id}`
      }));

    const st = await chrome.storage.local.get({ acked: {}, seen: [] });
    const keys = new Set(items.map((i) => i.key));

    // odhaczenia trzymamy tylko dla zgłoszeń, które nadal są na liście
    // (jak zgłoszenie wróci do stanu później, pojawi się ponownie)
    const acked = {};
    for (const k of Object.keys(st.acked)) if (keys.has(k)) acked[k] = st.acked[k];

    const seen = new Set(st.seen);
    const fresh = items.filter((i) => !acked[i.key] && !seen.has(i.key));
    const firstRun = st.seen.length === 0 && !(await chrome.storage.local.get('items')).items;

    await chrome.storage.local.set({
      items,
      acked,
      seen: [...keys],
      status: { ok: true, msg: `Znaleziono ${items.length}`, at: Date.now() },
      reloginTabId: null
    });

    if (s.notify && fresh.length && !firstRun) notifyNew(fresh, s);
  } catch (e) {
    const prev = (await chrome.storage.local.get('status')).status;
    const msg = String(e.message || e);
    await chrome.storage.local.set({ status: { ok: false, msg, at: Date.now() } });
    // jednorazowe powiadomienie, gdy sesja padnie (nie przy każdym sprawdzeniu)
    if (msg.startsWith('Brak sesji') && (!prev || prev.ok)) {
      const s = await getSettings();
      const id = 'sn-login-' + Date.now();
      await chrome.storage.local.set({ ['notif:' + id]: baseUrl(s) + '/navpage.do' });
      chrome.notifications.create(id, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Sesja ServiceNow wygasła',
        message: 'Kliknij, żeby zalogować się ponownie. Do tego czasu nowe zgłoszenia nie będą sprawdzane.',
        priority: 2,
        requireInteraction: true
      });
    }
  } finally {
    polling = false;
    await updateBadge();
  }
}

function notifyNew(fresh, s) {
  const one = fresh.length === 1 ? fresh[0] : null;
  const id = 'sn-' + Date.now();
  const url = one ? one.url : listLink(s);
  chrome.storage.local.set({ ['notif:' + id]: url });
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: one ? `${one.number} – ${one.state}` : `${fresh.length} nowych zgłoszeń w ServiceNow`,
    message: one ? one.desc || '(bez opisu)' : fresh.slice(0, 4).map((i) => `${i.number} (${i.state})`).join(', '),
    priority: 2
  });
}

chrome.notifications.onClicked.addListener(async (id) => {
  const k = 'notif:' + id;
  const st = await chrome.storage.local.get(k);
  if (st[k]) chrome.tabs.create({ url: st[k] });
  chrome.notifications.clear(id);
  chrome.storage.local.remove(k);
});

// ---------- odznaka ----------
async function updateBadge() {
  const st = await chrome.storage.local.get({ items: [], acked: {}, status: null });
  const pending = st.items.filter((i) => !st.acked[i.key]).length;
  if (st.status && !st.status.ok) {
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#9a6700' });
    await chrome.action.setTitle({ title: 'ServiceNow Watcher – ' + st.status.msg });
    return;
  }
  await chrome.action.setBadgeText({ text: pending ? String(pending) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#c62828' });
  await chrome.action.setTitle({ title: `ServiceNow Watcher – ${pending} do odhaczenia` });
}

// ---------- wiadomości z popupu / opcji ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    if (msg.type === 'refresh') {
      await poll();
      reply(await chrome.storage.local.get({ status: null }));
    } else if (msg.type === 'openList') {
      chrome.tabs.create({ url: listLink(await getSettings()) });
      reply({ ok: true });
    } else if (msg.type === 'ack' || msg.type === 'unack') {
      const st = await chrome.storage.local.get({ acked: {} });
      for (const k of msg.keys || []) {
        if (msg.type === 'ack') st.acked[k] = Date.now();
        else delete st.acked[k];
      }
      await chrome.storage.local.set({ acked: st.acked });
      await updateBadge();
      reply({ ok: true });
    } else {
      reply({ ok: false });
    }
  })();
  return true;
});
