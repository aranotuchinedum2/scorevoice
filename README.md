# 🎼 ScoreVoice

> Sheet music, heard.

[![Live Demo](https://img.shields.io/badge/Live-scorevoice--eta.vercel.app-black?style=flat-square)](https://scorevoice-eta.vercel.app)
[![Cloudflare Workers](https://img.shields.io/badge/API-Cloudflare%20Workers-orange?style=flat-square)](https://workers.cloudflare.com)
[![Powered by Claude](https://img.shields.io/badge/Powered%20by-Claude-blueviolet?style=flat-square)](https://anthropic.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

**ScoreVoice** converts sheet music into playable audio, directly in your browser. Drop a photo or PDF of a score, and the app reads every note using Claude's vision AI, then plays it back with synthesized instruments. Export to MIDI, mute or solo individual voices, swap any voice's instrument, and follow the notes as they light up during playback. No plugins. No installs. No music theory required.

**Live app:** https://scorevoice-eta.vercel.app

---

## 💡 Why it exists

ScoreVoice began with Larry Strachan's *Lament for the Souls of Sauteurs*. After hearing it performed at a church concert in December 2025, Chinedum Aranotu searched for a recording, found only the sheet music for sale, and bought it — then realised he had no orchestra to play it for him. So he built one: a tool that reads the score and plays it back.

---

## ✨ Features

- **Photo & PDF support** — drag in a JPG, PNG, HEIC photograph or a multi-page PDF score
- **Page-by-page transcription** — each music page is read separately and merged in order, so large scores are transcribed rather than summarised; cover, copyright and blank pages are detected and skipped
- **19 instruments** — Violin, Viola, Cello, Double Bass, Piano (right and left hand), Flute, Oboe, Clarinet, Bassoon, Saxophone, Trumpet, Horn, Trombone, Tuba, Harp, Guitar, Organ, Voice and Drums (kick, snare, hi-hat, crash, toms)
- **Staff-label reading** — voices are identified by their printed labels and clefs; transposing instruments (clarinet, trumpet, horn, saxophone) are returned at sounding pitch
- **Per-voice instrument picker** — change any voice's instrument after transcription, even mid-playback or switching rapidly
- **Live note highlighting** — extracted notes are listed in playing order, colour-coded by voice, and light up in time with playback, following tempo changes
- **Full transport controls** — Play, Pause, Stop, real-time progress timer, tempo slider and master volume
- **Mute / Solo per voice** — isolate or silence any voice during playback; CLEAR ALL resets all at once
- **MIDI export** — a `.mid` file with one track per voice and a General MIDI program per instrument (drums on channel 10), ready for GarageBand, MuseScore, Sibelius or any DAW
- **Score metadata** — detects title, key signature, time signature, tempo, measure count and page count, with the extracted note count shown beside the notes
- **Concert Hall interface** — dark stage, gold accents
- **Zero setup for visitors** — the API key is server-side only via Cloudflare Workers; users just drop their score and hit play
- **JSON repair** — auto-closes truncated AI responses so large scores never break the parser

---

## 🖥️ Demo

1. Visit https://scorevoice-eta.vercel.app
2. Drop your sheet music (PDF or image)
3. Click **Transcribe & Play**
4. Hit ▶, swap instruments, follow the highlighted notes — or export the MIDI

---

## 🏗️ Architecture

```
Browser (Vercel)              Cloudflare Worker             Anthropic API
──────────────────────        ──────────────────────        ──────────────────
index.html              →     scorevoice.scorevoice   →    claude-sonnet-5-5
scorevoice-pages.js           .workers.dev                  - Vision OMR
scorevoice-theme.css          - Injects API key             - Returns JSON
  - PDF.js page rendering     - Forwards response
  - Music-page detection
  - Page-by-page merging
  - Tone.js synths      ←     ←
  - MIDI encoder
  - Mute / Solo / picker
  - Transport controls
```

The frontend never touches the Anthropic API key. All requests flow through a Cloudflare Worker that injects the key server-side. Visitors experience zero friction and zero configuration.

Transcription runs **one model call per music page** (three in parallel), with voices padded by whole-bar rests where a page omits them, so every voice stays in step measure by measure. On a 9-page handwritten string-orchestra score this recovered about 91% of the ~1,269 noteheads counted by hand, versus about 15% for a single whole-PDF call.

---

## 🛠️ Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | Vanilla HTML / CSS / JS — no framework, no build step |
| PDF Rendering | PDF.js (CDN) |
| Audio Synthesis | Tone.js (PolySynth + Filter + Reverb per voice; Membrane/Noise/Metal synths for drums) |
| MIDI Encoding | Pure JS binary encoder — no library, no dependency |
| AI / OMR | Claude Sonnet 5.5 via Anthropic Messages API |
| API Proxy | Cloudflare Workers (serverless, free tier) |
| Hosting | Vercel (static, free tier) |

---

## 📁 Project Structure

```
scorevoice/
├── index.html              # Page shell, player UI, base synth/transport/MIDI
├── scorevoice-pages.js     # Page-by-page transcription, instruments, picker,
│                           # live note highlighting, volume, MIDI programs
├── scorevoice-theme.css    # Concert Hall theme
├── worker.js               # Cloudflare Worker — secure API proxy
├── wrangler.toml           # Cloudflare Worker config
├── vercel.json             # Vercel deployment config
├── LICENSE
└── README.md
```

---

## 🚀 Running Locally

### Prerequisites

- Node.js 18+
- A free [Anthropic API key](https://console.anthropic.com)
- A free [Cloudflare account](https://cloudflare.com)

### 1. Clone the repo

```bash
git clone https://github.com/aranotuchinedum2/scorevoice.git
cd scorevoice
```

### 2. Install Wrangler

```bash
npm install -g wrangler
wrangler login
```

### 3. Set your API key as a secret

```bash
wrangler secret put ANTHROPIC_API_KEY
# Paste your sk-ant-... key when prompted
```

### 4. Run the worker locally

```bash
wrangler dev
# Worker runs at http://localhost:8787
```

### 5. Point the frontend at your worker

In `scorevoice-pages.js`, set `SV_WORKER` to your worker URL (and the matching fetch in `index.html` if you use the legacy single-call path):

```js
var SV_WORKER = 'http://localhost:8787';
```

### 6. Open the app

```bash
npx serve .
# or just open index.html directly in your browser
```

---

## ☁️ Deploying

### Cloudflare Worker (API proxy)

```bash
wrangler deploy
wrangler secret put ANTHROPIC_API_KEY
```

### Vercel (frontend)

Connect your GitHub repo at [vercel.com/new](https://vercel.com/new):

- Framework preset: **Other**
- Root directory: `/`
- No build command needed

Or via CLI:

```bash
npx vercel --prod
```

---

## 🔐 Security

- The Anthropic API key is **never in the frontend** — it lives exclusively in Cloudflare's encrypted secrets
- No user data is logged or stored — files are read client-side, sent to the AI, then discarded
- The Cloudflare Worker sits between the browser and Anthropic — your key is never exposed

Note for self-hosters: the public demo worker has no authentication or rate limiting, so anyone with the URL spends the owner's API credits, one call per music page. Add auth, quotas or a spend limit before sharing widely.

---

## 🎼 How the OMR Works

ScoreVoice uses Claude's vision capability as an Optical Music Recognition (OMR) engine:

1. PDFs are rendered page by page in the browser with PDF.js; music pages are detected from staff-line density and text-layer checks, and non-music pages are skipped
2. Each music page is sent to Claude Sonnet 5.5 as an image, with a prompt that identifies staves by label and clef and demands every measure, every notehead, no summarising
3. Claude returns structured JSON: every voice, measure and note in scientific pitch notation (`C4`, `F#5`, `Bb3`) with duration strings (`4n`, `8n`, `d2n`); chords and double-stops are pitch arrays, tied noteheads are separate entries
4. Pages are merged in order into one score, voices rest-padded to stay in step
5. A JSON repair function closes any truncated brackets before parsing
6. The app builds a `Tone.Transport` schedule and fires each note at the correct beat offset, lighting up the extracted notes as they sound
7. Each voice gets its own synth with a tuned lowpass filter and shared reverb; drums get a synthesized kit

---

## 🎹 MIDI Export

After transcription, click **Export MIDI**. ScoreVoice encodes a standard `.mid` file in pure JavaScript:

- Format 1 MIDI (multi-track) — one track per voice
- General MIDI program per instrument (Piano 0, Violin 40, Viola 41, Cello 42, Double Bass 43, Trumpet 56, Horn 60, Saxophone 65, Clarinet 71, Flute 73, and so on; drums on channel 10)
- Correct variable-length delta-time encoding
- Tempo track embedded from the detected BPM
- Compatible with GarageBand, MuseScore, Sibelius, Logic Pro, Ableton and any DAW

---

## ⚙️ Known Limitations

- Synthesis is approximated with oscillators — not sampled audio. Articulations like tremolo, pizzicato and slurs are not yet differentiated
- Handwritten scores work but produce less accurate results than typeset PDFs; dense pages (heavy double-stops, divisi) are where notes are most often missed
- Pitch and rhythm accuracy varies between runs; treat playback as a faithful sketch, not a critical edition
- Tempo changes mid-score are not yet supported
- Transcription costs one API call per music page, so very large scores cost proportionally more

---

## 🗺️ Roadmap

- Mobile PWA — install on iPhone/Android home screen
- Page-range selector for large PDFs
- Image contrast enhancement for handwritten scores
- Tempo-change support mid-score
- Optional high-accuracy mode splitting dense pages by system

---

## 📄 License

MIT — see [LICENSE](LICENSE)

---

## 🙏 Credits

Built with [Claude](https://anthropic.com) · [Tone.js](https://tonejs.github.io) · [PDF.js](https://mozilla.github.io/pdf.js/) · [Cloudflare Workers](https://workers.cloudflare.com) · [Vercel](https://vercel.com)

---

*This app was built by Chinedum Aranotu © 2026*
