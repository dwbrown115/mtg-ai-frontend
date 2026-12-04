import React, { useMemo, useState } from 'react';
import {
  canCycleCard,
  findCardAnywhere,
  getValidTargets,
  isModeLegalForX,
  PlayabilityResult,
  resolveEffectiveModalBounds,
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
  modeIndices?: number[];
  xValue?: number;
  kicked?: boolean;
  actionKind: 'cast' | 'cycle';
}

interface CastOptionsModalProps {
  cardInst: CardInstance;
  fromZone: 'hand' | 'graveyard' | 'exile';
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

  const modalBounds = useMemo(() => {
    if (!playability.modes || playability.modes.length === 0) return null;
    return resolveEffectiveModalBounds(
      playability.modalConfig,
      playability.modes.length,
      playability.hasX ? clampedX : undefined
    );
  }, [playability.modes, playability.modalConfig, playability.hasX, clampedX]);

  // Live legality for each mode reacts immediately to X value changes (e.g. "mana value X or less")
  const liveModes = useMemo(() => {
    if (!playability.modes) return [];
    return playability.modes.map((entry) => ({
      ...entry,
      legal: isModeLegalForX(
        gameState,
        playerId,
        entry.mode,
        cardInst,
        playability.hasX ? clampedX : undefined
      ),
    }));
  }, [playability.modes, playability.hasX, clampedX, gameState, playerId, cardInst]);

  // For single-mode ("Choose one —"), pre-select first legal mode; for multi-mode ("Choose two —", "Choose X —", etc.), start empty so player makes each choice independently.
  const [selectedModeIndices, setSelectedModeIndices] = useState<number[]>(() => {
    if (!playability.modes || playability.modes.length === 0) return [];
    const initBounds = resolveEffectiveModalBounds(
      playability.modalConfig,
      playability.modes.length,
      playability.hasX ? Math.max(0, playability.maxX ?? 0) : undefined
    );
    if (initBounds.minModes === 1 && initBounds.maxModes === 1) {
      const firstLegal = playability.modes.find((m) => m.legal)?.index;
      return firstLegal !== undefined ? [firstLegal] : [];
    }
    return [];
  });

  // Automatically filter out modes that became illegal when X decreased, and trim if countIsX shrunk maxModes
  const effectiveSelectedIndices = useMemo(() => {
    if (!modalBounds) return [];
    const legalSet = new Set(liveModes.filter((m) => m.legal).map((m) => m.index));
    const filtered = selectedModeIndices.filter((idx) => legalSet.has(idx));
    return filtered.slice(0, modalBounds.maxModes);
  }, [selectedModeIndices, liveModes, modalBounds]);

  const selectedCount = effectiveSelectedIndices.length;
  const minModes = modalBounds?.minModes ?? 0;
  const maxModes = modalBounds?.maxModes ?? 0;
  const allowRepeatModes = Boolean(modalBounds?.allowRepeatModes);
  const remainingRequired = Math.max(0, minModes - selectedCount);
  const remainingOptional = Math.max(0, maxModes - selectedCount);
  const isModalValid =
    !modalBounds || (selectedCount >= minModes && selectedCount <= maxModes);
  const isMultiChoice = Boolean(modalBounds && (maxModes > 1 || allowRepeatModes || playability.modalConfig?.countIsX));

  const toggleNonRepeatMode = (idx: number, legal: boolean) => {
    if (!legal || !modalBounds) return;
    setSelectedModeIndices(() => {
      const base = [...effectiveSelectedIndices];
      const existingPos = base.indexOf(idx);
      if (existingPos >= 0) {
        // Deselecting an already-chosen choice frees up that slot (unless strict single-choice radio)
        if (modalBounds.minModes === 1 && modalBounds.maxModes === 1) {
          return base;
        }
        base.splice(existingPos, 1);
        return base;
      }
      if (modalBounds.maxModes === 1) {
        return [idx];
      }
      if (base.length >= modalBounds.maxModes) {
        return base;
      }
      return [...base, idx];
    });
  };

  const incrementRepeatMode = (idx: number, legal: boolean) => {
    if (!legal || !modalBounds) return;
    setSelectedModeIndices(() => {
      const base = [...effectiveSelectedIndices];
      if (base.length >= modalBounds.maxModes) return base;
      return [...base, idx];
    });
  };

  const decrementRepeatMode = (idx: number) => {
    setSelectedModeIndices(() => {
      const base = [...effectiveSelectedIndices];
      const pos = base.lastIndexOf(idx);
      if (pos < 0) return base;
      base.splice(pos, 1);
      return base;
    });
  };

  const modalHeaderTitle =
    playability.modalConfig?.headerText ??
    (minModes === maxModes
      ? `Choose ${maxModes}`
      : minModes === 0
      ? `Choose up to ${maxModes}`
      : `Choose ${minModes} to ${maxModes}`);

  const modalStatusText = useMemo(() => {
    if (!modalBounds) return '';
    if (maxModes === 0) {
      return playability.modalConfig?.countIsX
        ? 'Increase X above 0 to choose modes'
        : '0 modes to choose';
    }
    if (remainingRequired > 0) {
      const targetRange =
        minModes === maxModes ? `${maxModes}` : `at least ${minModes}`;
      return `${selectedCount} of ${targetRange} chosen · ${remainingRequired} ${
        remainingRequired === 1 ? 'choice' : 'choices'
      } left`;
    }
    if (remainingOptional > 0) {
      return `${selectedCount} chosen · ${remainingOptional} more optional (Ready)`;
    }
    return `${selectedCount} of ${maxModes} chosen · Ready`;
  }, [
    modalBounds,
    maxModes,
    minModes,
    selectedCount,
    remainingRequired,
    remainingOptional,
    playability.modalConfig?.countIsX,
  ]);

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
                ? 'Casting from Graveyard (exiles afterward)'
                : fromZone === 'exile'
                ? 'Casting from Exile (Foretold / Plotted)'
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

        {/* 1. Variable {X} Value Stepper (shown BEFORE modes when both exist so X updates mode legality live) */}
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

        {/* 2. Modal Spell Mode Picker ("Choose one —", "Choose two —", "Choose one or more —", "Choose X —", etc.) */}
        {liveModes.length > 0 && modalBounds && (
          <div className="space-y-2.5" data-testid="modal-choice-section">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-semibold text-amber-300 uppercase tracking-wider">
                {modalHeaderTitle}
              </span>
              <div className="flex items-center gap-2">
                <span
                  data-testid="modal-choice-progress"
                  className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded-md border tabular-nums ${
                    remainingRequired > 0
                      ? 'bg-amber-500/15 border-amber-400/50 text-amber-200'
                      : 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200'
                  }`}
                >
                  {modalStatusText}
                </span>
                {isMultiChoice && selectedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedModeIndices([])}
                    className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 underline underline-offset-2"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Visual choice slot progress indicator for multi-mode spells */}
            {maxModes > 1 && maxModes <= 6 && (
              <div
                className="grid gap-1.5"
                style={{ gridTemplateColumns: `repeat(${maxModes}, minmax(0, 1fr))` }}
                aria-hidden="true"
              >
                {Array.from({ length: maxModes }).map((_, slotIdx) => {
                  const filled = slotIdx < selectedCount;
                  const isMandatorySlot = slotIdx < minModes;
                  return (
                    <div
                      key={slotIdx}
                      className={`h-1.5 rounded-full transition-colors ${
                        filled
                          ? isModalValid
                            ? 'bg-emerald-400'
                            : 'bg-amber-400'
                          : isMandatorySlot
                          ? 'bg-slate-700'
                          : 'bg-slate-800/80 border border-slate-700/60'
                      }`}
                    />
                  );
                })}
              </div>
            )}

            <div className="space-y-2">
              {liveModes.map(({ index, mode, legal }) => {
                const selectionPositions = effectiveSelectedIndices
                  .map((mIdx, pos) => (mIdx === index ? pos + 1 : -1))
                  .filter((p) => p > 0);
                const countForMode = selectionPositions.length;
                const isSelected = countForMode > 0;
                const atLimit = selectedCount >= maxModes;
                const lockedByLimit =
                  !allowRepeatModes &&
                  maxModes > 1 &&
                  atLimit &&
                  !isSelected;
                const hasDynamicMvX = mode.targets.some(
                  (t) => t.criteria.maxManaValueIsX
                );
                const noTargetLabel =
                  hasDynamicMvX && playability.hasX
                    ? `No Target (MV ≤ ${clampedX})`
                    : 'No Target';

                if (allowRepeatModes) {
                  return (
                    <div
                      key={index}
                      data-testid={`mode-option-${index}`}
                      data-selected={isSelected ? 'true' : 'false'}
                      className={`w-full min-h-[52px] p-3 rounded-lg border transition-all flex items-center justify-between gap-3 ${
                        !legal
                          ? 'bg-slate-900/40 border-slate-800 text-slate-500 opacity-50'
                          : isSelected
                          ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/40 text-slate-50'
                          : 'bg-[#0c1018] border-slate-700 text-slate-200'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 flex-1 min-w-0">
                        <span
                          className={`mt-0.5 inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 rounded font-mono text-[11px] font-bold shrink-0 ${
                            isSelected
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {isSelected ? `×${countForMode}` : '•'}
                        </span>
                        <span className="text-xs leading-snug">{mode.label}</span>
                      </div>
                      {!legal ? (
                        <span className="text-[11px] font-mono shrink-0 text-slate-500">
                          {noTargetLabel}
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            aria-label={`Remove one instance of mode ${index + 1}`}
                            disabled={countForMode === 0}
                            onClick={() => decrementRepeatMode(index)}
                            className="w-8 h-8 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-30 font-mono text-sm font-bold text-slate-100"
                          >
                            −
                          </button>
                          <button
                            type="button"
                            aria-label={`Add mode ${index + 1}`}
                            disabled={atLimit}
                            onClick={() => incrementRepeatMode(index, legal)}
                            className="w-8 h-8 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-35 font-mono text-sm font-bold text-slate-950"
                          >
                            +
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <button
                    key={index}
                    type="button"
                    data-testid={`mode-option-${index}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    aria-pressed={isSelected}
                    disabled={!legal || lockedByLimit}
                    onClick={() => toggleNonRepeatMode(index, legal)}
                    className={`w-full min-h-[50px] p-3 rounded-lg border text-left transition-all flex items-center justify-between gap-3 ${
                      !legal
                        ? 'bg-slate-900/40 border-slate-800 text-slate-500 opacity-50 cursor-not-allowed'
                        : isSelected
                        ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/50 text-slate-50 shadow-sm'
                        : lockedByLimit
                        ? 'bg-[#0c1018]/60 border-slate-800 text-slate-500 opacity-60 cursor-not-allowed'
                        : 'bg-[#0c1018] border-slate-700 text-slate-200 hover:border-amber-400/60 hover:bg-slate-900/80'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 flex-1 min-w-0">
                      <span
                        className={`mt-0.5 inline-flex items-center justify-center min-w-[24px] h-5 px-1.5 rounded font-mono text-[11px] font-bold shrink-0 ${
                          isSelected
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-slate-800/90 text-slate-400 border border-slate-700'
                        }`}
                      >
                        {isSelected
                          ? maxModes > 1
                            ? `✓${selectionPositions[0]}`
                            : '✓'
                          : index + 1}
                      </span>
                      <span className="text-xs leading-snug">{mode.label}</span>
                    </div>
                    <span
                      className={`text-[11px] font-mono shrink-0 ${
                        !legal
                          ? 'text-slate-500'
                          : isSelected
                          ? 'text-amber-300 font-semibold'
                          : lockedByLimit
                          ? 'text-slate-500'
                          : 'text-slate-400'
                      }`}
                    >
                      {!legal
                        ? noTargetLabel
                        : isSelected
                        ? maxModes > 1
                          ? 'Chosen'
                          : 'Selected'
                        : lockedByLimit
                        ? 'Limit Reached'
                        : 'Choose'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. Kicker Toggle */}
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

        {/* Actions */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2">
          {playability.playable && (
            <button
              type="button"
              data-testid="confirm-cast-options"
              disabled={!isModalValid}
              onClick={() =>
                onConfirm({
                  actionKind: 'cast',
                  modeIndex:
                    liveModes.length > 0
                      ? effectiveSelectedIndices[0]
                      : undefined,
                  modeIndices:
                    liveModes.length > 0 ? effectiveSelectedIndices : undefined,
                  xValue: playability.hasX ? clampedX : undefined,
                  kicked: playability.kickerCost ? kicked : undefined,
                })
              }
              className="flex-1 min-h-[46px] py-2.5 px-5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-400 disabled:cursor-not-allowed text-slate-950 font-bold text-sm transition-colors whitespace-nowrap"
            >
              {!isModalValid && remainingRequired > 0
                ? `Choose ${remainingRequired} More ${
                    remainingRequired === 1 ? 'Mode' : 'Modes'
                  }`
                : cardInst.card.types.includes('Land')
                ? `Play ${cardInst.card.name}`
                : `Cast ${cardInst.card.name}${
                    playability.hasX ? ` (X=${clampedX})` : ''
                  }${
                    liveModes.length > 0 && isMultiChoice
                      ? ` · ${selectedCount} Mode${selectedCount === 1 ? '' : 's'}`
                      : ''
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
  xValue?: number;
  stepBadge?: string;
  onSelectTarget: (targetId: string) => void;
  onConfirmMultiTargets?: (targetIds: string[]) => void;
  onCancel: () => void;
}

export const GraveyardTargetModal: React.FC<GraveyardTargetModalProps> = ({
  gameState,
  controllerId,
  sourceName,
  requirement,
  xValue,
  stepBadge,
  onSelectTarget,
  onConfirmMultiTargets,
  onCancel,
}) => {
  const validIds = getValidTargets(
    gameState,
    controllerId,
    requirement,
    undefined,
    undefined,
    xValue
  );
  const candidates = validIds
    .map((id) => findCardAnywhere(gameState, id))
    .filter((loc): loc is NonNullable<typeof loc> => loc !== null);

  const isMultiTarget = requirement.maxTargets !== undefined;
  const maxAllowed = isMultiTarget
    ? requirement.maxTargets === 'X'
      ? Math.max(0, xValue ?? 0)
      : Math.max(0, requirement.maxTargets!)
    : 1;
  const minAllowed = requirement.minTargets ?? (requirement.optional ? 0 : 1);

  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const remaining = Math.max(0, maxAllowed - pickedIds.length);
  const canConfirm = pickedIds.length >= minAllowed && pickedIds.length <= maxAllowed;

  const toggleCard = (id: string) => {
    if (!isMultiTarget) {
      onSelectTarget(id);
      return;
    }
    setPickedIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= maxAllowed) return prev;
      return [...prev, id];
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={requirement.label}
      data-testid="graveyard-target-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onCancel}
    >
      <div
        className="w-full sm:max-w-3xl rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-rose-500/60 shadow-2xl p-4 sm:p-5 space-y-4 max-h-[86dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-lg font-bold text-slate-100">
                {sourceName} — {requirement.label}
              </h2>
              {stepBadge && (
                <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/50 text-amber-200">
                  {stepBadge}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {isMultiTarget
                ? `Select ${minAllowed === 0 ? `up to ${maxAllowed}` : `${minAllowed}–${maxAllowed}`} card(s) — ${pickedIds.length} chosen · ${remaining} ${
                    remaining === 1 ? 'choice' : 'choices'
                  } left.`
                : 'Tap a legal card in graveyard to select it as your target.'}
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
          {candidates.length === 0 ? (
            <p className="text-center text-sm text-slate-400 py-8">
              No eligible cards in graveyards.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 justify-items-center">
              {candidates.map(({ card: inst, player }) => {
                const pickOrder = pickedIds.indexOf(inst.instanceId);
                const isPicked = pickOrder >= 0;
                return (
                  <div
                    key={inst.instanceId}
                    className={`flex flex-col items-center gap-1 p-1.5 rounded-xl transition-all ${
                      isPicked
                        ? 'bg-amber-500/20 ring-2 ring-amber-400'
                        : 'hover:bg-slate-800/50'
                    }`}
                  >
                    <CardView
                      card={inst.card}
                      instance={inst}
                      gameState={gameState}
                      variant="hand"
                      isValidTarget={!isMultiTarget || isPicked || pickedIds.length < maxAllowed}
                      onClick={() => toggleCard(inst.instanceId)}
                    />
                    <span className="text-[11px] font-mono text-slate-300">
                      {isPicked ? `✓ #${pickOrder + 1} · ` : ''}
                      {player.name}&apos;s GY
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {isMultiTarget && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-3">
            <span
              data-testid="graveyard-target-progress"
              className="font-mono text-xs text-amber-200 tabular-nums"
            >
              {pickedIds.length} / {maxAllowed} chosen ({remaining} left)
            </span>
            <div className="flex items-center gap-2">
              {pickedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPickedIds([])}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                data-testid="confirm-graveyard-targets"
                disabled={!canConfirm}
                onClick={() => {
                  if (onConfirmMultiTargets) {
                    onConfirmMultiTargets(pickedIds);
                  } else if (pickedIds[0]) {
                    onSelectTarget(pickedIds[0]);
                  }
                }}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
              >
                Confirm {pickedIds.length === 0 ? '(0 Targets)' : `(${pickedIds.length} Target${pickedIds.length === 1 ? '' : 's'})`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
