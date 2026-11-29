# NIMO AI

**NIMO AI** is a three-session AI learning, conversation, and creation workspace powered by **Firebase AI Logic Hybrid Inference** (`firebase/ai`), **Firebase Authentication**, **Cloud Firestore**, and **Firebase App Check**, served alongside an Express + WebSocket Node.js backend for speech synthesis, audio transcription, acoustic pronunciation coaching, and Gemini Live Voice.

---

## Primary Product Sections

NIMO preserves strictly three primary navigation sections:

1. **Chat**
   - Multi-turn AI conversations persisted to Firestore (`chatThreads/{threadId}/messages`) with persistent local IndexedDB caching.
   - Powered by `firebase/ai` Hybrid Inference (`PREFER_ON_DEVICE`, `ONLY_ON_DEVICE`, `PREFER_IN_CLOUD`, `ONLY_IN_CLOUD`) with honest `InferenceBadge` labels (`Firebase On-device` vs `Firebase Cloud`) and measured cold/warm latency.
   - Image attachments for multimodal analysis, copy response, regenerate reply, timestamps, thread rename/delete, request cancellation, microphone dictation, audio playback, and Live Voice modal.

2. **Learn**
   - **Experience A — Language Learning**:
     - Interactive conversational tutor with translations and grammar tips (`generateHybridJson`).
     - Vocabulary deck generator with phonetics, contextual sentences, mastery tracking, and Firestore sync (`vocabItems`).
     - Listening comprehension generator with transcript toggle, speed control (`0.75x`–`1.5x`), and comprehension check.
     - Audio TTS/STT, Live Voice Tutor (`/ws/live`), and acoustic pronunciation drill clearly separated onto Web Speech API and Express Gemini audio endpoints.
   - **Experience B — General Learning & Quiz**:
     - Study notes and step-by-step tutoring with follow-up Q&A and Firestore persistence (`studyNotes`).
     - Mandatory quiz pre-configuration (question count `1–50`, question type `mcq` / `short` / `mixed`, difficulty `Beginner` / `Intermediate` / `Advanced`) plus optional prompt instructions.
     - Schema-validated quiz generation, AI short-answer grading, **"Retry Same Quiz"**, step-by-step explanations, and Quiz History (`quizAttempts`).

3. **Create**
   - **Write & Rewrite**: Draft new text or rewrite/condense/expand/proofread content in selectable or custom tones and custom actions, copy, and save to Firestore (`createDrafts`).
   - **Brainstorm & Plan**: Generate structured brainstorms or execution plans/checklists and save to Firestore (`createDrafts`).
   - **Code Studio**: Multi-language editor with in-browser JavaScript console execution, sandboxed `srcDoc` HTML live preview (`sandbox="allow-scripts"`), AI execution tracing for other languages, Firestore persistence (`codeSnippets`), and Nimo Coding Assistant (Quick Fix, Explain, Debug Deeply, Refactor, Screenshot-to-Code).

---

## Architecture & Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite 8 (`npm run build` compiles to `dist/`).
- **Backend (`server.ts`)**: Express + `ws` running on Node.js (`>=20.19.0`) via `tsx server.ts`:
  - In development (`NODE_ENV !== 'production'`), mounts Vite dev middleware (`middlewareMode: true`).
  - In production (`NODE_ENV === 'production'`), serves static assets from `dist/`, handles SPA fallback routes cleanly without touching `/api/*` (which returns JSON `404`), and bridges `/ws/live` WebSocket upgrades.
  - Hardened with security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`), IP sliding-window rate limiting on `/api/*`, strict payload bounds/MIME validation, and WebSocket concurrency & heartbeat management.
- **Firebase Services (Project `nimo-ai-a09e9`)**:
  - **Web App ID**: `1:347676576464:web:7b9ba1314261e8b2b0acd5`
  - **Firestore Database ID**: `ai-studio-8ae82617-89b0-435d-82c5-b913ca2816fd`
  - `firebase/app-check`: Initializes `ReCaptchaEnterpriseProvider` or `ReCaptchaV3Provider` **before** `getAI`. Development debug mode (`VITE_APPCHECK_DEBUG_TOKEN`) is gated strictly behind Vite dev checks and stripped from production bundles.
  - `firebase/ai`: Uses `getAI(app, { backend: new GoogleAIBackend() })` and `getGenerativeModel` across all four `InferenceMode` options, with `GenerativeModel` instance caching, single-flight `initializeDeviceModel` progress tracking, compact single-turn local prompts, and a serialized local execution queue.
  - `firebase/auth`: Google Sign-In (`signInWithPopup`) + full user data and account deletion workflow (`deleteAllUserData`).
  - `firebase/firestore`: Persistent multi-tab IndexedDB cache (`persistentLocalCache`) + owner-isolated `firestore.rules`.

---

## Environment Variable Setup

Copy `.env.example` to `.env` for local development. Never commit `.env` or secret credentials.

| Variable | Side | Required | Purpose |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Server only (`server.ts`) | Optional (Required for Audio TTS/STT, Live Voice, Pronunciation Audio, and Server Cloud Fallback) | Gemini Developer API key for `@google/genai` endpoints. Never prefix with `VITE_`. |
| `PORT` | Server only | Optional (defaults to `3000`; auto-injected by Render) | HTTP & WebSocket listen port on `0.0.0.0`. |
| `APP_URL` | Server / reference | Optional | Public deployed URL (e.g. `https://nimo-ai.onrender.com`). |
| `VITE_RECAPTCHA_SITE_KEY` | Client (Vite build-time, public) | Optional | Public Google reCAPTCHA v3 site key for Firebase App Check. Set **at most one** of v3 or Enterprise. |
| `VITE_RECAPTCHA_ENTERPRISE_KEY` | Client (Vite build-time, public) | Optional | Public Google reCAPTCHA Enterprise site key for Firebase App Check. |
| `VITE_APPCHECK_DEBUG_TOKEN` | Client dev only (`.env.local`) | Optional | Pre-registered App Check debug UUID for local dev. Stripped from production builds. |
| `VITE_HYBRID_CLOUD_MODEL` | Client (Vite build-time, public) | Optional (defaults to `gemini-3.5-flash-lite`) | Cloud fallback model used by `firebase/ai`. |

---

## Local Development, Build & Test Commands

Requires **Node.js `>=20.19.0`** and npm (`package-lock.json`).

```bash
# Install dependencies
npm install

# Start development server (Express + Vite middleware on http://localhost:3000)
npm run dev

# Run unit & server validation tests
npm test

# TypeScript typecheck
npm run lint

# Firestore security rules lint
npm run rules:lint

# Build production frontend bundle into dist/
npm run build

# Run production server locally (serves dist/ + /api/* + /ws/live)
NODE_ENV=production npm start
```

### Enable On-Device Gemini Nano Locally (Optional)

1. Open **Chrome Desktop 139+**.
2. Enable `chrome://flags/#optimization-guide-on-device-model` and `chrome://flags/#prompt-api-for-gemini-nano`, then relaunch Chrome.
3. Open **Hybrid Setup** in NIMO and click **Initialize On-Device Model** while online to trigger the user-activated local model download.

---

## Firebase Console Setup Checklist

Before production use on your Render domain (e.g. `https://<your-service>.onrender.com`), verify these settings in the Firebase & Google Cloud Consoles for project **`nimo-ai-a09e9`** (Web App **`1:347676576464:web:7b9ba1314261e8b2b0acd5`**):

1. **Authentication -> Settings -> Authorized domains**: Add `<your-service>.onrender.com` so Google Sign-In popups succeed.
2. **App Check -> Apps -> `1:347676576464:web:7b9ba1314261e8b2b0acd5`**: Ensure your production reCAPTCHA Enterprise (or v3) site key is registered and your Render hostname is allowlisted in Google Cloud reCAPTCHA Console.
3. **Google Cloud API Key Restrictions (if configured)**: Allow `https://<your-service>.onrender.com/*` as an HTTP referrer.
4. **APIs Enabled**: Confirm Firebase AI Logic (`firebaseai.googleapis.com`), Firebase App Check (`firebaseappcheck.googleapis.com`), and Cloud Firestore are enabled.
5. **Firestore Rules**: Keep `firestore.rules` deployed (`firebase deploy --only firestore:rules`).

---

## Render Free Web Service Deployment

NIMO deploys as a **single Render Free Web Service** serving both the compiled Vite frontend (`dist/`) and the Express + WebSocket API (`server.ts`). A `render.yaml` Blueprint is included at the repository root.

### Render Service Settings

- **Service Type**: Web Service (`runtime: node`, `plan: free`)
- **Branch**: `main`
- **Build Command**: `npm ci --include=dev && npm run build`
- **Start Command**: `npm start` (executes `tsx server.ts`)
- **Health Check Path**: `/api/health`
- **API & WebSocket Routes**:
  - `GET /api/health` -> `{ ok: true, status: "healthy", assistant: "Nimo", serverAudioConfigured: boolean }`
  - `POST /api/chat`, `/api/hybrid/fallback`, `/api/audio/tts`, `/api/audio/transcribe`, `/api/learn/language`, `/api/learn/general`, `/api/coding/assist`
  - `WSS /ws/live` -> Gemini Live Voice audio bridge (client automatically selects `wss://` on HTTPS)

### Required & Recommended Render Environment Variables

- `NODE_ENV=production`
- `GEMINI_API_KEY=<your server-side Gemini API key>` *(kept secret on Render; needed for Audio TTS/STT, Live Voice, Pronunciation Audio, and Server Cloud Fallback)*
- `VITE_RECAPTCHA_ENTERPRISE_KEY` *(or `VITE_RECAPTCHA_SITE_KEY`, optional if using the configured public key)*
- `VITE_HYBRID_CLOUD_MODEL=gemini-3.5-flash-lite`

### Render Free Plan Limitations

- **Inactivity Sleep & Cold Starts**: Render Free services spin down after 15 minutes of inactivity; the first request after sleep typically experiences a ~30–60 second cold start (NIMO's Live Voice modal automatically displays a wake-up notice if connecting takes over 4 seconds).
- **Ephemeral Filesystem**: Do not store persistent files on the server disk; all user persistence uses Cloud Firestore + browser IndexedDB.
- **WebSocket Interruptions**: Live Voice WebSocket sessions (`/ws/live`) close when Render restarts or sleeps an idle instance.

---

## Offline Capabilities & Known Limitations

- **What Works Offline (after online setup)**:
  - On supported Chrome Desktop builds where Gemini Nano was initialized and downloaded while online, new text prompts work without internet in **On-Device Only** or **Prefer On-Device** mode (validated via the 7-step **Offline Verification Test** inside **Hybrid Setup**).
  - Previously loaded Chat, Vocabulary, Study Notes, Quiz History, Drafts, and Code Snippets remain readable via Firestore's `persistentLocalCache`, and local edits queue for automatic sync when reconnected.
- **What Requires Internet Access**:
  - Initial Google Sign-In, account deletion, first-time Firestore cloud sync, Cloud inference (`ONLY_IN_CLOUD` / `PREFER_IN_CLOUD`), Server Audio TTS (`/api/audio/tts`), Server STT (`/api/audio/transcribe`), Pronunciation Audio analysis, and Live Voice (`/ws/live`).
- **Troubleshooting**:
  - **403 / App Check errors in local dev**: Check Chrome DevTools Console/IndexedDB (`firebase-app-check-database` -> `firebase-app-check-store` -> `debug-token`) and register the debug UUID under Firebase Console -> App Check -> Apps -> `1:347676576464:web:7b9ba1314261e8b2b0acd5` -> Manage debug tokens.
  - **403 / Unauthorized Domain on Render**: Add your `*.onrender.com` hostname to Firebase Auth Authorized Domains and reCAPTCHA domain allowlist.
  - **Audio / Live Voice setup error**: Ensure `GEMINI_API_KEY` is configured in Render Environment Variables (not prefixed with `VITE_`).

---

## License

**NIMO AI** is distributed under the **Apache License 2.0**. See [`LICENSE`](./LICENSE) for full terms.

Copyright 2026 [My Full Name] *(replace with your legal name before final publication)*
