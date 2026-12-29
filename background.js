// ServiceNow Watcher – background service worker

importScripts('common.js');

const KEEPALIVE_MIN = 10;             // co ile minut "pingować" ServiceNow
const RELOGIN_COOLDOWN_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FIELDS = 'sys_id,number,short_description,state,assigned_to,assignment_group,dispatch_group,priority,sys_updated_on';
const NO_SESSION = 'Brak sesji – zaloguj się do ServiceNow w Edge i kliknij Odśwież.';
const NO_ACCESS = 'Brak uprawnień do tej tabeli lub listy w ServiceNow (błąd 403).';
const PAGE_SIZE = 200;                // ile zgłoszeń na jedno zapytanie
const MAX_PAGES = 10;                 // najwyżej 2000 zgłoszeń na stronę
let polling = null;                   // Promise trwającego sprawdzania

function baseUrl(s) {
  return (s.instance || '').trim().replace(/\/+$/, '');
}

const active = (sources) => sources.filter((s) => s.enabled && baseUrl(s));

// ---------- harmonogram ----------
async function setup() {
  const { settings, sources } = await getConfig();
  const period = Math.max(0.5, Number(settings.intervalMin) || 2);
  await chrome.alarms.clear('poll');
  chrome.alarms.create('poll', { periodInMinutes: period, delayInMinutes: 0.05 });
  await chrome.alarms.clear('keepalive');
  if (active(sources).some((s) => s.keepAlive)) {
    chrome.alarms.create('keepalive', { periodInMinutes: KEEPALIVE_MIN, delayInMinutes: KEEPALIVE_MIN });
  }
  await updateBadge();
}

chrome.runtime.onInstalled.addListener(async (d) => {
  await setup();
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(setup);
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'sync') setup();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'poll') poll();
  if (a.name === 'keepalive') keepAlive();
});

// Podtrzymanie sesji: wczytanie zwykłej strony UI odświeża licznik bezczynności
// (samo REST API nie zawsze to robi). Przy okazji odświeża token g_ck.
async function keepAlive() {
  const { sources } = await getConfig();
  const bases = new Set(active(sources).filter((s) => s.keepAlive).map(baseUrl));
  await Promise.all([...bases].map(async (base) => {
    try {
      const r = await fetch(base + '/navpage.do', { credentials: 'include', cache: 'no-store' });
      const m = (await r.text()).match(/g_ck\s*=\s*['"]([a-f0-9]{20,})['"]/i);
      if (m) await saveToken(base, m[1]);
    } catch (e) { /* offline – spróbujemy następnym razem */ }
  }));
}

// ---------- autoryzacja (sesja z przeglądarki) ----------
// Każdy adres ServiceNow ma własny token i własny stan logowania.
const tokenKey = (base) => 'token:' + base;
const reloginKey = (base) => 'relogin:' + base;
const saveToken = (base, tok) => chrome.storage.local.set({ [tokenKey(base)]: tok });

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
  const key = reloginKey(base);
  const st = (await chrome.storage.local.get(key))[key] || { at: 0, tabId: null };
  if (st.tabId) {
    try { await chrome.tabs.get(st.tabId); return null; } catch (e) { /* karta zamknięta */ }
  }
  if (Date.now() - st.at < RELOGIN_COOLDOWN_MS) return null;

  const tab = await chrome.tabs.create({ url: base + '/navpage.do', active: false });
  const at = Date.now();
  await chrome.storage.local.set({ [key]: { at, tabId: tab.id } });
  for (let i = 0; i < 20; i++) {
    await sleep(1500);
    const tok = await tokenFromTab(tab.id);
    if (tok) {
      await chrome.storage.local.set({ [tokenKey(base)]: tok, [key]: { at, tabId: null } });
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
        await saveToken(base, m[1]);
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
          await saveToken(base, tok);
          return tok;
        }
      } catch (e) { /* karta bez dostępu */ }
    }
  } catch (e) { /* brak kart */ }
  return null;
}

async function snFetch(base, url, autoRelogin) {
  let snToken = (await chrome.storage.local.get(tokenKey(base)))[tokenKey(base)];
  let res = await doFetch(url, snToken);
  const isJson = (r) => (r.headers.get('content-type') || '').includes('json');
  // 403 z JSON-em to odpowiedź API „nie masz dostępu”; reszta oznacza brak sesji
  const denied = (r) => r.status === 403 && isJson(r);
  const loggedOut = (r) => r.status === 401 || (r.status === 403 && !isJson(r)) || (r.ok && !isJson(r));
  if (loggedOut(res) || denied(res)) {  // 403 bywa też skutkiem starego tokenu
    snToken = await refreshToken(base);
    if (snToken) res = await doFetch(url, snToken);
  }
  if (loggedOut(res) && autoRelogin) {
    snToken = await reloginViaTab(base);
    if (snToken) res = await doFetch(url, snToken);
  }
  if (loggedOut(res)) throw new Error(NO_SESSION);
  if (denied(res)) throw new Error(NO_ACCESS);
  if (!res.ok) throw new Error(`ServiceNow zwrócił błąd ${res.status}`);
  const total = parseInt(res.headers.get('X-Total-Count'), 10);
  return { rows: (await res.json()).result || [], total: Number.isNaN(total) ? null : total };
}

// ---------- sprawdzanie ----------
function buildUrl(s, offset) {
  const base = baseUrl(s);
  const parts = [];
  // własne sortowanie z linku pomijamy – kolejność musi być stała między porcjami
  const query = (s.query || '').trim().split('^').filter((p) => !/^ORDERBY/.test(p)).join('^');
  if (query) parts.push(query);
  if (s.onlyMine) parts.push('assigned_to=javascript:gs.getUserID()');
  // grupy: Assignment group LUB Dispatch group (jeśli podane obie)
  const list = (v) => (v || '').split(',').map((x) => x.trim()).filter(Boolean).join(',');
  const ag = list(s.assignmentGroups);
  const dg = list(s.dispatchGroups);
  if (ag && dg) parts.push(`assignment_group.nameIN${ag}^ORdispatch_group.nameIN${dg}`);
  else if (ag) parts.push(`assignment_group.nameIN${ag}`);
  else if (dg) parts.push(`dispatch_group.nameIN${dg}`);
  parts.push('ORDERBYDESCsys_created_on', 'ORDERBYsys_id');
  const params = new URLSearchParams({
    sysparm_query: parts.join('^'),
    sysparm_display_value: 'true',
    sysparm_exclude_reference_link: 'true',
    sysparm_fields: FIELDS,
    sysparm_limit: String(PAGE_SIZE),
    sysparm_offset: String(offset)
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

// Podpis ustawień strony: po zmianie filtra nie zasypujemy powiadomieniami.
const signature = (s) => JSON.stringify([
  baseUrl(s), s.table, s.query, s.states, s.onlyMine, s.assignmentGroups, s.dispatchGroups
]);

// Pobiera całą listę porcjami. Koniec poznajemy po X-Total-Count, bo porcja
// może być niepełna, gdy uprawnienia ukrywają część rekordów.
async function fetchRows(s, autoRelogin) {
  const rows = new Map();
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_SIZE;
    const r = await snFetch(baseUrl(s), buildUrl(s, offset), autoRelogin);
    for (const row of r.rows) rows.set(row.sys_id, row);
    const more = r.total === null ? r.rows.length === PAGE_SIZE : offset + PAGE_SIZE < r.total;
    if (!more) return { rows: [...rows.values()], truncated: false };
  }
  return { rows: [...rows.values()], truncated: true };
}

// Najnowsze zmiany na górze (tylko gdy ServiceNow podaje datę jako RRRR-MM-DD).
function byUpdated(a, b) {
  const iso = /^\d{4}-\d\d-\d\d/;
  return iso.test(a.updated) && iso.test(b.updated) ? b.updated.localeCompare(a.updated) : 0;
}

async function fetchItems(s, autoRelogin) {
  const base = baseUrl(s);
  const table = s.table.trim();
  const wanted = wantedStates(s);
  const { rows, truncated } = await fetchRows(s, autoRelogin);
  const items = rows
    .filter((r) => !wanted.length || wanted.includes(String(r.state || '').trim().toLowerCase()))
    .map((r) => ({
      id: r.sys_id,
      key: `${base}|${r.sys_id}|${r.state || ''}|${r.assigned_to || ''}`,
      number: r.number || r.sys_id,
      desc: r.short_description || '',
      state: r.state || '',
      assignedTo: r.assigned_to || '',
      group: r.assignment_group || '',
      dispatchGroup: r.dispatch_group || '',
      priority: r.priority || '',
      updated: r.sys_updated_on || '',
      url: `${base}/${table}.do?sys_id=${r.sys_id}`
    }))
    .sort(byUpdated);
  return { items, truncated };
}

// Strony z tego samego adresu idą po kolei (wspólna sesja), różne adresy równolegle.
// Błąd jednej strony nie wpływa na pozostałe.
async function checkAll(sources, autoRelogin) {
  const byBase = Map.groupBy(sources, baseUrl);
  const out = {};
  await Promise.all([...byBase.values()].map(async (group) => {
    let noSession = false;
    for (const s of group) {
      try {
        if (noSession) throw new Error(NO_SESSION);
        out[s.id] = await fetchItems(s, autoRelogin);
      } catch (e) {
        const msg = String(e.message || e);
        if (msg === NO_SESSION) noSession = true;
        out[s.id] = { error: msg };
      }
    }
  }));
  return out;
}

function poll() {
  if (!polling) polling = doPoll().finally(async () => { polling = null; await updateBadge(); });
  return polling;
}

// Ręczne odświeżenie: trwające sprawdzanie mogło ruszyć ze starymi ustawieniami.
async function pollFresh() {
  if (polling) await polling.catch(() => {});
  return poll();
}

async function doPoll() {
  const { settings, sources } = await getConfig();
  const todo = active(sources);
  const checked = await checkAll(todo, settings.autoRelogin);

  const st = await chrome.storage.local.get({ results: {}, acked: {} });
  const results = {};
  // wyłączone strony zachowują stan, usunięte znikają
  for (const s of sources) if (st.results[s.id]) results[s.id] = st.results[s.id];

  const known = new Set(Object.values(results).flatMap((r) => r.items.map((i) => i.key)));
  const at = Date.now();
  const fresh = [];                   // [{ source, items }]
  const loggedOut = new Map();        // base -> czy było już zgłoszone

  for (const s of todo) {
    const sig = signature(s);
    const prev = results[s.id] && results[s.id].sig === sig ? results[s.id] : null;
    const { items, error, truncated } = checked[s.id];
    if (error) {
      const noSession = error === NO_SESSION;
      results[s.id] = {
        sig, items: prev ? prev.items : [], checkedOnce: !!(prev && prev.checkedOnce),
        status: { ok: false, msg: error, noSession, at }
      };
      if (noSession) {
        const base = baseUrl(s);
        loggedOut.set(base, loggedOut.get(base) || !!(prev && prev.status.noSession));
      }
      continue;
    }
    if (prev && prev.checkedOnce) {
      const news = items.filter((i) => !st.acked[i.key] && !known.has(i.key));
      if (news.length) fresh.push({ source: s, items: news });
    }
    for (const i of items) known.add(i.key); // to samo zgłoszenie na dwóch listach = jedno powiadomienie
    const msg = `Znaleziono ${items.length}` + (truncated ? `, ale lista jest za długa: sprawdzono tylko ${PAGE_SIZE * MAX_PAGES} pozycji. Zawęź filtr.` : '');
    results[s.id] = { sig, items, checkedOnce: true, status: { ok: true, warn: truncated, msg, at } };
  }

  // odhaczenia trzymamy tylko dla zgłoszeń, które nadal są na którejś liście
  // (jak zgłoszenie wróci do stanu później, pojawi się ponownie)
  const keys = new Set(Object.values(results).flatMap((r) => r.items.map((i) => i.key)));
  const { acked: current } = await chrome.storage.local.get({ acked: {} });
  const acked = Object.fromEntries(Object.entries(current).filter(([k]) => keys.has(k)));
  await chrome.storage.local.set({ results, acked });

  if (settings.notify) for (const f of fresh) notifyNew(f.items, f.source, todo.length > 1);
  for (const [base, reported] of loggedOut) if (!reported) notifyLogin(base);
}

async function notifyLogin(base) {
  const id = 'sn-login-' + base;
  await chrome.storage.local.set({ ['notif:' + id]: base + '/navpage.do' });
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'Sesja ServiceNow wygasła',
    message: `${new URL(base).hostname}: kliknij, żeby zalogować się ponownie. Do tego czasu nowe zgłoszenia z tej strony nie będą sprawdzane.`,
    priority: 2,
    requireInteraction: true
  });
}

async function notifyNew(fresh, s, showName) {
  const one = fresh.length === 1 ? fresh[0] : null;
  const id = `sn-${s.id}-${Date.now()}`;
  await chrome.storage.local.set({ ['notif:' + id]: one ? one.url : listLink(s) });
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: (showName ? `[${sourceName(s)}] ` : '') + (one ? `${one.number} – ${one.state}` : `Nowe zgłoszenia: ${fresh.length}`),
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
// Stan dla ikony i okienka: tylko włączone strony, każde zgłoszenie raz.
async function getView() {
  const { sources } = await getConfig();
  const { results, acked } = await chrome.storage.local.get({ results: {}, acked: {} });
  const shown = new Set();
  return active(sources).map((s) => {
    const r = results[s.id] || { items: [], status: null };
    const items = r.items.filter((i) => !shown.has(i.key) && shown.add(i.key));
    return {
      id: s.id, name: sourceName(s), status: r.status,
      pending: items.filter((i) => !acked[i.key]),
      done: items.filter((i) => acked[i.key])
    };
  });
}

async function updateBadge() {
  const view = await getView();
  const pending = view.reduce((n, s) => n + s.pending.length, 0);
  const failed = view.filter((s) => s.status && (!s.status.ok || s.status.warn));
  let text = pending ? String(pending) : '';
  let title = `ServiceNow Watcher – ${pending} do odhaczenia`;
  if (!view.length) {
    text = '!';
    title = 'ServiceNow Watcher – dodaj stronę w ustawieniach';
  } else if (failed.length) {
    text += '!';
    title += '\n' + failed.map((s) => `${s.name}: ${s.status.msg}`).join('\n');
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: text.endsWith('!') ? '#9a6700' : '#c62828' });
  await chrome.action.setTitle({ title });
}

// ---------- wiadomości z popupu / opcji ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    if (msg.type === 'refresh') {
      await pollFresh();
      reply({ view: await getView() });
    } else if (msg.type === 'view') {
      reply({ view: await getView() });
    } else if (msg.type === 'openList') {
      const s = (await getConfig()).sources.find((x) => x.id === msg.id);
      if (s) chrome.tabs.create({ url: listLink(s) });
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
  })().catch((e) => reply({ ok: false, error: String(e.message || e) }));
  return true;
});
