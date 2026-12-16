// The translation model. Runs in a worker so nothing in the browser freezes while it thinks.
import { AutoTokenizer, AutoModelForSeq2SeqLM, env } from '@huggingface/transformers';
import '../Transletert/langs.js';
import { detect } from './detect.src.js';

const MODEL = 'Xenova/nllb-200-distilled-600M';
const REVISION = '261c31d1a5732c67cdd16d80e8d6088507c7ccea'; // pinned, so the files never change
const FILES = {
  'tokenizer.json': 17_331_224,
  'onnx/encoder_model_quantized.onnx': 419_120_483,
  'onnx/decoder_model_merged_quantized.onnx': 475_505_771,
};

// The copy that can sit in the extension's model/ folder: the same weights, kept in separate
// *_data files. They need far less memory and time (see convert_model.py).
const BUNDLED = {
  'config.json': 873,
  'generation_config.json': 189,
  'tokenizer_config.json': 544,
  'tokenizer.json': 17_331_224,
  'onnx/encoder_model_quantized.onnx': 5_139_036,
  'onnx/encoder_model_quantized.onnx_data': 413_999_104,
  'onnx/decoder_model_merged_quantized.onnx': 10_909_415,
  'onnx/decoder_model_merged_quantized.onnx_data': 464_625_664,
};
const TOTAL_BYTES = Object.values(FILES).reduce((a, b) => a + b, 0);
const urlOf = (file) => `https://huggingface.co/${MODEL}/resolve/${REVISION}/${file}`;

env.allowLocalModels = false;
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('ort-wasm-simd-threaded.mjs', self.location.href).href,
  wasm: new URL('ort-wasm-simd-threaded.wasm', self.location.href).href,
};
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.max(1, Math.min(6, Math.ceil((navigator.hardwareConcurrency || 4) / 2)))
  : 1;

let tokenizer;
let model;
let ready;

const status = (state, extra) => self.postMessage({ type: 'status', state, ...extra });

// If the extension's own folder holds the model (in model/), it is read from there
// and nothing is saved on the browser's drive.
// Large files are split into parts (GitHub refuses files over 100 MB): name.part00, name.part01...
const PART_BYTES = 48_000_000;
const bundled = (path) => fetch(new URL(`model/${path}`, self.location.href));

function pathsOf(file) {
  const count = Math.ceil(BUNDLED[file] / PART_BYTES);
  if (count === 1) return [file];
  return Array.from({ length: count }, (_, i) => `${file}.part${String(i).padStart(2, '0')}`);
}

async function hasBundledModel() {
  try {
    for (const file of Object.keys(BUNDLED).flatMap(pathsOf)) {
      const response = await bundled(file);
      await response.body?.cancel();
      if (!response.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function useBundledModel() {
  env.useBrowserCache = false;
  env.allowLocalModels = true;
  env.allowRemoteModels = false; // everything is here, so no network is needed
  env.useCustomCache = true;
  env.customCache = {
    async match(request) {
      const file = String(request.url || request).match(/\/resolve\/[^/]+\/(.+)$/)?.[1];
      if (!file) return undefined;
      const size = BUNDLED[file];
      if (!size) return undefined;
      // The library also calls this only to look at the size. An opened but unread file stalls
      // every later read, so the file is opened when its content is asked for.
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(size) }),
        arrayBuffer: async () => {
          // Straight into one buffer of the right size: response.arrayBuffer() would need two.
          const buffer = new Uint8Array(size);
          let at = 0;
          for (const path of pathsOf(file)) {
            const reader = (await bundled(path)).body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer.set(value, at);
              at += value.length;
            }
          }
          if (at !== size) throw new Error(`${file} is incomplete`);
          return buffer.buffer;
        },
      };
    },
    async put() {},
  };
}

const openCache = () => caches.open(env.cacheKey);

async function missingFiles() {
  const cache = await openCache();
  const missing = [];
  for (const file of Object.keys(FILES)) if (!(await cache.match(urlOf(file)))) missing.push(file);
  return missing;
}

// Streams each file straight to disk, so the download itself needs almost no memory.
async function download(files) {
  const cache = await openCache();
  let done = TOTAL_BYTES - files.reduce((sum, file) => sum + FILES[file], 0);
  let last = -1;
  for (const file of files) {
    const response = await fetch(urlOf(file));
    if (!response.ok) throw new Error(`fetch failed (${response.status})`);
    let size = 0;
    const counted = response.body.pipeThrough(new TransformStream({
      transform(chunk, out) {
        size += chunk.length;
        done += chunk.length;
        const percent = Math.min(99, Math.floor((done / TOTAL_BYTES) * 100));
        if (percent > last) { last = percent; status('downloading', { percent }); }
        out.enqueue(chunk);
      },
      flush() {
        if (size !== FILES[file]) throw new Error('network: the download was cut short');
      },
    }));
    await cache.put(urlOf(file), new Response(counted, { headers: { 'content-length': String(FILES[file]) } }));
  }
}

async function load() {
  const onDisk = await hasBundledModel();
  if (onDisk) useBundledModel();
  const missing = onDisk ? [] : await missingFiles();
  if (missing.length) {
    const { quota, usage } = await navigator.storage.estimate();
    const free = quota - usage;
    const needed = missing.reduce((sum, file) => sum + FILES[file], 0) + 3e8;
    if (free < needed) {
      throw Object.assign(new Error('low disk'), {
        forPerson: `Not enough disk space. The model needs about ${(needed / 1e9).toFixed(1)} GB free on the drive your browser uses, and ${Math.max(0, Math.round(free / 1e6))} MB is free.`,
      });
    }
    status('downloading', { percent: 0 });
    await download(missing);
  }
  status('starting');
  tokenizer = await AutoTokenizer.from_pretrained(MODEL, { revision: REVISION });
  model = await AutoModelForSeq2SeqLM.from_pretrained(MODEL, {
    revision: REVISION,
    dtype: 'q8',
    device: 'wasm',
    use_external_data_format: onDisk,
    session_options: { enableCpuMemArena: false },
  });
  status('ready');
}

// Links and emoji are kept as they are; only the words between them go to the model.
const KEEP = /(https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+|(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️)+)/gu;
const MAX_CHARS = 400;

function sentences(text) {
  const parts = [];
  let short = ''; // "Hi!" alone translates badly, so it travels with the sentence after it
  for (const { segment: next } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
    const segment = short + next;
    short = '';
    if (segment.trim().length < 12) { short = segment; continue; }
    // Very long sentences are cut at a space so the model does not lose its place.
    let rest = segment;
    while (rest.length > MAX_CHARS) {
      const space = rest.lastIndexOf(' ', MAX_CHARS);
      const cut = space > 100 ? space + 1 : MAX_CHARS;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) parts.push(rest);
  }
  if (short) parts.push(short);
  return parts;
}

const remembered = new Map(); // sentence -> translation, so scrolling back costs nothing (memory only)

// One sentence at a time: several together were slower and made the model repeat itself.
async function translateSentence(text, from, to) {
  // The tokenizer adds forced_bos_token_id (the language to write in) to this object.
  const settings = { src_lang: from, tgt_lang: to };
  const inputs = tokenizer._build_translation_inputs(text, { truncation: true }, settings);
  const output = await model.generate({
    ...inputs,
    forced_bos_token_id: settings.forced_bos_token_id,
    num_beams: 1,
    max_new_tokens: Math.min(400, inputs.input_ids.dims[1] * 2 + 16),
  });
  return tokenizer.batch_decode(output, { skip_special_tokens: true })[0].trim();
}

// Calls onPartial with the text so far after every sentence. Returns null if cancelled.
async function translate(text, from, to, { onPartial, cancelled }) {
  const parts = []; // strings to keep as they are, or { before, body, after, result }
  for (const piece of text.split(/(\n+)/)) {
    for (const [i, chunk] of piece.split(KEEP).entries()) {
      if (i % 2) { parts.push(chunk); continue; }
      for (const sentence of sentences(chunk)) {
        if (!/\p{L}/u.test(sentence)) { parts.push(sentence); continue; }
        const [, before, body, after] = sentence.match(/^(\s*)([\s\S]*?)(\s*)$/);
        parts.push({ before, body, after, key: `${from} ${to} ${body}` });
      }
    }
  }

  const join = (list) => {
    let out = '';
    for (const part of list) {
      if (typeof part === 'string') { out += part; continue; }
      // Chinese and Japanese have no space between sentences; most other languages need one.
      out += (out && !part.before && !/\s$/.test(out) ? ' ' : part.before) + part.result + part.after;
    }
    return out;
  };

  const todo = parts.filter((part) => typeof part !== 'string');
  for (const [i, part] of todo.entries()) {
    if (cancelled()) return null;
    if (!remembered.has(part.key)) remembered.set(part.key, await translateSentence(part.body, from, to));
    part.result = remembered.get(part.key);
    const next = todo[i + 1];
    if (next) onPartial(join(parts.slice(0, parts.indexOf(next))).trimEnd());
  }
  while (remembered.size > 3000) remembered.delete(remembered.keys().next().value);
  return join(parts);
}

const cancelledJobs = new Set();
let chain = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data.type === 'load') {
    ready ??= load().catch((e) => {
      console.error(e);
      const reason = String(e?.message || e);
      const offline = /fetch|network/i.test(reason);
      const memory = /alloc|memory/i.test(reason);
      status('error', {
        error: e?.forPerson ? e.forPerson : memory
          ? 'Not enough free memory. Close some large programs, then try again.'
          : offline
          ? 'The model could not be downloaded. Check your internet connection.'
          : `The model could not start: ${e?.message || e}`,
      });
      throw e;
    });
    ready.catch(() => {});
  } else if (data.type === 'cancel') {
    cancelledJobs.add(data.id);
  } else if (data.type === 'translate') {
    chain = chain.then(async () => {
      try {
        await ready;
        const found = detect(data.text, data.hints);
        const from = globalThis.transletertFromIso(found?.iso);
        const text = from && from !== data.to
          ? await translate(data.text, from, data.to, {
            onPartial: (partial) => self.postMessage({ type: 'partial', id: data.id, text: partial }),
            cancelled: () => cancelledJobs.has(data.id),
          })
          : '';
        if (text === null) throw new Error('cancelled');
        self.postMessage({ type: 'result', id: data.id, text, iso: found?.iso, sure: found?.sure });
      } catch (e) {
        const reason = String(e?.message || e);
        self.postMessage({
          type: 'result',
          id: data.id,
          error: /alloc|memory/i.test(reason) ? 'Not enough free memory. Close some large programs, then refresh this page.' : reason,
        });
      } finally {
        cancelledJobs.delete(data.id);
      }
    });
  }
};
