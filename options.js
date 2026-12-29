const $ = (id) => document.getElementById(id);
const field = (card, f) => card.querySelector(`[data-f="${f}"]`);
const cards = () => [...document.querySelectorAll('#sources .source')];
const FIELDS = Object.keys(SOURCE_DEFAULTS);

function show(text, ok) {
  $('msg').className = ok ? 'ok' : 'err';
  $('msg').textContent = text;
}

// ---------- karta jednej strony ----------
function readCard(card) {
  const s = {};
  for (const f of FIELDS) {
    const el = field(card, f);
    s[f] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  return s;
}

function refreshTitle(card) {
  const s = readCard(card);
  card.querySelector('.title').textContent = sourceName(s);
  card.classList.toggle('off', !s.enabled);
}

function addCard(source, open) {
  const card = $('sourceTpl').content.firstElementChild.cloneNode(true);
  card.dataset.id = source.id;
  card.open = open;
  for (const f of FIELDS) {
    const el = field(card, f);
    if (el.type === 'checkbox') el.checked = !!source[f];
    else el.value = source[f];
  }
  card.addEventListener('input', () => refreshTitle(card));
  card.querySelector('[data-a="parse"]').addEventListener('click', () => {
    try {
      const r = applyLink(card);
      show(`Wczytano: tabela ${r.table}, filtr ${r.query ? 'ustawiony' : '(brak)'}. Kliknij „Zapisz i sprawdź teraz”.`, true);
    } catch (e) { show(linkError(e), false); }
  });
  card.querySelector('[data-a="clearLink"]').addEventListener('click', () => {
    field(card, 'listUrl').value = '';
    show('Link usunięty – kliknij Zapisz.', true);
  });
  card.querySelector('[data-a="remove"]').addEventListener('click', () => {
    card.remove();
    show('Strona usunięta z listy – kliknij Zapisz, żeby potwierdzić.', true);
  });
  $('sources').append(card);
  refreshTitle(card);
  return card;
}

const newSource = () => ({ ...SOURCE_DEFAULTS, id: crypto.randomUUID().slice(0, 8) });

// Rozbiera link do listy ServiceNow: klasyczny (/x_list.do?sysparm_query=…),
// Next Experience (/now/nav/ui/classic/params/target/…) i nav_to.do?uri=…
function parseListUrl(raw) {
  const u = new URL(raw.trim());
  let inner = u;
  const m = u.pathname.match(/\/params\/target\/(.+)$/);
  if (m) inner = new URL(decodeURIComponent(m[1]), u.origin + '/');
  else if (u.searchParams.get('uri')) inner = new URL(u.searchParams.get('uri'), u.origin + '/');
  const t = inner.pathname.match(/([a-z0-9_]+)_list\.do/i);
  if (!t) {
    throw new Error('To nie jest link do listy. Otwórz listę w klasycznym widoku (adres z „_list.do”) – linki z Workspace nie zawierają filtrów.');
  }
  return { origin: u.origin, table: t[1], query: inner.searchParams.get('sysparm_query') || '' };
}

const linkError = (e) => (e.message.startsWith('To nie') ? e.message : 'Nieprawidłowy link.');

function applyLink(card) {
  const r = parseListUrl(field(card, 'listUrl').value);
  field(card, 'instance').value = r.origin;
  field(card, 'table').value = r.table;
  field(card, 'query').value = r.query;
  // filtr z linku ma decydować – czyścimy dodatkowe zawężenia
  for (const f of ['states', 'assignmentGroups', 'dispatchGroups']) field(card, f).value = '';
  field(card, 'onlyMine').checked = false;
  refreshTitle(card);
  return r;
}

// ---------- wczytanie i zapis ----------
async function load() {
  const { settings, sources } = await getConfig();
  $('intervalMin').value = settings.intervalMin;
  $('notify').checked = settings.notify;
  $('alerts').checked = settings.alerts;
  $('autoRelogin').checked = settings.autoRelogin;
  if (sources.length) sources.forEach((s) => addCard(s, sources.length === 1));
  else addCard(newSource(), true);
}

// Sprawdza kartę i zwraca gotowe ustawienia strony albo rzuca błąd.
function collect(card) {
  // wklejony link bez kliknięcia „Wczytaj z linku”
  if (!field(card, 'instance').value.trim() && field(card, 'listUrl').value.trim()) {
    try { applyLink(card); } catch (e) { throw new Error(linkError(e)); }
  }
  const s = readCard(card);
  if (!s.instance) throw new Error('Podaj adres ServiceNow.');
  if (!/^[a-z]+:\/\//i.test(s.instance)) s.instance = 'https://' + s.instance;
  let u;
  try { u = new URL(s.instance); } catch { throw new Error('Nieprawidłowy adres.'); }
  if (u.protocol !== 'https:') throw new Error('Adres musi zaczynać się od https://');
  s.instance = u.origin;
  s.table = s.table || SOURCE_DEFAULTS.table;
  field(card, 'instance').value = s.instance;
  field(card, 'table').value = s.table;
  refreshTitle(card);
  return s;
}

async function save() {
  const data = { sourceIds: [] };
  const origins = new Set();
  for (const card of cards()) {
    try {
      const s = collect(card);
      data.sourceIds.push(card.dataset.id);
      data[srcKey(card.dataset.id)] = s;
      // własna domena (nie *.service-now.com) – trzeba poprosić o dostęp
      if (!/\.service-now\.com$/i.test(new URL(s.instance).hostname)) origins.add(s.instance + '/*');
    } catch (e) {
      card.open = true;
      show(`${card.querySelector('.title').textContent}: ${e.message}`, false);
      return false;
    }
  }
  if (origins.size && !(await chrome.permissions.request({ origins: [...origins] }))) {
    show('Bez zgody na dostęp do podanej domeny rozszerzenie nie zadziała.', false);
    return false;
  }
  data.intervalMin = Math.max(0.5, Number($('intervalMin').value) || 2);
  data.notify = $('notify').checked;
  data.alerts = $('alerts').checked;
  data.autoRelogin = $('autoRelogin').checked;

  try {
    const { sourceIds: before = [] } = await chrome.storage.sync.get('sourceIds');
    await chrome.storage.sync.set(data);
    const removed = before.filter((id) => !data.sourceIds.includes(id));
    if (removed.length) await chrome.storage.sync.remove(removed.map(srcKey));
  } catch (e) {
    show(/quota/i.test(e.message) ? 'Za dużo danych do zapisania – skróć filtr albo wyczyść link przy najdłuższej stronie.' : `Nie zapisano: ${e.message}`, false);
    return false;
  }
  show('Zapisano ✔', true);
  return true;
}

$('add').addEventListener('click', () => {
  const card = addCard(newSource(), true);
  card.scrollIntoView({ behavior: 'smooth' });
  field(card, 'name').focus();
});
$('save').addEventListener('click', save);
$('test').addEventListener('click', async () => {
  if (!(await save())) return;
  show('Sprawdzam…', true);
  const { view = [] } = (await chrome.runtime.sendMessage({ type: 'refresh' })) || {};
  if (!view.length) { show('Zapisano, ale żadna strona nie jest włączona.', false); return; }
  show(view.map((s) => `${s.status && s.status.ok && !s.status.warn ? '✔' : '⚠'} ${s.name}: ${s.status ? s.status.msg : 'nie sprawdzono'}`).join('\n'),
    view.every((s) => s.status && s.status.ok && !s.status.warn));
});

load();
