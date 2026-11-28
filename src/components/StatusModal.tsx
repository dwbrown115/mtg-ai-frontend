import React, { useState } from 'react';
import { findCardAnywhere } from '../engine/gameEngine';
import { GameAction, GameState, PendingChoice } from '../engine/types';
import { CardView } from './CardView';

interface StatusModalProps {
  kind: 'paused' | 'gameover';
  gameState: GameState;
  localSeatId?: 0 | 1;
  onResume: () => void;
  onRestart: () => void;
  onConcede?: () => void;
  onReturnToTitle: () => void;
  onOpenSideboard?: () => void;
}

export const StatusModal: React.FC<StatusModalProps> = ({
  kind,
  gameState,
  localSeatId = 0,
  onResume,
  onRestart,
  onConcede,
  onReturnToTitle,
  onOpenSideboard,
}) => {
  const isVictory = gameState.winnerId === localSeatId;
  const winnerName =
    gameState.winnerId !== null
      ? gameState.players[gameState.winnerId].name
      : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={kind === 'paused' ? 'Match Paused' : 'Match Outcome'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
    >
      <div className="w-full max-w-md rounded-xl bg-[#131824] border border-slate-700 shadow-2xl p-6 space-y-6 text-center">
        <div className="space-y-1.5">
          <h2 className="font-display text-3xl font-bold text-slate-50">
            {kind === 'paused'
              ? 'Match Paused'
              : gameState.mode === 'vs_ai' || gameState.mode === 'p2p_multiplayer'
              ? isVictory
                ? 'Victory'
                : 'Defeat'
              : `${winnerName} Wins`}
          </h2>
          {kind === 'gameover' && gameState.winReason && (
            <p className="text-sm text-slate-300">{gameState.winReason}</p>
          )}
          {kind === 'paused' && (
            <p className="text-xs text-slate-400">
              Turn {gameState.turnNumber} ·{' '}
              {gameState.players[gameState.activePlayerId].name}
            </p>
          )}
        </div>

        {/* 3 Tabular-Nums Stat Tiles */}
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-lg bg-[#0c1018] border border-slate-800 p-3">
            <div className="text-[11px] font-medium text-slate-400 uppercase">
              Turns
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-100 tabular-nums">
              {gameState.stats.turnsPlayed}
            </div>
          </div>
          <div className="rounded-lg bg-[#0c1018] border border-slate-800 p-3">
            <div className="text-[11px] font-medium text-slate-400 uppercase">
              Spells Cast
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-amber-300 tabular-nums">
              {gameState.stats.spellsCast[localSeatId]}
            </div>
          </div>
          <div className="rounded-lg bg-[#0c1018] border border-slate-800 p-3">
            <div className="text-[11px] font-medium text-slate-400 uppercase">
              Damage Dealt
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-emerald-300 tabular-nums">
              {gameState.stats.damageDealt[localSeatId]}
            </div>
          </div>
        </div>

        {/* Modal Actions */}
        <div className="flex flex-col gap-2.5">
          {kind === 'paused' ? (
            <>
              <button
                type="button"
                onClick={onResume}
                className="w-full py-3 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition-colors whitespace-nowrap"
              >
                Resume Match
              </button>
              {gameState.mode === 'p2p_multiplayer' && onConcede ? (
                <button
                  type="button"
                  onClick={onConcede}
                  className="w-full py-2.5 px-5 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-500/60 text-rose-200 font-semibold text-xs transition-colors whitespace-nowrap"
                >
                  Concede P2P Match
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRestart}
                  className="w-full py-2.5 px-5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-xs transition-colors whitespace-nowrap"
                >
                  Restart Match
                </button>
              )}
              <button
                type="button"
                onClick={onReturnToTitle}
                className="w-full py-2.5 px-5 rounded-lg bg-transparent hover:bg-slate-800/60 text-slate-300 font-medium text-xs transition-colors whitespace-nowrap"
              >
                {gameState.mode === 'p2p_multiplayer'
                  ? 'Disconnect & Return to Title'
                  : 'Return to Title Screen'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-start="true"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onRestart();
                }}
                className="w-full py-3 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition-colors whitespace-nowrap"
              >
                {gameState.mode === 'p2p_multiplayer'
                  ? 'Rematch (Same P2P Link)'
                  : 'Play Again'}
              </button>
              {onOpenSideboard && (
                <button
                  type="button"
                  onClick={onOpenSideboard}
                  className="w-full py-2.5 px-5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-amber-500/50 text-amber-300 font-semibold text-xs transition-colors whitespace-nowrap"
                >
                  Sideboard &amp; Edit Decks
                </button>
              )}
              <button
                type="button"
                onClick={onReturnToTitle}
                className="w-full py-2.5 px-5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-xs transition-colors whitespace-nowrap"
              >
                Change Decks / Title
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export const PendingChoiceModal: React.FC<{
  choice: PendingChoice;
  gameState: GameState;
  onDispatch: (action: GameAction) => void;
}> = ({ choice, gameState, onDispatch }) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const cards = choice.cardIds
    .map((id) => findCardAnywhere(gameState, id)?.card)
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  if (choice.kind === 'search_library') {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? cards.filter(
          (inst) =>
            inst.card.name.toLowerCase().includes(q) ||
            inst.card.type.toLowerCase().includes(q) ||
            (inst.card.text ?? '').toLowerCase().includes(q)
        )
      : cards;

    // Group duplicate copies by card name so basic lands (e.g. Plains x8, Mountain x8) are clean and scannable
    const groupedByName: Array<{ representative: (typeof filtered)[number]; count: number }> = [];
    const seenByName = new Map<string, number>();
    for (const inst of filtered) {
      const existingIdx = seenByName.get(inst.card.name);
      if (existingIdx !== undefined) {
        groupedByName[existingIdx].count += 1;
      } else {
        seenByName.set(inst.card.name, groupedByName.length);
        groupedByName.push({ representative: inst, count: 1 });
      }
    }

    const effectiveSelectedId = selectedCardId ?? groupedByName[0]?.representative.instanceId ?? null;
    const actionLabel =
      choice.destination === 'battlefield'
        ? choice.entersTapped
          ? 'Put onto Battlefield Tapped'
          : 'Put onto Battlefield'
        : 'Put into Hand';

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-3xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-amber-500/50 shadow-2xl p-4 sm:p-5 flex flex-col gap-3.5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-100">
                Search Library ({cards.length} Eligible)
              </h2>
              <p className="text-xs text-slate-300">{choice.prompt}</p>
            </div>
            {groupedByName.length > 4 && (
              <input
                type="search"
                aria-label="Filter library search results"
                placeholder="Filter by name or type..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="min-h-[38px] w-full sm:w-56 rounded-lg bg-[#0b0f18] border border-slate-700 px-3 py-1.5 text-xs text-slate-100"
              />
            )}
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {groupedByName.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                No matching cards found in library.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 justify-items-center">
                {groupedByName.map(({ representative: inst, count }) => {
                  const isChosen = effectiveSelectedId === inst.instanceId;
                  return (
                    <div
                      key={inst.instanceId}
                      className="flex flex-col items-center gap-1.5 relative"
                    >
                      <div className="relative">
                        <CardView
                          card={inst.card}
                          instance={inst}
                          gameState={gameState}
                          variant="hand"
                          isSelected={isChosen}
                          onClick={() => {
                            setSelectedCardId(inst.instanceId);
                            onDispatch({
                              type: 'RESOLVE_PENDING_CHOICE',
                              selectedCardId: inst.instanceId,
                            });
                          }}
                        />
                        {count > 1 && (
                          <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-950/90 border border-amber-400/60 text-[10px] font-mono font-bold text-amber-300 shadow">
                            ×{count} in Deck
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatch({
                            type: 'RESOLVE_PENDING_CHOICE',
                            selectedCardId: inst.instanceId,
                          })
                        }
                        className="min-h-[32px] px-2.5 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] transition-colors whitespace-nowrap"
                      >
                        {actionLabel}: {inst.card.name}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-800 pt-3">
            {(choice.optionalFailToFind || cards.length === 0) && (
              <button
                type="button"
                onClick={() =>
                  onDispatch({
                    type: 'RESOLVE_PENDING_CHOICE',
                    selectedCardId: null,
                  })
                }
                className="min-h-[40px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-slate-200 whitespace-nowrap"
              >
                Fail to Find &amp; Shuffle
              </button>
            )}
            <button
              type="button"
              disabled={!effectiveSelectedId}
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  selectedCardId: effectiveSelectedId,
                })
              }
              className="min-h-[40px] px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
            >
              Confirm Selection &amp; Shuffle
            </button>
          </div>
        </div>
      </div>
    );
  }

  const requiredCount = Math.min(choice.count, cards.length);

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (choice.kind !== 'scry' && requiredCount > 0 && prev.length >= requiredCount) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const canConfirm =
    choice.kind === 'scry' || selectedIds.length === requiredCount;

  const modalTitle =
    choice.kind === 'scry'
      ? `Scry ${choice.count}`
      : choice.kind === 'mulligan_bottom'
      ? `London Mulligan — Bottom ${requiredCount}`
      : choice.isCleanup
      ? 'Cleanup Step — Discard to 7'
      : 'Discard Choice';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={choice.prompt}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-3xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-amber-500/50 shadow-2xl p-4 sm:p-5 flex flex-col gap-3.5 overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3 shrink-0">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-100">
              {modalTitle}
            </h2>
            <p className="text-xs text-slate-300">{choice.prompt}</p>
          </div>
          {choice.kind !== 'scry' && (
            <span className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-amber-300 tabular-nums shrink-0">
              {selectedIds.length} / {requiredCount}
            </span>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto py-1">
          <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
            {cards.map((inst) => {
              const isChosen = selectedIds.includes(inst.instanceId);
              return (
                <div
                  key={inst.instanceId}
                  className="flex flex-col items-center gap-1.5"
                >
                  <CardView
                    card={inst.card}
                    instance={inst}
                    gameState={gameState}
                    variant="hand"
                    isSelected={isChosen}
                    onClick={() => toggleId(inst.instanceId)}
                  />
                  <span
                    className={`text-xs font-mono ${
                      isChosen ? 'text-amber-300 font-bold' : 'text-slate-400'
                    }`}
                  >
                    {choice.kind === 'scry'
                      ? isChosen
                        ? 'Bottom of Library'
                        : 'Keep on Top'
                      : choice.kind === 'mulligan_bottom'
                      ? isChosen
                        ? 'Bottom of Library'
                        : 'Keep in Hand'
                      : isChosen
                      ? 'Discard'
                      : 'Keep'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 pt-3 shrink-0">
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => {
              if (choice.kind === 'scry' || choice.kind === 'mulligan_bottom') {
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  bottomIds: selectedIds,
                });
              } else {
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  discardIds: selectedIds,
                });
              }
            }}
            className="min-h-[40px] px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
          >
            Confirm Choice
          </button>
        </div>
      </div>
    </div>
  );
};
