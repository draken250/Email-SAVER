// Toolbar click -> make sure the Gmail tab has content.js (it guards against running twice),
// then open the small export window beside it so Gmail stays visible and keeps rendering.
chrome.action.onClicked.addListener(async tab => {
  if (!tab.url?.startsWith('https://mail.google.com/')) return;
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  chrome.windows.create({ url: `saver.html?tab=${tab.id}`, type: 'popup', width: 420, height: 540 });
});

// Attachments/images redirect to googleusercontent.com, which the page can't read (CORS).
// The extension can, so the content script asks us and gets back a data: URL.
chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (!m?.fetch) return;
  fetch(m.fetch, { credentials: 'include' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
    .then(b => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(b);
    }))
    .then(data => reply({ data }), e => reply({ error: String(e) }));
  return true; // async reply
});
