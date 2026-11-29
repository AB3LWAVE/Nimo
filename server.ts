import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let serverAiClient: GoogleGenAI | null = null;
let serverAiV1BetaClient: GoogleGenAI | null = null;

function hasConfiguredServerGeminiKey(): boolean {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function getServerAi(): GoogleGenAI {
  if (!hasConfiguredServerGeminiKey()) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in AI Studio Secrets or .env to use server-side Audio TTS, Speech-to-Text, and Live Voice.'
    );
  }
  if (!serverAiClient) {
    serverAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return serverAiClient;
}

function getServerAiV1Beta(): GoogleGenAI {
  if (!hasConfiguredServerGeminiKey()) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in AI Studio Secrets or .env to use server-side Audio TTS, Speech-to-Text, and Live Voice.'
    );
  }
  if (!serverAiV1BetaClient) {
    serverAiV1BetaClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return serverAiV1BetaClient;
}

const PAID_MODELS = new Set(['gemini-4-carbon', 'gemini-4-neon']);
const ALLOWED_CHAT_MODES = new Set(['fast', 'balanced', 'thinking', 'vision']);
const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/aac',
  'audio/flac',
]);
const ALLOWED_LEARN_LANGUAGE_ACTIONS = new Set([
  'vocab',
  'listening',
  'conversation',
  'pronunciation',
]);
const ALLOWED_LEARN_GENERAL_ACTIONS = new Set([
  'study_notes',
  'explain_step_by_step',
  'generate_quiz',
  'grade_short_answer',
]);
const ALLOWED_QUIZ_TYPES = new Set(['mcq', 'short', 'mixed']);
const ALLOWED_CODING_ACTIONS = new Set([
  'quick_fix',
  'explain',
  'debug_deep',
  'refactor',
  'image_to_code',
  'custom',
]);
const VOICE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

const MAX_IMAGE_BASE64_CHARS = 8_500_000; // ~6 MB binary
const MAX_AUDIO_BASE64_CHARS = 14_000_000; // ~10 MB binary

function normalizeBaseMime(mimeType: unknown): string {
  if (typeof mimeType !== 'string') return '';
  return mimeType.split(';')[0].trim().toLowerCase();
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function validateImageObject(
  raw: unknown,
  fieldVariant: 'data' | 'base64'
): { ok: true; value?: { data: string; mimeType: string } } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'object') {
    return { ok: false, error: 'Image attachment must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const rawData = fieldVariant === 'data' ? obj.data : obj.base64;
  const mimeType = normalizeBaseMime(obj.mimeType);
  if (!isNonEmptyString(rawData)) {
    return { ok: false, error: 'Image attachment data is missing.' };
  }
  if (rawData.length > MAX_IMAGE_BASE64_CHARS) {
    return { ok: false, error: 'Image attachment exceeds the 6 MB limit.' };
  }
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return {
      ok: false,
      error: 'Unsupported image format. Allowed types: PNG, JPEG, WebP, GIF.',
    };
  }
  return { ok: true, value: { data: rawData, mimeType } };
}

function validateAudioBase64(
  audioBase64: unknown,
  mimeType: unknown,
  required: boolean
): { ok: true; value?: { data: string; mimeType: string } } | { ok: false; error: string } {
  if (audioBase64 === undefined || audioBase64 === null || audioBase64 === '') {
    if (required) {
      return { ok: false, error: 'Audio data is required for transcription.' };
    }
    return { ok: true, value: undefined };
  }
  if (typeof audioBase64 !== 'string') {
    return { ok: false, error: 'Audio payload must be a base64 string.' };
  }
  if (audioBase64.length > MAX_AUDIO_BASE64_CHARS) {
    return { ok: false, error: 'Audio payload exceeds the 10 MB limit.' };
  }
  const normalizedMime = normalizeBaseMime(mimeType || 'audio/webm');
  if (!ALLOWED_AUDIO_MIMES.has(normalizedMime)) {
    return {
      ok: false,
      error: 'Unsupported audio mimeType. Use webm, wav, mp3, ogg, mp4, aac, or flac.',
    };
  }
  return { ok: true, value: { data: audioBase64, mimeType: normalizedMime } };
}

function sanitizeHistory(
  rawHistory: unknown,
  maxItems = 16
): { ok: true; value: Array<{ role: 'user' | 'assistant'; content: string }> } | { ok: false; error: string } {
  if (rawHistory === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(rawHistory)) {
    return { ok: false, error: 'Conversation history must be an array.' };
  }
  const cleaned: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const item of rawHistory.slice(-maxItems)) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Each history turn must be an object.' };
    }
    const turn = item as Record<string, unknown>;
    const role = turn.role === 'assistant' ? 'assistant' : turn.role === 'user' ? 'user' : null;
    if (!role || typeof turn.content !== 'string') {
      return { ok: false, error: 'Each history turn requires valid role and string content.' };
    }
    cleaned.push({ role, content: turn.content.slice(0, 8000) });
  }
  return { ok: true, value: cleaned };
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function createIpRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    if (req.path === '/health') {
      next();
      return;
    }

    const ip = getClientIp(req);
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (hits.get(ip) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'Too many requests. Please slow down and try again shortly.',
        retryAfterSeconds,
      });
      return;
    }

    timestamps.push(now);
    hits.set(ip, timestamps);
    if (hits.size > 5000) {
      for (const [key, list] of hits.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          hits.delete(key);
        }
      }
    }
    next();
  };
}

function extractReadableGeminiMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { message?: string };
      };
      if (parsed?.error?.message) {
        return parsed.error.message.split('\n')[0].trim();
      }
    } catch {
      // Fall back to rawMessage
    }
  }
  return trimmed;
}

function formatGeminiError(err: unknown, model: string) {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  const isBillingRequired =
    PAID_MODELS.has(model) &&
    (lower.includes('429') ||
      lower.includes('resource_exhausted') ||
      lower.includes('403') ||
      lower.includes('permission_denied') ||
      lower.includes('billing') ||
      lower.includes('quota'));

  let status = 500;
  if (lower.includes('api_key_invalid') || lower.includes('invalid api key') || lower.includes('api key not valid')) {
    status = 400;
  } else if (lower.includes('invalid_argument') || lower.includes('invalid json payload')) {
    status = 400;
  } else if (lower.includes('permission_denied') || lower.includes('403')) {
    status = 403;
  } else if (lower.includes('not_found') || lower.includes('404')) {
    status = 404;
  } else if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    status = 429;
  } else if (lower.includes('unavailable') || lower.includes('503') || lower.includes('high demand')) {
    status = 503;
  }

  let message = extractReadableGeminiMessage(rawMessage);
  if (isBillingRequired) {
    message = `Model "${model}" requires a billing-enabled Gemini API key in Settings > Secrets. Switch to Balanced or Fast mode, or attach a paid API key.`;
  } else if (
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('api key not valid') ||
    lower.includes('gemini_api_key is not configured')
  ) {
    message = 'Gemini API key is missing or invalid. Check Settings > Secrets.';
  } else if (status === 429) {
    message = `Gemini API quota or rate limit reached (${model}). Wait a moment and retry, or check your Gemini API key plan/billing in Settings > Secrets.`;
  } else if (status === 503) {
    message = 'The Gemini model is temporarily experiencing high demand. Please retry in a moment.';
  }

  return { status, message, model, isBillingRequired };
}

function isRetryableUpstreamError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('overloaded') ||
    msg.includes('econnreset')
  );
}

function isFallbackCandidateError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    isRetryableUpstreamError(err) ||
    msg.includes('not_found') ||
    msg.includes('404') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota')
  );
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  const backoffMs = [500, 1000];
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < retries && isRetryableUpstreamError(err)) {
        const delayMs = backoffMs[attempt] ?? 1000;
        attempt += 1;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
}

async function generateWithStandardFallback(
  models: string[],
  buildRequest: (model: string) => {
    contents: unknown;
    config?: Record<string, unknown>;
  }
) {
  let lastErr: unknown = null;
  let lastModel = models[0];

  for (const model of models) {
    lastModel = model;
    const req = buildRequest(model);
    try {
      const response = await withRetry(() =>
        getServerAi().models.generateContent({
          model,
          contents: req.contents as Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
          config: req.config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
        })
      );
      return { response, modelUsed: model };
    } catch (err) {
      lastErr = err;
      if (isFallbackCandidateError(err)) {
        continue;
      }
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
        _failedModel: model,
      });
    }
  }

  throw Object.assign(
    lastErr instanceof Error ? lastErr : new Error(String(lastErr)),
    { _failedModel: lastModel }
  );
}

export interface CreateServerAppOptions {
  skipVite?: boolean;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export async function createServerApp(options: CreateServerAppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers aligned with firebase.json
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });

  app.use(express.json({ limit: '15mb' }));

  const rateLimitMax = options.rateLimitMax ?? 60;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 60_000;
  app.use('/api', createIpRateLimiter(rateLimitMax, rateLimitWindowMs));

  // Health check (exempt from rate limit for platform uptime probes)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      assistant: 'Nimo',
      serverAudioConfigured: hasConfiguredServerGeminiKey(),
    });
  });

  // 1. Multi-turn Chat & Image Analysis
  app.post('/api/chat', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (prompt.length > 16000) {
      res.status(400).json({ error: 'Prompt exceeds 16,000 characters.' });
      return;
    }

    const mode = typeof body.mode === 'string' ? body.mode : 'balanced';
    if (!ALLOWED_CHAT_MODES.has(mode)) {
      res.status(400).json({ error: 'Unsupported chat mode.' });
      return;
    }

    const historyRes = sanitizeHistory(body.history, 16);
    if (!historyRes.ok) {
      res.status(400).json({ error: historyRes.error });
      return;
    }

    const imageRes = validateImageObject(body.image, 'data');
    if (!imageRes.ok) {
      res.status(400).json({ error: imageRes.error });
      return;
    }

    if (!prompt.trim() && !imageRes.value) {
      res.status(400).json({ error: 'Prompt or image is required.' });
      return;
    }

    const fallbackToStandard = Boolean(body.fallbackToStandard);

    let model = 'gemini-4-hydrogen';
    if (!fallbackToStandard) {
      if (imageRes.value || mode === 'vision') {
        model = 'gemini-4-neon';
      } else if (mode === 'thinking') {
        model = 'gemini-4-carbon';
      } else if (mode === 'fast') {
        model = 'gemini-3.1-flash-lite';
      }
    }

    const systemInstruction =
      'You are Nimo, a sharp, encouraging AI tutor, language mentor, and software engineering companion. Give clear, accurate, well-structured answers tailored to the user. Use markdown with fenced code blocks where helpful.';

    const contents = [
      ...historyRes.value.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      {
        role: 'user',
        parts: [
          ...(imageRes.value
            ? [{ inlineData: { mimeType: imageRes.value.mimeType, data: imageRes.value.data } }]
            : []),
          { text: prompt.trim() || 'Analyze this image in detail.' },
        ],
      },
    ];

    const config: Record<string, unknown> = {
      systemInstruction,
    };

    if (model === 'gemini-4-carbon') {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
    } else if (model === 'gemini-3.1-flash-lite') {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
    }

    try {
      const response = await withRetry(() =>
        getServerAi().models.generateContent({
          model,
          contents,
          config,
        })
      );
      res.json({
        text: response.text ?? '',
        modelUsed: model,
      });
    } catch (err) {
      if (model === 'gemini-4-hydrogen' && isFallbackCandidateError(err)) {
        try {
          const fallbackModel = 'gemini-3.1-flash-lite';
          const fallbackResponse = await withRetry(() =>
            getServerAi().models.generateContent({
              model: fallbackModel,
              contents,
              config: { systemInstruction },
            })
          );
          res.json({
            text: fallbackResponse.text ?? '',
            modelUsed: fallbackModel,
          });
          return;
        } catch (fallbackErr) {
          const formatted = formatGeminiError(fallbackErr, 'gemini-3.1-flash-lite');
          res.status(formatted.status).json(formatted);
          return;
        }
      }
      const formatted = formatGeminiError(err, model);
      res.status(formatted.status).json(formatted);
    }
  });

  // 1b. Server Hybrid Fallback (used only when client firebase/ai cloud API is unavailable and online)
  app.post('/api/hybrid/fallback', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const trimmedPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (trimmedPrompt.length > 16000) {
      res.status(400).json({ error: 'Prompt exceeds 16,000 characters.' });
      return;
    }

    const systemInstruction =
      typeof body.systemInstruction === 'string'
        ? body.systemInstruction.trim().slice(0, 4000)
        : undefined;

    if (
      body.temperature !== undefined &&
      (typeof body.temperature !== 'number' ||
        !Number.isFinite(body.temperature) ||
        body.temperature < 0 ||
        body.temperature > 2)
    ) {
      res.status(400).json({ error: 'temperature must be a number between 0 and 2.' });
      return;
    }
    const temperature = typeof body.temperature === 'number' ? body.temperature : undefined;

    const historyRes = sanitizeHistory(body.history, 12);
    if (!historyRes.ok) {
      res.status(400).json({ error: historyRes.error });
      return;
    }

    const imageRes = validateImageObject(body.image, 'base64');
    if (!imageRes.ok) {
      res.status(400).json({ error: imageRes.error });
      return;
    }

    if (!trimmedPrompt && !imageRes.value) {
      res.status(400).json({ error: 'Prompt or image input is required.' });
      return;
    }

    const jsonMode = Boolean(body.jsonMode);
    const contents = [
      ...historyRes.value.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      {
        role: 'user',
        parts: [
          ...(imageRes.value
            ? [{ inlineData: { mimeType: imageRes.value.mimeType, data: imageRes.value.data } }]
            : []),
          { text: trimmedPrompt || 'Analyze this attached image.' },
        ],
      },
    ];

    const candidateModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
    let lastErr: unknown = null;
    let lastModel = candidateModels[0];
    let first503Err: unknown = null;

    for (const model of candidateModels) {
      lastModel = model;
      // Gemini 4 models disallow deprecated sampling parameters such as temperature.
      const modelConfig: Record<string, unknown> = {
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(!model.startsWith('gemini-4-') && temperature !== undefined
          ? { temperature }
          : {}),
        ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      };

      try {
        const response = await withRetry(() =>
          getServerAi().models.generateContent({
            model,
            contents,
            config: modelConfig,
          })
        );
        res.json({
          text: response.text ?? '',
          modelUsed: model,
        });
        return;
      } catch (err) {
        lastErr = err;
        if (!first503Err && isRetryableUpstreamError(err)) {
          first503Err = err;
        }
        if (isFallbackCandidateError(err)) {
          continue;
        }
        const formatted = formatGeminiError(err, model);
        res.status(formatted.status).json(formatted);
        return;
      }
    }

    const chosenErr = first503Err || lastErr;
    const chosenModel = first503Err ? 'gemini-3.1-flash-lite' : lastModel;
    const formatted = formatGeminiError(chosenErr, chosenModel);
    res.status(formatted.status).json(formatted);
  });

  // 2. Audio Transcription (gemini-3.5-transcribe via v1beta)
  app.post('/api/audio/transcribe', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const audioRes = validateAudioBase64(body.audioBase64, body.mimeType, true);
    if (!audioRes.ok || !audioRes.value) {
      res.status(400).json({ error: !audioRes.ok ? audioRes.error : 'Audio data is required.' });
      return;
    }

    const languageHint =
      typeof body.languageHint === 'string' ? body.languageHint.trim().slice(0, 80) : '';

    const candidateModels = ['gemini-3.5-transcribe', 'gemini-3.1-flash-lite'];
    const promptText = languageHint
      ? `Transcribe the spoken audio faithfully. Expected language: ${languageHint}. Return only the spoken transcript without extra commentary.`
      : 'Transcribe the spoken audio faithfully. Return only the spoken transcript without extra commentary.';

    let lastErr: unknown = null;
    let lastModel = candidateModels[0];
    for (const model of candidateModels) {
      lastModel = model;
      try {
        const client = model === 'gemini-3.5-transcribe' ? getServerAiV1Beta() : getServerAi();
        const response = await withRetry(() =>
          client.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: audioRes.value!.mimeType,
                    data: audioRes.value!.data,
                  },
                },
                { text: promptText },
              ],
            },
          })
        );

        res.json({
          transcript: (response.text ?? '').trim(),
          modelUsed: model,
        });
        return;
      } catch (err) {
        lastErr = err;
        if (isFallbackCandidateError(err)) {
          continue;
        }
        const formatted = formatGeminiError(err, model);
        res.status(formatted.status).json(formatted);
        return;
      }
    }

    const formatted = formatGeminiError(lastErr, lastModel);
    res.status(formatted.status).json(formatted);
  });

  // 3. Text-to-Speech (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts via v1beta)
  app.post('/api/audio/tts', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const text = typeof body.text === 'string' ? body.text : '';
    if (!text.trim()) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    if (text.length > 4000) {
      res.status(400).json({ error: 'Text exceeds the 4,000-character TTS limit.' });
      return;
    }

    const language =
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 80)
        : 'English';
    const voiceName =
      typeof body.voiceName === 'string' && body.voiceName.trim()
        ? body.voiceName.trim()
        : 'Kore';
    if (!VOICE_NAME_PATTERN.test(voiceName)) {
      res.status(400).json({ error: 'Invalid voiceName format.' });
      return;
    }
    const style =
      typeof body.style === 'string' && body.style.trim()
        ? body.style.trim().slice(0, 300)
        : undefined;

    const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
    const cleanText = text.replace(/```[\s\S]*?```/g, 'code snippet').slice(0, 2500);
    const speechStyle =
      style || `Clear, natural native ${language} tutor speaking at an articulate, steady pace`;

    let lastErr: unknown = null;
    let lastModel = ttsModels[0];

    for (const model of ttsModels) {
      lastModel = model;
      try {
        const response = await withRetry(() =>
          getServerAiV1Beta().models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: {
                      style: speechStyle,
                    },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          })
        );

        const audioBase64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!audioBase64) {
          res.status(502).json({ error: 'Speech service returned no audio data.', model });
          return;
        }

        res.json({
          audioBase64,
          mimeType: 'audio/wav',
          modelUsed: model,
        });
        return;
      } catch (err) {
        lastErr = err;
        if (isFallbackCandidateError(err)) {
          continue;
        }
        const formatted = formatGeminiError(err, model);
        res.status(formatted.status).json(formatted);
        return;
      }
    }

    const formatted = formatGeminiError(lastErr, lastModel);
    res.status(formatted.status).json(formatted);
  });

  // 4. Language Learning Actions
  app.post('/api/learn/language', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const action = typeof body.action === 'string' ? body.action : '';
    if (!ALLOWED_LEARN_LANGUAGE_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Unsupported language learning action.' });
      return;
    }

    const targetLanguage =
      typeof body.targetLanguage === 'string' && body.targetLanguage.trim()
        ? body.targetLanguage.trim().slice(0, 60)
        : 'Spanish';
    const level =
      typeof body.level === 'string' && body.level.trim()
        ? body.level.trim().slice(0, 40)
        : 'Beginner';
    const topic =
      typeof body.topic === 'string' && body.topic.trim()
        ? body.topic.trim().slice(0, 300)
        : 'Everyday Essentials';
    const userMessage =
      typeof body.userMessage === 'string' ? body.userMessage.trim().slice(0, 4000) : '';
    const targetPhrase =
      typeof body.targetPhrase === 'string' ? body.targetPhrase.trim().slice(0, 500) : '';
    const spokenTranscript =
      typeof body.spokenTranscript === 'string' ? body.spokenTranscript.trim().slice(0, 2000) : '';
    const fallbackToStandard = Boolean(body.fallbackToStandard);

    const historyRes = sanitizeHistory(body.history, 8);
    if (!historyRes.ok) {
      res.status(400).json({ error: historyRes.error });
      return;
    }

    const audioRes = validateAudioBase64(body.audioBase64, body.audioMimeType, false);
    if (!audioRes.ok) {
      res.status(400).json({ error: audioRes.error });
      return;
    }

    try {
      if (action === 'vocab') {
        const { response, modelUsed } = await generateWithStandardFallback(
          ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          () => ({
            contents: `Create 6 practical ${level}-level ${targetLanguage} vocabulary lessons on the topic "${topic}". Include accurate translations, learner-friendly phonetic pronunciation guides, and a natural contextual example sentence with its English translation.`,
            config: {
              systemInstruction: 'You are Nimo, an expert multilingual language tutor.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    term: { type: Type.STRING },
                    translation: { type: Type.STRING },
                    phonetic: { type: Type.STRING },
                    exampleSentence: { type: Type.STRING },
                    exampleTranslation: { type: Type.STRING },
                  },
                  required: ['term', 'translation', 'phonetic', 'exampleSentence', 'exampleTranslation'],
                },
              },
            },
          })
        );
        res.json({ items: JSON.parse(response.text || '[]'), modelUsed });
        return;
      }

      if (action === 'listening') {
        const { response, modelUsed } = await generateWithStandardFallback(
          ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          () => ({
            contents: `Generate a ${level}-level ${targetLanguage} listening comprehension exercise about "${topic}". Provide a short spoken passage (4 to 6 natural sentences in ${targetLanguage}) and 3 multiple-choice comprehension questions in English testing details from the passage, each with 4 options and an explanation.`,
            config: {
              systemInstruction: 'You are Nimo, a language curriculum designer.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  passageText: { type: Type.STRING },
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                        correctIndex: { type: Type.INTEGER },
                        explanation: { type: Type.STRING },
                      },
                      required: ['question', 'options', 'correctIndex', 'explanation'],
                    },
                  },
                },
                required: ['title', 'passageText', 'questions'],
              },
            },
          })
        );
        res.json({ exercise: JSON.parse(response.text || '{}'), modelUsed });
        return;
      }

      if (action === 'conversation') {
        if (!userMessage) {
          res.status(400).json({ error: 'userMessage is required for language conversation.' });
          return;
        }
        const recentHistory = historyRes.value
          .map((m) => `${m.role === 'user' ? 'Learner' : 'Nimo'}: ${m.content}`)
          .join('\n');

        const { response, modelUsed } = await generateWithStandardFallback(
          ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          () => ({
            contents: `Target language: ${targetLanguage}\nLearner level: ${level}\nConversation so far:\n${recentHistory || '(New conversation)'}\n\nLearner's latest message: "${userMessage}"\n\nRespond naturally in ${targetLanguage} appropriate for ${level} level, provide an English translation, give a gentle grammar or phrasing tip if helpful (empty string if spotless), and ask one engaging follow-up question in ${targetLanguage}.`,
            config: {
              systemInstruction: 'You are Nimo, a supportive conversational language tutor.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  replyTargetLanguage: { type: Type.STRING },
                  replyEnglishTranslation: { type: Type.STRING },
                  gentleCorrection: { type: Type.STRING },
                  followUpPrompt: { type: Type.STRING },
                },
                required: [
                  'replyTargetLanguage',
                  'replyEnglishTranslation',
                  'gentleCorrection',
                  'followUpPrompt',
                ],
              },
            },
          })
        );
        res.json({ ...JSON.parse(response.text || '{}'), modelUsed });
        return;
      }

      if (!targetPhrase) {
        res.status(400).json({ error: 'targetPhrase is required for pronunciation coaching.' });
        return;
      }
      if (!audioRes.value && !spokenTranscript) {
        res.status(400).json({
          error: 'Either audioBase64 or spokenTranscript is required for pronunciation coaching.',
        });
        return;
      }

      const candidateModels = fallbackToStandard
        ? ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']
        : ['gemini-4-neon'];
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
      if (audioRes.value) {
        parts.push({
          inlineData: { mimeType: audioRes.value.mimeType, data: audioRes.value.data },
        });
      }
      parts.push({
        text: `Evaluate the learner's ${level}-level ${targetLanguage} spoken attempt.\nTarget phrase: "${targetPhrase}"\nTranscribed speech: "${spokenTranscript}"\nProvide: (1) transcriptObserved, (2) accuracyScore from 0 to 100, (3) clear pronunciationFeedback, (4) phoneticGuide for the target phrase, (5) specific corrections array (stress, vowels, consonants, pacing), and (6) an actionable practiceTip.`,
      });

      let lastErr: unknown = null;
      let lastModel = candidateModels[0];
      for (const model of candidateModels) {
        lastModel = model;
        try {
          const response = await withRetry(() =>
            getServerAi().models.generateContent({
              model,
              contents: { parts },
              config: {
                systemInstruction:
                  'You are Nimo, an encouraging phonetics and pronunciation coach. Be specific and honest about what was heard versus the target phrase.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    transcriptObserved: { type: Type.STRING },
                    accuracyScore: { type: Type.INTEGER },
                    pronunciationFeedback: { type: Type.STRING },
                    phoneticGuide: { type: Type.STRING },
                    corrections: { type: Type.ARRAY, items: { type: Type.STRING } },
                    practiceTip: { type: Type.STRING },
                  },
                  required: [
                    'transcriptObserved',
                    'accuracyScore',
                    'pronunciationFeedback',
                    'phoneticGuide',
                    'corrections',
                    'practiceTip',
                  ],
                },
              },
            })
          );
          res.json({ ...JSON.parse(response.text || '{}'), modelUsed: model });
          return;
        } catch (err) {
          lastErr = err;
          if (candidateModels.length > 1 && isFallbackCandidateError(err)) {
            continue;
          }
          const formatted = formatGeminiError(err, model);
          res.status(formatted.status).json(formatted);
          return;
        }
      }
      const formatted = formatGeminiError(lastErr, lastModel);
      res.status(formatted.status).json(formatted);
    } catch (err) {
      const formatted = formatGeminiError(err, 'gemini-4-hydrogen');
      res.status(formatted.status).json(formatted);
    }
  });

  // 5. General Learning & Quiz Studio
  app.post('/api/learn/general', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const action = typeof body.action === 'string' ? body.action : '';
    if (!ALLOWED_LEARN_GENERAL_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Unsupported general learning action.' });
      return;
    }

    const subject =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim().slice(0, 120)
        : 'General Science';
    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 1000) : '';
    const difficulty =
      typeof body.difficulty === 'string' && body.difficulty.trim()
        ? body.difficulty.trim().slice(0, 40)
        : 'Intermediate';
    const rawCount = Number(body.questionCount);
    const questionCount = Number.isFinite(rawCount)
      ? Math.min(Math.max(Math.trunc(rawCount), 1), 50)
      : 5;
    const questionType =
      typeof body.questionType === 'string' && ALLOWED_QUIZ_TYPES.has(body.questionType)
        ? (body.questionType as 'mcq' | 'short' | 'mixed')
        : 'mixed';
    const questionPrompt =
      typeof body.questionPrompt === 'string' ? body.questionPrompt.trim().slice(0, 2000) : '';
    const userAnswer =
      typeof body.userAnswer === 'string' ? body.userAnswer.trim().slice(0, 2000) : '';
    const sampleAnswer =
      typeof body.sampleAnswer === 'string' ? body.sampleAnswer.trim().slice(0, 2000) : '';
    const deepMode = Boolean(body.deepMode);
    const fallbackToStandard = Boolean(body.fallbackToStandard);

    if (action === 'study_notes') {
      if (!topic) {
        res.status(400).json({ error: 'Topic is required to generate study notes.' });
        return;
      }
      const models =
        deepMode && !fallbackToStandard
          ? ['gemini-4-carbon']
          : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
      try {
        const { response, modelUsed } = await generateWithStandardFallback(models, (m) => {
          const config: Record<string, unknown> = {
            systemInstruction:
              'You are Nimo, a master academic tutor. Produce crisp, well-organized study notes using markdown headings, bulleted key concepts, worked examples, and a concise summary.',
          };
          if (m === 'gemini-4-carbon') {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
          }
          return {
            contents: `Create comprehensive ${difficulty}-level study notes and a structured summary for:\nSubject: ${subject}\nTopic: ${topic}`,
            config,
          };
        });
        res.json({ title: `${subject}: ${topic}`, summaryMarkdown: response.text ?? '', modelUsed });
      } catch (err) {
        const failedModel = (err as { _failedModel?: string })?._failedModel || models[0];
        const formatted = formatGeminiError(err, failedModel);
        res.status(formatted.status).json(formatted);
      }
      return;
    }

    if (action === 'explain_step_by_step') {
      if (!topic) {
        res.status(400).json({ error: 'Topic or problem is required for step-by-step teaching.' });
        return;
      }
      const models = fallbackToStandard
        ? ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']
        : ['gemini-4-carbon'];
      try {
        const { response, modelUsed } = await generateWithStandardFallback(models, (m) => {
          const config: Record<string, unknown> = {
            systemInstruction:
              'You are Nimo, a patient step-by-step teacher. Break down complex problems into numbered logical steps, checking intuition and edge cases.',
          };
          if (m === 'gemini-4-carbon') {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
          }
          return {
            contents: `Teach me step by step (${difficulty} level, subject: ${subject}):\n${topic}`,
            config,
          };
        });
        res.json({ explanation: response.text ?? '', modelUsed });
      } catch (err) {
        const failedModel = (err as { _failedModel?: string })?._failedModel || models[0];
        const formatted = formatGeminiError(err, failedModel);
        res.status(formatted.status).json(formatted);
      }
      return;
    }

    if (action === 'generate_quiz') {
      if (
        body.questionCount !== undefined &&
        (!Number.isInteger(Number(body.questionCount)) ||
          Number(body.questionCount) < 1 ||
          Number(body.questionCount) > 50)
      ) {
        res.status(400).json({ error: 'questionCount must be an integer between 1 and 50.' });
        return;
      }
      if (body.questionType !== undefined && !ALLOWED_QUIZ_TYPES.has(String(body.questionType))) {
        res.status(400).json({ error: 'questionType must be one of: mcq, short, mixed.' });
        return;
      }

      const typeInstruction =
        questionType === 'mcq'
          ? 'Use ONLY multiple-choice ("mcq", 4 options, valid 0-based correctIndex).'
          : questionType === 'short'
            ? 'Use ONLY short-answer ("short", with concise sampleAnswer).'
            : 'Mix multiple-choice ("mcq", 4 options) and short-answer ("short") practice questions.';
      const quizTopicLabel = topic || `${subject} fundamentals`;

      try {
        const { response, modelUsed } = await generateWithStandardFallback(
          ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          () => ({
            contents: `Generate a ${questionCount}-question ${difficulty}-level quiz on "${quizTopicLabel}" (subject: ${subject}). ${typeInstruction} Provide clear step-by-step explanations for each question.`,
            config: {
              systemInstruction: 'You are Nimo, an educational assessment designer.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        type: { type: Type.STRING, enum: ['mcq', 'short'] },
                        prompt: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                        correctIndex: { type: Type.INTEGER },
                        sampleAnswer: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: ['id', 'type', 'prompt', 'explanation'],
                    },
                  },
                },
                required: ['title', 'questions'],
              },
            },
          })
        );
        res.json({ ...JSON.parse(response.text || '{}'), modelUsed });
      } catch (err) {
        const failedModel = (err as { _failedModel?: string })?._failedModel || 'gemini-4-hydrogen';
        const formatted = formatGeminiError(err, failedModel);
        res.status(formatted.status).json(formatted);
      }
      return;
    }

    if (!questionPrompt || !userAnswer) {
      res.status(400).json({
        error: 'questionPrompt and userAnswer are required for short-answer grading.',
      });
      return;
    }

    const model = 'gemini-3.1-flash-lite';
    try {
      const response = await withRetry(() =>
        getServerAi().models.generateContent({
          model,
          contents: `Question: ${questionPrompt}\nReference answer: ${sampleAnswer}\nStudent answer: ${userAnswer}\nGrade whether the student answer demonstrates understanding. Return JSON.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                isCorrect: { type: Type.BOOLEAN },
                feedback: { type: Type.STRING },
              },
              required: ['isCorrect', 'feedback'],
            },
          },
        })
      );
      res.json({ ...JSON.parse(response.text || '{}'), modelUsed: model });
    } catch (err) {
      const formatted = formatGeminiError(err, model);
      res.status(formatted.status).json(formatted);
    }
  });

  // 6. Coding Session Assistant
  app.post('/api/coding/assist', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const action = typeof body.action === 'string' ? body.action : 'explain';
    if (!ALLOWED_CODING_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Unsupported coding assistant action.' });
      return;
    }

    const language =
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'javascript';
    const code = typeof body.code === 'string' ? body.code.slice(0, 50000) : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 8000) : '';
    const runtimeOutput =
      typeof body.runtimeOutput === 'string' ? body.runtimeOutput.slice(0, 8000) : '';
    const fallbackToStandard = Boolean(body.fallbackToStandard);

    const imageRes = validateImageObject(body.image, 'data');
    if (!imageRes.ok) {
      res.status(400).json({ error: imageRes.error });
      return;
    }

    if (!code.trim() && !prompt && !imageRes.value) {
      res.status(400).json({ error: 'Code, prompt, or image attachment is required.' });
      return;
    }

    let candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    if (!fallbackToStandard) {
      if (imageRes.value || action === 'image_to_code') {
        candidateModels = ['gemini-4-neon'];
      } else if (action === 'debug_deep') {
        candidateModels = ['gemini-4-carbon'];
      } else if (action === 'quick_fix') {
        candidateModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
      }
    }

    const actionPrompts: Record<string, string> = {
      quick_fix: `Provide a concise, fast fix for any syntax or logic bugs in this ${language} code. Show the corrected code clearly.`,
      explain: `Explain how this ${language} code works step by step, highlighting key patterns and complexity.`,
      debug_deep: `Perform a thorough root-cause debugging and edge-case audit on this ${language} code. Identify subtle bugs, race conditions, or failure modes and provide a clean fixed version.`,
      refactor: `Refactor this ${language} code for clarity, maintainability, and best practices without changing behavior.`,
      image_to_code: `Analyze the attached screenshot or diagram and write clean ${language} code (or diagnose the error shown) accordingly.`,
      custom: prompt || `Help me with this ${language} code.`,
    };

    const instruction = actionPrompts[action] || actionPrompts.custom;
    const textContent = `${instruction}\n\n${prompt ? `User note: ${prompt}\n\n` : ''}Language: ${language}\n${
      runtimeOutput ? `Latest Output / Error:\n${runtimeOutput}\n\n` : ''
    }Code:\n\`\`\`${language}\n${code}\n\`\`\``;

    try {
      const { response, modelUsed } = await generateWithStandardFallback(candidateModels, (m) => {
        const config: Record<string, unknown> = {
          systemInstruction:
            'You are Nimo, a senior staff software engineer and coding mentor. Be precise, practical, and highlight exact fixes with clean code blocks.',
        };
        if (m === 'gemini-4-carbon') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
        } else if (m === 'gemini-3.1-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        }
        return {
          contents: {
            parts: [
              ...(imageRes.value
                ? [{ inlineData: { mimeType: imageRes.value.mimeType, data: imageRes.value.data } }]
                : []),
              { text: textContent },
            ],
          },
          config,
        };
      });

      res.json({
        reply: response.text ?? '',
        modelUsed,
      });
    } catch (err) {
      const failedModel = (err as { _failedModel?: string })?._failedModel || candidateModels[0];
      const formatted = formatGeminiError(err, failedModel);
      res.status(formatted.status).json(formatted);
    }
  });

  // Catch-all JSON 404 for unknown /api routes before Vite/SPA fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // JSON parser / entity-too-large errors for API routes
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 400;
      const message =
        err instanceof SyntaxError
          ? 'Malformed JSON request body.'
          : err instanceof Error
            ? err.message
            : 'Invalid request.';
      res.status(status).json({ error: message });
      return;
    }
    next(err);
  });

  // HTTP server + WebSocket bridge for Gemini Live API (gemini-3.8-live via v1beta)
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/live',
    maxPayload: 256 * 1024,
  });

  const MAX_GLOBAL_WS_CLIENTS = 50;
  const MAX_WS_PER_IP = 5;
  const wsCountsByIp = new Map<string, number>();

  wss.on('connection', async (clientWs: WebSocket, req) => {
    const forwarded = req.headers['x-forwarded-for'];
    const rawIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : req.socket.remoteAddress || 'unknown';
    const ip = rawIp || 'unknown';

    const currentIpCount = wsCountsByIp.get(ip) || 0;
    if (wss.clients.size > MAX_GLOBAL_WS_CLIENTS || currentIpCount >= MAX_WS_PER_IP) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: 'Too many concurrent Live Voice sessions. Please close an active session and retry.',
          })
        );
        clientWs.close(1013, 'Capacity limit');
      }
      return;
    }
    wsCountsByIp.set(ip, currentIpCount + 1);

    const url = new URL(req.url || '/ws/live', 'http://localhost');
    const rawMode = (url.searchParams.get('mode') || 'chat').trim();
    const mode = rawMode === 'language' ? 'language' : 'chat';
    const targetLanguage = (url.searchParams.get('language') || 'Spanish').trim().slice(0, 60);
    const level = (url.searchParams.get('level') || 'Beginner').trim().slice(0, 40);

    const systemInstruction =
      mode === 'language'
        ? `You are Nimo, an encouraging live ${targetLanguage} speaking tutor for a ${level}-level learner. Converse naturally in ${targetLanguage}, keep replies concise (2-3 sentences), gently correct pronunciation or grammar when needed, and invite the learner to respond.`
        : 'You are Nimo, a friendly, concise real-time voice AI assistant. Answer clearly and naturally.';

    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let clientClosed = false;
    let isAlive = true;

    const cleanupConnection = () => {
      if (clientClosed) return;
      clientClosed = true;
      clearInterval(pingInterval);
      const count = wsCountsByIp.get(ip) || 0;
      if (count <= 1) {
        wsCountsByIp.delete(ip);
      } else {
        wsCountsByIp.set(ip, count - 1);
      }
      try {
        liveSession?.close();
      } catch {
        // Ignore close errors
      }
      liveSession = null;
    };

    const pingInterval = setInterval(() => {
      if (clientWs.readyState !== WebSocket.OPEN) {
        cleanupConnection();
        return;
      }
      if (!isAlive) {
        clientWs.terminate();
        cleanupConnection();
        return;
      }
      isAlive = false;
      clientWs.ping();
    }, 25_000);

    clientWs.on('pong', () => {
      isAlive = true;
    });

    // Register close/message listeners BEFORE async connect to avoid orphaned upstream sessions
    clientWs.on('close', cleanupConnection);

    clientWs.on('message', (raw) => {
      if (!liveSession || clientClosed) return;
      try {
        const parsed = JSON.parse(raw.toString()) as { audio?: string; text?: string };
        if (typeof parsed.audio === 'string' && parsed.audio.length > 0 && parsed.audio.length <= 200_000) {
          liveSession.sendRealtimeInput({
            audio: { data: parsed.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (typeof parsed.text === 'string' && parsed.text.trim()) {
          liveSession.sendRealtimeInput({ text: parsed.text.trim().slice(0, 4000) });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    try {
      const connectedSession = await getServerAiV1Beta().live.connect({
        model: 'gemini-3.8-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction,
        },
        callbacks: {
          onopen: () => {
            if (!clientClosed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ ready: true }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(JSON.stringify({ inputTranscript: content.inputTranscription.text }));
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(JSON.stringify({ outputTranscript: content.outputTranscription.text }));
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
            if (content?.turnComplete) {
              clientWs.send(JSON.stringify({ turnComplete: true }));
            }
          },
          onerror: (err: unknown) => {
            if (!clientClosed && clientWs.readyState === WebSocket.OPEN) {
              const formatted = formatGeminiError(err, 'gemini-3.8-live');
              clientWs.send(JSON.stringify({ error: formatted.message }));
            }
          },
          onclose: (event: unknown) => {
            const ev = event as { code?: number; reason?: string } | null;
            if (!clientClosed && clientWs.readyState === WebSocket.OPEN) {
              if (ev?.reason) {
                clientWs.send(JSON.stringify({ error: ev.reason }));
              }
              clientWs.close();
            }
            cleanupConnection();
          },
        },
      });

      if (clientClosed) {
        try {
          connectedSession.close();
        } catch {
          // Ignore close errors
        }
        return;
      }
      liveSession = connectedSession;
    } catch (err) {
      if (!clientClosed && clientWs.readyState === WebSocket.OPEN) {
        const formatted = formatGeminiError(err, 'gemini-3.8-live');
        clientWs.send(JSON.stringify({ error: formatted.message }));
        clientWs.close();
      }
      cleanupConnection();
    }
  });

  if (process.env.NODE_ENV !== 'production' && !options.skipVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!options.skipVite) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return { app, server, wss };
}

export async function startServer() {
  const { server, wss } = await createServerApp();
  const port = Number(process.env.PORT) || 3000;

  const shutdown = (signal: string) => {
    console.log(`[Nimo] Received ${signal}; shutting down cleanly...`);
    wss.clients.forEach((client) => {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        // Ignore
      }
    });
    wss.close(() => {
      server.close(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(port, '0.0.0.0', () => {
    if (!hasConfiguredServerGeminiKey()) {
      console.warn(
        '[Nimo] GEMINI_API_KEY is not configured; server audio TTS/STT and Live Voice endpoints will return a setup error while Firebase AI Logic Hybrid Inference runs via client SDK.'
      );
    }
    console.log(`Nimo server running on http://0.0.0.0:${port}`);
  });
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  startServer().catch((err) => {
    console.error('Failed to start Nimo server:', err);
    process.exit(1);
  });
}
