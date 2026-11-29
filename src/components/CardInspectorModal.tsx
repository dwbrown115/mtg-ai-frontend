import React, { useState } from 'react';
import {
  getCounterBadgeMeta,
  SANDBOX_COUNTER_PRESETS,
} from '../engine/counters';
import {
  canActivatePermanentAbility,
  canCycleCard,
  canPlayCard,
} from '../engine/gameEngine';
import { parseCardOracle } from '../engine/oracleParser';
import {
  AtomicCard,
  CardInstance,
  GameAction,
  GameState,
  ParsedAbility,
  TargetRequirement,
} from '../engine/types';
import { CardView, LoyaltyCostShield } from './CardView';

interface CardInspectorModalProps {
  card: AtomicCard;
  instance?: CardInstance;
  gameState?: GameState;
  activeControlPlayerId: 0 | 1;
  onClose: () => void;
  onDispatch: (action: GameAction) => void;
  onRequestAbilityTarget: (
    instance: CardInstance,
    ability: ParsedAbility,
    reqs: TargetRequirement[]
  ) => void;
  onInitiateCastFromInspector?: (
    instance: CardInstance,
    fromZone: 'hand' | 'graveyard'
  ) => void;
}

export const CardInspectorModal: React.FC<CardInspectorModalProps> = ({
  card,
  instance,
  gameState,
  activeControlPlayerId,
  onClose,
  onDispatch,
  onRequestAbilityTarget,
  onInitiateCastFromInspector,
}) => {
  const abilities = instance ? instance.parsedAbilities : parseCardOracle(card);
  const isOnBattlefield = instance?.zone === 'battlefield';
  const isInHand = instance?.zone === 'hand';
  const isInGraveyard = instance?.zone === 'graveyard';
  const [noteDraft, setNoteDraft] = useState<string>(instance?.customNote ?? '');

  const [showSandboxTools, setShowSandboxTools] = useState(false);
  const [selectedCounterType, setSelectedCounterType] = useState<string>(
    card.types.includes('Planeswalker') ? 'loyalty' : '+1/+1'
  );
  const activeCounterEntries = Object.entries(instance?.counters ?? {}).filter(
    ([, count]) => count > 0
  );

  const handPlayStatus =
    isInHand && instance && gameState
      ? canPlayCard(gameState, instance.ownerId, instance, 'hand')
      : null;

  const cycleStatus =
    isInHand && instance && gameState
      ? canCycleCard(gameState, instance.ownerId, instance)
      : null;

  const flashbackStatus =
    isInGraveyard && instance && gameState
      ? canPlayCard(gameState, instance.ownerId, instance, 'graveyard')
      : null;

  const hasFlashbackAbility = abilities.some(
    (a) => a.kind === 'alt_cost_flashback'
  );

  // Filter battlefield abilities strictly to ONLY those that are currently legal/activatable
  const availableBattlefieldAbilities =
    isOnBattlefield && instance && gameState
      ? abilities
          .filter((a) => a.kind === 'mana' || a.kind === 'activated')
          .map((ab) => ({
            ability: ab,
            check: canActivatePermanentAbility(
              gameState,
              instance.controllerId,
              instance,
              ab
            ),
          }))
          .filter((item) => item.check.activatable)
      : [];

  const handleActivate = (ab: ParsedAbility, manaChoiceIndex?: number) => {
    if (!instance || !gameState) return;
    const check = canActivatePermanentAbility(
      gameState,
      instance.controllerId,
      instance,
      ab
    );
    if (!check.activatable) return;

    if (check.targetRequirements.length > 0) {
      onClose();
      onRequestAbilityTarget(instance, ab, check.targetRequirements);
      return;
    }

    onDispatch({
      type: 'ACTIVATE_ABILITY',
      playerId: instance.controllerId,
      instanceId: instance.instanceId,
      abilityId: ab.id,
      manaChoiceIndex,
    });
    onClose();
  };

  const hasAnyExecutableOption =
    Boolean(isInHand && handPlayStatus?.playable) ||
    Boolean(isInHand && cycleStatus?.cyclable) ||
    Boolean(isInGraveyard && hasFlashbackAbility && flashbackStatus?.playable) ||
    availableBattlefieldAbilities.length > 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect ${card.name}`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl rounded-t-2xl sm:rounded-xl bg-[#131823] border-t sm:border border-slate-700 shadow-2xl p-4 sm:p-5 flex flex-col md:flex-row gap-5 max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Full Card Frame */}
        <div className="flex flex-col items-center gap-2.5 shrink-0">
          <CardView
            card={card}
            instance={instance}
            gameState={gameState}
            variant="full"
          />
          {instance && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-slate-400 font-mono">
              <span>
                Zone: {instance.zone.toUpperCase()} · Owner:{' '}
                {gameState?.players[instance.ownerId].name}
              </span>
              {instance.revealedToAll && (
                <span className="px-1.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-400/60 text-[10px] font-bold text-cyan-200 uppercase">
                  Revealed
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right: Available Executable Options Only */}
        <div className="flex-1 space-y-4 min-w-0 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="min-w-0">
                <h2 className="font-display text-lg sm:text-xl font-bold text-slate-100 truncate">
                  {card.name}
                </h2>
                <p className="text-xs text-slate-400">{card.type}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close card inspector"
                className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
              >
                Close
              </button>
            </div>

            {instance && gameState ? (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                  Available Options
                </h3>

                {/* Hand Play / Cast Option */}
                {isInHand && handPlayStatus?.playable && onInitiateCastFromInspector && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onInitiateCastFromInspector(instance, 'hand');
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>
                      {card.types.includes('Land')
                        ? `Play Land: ${card.name}`
                        : `Cast ${card.name}`}
                    </span>
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-950/20">
                      {card.types.includes('Land')
                        ? 'Land Drop'
                        : handPlayStatus.effectiveBaseCost || '0'}
                    </span>
                  </button>
                )}

                {/* Hand Cycling Option */}
                {isInHand && cycleStatus?.cyclable && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CYCLE_CARD',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cycle {card.name} (Discard &amp; Draw 1)</span>
                    <span className="font-mono text-[11px]">
                      {cycleStatus.cost}
                    </span>
                  </button>
                )}

                {/* Voluntary Tabletop Reveal Option for Own Hand Card */}
                {isInHand &&
                  instance.ownerId === activeControlPlayerId &&
                  !instance.revealedToAll && (
                    <button
                      type="button"
                      onClick={() => {
                        onDispatch({
                          type: 'REVEAL_CARD',
                          playerId: instance.ownerId,
                          instanceId: instance.instanceId,
                        });
                        onClose();
                      }}
                      className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-cyan-950/70 hover:bg-cyan-900/70 border border-cyan-500/50 text-cyan-100 font-semibold text-xs flex items-center justify-between gap-3 transition-colors"
                    >
                      <span>Reveal {card.name} to Opponent</span>
                      <span className="font-mono text-[10px] uppercase text-cyan-300">
                        Public
                      </span>
                    </button>
                  )}

                {/* Graveyard Flashback Option */}
                {isInGraveyard &&
                  hasFlashbackAbility &&
                  flashbackStatus?.playable &&
                  onInitiateCastFromInspector && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onInitiateCastFromInspector(instance, 'graveyard');
                      }}
                      className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                    >
                      <span>Cast with Flashback: {card.name}</span>
                      <span className="font-mono text-[11px]">
                        {flashbackStatus.effectiveBaseCost}
                      </span>
                    </button>
                  )}

                {/* Active Counters on Permanent (CR 122) */}
                {isOnBattlefield && activeCounterEntries.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#0d1119] border border-slate-800 space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Active Counters
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeCounterEntries.map(([cType, count]) => {
                        const meta = getCounterBadgeMeta(cType, count);
                        return (
                          <span
                            key={cType}
                            title={meta.tooltip}
                            className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-mono font-semibold tabular-nums ${meta.colorClass}`}
                          >
                            {meta.label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Battlefield Legal Activated / Mana / Loyalty Abilities */}
                {availableBattlefieldAbilities.map(({ ability: ab }) => {
                  const addMana = ab.effects.find((e) => e.type === 'ADD_MANA');
                  if (
                    ab.kind === 'mana' &&
                    addMana &&
                    addMana.type === 'ADD_MANA' &&
                    addMana.options.length > 1
                  ) {
                    return (
                      <div
                        key={ab.id}
                        className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-slate-900 border border-amber-500/40"
                      >
                        <span className="text-xs font-semibold text-slate-200 mr-auto">
                          {ab.cost?.sacrificeSelf
                            ? `Sacrifice ${card.name} for Mana:`
                            : `Tap ${card.name} for Mana:`}
                        </span>
                        {addMana.options.map((opt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => handleActivate(ab, idx)}
                            className="min-h-[38px] px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-mono text-xs font-bold transition-colors"
                          >
                            Add {opt.map((c) => `{${c}}`).join('')}
                          </button>
                        ))}
                      </div>
                    );
                  }

                  const isLoyaltyAb = ab.cost?.loyaltyDelta !== undefined;
                  const loyaltyBody = isLoyaltyAb
                    ? ab.rawText
                        .replace(/^[+-−]?\d+\s*:\s*/, '')
                        .replace(/~/g, card.name)
                    : ab.rawText.replace(/~/g, card.name);

                  return (
                    <button
                      key={ab.id}
                      type="button"
                      onClick={() => handleActivate(ab)}
                      className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-lg font-bold flex items-center justify-between gap-3 transition-colors ${
                        isLoyaltyAb
                          ? 'bg-[#1c1a16] hover:bg-[#27231c] border border-amber-500/60 text-slate-100'
                          : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        {isLoyaltyAb && (
                          <LoyaltyCostShield
                            delta={ab.cost!.loyaltyDelta!}
                            size="md"
                          />
                        )}
                        <span className="text-xs font-semibold">
                          {loyaltyBody}
                        </span>
                      </span>
                      <span
                        className={`text-[11px] font-mono px-2 py-0.5 rounded shrink-0 ${
                          isLoyaltyAb
                            ? 'bg-amber-500 text-slate-950 font-bold'
                            : 'bg-slate-950/15'
                        }`}
                      >
                        {isLoyaltyAb ? 'Activate' : 'Execute'}
                      </span>
                    </button>
                  );
                })}

                {!hasAnyExecutableOption && (
                  <div className="p-3 rounded-lg bg-[#0d1119] border border-slate-800 text-xs text-slate-400">
                    No legal actions currently available for {card.name} right now.
                  </div>
                )}
              </div>
            ) : (
              gameState && (
                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'SANDBOX_SPAWN_CARD',
                        playerId: activeControlPlayerId,
                        card,
                        toZone: 'hand',
                      });
                      onClose();
                    }}
                    className="min-h-[42px] px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 whitespace-nowrap"
                  >
                    Add to Hand
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'SANDBOX_SPAWN_CARD',
                        playerId: activeControlPlayerId,
                        card,
                        toZone: 'battlefield',
                      });
                      onClose();
                    }}
                    className="min-h-[42px] px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 whitespace-nowrap"
                  >
                    Spawn on Battlefield
                  </button>
                </div>
              )
            )}
          </div>

          {/* Optional collapsed Manual Tabletop Adjustments */}
          {instance && gameState && (
            <div className="pt-3 border-t border-slate-800/80">
              <button
                type="button"
                onClick={() => setShowSandboxTools((prev) => !prev)}
                className="text-[11px] font-medium text-slate-400 hover:text-slate-200 flex items-center gap-1.5"
              >
                <span>
                  {showSandboxTools
                    ? '▾ Hide Manual Tabletop Adjustments'
                    : '▸ Manual Tabletop Adjustments'}
                </span>
              </button>

              {showSandboxTools && (
                <div className="mt-2.5 space-y-2.5 p-3 rounded-lg bg-[#0c1018] border border-slate-800">
                  {isOnBattlefield && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_TOGGLE_TAP',
                              instanceId: instance.instanceId,
                            })
                          }
                          className="min-h-[32px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                        >
                          {instance.tapped ? 'Untap' : 'Tap'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_MODIFY_COUNTER',
                              instanceId: instance.instanceId,
                              counterType: '+1/+1',
                              delta: 1,
                            })
                          }
                          className="min-h-[32px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-emerald-300"
                        >
                          +1/+1
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_MODIFY_COUNTER',
                              instanceId: instance.instanceId,
                              counterType: '-1/-1',
                              delta: 1,
                            })
                          }
                          className="min-h-[32px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-rose-300"
                        >
                          -1/-1
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onDispatch({
                              type: 'SANDBOX_CLONE_PERMANENT',
                              instanceId: instance.instanceId,
                            });
                            onClose();
                          }}
                          className="min-h-[32px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-sky-300"
                        >
                          Clone Token
                        </button>
                      </div>

                      {/* CR 122 Any-Counter Picker (Keyword, Shield, Stun, Finality, Loyalty, Lore, etc.) */}
                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label="Counter type"
                          value={selectedCounterType}
                          onChange={(e) => setSelectedCounterType(e.target.value)}
                          className="flex-1 min-h-[32px] rounded bg-[#090d14] border border-slate-700 px-2 py-1 text-xs text-slate-100"
                        >
                          {SANDBOX_COUNTER_PRESETS.map((preset) => (
                            <option key={preset.type} value={preset.type}>
                              {preset.label} Counter
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_MODIFY_COUNTER',
                              instanceId: instance.instanceId,
                              counterType: selectedCounterType,
                              delta: 1,
                            })
                          }
                          className="min-h-[32px] px-2.5 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-mono text-xs font-bold"
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_MODIFY_COUNTER',
                              instanceId: instance.instanceId,
                              counterType: selectedCounterType,
                              delta: -1,
                            })
                          }
                          className="min-h-[32px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-xs font-bold"
                        >
                          −1
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="Card sticky note"
                      placeholder="Sticky note..."
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      className="flex-1 min-h-[32px] rounded bg-[#090d14] border border-slate-700 px-2.5 py-1 text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onDispatch({
                          type: 'SANDBOX_SET_NOTE',
                          instanceId: instance.instanceId,
                          note: noteDraft,
                        })
                      }
                      className="min-h-[32px] px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
                    >
                      Save Note
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">Move to:</span>
                    {(['battlefield', 'hand', 'graveyard', 'exile'] as const).map(
                      (dest) => (
                        <button
                          key={dest}
                          type="button"
                          disabled={instance.zone === dest}
                          onClick={() => {
                            onDispatch({
                              type: 'SANDBOX_MOVE_CARD',
                              instanceId: instance.instanceId,
                              toZone: dest,
                            });
                            onClose();
                          }}
                          className="min-h-[30px] px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-[11px] text-slate-200 capitalize"
                        >
                          {dest}
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
