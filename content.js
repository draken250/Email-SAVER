// Runs in Gmail. On 'collect': exports every ticked thread in the list (or the open thread),
// one at a time, and hands each to the Email Saver window, which writes the files.
if (!window.__emailSaver) {
  window.__emailSaver = true;
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m !== 'collect') return;
    collect().then(n => reply({ count: n }), e => reply({ error: e.message }));
    return true;
  });
}

var sleep = ms => new Promise(r => setTimeout(r, ms));
var esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
var safeName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Email';

// Gmail attachment chips carry download_url="mime/type:file name.pdf:https://mail.google.com/..."
function parseDownloadUrl(v) {
  const m = /^([^:]+):(.*?):(https?:.*)$/.exec(v || '');
  return m && { mime: m[1], name: m[2], url: m[3] };
}
console.assert(parseDownloadUrl('application/pdf:a b.pdf:https://x/y?z=1:2').name === 'a b.pdf');

async function getData(url) {
  const r = await chrome.runtime.sendMessage({ fetch: new URL(url, location.href).href });
  if (r?.error) throw new Error(r.error);
  return r.data;
}

const visible = el => el && el.offsetParent !== null;
const openThreadMain = () => [...document.querySelectorAll('h2.hP')].find(visible)?.closest('div[role="main"]');

async function expandAll(main) {
  // A message whose body (.a3s) is already rendered must never be clicked again: that collapses it.
  const collapsed = () => [...main.querySelectorAll('.adx, .kv, .kQ')].filter(el => !(el.querySelector('.a3s') || el.closest('.adn')?.querySelector('.a3s')));
  for (let i = 0; i < 6; i++) {
    // "Expand all" toggles everything at once; only fall back to per-message clicks when it is absent,
    // so the two paths never double-toggle the same message.
    const all = main.querySelector('[aria-label="Expand all"], [data-tooltip="Expand all"]');
    (all ? [all] : collapsed()).forEach(el => el.click());
    await sleep(700);
    const msgs = [...main.querySelectorAll('.adn')];
    if (msgs.length && !collapsed().length && msgs.every(m => m.querySelector('.a3s'))) return;
  }
}

async function collect() {
  const listHash = location.hash;
  const ids = [...document.querySelectorAll('tr.zA')]
    .filter(tr => visible(tr) && tr.querySelector('[role="checkbox"][aria-checked="true"]'))
    .map(tr => tr.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id'))
    .filter(Boolean);

  if (!ids.length) {
    const main = openThreadMain();
    if (!main) throw new Error('Tick some emails in the list, or open an email thread first.');
    await send(await scrapeThread(main, 1));
    return 1;
  }

  try {
    for (const [i, id] of ids.entries()) {
      location.hash = listHash.split('?')[0] + '/' + id;
      let main;
      for (let t = 0; t < 40 && !main; t++) { // wait up to ~12s for Gmail to render the thread
        await sleep(300);
        const h = [...document.querySelectorAll('h2.hP')].find(visible);
        const hid = h?.getAttribute('data-legacy-thread-id');
        if (h && (!hid || hid === id)) main = h.closest('div[role="main"]');
      }
      if (!main) throw new Error('Gmail did not open thread ' + id);
      await send(await scrapeThread(main, i + 1));
    }
  } finally {
    location.hash = listHash; // back to the list the user was on
  }
  return ids.length;
}

async function send(thread) {
  const r = await chrome.runtime.sendMessage({ thread });
  if (!r) throw new Error('Email Saver window is closed.');
  if (r.error) throw new Error(r.error);
}

async function scrapeThread(main, n) {
  await expandAll(main);
  const subject = main.querySelector('h2.hP')?.textContent.trim() || 'Email';
  const base = `${String(n).padStart(3, '0')} - ${safeName(subject)}`;
  const filesDir = encodeURIComponent(base + ' files');
  const files = [];
  const used = new Set();
  const parts = [];
  let first;

  for (const msg of main.querySelectorAll('.adn')) {
    const bodyEl = msg.querySelector('.a3s');
    if (!bodyEl) continue;
    const fromEl = msg.querySelector('.gD');
    const from = `${fromEl?.getAttribute('name') || fromEl?.textContent || ''} <${fromEl?.getAttribute('email') || ''}>`;
    const to = [...msg.querySelectorAll('.hb .g2')].map(e => `${e.getAttribute('name') || ''} <${e.getAttribute('email') || ''}>`);
    const dateEl = msg.querySelector('.g3');
    const date = dateEl?.getAttribute('title') || dateEl?.textContent || '';
    first ??= { from, date };

    const body = bodyEl.cloneNode(true);
    body.querySelectorAll('.ajR, .yj6qo').forEach(e => e.remove()); // Gmail's "..." toggle buttons
    body.querySelectorAll('.adL').forEach(e => e.classList.remove('adL'));
    for (const img of body.querySelectorAll('img[src]')) {
      if (img.src.startsWith('data:')) continue;
      try { img.src = await getData(img.src); } catch { /* keep the online link */ }
    }

    const seen = new Set();
    const atts = [];
    for (const el of msg.querySelectorAll('[download_url]')) {
      const a = parseDownloadUrl(el.getAttribute('download_url'));
      if (!a || seen.has(a.url)) continue;
      seen.add(a.url);
      let name = safeName(a.name);
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `(${k}) ` + safeName(a.name);
      used.add(name.toLowerCase());
      try {
        files.push({ name, data: await getData(a.url) });
        atts.push({ ...a, name, href: `${filesDir}/${encodeURIComponent(name)}` });
      } catch (e) { atts.push({ ...a, error: e.message }); }
    }

    parts.push(`
<article class="msg">
  <header>
    <div class="from"><b>${esc(from)}</b></div>
    <div class="date">${esc(date)}</div>
    ${to.length ? `<div class="to">to ${esc(to.join(', '))}</div>` : ''}
  </header>
  <div class="body">${body.innerHTML}</div>
  ${atts.length ? `<div class="atts">${atts.map(a => a.error
      ? `<div class="att err">${esc(a.name)} (not saved: ${esc(a.error)})</div>`
      : `<a class="att" href="${a.href}" target="_blank">
          ${a.mime.startsWith('image/') ? `<img src="${a.href}">` : ''}
          <span>📎 ${esc(a.name)}</span></a>`).join('')}</div>` : ''}
</article>`);
  }
  if (!parts.length) throw new Error('No messages found in: ' + subject);

  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title>
<style>
body{margin:0;background:#f6f8fc;font:14px Arial,Helvetica,sans-serif;color:#202124}
.wrap{max-width:900px;margin:24px auto;padding:0 16px}
h1{font-size:22px;font-weight:400;margin:0 0 16px}
.msg{background:#fff;border-radius:8px;box-shadow:0 1px 2px rgba(0,0,0,.15);padding:16px 20px;margin-bottom:12px}
.msg header{border-bottom:1px solid #eee;padding-bottom:8px;margin-bottom:12px}
.date,.to{color:#5f6368;font-size:12px;margin-top:2px}
.body{overflow-x:auto}
.atts{display:flex;flex-wrap:wrap;gap:8px;border-top:1px solid #eee;margin-top:12px;padding-top:12px}
.att{display:flex;flex-direction:column;border:1px solid #dadce0;border-radius:6px;padding:8px;text-decoration:none;color:#202124;max-width:200px}
.att img{max-width:180px;max-height:120px;object-fit:cover;margin-bottom:6px}
.att.err{color:#b3261e}
</style></head><body><div class="wrap"><p><a href="index.html">&larr; All emails</a></p><h1>${esc(subject)}</h1>${parts.join('')}</div></body></html>`;

  return { base, subject, from: first.from, date: first.date, count: parts.length, html, files };
}
