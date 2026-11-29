import {
  AIError,
  AIErrorCode,
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  type Content,
  type GenerativeModel,
  type Part,
} from 'firebase/ai';
import firebaseConfig from '../../firebase-applet-config.json';
import { ai, appCheckStatus, getAppCheckError, subscribeAppCheckError } from '../firebase';
import type {
  HybridGenerationResult,
  HybridInferenceSource,
  HybridRuntimeStatus,
  InferenceModePreference,
  OfflineSelfTestResult,
  OfflineSelfTestStep,
  OnDeviceAvailabilityState,
  SdkInferenceSource,
} from '../types';
import { extractAndParseJson, truncateConversationHistory } from '../utils/validation';

interface ChromeLanguageModelGlobal {
  availability?: (options?: unknown) => Promise<string>;
}

const configuredCloudModel =
  typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_HYBRID_CLOUD_MODEL || '').trim()
    : '';

if (typeof window !== 'undefined' && !configuredCloudModel) {
  console.info(
    '[Nimo] Optional VITE_HYBRID_CLOUD_MODEL not set; using default cloud fallback model "gemini-3.5-flash-lite".'
  );
}

export const DEFAULT_CLOUD_MODEL = configuredCloudModel || 'gemini-3.5-flash-lite';
export const LOCAL_SUPPORTED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png']);

export function isLocalSupportedImageMime(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  return LOCAL_SUPPORTED_IMAGE_MIMES.has(mimeType.toLowerCase());
}

export function toSdkInferenceMode(pref: InferenceModePreference): InferenceMode {
  switch (pref) {
    case 'prefer_on_device':
      return InferenceMode.PREFER_ON_DEVICE;
    case 'only_on_device':
      return InferenceMode.ONLY_ON_DEVICE;
    case 'prefer_in_cloud':
      return InferenceMode.PREFER_IN_CLOUD;
    case 'only_in_cloud':
      return InferenceMode.ONLY_IN_CLOUD;
  }
}

export function normalizeInferenceMode(
  mode: string | undefined
): InferenceModePreference {
  if (
    mode === 'prefer_on_device' ||
    mode === 'only_on_device' ||
    mode === 'prefer_in_cloud' ||
    mode === 'only_in_cloud'
  ) {
    return mode;
  }
  if (mode === 'fast') return 'prefer_on_device';
  if (mode === 'thinking' || mode === 'vision') return 'only_in_cloud';
  return 'prefer_on_device';
}

export function isCancelledError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    return (
      err.name === 'CancelledError' ||
      err.message === 'Request cancelled.' ||
      err.message.toLowerCase().includes('cancelled by user')
    );
  }
  return false;
}

export function mapAiError(
  err: unknown,
  mode: InferenceModePreference,
  online: boolean
): { message: string; retryable: boolean; code: string } {
  if (isCancelledError(err)) {
    return {
      message: 'Request cancelled.',
      retryable: true,
      code: 'cancelled',
    };
  }

  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  const code = err instanceof AIError ? err.code : 'unknown';

  if (mode === 'only_on_device') {
    if (lower.includes('unsupported mime') || lower.includes('unsupported image')) {
      return {
        message:
          'On-device Gemini Nano only supports text prompts or PNG/JPEG images. Switch to "Prefer On-Device" or remove the unsupported attachment.',
        retryable: false,
        code: 'unsupported_local_media',
      };
    }
    if (
      lower.includes('unavailable') ||
      lower.includes('not available') ||
      lower.includes('download') ||
      lower.includes('unsupported') ||
      lower.includes('languagemodel') ||
      code === AIErrorCode.UNSUPPORTED ||
      code === AIErrorCode.API_NOT_ENABLED
    ) {
      return {
        message:
          'On-device model is not ready or unsupported in this browser. Click "Initialize On-Device Model" in Hybrid AI Settings (Chrome Desktop 139+ with Prompt API enabled) or switch mode to "Prefer On-Device".',
        retryable: false,
        code,
      };
    }
  }

  if (!online && mode === 'only_in_cloud') {
    return {
      message:
        'You appear to be offline while Cloud Only inference is selected. Reconnect to the internet or switch to "Prefer On-Device" / "On-Device Only".',
      retryable: true,
      code: 'offline',
    };
  }

  if (!online && mode === 'prefer_in_cloud') {
    return {
      message:
        'You are offline and the on-device fallback model is unavailable or not yet initialized. Reconnect to the internet or initialize Gemini Nano while online.',
      retryable: true,
      code: 'offline',
    };
  }

  if (code === AIErrorCode.API_NOT_ENABLED || lower.includes('firebaseai.googleapis.com')) {
    return {
      message:
        'Firebase AI Logic API is not enabled for this Firebase project. Enable the Gemini Developer API / Firebase AI Logic in the Firebase Console.',
      retryable: false,
      code,
    };
  }

  if (
    lower.includes('exchangedebugtoken') ||
    lower.includes('fetch-status-error') ||
    lower.includes('initial-throttle') ||
    lower.includes('app check') ||
    lower.includes('appcheck') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    const capturedAppCheckErr = getAppCheckError();
    if (capturedAppCheckErr) {
      return {
        message: capturedAppCheckErr,
        retryable: false,
        code: 'app_check_or_403',
      };
    }
    const errCode =
      err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : '';
    const detail = [errCode ? `code: ${errCode}` : '', raw ? `message: ${raw}` : '']
      .filter(Boolean)
      .join(' | ');
    const isDebugExchange =
      lower.includes('exchangedebugtoken') ||
      lower.includes('fetch-status-error') ||
      lower.includes('initial-throttle');
    return {
      message: isDebugExchange
        ? `Firebase App Check :exchangeDebugToken returned 403 (${detail}). Check Google Cloud API key restrictions, Firebase App Check API permissions, and Manage debug tokens for web app ${firebaseConfig.appId}.`
        : `Request blocked by Firebase App Check or project permissions (${detail}). Configure VITE_RECAPTCHA_SITE_KEY or register your local App Check debug token under Manage debug tokens for web app ${firebaseConfig.appId} in Firebase Console (and check Google Cloud API key / Firebase App Check API permissions).`,
      retryable: false,
      code: 'app_check_or_403',
    };
  }

  if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')) {
    return {
      message:
        'Rate limit or quota reached on cloud inference. Wait a moment and retry, or use On-Device mode if supported.',
      retryable: true,
      code: 'quota_429',
    };
  }

  if (err instanceof Error && err.name === 'AbortError') {
    return {
      message: 'Inference request timed out. Please try again.',
      retryable: true,
      code: 'timeout',
    };
  }

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
    return {
      message: 'Inference request timed out. Please try again.',
      retryable: true,
      code: 'timeout',
    };
  }

  return {
    message: raw || 'Hybrid AI generation failed.',
    retryable: true,
    code,
  };
}

export function shouldUseServerHybridFallback(
  err: unknown,
  mode: InferenceModePreference,
  online: boolean
): boolean {
  if (mode === 'only_on_device' || !online) return false;
  if (isCancelledError(err)) return false;
  if (err instanceof Error && err.name === 'AbortError') return false;

  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  const code = err instanceof AIError ? err.code : '';

  return (
    code === AIErrorCode.API_NOT_ENABLED ||
    lower.includes('firebaseai.googleapis.com') ||
    lower.includes('api_not_enabled') ||
    lower.includes('has not been used in project') ||
    lower.includes('app check') ||
    lower.includes('appcheck') ||
    lower.includes('exchangedebugtoken') ||
    lower.includes('fetch-status-error') ||
    lower.includes('initial-throttle') ||
    lower.includes('throttled') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied') ||
    lower.includes('not_found') ||
    lower.includes('not found') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('404')
  );
}

/**
 * Builds compact single-turn contents for on-device Gemini Nano execution (avoiding
 * verbose multi-turn payloads and ensuring system instructions are respected since
 * ChromeAdapterImpl only forwards `request.contents`), or structured multi-turn
 * contents for cloud inference.
 */
export function buildHybridRequestContents(options: {
  prompt: string;
  systemInstruction?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode: InferenceModePreference;
  image?: { base64: string; mimeType: string };
  preferCompactLocal?: boolean;
}): { contents: Content[]; compactedForLocal: boolean } {
  const {
    prompt,
    systemInstruction,
    history = [],
    mode,
    image,
    preferCompactLocal = false,
  } = options;
  const trimmedPrompt = prompt.trim() || 'Analyze this attached image.';
  const cleanSystem = (systemInstruction || '').trim();

  const shouldCompact =
    mode === 'only_on_device' || (preferCompactLocal && mode === 'prefer_on_device');

  if (shouldCompact) {
    const compactSystem = cleanSystem ? cleanSystem.slice(0, 420) : '';
    const recentTurns = truncateConversationHistory(history, 4, 1400);
    const contextLines = recentTurns.map((m) => {
      const label = m.role === 'assistant' ? 'Nimo' : 'User';
      const cleaned = m.content.replace(/\s+/g, ' ').trim().slice(0, 320);
      return `${label}: ${cleaned}`;
    });

    const singleTurnSections: string[] = [];
    if (compactSystem) {
      singleTurnSections.push(`Instructions: ${compactSystem}`);
    }
    if (contextLines.length > 0) {
      singleTurnSections.push(`Recent conversation context:\n${contextLines.join('\n')}`);
    }
    singleTurnSections.push(`Current request:\n${trimmedPrompt}`);

    const parts: Part[] = [];
    if (image) {
      parts.push({
        type: 'inlineData',
        inlineData: {
          mimeType: image.mimeType,
          data: image.base64,
        },
      } as Part);
    }
    parts.push({
      type: 'text',
      text: singleTurnSections.join('\n\n'),
    } as Part);

    return {
      contents: [{ role: 'user', parts }],
      compactedForLocal: true,
    };
  }

  const safeHistory = truncateConversationHistory(history, 10, 8000);
  const contents: Content[] = [
    ...safeHistory.map((m, idx) => ({
      role: (m.role === 'assistant' ? 'model' : 'user') as 'model' | 'user',
      parts: [
        {
          type: 'text' as const,
          text:
            idx === 0 && cleanSystem && mode !== 'only_in_cloud'
              ? `${cleanSystem}\n\n${m.content}`
              : m.content,
        },
      ] as Part[],
    })),
    {
      role: 'user' as const,
      parts: [
        ...(image
          ? [
              {
                type: 'inlineData' as const,
                inlineData: {
                  mimeType: image.mimeType,
                  data: image.base64,
                },
              } as Part,
            ]
          : []),
        {
          type: 'text' as const,
          text:
            cleanSystem && safeHistory.length === 0 && mode !== 'only_in_cloud'
              ? `${cleanSystem}\n\nUser request:\n${trimmedPrompt}`
              : trimmedPrompt,
        } as Part,
      ],
    },
  ];

  return {
    contents,
    compactedForLocal: false,
  };
}

let runtimeStatus: HybridRuntimeStatus = {
  browserSupported: false,
  onDeviceAvailability: 'unsupported',
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  downloadProgress: null,
  isDownloading: false,
  isInitializing: false,
  deviceModelReady: false,
  appCheckStatus,
  appCheckError: getAppCheckError(),
  cloudModel: DEFAULT_CLOUD_MODEL,
  lastInferenceSource: null,
  lastModelUsed: null,
  lastLatencyMs: null,
  lastGenerationWasColdStart: null,
  initDurationMs: null,
  readyDurationMs: null,
  coldStartMs: null,
  warmStartMs: null,
  activeRequests: 0,
  activeInferenceMode: null,
  lastError: null,
};

const listeners = new Set<(status: HybridRuntimeStatus) => void>();

function notifyListeners() {
  const snapshot = { ...runtimeStatus };
  listeners.forEach((cb) => cb(snapshot));
}

export function getHybridRuntimeStatus(): HybridRuntimeStatus {
  return { ...runtimeStatus };
}

export function subscribeHybridRuntimeStatus(
  cb: (status: HybridRuntimeStatus) => void
): () => void {
  listeners.add(cb);
  cb({ ...runtimeStatus });
  return () => {
    listeners.delete(cb);
  };
}

export async function refreshHybridCapabilities(): Promise<HybridRuntimeStatus> {
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const lm = (globalThis as unknown as { LanguageModel?: ChromeLanguageModelGlobal })
    .LanguageModel;

  let browserSupported = false;
  let onDeviceAvailability: OnDeviceAvailabilityState = 'unsupported';
  let deviceModelReady = runtimeStatus.deviceModelReady;

  if (lm && typeof lm.availability === 'function') {
    browserSupported = true;
    try {
      const avail = await lm.availability({
        expectedInputs: [{ type: 'text' }],
        expectedOutputs: [{ type: 'text' }],
      });
      if (
        avail === 'available' ||
        avail === 'downloadable' ||
        avail === 'downloading' ||
        avail === 'unavailable'
      ) {
        onDeviceAvailability = avail;
        if (avail === 'available') {
          deviceModelReady = true;
        } else if (avail === 'unavailable') {
          deviceModelReady = false;
        }
      } else {
        onDeviceAvailability = 'unavailable';
        deviceModelReady = false;
      }
    } catch {
      onDeviceAvailability = 'unavailable';
      deviceModelReady = false;
    }
  } else {
    deviceModelReady = false;
  }

  runtimeStatus = {
    ...runtimeStatus,
    browserSupported,
    onDeviceAvailability,
    online,
    deviceModelReady,
    appCheckStatus,
  };
  notifyListeners();
  return getHybridRuntimeStatus();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    runtimeStatus = { ...runtimeStatus, online: true };
    notifyListeners();
  });
  window.addEventListener('offline', () => {
    runtimeStatus = { ...runtimeStatus, online: false };
    notifyListeners();
  });
  subscribeAppCheckError((appCheckError) => {
    runtimeStatus = { ...runtimeStatus, appCheckError };
    notifyListeners();
  });
  void refreshHybridCapabilities();
}

// Cached GenerativeModel instances so ChromeAdapterImpl retains its local session
// across calls rather than creating/evicting adapters on every prompt.
const modelCache = new Map<string, GenerativeModel>();
const MAX_CACHED_MODELS = 20;

function getCachedGenerativeModel(params: {
  sdkMode: InferenceMode;
  hasImage: boolean;
  systemInstruction?: string;
  temperature?: number;
  timeoutMs: number;
}): GenerativeModel {
  const { sdkMode, hasImage, systemInstruction, temperature, timeoutMs } = params;
  const useCloudSystemInstruction =
    sdkMode === InferenceMode.ONLY_IN_CLOUD || sdkMode === InferenceMode.PREFER_IN_CLOUD;
  const key = [
    sdkMode,
    hasImage ? 'img' : 'txt',
    DEFAULT_CLOUD_MODEL,
    temperature ?? 'def',
    useCloudSystemInstruction ? (systemInstruction || '').slice(0, 120) : 'inline-sys',
  ].join('|');

  const existing = modelCache.get(key);
  if (existing) {
    return existing;
  }

  const model = getGenerativeModel(
    ai,
    {
      mode: sdkMode,
      onDeviceParams: {
        createOptions: {
          expectedInputs: hasImage
            ? [{ type: 'text' }, { type: 'image' }]
            : [{ type: 'text' }],
          expectedOutputs: [{ type: 'text' }],
        },
      },
      inCloudParams: {
        model: DEFAULT_CLOUD_MODEL,
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(temperature !== undefined
          ? { generationConfig: { temperature } }
          : {}),
      },
    },
    { timeout: timeoutMs }
  );

  if (modelCache.size >= MAX_CACHED_MODELS) {
    const firstKey = modelCache.keys().next().value;
    if (firstKey) modelCache.delete(firstKey);
  }
  modelCache.set(key, model);
  return model;
}

// Single-flight lock preventing concurrent model initializations or conflicting downloads.
let initInFlightPromise: Promise<HybridRuntimeStatus> | null = null;

/**
 * Must be called from a user gesture (e.g. button click) because Chrome Prompt API
 * requires user activation when downloading the on-device Gemini Nano model.
 * Concurrency-protected with a single-flight lock so repeated clicks share one run.
 */
export async function initializeOnDeviceModel(): Promise<HybridRuntimeStatus> {
  if (initInFlightPromise) {
    return initInFlightPromise;
  }

  initInFlightPromise = (async () => {
    const initStartedAt = performance.now();
    const current = await refreshHybridCapabilities();
    if (!current.browserSupported || current.onDeviceAvailability === 'unavailable') {
      runtimeStatus = {
        ...runtimeStatus,
        isInitializing: false,
        isDownloading: false,
        lastError:
          'Chrome built-in Prompt API (LanguageModel) is unavailable in this browser/device.',
      };
      notifyListeners();
      return getHybridRuntimeStatus();
    }

    const needsDownload =
      current.onDeviceAvailability === 'downloadable' ||
      current.onDeviceAvailability === 'downloading';

    runtimeStatus = {
      ...runtimeStatus,
      isInitializing: true,
      isDownloading: needsDownload,
      downloadProgress: needsDownload ? 0 : 100,
      lastError: null,
    };
    notifyListeners();

    try {
      const model = getCachedGenerativeModel({
        sdkMode: InferenceMode.PREFER_ON_DEVICE,
        hasImage: false,
        timeoutMs: 120000,
      });

      await model.initializeDeviceModel((progressValue) => {
        const pct = Math.max(0, Math.min(100, Math.round(progressValue * 100)));
        runtimeStatus = {
          ...runtimeStatus,
          onDeviceAvailability: pct < 100 ? 'downloading' : 'available',
          isDownloading: pct < 100,
          isInitializing: true,
          downloadProgress: pct,
        };
        notifyListeners();
      });

      const elapsedMs = Math.max(1, Math.round(performance.now() - initStartedAt));
      runtimeStatus = {
        ...runtimeStatus,
        isInitializing: false,
        isDownloading: false,
        downloadProgress: 100,
        deviceModelReady: true,
        onDeviceAvailability: 'available',
        initDurationMs: elapsedMs,
        readyDurationMs: elapsedMs,
        lastError: null,
      };
    } catch (err) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - initStartedAt));
      runtimeStatus = {
        ...runtimeStatus,
        isInitializing: false,
        isDownloading: false,
        initDurationMs: elapsedMs,
        lastError:
          err instanceof Error
            ? err.message
            : 'Failed to initialize Chrome on-device model.',
      };
    }

    notifyListeners();
    return getHybridRuntimeStatus();
  })().finally(() => {
    initInFlightPromise = null;
  });

  return initInFlightPromise;
}

const inFlightRequests = new Map<string, AbortController>();
const userCancelledControllers = new WeakSet<AbortController>();
let hasCompletedOnDeviceGeneration = false;
let localExecutionQueue: Promise<unknown> = Promise.resolve();

function enqueueLocalExecution<T>(
  signal: AbortSignal,
  task: () => Promise<T>
): Promise<T> {
  const run = async (): Promise<T> => {
    if (signal.aborted) {
      const cancelErr = new Error('Request cancelled.');
      cancelErr.name = 'CancelledError';
      throw cancelErr;
    }
    return task();
  };
  const next = localExecutionQueue.then(run, run);
  localExecutionQueue = next.catch(() => {});
  return next;
}

export function cancelHybridRequest(requestKey?: string): boolean {
  if (requestKey) {
    const controller = inFlightRequests.get(requestKey);
    if (!controller) return false;
    userCancelledControllers.add(controller);
    controller.abort();
    inFlightRequests.delete(requestKey);
    return true;
  }

  let cancelledAny = false;
  inFlightRequests.forEach((controller, key) => {
    userCancelledControllers.add(controller);
    controller.abort();
    inFlightRequests.delete(key);
    cancelledAny = true;
  });
  return cancelledAny;
}

export function __resetHybridRuntimeForTests() {
  modelCache.clear();
  initInFlightPromise = null;
  hasCompletedOnDeviceGeneration = false;
  localExecutionQueue = Promise.resolve();
  inFlightRequests.forEach((c) => c.abort());
  inFlightRequests.clear();
  runtimeStatus = {
    browserSupported: false,
    onDeviceAvailability: 'unsupported',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    downloadProgress: null,
    isDownloading: false,
    isInitializing: false,
    deviceModelReady: false,
    appCheckStatus,
    appCheckError: getAppCheckError(),
    cloudModel: DEFAULT_CLOUD_MODEL,
    lastInferenceSource: null,
    lastModelUsed: null,
    lastLatencyMs: null,
    lastGenerationWasColdStart: null,
    initDurationMs: null,
    readyDurationMs: null,
    coldStartMs: null,
    warmStartMs: null,
    activeRequests: 0,
    activeInferenceMode: null,
    lastError: null,
  };
  notifyListeners();
}

export interface GenerateHybridTextOptions {
  prompt: string;
  systemInstruction?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode?: InferenceModePreference;
  temperature?: number;
  image?: { base64: string; mimeType: string };
  jsonMode?: boolean;
  requestKey?: string;
  timeoutMs?: number;
}

export async function generateHybridText(
  options: GenerateHybridTextOptions
): Promise<HybridGenerationResult> {
  const {
    prompt,
    systemInstruction,
    history = [],
    mode = 'prefer_on_device',
    temperature,
    image,
    jsonMode = false,
    requestKey,
    timeoutMs = 45000,
  } = options;

  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt && !image) {
    throw new Error('Prompt or image input is required.');
  }

  if (image && mode === 'only_on_device' && !isLocalSupportedImageMime(image.mimeType)) {
    throw new Error(
      'On-device Gemini Nano only supports text prompts or PNG/JPEG images. Switch to "Prefer On-Device" or remove the unsupported attachment.'
    );
  }

  if (requestKey && inFlightRequests.has(requestKey)) {
    const prev = inFlightRequests.get(requestKey);
    if (prev) {
      userCancelledControllers.add(prev);
      prev.abort();
    }
    inFlightRequests.delete(requestKey);
  }

  const controller = new AbortController();
  if (requestKey) {
    inFlightRequests.set(requestKey, controller);
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const sdkMode = toSdkInferenceMode(mode);
  const startedAt = performance.now();

  runtimeStatus = {
    ...runtimeStatus,
    online,
    activeRequests: runtimeStatus.activeRequests + 1,
    activeInferenceMode: mode,
  };
  notifyListeners();

  const shouldSerializeLocal =
    mode === 'only_on_device' ||
    (mode === 'prefer_on_device' &&
      runtimeStatus.deviceModelReady &&
      (!image || isLocalSupportedImageMime(image.mimeType)));

  try {
    const model = getCachedGenerativeModel({
      sdkMode,
      hasImage: Boolean(image),
      systemInstruction,
      temperature,
      timeoutMs,
    });

    const { contents } = buildHybridRequestContents({
      prompt: trimmedPrompt,
      systemInstruction,
      history,
      mode,
      image,
      preferCompactLocal: runtimeStatus.deviceModelReady,
    });

    const invokeSdk = () =>
      model.generateContent({ contents }, { signal: controller.signal });

    const result = shouldSerializeLocal
      ? await enqueueLocalExecution(controller.signal, invokeSdk)
      : await invokeSdk();

    if (userCancelledControllers.has(controller)) {
      const cancelErr = new Error('Request cancelled.');
      cancelErr.name = 'CancelledError';
      throw cancelErr;
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const responseText = result.response.text();
    const rawSource = result.response.inferenceSource;
    const inferenceSource: HybridInferenceSource =
      rawSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';
    const sdkInferenceSource: SdkInferenceSource =
      rawSource === InferenceSource.ON_DEVICE ? 'ON_DEVICE' : 'IN_CLOUD';

    let coldStart: boolean | undefined;
    if (inferenceSource === 'on_device') {
      coldStart = !hasCompletedOnDeviceGeneration;
      hasCompletedOnDeviceGeneration = true;
      runtimeStatus = {
        ...runtimeStatus,
        deviceModelReady: true,
        onDeviceAvailability: 'available',
        lastGenerationWasColdStart: coldStart,
        coldStartMs: coldStart ? latencyMs : runtimeStatus.coldStartMs,
        warmStartMs: !coldStart ? latencyMs : runtimeStatus.warmStartMs,
      };
    } else {
      runtimeStatus = {
        ...runtimeStatus,
        lastGenerationWasColdStart: false,
      };
    }

    const modelUsed =
      inferenceSource === 'on_device'
        ? 'gemini-nano (on-device)'
        : DEFAULT_CLOUD_MODEL;

    runtimeStatus = {
      ...runtimeStatus,
      lastInferenceSource: sdkInferenceSource,
      lastModelUsed: modelUsed,
      lastLatencyMs: latencyMs,
      lastError: null,
    };
    notifyListeners();

    return {
      text: responseText,
      inferenceSource,
      sdkInferenceSource,
      modelUsed,
      latencyMs,
      modeUsed: mode,
      ...(coldStart !== undefined ? { coldStart } : {}),
    };
  } catch (err) {
    if (userCancelledControllers.has(controller) || isCancelledError(err)) {
      const cancelErr = new Error('Request cancelled.');
      cancelErr.name = 'CancelledError';
      throw cancelErr;
    }

    if (
      mode !== 'only_on_device' &&
      typeof window !== 'undefined' &&
      shouldUseServerHybridFallback(err, mode, online)
    ) {
      let fallbackErrorMessage: string | null = null;
      try {
        const res = await fetch('/api/hybrid/fallback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            prompt: trimmedPrompt,
            systemInstruction,
            history: truncateConversationHistory(history, 10, 8000),
            temperature,
            image,
            jsonMode,
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          text?: string;
          modelUsed?: string;
          message?: string;
          error?: string;
        };
        if (res.ok && typeof payload.text === 'string') {
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          const modelUsed = `${payload.modelUsed || 'gemini-3.1-flash-lite'} (server fallback)`;
          runtimeStatus = {
            ...runtimeStatus,
            lastInferenceSource: 'IN_CLOUD',
            lastModelUsed: modelUsed,
            lastLatencyMs: latencyMs,
            lastGenerationWasColdStart: false,
            lastError: null,
          };
          notifyListeners();
          return {
            text: payload.text,
            inferenceSource: 'in_cloud',
            sdkInferenceSource: 'IN_CLOUD',
            modelUsed,
            latencyMs,
            modeUsed: mode,
          };
        }
        if (payload.message || payload.error) {
          fallbackErrorMessage = payload.message || payload.error || null;
        }
      } catch (fallbackErr) {
        if (userCancelledControllers.has(controller)) {
          const cancelErr = new Error('Request cancelled.');
          cancelErr.name = 'CancelledError';
          throw cancelErr;
        }
        if (fallbackErr instanceof Error && fallbackErr.name === 'AbortError') {
          throw new Error('Inference request timed out. Please try again.');
        }
      }

      if (fallbackErrorMessage) {
        runtimeStatus = { ...runtimeStatus, lastError: fallbackErrorMessage };
        notifyListeners();
        throw new Error(fallbackErrorMessage);
      }
    }

    const mapped = mapAiError(err, mode, online);
    runtimeStatus = { ...runtimeStatus, lastError: mapped.message };
    notifyListeners();
    throw new Error(mapped.message);
  } finally {
    clearTimeout(timer);
    if (requestKey && inFlightRequests.get(requestKey) === controller) {
      inFlightRequests.delete(requestKey);
    }
    const remaining = Math.max(0, runtimeStatus.activeRequests - 1);
    runtimeStatus = {
      ...runtimeStatus,
      activeRequests: remaining,
      activeInferenceMode: remaining === 0 ? null : runtimeStatus.activeInferenceMode,
    };
    notifyListeners();
  }
}

export async function generateHybridJson<T>(
  options: GenerateHybridTextOptions & { validator?: (raw: unknown) => T }
): Promise<{ data: T; meta: Omit<HybridGenerationResult, 'text'> }> {
  const { validator, ...rest } = options;
  const result = await generateHybridText({
    ...rest,
    jsonMode: true,
    temperature: rest.temperature ?? 0.3,
  });

  const parsed = extractAndParseJson<unknown>(result.text);
  const data = validator ? validator(parsed) : (parsed as T);
  return {
    data,
    meta: {
      inferenceSource: result.inferenceSource,
      sdkInferenceSource: result.sdkInferenceSource,
      modelUsed: result.modelUsed,
      latencyMs: result.latencyMs,
      modeUsed: result.modeUsed,
      ...(result.coldStart !== undefined ? { coldStart: result.coldStart } : {}),
    },
  };
}

/**
 * Executes the actionable 7-step Offline Verification Test:
 * 1. Confirms Chrome Prompt API availability (or reports hardware/browser incompatibility).
 * 2. Confirms local model readiness (`deviceModelReady === true`).
 * 3. Verifies actual offline state (`navigator.onLine === false`) — never fakes offline mode.
 * 4. Dispatches a fresh uncached nonce prompt in `only_on_device` mode.
 * 5. Confirms generation succeeds.
 * 6. Confirms returned `sdkInferenceSource === 'ON_DEVICE'`.
 * 7. Confirms zero cloud fallback was attempted.
 */
export async function runOfflineSelfTest(
  customTopic?: string
): Promise<OfflineSelfTestResult> {
  const steps: OfflineSelfTestStep[] = [];
  const cap = await refreshHybridCapabilities();

  if (!cap.browserSupported || cap.onDeviceAvailability === 'unavailable') {
    const reason = !cap.browserSupported
      ? 'This browser does not expose Chrome built-in LanguageModel / Prompt API.'
      : 'Chrome Prompt API reported "unavailable" on this device/profile.';
    steps.push({
      step: 1,
      label: 'Check Gemini Nano availability',
      status: 'blocked',
      detail: reason,
    });
    return {
      passed: false,
      unsupportedReason: reason,
      sdkInferenceSource: null,
      fallbackAttempted: false,
      promptLatencyMs: null,
      responsePreview: '',
      steps,
    };
  }

  steps.push({
    step: 1,
    label: 'Check Gemini Nano availability',
    status: 'pass',
    detail: `Browser Prompt API detected (availability: ${cap.onDeviceAvailability}).`,
  });

  if (!cap.deviceModelReady && cap.onDeviceAvailability !== 'available') {
    const reason =
      'Local model is not ready yet. Click "Initialize On-Device Model" while online first.';
    steps.push({
      step: 2,
      label: 'Verify model readiness',
      status: 'fail',
      detail: reason,
    });
    return {
      passed: false,
      sdkInferenceSource: null,
      fallbackAttempted: false,
      promptLatencyMs: null,
      responsePreview: '',
      steps,
    };
  }

  steps.push({
    step: 2,
    label: 'Verify model readiness',
    status: 'pass',
    detail: `Gemini Nano ready on device${cap.readyDurationMs ? ` (init ${cap.readyDurationMs} ms)` : ''}.`,
  });

  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (isOnline) {
    steps.push({
      step: 3,
      label: 'Verify disconnected network state',
      status: 'blocked',
      detail:
        'Browser reports online (navigator.onLine === true). Disconnect Wi-Fi/Ethernet or enable DevTools Network -> Offline, then run this test again.',
    });
    return {
      passed: false,
      sdkInferenceSource: null,
      fallbackAttempted: false,
      promptLatencyMs: null,
      responsePreview: '',
      steps,
    };
  }

  steps.push({
    step: 3,
    label: 'Verify disconnected network state',
    status: 'pass',
    detail: 'Confirmed navigator.onLine === false.',
  });

  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const prompt = customTopic?.trim()
    ? `Offline verification [${nonce}]: ${customTopic.trim()}`
    : `Offline verification [${nonce}]: In one short sentence, explain why offline on-device inference helps privacy.`;

  steps.push({
    step: 4,
    label: 'Send fresh uncached prompt in ONLY_ON_DEVICE mode',
    status: 'pass',
    detail: `Dispatched unique prompt with nonce "${nonce}".`,
  });

  try {
    const res = await generateHybridText({
      prompt,
      mode: 'only_on_device',
      systemInstruction: 'Respond clearly in 1-2 sentences.',
      requestKey: 'offline-self-test',
      timeoutMs: 45000,
    });

    const isOnDevice = res.sdkInferenceSource === 'ON_DEVICE';
    steps.push({
      step: 5,
      label: 'Confirm request succeeded offline',
      status: res.text.trim().length > 0 ? 'pass' : 'fail',
      detail:
        res.text.trim().length > 0
          ? `Received ${res.text.trim().length} characters in ${res.latencyMs} ms.`
          : 'Response was empty.',
    });
    steps.push({
      step: 6,
      label: 'Verify SDK inference source is ON_DEVICE',
      status: isOnDevice ? 'pass' : 'fail',
      detail: `Returned sdkInferenceSource: ${res.sdkInferenceSource} (${res.modelUsed}).`,
    });
    steps.push({
      step: 7,
      label: 'Confirm zero cloud fallback attempted',
      status: isOnDevice ? 'pass' : 'fail',
      detail: 'Strict ONLY_ON_DEVICE enforced; no network or /api/hybrid/fallback request occurred.',
    });

    return {
      passed: isOnDevice && res.text.trim().length > 0,
      sdkInferenceSource: res.sdkInferenceSource,
      fallbackAttempted: false,
      promptLatencyMs: res.latencyMs,
      responsePreview: res.text.trim().slice(0, 300),
      steps,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    steps.push({
      step: 5,
      label: 'Confirm request succeeded offline',
      status: 'fail',
      detail: msg,
    });
    steps.push({
      step: 6,
      label: 'Verify SDK inference source is ON_DEVICE',
      status: 'fail',
      detail: 'No response generated.',
    });
    steps.push({
      step: 7,
      label: 'Confirm zero cloud fallback attempted',
      status: 'pass',
      detail: 'No cloud fallback was attempted after local failure (strict offline invariant held).',
    });
    return {
      passed: false,
      sdkInferenceSource: null,
      fallbackAttempted: false,
      promptLatencyMs: null,
      responsePreview: '',
      steps,
    };
  }
}
