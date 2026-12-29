// Wspólne dla background.js i options.js: ustawienia i migracja.
//
// chrome.storage.sync:
//   intervalMin, notify, autoRelogin  – ustawienia ogólne
//   sourceIds: ['id1', 'id2']         – kolejność stron
//   'src:<id>': { ... }               – jedna strona = jeden klucz (limit 8 KB na klucz)

const GLOBAL_DEFAULTS = {
  intervalMin: 2,                     // co ile minut sprawdzać
  notify: true,                       // powiadomienia systemowe o nowych
  alerts: true,                       // powiadomienia, gdy strona przestanie działać
  autoRelogin: true                   // po wygaśnięciu sesji spróbuj zalogować w tle (SSO)
};

const SOURCE_DEFAULTS = {
  name: '',                           // własna nazwa, np. "Kraków"
  enabled: true,
  instance: '',                       // np. https://firma.service-now.com
  listUrl: '',                        // wklejony link do listy (opcjonalnie)
  table: 'wm_task',                   // tabela do sprawdzania
  query: 'active=true',               // encoded query ("Copy query" z listy)
  states: 'Pending Dispatch, Assigned', // stany do obserwowania (puste = wszystko)
  onlyMine: false,                    // dodatkowo tylko "Assigned to = ja"
  assignmentGroups: '',               // nazwy Assignment group, po przecinku
  dispatchGroups: '',                 // nazwy Dispatch group, po przecinku
  keepAlive: false                    // podtrzymuj sesję tej strony
};

// Pola, które do wersji 1.3 leżały luzem w storage.sync (była jedna strona).
const LEGACY_DEFAULTS = {
  instance: '', listUrl: '', table: 'wm_task', query: 'active=true',
  states: 'Pending Dispatch, Assigned', onlyMine: false,
  assignmentGroups: '', dispatchGroups: '', keepAlive: true
};

const srcKey = (id) => 'src:' + id;

function sourceName(s) {
  if (s.name) return s.name;
  try { return `${new URL(s.instance).hostname.split('.')[0]} / ${s.table}`; } catch (e) { return 'Nowa strona'; }
}

// Przenosi ustawienia z wersji 1.3 do pierwszej strony na liście. Stałe id
// 'main' sprawia, że dwa równoczesne wywołania dadzą ten sam wynik.
async function migrate() {
  const { sourceIds } = await chrome.storage.sync.get('sourceIds');
  if (sourceIds) return;
  const old = await chrome.storage.sync.get(LEGACY_DEFAULTS);
  if (!old.instance) return;
  const origin = old.instance.trim().replace(/\/+$/, '');

  // odhaczenia: klucze dostają na początku adres strony
  const local = await chrome.storage.local.get({ acked: {} });
  const acked = {};
  for (const [k, v] of Object.entries(local.acked)) acked[k.startsWith('https://') ? k : `${origin}|${k}`] = v;
  await chrome.storage.local.set({ acked });
  await chrome.storage.local.remove(['items', 'seen', 'status', 'snToken', 'lastRelogin', 'reloginTabId']);

  await chrome.storage.sync.set({
    sourceIds: ['main'],
    [srcKey('main')]: { ...SOURCE_DEFAULTS, ...old, instance: origin }
  });
  await chrome.storage.sync.remove(Object.keys(LEGACY_DEFAULTS));
}

async function getConfig() {
  await migrate();
  const g = await chrome.storage.sync.get({ ...GLOBAL_DEFAULTS, sourceIds: [] });
  const { sourceIds, ...settings } = g;
  const stored = sourceIds.length ? await chrome.storage.sync.get(sourceIds.map(srcKey)) : {};
  const sources = sourceIds
    .filter((id) => stored[srcKey(id)])
    .map((id) => ({ ...SOURCE_DEFAULTS, ...stored[srcKey(id)], id }));
  return { settings, sources };
}
