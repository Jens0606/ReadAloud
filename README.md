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

## What it does

| | |
|---|---|
| **Real PDF pages or text** | See the original PDF pages (cover, pictures, layout) or the same words as clean text, one tap apart. Each document remembers how you left it. |
| **Read aloud** | The sentence and word being read are marked on the page; the page follows along. Speed 0.5×–3×. |
| **Voices** | The tablet's own voices (instant), or ReadAloud's natural voices such as *Emma*. |
| **Audio prepared in advance** | A document's audio is made in the background and stored, so it plays instantly next time. In the Android app this keeps running with the screen off. |
| **Listening controls** | Jump back or forward 30 seconds, a sentence, or a whole chapter. A sleep timer stops the reading after 15, 30 or 60 minutes, or at the end of the chapter. |
| **Lock screen and headphones** | Play, pause and skip from the lock screen, the notification and headphone buttons. In the Android app reading carries on with the screen off. |
| **Leaves out the clutter** | The voice steps over footnotes and reference lists, tables and captions, citations such as (Smith, 2020) or [12], and contents pages. They stay on the page (grey in the text view); each kind has its own switch, and "Read from here" reads one anyway. |
| **Pronunciation** | Tap a word or name the voice gets wrong, choose *Pronounce* and type how it should sound. It is used from then on, in every document. |
| **Folders, search and order** | Put documents in folders, search the library by title, and order it by last opened, newest, title or least read. A *Continue reading* row shows what you were in the middle of. |
| **Backup** | *Backup → Back up now* saves one ZIP file with your documents, reading positions, bookmarks, highlights, drawings, notes, folders and settings. *Restore from a backup file* brings it back on this or a new tablet and never removes anything. Prepared audio is left out (it is large and can be made again). |
| **Storage** | See how much space the documents, the prepared audio and the voices take, and delete prepared audio per document or all at once. |
| **Marking tools** | A floating panel you can drag anywhere: highlighter, underline, strike-through, a pen for drawing, sticky notes, an eraser, undo and redo. Twelve colours for each, plus colours you mix yourself; each tool keeps its colour. |
| **S Pen** | Drag the pen across words to mark exactly those words; anywhere that is not text, the pen scrolls. Fingers always scroll (or can be allowed to mark too). Reading aloud never stops while you mark. |
| **Notes** | Add a note to any mark, see everything in the notes panel, jump to it with a tap. Search your notes, show one colour or one kind of mark, or only the marks you wrote a note on. |
| **Colour meanings** | Give each colour a meaning (yellow = "Important", green = "Follow up"). The meaning shows in the notes list, wherever you pick a colour, and in the summary. |
| **Go to** | A chapter list (from the PDF, or found from its headings), a page-number box, and a "Go back" button after every jump. Listening moves to where you go. |
| **Bookmarks** | Tap the ribbon to mark the page you are on; name your bookmarks and return to them from the Go to panel. |
| **Backgrounds** | White, paper (with a faint e-reader grain), cream, sepia, soft green, grey, dark, black, or any colour of your own. The PDF pages take the colour too; dark backgrounds turn the page into light print on dark. |
| **Bionic reading** | The start of each word is bold, to guide the eye. On by default for new documents (in the text view), and one switch turns it off. |
| **Fonts and spacing** | Four reading fonts (including a book face and a dyslexia-friendly one), text size, line spacing and line length. |
| **Full screen** | Hides every bar so only the document shows. |
| **Search** | Find a word or a name: every place is marked on the page and listed with its page number. Capitals and accents do not matter. |
| **Export** | Save a copy of the PDF **with your highlights, drawings and notes in it**, or a **summary of your notes** as a Word document, a PDF or plain text, in page order or grouped by colour. |
| **Scanned PDFs** | Text is recognised on the device (OCR). |
| **Private and offline** | Documents, audio, highlights and settings stay on the device. |

### Preparing audio without overworking the tablet (Android app)

Open ⚙ (in the library or while reading) → **Preparing audio in the background**:

* **Gentle / Balanced / Fast** – how much of the tablet's power is used.
* **Only while charging** – optional.
* ReadAloud slows down or pauses **by itself** when the tablet gets warm or the battery is low, and continues when it has cooled or is plugged in.
* Every sentence is saved the moment it is made. If the app is closed, or anything goes wrong, preparation carries on where it stopped; nothing starts again from the beginning.
* While it works there is a notification with the progress and a **Pause** button.

## For developers

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run build    # production build in dist/
```

Built with Vite + TypeScript, [pdf.js](https://mozilla.github.io/pdf.js/) (pages and text), [Tesseract.js](https://tesseract.projectnaptha.com/) (OCR), [pdf-lib](https://pdf-lib.js.org/) (export with highlights) and [idb](https://github.com/jakearchibald/idb) (storage). The Android app is the same web app in [Capacitor](https://capacitorjs.com/), plus native code in `android/app/src/main/java`:

* `prep/PrepCore` – the preparation engine (plain Java, unit tested): job queue on disk, reader-first ordering, effort and heat/battery rules, crash recovery.
* `prep/KokoroEngine` – the natural voice model on ONNX Runtime; `prep/ClipStore` – crash-safe audio files; `OpusEncoder` – compression.
* `PrepService` – the foreground service; `PrepPlugin` / `FilesPlugin` – bridges to the web layer.
* `PlaybackService` / `MediaPlugin` – the media session: lock-screen, notification and headphone controls, and reading with the screen off.

A backup (`src/backup.ts`) is a plain ZIP written by a small built-in writer (`src/zip.ts`) that never holds the library in memory: the PDFs sit in `documents/` under their titles, and `data/<id>/` holds each document's record, text, cover and marks. Restoring checks every record, verifies each PDF against its fingerprint, and merges with what is already there.

The summary of notes (`src/notes-summary.ts`) is worked out once and then written as text, as a Word document (a few XML files zipped with the same built-in ZIP writer) or as a PDF (pdf-lib, own line breaking and page breaks), so all three say the same thing. Filtering the notes list is plain logic in `src/notes-filter.ts`.

What the voice says for each sentence (parts left out, citations removed, pronunciation fixes) is decided in one place, `src/spoken.ts`. Stored audio carries a fingerprint of the wording it was made for, so a change re-makes only the sentences it affects.

Tests: `npm test` (web logic), `./gradlew :app:testDebugUnitTest` (engine), and `.github/workflows/android-test.yml` runs the whole app on an Android emulator (voice, preparation, playback, highlights, export, crash recovery, heat pause, real stylus input for the marking tools, chapters, bookmarks and search, the reading-comfort settings, and listening: parts left out, the media notification and headphone buttons, reading with the screen off, the sleep timer, and the library: folders, search, storage, and a backup that is checked with Android's own ZIP reader and restored, and the notes: search, colour meanings, and the summary as Word, PDF and text, each read back from the tablet's Downloads).

Pushing to `main` deploys the website (`deploy.yml`) and builds the app (`android.yml`).
