import React, { useState } from 'react';
import {
  getCounterBadgeMeta,
  SANDBOX_COUNTER_PRESETS,
} from '../engine/counters';
import {
  canActivatePermanentAbility,
  canCycleCard,
  canPlayCard,
  getEffectiveStats,
} from '../engine/gameEngine';
import {
  canCastOrActivateCost,
  getEffectiveAddManaOptions,
} from '../engine/mana';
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
    fromZone: 'hand' | 'graveyard' | 'exile'
  ) => void;
  onInspectCard?: (instance: CardInstance) => void;
  returnToZoneLabel?: string;
  onReturnToZone?: () => void;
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
  onInspectCard,
  returnToZoneLabel,
  onReturnToZone,
}) => {
  const abilities = instance ? instance.parsedAbilities : parseCardOracle(card);
  const isOnBattlefield = instance?.zone === 'battlefield';
  const isInHand = instance?.zone === 'hand';
  const isInGraveyard = instance?.zone === 'graveyard';
  const isInExile = instance?.zone === 'exile';
  const [noteDraft, setNoteDraft] = useState<string>(instance?.customNote ?? '');

  const [showSandboxTools, setShowSandboxTools] = useState(false);
  const [selectedCounterType, setSelectedCounterType] = useState<string>(
    card.types.includes('Planeswalker') ? 'loyalty' : '+1/+1'
  );
  const activeCounterEntries = Object.entries(instance?.counters ?? {}).filter(
    ([, count]) => count > 0
  );

  const ownerPlayer =
    instance && gameState ? gameState.players[instance.ownerId] : null;
  const controllerPlayer =
    instance && gameState ? gameState.players[instance.controllerId] : null;

  const isSorceryTiming = Boolean(
    gameState &&
      instance &&
      gameState.activePlayerId === instance.ownerId &&
      (gameState.phase === 'main1' || gameState.phase === 'main2') &&
      gameState.stack.length === 0 &&
      !gameState.pendingChoice &&
      gameState.winnerId === null
  );

  const isGameActive = Boolean(
    gameState &&
      gameState.winnerId === null &&
      gameState.phase !== 'mulligan' &&
      gameState.phase !== 'untap' &&
      !gameState.pendingChoice
  );

  const handPlayStatus =
    isInHand && instance && gameState
      ? canPlayCard(gameState, instance.ownerId, instance, 'hand')
      : null;

  const cycleStatus =
    isInHand && instance && gameState
      ? canCycleCard(gameState, instance.ownerId, instance)
      : null;

  const graveyardPlayStatus =
    isInGraveyard && instance && gameState
      ? canPlayCard(gameState, instance.ownerId, instance, 'graveyard')
      : null;

  const exilePlayStatus =
    isInExile && instance && gameState
      ? canPlayCard(gameState, instance.ownerId, instance, 'exile')
      : null;

  const hasFlashbackAbility = abilities.some(
    (a) => a.kind === 'alt_cost_flashback'
  );
  const escapeAb = abilities.find((a) => a.kind === 'alt_cost_escape');
  const jumpStartAb = abilities.find((a) => a.kind === 'alt_cost_jump_start');
  const unearthAb = abilities.find((a) => a.kind === 'alt_cost_unearth');
  const evokeAb = abilities.find((a) => a.kind === 'alt_cost_evoke');
  const dashAb = abilities.find((a) => a.kind === 'alt_cost_dash');
  const blitzAb = abilities.find((a) => a.kind === 'alt_cost_blitz');
  const buybackAb = abilities.find((a) => a.kind === 'alt_cost_buyback');
  const suspendAb = abilities.find((a) => a.kind === 'alt_cost_suspend');
  const foretellAb = abilities.find((a) => a.kind === 'alt_cost_foretell');
  const plotAb = abilities.find((a) => a.kind === 'alt_cost_plot');
  const morphAb = abilities.find((a) => a.kind === 'alt_cost_morph');
  const disguiseAb = abilities.find((a) => a.kind === 'alt_cost_disguise');
  const crewAb = abilities.find((a) => a.kind === 'activated_crew');
  const saddleAb = abilities.find((a) => a.kind === 'activated_saddle');

  const canSuspend = Boolean(
    isInHand &&
      isSorceryTiming &&
      suspendAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(suspendAb.altCost, ownerPlayer)
  );
  const canForetell = Boolean(
    isInHand &&
      isSorceryTiming &&
      foretellAb &&
      ownerPlayer &&
      canCastOrActivateCost('{2}', ownerPlayer)
  );
  const canPlot = Boolean(
    isInHand &&
      isSorceryTiming &&
      plotAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(plotAb.altCost, ownerPlayer)
  );
  const canEvoke = Boolean(
    isInHand &&
      isSorceryTiming &&
      evokeAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(evokeAb.altCost, ownerPlayer)
  );
  const canDash = Boolean(
    isInHand &&
      isSorceryTiming &&
      dashAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(dashAb.altCost, ownerPlayer)
  );
  const canBlitz = Boolean(
    isInHand &&
      isSorceryTiming &&
      blitzAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(blitzAb.altCost, ownerPlayer)
  );
  const canBuyback = Boolean(
    isInHand &&
      handPlayStatus?.playable &&
      buybackAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(
        `${card.manaCost ?? ''}${buybackAb.altCost}`,
        ownerPlayer
      )
  );
  const canCastFaceDown = Boolean(
    isInHand &&
      isSorceryTiming &&
      (morphAb || disguiseAb) &&
      ownerPlayer &&
      canCastOrActivateCost('{3}', ownerPlayer)
  );
  const canUnearth = Boolean(
    isInGraveyard &&
      isSorceryTiming &&
      unearthAb?.altCost &&
      ownerPlayer &&
      canCastOrActivateCost(unearthAb.altCost, ownerPlayer)
  );
  const canEscape = Boolean(
    isInGraveyard &&
      isSorceryTiming &&
      escapeAb?.altCost &&
      ownerPlayer &&
      ownerPlayer.graveyard.filter((g) => g.instanceId !== instance?.instanceId)
        .length >= (escapeAb.altParam ?? 3) &&
      canCastOrActivateCost(escapeAb.altCost, ownerPlayer)
  );
  const canJumpStart = Boolean(
    isInGraveyard &&
      isGameActive &&
      jumpStartAb &&
      ownerPlayer &&
      ownerPlayer.hand.length >= 1 &&
      canCastOrActivateCost(card.manaCost, ownerPlayer)
  );

  // Crew / Saddle total available untapped creature power
  const availableCrewPower =
    isOnBattlefield && instance && gameState && controllerPlayer
      ? controllerPlayer.battlefield
          .filter(
            (c) =>
              c.instanceId !== instance.instanceId &&
              !c.tapped &&
              !c.phasedOut &&
              (c.card.types.includes('Creature') ||
                c.isFaceDown ||
                c.crewedUntilEndOfTurn)
          )
          .reduce(
            (sum, c) => sum + Math.max(0, getEffectiveStats(c, gameState).power),
            0
          )
      : 0;

  const canCrew = Boolean(
    isOnBattlefield &&
      isGameActive &&
      crewAb &&
      instance &&
      !instance.phasedOut &&
      !instance.crewedUntilEndOfTurn &&
      availableCrewPower >= (crewAb.altParam ?? 1)
  );
  const canSaddle = Boolean(
    isOnBattlefield &&
      isSorceryTiming &&
      saddleAb &&
      instance &&
      !instance.phasedOut &&
      !instance.isSaddled &&
      availableCrewPower >= (saddleAb.altParam ?? 1)
  );
  const canTurnFaceUp = Boolean(
    isOnBattlefield &&
      isGameActive &&
      instance?.isFaceDown &&
      instance.faceDownTurnUpCost &&
      controllerPlayer &&
      canCastOrActivateCost(instance.faceDownTurnUpCost, controllerPlayer)
  );

  // Filter battlefield abilities strictly to ONLY those that are currently legal/activatable
  const checkedBattlefieldAbilities =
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
      : [];

  const availableBattlefieldAbilities = checkedBattlefieldAbilities.filter(
    (item) => item.check.activatable
  );

  const unavailableGrantedAbilities = checkedBattlefieldAbilities.filter(
    (item) => !item.check.activatable && item.ability.id.startsWith('granted_')
  );

  const sagaChaptersOnCard =
    isOnBattlefield && !instance?.isFaceDown && card.subtypes?.includes('Saga')
      ? Array.from(
          new Set(
            abilities.flatMap((a) => a.sagaChapters ?? [])
          )
        ).sort((a, b) => a - b)
      : [];
  const currentLoreCount = instance?.counters?.lore ?? 0;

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
    canSuspend ||
    canForetell ||
    canPlot ||
    canEvoke ||
    canDash ||
    canBlitz ||
    canBuyback ||
    canCastFaceDown ||
    Boolean(isInGraveyard && hasFlashbackAbility && graveyardPlayStatus?.playable) ||
    canUnearth ||
    canEscape ||
    canJumpStart ||
    Boolean(isInExile && exilePlayStatus?.playable) ||
    canCrew ||
    canSaddle ||
    canTurnFaceUp ||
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

                {/* Hand Cycling / Typecycling Option */}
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
                    <span>
                      {cycleStatus.isTypecycling
                        ? `Typecycle ${card.name} (Discard & Search)`
                        : `Cycle ${card.name} (Discard & Draw 1)`}
                    </span>
                    <span className="font-mono text-[11px]">
                      {cycleStatus.cost}
                    </span>
                  </button>
                )}

                {/* Hand Alternate Cast & Special Action Keyword Options */}
                {canEvoke && evokeAb && (
                  <button
                    type="button"
                    data-testid="evoke-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'hand',
                        evoke: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cast with Evoke (Sacrifice on ETB)</span>
                    <span className="font-mono text-[11px]">{evokeAb.altCost}</span>
                  </button>
                )}
                {canDash && dashAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'hand',
                        dash: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cast with Dash (Haste, bounce at End Step)</span>
                    <span className="font-mono text-[11px]">{dashAb.altCost}</span>
                  </button>
                )}
                {canBlitz && blitzAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'hand',
                        blitz: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cast with Blitz (Haste, sac &amp; draw at End Step)</span>
                    <span className="font-mono text-[11px]">{blitzAb.altCost}</span>
                  </button>
                )}
                {canBuyback && buybackAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'hand',
                        buyback: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cast with Buyback (Return to Hand)</span>
                    <span className="font-mono text-[11px]">+{buybackAb.altCost}</span>
                  </button>
                )}
                {canCastFaceDown && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'hand',
                        faceDown: disguiseAb ? 'disguise' : 'morph',
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 border border-amber-400/50 text-amber-100 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>
                      Cast Face Down ({disguiseAb ? 'Disguise 2/2 Ward {2}' : 'Morph 2/2'})
                    </span>
                    <span className="font-mono text-[11px]">{'{3}'}</span>
                  </button>
                )}
                {canSuspend && suspendAb && (
                  <button
                    type="button"
                    data-testid="suspend-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'SUSPEND_CARD',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>
                      Suspend {suspendAb.altParam ?? 1} (Exile with Time Counters)
                    </span>
                    <span className="font-mono text-[11px]">{suspendAb.altCost}</span>
                  </button>
                )}
                {canForetell && (
                  <button
                    type="button"
                    data-testid="foretell-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'FORETELL_CARD',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Foretell (Exile Face Down for Later Turn)</span>
                    <span className="font-mono text-[11px]">{'{2}'}</span>
                  </button>
                )}
                {canPlot && plotAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'PLOT_CARD',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Plot (Exile Now, Cast Free on Later Turn)</span>
                    <span className="font-mono text-[11px]">{plotAb.altCost}</span>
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

                {/* Graveyard Flashback / Unearth / Escape / Jump-start Options */}
                {isInGraveyard &&
                  hasFlashbackAbility &&
                  graveyardPlayStatus?.playable &&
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
                        {graveyardPlayStatus.effectiveBaseCost}
                      </span>
                    </button>
                  )}
                {canUnearth && unearthAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'UNEARTH_CARD',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Unearth (Haste, exile at End Step)</span>
                    <span className="font-mono text-[11px]">{unearthAb.altCost}</span>
                  </button>
                )}
                {canEscape && escapeAb && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'graveyard',
                        escape: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>
                      Cast with Escape (Exile {escapeAb.altParam ?? 3} from Graveyard)
                    </span>
                    <span className="font-mono text-[11px]">{escapeAb.altCost}</span>
                  </button>
                )}
                {canJumpStart && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({
                        type: 'CAST_SPELL',
                        playerId: instance.ownerId,
                        instanceId: instance.instanceId,
                        fromZone: 'graveyard',
                        jumpStart: true,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Cast with Jump-start (Discard 1 Card)</span>
                    <span className="font-mono text-[11px]">{card.manaCost || '0'}</span>
                  </button>
                )}

                {/* Exile Casting Options (Foretold / Plotted) & Suspended Status */}
                {isInExile && exilePlayStatus?.playable && onInitiateCastFromInspector && (
                  <button
                    type="button"
                    data-testid="cast-from-exile-btn"
                    onClick={() => {
                      onClose();
                      onInitiateCastFromInspector(instance, 'exile');
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>
                      {instance.plottedTurn !== undefined
                        ? `Cast Plotted Spell Free: ${card.name}`
                        : `Cast Foretold Spell: ${card.name}`}
                    </span>
                    <span className="font-mono text-[11px]">
                      {exilePlayStatus.effectiveBaseCost || 'Free'}
                    </span>
                  </button>
                )}
                {isInExile && instance.suspended && (
                  <div className="p-2.5 rounded-lg bg-sky-950/50 border border-sky-500/40 text-xs text-sky-200 font-mono">
                    Suspended · Time counters remaining:{' '}
                    {instance.counters?.time ?? 0} (casts free when last counter is removed)
                  </div>
                )}
                {isInExile && instance && gameState && (() => {
                  const sourcePerm = instance.exiledByInstanceId
                    ? [
                        ...gameState.players[0].battlefield,
                        ...gameState.players[1].battlefield,
                        ...gameState.players[0].graveyard,
                        ...gameState.players[1].graveyard,
                      ].find((b) => b.instanceId === instance.exiledByInstanceId)
                    : undefined;
                  return (
                    <div
                      data-testid="inspector-exile-status"
                      className="p-2.5 rounded-lg bg-cyan-950/40 border border-cyan-500/40 text-xs text-cyan-100 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="font-semibold text-cyan-200">
                          {sourcePerm
                            ? `Exiled with ${sourcePerm.card.name}`
                            : 'Currently in Exile'}
                          {instance.isFaceDown ? ' (Face Down)' : ''}
                        </div>
                        <div className="text-[11px] text-slate-300">
                          Owner: {ownerPlayer?.name ?? `Player ${instance.ownerId + 1}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {sourcePerm && onInspectCard && (
                          <button
                            type="button"
                            data-testid="inspect-exile-source-btn"
                            onClick={() => onInspectCard(sourcePerm)}
                            className="min-h-[34px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-cyan-500/40 text-[11px] font-semibold text-cyan-200 whitespace-nowrap"
                          >
                            Inspect {sourcePerm.card.name}
                          </button>
                        )}
                        {onReturnToZone && returnToZoneLabel && (
                          <button
                            type="button"
                            data-testid="back-to-zone-btn"
                            onClick={onReturnToZone}
                            className="min-h-[34px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                          >
                            ← {returnToZoneLabel}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Battlefield Crew / Saddle / Turn Face Up Controls */}
                {canCrew && crewAb && (
                  <button
                    type="button"
                    data-testid="crew-vehicle-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'CREW_VEHICLE',
                        playerId: instance.controllerId,
                        vehicleId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Crew {crewAb.altParam ?? 1} (Tap creatures, becomes Artifact Creature)</span>
                    <span className="font-mono text-[11px]">Power ≥ {crewAb.altParam ?? 1}</span>
                  </button>
                )}
                {canSaddle && saddleAb && (
                  <button
                    type="button"
                    data-testid="saddle-mount-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'SADDLE_MOUNT',
                        playerId: instance.controllerId,
                        mountId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Saddle {saddleAb.altParam ?? 1} (Tap creatures)</span>
                    <span className="font-mono text-[11px]">Power ≥ {saddleAb.altParam ?? 1}</span>
                  </button>
                )}
                {canTurnFaceUp && (
                  <button
                    type="button"
                    data-testid="turn-face-up-btn"
                    onClick={() => {
                      onDispatch({
                        type: 'TURN_FACE_UP',
                        playerId: instance.controllerId,
                        instanceId: instance.instanceId,
                      });
                      onClose();
                    }}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-bold text-xs flex items-center justify-between gap-3 transition-colors"
                  >
                    <span>Turn Face Up ({card.name})</span>
                    <span className="font-mono text-[11px]">
                      {instance.faceDownTurnUpCost}
                    </span>
                  </button>
                )}

                {/* Saga Chapter Progress */}
                {sagaChaptersOnCard.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#0d1119] border border-amber-500/30 space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                      <span>Saga Chapters</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        Lore {currentLoreCount} / {sagaChaptersOnCard[sagaChaptersOnCard.length - 1]}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {sagaChaptersOnCard.map((ch) => {
                        const roman = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'][ch] ?? String(ch);
                        const isActive = currentLoreCount >= ch;
                        const isCurrent = currentLoreCount === ch;
                        return (
                          <span
                            key={ch}
                            className={`px-2 py-0.5 rounded border text-[11px] font-mono font-bold ${
                              isCurrent
                                ? 'bg-amber-500 text-slate-950 border-amber-400'
                                : isActive
                                ? 'bg-amber-950/60 text-amber-200 border-amber-500/50'
                                : 'bg-slate-900 text-slate-500 border-slate-800'
                            }`}
                          >
                            {roman}
                          </span>
                        );
                      })}
                    </div>
                  </div>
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

                {/* Exiled / Imprinted Cards Linked to This Permanent */}
                {isOnBattlefield && instance && gameState && (() => {
                  const linkedExiled = [
                    ...gameState.players[0].exile,
                    ...gameState.players[1].exile,
                  ].filter((c) => c.exiledByInstanceId === instance.instanceId);
                  if (linkedExiled.length === 0) return null;
                  return (
                    <div
                      data-testid="linked-exiled-cards"
                      className="p-2.5 rounded-lg bg-cyan-950/35 border border-cyan-500/40 space-y-2"
                    >
                      <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                        <span>Exiled / Imprinted with {card.name}</span>
                        <span className="font-mono tabular-nums text-cyan-200">
                          {linkedExiled.length} card{linkedExiled.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {linkedExiled.map((exCard) => (
                          <div
                            key={exCard.instanceId}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0c111a] border border-cyan-500/30"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-100 truncate">
                                {exCard.card.name}
                                {exCard.isFaceDown ? ' (Face Down)' : ''}
                              </div>
                              <div className="text-[10px] font-mono text-slate-400 truncate">
                                {exCard.card.type}
                                {exCard.card.manaCost ? ` · ${exCard.card.manaCost}` : ''}
                              </div>
                            </div>
                            {onInspectCard && (
                              <button
                                type="button"
                                data-testid={`inspect-linked-exile-${exCard.instanceId}`}
                                onClick={() => onInspectCard(exCard)}
                                className="min-h-[32px] px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-[11px] whitespace-nowrap shrink-0"
                              >
                                Inspect
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Battlefield Legal Activated / Mana / Loyalty Abilities */}
                {availableBattlefieldAbilities.map(({ ability: ab }) => {
                  const addMana = ab.effects.find((e) => e.type === 'ADD_MANA');
                  const effectiveManaOptions =
                    addMana && addMana.type === 'ADD_MANA' && instance && gameState
                      ? getEffectiveAddManaOptions(addMana, instance.instanceId, [
                          gameState.players[0].exile,
                          gameState.players[1].exile,
                        ])
                      : addMana && addMana.type === 'ADD_MANA'
                      ? addMana.options
                      : null;

                  if (
                    ab.kind === 'mana' &&
                    addMana &&
                    addMana.type === 'ADD_MANA' &&
                    effectiveManaOptions &&
                    effectiveManaOptions.length > 1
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
                        {effectiveManaOptions.map((opt, idx) => (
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
                  const liveManaBadge =
                    ab.kind === 'mana' &&
                    effectiveManaOptions &&
                    effectiveManaOptions.length === 1
                      ? `Add ${effectiveManaOptions[0].map((c) => `{${c}}`).join('')}`
                      : null;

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
                        {isLoyaltyAb ? 'Activate' : liveManaBadge ?? 'Execute'}
                      </span>
                    </button>
                  );
                })}

                {unavailableGrantedAbilities.map(({ ability: ab, check }) => (
                  <div
                    key={ab.id}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-slate-900/80 border border-slate-800 text-slate-400 flex items-center justify-between gap-3"
                  >
                    <span className="text-xs leading-snug min-w-0">
                      {ab.rawText.replace(/~/g, card.name)}
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0 whitespace-nowrap">
                      {check.reason ?? 'Unavailable'}
                    </span>
                  </div>
                ))}

                {!hasAnyExecutableOption && unavailableGrantedAbilities.length === 0 && (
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
