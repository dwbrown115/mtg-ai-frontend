import React from 'react';
import ReactDOM from 'react-dom/client';
import { BootShell } from './BootShell';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override render() {
    if (this.state.error) {
      return (
        <main className="min-h-[100dvh] w-full flex flex-col items-center justify-center bg-[#0d1017] text-slate-100 p-6 text-center gap-4">
          <div className="max-w-md rounded-xl bg-[#131824] border border-slate-700 p-6 space-y-3 shadow-2xl">
            <h1 className="font-display text-xl font-bold text-amber-400">
              Playtable Recovery
            </h1>
            <p className="text-xs text-slate-300 leading-relaxed">
              {this.state.error.message || 'An unexpected error interrupted loading.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition-colors"
            >
              Reload Playtable
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <BootShell />
    </AppErrorBoundary>
  </React.StrictMode>
);
