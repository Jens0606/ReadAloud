# ReadAloud

An audiobook-style PDF reader for your tablet. Add a PDF and ReadAloud turns it into clean, readable text. Scanned PDFs are supported too: their text is recognised with OCR. Later stages add reading aloud with highlighting, notes and bionic reading.

**Privacy:** everything stays on your device. PDFs, text, notes and settings are stored in the browser's own storage (IndexedDB) and are never uploaded. Even the OCR engine and the built-in voices run on the tablet.

**Live app:** https://jens0606.github.io/ReadAloud/

---

## Install the Android app (recommended)

The app reads aloud **instantly** with your tablet's own voices.

1. On the tablet, open this link in Chrome: **https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk** (or tap **Get the Android app** on the website).
2. Chrome downloads `ReadAloud.apk`. Tap **Open** when the download finishes (or find it in **My Files → Downloads**).
3. Android asks whether Chrome may install apps: tap **Settings**, switch on **Allow from this source**, then go back.
4. Tap **Install**. If Google Play Protect asks, tap **More details → Install anyway** (the app is not from the Play Store, so Google does not know it yet).
5. Open **ReadAloud** from your home screen.

**Updating:** download the same link again and install it over the old one. Your documents stay.

> The app and the website keep separate libraries, so add your PDFs again in the app.

## Or use the website

1. Open **Chrome** and go to **https://jens0606.github.io/ReadAloud/**
2. Tap the **⋮** menu → **Add to home screen** → **Install**.

### Voices
In the **Android app**, ReadAloud uses your tablet's own speech engine (instant). Install more voices from ⚙ Settings → Install more voices.

ReadAloud also has **built-in natural voices**. The first time you press ▶ it asks you to download one voice (natural voices: about 350 MB once on tablets with a capable graphics chip, otherwise about 100 MB). After that the voice is stored on the tablet and works offline. These voices do not depend on the tablet's text-to-speech settings, which on newer Samsung tablets often do not work in Chrome.

You can also switch to **Tablet voices** in ⚙ Settings to use the Android text-to-speech engine. There is a "Voice not working?" checker there.

Natural voices use [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0), running on the tablet's graphics chip (WebGPU) when available. Light voices use [Piper](https://github.com/rhasspy/piper) (MIT) with models from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices). Each voice model has its own licence (see `voices/<voice>.MODEL_CARD.txt` on the site); some are for non-commercial use only.

---

## Build stages

| Stage | What it adds | Status |
|---|---|---|
| 1 | Upload PDFs, text extraction (with OCR for scanned pages), library | ✅ |
| 2 | Reader with read-aloud, sentence & word highlighting, voices, speed | ✅ |
| 3 | Highlights, comments, notes panel, Markdown export | ⏳ |
| 4 | Bionic reading mode | ⏳ |
| 5 | Installable app, works offline | 🟡 started (offline + install basics) |
| 6 | Polish, backup/restore | ⏳ |

---

## For developers

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run build    # production build in dist/
```

Built with Vite + TypeScript, [pdf.js](https://mozilla.github.io/pdf.js/) for text extraction, [Tesseract.js](https://tesseract.projectnaptha.com/) for OCR and [idb](https://github.com/jakearchibald/idb) for storage. Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`.
