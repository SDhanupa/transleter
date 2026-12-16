# Third-party parts

| Part | Where | Licence |
|---|---|---|
| [NLLB-200 distilled 600M](https://huggingface.co/facebook/nllb-200-distilled-600M) by Meta, from the [ONNX version by Xenova](https://huggingface.co/Xenova/nllb-200-distilled-600M) | `Transletert/model/` | [CC-BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) (non-commercial use only) |
| [Transformers.js](https://github.com/huggingface/transformers.js) by Hugging Face | in `Transletert/worker.js` | Apache-2.0 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) by Microsoft | `Transletert/ort-wasm-*`, and in `worker.js` | MIT |
| [eld](https://www.npmjs.com/package/eld) | in `Transletert/worker.js` | Apache-2.0 |
| [tinyld](https://www.npmjs.com/package/tinyld) | in `Transletert/worker.js` | MIT |

**Changes to the model:** the decoder's output step now multiplies the 8-bit word table directly, and the weights are stored in separate, split files. `source/convert_model.py` makes these changes. Transformers.js is changed at build time to load the model's two halves one after the other (`source/build.mjs`).

This project is not affiliated with Telegram, Meta, Hugging Face or Microsoft.
