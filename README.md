# Transletert

A Chrome and Edge extension that translates messages on [Telegram Web](https://web.telegram.org/) between 200 languages.

The translation model is included and runs on your own computer. Nothing is sent to a translation service, there is no account, and no key is needed.

## Install

1. On this page press **Code**, then **Download ZIP** (about 900 MB), and unzip it somewhere you will keep it.
2. Open `chrome://extensions` in Chrome, or `edge://extensions` in Edge.
3. Switch on **Developer mode**.
4. Press **Load unpacked** and choose the `Transletert` folder, the one with `manifest.json` in it.

## Use

1. Open https://web.telegram.org/
2. Click the Transletert icon (look under the puzzle icon).
3. Pick your language and press **Turn on**.

Translations appear under each message, with a green line beside them.

## Needs

- Chrome or Edge 123 or newer, on a computer
- About 3 GB of free memory while it starts, and 1.5 GB after that
- About 2 GB of disk space for the download and the unzipped folder

## Good to know

- Each sentence takes about 2 seconds on a recent laptop. The shortest messages are translated first, and long posts fill in as they go.
- Only messages on screen are translated.
- Very short messages, slang, and languages typed in another alphabet (Russian or Hindi in Latin letters) are often misread.
- If it says there is not enough memory, close some large programs and refresh the page.

## Changing the code

Most files in `Transletert/` can be edited directly. `Transletert/worker.js` is built from `source/`: run `npm install`, then `npm run build` in that folder. `source/convert_model.py` shows how the model files were made.

## Licences

The translation model is Meta's NLLB-200 and is licensed for **non-commercial use only** (CC-BY-NC 4.0). See [THIRD_PARTY.md](THIRD_PARTY.md).
