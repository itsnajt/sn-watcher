const $ = (id) => document.getElementById(id);

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
}

function itemEl(item, checked) {
  const li = document.createElement('li');

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.title = checked ? 'Przywróć' : 'Odhacz';
  cb.addEventListener('change', async () => {
    await chrome.runtime.sendMessage({ type: checked ? 'unack' : 'ack', keys: [item.key] });
    render();
  });

  const body = document.createElement('div');
  body.className = 'body';

  const top = document.createElement('div');
  top.className = 'top';
  const a = document.createElement('a');
  a.href = item.url;
  a.textContent = item.number;
  a.addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: item.url }); });
  const pill = document.createElement('span');
  pill.className = 'pill' + (/pending/i.test(item.state) ? ' pending' : '');
  pill.textContent = item.state;
  top.append(a, pill);
  if (item.priority) {
    const p = document.createElement('span');
    p.className = 'meta';
    p.textContent = item.priority;
    top.append(p);
  }

  const desc = document.createElement('div');
  desc.className = 'desc';
  desc.textContent = item.desc || '(bez opisu)';
  desc.title = item.desc;

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = [item.assignedTo && `👤 ${item.assignedTo}`, item.group && `👥 Assignment: ${item.group}`, item.dispatchGroup && `🚚 Dispatch: ${item.dispatchGroup}`, item.updated && `🕑 ${item.updated}`]
    .filter(Boolean).join('  ·  ');

  body.append(top, desc, meta);
  li.append(cb, body);
  return li;
}

function sourceEl(s) {
  const li = document.createElement('li');
  li.className = 'source';
  const name = document.createElement('strong');
  name.textContent = `${s.name} (${s.pending.length})`;
  const open = document.createElement('button');
  open.textContent = '☰';
  open.title = 'Otwórz listę w ServiceNow';
  open.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openList', id: s.id }));
  li.append(name, open);
  if (s.status && (!s.status.ok || s.status.warn)) {
    const err = document.createElement('div');
    err.className = 'srcErr';
    err.textContent = `⚠ ${s.status.msg}`;
    li.append(err);
  }
  return li;
}

let view = [];

async function render() {
  const r = await chrome.runtime.sendMessage({ type: 'view' });
  view = r.view || [];
  const many = view.length > 1;
  const pending = view.flatMap((s) => s.pending);
  const done = view.flatMap((s) => s.done);
  const failed = view.filter((s) => s.status && (!s.status.ok || s.status.warn));

  $('count').textContent = pending.length ? `(${pending.length})` : '';
  $('list').replaceChildren(...view.flatMap((s) => [...(many ? [sourceEl(s)] : []), ...s.pending.map((i) => itemEl(i, false))]));
  $('done').replaceChildren(...done.map((i) => itemEl(i, true)));
  $('doneCount').textContent = done.length;
  $('empty').hidden = pending.length > 0 || !view.length || view.some((s) => !s.status || !s.status.ok);
  $('ackAll').disabled = pending.length === 0;
  $('openList').hidden = view.length !== 1; // przy wielu stronach ☰ jest przy każdej z nich

  const at = Math.max(0, ...view.map((s) => (s.status ? s.status.at : 0)));
  $('status').className = 'status' + (failed.length || r.stale || !view.length ? ' err' : '');
  $('status').textContent = !view.length ? 'Dodaj stronę w ustawieniach ⚙'
    : !at ? 'Jeszcze nie sprawdzano…'
    : failed.length && many ? `⚠ Strony z problemem: ${failed.length} z ${view.length} (${fmtTime(at)})`
    : failed.length ? `⚠ ${failed[0].status.msg} (${fmtTime(at)})`
    : r.stale ? `⚠ Dawno nie sprawdzano (ostatnio ${fmtTime(at)}). Kliknij ⟳`
    : `Ostatnie sprawdzenie: ${fmtTime(at)}`;
}

$('refresh').addEventListener('click', async () => {
  $('status').className = 'status';
  $('status').textContent = 'Sprawdzam…';
  await chrome.runtime.sendMessage({ type: 'refresh' });
  render();
});
$('openList').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openList', id: view[0].id }));
$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('ackAll').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'ack', keys: view.flatMap((s) => s.pending.map((i) => i.key)) });
  render();
});

chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') render(); });
render();
