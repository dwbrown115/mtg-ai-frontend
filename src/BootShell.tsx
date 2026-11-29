import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { OfflineIndicator } from './components/PWAInstallModal';
import { TitleScreen } from './components/TitleScreen';
import { countDecklistBreakdown, PREBUILT_DECKS } from './engine/deckPresets';
import {
  loadActiveDeckPrefs,
  loadSavedDecks,
  saveActiveDeckPrefs,
  SavedDeck,
} from './engine/localDeckStorage';
import { GameMode, MatchFormat } from './engine/types';
import { extractOfferFromSearch } from './p2p/p2pProtocol';

const loadPlaytableApp = () => import('./App.tsx');
const LazyPlaytableApp = lazy(loadPlaytableApp);

function PlaytableLoadingScreen() {
  return (
    <main className="min-h-[100dvh] w-full flex flex-col items-center justify-center bg-[#0d1017] text-slate-100 gap-3.5 p-6 text-center select-none">
      <svg
        width="48"
        height="48"
        viewBox="0 0 56 56"
        className="animate-pulse"
        aria-hidden="true"
      >
        <polygon
          points="28,3 50,16 50,40 28,53 6,40 6,16"
          fill="#19202e"
          stroke="#d9a441"
          strokeWidth="2.2"
        />
        <path d="M28 19 L33 28 L28 37 L23 28 Z" fill="#f59e0b" />
      </svg>
      <div className="font-display text-xl font-bold tracking-wider text-slate-50">
        AETHERFORGE
      </div>
      <p className="text-xs text-slate-400">
        Preparing Oracle rules engine &amp; playtable…
      </p>
    </main>
  );
}

function resolveValidDeckId(
  preferredId: string | undefined,
  savedDecks: SavedDeck[],
  fallbackId: string
): string {
  if (!preferredId) return fallbackId;
  if (preferredId === 'custom') return 'custom';
  if (PREBUILT_DECKS.some((d) => d.id === preferredId)) return preferredId;
  if (savedDecks.some((d) => d.id === preferredId)) return preferredId;
  return fallbackId;
}

function resolveDecklistText(
  id: string,
  savedDecks: SavedDeck[],
  customText: string | undefined,
  fallbackIndex: 0 | 1
): string {
  if (id === 'custom') {
    return customText ?? PREBUILT_DECKS[fallbackIndex].decklistText;
  }
  const saved = savedDecks.find((d) => d.id === id);
  if (saved) return saved.decklistText;
  const prebuilt = PREBUILT_DECKS.find((d) => d.id === id);
  return prebuilt?.decklistText ?? PREBUILT_DECKS[fallbackIndex].decklistText;
}

function loadSavedMatchFormat(): MatchFormat {
  try {
    return localStorage.getItem('aetherforge.matchFormat') === 'bo3'
      ? 'bo3'
      : 'bo1';
  } catch {
    return 'bo1';
  }
}

export const BootShell: React.FC = () => {
  const isAutostart = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);

  const initialP2POffer = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return extractOfferFromSearch(window.location.search);
  }, []);

  const initialPrefs = useMemo(() => loadActiveDeckPrefs(), []);
  const [savedDecks] = useState<SavedDeck[]>(() => loadSavedDecks());

  const [mode, setMode] = useState<GameMode>(() =>
    initialP2POffer ? 'p2p_multiplayer' : 'vs_ai'
  );
  const [matchFormat, setMatchFormat] = useState<MatchFormat>(() =>
    loadSavedMatchFormat()
  );
  const [selectedDeck0Id, setSelectedDeck0Id] = useState<string>(() =>
    resolveValidDeckId(initialPrefs.selectedDeck0Id, savedDecks, 'boros_valor')
  );
  const [selectedDeck1Id, setSelectedDeck1Id] = useState<string>(() =>
    resolveValidDeckId(initialPrefs.selectedDeck1Id, savedDecks, 'simic_horizon')
  );
  const [entry, setEntry] = useState<
    'playing' | 'workshop' | 'autostart' | 'p2p_lobby' | null
  >(() =>
    isAutostart ? 'autostart' : initialP2POffer ? 'p2p_lobby' : null
  );

  const deck0Breakdown = useMemo(() => {
    const text = resolveDecklistText(
      selectedDeck0Id,
      savedDecks,
      initialPrefs.customDeck0Text,
      0
    );
    return countDecklistBreakdown(text);
  }, [selectedDeck0Id, savedDecks, initialPrefs.customDeck0Text]);

  const deck1Breakdown = useMemo(() => {
    const text = resolveDecklistText(
      selectedDeck1Id,
      savedDecks,
      initialPrefs.customDeck1Text,
      1
    );
    return countDecklistBreakdown(text);
  }, [selectedDeck1Id, savedDecks, initialPrefs.customDeck1Text]);

  const handleChangeMatchFormat = (next: MatchFormat) => {
    setMatchFormat(next);
    try {
      localStorage.setItem('aetherforge.matchFormat', next);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSelectDeck0 = (id: string) => {
    setSelectedDeck0Id(id);
    saveActiveDeckPrefs({ selectedDeck0Id: id });
  };

  const handleSelectDeck1 = (id: string) => {
    setSelectedDeck1Id(id);
    saveActiveDeckPrefs({ selectedDeck1Id: id });
  };

  useEffect(() => {
    if (entry === null) {
      document.body.dataset.state = 'title';
      // Warm up the full rules engine and card registry right after first paint
      const timer = window.setTimeout(() => {
        void loadPlaytableApp();
      }, 50);
      return () => window.clearTimeout(timer);
    }
  }, [entry]);

  useEffect(() => {
    if (entry !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');
      if (inInput) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setEntry(mode === 'p2p_multiplayer' ? 'p2p_lobby' : 'playing');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, mode]);

  if (entry === null) {
    return (
      <>
        <TitleScreen
          mode={mode}
          onChangeMode={setMode}
          matchFormat={matchFormat}
          onChangeMatchFormat={handleChangeMatchFormat}
          selectedDeck0Id={selectedDeck0Id}
          selectedDeck1Id={selectedDeck1Id}
          onSelectDeck0={handleSelectDeck0}
          onSelectDeck1={handleSelectDeck1}
          deck0CardCount={deck0Breakdown.main}
          deck1CardCount={deck1Breakdown.main}
          deck0SideboardCount={deck0Breakdown.sideboard}
          deck1SideboardCount={deck1Breakdown.sideboard}
          savedDecks={savedDecks}
          onStartMatch={() =>
            setEntry(mode === 'p2p_multiplayer' ? 'p2p_lobby' : 'playing')
          }
          onOpenWorkshop={() => setEntry('workshop')}
        />
        <OfflineIndicator />
      </>
    );
  }

  return (
    <Suspense fallback={<PlaytableLoadingScreen />}>
      <LazyPlaytableApp
        initialMode={mode}
        initialMatchFormat={matchFormat}
        initialDeck0Id={selectedDeck0Id}
        initialDeck1Id={selectedDeck1Id}
        initialEntry={entry}
        initialP2POffer={initialP2POffer}
      />
      <OfflineIndicator />
    </Suspense>
  );
};
