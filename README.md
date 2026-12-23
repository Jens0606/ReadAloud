# ReadAloud

An audiobook-style reader for your tablet. Add a PDF, a Word file, an e-book, a web article, text you copied or photos of printed pages, and ReadAloud reads it to you, marks the sentence being read, and lets you highlight and take notes as you would on paper.

**Privacy:** everything stays on your device. Documents, text, notes and settings are stored in the app's own storage (IndexedDB) and are never uploaded. Even the OCR engine and the built-in voices run on the tablet. Two things do use the internet, and neither sends anything of yours: a web article is fetched by the tablet straight from its website, and the Android app asks GitHub about twice a day whether a newer version exists.

**Live app:** https://jens0606.github.io/ReadAloud/

---

## Install the Android app (recommended)

The app reads aloud **instantly** with your tablet's own voices.

1. On the tablet, open this link in Chrome: **https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk** (or tap **Get the Android app** on the website).
2. Chrome downloads `ReadAloud.apk`. Tap **Open** when the download finishes (or find it in **My Files → Downloads**).
3. Android asks whether Chrome may install apps: tap **Settings**, switch on **Allow from this source**, then go back.
4. Tap **Install**. If Google Play Protect asks, tap **More details → Install anyway** (the app is not from the Play Store, so Google does not know it yet).
5. Open **ReadAloud** from your home screen.

**Updating:** when a newer version is out, the app says so at the top of the library: tap **Get the update**, open the downloaded file and tap **Update**. (Or download the link above again and install it over the old one.) Your documents, audio and notes stay.

> The app and the website keep separate libraries. To move from one to the other, use **Backup** in one and **Restore from a backup file** in the other.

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
| **PDF, Word, e-books, text** | Tap **Add → Files from this tablet** and choose PDFs, Word files (.docx), e-books (EPUB without copy protection), text or Markdown files, or saved web pages, several at once if you like. Headings become chapters. A file that cannot be read is explained (an old .doc, a Kindle book, a damaged file) and the rest are still added. |
| **Web articles** | **Add → Web article**: type or paste the address of a page and its article is fetched without the menus and adverts. An address of a PDF, Word file or e-book adds that file. (In the Android app; a browser does not let one website read another, so on the website this works for few sites.) |
| **Paste text** | **Add → Paste text**: anything you copied from an e-mail, a message or a page becomes a document. |
| **Share to ReadAloud** | In the Android app: in your browser, Files, e-mail or any other app, tap **Share** or **Open with** and choose ReadAloud. A page's address, a document, text or photos arrive in the library and open. On a computer, drag files, a link or text onto the app. |
| **Scan pages** | **Add → Scan pages**: photograph the pages of a book or a letter one after another (or choose pictures), put them in order, and the text is read from them. |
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
| **A short tour** | The first time, five short screens show how it works. The **?** button in the library shows them again. |
| **Private and offline** | Documents, audio, highlights and settings stay on the device. |

### The text view and reading aloud

The text view shows a PDF's pictures, icons and drawings where they were printed (they are cut out of the page as they come into view; nothing extra is stored), keeps bullet points as lists and shows scanned covers as pictures. The voice leaves out page numbers, the book or chapter name repeated at the top or foot of every page, and references in brackets such as (Smith, 2020), [12] or (see Table 3.2); each can be switched back on in ⚙ Settings → Leave out when reading aloud.

By default the text view has no "Page 12" dividers and does not show page numbers or the book name repeated on every page: the text runs on from heading to heading, like the book without its page furniture. ⚙ Settings → Page numbers in the text view brings them back.

### Background sound (alpha waves and classical music)

The ♪ button (in the library and next to the sleep timer while reading) opens **Sound**. Alpha waves (a steady 10-per-second beat, as headphone "binaural" beats or speaker-friendly pulses) and four built-in classical pieces (Bach, Pachelbel, Satie and a plain chord piece) are generated by the app itself, so they work offline and need no downloads. The pieces are old, out-of-copyright compositions written out as notes and played by a small built-in piano, in a simplified, quiet version. Alpha waves, classical music and the reading voice each have their own volume slider. The sleep timer stops the sound too.

### Preparing audio without overworking the tablet (Android app)

Open ⚙ (in the library or while reading) → **Preparing audio in the background**:

* **Gentle / Balanced / Fast** – how much of the tablet's power is used. Fast works on two sentences at once with a second copy of the voice (the tablet needs 6 or more cores) and is the quickest; it goes back to one copy by itself when the tablet gets warm.
* **Only while charging** – optional.
* **Prepare this one first** (a book's ⋯ menu) moves a book to the front of the queue; the others wait their turn. Books are prepared one at a time because making the audio uses all of the tablet's power, so doing two at once would not finish sooner.
* **Let ReadAloud run freely** (in this sheet, and offered once at the top of the library): without it the tablet puts the app to sleep with the screen off, which can make preparation many times slower. While a book is prepared its card shows the voice's speed, how many threads work and whether the tablet is slowing it for warmth.
* Reading a book's text again (it happens once after some updates) reuses the scanned-page results already stored, so it does not scan the pages again.
* ReadAloud slows down or pauses **by itself** when the tablet gets warm or the battery is low, and continues when it has cooled or is plugged in.
* In the app, ⚙ → Preparing audio in the background → Voice engine offers a smaller copy of the voice model (“Faster”, about 95 MB) next to the full one (“Best sound”, about 345 MB). Both speak with the same voices; the smaller copy prepares audio quicker on most tablets and may sound very slightly less smooth. Switching downloads the other copy once; audio already prepared is kept.
* If a document's text is read again (an update to the reader, or “Read the text again”), the audio of every sentence that still says the same is kept; only changed sentences are made again.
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

Every kind of document goes through the same steps (`src/importer.ts`): a reader in `src/sources/` turns the file into a list of paragraphs and headings (`docx.ts` and `epub.ts` read the XML inside the ZIP with the built-in reader in `src/zip.ts`; `article.ts` uses [Readability](https://github.com/mozilla/readability) on a fetched page; `blocks.ts` reads HTML, plain text and Markdown), and `paginate.ts` cuts that into pages of a comfortable length that start at chapters. Only PDFs have a page view. Pasted text and web articles are stored as the plain text the document is built from, so reading the stored file again always gives the same paragraphs, and highlights stay where they are. Photos of pages become a PDF (`pictures.ts`) and take the PDF path with OCR. Web pages are fetched by the device itself (`web.ts`: `CapacitorHttp` in the app, https only; plain `fetch` on the website), never through a service in between.

What other apps hand over arrives through `IncomingPlugin` (the *Open with* and *Share* intent filters in the manifest): each file is copied into the app's cache at once, and `src/incoming.ts` passes it to the library, which is also where files, links and text dropped onto the app end up. `src/ui/update.ts` compares the app's version with the newest release on GitHub.

A backup (`src/backup.ts`) is a plain ZIP written by a small built-in writer (`src/zip.ts`) that never holds the library in memory: the documents sit in `documents/` under their titles (as .pdf, .docx, .epub or .txt), and `data/<id>/` holds each document's record, text, cover and marks. Restoring checks every record, verifies each file against its fingerprint, and merges with what is already there.

The summary of notes (`src/notes-summary.ts`) is worked out once and then written as text, as a Word document (a few XML files zipped with the same built-in ZIP writer) or as a PDF (pdf-lib, own line breaking and page breaks), so all three say the same thing. Filtering the notes list is plain logic in `src/notes-filter.ts`.

What the voice says for each sentence (parts left out, citations removed, pronunciation fixes) is decided in one place, `src/spoken.ts`. Stored audio carries a fingerprint of the wording it was made for, so a change re-makes only the sentences it affects.

Tests: `npm test` (web logic), `./gradlew :app:testDebugUnitTest` (engine), and `.github/workflows/android-test.yml` runs the whole app on an Android emulator (voice, preparation, playback, highlights, export, crash recovery, heat pause, real stylus input for the marking tools, chapters, bookmarks and search, the reading-comfort settings, and listening: parts left out, the media notification and headphone buttons, reading with the screen off, the sleep timer, and the library: folders, search, storage, and a backup that is checked with Android's own ZIP reader and restored, and the notes: search, colour meanings, and the summary as Word, PDF and text, each read back from the tablet's Downloads, and the other sources: the first-time tour, a Word file and an e-book, pasted text, a web article fetched from a small website the test runs on the tablet itself, *Share* and *Open with* intents for an address, one file and several files, both into the running app and into one that has to start first, and a picture of a page read with OCR).

Pushing to `main` deploys the website (`deploy.yml`) and builds the app (`android.yml`).
