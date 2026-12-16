// Keeps one hidden page (engine.html) alive: that page owns the translation model.
let creating = null;

async function ensureEngine() {
  const found = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (found.length) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: 'engine.html',
      reasons: ['WORKERS'],
      justification: 'Runs the translation model on this computer.',
    })
    .finally(() => { creating = null; });
  await creating;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'ensure-engine') {
    ensureEngine().then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'badge') {
    chrome.action.setBadgeBackgroundColor({ color: msg.color });
    chrome.action.setBadgeText({ text: msg.text });
  }
});

// Telegram tabs that were already open do not get the content script by themselves.
chrome.runtime.onInstalled.addListener(async () => {
  for (const tab of await chrome.tabs.query({ url: 'https://web.telegram.org/*' })) {
    const target = { tabId: tab.id };
    chrome.scripting.insertCSS({ target, files: ['content.css'] }).catch(() => {});
    chrome.scripting.executeScript({ target, files: ['langs.js', 'content.js'] }).catch(() => {});
  }
});
