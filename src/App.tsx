import React, { useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Cpu,
  LogIn,
  LogOut,
  Moon,
  Shield,
  Sun,
  WifiOff,
} from 'lucide-react';
import {
  auth,
  commitFirestoreWrite,
  db,
  formatFirestoreFailure,
  googleProvider,
  OperationType,
} from './firebase';
import {
  getHybridRuntimeStatus,
  normalizeInferenceMode,
  subscribeHybridRuntimeStatus,
} from './services/hybridAi';
import {
  HybridRuntimeStatus,
  InferenceModePreference,
  SessionTab,
} from './types';
import { AccountPrivacyModal } from './components/AccountPrivacyModal';
import { ChatSession } from './components/ChatSession';
import { CreateSession } from './components/CreateSession';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HybridSettingsModal } from './components/HybridSettingsModal';
import { LearnSession } from './components/LearnSession';
import { logAppCheckDebugReport } from './utils/appCheckDebug';
import {
  DRAFT_STORAGE_KEYS,
  readDraft,
  useAutoSaveDraft,
} from './utils/draftStorage';

const SESSIONS: Array<{ id: SessionTab; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'learn', label: 'Learn' },
  { id: 'create', label: 'Create' },
];

function isValidSessionTab(value: unknown): value is SessionTab {
  return value === 'chat' || value === 'learn' || value === 'create';
}

export default function App() {
  const [initialAppDraft] = useState(() =>
    readDraft(DRAFT_STORAGE_KEYS.app, {
      activeSession: 'chat' as SessionTab,
      inferenceMode: 'prefer_on_device' as InferenceModePreference,
    })
  );

  const [activeSession, setActiveSession] = useState<SessionTab>(() =>
    isValidSessionTab(initialAppDraft.activeSession)
      ? initialAppDraft.activeSession
      : 'chat'
  );
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  const [inferenceMode, setInferenceMode] = useState<InferenceModePreference>(() =>
    normalizeInferenceMode(initialAppDraft.inferenceMode)
  );
  const [hybridStatus, setHybridStatus] = useState<HybridRuntimeStatus>(() =>
    getHybridRuntimeStatus()
  );
  const [hybridSettingsOpen, setHybridSettingsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [appCheckErrorDismissed, setAppCheckErrorDismissed] = useState(false);

  useAutoSaveDraft(
    DRAFT_STORAGE_KEYS.app,
    { activeSession, inferenceMode },
    150
  );

  useEffect(() => {
    return subscribeHybridRuntimeStatus(setHybridStatus);
  }, []);

  useEffect(() => {
    if (import.meta.env.DEV || hybridStatus.appCheckError) {
      void logAppCheckDebugReport();
    }
  }, [hybridStatus.appCheckError]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (firebaseUser && firebaseUser.emailVerified) {
        const userRef = doc(db, 'users', firebaseUser.uid);
        const privateRef = doc(db, 'users', firebaseUser.uid, 'private', 'info');
        try {
          const snap = await getDoc(userRef);
          const safeName = (firebaseUser.displayName || 'Learner').slice(0, 100);
          const safePhoto = (firebaseUser.photoURL || '').slice(0, 500);
          if (!snap.exists()) {
            await commitFirestoreWrite(
              setDoc(userRef, {
                uid: firebaseUser.uid,
                displayName: safeName,
                ...(safePhoto ? { photoURL: safePhoto } : {}),
                preferredTheme: darkMode ? 'dark' : 'light',
                targetLanguage: 'Spanish',
                proficiencyLevel: 'Beginner',
                updatedAt: serverTimestamp(),
              }),
              OperationType.CREATE,
              `users/${firebaseUser.uid}`,
              (msg) => setAuthError(msg)
            );
          } else {
            const existingData = snap.data();
            if (existingData?.preferredTheme === 'dark') {
              setDarkMode(true);
            }
            await commitFirestoreWrite(
              updateDoc(userRef, {
                displayName: safeName,
                ...(safePhoto ? { photoURL: safePhoto } : {}),
                updatedAt: serverTimestamp(),
              }),
              OperationType.UPDATE,
              `users/${firebaseUser.uid}`,
              (msg) => setAuthError(msg)
            );
          }

          const privSnap = await getDoc(privateRef);
          const safeEmail = (firebaseUser.email || 'user@example.com').slice(0, 320);
          if (!privSnap.exists()) {
            await commitFirestoreWrite(
              setDoc(privateRef, {
                uid: firebaseUser.uid,
                email: safeEmail,
                updatedAt: serverTimestamp(),
              }),
              OperationType.CREATE,
              `users/${firebaseUser.uid}/private/info`,
              (msg) => setAuthError(msg)
            );
          } else {
            await commitFirestoreWrite(
              updateDoc(privateRef, {
                email: safeEmail,
                updatedAt: serverTimestamp(),
              }),
              OperationType.UPDATE,
              `users/${firebaseUser.uid}/private/info`,
              (msg) => setAuthError(msg)
            );
          }
        } catch (err) {
          const msg = formatFirestoreFailure(err, OperationType.WRITE, `users/${firebaseUser.uid}`);
          if (typeof navigator === 'undefined' || navigator.onLine) {
            setAuthError(msg);
          }
        }
      }
    });

    return () => unsub();
  }, []);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In was cancelled or blocked.'
      );
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to sign out.');
    }
  };

  const toggleTheme = async () => {
    const next = !darkMode;
    setDarkMode(next);
    if (user && user.emailVerified) {
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          preferredTheme: next ? 'dark' : 'light',
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking theme preference sync
      }
    }
  };

  const isLocalActive =
    hybridStatus.deviceModelReady &&
    (inferenceMode === 'prefer_on_device' || inferenceMode === 'only_on_device');

  const isLocalUnavailable =
    hybridStatus.onDeviceAvailability === 'unavailable' ||
    hybridStatus.onDeviceAvailability === 'unsupported';

  const hybridSummaryText = hybridStatus.isDownloading
    ? `Nano Downloading${typeof hybridStatus.downloadProgress === 'number' ? ` ${hybridStatus.downloadProgress}%` : '...'}`
    : hybridStatus.isInitializing
      ? 'Nano Initializing...'
      : hybridStatus.activeRequests > 0
        ? isLocalActive
          ? 'On-Device Active'
          : 'Cloud Active'
        : !hybridStatus.online
          ? isLocalActive
            ? 'Offline · Nano Ready'
            : 'Offline · AI Unavailable'
          : isLocalActive
            ? 'Online · Nano Ready'
            : inferenceMode === 'only_on_device'
              ? isLocalUnavailable
                ? 'Offline AI Unavailable'
                : 'Nano Not Initialized'
              : hybridStatus.onDeviceAvailability === 'downloadable'
                ? 'Online · Nano Available'
                : isLocalUnavailable
                  ? 'Online · Cloud AI'
                  : hybridStatus.lastInferenceSource === 'ON_DEVICE'
                    ? 'Online · Nano Ready'
                    : 'Online · Cloud AI';

  const hybridShortText = hybridStatus.isDownloading
    ? 'Downloading'
    : hybridStatus.isInitializing
      ? 'Initializing'
      : !hybridStatus.online
        ? isLocalActive
          ? 'Nano Offline'
          : 'Offline'
        : isLocalActive
          ? 'Nano Ready'
          : isLocalUnavailable
            ? 'Cloud AI'
            : 'Hybrid';

  return (
    <ErrorBoundary>
      <div className="h-[100dvh] flex flex-col overflow-hidden bg-[#F8F9FB] dark:bg-[#0F1419] text-slate-900 dark:text-slate-100">
        {/* Three-Zone Top Bar Contract — Strictly 3 Main Sections: Chat, Learn, Create */}
        <header className="h-16 shrink-0 px-3 sm:px-6 lg:px-8 bg-white/95 dark:bg-[#161C24]/95 backdrop-blur-xs border-b border-slate-200/90 dark:border-slate-800 flex items-center justify-between gap-2 sm:gap-6 z-30">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveSession('chat')}
            className="inline-flex items-center gap-2 text-lg sm:text-xl font-bold font-display tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-sm bg-gradient-to-br from-[#FFCA28] via-[#FF9100] to-[#F57C00] shadow-xs"
            />
            <span>Nimo</span>
          </button>

          {/* Zone 2: Exactly 3 Primary Navigation Sections (Chat, Learn, Create) */}
          <nav aria-label="Primary sessions" className="flex items-center gap-4 sm:gap-8 h-full">
            {SESSIONS.map((tab) => {
              const active = activeSession === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveSession(tab.id)}
                  className={`relative h-full inline-flex items-center text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'border-orange-500 text-slate-900 dark:text-white'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Account (Armor/Shield) Icon + Hybrid Setup Control immediately beside it */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              aria-label="Account, privacy, and data controls"
              title="Account & Privacy Controls"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700/90 text-slate-600 dark:text-slate-300 hover:border-orange-300 dark:hover:border-orange-700 hover:bg-orange-50/60 dark:hover:bg-orange-950/30 transition-colors"
            >
              <Shield className="w-4 h-4 text-orange-600 dark:text-amber-400" />
            </button>

            <button
              type="button"
              onClick={() => setHybridSettingsOpen(true)}
              aria-label={`Hybrid AI Setup: ${hybridSummaryText}. Click to configure.`}
              title={`Hybrid AI Setup · ${hybridSummaryText}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700/90 bg-slate-50/80 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-orange-300 dark:hover:border-orange-700 hover:bg-orange-50/60 dark:hover:bg-orange-950/30 transition-colors whitespace-nowrap"
            >
              {!hybridStatus.online ? (
                <WifiOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              ) : (
                <Cpu
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isLocalActive
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-orange-500 dark:text-amber-400'
                  }`}
                />
              )}
              <span className="hidden md:inline">{hybridSummaryText}</span>
              <span className="md:hidden">{hybridShortText}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700/90 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {!authReady ? (
              <span className="text-xs text-slate-400 whitespace-nowrap">Loading...</span>
            ) : user ? (
              <div className="flex items-center gap-1.5 sm:gap-2">
                {user.photoURL && (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User avatar'}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-full object-cover border border-slate-200 dark:border-slate-700"
                  />
                )}
                <span className="hidden xl:inline text-xs font-medium text-slate-700 dark:text-slate-200 max-w-[110px] truncate">
                  {user.displayName || 'Learner'}
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-orange-600 hover:bg-slate-800 dark:hover:bg-orange-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign in</span>
              </button>
            )}
          </div>
        </header>

        {authError && (
          <div className="px-6 py-2.5 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              className="underline ml-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {hybridStatus.appCheckError && !appCheckErrorDismissed && (
          <div className="px-6 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-4">
            <span>{hybridStatus.appCheckError}</span>
            <button
              type="button"
              onClick={() => setAppCheckErrorDismissed(true)}
              className="underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {activeSession === 'chat' && (
            <ChatSession
              user={user}
              onRequireSignIn={handleSignIn}
              inferenceMode={inferenceMode}
              onOpenHybridSettings={() => setHybridSettingsOpen(true)}
            />
          )}
          {activeSession === 'learn' && (
            <LearnSession
              user={user}
              onRequireSignIn={handleSignIn}
              inferenceMode={inferenceMode}
            />
          )}
          {activeSession === 'create' && (
            <CreateSession
              user={user}
              onRequireSignIn={handleSignIn}
              inferenceMode={inferenceMode}
            />
          )}
        </main>

        <HybridSettingsModal
          open={hybridSettingsOpen}
          onClose={() => setHybridSettingsOpen(false)}
          status={hybridStatus}
          mode={inferenceMode}
          onModeChange={setInferenceMode}
        />

        <AccountPrivacyModal
          open={privacyOpen}
          onClose={() => setPrivacyOpen(false)}
          user={user}
          onRequireReauth={handleSignIn}
        />
      </div>
    </ErrorBoundary>
  );
}
