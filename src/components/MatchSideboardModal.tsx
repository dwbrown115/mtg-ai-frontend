import React, { useMemo, useState } from 'react';
import { findCardByName, parseDecklistRawEntries } from '../engine/decks';
import {
  computeSideboardDiff,
  MatchSeriesState,
  validateSideboardedDeck,
} from '../engine/matchSeries';
import { GameMode } from '../engine/types';
import { ManaCostRow } from './ManaSymbol';

interface MatchSideboardModalProps {
  mode: GameMode;
  series: MatchSeriesState;
  playerNames: [string, string];
  localSeatId: 0 | 1;
  onSwapCard: (
    seat: 0 | 1,
    cardName: string,
    direction: 'to_sideboard' | 'to_mainboard'
  ) => void;
  onRestoreGame1: (seat: 0 | 1) => void;
  onSelectStarter: (starterId: 0 | 1) => void;
  onConfirmReady: (seat: 0 | 1) => void;
  onClose?: () => void;
}

export const MatchSideboardModal: React.FC<MatchSideboardModalProps> = ({
  mode,
  series,
  playerNames,
  localSeatId,
  onSwapCard,
  onRestoreGame1,
  onSelectStarter,
  onConfirmReady,
  onClose,
}) => {
  const [activeSeat, setActiveSeat] = useState<0 | 1>(localSeatId);
  const effectiveSeat: 0 | 1 =
    mode === 'tabletop_2p' ? activeSeat : localSeatId;
  const nextGameNum = series.gameNumber + 1;

  const currentDeckText = series.activeDecklists[effectiveSeat];
  const originalDeckText = series.originalDecklists[effectiveSeat];

  const entries = useMemo(
    () => parseDecklistRawEntries(currentDeckText),
    [currentDeckText]
  );

  const diff = useMemo(
    () => computeSideboardDiff(originalDeckText, currentDeckText),
    [originalDeckText, currentDeckText]
  );

  const validation = useMemo(
    () => validateSideboardedDeck(originalDeckText, currentDeckText),
    [originalDeckText, currentDeckText]
  );

  const otherValidation = useMemo(() => {
    if (mode !== 'tabletop_2p') return { valid: true, warning: null };
    const otherSeat: 0 | 1 = effectiveSeat === 0 ? 1 : 0;
    return validateSideboardedDeck(
      series.originalDecklists[otherSeat],
      series.activeDecklists[otherSeat]
    );
  }, [mode, effectiveSeat, series.originalDecklists, series.activeDecklists]);

  const broughtInSet = useMemo(
    () => new Set(diff.broughtIn.map((e) => e.name.toLowerCase())),
    [diff.broughtIn]
  );
  const takenOutSet = useMemo(
    () => new Set(diff.takenOut.map((e) => e.name.toLowerCase())),
    [diff.takenOut]
  );

  const loserId = series.lastGameLoserId;
  const loserName = loserId !== null ? playerNames[loserId] : playerNames[0];
  const canChoosePlayDraw =
    mode !== 'p2p_multiplayer' || loserId === localSeatId || loserId === null;
  const isLocalP2PReady =
    mode === 'p2p_multiplayer' && series.sideboardReady[localSeatId];
  const isOpponentP2PReady =
    mode === 'p2p_multiplayer' &&
    series.sideboardReady[localSeatId === 0 ? 1 : 0];

  const canStartNextGame =
    validation.valid &&
    otherValidation.valid &&
    !(mode === 'p2p_multiplayer' && isLocalP2PReady);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Best of 3 Sideboarding for Game ${nextGameNum}`}
      data-testid="match-sideboard-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-2 sm:p-4"
    >
      <div className="w-full max-w-4xl max-h-[92dvh] rounded-xl bg-[#121723] border border-amber-500/45 shadow-2xl flex flex-col overflow-hidden">
        {/* Header & Series Scoreboard */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 bg-[#0d111a] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 font-mono text-[10px] font-bold text-amber-300 uppercase tracking-wider">
                Best of 3 · Game {nextGameNum}
              </span>
              <span
                data-testid="sideboard-series-score"
                className="font-mono text-xs font-bold text-slate-200 tabular-nums"
              >
                {playerNames[0]} {series.wins[0]} – {series.wins[1]}{' '}
                {playerNames[1]}
              </span>
            </div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-slate-50">
              Inter-Game Sideboarding
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {diff.hasChanges && !isLocalP2PReady && (
              <button
                type="button"
                data-testid="restore-game1-btn"
                onClick={() => onRestoreGame1(effectiveSeat)}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-slate-200 transition-colors whitespace-nowrap"
              >
                Reset to Game 1 List
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300"
              >
                Back
              </button>
            )}
          </div>
        </div>

        {/* Play / Draw Choice & 2P Seat Switcher */}
        <div className="px-4 sm:px-5 py-2.5 border-b border-slate-800/80 bg-[#0f1420] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">
              {loserId !== null
                ? `${loserName} chooses Play / Draw:`
                : 'First player for next game:'}
            </span>
            <div className="inline-flex rounded-lg bg-[#090c12] border border-slate-800 p-0.5">
              <button
                type="button"
                disabled={!canChoosePlayDraw || isLocalP2PReady}
                data-testid="starter-seat-0-btn"
                onClick={() => onSelectStarter(0)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-60 ${
                  series.nextStartingPlayerId === 0
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {playerNames[0]} Plays First
              </button>
              <button
                type="button"
                disabled={!canChoosePlayDraw || isLocalP2PReady}
                data-testid="starter-seat-1-btn"
                onClick={() => onSelectStarter(1)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-60 ${
                  series.nextStartingPlayerId === 1
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {playerNames[1]} Plays First
              </button>
            </div>
          </div>

          {mode === 'tabletop_2p' && (
            <div className="inline-flex rounded-lg bg-[#090c12] border border-slate-800 p-0.5">
              <button
                type="button"
                data-testid="sideboard-tab-p0"
                onClick={() => setActiveSeat(0)}
                className={`px-3 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  effectiveSeat === 0
                    ? 'bg-cyan-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {playerNames[0]}
              </button>
              <button
                type="button"
                data-testid="sideboard-tab-p1"
                onClick={() => setActiveSeat(1)}
                className={`px-3 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  effectiveSeat === 1
                    ? 'bg-cyan-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {playerNames[1]}
              </button>
            </div>
          )}
        </div>

        {/* Live Changes vs Game 1 Summary Strip */}
        {(diff.hasChanges || validation.warning) && (
          <div className="px-4 sm:px-5 py-2 border-b border-slate-800/80 bg-[#0b1019] flex flex-wrap items-center gap-2 text-[11px] shrink-0">
            {diff.broughtIn.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-semibold text-emerald-300">IN:</span>
                {diff.broughtIn.map((e) => (
                  <span
                    key={`in_${e.name}`}
                    className="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-200 font-mono"
                  >
                    +{e.count} {e.name}
                  </span>
                ))}
              </div>
            )}
            {diff.takenOut.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-semibold text-rose-300">OUT:</span>
                {diff.takenOut.map((e) => (
                  <span
                    key={`out_${e.name}`}
                    className="px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-500/40 text-rose-200 font-mono"
                  >
                    −{e.count} {e.name}
                  </span>
                ))}
              </div>
            )}
            {validation.warning && (
              <span
                className={`ml-auto font-medium ${
                  validation.valid ? 'text-amber-300' : 'text-rose-300'
                }`}
              >
                {validation.warning}
              </span>
            )}
          </div>
        )}

        {/* Dual-Pane Main Deck <-> Sideboard Swapper */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800 overflow-hidden">
          {/* Left Pane: Main Deck */}
          <div className="flex flex-col min-h-0 overflow-hidden">
            <div className="px-4 py-2 bg-[#0e131e] border-b border-slate-800/80 flex items-center justify-between shrink-0">
              <span className="text-xs font-bold text-slate-100 uppercase tracking-wide">
                Main Deck
              </span>
              <span
                data-testid="sb-modal-main-count"
                className={`font-mono text-xs font-bold tabular-nums ${
                  validation.valid ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {diff.mainCount} cards
              </span>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {entries.main.map((entry) => {
                const card = findCardByName(entry.name);
                const isNewIn = broughtInSet.has(entry.name.toLowerCase());
                return (
                  <div
                    key={`main_${entry.name}`}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${
                      isNewIn
                        ? 'bg-emerald-950/35 border-emerald-500/40'
                        : 'bg-[#0b0f18] border-slate-800/80'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-bold text-amber-300 tabular-nums w-6 shrink-0">
                        {entry.count}×
                      </span>
                      <span className="truncate text-slate-100 font-medium">
                        {entry.name}
                      </span>
                      {isNewIn && (
                        <span className="px-1 py-0.2 rounded bg-emerald-500/20 text-[9px] font-mono font-bold text-emerald-300 shrink-0">
                          IN
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {card?.manaCost && (
                        <ManaCostRow manaCost={card.manaCost} size="xs" />
                      )}
                      <button
                        type="button"
                        disabled={isLocalP2PReady}
                        data-testid={`move-to-sb-${entry.name}`}
                        onClick={() =>
                          onSwapCard(effectiveSeat, entry.name, 'to_sideboard')
                        }
                        className="min-h-[28px] px-2 py-0.5 rounded bg-slate-800 hover:bg-amber-500 hover:text-slate-950 border border-slate-600 text-[11px] font-semibold text-slate-200 transition-colors disabled:opacity-40 whitespace-nowrap"
                        title={`Move 1 ${entry.name} to Sideboard`}
                      >
                        → SB
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Pane: Sideboard */}
          <div className="flex flex-col min-h-0 overflow-hidden">
            <div className="px-4 py-2 bg-[#0e131e] border-b border-slate-800/80 flex items-center justify-between shrink-0">
              <span className="text-xs font-bold text-amber-300 uppercase tracking-wide">
                Sideboard
              </span>
              <span
                data-testid="sb-modal-sideboard-count"
                className="font-mono text-xs font-bold text-amber-300 tabular-nums"
              >
                {diff.sideboardCount} cards
              </span>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {entries.sideboard.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-1.5">
                  <p className="text-xs font-medium text-slate-300">
                    No cards in sideboard.
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Move cards from Main Deck with → SB, or add a Sideboard section in the Deck Workshop before your match.
                  </p>
                </div>
              ) : (
                entries.sideboard.map((entry) => {
                  const card = findCardByName(entry.name);
                  const isTakenOut = takenOutSet.has(entry.name.toLowerCase());
                  return (
                    <div
                      key={`sb_${entry.name}`}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${
                        isTakenOut
                          ? 'bg-rose-950/30 border-rose-500/40'
                          : 'bg-[#0b0f18] border-slate-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-cyan-300 tabular-nums w-6 shrink-0">
                          {entry.count}×
                        </span>
                        <span className="truncate text-slate-100 font-medium">
                          {entry.name}
                        </span>
                        {isTakenOut && (
                          <span className="px-1 py-0.2 rounded bg-rose-500/20 text-[9px] font-mono font-bold text-rose-300 shrink-0">
                            OUT
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {card?.manaCost && (
                          <ManaCostRow manaCost={card.manaCost} size="xs" />
                        )}
                        <button
                          type="button"
                          disabled={isLocalP2PReady}
                          data-testid={`move-to-main-${entry.name}`}
                          onClick={() =>
                            onSwapCard(
                              effectiveSeat,
                              entry.name,
                              'to_mainboard'
                            )
                          }
                          className="min-h-[28px] px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500 hover:text-slate-950 border border-amber-400/50 text-[11px] font-semibold text-amber-200 transition-colors disabled:opacity-40 whitespace-nowrap"
                          title={`Bring 1 ${entry.name} into Main Deck`}
                        >
                          ← Main
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Footer Action Bar */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-800 bg-[#0d111a] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-400">
            {mode === 'p2p_multiplayer' ? (
              isLocalP2PReady ? (
                <span className="text-cyan-300 font-medium">
                  Your sideboard is locked in — waiting for{' '}
                  {playerNames[localSeatId === 0 ? 1 : 0]}…
                </span>
              ) : isOpponentP2PReady ? (
                <span className="text-emerald-300 font-medium">
                  {playerNames[localSeatId === 0 ? 1 : 0]} is ready for Game{' '}
                  {nextGameNum}!
                </span>
              ) : (
                <span>
                  Your swaps are private until Game {nextGameNum} begins.
                </span>
              )
            ) : !otherValidation.valid ? (
              <span className="text-rose-300">
                Other player&apos;s main deck is below minimum size.
              </span>
            ) : (
              <span>
                Game {nextGameNum} will shuffle your updated {diff.mainCount}-card main deck &amp; keep {diff.sideboardCount} in sideboard.
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={!canStartNextGame}
            data-testid="confirm-sideboard-start-btn"
            onClick={() => onConfirmReady(effectiveSeat)}
            className="min-h-[42px] px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-bold text-xs sm:text-sm shadow-lg transition-colors whitespace-nowrap"
          >
            {mode === 'p2p_multiplayer'
              ? isLocalP2PReady
                ? `Waiting for Opponent…`
                : `Ready for Game ${nextGameNum} →`
              : `Start Game ${nextGameNum} →`}
          </button>
        </div>
      </div>
    </div>
  );
};
