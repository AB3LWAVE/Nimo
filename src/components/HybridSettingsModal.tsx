import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  Cpu,
  Download,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import {
  cancelHybridRequest,
  initializeOnDeviceModel,
  refreshHybridCapabilities,
  runOfflineSelfTest,
} from '../services/hybridAi';
import type {
  HybridRuntimeStatus,
  InferenceModePreference,
  OfflineSelfTestResult,
} from '../types';

interface HybridSettingsModalProps {
  open: boolean;
  onClose: () => void;
  status: HybridRuntimeStatus;
  mode: InferenceModePreference;
  onModeChange: (mode: InferenceModePreference) => void;
}

const MODE_OPTIONS: Array<{
  id: InferenceModePreference;
  label: string;
  summary: string;
}> = [
  {
    id: 'prefer_on_device',
    label: 'Prefer On-Device',
    summary:
      'Runs locally via Chrome Prompt API (Gemini Nano) when ready, with automatic Firebase AI Logic Cloud fallback.',
  },
  {
    id: 'only_on_device',
    label: 'On-Device Only',
    summary:
      'Strictly local Chrome on-device inference. Never sends prompts to the cloud; works offline once Nano is ready.',
  },
  {
    id: 'prefer_in_cloud',
    label: 'Prefer Cloud',
    summary:
      'Uses Firebase AI Logic Cloud model first without unnecessary Nano initialization, falling back to on-device if ready.',
  },
  {
    id: 'only_in_cloud',
    label: 'Cloud Only',
    summary:
      'Strictly routes inference through Firebase AI Logic Cloud backend (best for multimodal images or long contexts).',
  },
];

export function HybridSettingsModal({
  open,
  onClose,
  status,
  mode,
  onModeChange,
}: HybridSettingsModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [offlineTestRunning, setOfflineTestRunning] = useState(false);
  const [offlineTestResult, setOfflineTestResult] = useState<OfflineSelfTestResult | null>(
    null
  );

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const nanoStatusLabel = status.isDownloading
    ? `Gemini Nano downloading (${status.downloadProgress ?? 0}%)`
    : status.isInitializing
      ? 'Gemini Nano initializing...'
      : status.deviceModelReady
        ? 'Gemini Nano ready (on-device)'
        : status.onDeviceAvailability === 'downloadable'
          ? 'Gemini Nano available (not yet downloaded)'
          : status.onDeviceAvailability === 'downloading'
            ? 'Gemini Nano downloading in browser...'
            : status.onDeviceAvailability === 'unavailable'
              ? 'Offline inference unavailable on this device'
              : 'Offline inference unsupported (lacks Chrome Prompt API)';

  const appCheckLabel: Record<HybridRuntimeStatus['appCheckStatus'], string> = {
    'active-recaptcha-v3': 'Active (reCAPTCHA v3)',
    'active-recaptcha-enterprise': 'Active (reCAPTCHA Enterprise)',
    'unconfigured-site-key':
      'Not configured (optional; set VITE_RECAPTCHA_SITE_KEY or VITE_RECAPTCHA_ENTERPRISE_KEY)',
    error: 'Initialization error (check console)',
  };

  const handleRunOfflineTest = async () => {
    setOfflineTestRunning(true);
    try {
      const res = await runOfflineSelfTest();
      setOfflineTestResult(res);
    } finally {
      setOfflineTestRunning(false);
    }
  };

  const executionStatusText =
    status.activeRequests > 0
      ? status.deviceModelReady &&
        (mode === 'only_on_device' || mode === 'prefer_on_device')
        ? 'On-device inference active'
        : 'Cloud inference active'
      : status.lastInferenceSource === 'ON_DEVICE'
        ? `Last run: ON_DEVICE · ${status.lastModelUsed ?? 'gemini-nano'}${
            typeof status.lastLatencyMs === 'number' ? ` · ${status.lastLatencyMs} ms` : ''
          }`
        : status.lastInferenceSource === 'IN_CLOUD'
          ? `Last run: IN_CLOUD · ${status.lastModelUsed ?? status.cloudModel}${
              typeof status.lastLatencyMs === 'number' ? ` · ${status.lastLatencyMs} ms` : ''
            }`
          : 'No inference run yet';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hybrid-settings-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div>
            <h2
              id="hybrid-settings-title"
              className="text-base font-semibold font-display text-slate-900 dark:text-white"
            >
              Firebase AI Logic Hybrid Runtime
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Control on-device vs cloud execution, inspect App Check, and verify offline Gemini Nano inference.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Hybrid Runtime settings"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto scroll-smooth">
          {/* Runtime Telemetry Grid */}
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-1">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Cpu className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Gemini Nano Status</span>
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                {nanoStatusLabel}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-1">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Cloud className="w-3.5 h-3.5 text-orange-600 dark:text-amber-400" />
                <span>Cloud Fallback Model</span>
              </div>
              <p className="text-sm font-mono font-medium text-slate-900 dark:text-white">
                {status.cloudModel}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-1">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                {status.online ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                )}
                <span>Network Status</span>
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                {status.online
                  ? 'Online'
                  : status.deviceModelReady
                    ? 'Offline — Local Gemini Nano Ready'
                    : 'Offline — Cloud & Local AI Unavailable'}
              </p>
            </div>

            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-1">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-3.5 h-3.5 text-orange-600 dark:text-amber-400" />
                <span>Firebase App Check</span>
              </div>
              <p className="text-xs font-medium text-slate-900 dark:text-white">
                {appCheckLabel[status.appCheckStatus]}
              </p>
              {status.appCheckError && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug pt-1">
                  {status.appCheckError}
                </p>
              )}
            </div>

            <div className="sm:col-span-2 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  SDK Execution Source
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono font-medium text-slate-900 dark:text-white">
                    {executionStatusText}
                  </span>
                  {status.activeRequests > 0 && (
                    <button
                      type="button"
                      onClick={() => cancelHybridRequest()}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <Square className="w-3 h-3" />
                      Cancel
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px]">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    Model Init
                  </span>
                  <span className="font-mono font-medium text-slate-900 dark:text-white">
                    {typeof status.initDurationMs === 'number'
                      ? `${status.initDurationMs} ms`
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Ready Time</span>
                  <div className="font-mono font-medium text-slate-900 dark:text-white">
                    {typeof status.readyDurationMs === 'number'
                      ? `${status.readyDurationMs} ms`
                      : '—'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Nano Cold Start</span>
                  <div className="font-mono font-medium text-slate-900 dark:text-white">
                    {typeof status.coldStartMs === 'number' ? `${status.coldStartMs} ms` : '—'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Nano Warm Start</span>
                  <div className="font-mono font-medium text-slate-900 dark:text-white">
                    {typeof status.warmStartMs === 'number' ? `${status.warmStartMs} ms` : '—'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* On-Device Initialization Controls */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  On-Device Model Preparation
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Chrome Prompt API requires an explicit button click to initialize or download Gemini Nano (~1.5 GB one-time browser download).
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void refreshHybridCapabilities()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Recheck
                </button>
                <button
                  type="button"
                  onClick={() => void initializeOnDeviceModel()}
                  disabled={status.isDownloading || status.isInitializing || !status.browserSupported}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-40 text-white whitespace-nowrap"
                >
                  {status.isInitializing || status.isDownloading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : status.deviceModelReady ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {status.isDownloading
                    ? `Downloading ${status.downloadProgress ?? 0}%`
                    : status.isInitializing
                      ? 'Initializing...'
                      : status.deviceModelReady
                        ? 'On-Device Ready'
                        : 'Initialize On-Device Model'}
                </button>
              </div>
            </div>

            {status.downloadProgress !== null && (
              <div className="space-y-1">
                <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-150"
                    style={{ width: `${status.downloadProgress}%` }}
                  />
                </div>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Download / initialization progress: {status.downloadProgress}%
                </p>
              </div>
            )}

            {status.lastError && (
              <p className="text-xs text-amber-700 dark:text-amber-300">{status.lastError}</p>
            )}
          </div>

          {/* Inference Mode Selector */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Inference Routing Mode
            </h3>
            <div className="grid sm:grid-cols-2 gap-2.5">
              {MODE_OPTIONS.map((opt) => {
                const selected = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onModeChange(opt.id)}
                    className={`text-left p-3.5 rounded-xl border transition-colors ${
                      selected
                        ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/35'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {opt.label}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                      {opt.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actionable 7-Step Offline Verification Test */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Offline Verification Procedure (7 Steps)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  1) Initialize model online, 2) Wait for ready, 3) Disconnect internet, 4–7) Send a fresh uncached prompt in On-Device Only mode and verify SDK source is ON_DEVICE.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunOfflineTest()}
                disabled={offlineTestRunning}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                {offlineTestRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-orange-600 dark:text-amber-400" />
                )}
                Run Offline Verification Test
              </button>
            </div>

            {offlineTestResult && (
              <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span
                    className={`font-semibold ${
                      offlineTestResult.passed
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : offlineTestResult.unsupportedReason
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {offlineTestResult.passed
                      ? `PASSED · SDK Source: ${offlineTestResult.sdkInferenceSource} · ${offlineTestResult.promptLatencyMs} ms · Cloud Fallback: False`
                      : offlineTestResult.unsupportedReason
                        ? `HARDWARE / BROWSER UNSUPPORTED: ${offlineTestResult.unsupportedReason}`
                        : 'INCOMPLETE / FAILED — See step details below'}
                  </span>
                </div>

                <ol className="space-y-1.5 text-xs">
                  {offlineTestResult.steps.map((s) => (
                    <li
                      key={s.step}
                      className="flex items-start gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800"
                    >
                      {s.status === 'pass' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : s.status === 'blocked' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                      )}
                      <div>
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          Step {s.step}: {s.label}
                        </span>
                        <p className="text-slate-600 dark:text-slate-400 mt-0.5">{s.detail}</p>
                      </div>
                    </li>
                  ))}
                </ol>

                {offlineTestResult.responsePreview && (
                  <div className="p-2.5 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-slate-700 dark:text-slate-200">
                    <span className="font-semibold">Response Preview: </span>
                    {offlineTestResult.responsePreview}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Honest Architecture Disclosure */}
          <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 leading-relaxed space-y-1">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              Architecture Disclosure
            </p>
            <p>
              Text tutoring, chat, study notes, quizzes, and Create workflows route through Firebase AI Logic Hybrid Inference (<code className="font-mono">firebase/ai</code>). In <code className="font-mono">On-Device Only</code> mode, prompts execute strictly locally with zero cloud calls. When online in non-strict modes, if Firebase AI Logic cloud is disabled on a project, requests fall back to <code className="font-mono">/api/hybrid/fallback</code> (labeled <code className="font-mono">IN_CLOUD</code>).
            </p>
            <p>
              Firebase Authentication, Firestore cloud sync, Speech-to-Text, server TTS, acoustic pronunciation scoring, and Live Voice require active internet connectivity; Firestore queues offline edits locally and syncs automatically when online returns.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
