import React from 'react';
import {
  AtomicCard,
  CardInstance,
  GameAction,
  GameState,
  RevealCardOutcome,
} from '../engine/types';
import { CardView } from './CardView';

interface RevealedCardsModalProps {
  gameState: GameState;
  controlledSeatId: 0 | 1;
  onClose: () => void;
  onDispatch: (action: GameAction) => void;
  onInspectCard: (card: AtomicCard, instance?: CardInstance) => void;
}

function outcomeBadgeMeta(outcome: RevealCardOutcome): {
  label: string;
  className: string;
} {
  switch (outcome) {
    case 'hand':
      return {
        label: '→ Hand',
        className: 'bg-cyan-950/90 border-cyan-500/60 text-cyan-200',
      };
    case 'battlefield':
      return {
        label: '→ Battlefield',
        className: 'bg-emerald-950/90 border-emerald-500/60 text-emerald-200',
      };
    case 'graveyard':
      return {
        label: '→ Graveyard',
        className: 'bg-rose-950/90 border-rose-500/60 text-rose-200',
      };
    case 'top_of_library':
      return {
        label: '→ Top of Library',
        className: 'bg-amber-950/90 border-amber-500/60 text-amber-200',
      };
    case 'bottom_of_library':
      return {
        label: '→ Bottom of Library',
        className: 'bg-slate-900 border-slate-600 text-slate-300',
      };
    case 'exile':
      return {
        label: '→ Exile',
        className: 'bg-violet-950/90 border-violet-500/60 text-violet-200',
      };
    case 'revealed':
    default:
      return {
        label: 'Revealed in Hand',
        className: 'bg-cyan-950/90 border-cyan-400/60 text-cyan-200',
      };
  }
}

export const RevealedCardsModal: React.FC<RevealedCardsModalProps> = ({
  gameState,
  controlledSeatId,
  onClose,
  onDispatch,
  onInspectCard,
}) => {
  const revealHistory = gameState.revealHistory ?? [];

  // Collect all cards currently publicly revealed in either player's hand or top of library
  const currentlyRevealed: Array<{
    playerId: 0 | 1;
    playerName: string;
    zoneLabel: string;
    instance: CardInstance;
  }> = [];

  for (const player of gameState.players) {
    for (const inst of player.hand) {
      if (inst.revealedToAll && !inst.isFaceDown) {
        currentlyRevealed.push({
          playerId: player.id,
          playerName: player.name,
          zoneLabel: 'In Hand',
          instance: inst,
        });
      }
    }
    const topLib = player.library[0];
    if (topLib && topLib.revealedToAll && !topLib.isFaceDown) {
      currentlyRevealed.push({
        playerId: player.id,
        playerName: player.name,
        zoneLabel: 'Top of Library',
        instance: topLib,
      });
    }
  }

  const localPlayer = gameState.players[controlledSeatId];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Revealed Cards"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-4xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-cyan-500/45 shadow-2xl p-4 sm:p-5 flex flex-col gap-4 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3 shrink-0">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-slate-100 flex items-center gap-2">
              <svg
                className="w-5 h-5 text-cyan-300 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>Revealed Cards</span>
              <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-cyan-950/90 border border-cyan-500/50 text-cyan-200 tabular-nums">
                {revealHistory.length} event{revealHistory.length === 1 ? '' : 's'}
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Shared public knowledge visible to both players. Click any card to inspect full rules text.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {localPlayer.hand.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onDispatch({
                    type: 'REVEAL_HAND',
                    playerId: controlledSeatId,
                  })
                }
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-xs font-semibold text-cyan-200 whitespace-nowrap"
              >
                Reveal My Hand ({localPlayer.hand.length})
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close revealed cards"
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
            >
              Close
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-5 pr-1">
          {/* Currently Known / Face-Up Cards in Hidden Zones */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                Currently Known in Hands &amp; Top of Library ({currentlyRevealed.length})
              </h3>
            </div>
            {currentlyRevealed.length === 0 ? (
              <div className="rounded-lg bg-[#0d121d] border border-slate-800 px-3.5 py-3 text-xs text-slate-400">
                No cards are currently face-up in either player&apos;s hand or on top of a library.
              </div>
            ) : (
              <div className="flex flex-wrap gap-3 p-3 rounded-lg bg-[#0c111b] border border-cyan-500/25">
                {currentlyRevealed.map((item) => (
                  <div
                    key={item.instance.instanceId}
                    className="flex flex-col items-center gap-1.5"
                  >
                    <CardView
                      card={item.instance.card}
                      instance={item.instance}
                      gameState={gameState}
                      variant="hand"
                      onClick={() =>
                        onInspectCard(item.instance.card, item.instance)
                      }
                    />
                    <span className="px-2 py-0.5 rounded bg-cyan-950/90 border border-cyan-500/50 text-[10px] font-mono font-semibold text-cyan-200 whitespace-nowrap">
                      {item.playerName} · {item.zoneLabel}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Chronological Reveal Feed */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
              Reveal History
            </h3>
            {revealHistory.length === 0 ? (
              <div className="rounded-lg bg-[#0d121d] border border-slate-800 px-4 py-8 text-center text-xs text-slate-400">
                No cards have been revealed yet this game. Cards revealed by top-of-deck spells, reveal-type searches, or manual reveals will appear here for both players.
              </div>
            ) : (
              <div className="space-y-3">
                {revealHistory.map((ev) => (
                  <div
                    key={ev.id}
                    data-testid="reveal-history-event"
                    className="rounded-xl bg-[#0d121d] border border-slate-800 p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/45 font-mono text-[11px] font-bold text-amber-200 whitespace-nowrap">
                          {ev.sourceName}
                        </span>
                        <span className="text-xs font-semibold text-slate-200">
                          {ev.playerName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          Turn {ev.turn} · {ev.phase.toUpperCase()}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {ev.cards.length} card{ev.cards.length === 1 ? '' : 's'} revealed
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">{ev.summary}</p>
                    <div className="flex flex-wrap gap-3">
                      {ev.cards.map((entry, idx) => {
                        const meta = outcomeBadgeMeta(entry.outcome);
                        return (
                          <div
                            key={`${ev.id}_${entry.instanceId}_${idx}`}
                            className="flex flex-col items-center gap-1.5"
                          >
                            <CardView
                              card={entry.card}
                              variant="hand"
                              onClick={() => onInspectCard(entry.card)}
                            />
                            <span
                              className={`px-2 py-0.5 rounded border font-mono text-[10px] font-semibold whitespace-nowrap ${meta.className}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
