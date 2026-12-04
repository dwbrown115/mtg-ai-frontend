import React, { useState } from 'react';
import { findCardAnywhere } from '../engine/gameEngine';
import { canCastOrActivateCost } from '../engine/mana';
import { MatchSeriesState } from '../engine/matchSeries';
import { GameAction, GameState, PendingChoice } from '../engine/types';
import { CardView } from './CardView';

interface StatusModalProps {
  kind: 'paused' | 'gameover';
  gameState: GameState;
  localSeatId?: 0 | 1;
  matchSeries?: MatchSeriesState | null;
  onResume: () => void;
  onRestart: () => void;
  onConcede?: () => void;
  onReturnToTitle: () => void;
  onOpenSideboard?: () => void;
  onOpenMatchSideboard?: () => void;
  onSkipSideboardNextGame?: () => void;
}

export const StatusModal: React.FC<StatusModalProps> = ({
  kind,
  gameState,
  localSeatId = 0,
  matchSeries = null,
  onResume,
  onRestart,
  onConcede,
  onReturnToTitle,
  onOpenSideboard,
  onOpenMatchSideboard,
  onSkipSideboardNextGame,
}) => {
  const isVictory = gameState.winnerId === localSeatId;
  const isBo3 = matchSeries?.format === 'bo3';
  const isBo3BetweenGames = Boolean(
    kind === 'gameover' && isBo3 && matchSeries && matchSeries.matchWinnerId === null
  );
  const isBo3MatchComplete = Boolean(
    kind === 'gameover' && isBo3 && matchSeries && matchSeries.matchWinnerId !== null
  );
  const nextGameNumber = matchSeries ? matchSeries.gameNumber + 1 : 2;
  const oppSeatId: 0 | 1 = localSeatId === 0 ? 1 : 0;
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
          {isBo3 && matchSeries && (
            <div
              data-testid="status-bo3-score"
              className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-3 py-1.5 rounded-lg bg-amber-500/12 border border-amber-400/40 font-mono text-[11px] font-bold text-amber-300 tabular-nums"
            >
              <span className="whitespace-nowrap">
                Best of 3 · Game {matchSeries.gameNumber}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-100 whitespace-nowrap">
                {gameState.players[localSeatId].name} {matchSeries.wins[localSeatId]} –{' '}
                {matchSeries.wins[oppSeatId]} {gameState.players[oppSeatId].name}
              </span>
            </div>
          )}
          <h2 className="font-display text-3xl font-bold text-slate-50">
            {kind === 'paused'
              ? 'Match Paused'
              : isBo3MatchComplete && matchSeries
              ? gameState.mode === 'vs_ai' || gameState.mode === 'p2p_multiplayer'
                ? matchSeries.matchWinnerId === localSeatId
                  ? 'Match Victory'
                  : 'Match Defeat'
                : `${gameState.players[matchSeries.matchWinnerId!].name} Wins Match`
              : isBo3BetweenGames && matchSeries
              ? gameState.mode === 'vs_ai' || gameState.mode === 'p2p_multiplayer'
                ? isVictory
                  ? `Game ${matchSeries.gameNumber} Victory`
                  : `Game ${matchSeries.gameNumber} Defeat`
                : `${winnerName} Wins Game ${matchSeries.gameNumber}`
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
          ) : isBo3BetweenGames && onOpenMatchSideboard ? (
            <>
              <button
                type="button"
                data-start="true"
                data-testid="open-bo3-sideboard-btn"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onOpenMatchSideboard();
                }}
                className="w-full py-3 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition-colors whitespace-nowrap"
              >
                Sideboard for Game {nextGameNumber} →
              </button>
              {onSkipSideboardNextGame && gameState.mode !== 'p2p_multiplayer' && (
                <button
                  type="button"
                  data-testid="skip-sideboard-next-game-btn"
                  onClick={onSkipSideboardNextGame}
                  className="w-full py-2.5 px-5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-xs transition-colors whitespace-nowrap"
                >
                  Skip Sideboarding · Start Game {nextGameNumber}
                </button>
              )}
              <button
                type="button"
                onClick={onReturnToTitle}
                className="w-full py-2.5 px-5 rounded-lg bg-transparent hover:bg-slate-800/60 text-slate-300 font-medium text-xs transition-colors whitespace-nowrap"
              >
                Concede Series &amp; Return to Title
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
                {isBo3MatchComplete
                  ? 'New Best-of-3 Match (Game 1 Lists)'
                  : gameState.mode === 'p2p_multiplayer'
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
  const [restOrderIds, setRestOrderIds] = useState<string[]>(() => [
    ...choice.cardIds,
  ]);

  const cards = choice.cardIds
    .map((id) => findCardAnywhere(gameState, id)?.card)
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  if (choice.kind === 'look_top_library') {
    const eligibleSet = new Set(choice.eligibleCardIds ?? choice.cardIds);
    const maxPick = choice.pickCount ?? 1;
    const isRevealAll = Boolean(choice.revealAll);
    const isRevealPicked = Boolean(choice.revealPicked || isRevealAll);
    const pickDest = choice.destination ?? 'hand';
    const restDest = choice.restDestination ?? 'bottom_of_library';
    const eligibleCount = cards.filter((c) => eligibleSet.has(c.instanceId)).length;
    const effectiveMaxPick = Math.min(maxPick, eligibleCount);
    const pickOptional = Boolean(choice.pickOptional) || effectiveMaxPick === 0;

    const togglePick = (id: string) => {
      if (!eligibleSet.has(id) || maxPick <= 0) return;
      setSelectedIds((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (maxPick === 1) return [id];
        if (prev.length >= maxPick) return [...prev.slice(1), id];
        return [...prev, id];
      });
    };

    const pickedSet = new Set(selectedIds);
    const remainingOrderedIds = restOrderIds.filter(
      (id) => !pickedSet.has(id) && choice.cardIds.includes(id)
    );
    const cardById = new Map(cards.map((c) => [c.instanceId, c]));

    const moveRestCard = (id: string, dir: -1 | 1) => {
      setRestOrderIds((prev) => {
        const visibleRest = prev.filter(
          (x) => !pickedSet.has(x) && choice.cardIds.includes(x)
        );
        const pos = visibleRest.indexOf(id);
        const targetPos = pos + dir;
        if (pos < 0 || targetPos < 0 || targetPos >= visibleRest.length) {
          return prev;
        }
        const swapped = [...visibleRest];
        [swapped[pos], swapped[targetPos]] = [swapped[targetPos], swapped[pos]];
        return [...selectedIds, ...swapped];
      });
    };

    const canConfirm =
      maxPick === 0 ||
      pickOptional ||
      selectedIds.length === effectiveMaxPick;

    const pickDestLabel =
      pickDest === 'battlefield'
        ? choice.entersTapped
          ? 'Battlefield (Tapped)'
          : 'Battlefield'
        : pickDest === 'top_of_library'
        ? 'Top of Library'
        : 'Hand';

    const restDestLabel =
      restDest === 'graveyard'
        ? 'Graveyard'
        : restDest === 'exile'
        ? 'Exile'
        : restDest === 'top_of_library'
        ? 'Top of Library'
        : 'Bottom of Library';

    const revealBadge = isRevealAll
      ? {
          text: `Reveals All ${cards.length} Cards to Both Players`,
          className: 'bg-amber-500/15 border-amber-400/55 text-amber-200',
        }
      : isRevealPicked
      ? {
          text: 'Reveals Picked Card · Rest Stay Hidden',
          className: 'bg-cyan-500/15 border-cyan-400/55 text-cyan-200',
        }
      : {
          text: 'Private Look · Not Revealed to Opponent',
          className: 'bg-violet-500/15 border-violet-400/55 text-violet-200',
        };

    const supportsRestOrdering =
      (restDest === 'bottom_of_library' || restDest === 'top_of_library') &&
      remainingOrderedIds.length > 1;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        data-testid="look-top-modal"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-5xl max-h-[92dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-amber-500/50 shadow-2xl p-4 sm:p-5 flex flex-col gap-3 overflow-hidden">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-2.5 border-b border-slate-800 pb-2.5 shrink-0">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-slate-100">
                  {choice.sourceName ? `${choice.sourceName} — ` : ''}
                  {isRevealAll ? `Reveal Top ${cards.length}` : `Look at Top ${cards.length}`}
                </h2>
                <span
                  data-testid="look-top-reveal-badge"
                  className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold uppercase tracking-wide whitespace-nowrap ${revealBadge.className}`}
                >
                  {revealBadge.text}
                </span>
              </div>
              <p className="text-xs text-slate-300">{choice.prompt}</p>
            </div>
            {maxPick > 0 && (
              <span className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-amber-300 tabular-nums shrink-0">
                Selected: {selectedIds.length} / {maxPick >= 99 ? eligibleCount : effectiveMaxPick}
              </span>
            )}
          </div>

          {/* Top Cards Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto py-1 space-y-3">
            <div className="flex flex-wrap items-start justify-center gap-2.5 sm:gap-3">
              {cards.map((inst, idx) => {
                const isEligible = eligibleSet.has(inst.instanceId) && maxPick > 0;
                const isChosen = pickedSet.has(inst.instanceId);
                return (
                  <div
                    key={inst.instanceId}
                    className={`flex flex-col items-center gap-1.5 transition-opacity ${
                      cards.length >= 5 ? 'w-[140px] sm:w-[152px]' : 'w-[152px] sm:w-[164px]'
                    } ${maxPick > 0 && !isEligible ? 'opacity-65' : ''}`}
                  >
                    <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                      Top #{idx + 1}
                    </span>
                    <div className="relative">
                      <CardView
                        card={inst.card}
                        instance={inst}
                        gameState={gameState}
                        variant="hand"
                        density={cards.length >= 5 ? 'compact' : 'standard'}
                        isSelected={isChosen}
                        playable={isEligible && !isChosen}
                        onClick={
                          isEligible
                            ? () => togglePick(inst.instanceId)
                            : undefined
                        }
                      />
                      {isChosen && (
                        <span className="absolute -top-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-amber-500 text-slate-950 font-mono text-[10px] font-extrabold shadow whitespace-nowrap">
                          → {pickDestLabel}
                        </span>
                      )}
                    </div>
                    {maxPick > 0 ? (
                      isEligible ? (
                        <button
                          type="button"
                          data-testid="look-top-pick-btn"
                          aria-label={
                            isChosen
                              ? `Deselect ${inst.card.name}`
                              : `Take ${inst.card.name}`
                          }
                          onClick={() => togglePick(inst.instanceId)}
                          className={`w-full min-h-[30px] px-2 py-1 rounded-md font-mono text-[11px] font-bold transition-colors truncate ${
                            isChosen
                              ? 'bg-amber-500 text-slate-950'
                              : 'bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200'
                          }`}
                        >
                          {isChosen
                            ? `Selected (${isRevealPicked ? 'Reveals' : 'Private'})`
                            : `Take ${inst.card.name}`}
                        </button>
                      ) : (
                        <span className="w-full text-center px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/80 font-mono text-[10px] text-slate-400 truncate">
                          Not {choice.filterLabel ?? 'eligible'} · → {restDestLabel}
                        </span>
                      )
                    ) : (
                      <span className="text-[11px] font-mono text-slate-400">
                        → {restDestLabel}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Optional Reorder Bar for Bottom / Top of Library */}
            {supportsRestOrdering && (
              <div className="rounded-lg bg-[#0c111b] border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold uppercase tracking-wider text-slate-300">
                    Order Remaining Cards → {restDestLabel}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {restDest === 'top_of_library'
                      ? 'Left = Topmost Card Drawn Next'
                      : 'Left = Higher, Right = Very Bottom'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {remainingOrderedIds.map((id, rIdx) => {
                    const inst = cardById.get(id);
                    if (!inst) return null;
                    return (
                      <div
                        key={id}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200"
                      >
                        <span className="font-mono text-[10px] text-slate-500">
                          {rIdx + 1}.
                        </span>
                        <span className="font-medium max-w-[140px] truncate">
                          {inst.card.name}
                        </span>
                        <button
                          type="button"
                          aria-label={`Move ${inst.card.name} left`}
                          disabled={rIdx === 0}
                          onClick={() => moveRestCard(id, -1)}
                          className="w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 font-mono text-[11px]"
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${inst.card.name} right`}
                          disabled={rIdx === remainingOrderedIds.length - 1}
                          onClick={() => moveRestCard(id, 1)}
                          className="w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 font-mono text-[11px]"
                        >
                          →
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-800 pt-3 shrink-0">
            <span className="text-[11px] font-mono text-slate-400">
              Rest ({remainingOrderedIds.length}) → {restDestLabel}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {pickOptional && maxPick > 0 && (
                <button
                  type="button"
                  data-testid="look-top-take-none-btn"
                  onClick={() =>
                    onDispatch({
                      type: 'RESOLVE_PENDING_CHOICE',
                      pickedIds: [],
                      orderedRestIds: restOrderIds.filter((id) =>
                        choice.cardIds.includes(id)
                      ),
                    })
                  }
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-slate-200 whitespace-nowrap"
                >
                  Take None (All → {restDestLabel})
                </button>
              )}
              <button
                type="button"
                disabled={!canConfirm}
                onClick={() =>
                  onDispatch({
                    type: 'RESOLVE_PENDING_CHOICE',
                    pickedIds: selectedIds,
                    orderedRestIds: remainingOrderedIds,
                  })
                }
                className="min-h-[40px] px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
              >
                {maxPick === 0
                  ? `Confirm ${restDestLabel} Order`
                  : selectedIds.length > 0
                  ? `Confirm (${selectedIds.length} → ${pickDestLabel})`
                  : `Confirm (0 → ${pickDestLabel})`}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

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
    const isRevealSearch = Boolean(
      choice.reveal ?? choice.destination === 'battlefield'
    );
    const actionLabel =
      choice.destination === 'battlefield'
        ? choice.entersTapped
          ? 'Put on Board (Tapped)'
          : 'Put on Board'
        : choice.destination === 'top_of_library'
        ? isRevealSearch
          ? 'Reveal → Top'
          : 'Put on Top'
        : isRevealSearch
        ? 'Reveal & Pick'
        : 'Pick Privately';

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        data-testid="search-library-modal"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-3xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-amber-500/50 shadow-2xl p-4 sm:p-5 flex flex-col gap-3.5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-slate-100">
                  {choice.sourceName ? `${choice.sourceName} — ` : ''}
                  Search Library ({cards.length} Eligible)
                </h2>
                <span
                  data-testid="search-reveal-badge"
                  className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold uppercase tracking-wide whitespace-nowrap ${
                    isRevealSearch
                      ? 'bg-cyan-500/15 border-cyan-400/55 text-cyan-200'
                      : 'bg-violet-500/15 border-violet-400/55 text-violet-200'
                  }`}
                >
                  {isRevealSearch
                    ? 'Reveals to Both Players'
                    : 'Private Search · Not Revealed'}
                </span>
              </div>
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
                      className="flex flex-col items-center gap-1.5 relative w-[148px] max-w-full"
                    >
                      <div className="relative">
                        <CardView
                          card={inst.card}
                          instance={inst}
                          gameState={gameState}
                          variant="hand"
                          density="compact"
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
                        data-testid="search-pick-btn"
                        aria-label={`${actionLabel}: ${inst.card.name}`}
                        onClick={() =>
                          onDispatch({
                            type: 'RESOLVE_PENDING_CHOICE',
                            selectedCardId: inst.instanceId,
                          })
                        }
                        className="w-full min-h-[32px] px-2 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] transition-colors truncate"
                      >
                        {actionLabel}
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
              {isRevealSearch ? 'Reveal, Confirm & Shuffle' : 'Confirm Privately & Shuffle'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (choice.kind === 'ward_pay') {
    const player = gameState.players[choice.playerId];
    const wardKind = choice.wardKind ?? 'mana';
    const requiredDiscard = Math.min(choice.wardDiscardCount ?? 1, cards.length);
    const canPayWard =
      wardKind === 'mana'
        ? canCastOrActivateCost(choice.wardManaCost, player)
        : wardKind === 'life'
        ? player.life >= (choice.wardLifeAmount ?? 1)
        : cards.length >= (choice.wardDiscardCount ?? 1) &&
          selectedIds.length === requiredDiscard;

    const toggleDiscard = (id: string) => {
      setSelectedIds((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (requiredDiscard > 0 && prev.length >= requiredDiscard) {
          return [...prev.slice(1), id];
        }
        return [...prev, id];
      });
    };

    const wardCostText =
      wardKind === 'mana'
        ? choice.wardManaCost ?? '{2}'
        : wardKind === 'life'
        ? `Pay ${choice.wardLifeAmount ?? 2} life`
        : `Discard ${choice.wardDiscardCount ?? 1} card(s)`;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        data-testid="ward-pay-modal"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-cyan-500/60 shadow-2xl p-4 sm:p-5 flex flex-col gap-4 overflow-hidden">
          <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3 shrink-0">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-lg font-bold text-slate-100">
                  Ward Trigger — {choice.sourceName ?? 'Protected Permanent'}
                </h2>
                <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/50 font-mono text-[10px] font-bold uppercase text-cyan-200">
                  {wardCostText}
                </span>
              </div>
              <p className="text-xs text-slate-300">{choice.prompt}</p>
            </div>
          </div>

          {wardKind === 'discard' && (
            <div className="flex-1 min-h-0 overflow-y-auto py-1">
              <div className="mb-2 text-[11px] font-mono text-amber-300">
                Select {requiredDiscard} card(s) to discard ({selectedIds.length} / {requiredDiscard}):
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {cards.map((inst) => {
                  const isChosen = selectedIds.includes(inst.instanceId);
                  return (
                    <div
                      key={inst.instanceId}
                      className="flex flex-col items-center gap-1"
                    >
                      <CardView
                        card={inst.card}
                        instance={inst}
                        gameState={gameState}
                        variant="hand"
                        density="compact"
                        isSelected={isChosen}
                        onClick={() => toggleDiscard(inst.instanceId)}
                      />
                      <span
                        className={`text-[11px] font-mono ${
                          isChosen ? 'text-amber-300 font-bold' : 'text-slate-400'
                        }`}
                      >
                        {isChosen ? 'Discard for Ward' : 'Keep'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-800 pt-3 shrink-0">
            <button
              type="button"
              data-testid="ward-decline-btn"
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  payWard: false,
                })
              }
              className="min-h-[40px] px-4 py-2 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-500/60 text-rose-100 font-semibold text-xs whitespace-nowrap"
            >
              Decline (Counter Spell/Ability)
            </button>
            <button
              type="button"
              data-testid="ward-pay-btn"
              disabled={!canPayWard}
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  payWard: true,
                  discardIds: wardKind === 'discard' ? selectedIds : undefined,
                })
              }
              className="min-h-[40px] px-5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
            >
              Pay Ward ({wardCostText})
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (
    choice.kind === 'riot_choice' ||
    choice.kind === 'fabricate_choice' ||
    choice.kind === 'discover_choice'
  ) {
    const primaryCard = cards[0];
    const [label0, label1] =
      choice.optionLabels ??
      (choice.kind === 'riot_choice'
        ? ['Enter with +1/+1 counter', 'Gain Haste']
        : choice.kind === 'fabricate_choice'
        ? [`Put ${choice.count} +1/+1 counter(s)`, `Create ${choice.count} 1/1 Servo token(s)`]
        : ['Cast without paying mana cost', 'Put into Hand']);
    const title =
      choice.kind === 'riot_choice'
        ? `Riot — ${choice.sourceName ?? primaryCard?.card.name ?? 'Creature'}`
        : choice.kind === 'fabricate_choice'
        ? `Fabricate ${choice.count} — ${choice.sourceName ?? primaryCard?.card.name ?? 'Creature'}`
        : `Discover — ${primaryCard?.card.name ?? choice.sourceName ?? 'Card'}`;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        data-testid="binary-choice-modal"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-amber-500/50 shadow-2xl p-5 flex flex-col items-center gap-4 text-center">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-slate-100">
              {title}
            </h2>
            <p className="text-xs text-slate-300">{choice.prompt}</p>
          </div>

          {primaryCard && (
            <CardView
              card={primaryCard.card}
              instance={primaryCard}
              gameState={gameState}
              variant="hand"
            />
          )}

          <div className="w-full flex flex-col gap-2 pt-1">
            <button
              type="button"
              data-testid="binary-choice-opt-0"
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  choiceIndex: 0,
                })
              }
              className="w-full min-h-[42px] px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition-colors"
            >
              {label0}
            </button>
            <button
              type="button"
              data-testid="binary-choice-opt-1"
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  choiceIndex: 1,
                })
              }
              className="w-full min-h-[42px] px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-semibold text-xs transition-colors"
            >
              {label1}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (choice.kind === 'exile_from_hand') {
    const eligibleSet = new Set(choice.eligibleCardIds ?? choice.cardIds);
    const maxPick = Math.min(choice.count, eligibleSet.size);
    const remaining = Math.max(0, maxPick - selectedIds.length);
    const canConfirmExile = choice.optional
      ? selectedIds.length > 0 && selectedIds.length <= maxPick
      : selectedIds.length === maxPick;

    const toggleExileId = (id: string) => {
      if (!eligibleSet.has(id)) return;
      setSelectedIds((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (maxPick > 0 && prev.length >= maxPick) {
          return [...prev.slice(1), id];
        }
        return [...prev, id];
      });
    };

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={choice.prompt}
        data-testid="exile-from-hand-modal"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      >
        <div className="w-full sm:max-w-3xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-cyan-500/50 shadow-2xl p-4 sm:p-5 flex flex-col gap-3.5 overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-800 pb-3 shrink-0">
            <div className="min-w-0 space-y-1">
              <h2 className="font-display text-lg font-bold text-slate-100">
                {choice.sourceName
                  ? `${choice.sourceName} — Exile from Hand`
                  : 'Exile from Hand'}
              </h2>
              <p className="text-xs text-slate-300">{choice.prompt}</p>
              {choice.filterLabel && (
                <div className="text-[11px] font-mono text-cyan-300">
                  Requirement: {choice.filterLabel}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                data-testid="exile-from-hand-counter"
                className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-amber-300 tabular-nums"
              >
                {selectedIds.length} / {maxPick} chosen
                {!choice.optional && remaining > 0 ? ` · ${remaining} left` : ''}
                {choice.optional ? ' · Optional' : ''}
              </span>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto py-1">
            <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
              {cards.map((inst) => {
                const isEligible = eligibleSet.has(inst.instanceId);
                const isChosen = selectedIds.includes(inst.instanceId);
                return (
                  <div
                    key={inst.instanceId}
                    data-testid={`exile-hand-option-${inst.instanceId}`}
                    data-eligible={isEligible ? 'true' : 'false'}
                    data-selected={isChosen ? 'true' : 'false'}
                    className={`flex flex-col items-center gap-1.5 transition-opacity ${
                      isEligible ? 'opacity-100' : 'opacity-40 pointer-events-none'
                    }`}
                  >
                    <CardView
                      card={inst.card}
                      instance={inst}
                      gameState={gameState}
                      variant="hand"
                      isSelected={isChosen}
                      playable={isEligible && !isChosen}
                      onClick={() => toggleExileId(inst.instanceId)}
                    />
                    <span
                      className={`text-xs font-mono ${
                        isChosen
                          ? 'text-amber-300 font-bold'
                          : isEligible
                          ? 'text-cyan-300'
                          : 'text-slate-500'
                      }`}
                    >
                      {isChosen
                        ? choice.faceDown
                          ? 'Exile Face Down'
                          : 'Will Exile'
                        : isEligible
                        ? 'Eligible — Click to Select'
                        : 'Does Not Match'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-800 pt-3 shrink-0">
            {choice.optional && (
              <button
                type="button"
                data-testid="exile-from-hand-decline-btn"
                onClick={() =>
                  onDispatch({
                    type: 'RESOLVE_PENDING_CHOICE',
                    exileIds: [],
                  })
                }
                className="min-h-[40px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-semibold text-xs whitespace-nowrap"
              >
                Decline (Exile None)
              </button>
            )}
            <button
              type="button"
              data-testid="exile-from-hand-confirm-btn"
              disabled={!canConfirmExile}
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  exileIds: selectedIds,
                })
              }
              className="min-h-[40px] px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
            >
              Confirm Exile ({selectedIds.length})
            </button>
          </div>
        </div>
      </div>
    );
  }

  const requiredCount = Math.min(choice.count, cards.length);
  const isFlexibleCountChoice =
    choice.kind === 'scry' || choice.kind === 'surveil';

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (!isFlexibleCountChoice && requiredCount > 0 && prev.length >= requiredCount) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const canConfirm =
    isFlexibleCountChoice || selectedIds.length === requiredCount;

  const modalTitle =
    choice.kind === 'scry'
      ? `Scry ${choice.count}`
      : choice.kind === 'surveil'
      ? `Surveil ${choice.count}`
      : choice.kind === 'annihilator_sacrifice'
      ? `Annihilator ${choice.count} — Sacrifice ${requiredCount}`
      : choice.kind === 'mulligan_bottom'
      ? `London Mulligan — Bottom ${requiredCount}`
      : choice.isCleanup
      ? 'Cleanup Step — Discard to 7'
      : 'Discard Choice';

  const modalTestId =
    choice.kind === 'surveil'
      ? 'surveil-modal'
      : choice.kind === 'annihilator_sacrifice'
      ? 'annihilator-modal'
      : undefined;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={choice.prompt}
      data-testid={modalTestId}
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
          {!isFlexibleCountChoice && (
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
                      : choice.kind === 'surveil'
                      ? isChosen
                        ? 'Put in Graveyard'
                        : 'Keep on Top'
                      : choice.kind === 'annihilator_sacrifice'
                      ? isChosen
                        ? 'Sacrifice'
                        : 'Keep'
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
              } else if (choice.kind === 'surveil') {
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  graveyardIds: selectedIds,
                });
              } else if (choice.kind === 'annihilator_sacrifice') {
                onDispatch({
                  type: 'RESOLVE_PENDING_CHOICE',
                  sacrificeIds: selectedIds,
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
