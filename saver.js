// Export window: owns the chosen folder (Documents\Email Saver) and writes what the Gmail tab sends.
const gmailTab = Number(new URLSearchParams(location.search).get('tab'));
const $ = id => document.getElementById(id);
const log = (t, cls = '') => { $('log').insertAdjacentHTML('afterbegin', `<li class="${cls}">${esc(t)}</li>`); };
const status = t => { $('status').textContent = t; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The folder handle survives restarts in IndexedDB; Chrome only re-asks permission.
function kv(key, val) {
  return new Promise((res, rej) => {
    const open = indexedDB.open('saver', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const s = open.result.transaction('kv', val === undefined ? 'readonly' : 'readwrite').objectStore('kv');
      const r = val === undefined ? s.get(key) : s.put(val, key);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    };
  });
}

async function rootDir(forcePick) {
  let h = !forcePick && await kv('root');
  if (h && await h.requestPermission({ mode: 'readwrite' }) === 'granted') return h;
  h = await showDirectoryPicker({ id: 'emailsaver', mode: 'readwrite', startIn: 'documents' });
  if (h.name !== 'Email Saver') h = await h.getDirectoryHandle('Email Saver', { create: true });
  await kv('root', h);
  $('folder').textContent = 'Documents\\' + h.name;
  return h;
}

async function write(dir, name, data) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

const pad = n => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function indexHtml(title, rows) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font:14px Arial,sans-serif;margin:24px;color:#202124;background:#f6f8fc}
table{border-collapse:collapse;width:100%;background:#fff}th,td{padding:8px 10px;border-bottom:1px solid #e0e0e0;text-align:left}
th{background:#eef2fb}a{color:#1a73e8}</style></head><body><h1>${esc(title)}</h1>
<table><tr><th>#</th><th>Subject</th><th>From</th><th>Date</th><th>Messages</th><th>Attachments</th></tr>
${rows.map((r, i) => `<tr><td>${i + 1}</td><td><a href="${encodeURIComponent(r.base)}.html">${esc(r.subject)}</a></td>
<td>${esc(r.from)}</td><td>${esc(r.date)}</td><td>${r.count}</td><td>${r.files.length}</td></tr>`).join('')}
</table></body></html>`;
}

let out, rows, title;
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m?.thread || sender.tab?.id !== gmailTab || !out) return;
  (async () => {
    const t = m.thread;
    await write(out, t.base + '.html', new Blob([t.html], { type: 'text/html' }));
    if (t.files.length) {
      const fdir = await out.getDirectoryHandle(t.base + ' files', { create: true });
      for (const f of t.files) await write(fdir, f.name, await (await fetch(f.data)).blob());
    }
    rows.push({ ...t, html: '', files: t.files.map(f => f.name) });
    await write(out, 'index.html', new Blob([indexHtml(title, rows)], { type: 'text/html' }));
    log(`${t.subject}${t.files.length ? ` · ${t.files.length} attachment(s)` : ''}`, 'ok');
    status(`Saved ${rows.length} email(s)…`);
  })().then(() => reply({ ok: true }), e => { log(e.message, 'err'); reply({ error: e.message }); });
  return true;
});

$('pick').onclick = () => rootDir(true).catch(e => e.name !== 'AbortError' && log(e.message, 'err'));
$('go').onclick = async () => {
  $('go').disabled = true;
  try {
    const root = await rootDir(false);
    title = 'Export ' + stamp();
    out = await root.getDirectoryHandle(title, { create: true });
    rows = [];
    $('log').innerHTML = '';
    status('Exporting to ' + title + '…');
    const r = await chrome.tabs.sendMessage(gmailTab, 'collect');
    if (r?.error) throw new Error(r.error);
    status(`Done: ${rows.length} email(s) saved to ${root.name}\\${title}`);
  } catch (e) {
    if (e.name !== 'AbortError') { log(e.message, 'err'); status('Export stopped.'); }
  } finally {
    $('go').disabled = false;
  }
};

kv('root').then(h => { $('folder').textContent = h ? 'Documents\\' + h.name : 'Pick Documents on first export'; });
