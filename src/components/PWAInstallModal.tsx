import React, { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-slate-950 animate-pulse" />
      Offline Mode — Cached playtable active
    </div>
  );
};

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const apkCommands = `npm install
npm install @capacitor/core @capacitor/cli @capacitor/android
npm run build
npx cap add android && npx cap sync android
cd android && ./gradlew assembleDebug`;

  const copyCommands = async () => {
    try {
      await navigator.clipboard.writeText(apkCommands);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  if (isInstalled) {
    return null;
  }

  return (
    <>
      <div className="flex items-center gap-2">
        {isInstallable && (
          <button
            type="button"
            data-testid="pwa-install-btn"
            onClick={() => {
              void install();
            }}
            className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 shadow transition-colors whitespace-nowrap"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.2"
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            Install App
          </button>
        )}
        <button
          type="button"
          data-testid="android-install-guide-btn"
          onClick={() => setShowGuide(true)}
          className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors whitespace-nowrap"
        >
          <svg
            className="w-3.5 h-3.5 text-amber-400"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <rect x="6" y="3" width="12" height="18" rx="2" strokeWidth="2" />
            <circle cx="12" cy="17.5" r="0.9" fill="currentColor" />
          </svg>
          {isIOS ? 'Install on iOS' : 'Android / APK'}
        </button>
      </div>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install on Android or Build APK"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl bg-[#131824] border border-slate-700 shadow-2xl p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-100">
                  Mobile Install &amp; Android APK
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Run AetherForge full-screen on Android today or compile a native APK locally.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
              >
                Close
              </button>
            </div>

            {isIOS ? (
              <div className="rounded-lg bg-[#0c1018] border border-slate-800 p-3.5 space-y-1.5 text-xs text-slate-300">
                <div className="font-semibold text-amber-300">
                  Install on iPhone / iPad
                </div>
                <p>
                  1. Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.
                </p>
                <p>
                  2. Scroll down and choose <strong>Add to Home Screen</strong>.
                </p>
              </div>
            ) : (
              <div className="rounded-lg bg-[#0c1018] border border-emerald-700/50 p-3.5 space-y-2 text-xs text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-300">
                    Option 1 · Instant Android Install (Standalone PWA)
                  </span>
                  {isInstallable && (
                    <button
                      type="button"
                      onClick={() => {
                        void install();
                      }}
                      className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px]"
                    >
                      Install Now
                    </button>
                  )}
                </div>
                <p className="text-slate-400 leading-relaxed">
                  {isAndroid
                    ? 'Tap Chrome menu (⋮) → "Install app" or "Add to Home screen" to launch AetherForge full-screen offline with full WebRTC P2P support.'
                    : 'Open the Shared App URL in Chrome on your Android phone and tap "Install app" (or Menu ⋮ → Install app). It runs full-screen offline with WebRTC P2P multiplayer.'}
                </p>
              </div>
            )}

            <div className="rounded-lg bg-[#0c1018] border border-slate-800 p-3.5 space-y-2 text-xs text-slate-300">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-amber-300">
                  Option 2 · Build a Signed/Debug Android APK Locally
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void copyCommands();
                  }}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-slate-200"
                >
                  {copiedCmd ? 'Copied!' : 'Copy Commands'}
                </button>
              </div>
              <p className="text-slate-400 leading-relaxed">
                This project ships with a ready-to-use <code className="text-amber-200">capacitor.config.ts</code> and full Web App Manifest. Export the code to a machine with JDK 17+ &amp; Android SDK, or wrap the live Shared App URL with PWABuilder / Bubblewrap:
              </p>
              <pre className="rounded-md bg-slate-950 border border-slate-800 p-2.5 font-mono text-[11px] text-slate-200 overflow-x-auto leading-relaxed">
                {apkCommands}
              </pre>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
