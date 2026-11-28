import React, { useMemo, useState } from 'react';
import {
  canCycleCard,
  findCardAnywhere,
  getValidTargets,
  PlayabilityResult,
} from '../engine/gameEngine';
import { combineManaCosts, planManaPayment } from '../engine/mana';
import {
  CardInstance,
  GameState,
  TargetRequirement,
} from '../engine/types';
import { CardView } from './CardView';
import { ManaCostRow } from './ManaSymbol';

export interface CastConfigurationChoice {
  modeIndex?: number;
  xValue?: number;
  kicked?: boolean;
  actionKind: 'cast' | 'cycle';
}

interface CastOptionsModalProps {
  cardInst: CardInstance;
  fromZone: 'hand' | 'graveyard';
  playability: PlayabilityResult;
  gameState: GameState;
  playerId: 0 | 1;
  onConfirm: (choice: CastConfigurationChoice) => void;
  onInspectInstead: () => void;
  onCancel: () => void;
}

export const CastOptionsModal: React.FC<CastOptionsModalProps> = ({
  cardInst,
  fromZone,
  playability,
  gameState,
  playerId,
  onConfirm,
  onInspectInstead,
  onCancel,
}) => {
  const player = gameState.players[playerId];
  const cycleCheck =
    fromZone === 'hand'
      ? canCycleCard(gameState, playerId, cardInst)
      : { cyclable: false };

  const initialModeIdx = useMemo(() => {
    return playability.modes?.find((m) => m.legal)?.index ?? 0;
  }, [playability.modes]);

  const [modeIndex, setModeIndex] = useState<number>(initialModeIdx);
  const [kicked, setKicked] = useState<boolean>(
    Boolean(playability.canAffordKicker)
  );

  // Recompute dynamic max X if Kicker is also toggled
  const dynamicMaxX = useMemo(() => {
    if (!playability.hasX) return 0;
    const costStr =
      kicked && playability.kickerCost
        ? combineManaCosts(playability.effectiveBaseCost, playability.kickerCost)
        : playability.effectiveBaseCost;
    let best = 0;
    for (let x = 1; x <= 25; x++) {
      if (planManaPayment(costStr, player, undefined, x).playable) {
        best = x;
      } else {
        break;
      }
    }
    return best;
  }, [
    playability.hasX,
    playability.effectiveBaseCost,
    playability.kickerCost,
    kicked,
    player,
  ]);

  const [xValue, setXValue] = useState<number>(() =>
    playability.hasX ? Math.max(0, playability.maxX ?? 0) : 0
  );

  const clampedX = Math.min(xValue, dynamicMaxX);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Cast options for ${cardInst.card.name}`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onCancel}
    >
      <div
        className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-slate-700 shadow-2xl p-4 sm:p-5 space-y-4 max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-lg font-bold text-slate-100">
                {cardInst.card.name}
              </h2>
              <ManaCostRow
                manaCost={playability.effectiveBaseCost ?? cardInst.card.manaCost}
                size="sm"
              />
            </div>
            <p className="text-xs text-slate-400">
              {fromZone === 'graveyard'
                ? 'Casting from Graveyard via Flashback (exiles afterward)'
                : 'Configure spell options before casting'}
            </p>
          </div>
          <button
            type="button"
            onClick={onInspectInstead}
            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
          >
            Inspect
          </button>
        </div>

        {/* 1. Modal Spell Mode Picker ("Choose one —") */}
        {playability.modes && playability.modes.length > 0 && (
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-amber-300 uppercase tracking-wider">
              Choose Mode
            </span>
            <div className="space-y-2">
              {playability.modes.map(({ index, mode, legal }) => {
                const selected = modeIndex === index;
                return (
                  <button
                    key={index}
                    type="button"
                    disabled={!legal}
                    onClick={() => setModeIndex(index)}
                    className={`w-full min-h-[48px] p-3 rounded-lg border text-left transition-colors flex items-center justify-between gap-3 ${
                      !legal
                        ? 'bg-slate-900/40 border-slate-800 text-slate-500 opacity-50 cursor-not-allowed'
                        : selected
                        ? 'bg-amber-500/15 border-amber-400 text-slate-50'
                        : 'bg-[#0c1018] border-slate-700 text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    <span className="text-xs leading-snug">• {mode.label}</span>
                    <span className="text-[11px] font-mono shrink-0 text-amber-300">
                      {!legal ? 'No Target' : selected ? 'Selected' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 2. Kicker Toggle */}
        {playability.kickerCost && (
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-amber-300 uppercase tracking-wider">
              Kicker Option
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setKicked(false)}
                className={`min-h-[44px] px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  !kicked
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-[#0c1018] text-slate-200 border-slate-700'
                }`}
              >
                Normal Cost
              </button>
              <button
                type="button"
                disabled={!playability.canAffordKicker}
                onClick={() => setKicked(true)}
                className={`min-h-[44px] px-3 py-2 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 disabled:opacity-40 ${
                  kicked
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-[#0c1018] text-slate-200 border-slate-700'
                }`}
              >
                <span>Kick</span>
                <ManaCostRow manaCost={playability.kickerCost} size="xs" />
              </button>
            </div>
          </div>
        )}

        {/* 3. Variable {X} Value Stepper */}
        {playability.hasX && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-amber-300 uppercase tracking-wider">
                Choose Value for X
              </span>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                Max Affordable: {dynamicMaxX}
              </span>
            </div>
            <div className="flex items-center gap-3 bg-[#0c1018] border border-slate-800 rounded-xl p-2.5">
              <button
                type="button"
                aria-label="Decrease X"
                disabled={clampedX <= 0}
                onClick={() => setXValue(Math.max(0, clampedX - 1))}
                className="w-11 h-11 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-35 font-mono text-lg font-bold text-slate-100"
              >
                −
              </button>
              <div className="flex-1 text-center">
                <div className="font-mono text-2xl font-bold text-amber-300 tabular-nums">
                  X = {clampedX}
                </div>
              </div>
              <button
                type="button"
                aria-label="Increase X"
                disabled={clampedX >= dynamicMaxX}
                onClick={() => setXValue(Math.min(dynamicMaxX, clampedX + 1))}
                className="w-11 h-11 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-35 font-mono text-lg font-bold text-slate-100"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => setXValue(dynamicMaxX)}
                className="min-h-[44px] px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-amber-300 whitespace-nowrap"
              >
                Max ({dynamicMaxX})
              </button>
            </div>
            {clampedX === 0 &&
              cardInst.card.types.includes('Creature') &&
              cardInst.card.toughness === '0' && (
                <p className="rounded-lg bg-rose-950/80 border border-rose-500/60 px-3 py-2 text-xs text-rose-200">
                  With X = 0, {cardInst.card.name} enters with 0 toughness and will immediately go to the graveyard.
                </p>
              )}
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2">
          {playability.playable && (
            <button
              type="button"
              onClick={() =>
                onConfirm({
                  actionKind: 'cast',
                  modeIndex: playability.modes ? modeIndex : undefined,
                  xValue: playability.hasX ? clampedX : undefined,
                  kicked: playability.kickerCost ? kicked : undefined,
                })
              }
              className="flex-1 min-h-[46px] py-2.5 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition-colors whitespace-nowrap"
            >
              {cardInst.card.types.includes('Land')
                ? `Play ${cardInst.card.name}`
                : `Cast ${cardInst.card.name}${
                    playability.hasX ? ` (X=${clampedX})` : ''
                  }${kicked ? ' [Kicked]' : ''}`}
            </button>
          )}

          {cycleCheck.cyclable && (
            <button
              type="button"
              onClick={() => onConfirm({ actionKind: 'cycle' })}
              className="min-h-[46px] py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <span>Cycle (Draw 1)</span>
              <ManaCostRow manaCost={cycleCheck.cost} size="xs" />
            </button>
          )}

          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] py-2 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

interface GraveyardTargetModalProps {
  gameState: GameState;
  controllerId: 0 | 1;
  sourceName: string;
  requirement: TargetRequirement;
  onSelectTarget: (targetId: string) => void;
  onCancel: () => void;
}

export const GraveyardTargetModal: React.FC<GraveyardTargetModalProps> = ({
  gameState,
  controllerId,
  sourceName,
  requirement,
  onSelectTarget,
  onCancel,
}) => {
  const validIds = getValidTargets(gameState, controllerId, requirement);
  const candidates = validIds
    .map((id) => findCardAnywhere(gameState, id))
    .filter((loc): loc is NonNullable<typeof loc> => loc !== null);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={requirement.label}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onCancel}
    >
      <div
        className="w-full sm:max-w-3xl rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-rose-500/60 shadow-2xl p-4 sm:p-5 space-y-4 max-h-[86dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-100">
              {sourceName} — {requirement.label}
            </h2>
            <p className="text-xs text-slate-400">
              Tap a legal card in graveyard to select it as your target.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
          >
            Cancel
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-2">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 justify-items-center">
            {candidates.map(({ card: inst, player }) => (
              <div
                key={inst.instanceId}
                className="flex flex-col items-center gap-1"
              >
                <CardView
                  card={inst.card}
                  instance={inst}
                  gameState={gameState}
                  variant="hand"
                  isValidTarget
                  onClick={() => onSelectTarget(inst.instanceId)}
                />
                <span className="text-[11px] font-mono text-slate-300">
                  {player.name}&apos;s GY
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
