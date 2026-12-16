// Reads the messages on screen, asks the local engine for a translation, shows it under each one.
(() => {
  // After an extension update this script is injected again: clear what the old copy left.
  document.querySelectorAll('.transletert').forEach((n) => n.remove());

  // Telegram has two web apps: /k/ (.bubble) and /a/ (.Message).
  const MESSAGES = [
    '.bubble:not(.service) .message',
    '.bubble:not(.service) .document-message',
    '.Message .text-content',
  ].join(',');
  // Parts of a message that are not its text.
  const SKIP = [
    '.transletert', '.time', '.MessageMeta', '.reactions', '.Reactions', 'reactions-element',
    '.document-message', '.document-container', '.document', 'audio-element', 'poll-element',
    '.web-page', '.webpage', '.WebPage', '.reply', '.bubble-name', '.FactCheck', '.clearfix',
    'pre', 'button', 'style', 'script', 'svg', 'canvas', 'video',
  ].join(',');
  const BLOCK = /^(DIV|P|BLOCKQUOTE|LI|H[1-6]|TR)$/;

  const settings = { enabled: false, target: null };
  const shown = new WeakMap(); // message element -> text it was last handled with
  const cache = new Map();     // target + text -> translation (memory only, gone with the tab)
  const chatLangs = new Map(); // chat -> Map(language -> times seen)
  const visible = new Set();
  const waiting = new Map();   // message element -> text
  let busy = false;

  // ---------- engine connection ----------
  let port = null;
  let connecting = null;
  let nextId = 1;
  const replies = new Map();

  function dropPort() {
    port = null;
    for (const r of replies.values()) r.done({ error: 'disconnected' });
    replies.clear();
  }

  function connect() {
    if (port) return Promise.resolve(port);
    connecting ??= (async () => {
      const res = await chrome.runtime.sendMessage({ type: 'ensure-engine' });
      if (!res?.ok) throw new Error(res?.error || 'engine unavailable');
      port = chrome.runtime.connect({ name: 'engine' });
      port.onDisconnect.addListener(dropPort);
      port.onMessage.addListener((msg) => {
        if (msg.type === 'partial') replies.get(msg.id)?.partial(msg.text);
        if (msg.type !== 'result') return;
        replies.get(msg.id)?.done(msg);
        replies.delete(msg.id);
      });
      return port;
    })().finally(() => { connecting = null; });
    return connecting;
  }

  let current = null; // the message being translated now: { el, cancel }

  async function ask(el, text, hints, to, partial) {
    const p = await connect();
    return new Promise((resolve) => {
      const id = nextId++;
      replies.set(id, { done: resolve, partial });
      current = {
        el,
        cancel() {
          if (!replies.delete(id)) return;
          try { p.postMessage({ type: 'cancel', id }); } catch { /* the engine has gone */ }
          resolve({ error: 'cancelled' });
        },
      };
      p.postMessage({ type: 'translate', id, text, hints, to });
    });
  }

  // ---------- reading messages ----------
  function readText(el) {
    let out = '';
    (function walk(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) { out += child.data; continue; }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        if (child.tagName === 'BR') { out += '\n'; continue; }
        if (child.tagName === 'IMG') { out += child.alt || ''; continue; }
        if (child.matches(SKIP)) continue;
        const block = BLOCK.test(child.tagName);
        if (block && out && !out.endsWith('\n')) out += '\n';
        walk(child);
        if (block && out && !out.endsWith('\n')) out += '\n';
      }
    })(el);
    return out.replace(/ /g, ' ').trim();
  }

  // ---------- hints for the language detector ----------
  const chatKey = () => location.hash || location.pathname;

  async function hintsFor(text) {
    const found = await chrome.i18n.detectLanguage(text);
    const seen = chatLangs.get(chatKey());
    return {
      browser: found.languages[0]?.language,
      browserSure: found.isReliable,
      usual: seen ? [...seen].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([iso]) => iso) : [],
    };
  }

  function remember(chat, iso) {
    if (!chatLangs.has(chat)) chatLangs.set(chat, new Map());
    const seen = chatLangs.get(chat);
    seen.set(iso, (seen.get(iso) || 0) + 1);
  }

  // ---------- showing translations ----------
  function scrollerOf(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(p).overflowY)) return p;
    }
    return null;
  }

  // kind: '' for a finished translation, 'busy' while it is being written, 'failed' for a problem
  function show(el, translated, kind = '') {
    const scroller = scrollerOf(el);
    const atBottom = scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;
    let box = el.querySelector(':scope > .transletert');
    if (!box) {
      box = document.createElement('div');
      box.className = 'transletert';
      box.dir = 'auto';
      // Keep Telegram's own time and reactions last.
      const tail = [...el.children].find((c) => c.matches('.time, .MessageMeta, .reactions, .Reactions, reactions-element'));
      el.insertBefore(box, tail || null);
    }
    box.className = `transletert ${kind && `transletert-${kind}`}`.trim();
    box.textContent = translated;
    if (atBottom) scroller.scrollTop = scroller.scrollHeight;
  }

  const hide = (el) => el.querySelector(':scope > .transletert')?.remove();

  // ---------- queue ----------
  const onScreen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) { visible.add(target); consider(target); }
      else {
        visible.delete(target);
        waiting.delete(target);
        if (current?.el === target) current.cancel(); // scrolled past: do not hold up the others
      }
    }
  }, { rootMargin: '200px' });

  function consider(el) {
    if (!settings.enabled || !settings.target) return;
    const text = readText(el);
    const box = el.querySelector(':scope > .transletert');
    if (current?.el === el) return;
    if (shown.get(el) === text && (box || !cache.get(settings.target + text))) return;
    if (shown.get(el) !== text && box) box.remove();
    if (!text) return;
    const known = cache.get(settings.target + text);
    if (known !== undefined) {
      shown.set(el, text);
      if (known) show(el, known);
      return;
    }
    waiting.set(el, text);
    pump();
  }

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      await null; // let every message on screen join the queue first
      while (settings.enabled && waiting.size) {
        // Shortest first, so a long post does not keep the others waiting.
        const [el, text] = [...waiting].reduce((a, b) => (b[1].length < a[1].length ? b : a));
        waiting.delete(el);
        if (!el.isConnected) continue;
        const target = settings.target;
        const chat = chatKey();
        let translated = ''; // '' = nothing to show
        if (/\p{L}/u.test(text)) {
          show(el, 'Translating…', 'busy');
          const valid = () => settings.enabled && target === settings.target && el.isConnected;
          const res = await ask(el, text, await hintsFor(text), target, (soFar) => {
            if (valid()) show(el, `${soFar} …`, 'busy');
          });
          current = null;
          if (res.error) {
            hide(el);
            if (res.error === 'cancelled') continue;
            if (res.error === 'disconnected') break;
            if (valid()) {
              const stopped = res.error === 'stopped';
              show(el, stopped ? 'Transletert has stopped. Click its icon, then Try again.' : res.error, 'failed');
              if (!stopped) shown.set(el, text);
            }
            break;
          } else {
            if (res.sure) remember(chat, res.iso);
            if (res.text.trim() !== text) translated = res.text.trim();
          }
        }
        cache.set(target + text, translated);
        if (!settings.enabled || target !== settings.target) continue;
        if (!el.isConnected || readText(el) !== text) continue;
        shown.set(el, text);
        if (translated) show(el, translated);
        else hide(el);
      }
    } catch (e) {
      if (!chrome.runtime?.id) return shutDown(); // the extension was removed or updated
      console.warn('Transletert:', e);
    } finally {
      current = null;
      busy = false;
    }
  }

  // ---------- watching the page ----------
  const watched = new Set();
  let scanTimer = null;

  function scan() {
    scanTimer = null;
    if (!settings.enabled) return;
    for (const el of watched) {
      if (el.isConnected) continue;
      onScreen.unobserve(el);
      watched.delete(el); visible.delete(el); waiting.delete(el);
    }
    for (const el of document.querySelectorAll(MESSAGES)) {
      if (!watched.has(el)) { watched.add(el); onScreen.observe(el); }
      else if (visible.has(el)) consider(el);
    }
  }
  const scanSoon = () => { scanTimer ??= setTimeout(scan, 300); };
  const page = new MutationObserver(scanSoon);

  function clearAll() {
    current?.cancel();
    for (const el of watched) { onScreen.unobserve(el); hide(el); shown.delete(el); }
    watched.clear(); visible.clear(); waiting.clear();
  }

  function shutDown() {
    settings.enabled = false;
    page.disconnect();
    clearAll();
  }

  function apply(next) {
    Object.assign(settings, next);
    page.disconnect();
    clearAll();
    if (!settings.enabled) return;
    page.observe(document.body, { childList: true, subtree: true, characterData: true });
    scan();
  }

  // If the engine was stopped or failed, pick up again when there is something to do.
  setInterval(() => { if (settings.enabled && !document.hidden) scanSoon(); }, 5000);

  chrome.storage.local.get(['enabled', 'target']).then(({ enabled, target }) => {
    apply({ enabled: !!enabled, target: target || null });
  });
  chrome.storage.onChanged.addListener((changes) => {
    const next = {};
    for (const key of ['enabled', 'target']) if (changes[key]) next[key] = changes[key].newValue;
    if (Object.keys(next).length) apply(next);
  });
})();
