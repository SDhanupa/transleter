// Rebuilds Transletert/worker.js. Run in this folder: npm install, then npm run build
import { build } from 'esbuild';
import { copyFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const out = process.argv[2] || '../Transletert';
const ort = dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));

// The library loads both halves of the model at once. One after the other needs far less memory.
const oneAtATime = {
  name: 'one-at-a-time',
  setup(b) {
    b.onLoad({ filter: /transformers\.web\.js$/ }, async ({ path }) => {
      const code = await readFile(path, 'utf8');
      const start = code.indexOf('async function constructSessions(');
      const end = code.indexOf('\nfunction replaceTensors', start);
      if (start < 0 || end < 0) throw new Error('constructSessions was not found: check the library version');
      const contents = `${code.slice(0, start)}async function constructSessions(model, names, options, cached) {
  const sessions = {};
  for (const name of Object.keys(names)) {
    let { buffer_or_path, session_options, session_config } = await getSession(model, names[name], options, cached?.[name] ?? false, name);
    sessions[name] = await createInferenceSession(buffer_or_path, session_options, session_config);
    // The engine has its own copy now: free these at once instead of waiting for a clean-up.
    for (const { data } of session_options.externalData ?? []) data?.buffer?.transfer?.(0);
    buffer_or_path = null;
  }
  return sessions;
}${code.slice(end)}`;
      return { contents, loader: 'js' };
    });
  },
};

await build({
  entryPoints: ['worker.src.js'],
  outfile: join(out, 'worker.js'),
  bundle: true, minify: true, format: 'esm', target: 'chrome116',
  conditions: ['onnxruntime-web-use-extern-wasm'],
  alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' }, // CPU build: smaller, works on every computer
  plugins: [oneAtATime],
  legalComments: 'none',
});
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) await copyFile(join(ort, f), join(out, f));
