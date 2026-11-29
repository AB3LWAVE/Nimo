# NIMO AI — Security Summary

## Overview & Threat Surface
NIMO AI is a three-session React 19 + TypeScript + Vite 8 web application (`Chat`, `Learn`, `Create`) backed by **Firebase Authentication**, **Cloud Firestore**, **Firebase App Check**, **Firebase AI Logic (`firebase/ai`)**, and a Node.js **Express + WebSocket (`ws`)** backend (`server.ts`) deployed as a single Render Free Web Service.

## Key Security Controls Implemented & Audited
1. **Strict Origin & Identity Isolation (`firestore.rules`)**:
   - Every persisted collection (`users`, `users/{uid}/private`, `chatThreads`, `chatThreads/{tid}/messages`, `vocabItems`, `studyNotes`, `quizAttempts`, `codeSnippets`, `createDrafts`) requires authenticated `ownerId == request.auth.uid`, verified email (`request.auth.token.email_verified == true`), strict field allowlisting (`keys().hasOnly(...)`), immutable `createdAt`, server-timestamp parity (`request.time`), regex-validated document IDs, and bounded payload sizes.
   - ESLint verification via `@firebase/eslint-plugin-security-rules` (`npm run rules:lint`) passes with zero findings.
2. **Firebase App Check Production Isolation (`src/appCheckDevSetup.ts`, `src/firebase.ts`)**:
   - App Check initializes (`ReCaptchaEnterpriseProvider` / `ReCaptchaV3Provider`) strictly prior to `getAI()`, Firestore, and Auth.
   - Development debug token assignment (`self.FIREBASE_APPCHECK_DEBUG_TOKEN`) is gated behind `import.meta.env.DEV && !import.meta.env.PROD && import.meta.env.MODE === 'development'` and verified dead-code-eliminated from production `dist/assets/*.js` bundles.
3. **Server API & WebSocket Hardening (`server.ts`)**:
   - Disabled `X-Powered-By`, configured `trust proxy`, and applied defensive response headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`).
   - Added sliding-window per-IP rate limiting on `/api/*` (returning HTTP `429` + `Retry-After`, exempting `/api/health`).
   - Enforced strict request schema, enum, numeric range, length bounds, voice name regex, and base64 MIME/size limits across `/api/chat`, `/api/hybrid/fallback`, `/api/audio/transcribe`, `/api/audio/tts`, `/api/learn/language`, `/api/learn/general`, and `/api/coding/assist`.
   - Added JSON 404 fallback on `/api/*` and JSON body-parse error handler before SPA fallback routing.
   - Hardened `/ws/live` WebSocket bridge with `maxPayload` (256 KB), global/per-IP concurrent session limits, 25s ping/pong heartbeat cleanup, query parameter bounding, and pre-handshake `close` tracking so canceled connections never orphan upstream Gemini Live sessions.
4. **Client Rendering & Code Studio Isolation (`src/components/CreateSession.tsx`, `src/components/MarkdownRenderer.tsx`)**:
   - HTML Live Preview executes inside `<iframe sandbox="allow-scripts" srcDoc={htmlPreview} />` without `allow-same-origin` (opaque origin isolation).
   - Markdown rendering outputs strictly React nodes with zero `dangerouslySetInnerHTML`.
5. **Hybrid Inference Privacy (`src/services/hybridAi.ts`)**:
   - `ONLY_ON_DEVICE` mode strictly rejects non-local image MIMEs and never falls back to `/api/hybrid/fallback` or cloud models.

---

## PoC Verification

All checks below were executed directly against the repaired codebase in `/app/applet`:

### 1. API Input Validation, Security Headers, Rate Limiting & WebSocket Upgrade (`tests/serverValidation.test.ts`)
- **Command**: `npm test` (runs `tsx --test tests/*.test.ts`)
- **Verified Behaviors**:
  - `GET /api/health` returns `200` with `x-powered-by` absent, `x-content-type-options: nosniff`, `x-frame-options: SAMEORIGIN`, and `cross-origin-opener-policy: same-origin-allow-popups`.
  - Unknown `/api/nonexistent-endpoint` returns JSON `404` (`{ error: "API route not found." }`) instead of SPA HTML fallback.
  - Malformed JSON, invalid image MIME (`application/pdf`), out-of-range temperature (`9`), path-like `voiceName` (`../../etc/passwd`), out-of-bounds `questionCount` (`51`), invalid `questionType` (`essay`), and invalid actions return HTTP `400` JSON errors.
  - Sliding-window per-IP rate limiter returns HTTP `429` + `Retry-After` header once threshold is exceeded while keeping `/api/health` responsive (`200`).
  - `ws://.../ws/live` upgrades cleanly and closes cleanly with a structured JSON error when `GEMINI_API_KEY` is unconfigured.
- **Outcome**: **47 / 47 automated tests PASS**.

### 2. Firestore Security Rules Static Security Lint (`firestore.rules`)
- **Command**: `npm run rules:lint` (`eslint firestore.rules`)
- **Outcome**: **PASS** (0 errors, 0 warnings).

### 3. Production Bundle Debug-Token Stripping & Secret Isolation (`dist/assets/*.js`)
- **Command**: `npm run build` (`vite build --mode production` with `NODE_ENV=production`) followed by bundle inspection.
- **Outcome**: **PASS** — `FIREBASE_APPCHECK_DEBUG_TOKEN=` assignment and dev debug logs are completely stripped from the minified `dist/assets/*.js` bundle, and zero server secrets (`GEMINI_API_KEY`) or hardcoded `src/` localhost URLs exist in compiled assets.

### 4. Production Server Runtime & SPA Refresh Verification (`server.ts`)
- **Command**: `PORT=3098 NODE_ENV=production npx tsx server.ts`
- **Outcome**: **PASS** — Serves `/api/health` (`200`), JSON API 404 (`404`), `/` (`200`), and deep client route `/learn` (`200`), exiting cleanly on `SIGTERM`.
