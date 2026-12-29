const DEFAULTS = {
  instance: '',
  listUrl: '',
  table: 'wm_task',
  query: 'active=true',
  states: 'Pending Dispatch, Assigned',
  onlyMine: false,
  assignmentGroups: '',
  dispatchGroups: '',
  intervalMin: 2,
  notify: true,
  keepAlive: true,
  autoRelogin: true
};
const $ = (id) => document.getElementById(id);
const textFields = ['listUrl', 'instance', 'table', 'query', 'states', 'assignmentGroups', 'dispatchGroups', 'intervalMin'];
const boolFields = ['onlyMine', 'notify', 'keepAlive', 'autoRelogin'];

function show(text, ok) {
  $('msg').className = ok ? 'ok' : 'err';
  $('msg').textContent = text;
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  textFields.forEach((f) => ($(f).value = s[f]));
  boolFields.forEach((f) => ($(f).checked = !!s[f]));
}

async function save() {
  let instance = $('instance').value.trim().replace(/\/+$/, '');
  if (instance && !/^https?:\/\//i.test(instance)) instance = 'https://' + instance;
  if (!instance) { show('Podaj adres ServiceNow.', false); return false; }
  let origin;
  try { origin = new URL(instance).origin; } catch { show('Nieprawidłowy adres.', false); return false; }
  $('instance').value = origin;

  // własna domena (nie *.service-now.com) – poproś o dostęp
  if (!/\.service-now\.com$/i.test(new URL(origin).hostname)) {
    const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
    if (!granted) { show('Bez zgody na dostęp do tej domeny rozszerzenie nie zadziała.', false); return false; }
  }

  const data = {
    instance: origin,
    listUrl: $('listUrl').value.trim(),
    table: $('table').value.trim() || DEFAULTS.table,
    query: $('query').value.trim(),
    states: $('states').value.trim(),
    assignmentGroups: $('assignmentGroups').value.trim(),
    dispatchGroups: $('dispatchGroups').value.trim(),
    intervalMin: Math.max(0.5, Number($('intervalMin').value) || 2),
    onlyMine: $('onlyMine').checked,
    notify: $('notify').checked,
    keepAlive: $('keepAlive').checked,
    autoRelogin: $('autoRelogin').checked
  };
  await chrome.storage.sync.set(data);
  show('Zapisano ✔', true);
  return true;
}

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

$('parse').addEventListener('click', () => {
  try {
    const r = parseListUrl($('listUrl').value);
    $('instance').value = r.origin;
    $('table').value = r.table;
    $('query').value = r.query;
    // filtr z linku ma decydować – czyścimy dodatkowe zawężenia
    $('states').value = '';
    $('assignmentGroups').value = '';
    $('dispatchGroups').value = '';
    $('onlyMine').checked = false;
    show(`Wczytano: tabela ${r.table}, filtr ${r.query ? 'ustawiony' : '(brak)'}. Kliknij „Zapisz i sprawdź teraz”.`, true);
  } catch (e) {
    show(e.message.startsWith('To nie') ? e.message : 'Nieprawidłowy link.', false);
  }
});
$('clearLink').addEventListener('click', () => { $('listUrl').value = ''; show('Link usunięty – kliknij Zapisz.', true); });

$('save').addEventListener('click', save);
$('test').addEventListener('click', async () => {
  if (!(await save())) return;
  show('Sprawdzam…', true);
  const r = await chrome.runtime.sendMessage({ type: 'refresh' });
  const st = r && r.status;
  if (st && st.ok) show(`Działa ✔ ${st.msg} zgłoszeń w obserwowanych stanach.`, true);
  else show(`Błąd: ${st ? st.msg : 'nieznany'}`, false);
});

load();
