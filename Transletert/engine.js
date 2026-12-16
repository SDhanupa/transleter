// Hidden page: passes work from tabs and the popup to the model worker, and reports its status.
const IDLE_MS = 15 * 60 * 1000; // free the model's memory after this long without work

const ports = new Set();
const jobs = new Map(); // job id -> { port, id }
let worker = null;
let nextJob = 1;
let idleTimer = null;
let status = { state: 'idle' };

function post(port, msg) {
  try { port.postMessage(msg); } catch { /* the tab has gone */ }
}

function setStatus(next) {
  status = next;
  for (const port of ports) post(port, { type: 'status', ...status });
  const badge =
    next.state === 'downloading' ? [`${next.percent}%`, '#b45309'] :
    next.state === 'starting' ? ['…', '#b45309'] :
    next.state === 'error' ? ['!', '#b91c1c'] : ['', '#0f766e'];
  chrome.runtime.sendMessage({ type: 'badge', text: badge[0], color: badge[1] }).catch(() => {});
}

function stopWorker(next) {
  worker?.terminate();
  worker = null;
  for (const { port, id } of jobs.values()) post(port, { type: 'result', id, error: 'stopped' });
  jobs.clear();
  setStatus(next);
}

function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (status.state !== 'ready') return;
    if (jobs.size) touch(); else stopWorker({ state: 'idle' });
  }, IDLE_MS);
}

function load() {
  if (worker) return;
  worker = new Worker('worker.js', { type: 'module' });
  setStatus({ state: 'starting' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'status') {
      if (data.state === 'error') stopWorker({ state: 'error', error: data.error });
      else setStatus({ state: data.state, percent: data.percent, warning: data.warning });
      touch();
    } else if (data.type === 'partial') {
      const job = jobs.get(data.id);
      if (job) post(job.port, { type: 'partial', id: job.id, text: data.text });
    } else if (data.type === 'result') {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (job) post(job.port, { type: 'result', id: job.id, text: data.text, iso: data.iso, sure: data.sure, error: data.error });
    }
  };
  worker.onerror = (e) => stopWorker({ state: 'error', error: e.message || 'The translation engine stopped.' });
  worker.postMessage({ type: 'load' });
}

function cancel(key) {
  worker?.postMessage({ type: 'cancel', id: key });
  jobs.delete(key);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'engine') return;
  ports.add(port);
  post(port, { type: 'status', ...status });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    for (const [key, job] of jobs) if (job.port === port) cancel(key);
  });
  port.onMessage.addListener((msg) => {
    if (msg.type === 'load') load();
    if (msg.type === 'cancel') {
      for (const [key, job] of jobs) if (job.port === port && job.id === msg.id) cancel(key);
    }
    if (msg.type === 'translate') {
      // After a failure wait for the person to press "Try again" instead of downloading in a loop.
      if (status.state === 'error') return post(port, { type: 'result', id: msg.id, error: 'stopped' });
      load();
      touch();
      const job = nextJob++;
      jobs.set(job, { port, id: msg.id });
      worker.postMessage({ type: 'translate', id: job, text: msg.text, hints: msg.hints, to: msg.to });
    }
  });
});
