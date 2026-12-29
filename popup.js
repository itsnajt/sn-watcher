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

async function render() {
  const st = await chrome.storage.local.get({ items: [], acked: {}, status: null });
  const pending = st.items.filter((i) => !st.acked[i.key]);
  const done = st.items.filter((i) => st.acked[i.key]);

  $('count').textContent = pending.length ? `(${pending.length})` : '';
  $('list').replaceChildren(...pending.map((i) => itemEl(i, false)));
  $('done').replaceChildren(...done.map((i) => itemEl(i, true)));
  $('doneCount').textContent = done.length;
  $('empty').hidden = pending.length > 0 || !(st.status && st.status.ok);
  $('ackAll').disabled = pending.length === 0;

  const s = st.status;
  $('status').className = 'status' + (s && !s.ok ? ' err' : '');
  $('status').textContent = !s ? 'Jeszcze nie sprawdzano…'
    : s.ok ? `Ostatnie sprawdzenie: ${fmtTime(s.at)}` : `⚠ ${s.msg} (${fmtTime(s.at)})`;
}

$('refresh').addEventListener('click', async () => {
  $('status').className = 'status';
  $('status').textContent = 'Sprawdzam…';
  await chrome.runtime.sendMessage({ type: 'refresh' });
  render();
});
$('openList').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openList' }));
$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('ackAll').addEventListener('click', async () => {
  const st = await chrome.storage.local.get({ items: [], acked: {} });
  const keys = st.items.filter((i) => !st.acked[i.key]).map((i) => i.key);
  await chrome.runtime.sendMessage({ type: 'ack', keys });
  render();
});

chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') render(); });
render();
