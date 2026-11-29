import React, { useState } from 'react';
import titleBgUrl from '../assets/images/title_bg_1794622448176.jpg';
import { PREBUILT_DECKS } from '../engine/deckPresets';
import { SavedDeck } from '../engine/localDeckStorage';
import { GameMode, MatchFormat } from '../engine/types';
import { ManaSymbol } from './ManaSymbol';
import { PWAInstallButton } from './PWAInstallModal';

interface TitleScreenProps {
  mode: GameMode;
  onChangeMode: (mode: GameMode) => void;
  matchFormat: MatchFormat;
  onChangeMatchFormat: (format: MatchFormat) => void;
  selectedDeck0Id: string;
  selectedDeck1Id: string;
  onSelectDeck0: (id: string) => void;
  onSelectDeck1: (id: string) => void;
  deck0CardCount: number;
  deck1CardCount: number;
  deck0SideboardCount?: number;
  deck1SideboardCount?: number;
  savedDecks?: SavedDeck[];
  onStartMatch: () => void;
  onOpenWorkshop: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  mode,
  onChangeMode,
  matchFormat,
  onChangeMatchFormat,
  selectedDeck0Id,
  selectedDeck1Id,
  onSelectDeck0,
  onSelectDeck1,
  deck0CardCount,
  deck1CardCount,
  deck0SideboardCount = 0,
  deck1SideboardCount = 0,
  savedDecks = [],
  onStartMatch,
  onOpenWorkshop,
}) => {
  const [bgFailed, setBgFailed] = useState(false);

  const selectedPrebuilt0 = PREBUILT_DECKS.find((d) => d.id === selectedDeck0Id);
  const selectedSaved0 = savedDecks.find((d) => d.id === selectedDeck0Id);
  const selectedPrebuilt1 = PREBUILT_DECKS.find((d) => d.id === selectedDeck1Id);
  const selectedSaved1 = savedDecks.find((d) => d.id === selectedDeck1Id);

  return (
    <main className="relative w-full min-h-[100dvh] overflow-x-hidden overflow-y-auto bg-[#121620] select-none flex flex-col justify-between">
      {/* Illustrated Key-Art Backdrop with Resilient Fallback */}
      <div className="fixed inset-0 z-0 pointer-events-none">
        {!bgFailed ? (
          <img
            src={titleBgUrl}
            alt="Arcane tabletop dueling sanctum"
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="w-full h-full object-cover object-center"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#111520] via-[#1a2233] to-[#261e18]" />
        )}
        {/* Left-anchored contrast scrim preserving right-side sanctum artwork */}
        <div className="absolute inset-0 bg-gradient-to-r from-[#0c0f17]/95 via-[#0c0f17]/82 to-[#0c0f17]/30" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0c0f17]/92 via-transparent to-[#0c0f17]/40" />
      </div>

      {/* Main Asymmetric Left-Third Composition */}
      <div className="relative z-10 flex-1 flex items-center px-4 py-6 sm:px-12 lg:px-20">
        <div className="w-full max-w-xl space-y-5 sm:space-y-6">
          {/* Custom Inline SVG Title Lockup */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <svg
                viewBox="0 0 56 56"
                className="w-10 h-10 sm:w-12 sm:h-12 shrink-0"
                aria-hidden="true"
              >
                <polygon
                  points="28,3 50,16 50,40 28,53 6,40 6,16"
                  fill="#19202e"
                  stroke="#d9a441"
                  strokeWidth="2.2"
                />
                <polygon
                  points="28,9 44,19 44,37 28,47 12,37 12,19"
                  fill="none"
                  stroke="#f5d07a"
                  strokeOpacity="0.45"
                  strokeWidth="1.2"
                />
                <circle cx="28" cy="17" r="3" fill="#f6f1d3" />
                <circle cx="38" cy="24" r="3" fill="#7cc2f5" />
                <circle cx="34" cy="36" r="3" fill="#b6a3c7" />
                <circle cx="22" cy="36" r="3" fill="#f08365" />
                <circle cx="18" cy="24" r="3" fill="#7cd498" />
                <path
                  d="M28 21 L32 28 L28 35 L24 28 Z"
                  fill="#f59e0b"
                />
              </svg>
              <div className="min-w-0">
                <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-wide text-slate-50">
                  AETHERFORGE
                </h1>
                <p className="text-xs sm:text-sm text-slate-300 tracking-normal">
                  Modular Oracle Engine · Tabletop, Arena &amp; Direct P2P
                </p>
              </div>
            </div>
          </div>

          {/* Match Configuration Surface */}
          <div className="rounded-xl bg-[#131824]/92 border border-slate-700/70 p-4 sm:p-5 shadow-2xl space-y-4">
            {/* Mode Segmented Control */}
            <div>
              <span className="block text-xs font-medium text-slate-400 mb-1.5">
                Playtable Mode
              </span>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0b0e15] border border-slate-800">
                <button
                  type="button"
                  onClick={() => onChangeMode('vs_ai')}
                  className={`min-h-[42px] py-2 px-2 rounded-md text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'vs_ai'
                      ? 'bg-amber-500 text-slate-950 shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  VS Tactical Bot
                </button>
                <button
                  type="button"
                  onClick={() => onChangeMode('tabletop_2p')}
                  className={`min-h-[42px] py-2 px-2 rounded-md text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'tabletop_2p'
                      ? 'bg-amber-500 text-slate-950 shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  2-Player Tabletop
                </button>
                <button
                  type="button"
                  data-testid="mode-p2p-btn"
                  onClick={() => onChangeMode('p2p_multiplayer')}
                  className={`min-h-[42px] py-2 px-2 rounded-md text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'p2p_multiplayer'
                      ? 'bg-cyan-400 text-slate-950 shadow'
                      : 'text-cyan-200/85 hover:text-white'
                  }`}
                >
                  P2P Direct Match
                </button>
              </div>
            </div>

            {/* Match Format Segmented Control (Bo1 vs Best of 3 with Inter-Game Sideboarding) */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
                Match Format
              </span>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0b0e15] border border-slate-800 flex-1 max-w-[300px]">
                <button
                  type="button"
                  data-testid="format-bo1-btn"
                  onClick={() => onChangeMatchFormat('bo1')}
                  className={`min-h-[34px] py-1 px-2.5 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    matchFormat === 'bo1'
                      ? 'bg-slate-700 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Single Game (Bo1)
                </button>
                <button
                  type="button"
                  data-testid="format-bo3-btn"
                  onClick={() => onChangeMatchFormat('bo3')}
                  className={`min-h-[34px] py-1 px-2.5 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    matchFormat === 'bo3'
                      ? 'bg-amber-500 text-slate-950 shadow'
                      : 'text-amber-200/80 hover:text-white'
                  }`}
                >
                  Best of 3 (Sideboard)
                </button>
              </div>
            </div>

            {/* Deck Selectors */}
            <div
              className={`grid grid-cols-1 ${
                mode === 'p2p_multiplayer' ? '' : 'sm:grid-cols-2'
              } gap-3.5`}
            >
              <div>
                <label
                  htmlFor="deck-p0-select"
                  className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1"
                >
                  <span>Your Deck</span>
                  <span
                    data-testid="title-deck0-count"
                    className="font-mono text-slate-400 tabular-nums"
                  >
                    {deck0CardCount} cards
                    {deck0SideboardCount > 0 ? ` · ${deck0SideboardCount} SB` : ''}
                  </span>
                </label>
                <select
                  id="deck-p0-select"
                  value={selectedDeck0Id}
                  onChange={(e) => onSelectDeck0(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg bg-[#0d111a] border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
                >
                  <optgroup label="Prebuilt Decks">
                    {PREBUILT_DECKS.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.colors.join('/')})
                      </option>
                    ))}
                  </optgroup>
                  {savedDecks.length > 0 && (
                    <optgroup label="Saved Local Decks">
                      {savedDecks.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="custom">Custom Working Draft</option>
                </select>
                {selectedPrebuilt0 ? (
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span className="inline-flex gap-0.5 shrink-0">
                      {selectedPrebuilt0.colors.map((c) => (
                        <ManaSymbol key={c} symbol={c} size="xs" />
                      ))}
                    </span>
                    <span className="truncate">{selectedPrebuilt0.archetype}</span>
                  </div>
                ) : selectedSaved0 ? (
                  <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[11px] text-emerald-300/90">
                    <span className="truncate">Saved locally in browser</span>
                  </div>
                ) : (
                  <div className="mt-1.5 text-[11px] text-amber-300/80 truncate">
                    Custom working draft (persisted locally)
                  </div>
                )}
              </div>

              {mode === 'p2p_multiplayer' ? (
                <div className="rounded-lg bg-[#0b111c] border border-cyan-500/35 px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
                  <div className="font-semibold text-cyan-300 mb-0.5">
                    Serverless Peer-to-Peer WebRTC
                  </div>
                  Each player selects their own deck locally and links directly over a WebRTC DataChannel via Invite &amp; Answer codes — zero game server routing.
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="deck-p1-select"
                    className="flex items-center justify-between text-xs font-medium text-slate-300 mb-1"
                  >
                    <span>
                      {mode === 'vs_ai' ? 'Opponent Bot Deck' : 'Player 2 Deck'}
                    </span>
                    <span
                      data-testid="title-deck1-count"
                      className="font-mono text-slate-400 tabular-nums"
                    >
                      {deck1CardCount} cards
                      {deck1SideboardCount > 0 ? ` · ${deck1SideboardCount} SB` : ''}
                    </span>
                  </label>
                  <select
                    id="deck-p1-select"
                    value={selectedDeck1Id}
                    onChange={(e) => onSelectDeck1(e.target.value)}
                    className="w-full min-h-[44px] rounded-lg bg-[#0d111a] border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
                  >
                    <optgroup label="Prebuilt Decks">
                      {PREBUILT_DECKS.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.colors.join('/')})
                        </option>
                      ))}
                    </optgroup>
                    {savedDecks.length > 0 && (
                      <optgroup label="Saved Local Decks">
                        {savedDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <option value="custom">Custom Working Draft</option>
                  </select>
                  {selectedPrebuilt1 ? (
                    <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="inline-flex gap-0.5 shrink-0">
                        {selectedPrebuilt1.colors.map((c) => (
                          <ManaSymbol key={c} symbol={c} size="xs" />
                        ))}
                      </span>
                      <span className="truncate">{selectedPrebuilt1.archetype}</span>
                    </div>
                  ) : selectedSaved1 ? (
                    <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[11px] text-emerald-300/90">
                      <span className="truncate">Saved locally in browser</span>
                    </div>
                  ) : (
                    <div className="mt-1.5 text-[11px] text-amber-300/80 truncate">
                      Custom working draft (persisted locally)
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Primary & Secondary Menu Actions */}
            <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3">
              <button
                type="button"
                data-start="true"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onStartMatch();
                }}
                className={`flex-1 min-h-[48px] py-3 px-6 rounded-lg font-bold text-sm tracking-wide shadow-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 ${
                  mode === 'p2p_multiplayer'
                    ? 'bg-cyan-400 hover:bg-cyan-300 active:bg-cyan-500 text-slate-950 focus-visible:ring-cyan-300'
                    : 'bg-amber-500 hover:bg-amber-400 active:bg-amber-600 text-slate-950 focus-visible:ring-amber-300'
                }`}
              >
                {mode === 'p2p_multiplayer' ? 'Open P2P Lobby' : 'Start Match'}
              </button>
              <button
                type="button"
                onClick={onOpenWorkshop}
                className="min-h-[46px] py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-semibold text-xs transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                Deck &amp; Card Workshop
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Control Hint & Android/PWA Install Bar */}
      <div className="relative z-10 px-4 sm:px-12 lg:px-20 pb-4 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs text-slate-400">
        <div>
          <span className="hidden sm:inline">
            Enter Start · Space Pass Phase · Click Card to Play or Tap · Right-Click for Sandbox · Esc Pause
          </span>
          <span className="sm:hidden">
            Tap Card to Play/Tap · Tap ⓘ/⋯ for Card Inspector
          </span>
        </div>
        <PWAInstallButton />
      </div>
    </main>
  );
};
