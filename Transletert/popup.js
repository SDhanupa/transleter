const $ = (id) => document.getElementById(id);
let enabled = false;
let engine = { state: 'idle' };
let port = null;

function render() {
  const failed = enabled && engine.state === 'error';
  const downloading = enabled && engine.state === 'downloading';
  $('toggle').textContent = failed ? 'Try again' : enabled ? 'Turn off' : 'Turn on';
  $('toggle').classList.toggle('quiet', enabled && !failed);
  $('bar').hidden = !downloading;
  $('bar').value = engine.percent || 0;
  $('status').classList.toggle('bad', failed);
  $('status').textContent =
    !enabled ? 'The first time, this downloads a 900 MB model. After that, messages are translated on this computer.' :
    failed ? engine.error :
    downloading ? `Downloading the model, ${engine.percent || 0}%. You can close this window, but keep the browser open.` :
    engine.state === 'starting' ? 'Starting the model…' :
    engine.warning || 'On. Translations appear under each message.';
}

async function connect() {
  if (port) return;
  const res = await chrome.runtime.sendMessage({ type: 'ensure-engine' });
  if (!res?.ok) { engine = { state: 'error', error: res?.error || 'The engine could not start.' }; return render(); }
  port = chrome.runtime.connect({ name: 'engine' });
  port.onDisconnect.addListener(() => { port = null; });
  port.onMessage.addListener((msg) => {
    if (msg.type === 'status') { engine = msg; render(); }
  });
}

$('toggle').addEventListener('click', async () => {
  const retry = enabled && engine.state === 'error';
  enabled = retry || !enabled;
  if (enabled) {
    engine = { state: 'starting' };
    render();
    await connect();
    port?.postMessage({ type: 'load' });
  }
  await chrome.storage.local.set({ enabled, target: $('target').value });
  render();
});

$('target').addEventListener('change', () => chrome.storage.local.set({ target: $('target').value }));
$('open').addEventListener('click', () => chrome.tabs.create({ url: 'https://web.telegram.org/' }));

(async () => {
  const saved = await chrome.storage.local.get(['enabled', 'target']);
  enabled = !!saved.enabled;
  const target = saved.target || transletertFromIso(chrome.i18n.getUILanguage()) || 'eng_Latn';
  for (const [code, name] of TRANSLETERT_LANGS) $('target').add(new Option(name, code, false, code === target));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  $('open').hidden = !!tab?.url?.startsWith('https://web.telegram.org/');
  render();
  if (enabled) await connect();
})();
