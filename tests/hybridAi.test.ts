import assert from 'node:assert/strict';
import test from 'node:test';
import { AIError, AIErrorCode, InferenceMode } from 'firebase/ai';
import {
  __resetHybridRuntimeForTests,
  buildHybridRequestContents,
  cancelHybridRequest,
  DEFAULT_CLOUD_MODEL,
  getHybridRuntimeStatus,
  initializeOnDeviceModel,
  isCancelledError,
  isLocalSupportedImageMime,
  mapAiError,
  normalizeInferenceMode,
  refreshHybridCapabilities,
  runOfflineSelfTest,
  shouldUseServerHybridFallback,
  toSdkInferenceMode,
} from '../src/services/hybridAi.ts';

function withMockedGlobals(
  overrides: {
    languageModel?: unknown;
    onLine?: boolean;
  },
  fn: () => Promise<void> | void
): Promise<void> {
  const prevLmDesc = Object.getOwnPropertyDescriptor(globalThis, 'LanguageModel');
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  if ('languageModel' in overrides) {
    Object.defineProperty(globalThis, 'LanguageModel', {
      value: overrides.languageModel,
      configurable: true,
      writable: true,
    });
  }
  if ('onLine' in overrides) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { ...(globalThis.navigator || {}), onLine: overrides.onLine },
      configurable: true,
    });
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevLmDesc) {
        Object.defineProperty(globalThis, 'LanguageModel', prevLmDesc);
      } else if ('languageModel' in overrides) {
        delete (globalThis as Record<string, unknown>).LanguageModel;
      }

      if (prevNavDesc) {
        Object.defineProperty(globalThis, 'navigator', prevNavDesc);
      } else if ('onLine' in overrides) {
        delete (globalThis as Record<string, unknown>).navigator;
      }
      __resetHybridRuntimeForTests();
    });
}

test('toSdkInferenceMode maps Nimo preferences to official firebase/ai InferenceMode enum', () => {
  assert.equal(toSdkInferenceMode('prefer_on_device'), InferenceMode.PREFER_ON_DEVICE);
  assert.equal(toSdkInferenceMode('only_on_device'), InferenceMode.ONLY_ON_DEVICE);
  assert.equal(toSdkInferenceMode('prefer_in_cloud'), InferenceMode.PREFER_IN_CLOUD);
  assert.equal(toSdkInferenceMode('only_in_cloud'), InferenceMode.ONLY_IN_CLOUD);
});

test('normalizeInferenceMode maps legacy modes and defaults safely', () => {
  assert.equal(normalizeInferenceMode('fast'), 'prefer_on_device');
  assert.equal(normalizeInferenceMode('thinking'), 'only_in_cloud');
  assert.equal(normalizeInferenceMode('vision'), 'only_in_cloud');
  assert.equal(normalizeInferenceMode('only_on_device'), 'only_on_device');
  assert.equal(normalizeInferenceMode(undefined), 'prefer_on_device');
});

test('isLocalSupportedImageMime permits only PNG and JPEG for Gemini Nano', () => {
  assert.equal(isLocalSupportedImageMime('image/png'), true);
  assert.equal(isLocalSupportedImageMime('image/JPEG'), true);
  assert.equal(isLocalSupportedImageMime('image/webp'), false);
  assert.equal(isLocalSupportedImageMime('image/gif'), false);
  assert.equal(isLocalSupportedImageMime(undefined), false);
});

test('isCancelledError identifies user cancellations cleanly', () => {
  const err = new Error('Request cancelled.');
  err.name = 'CancelledError';
  assert.equal(isCancelledError(err), true);
  assert.equal(isCancelledError(new Error('Cancelled by user')), true);
  assert.equal(isCancelledError(new Error('Network timeout')), false);
  assert.equal(isCancelledError(null), false);
});

test('buildHybridRequestContents compacts history and folds systemInstruction for local single-turn Nano', () => {
  const longHistory = Array.from({ length: 10 }, (_, idx) => ({
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `Turn ${idx + 1} `.repeat(20),
  }));

  const localBuilt = buildHybridRequestContents({
    prompt: 'Summarize photosynthesis.',
    systemInstruction: 'Be concise and clear.',
    history: longHistory,
    mode: 'only_on_device',
  });

  assert.equal(localBuilt.compactedForLocal, true);
  assert.equal(localBuilt.contents.length, 1);
  assert.equal(localBuilt.contents[0].role, 'user');
  const textPart = localBuilt.contents[0].parts[0] as { text?: string };
  assert.match(textPart.text || '', /Instructions: Be concise and clear\./);
  assert.match(textPart.text || '', /Recent conversation context:/);
  assert.match(textPart.text || '', /Current request:\nSummarize photosynthesis\./);
  // Ensure earlier truncated turns (Turn 1) are not sent to local model
  assert.doesNotMatch(textPart.text || '', /\bTurn 1\b/);

  const cloudBuilt = buildHybridRequestContents({
    prompt: 'Explain closures.',
    systemInstruction: 'Senior mentor.',
    history: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ],
    mode: 'only_in_cloud',
  });
  assert.equal(cloudBuilt.compactedForLocal, false);
  assert.equal(cloudBuilt.contents.length, 3);
  assert.equal((cloudBuilt.contents[0].parts[0] as { text?: string }).text, 'Hi');
});

test('mapAiError handles ONLY_ON_DEVICE unavailability without falsely claiming cloud fallback', () => {
  const err = new AIError(AIErrorCode.UNSUPPORTED, 'LanguageModel unavailable');
  const mapped = mapAiError(err, 'only_on_device', true);
  assert.equal(mapped.retryable, false);
  assert.match(mapped.message, /On-device model is not ready/i);

  const mediaErr = mapAiError(new Error('Unsupported MIME type'), 'only_on_device', true);
  assert.equal(mediaErr.code, 'unsupported_local_media');
  assert.equal(mediaErr.retryable, false);
});

test('mapAiError flags offline cloud failures clearly', () => {
  const mapped = mapAiError(new Error('Failed to fetch'), 'only_in_cloud', false);
  assert.equal(mapped.code, 'offline');
  assert.equal(mapped.retryable, true);
  assert.match(mapped.message, /offline/i);

  const preferCloudOffline = mapAiError(new Error('Failed to fetch'), 'prefer_in_cloud', false);
  assert.equal(preferCloudOffline.code, 'offline');
  assert.equal(preferCloudOffline.retryable, true);
});

test('mapAiError distinguishes API_NOT_ENABLED, 403 App Check, and 429 quota errors', () => {
  const apiDisabled = mapAiError(
    new AIError(AIErrorCode.API_NOT_ENABLED, 'firebaseai.googleapis.com disabled'),
    'prefer_on_device',
    true
  );
  assert.equal(apiDisabled.retryable, false);
  assert.match(apiDisabled.message, /Firebase AI Logic API is not enabled/i);

  const appCheckErr = mapAiError(new Error('403 App Check failed'), 'only_in_cloud', true);
  assert.equal(appCheckErr.code, 'app_check_or_403');
  assert.equal(appCheckErr.retryable, false);

  const debugExchangeErr = mapAiError(
    new Error('POST :exchangeDebugToken 403 (appCheck/fetch-status-error)'),
    'only_in_cloud',
    true
  );
  assert.equal(debugExchangeErr.code, 'app_check_or_403');
  assert.match(debugExchangeErr.message, /Manage debug tokens/i);
  assert.match(debugExchangeErr.message, /1:347676576464:web:7b9ba1314261e8b2b0acd5/);

  const quotaErr = mapAiError(new Error('429 RESOURCE_EXHAUSTED'), 'only_in_cloud', true);
  assert.equal(quotaErr.code, 'quota_429');
  assert.equal(quotaErr.retryable, true);
});

test('shouldUseServerHybridFallback strictly respects only_on_device and offline state', () => {
  const apiErr = new AIError(AIErrorCode.API_NOT_ENABLED, 'firebaseai.googleapis.com disabled');
  assert.equal(shouldUseServerHybridFallback(apiErr, 'only_on_device', true), false);
  assert.equal(shouldUseServerHybridFallback(apiErr, 'prefer_on_device', false), false);
  assert.equal(shouldUseServerHybridFallback(apiErr, 'prefer_on_device', true), true);
  assert.equal(shouldUseServerHybridFallback(new Error('403 App Check'), 'only_in_cloud', true), true);
  assert.equal(shouldUseServerHybridFallback(new Error('initial-throttle'), 'prefer_on_device', true), true);
  assert.equal(shouldUseServerHybridFallback(new Error('Model not found'), 'prefer_in_cloud', true), true);
});

test('initializeOnDeviceModel deduplicates concurrent calls and reports unavailable browser cleanly', async () => {
  let availCalls = 0;
  await withMockedGlobals(
    {
      languageModel: {
        availability: async () => {
          availCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return 'unavailable';
        },
      },
    },
    async () => {
      const [first, second] = await Promise.all([
        initializeOnDeviceModel(),
        initializeOnDeviceModel(),
      ]);
      assert.equal(availCalls, 1);
      assert.equal(first.onDeviceAvailability, 'unavailable');
      assert.equal(second.onDeviceAvailability, 'unavailable');
      assert.equal(first.isInitializing, false);
      assert.match(first.lastError || '', /unavailable/i);
    }
  );
});

test('runOfflineSelfTest reports unsupported browser/hardware and online precondition honestly', async () => {
  await withMockedGlobals({ languageModel: undefined, onLine: true }, async () => {
    const res = await runOfflineSelfTest();
    assert.equal(res.passed, false);
    assert.equal(res.fallbackAttempted, false);
    assert.equal(res.steps[0]?.status, 'blocked');
    assert.match(res.unsupportedReason || '', /LanguageModel|Prompt API/i);
  });

  await withMockedGlobals(
    {
      languageModel: {
        availability: async () => 'available',
      },
      onLine: true,
    },
    async () => {
      const cap = await refreshHybridCapabilities();
      assert.equal(cap.deviceModelReady, true);
      const res = await runOfflineSelfTest();
      assert.equal(res.passed, false);
      assert.equal(res.fallbackAttempted, false);
      assert.equal(res.steps.length, 3);
      assert.equal(res.steps[0]?.status, 'pass');
      assert.equal(res.steps[1]?.status, 'pass');
      assert.equal(res.steps[2]?.status, 'blocked');
      assert.match(res.steps[2]?.detail || '', /navigator\.onLine === true/i);
    }
  );
});

test('cancelHybridRequest returns false when no request is active', () => {
  __resetHybridRuntimeForTests();
  assert.equal(cancelHybridRequest('missing-key'), false);
  assert.equal(cancelHybridRequest(), false);
});

test('hybridAi initializes gracefully with safe defaults when optional env vars are unset', () => {
  __resetHybridRuntimeForTests();
  assert.equal(DEFAULT_CLOUD_MODEL, 'gemini-3.5-flash-lite');
  const status = getHybridRuntimeStatus();
  assert.equal(status.cloudModel, 'gemini-3.5-flash-lite');
  assert.equal(status.appCheckStatus, 'unconfigured-site-key');
  assert.equal(status.lastInferenceSource, null);
  assert.equal(status.lastModelUsed, null);
  assert.equal(status.lastLatencyMs, null);
  assert.equal(status.activeRequests, 0);
});
