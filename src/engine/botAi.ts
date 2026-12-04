import { doesPermanentEnterTapped } from './conditions';
import {
  canActivatePermanentAbility,
  canCreatureAttack,
  canCreatureBlockAttacker,
  canPlayCard,
  canPlayerRespondToStackItem,
  findCardAnywhere,
  getEffectiveStats,
  getValidTargets,
  hasKeyword,
  hasPhaseStop,
  playerHasInstantSpeedPlay,
} from './gameEngine';
import { parseManaCost, planManaPayment } from './mana';
import {
  CardInstance,
  GameAction,
  GameState,
  ManaColor,
  TargetRequirement,
} from './types';

function isPureManaRitual(cardInst: CardInstance): boolean {
  const sp = cardInst.parsedAbilities.find((a) => a.kind === 'spell_effect');
  return Boolean(
    sp &&
      sp.effects.length > 0 &&
      sp.effects.every((e) => e.type === 'ADD_MANA')
  );
}

function doesExtraManaUnlockSpell(
  state: GameState,
  botId: 0 | 1,
  addedColors: ManaColor[],
  options?: {
    excludeHandId?: string;
    excludeBattlefieldId?: string;
    basePool?: Record<ManaColor, number>;
    tappedIds?: string[];
  }
): { unlocked: boolean; bestValue: number } {
  const bot = state.players[botId];
  const tappedSet = new Set(options?.tappedIds ?? []);
  const nextPool: Record<ManaColor, number> = {
    ...(options?.basePool ?? bot.manaPool),
  };
  for (const col of addedColors) {
    nextPool[col] = (nextPool[col] ?? 0) + 1;
  }

  const simBot = {
    ...bot,
    manaPool: nextPool,
    hand: options?.excludeHandId
      ? bot.hand.filter((c) => c.instanceId !== options.excludeHandId)
      : bot.hand,
    battlefield: bot.battlefield
      .filter((b) => b.instanceId !== options?.excludeBattlefieldId)
      .map((b) => (tappedSet.has(b.instanceId) ? { ...b, tapped: true } : b)),
  };
  const simPlayers: [typeof bot, typeof bot] =
    botId === 0 ? [simBot, state.players[1]] : [state.players[0], simBot];
  const simState: GameState = { ...state, players: simPlayers };

  let bestValue = 0;
  for (const card of simBot.hand) {
    if (card.card.types.includes('Land')) continue;
    if (isPureManaRitual(card)) continue;
    const textLower = (card.card.text ?? '').toLowerCase();
    if (textLower.includes('counter target')) continue;
    if (
      card.card.types.includes('Instant') &&
      textLower.includes('gets +') &&
      textLower.includes('until end of turn') &&
      !card.parsedAbilities.some((a) => Boolean(a.modes?.length))
    ) {
      continue;
    }
    const act = buildAiCastAction(simState, botId, card, 'hand');
    if (act && act.type === 'CAST_SPELL') {
      const val =
        parseManaCost(card.card.manaCost, act.xValue ?? 0).cmc +
        (act.xValue ? act.xValue * 2 : 0) +
        1;
      if (val > bestValue) bestValue = val;
    }
  }
  return { unlocked: bestValue > 0, bestValue };
}

function pickBestTargetForAi(
  state: GameState,
  aiId: 0 | 1,
  cardText: string,
  cardSubtypes: string[] | undefined,
  req: TargetRequirement,
  alreadyChosen: string[] = []
): string | null {
  const oppId: 0 | 1 = aiId === 0 ? 1 : 0;
  const candidates = getValidTargets(state, aiId, req).filter(
    (id) => !alreadyChosen.includes(id)
  );
  if (candidates.length === 0) return null;

  if (req.criteria.zone === 'stack') {
    const oppSpells = candidates.filter((sid) => {
      const stk = state.stack.find((s) => s.stackId === sid);
      return stk && stk.controllerId === oppId;
    });
    return oppSpells[0] ?? null;
  }

  if (req.criteria.zone === 'graveyard') {
    const sorted = [...candidates].sort((a, b) => {
      const ca = findCardAnywhere(state, a)?.card;
      const cb = findCardAnywhere(state, b)?.card;
      const mva = ca ? ca.card.manaValue ?? parseManaCost(ca.card.manaCost).cmc : 0;
      const mvb = cb ? cb.card.manaValue ?? parseManaCost(cb.card.manaCost).cmc : 0;
      return mvb - mva;
    });
    return sorted[0] ?? null;
  }

  const textLower = cardText.toLowerCase();
  const isHostileAura = textLower.includes("can't attack or block");
  const isBeneficial =
    !isHostileAura &&
    (req.criteria.controller === 'self' ||
      Boolean(cardSubtypes?.includes('Equipment')) ||
      (Boolean(cardSubtypes?.includes('Aura')) && textLower.includes('gets +')) ||
      textLower.includes('gets +') ||
      textLower.includes('gains double strike') ||
      textLower.includes('+1/+1 counter') ||
      textLower.includes('untap target'));

  if (isBeneficial) {
    const ownCreatures = candidates.filter((id) =>
      state.players[aiId].battlefield.some((b) => b.instanceId === id)
    );
    if (ownCreatures.length > 0) {
      ownCreatures.sort((a, b) => {
        const ca = state.players[aiId].battlefield.find((x) => x.instanceId === a)!;
        const cb = state.players[aiId].battlefield.find((x) => x.instanceId === b)!;
        return getEffectiveStats(cb, state).power - getEffectiveStats(ca, state).power;
      });
      return ownCreatures[0];
    }
    return null;
  }

  // Burn / life loss check for lethal on opponent
  const dmgMatch = textLower.match(/deals\s+(\d+)\s+damage/);
  const dmgAmount = dmgMatch ? parseInt(dmgMatch[1], 10) : 0;

  if (
    dmgAmount > 0 &&
    candidates.includes(`player_${oppId}`) &&
    state.players[oppId].life <= dmgAmount
  ) {
    return `player_${oppId}`;
  }

  const oppPerms = candidates
    .map((id) => findCardAnywhere(state, id))
    .filter(
      (loc): loc is NonNullable<typeof loc> =>
        loc !== null &&
        loc.zone === 'battlefield' &&
        loc.card.controllerId === oppId
    );

  if (oppPerms.length > 0) {
    if (dmgAmount > 0) {
      const killable = oppPerms.filter((loc) => {
        const stats = getEffectiveStats(loc.card, state);
        return stats.toughness - loc.card.damageMarked <= dmgAmount;
      });
      if (killable.length > 0) {
        killable.sort(
          (a, b) =>
            getEffectiveStats(b.card, state).power -
            getEffectiveStats(a.card, state).power
        );
        return killable[0].card.instanceId;
      }
    } else {
      oppPerms.sort(
        (a, b) =>
          getEffectiveStats(b.card, state).power +
          parseManaCost(b.card.card.manaCost).cmc -
          (getEffectiveStats(a.card, state).power +
            parseManaCost(a.card.card.manaCost).cmc)
      );
      return oppPerms[0].card.instanceId;
    }
  }

  if (candidates.includes(`player_${oppId}`)) {
    return `player_${oppId}`;
  }

  return null;
}

function pickAllTargetsForAi(
  state: GameState,
  aiId: 0 | 1,
  cardText: string,
  cardSubtypes: string[] | undefined,
  reqs: TargetRequirement[]
): string[] | null {
  const chosen: string[] = [];
  for (const req of reqs) {
    const tid = pickBestTargetForAi(
      state,
      aiId,
      cardText,
      cardSubtypes,
      req,
      chosen
    );
    if (!tid) {
      if (!req.optional) return null;
      continue;
    }
    chosen.push(tid);
  }
  return chosen;
}

function buildAiCastAction(
  state: GameState,
  botId: 0 | 1,
  candidate: CardInstance,
  fromZone: 'hand' | 'graveyard'
): GameAction | null {
  const check = canPlayCard(state, botId, candidate, fromZone);
  if (!check.playable) return null;

  // Do not cast X spells for X=0
  if (check.hasX && (check.maxX ?? 0) < 1) return null;
  const xValue = check.hasX ? check.maxX : undefined;
  const kicked = Boolean(check.canAffordKicker);

  if (check.modes && check.modes.length > 0) {
    const minModes = check.modalConfig?.countIsX
      ? Math.min(check.modes.length, xValue ?? 0)
      : check.modalConfig?.minModes ?? 1;
    const allowRepeat = Boolean(check.modalConfig?.allowRepeatModes);
    const needed = Math.max(1, minModes);
    const chosenIndices: number[] = [];
    const chosenGroups: string[][] = [];
    const legalCandidates: Array<{ index: number; targets: string[] }> = [];

    for (const m of check.modes) {
      if (!m.legal) continue;
      const targets = pickAllTargetsForAi(
        state,
        botId,
        m.mode.label,
        candidate.card.subtypes,
        m.mode.targets
      );
      if (targets !== null) {
        legalCandidates.push({ index: m.index, targets });
      }
    }

    for (const c of legalCandidates) {
      if (chosenIndices.length >= needed) break;
      chosenIndices.push(c.index);
      chosenGroups.push(c.targets);
    }
    while (allowRepeat && legalCandidates.length > 0 && chosenIndices.length < needed) {
      chosenIndices.push(legalCandidates[0].index);
      chosenGroups.push(legalCandidates[0].targets);
    }

    if (chosenIndices.length >= minModes && chosenIndices.length > 0) {
      return {
        type: 'CAST_SPELL',
        playerId: botId,
        instanceId: candidate.instanceId,
        fromZone,
        modeIndex: chosenIndices[0],
        modeIndices: chosenIndices,
        modeTargetGroups: chosenGroups,
        targetIds: chosenGroups.flat(),
        xValue,
        kicked,
      };
    }
    return null;
  }

  if (check.targetRequirements.length > 0) {
    const targets = pickAllTargetsForAi(
      state,
      botId,
      candidate.card.text ?? '',
      candidate.card.subtypes,
      check.targetRequirements
    );
    if (targets === null) return null;
    return {
      type: 'CAST_SPELL',
      playerId: botId,
      instanceId: candidate.instanceId,
      fromZone,
      targetIds: targets,
      xValue,
      kicked,
    };
  }

  return {
    type: 'CAST_SPELL',
    playerId: botId,
    instanceId: candidate.instanceId,
    fromZone,
    xValue,
    kicked,
  };
}

/**
 * Generic, modular AI decision engine: evaluates game state without hardcoded card names.
 */
export function computeNextBotAction(
  state: GameState,
  botId: 0 | 1 = 1
): GameAction | null {
  if (state.winnerId !== null) return null;
  const bot = state.players[botId];
  if (!bot.isAi) return null;
  const oppId: 0 | 1 = botId === 0 ? 1 : 0;
  const opp = state.players[oppId];

  // 1. Mulligan phase
  if (state.phase === 'mulligan') {
    if (bot.hasKeptHand) return null;
    if (bot.hand.length === 0) {
      return { type: 'KEEP_HAND', playerId: botId };
    }
    const landCount = bot.hand.filter((c) => c.card.types.includes('Land')).length;
    if ((landCount < 2 || landCount > 5) && bot.mulliganCount < 2) {
      return { type: 'MULLIGAN', playerId: botId };
    }
    return { type: 'KEEP_HAND', playerId: botId };
  }

  // 2. Stack responses (Counterspell, instant protection, or threatened creature's activated ability)
  if (state.stack.length > 0) {
    const topItem = state.stack[state.stack.length - 1];
    if (topItem.controllerId === oppId) {
      // 2a. Counterspell response against opponent's spell
      if (topItem.kind === 'spell') {
        for (const cardInst of bot.hand) {
          const check = canPlayCard(state, botId, cardInst, 'hand');
          if (
            check.playable &&
            check.targetRequirements.some((r) => r.criteria.zone === 'stack')
          ) {
            return {
              type: 'CAST_SPELL',
              playerId: botId,
              instanceId: cardInst.instanceId,
              targetIds: [topItem.stackId],
            };
          }
        }
      }

      // 2b. If opponent's top stack item threatens a permanent Bot controls, respond with its activated ability or an instant pump/indestructible spell!
      const threatenedOwn = bot.battlefield.filter((p) =>
        topItem.targetIds.includes(p.instanceId)
      );
      for (const perm of threatenedOwn) {
        for (const ab of perm.parsedAbilities) {
          if (ab.kind === 'activated' && !ab.cost?.sorcerySpeedOnly) {
            const check = canActivatePermanentAbility(state, botId, perm, ab);
            if (!check.activatable) continue;
            if (check.targetRequirements.length > 0) {
              const targets = pickAllTargetsForAi(
                state,
                botId,
                ab.rawText,
                perm.card.subtypes,
                check.targetRequirements
              );
              if (!targets) continue;
              return {
                type: 'ACTIVATE_ABILITY',
                playerId: botId,
                instanceId: perm.instanceId,
                abilityId: ab.id,
                targetIds: targets,
              };
            }
            return {
              type: 'ACTIVATE_ABILITY',
              playerId: botId,
              instanceId: perm.instanceId,
              abilityId: ab.id,
            };
          }
        }
      }

      const dealsDamageOnly = topItem.effects.every(
        (e) => e.type !== 'DESTROY_TARGET' && e.type !== 'EXILE_TARGET'
      );
      if (threatenedOwn.length > 0) {
        for (const cardInst of bot.hand) {
          if (!cardInst.card.types.includes('Instant')) continue;
          const check = canPlayCard(state, botId, cardInst, 'hand');
          if (!check.playable) continue;
          const txt = (cardInst.card.text ?? '').toLowerCase();
          if ((dealsDamageOnly && txt.includes('gets +')) || txt.includes('indestructible')) {
            const targetPerm = threatenedOwn[0];
            if (check.targetRequirements.length === 0) {
              return {
                type: 'CAST_SPELL',
                playerId: botId,
                instanceId: cardInst.instanceId,
              };
            }
            const legal = getValidTargets(
              state,
              botId,
              check.targetRequirements[0],
              cardInst.instanceId
            );
            if (legal.includes(targetPerm.instanceId)) {
              return {
                type: 'CAST_SPELL',
                playerId: botId,
                instanceId: cardInst.instanceId,
                targetIds: [targetPerm.instanceId],
              };
            }
          }
        }
      }
    }

    if (!state.autoResolveStack) {
      return null;
    }
    if (
      topItem.controllerId === botId &&
      !opp.isAi &&
      canPlayerRespondToStackItem(state, oppId, topItem)
    ) {
      return null;
    }
    return { type: 'RESOLVE_TOP_STACK' };
  }

  // Helper for Bot post-blocker combat tricks (CR 509.2)
  const tryBuildBotCombatTrick = (): GameAction | null => {
    const atkPlayer = state.players[state.activePlayerId];
    const defId: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
    const defPlayer = state.players[defId];

    // Collect Bot creatures currently engaged in combat against an opposing creature
    const engagedTargets: CardInstance[] = [];
    for (const atkId of state.combat.attackers) {
      const atk = atkPlayer.battlefield.find((c) => c.instanceId === atkId);
      if (!atk) continue;
      const blkIds = state.combat.blockers[atkId] ?? [];
      const blks = blkIds
        .map((id) => defPlayer.battlefield.find((b) => b.instanceId === id))
        .filter((b): b is CardInstance => Boolean(b));
      if (blks.length === 0) continue;

      if (state.activePlayerId === botId) {
        const myS = getEffectiveStats(atk, state);
        const totalBlkPwr = blks.reduce(
          (s, b) => s + getEffectiveStats(b, state).power,
          0
        );
        const firstBlkTgh = getEffectiveStats(blks[0], state).toughness;
        if (totalBlkPwr >= myS.toughness || myS.power < firstBlkTgh) {
          engagedTargets.push(atk);
        }
      } else {
        const atkS = getEffectiveStats(atk, state);
        for (const blk of blks) {
          const myS = getEffectiveStats(blk, state);
          if (atkS.power >= myS.toughness || myS.power < atkS.toughness) {
            engagedTargets.push(blk);
          }
        }
      }
    }

    if (engagedTargets.length === 0) return null;
    const bestPerm = engagedTargets[0];

    for (const c of bot.hand) {
      if (!c.card.types.includes('Instant')) continue;
      const chk = canPlayCard(state, botId, c, 'hand');
      if (!chk.playable) continue;
      const txt = (c.card.text ?? '').toLowerCase();
      if (
        !txt.includes('gets +') &&
        !txt.includes('double strike') &&
        !txt.includes('indestructible')
      ) {
        continue;
      }
      if (chk.targetRequirements.length === 0) {
        return {
          type: 'CAST_SPELL',
          playerId: botId,
          instanceId: c.instanceId,
        };
      }
      const legal = getValidTargets(
        state,
        botId,
        chk.targetRequirements[0],
        c.instanceId
      );
      if (legal.includes(bestPerm.instanceId)) {
        return {
          type: 'CAST_SPELL',
          playerId: botId,
          instanceId: c.instanceId,
          targetIds: [bestPerm.instanceId],
        };
      }
    }
    return null;
  };

  // 3. Defending combat blockers assignment & post-blocker tricks
  if (state.phase === 'combat_blockers' && state.activePlayerId === oppId) {
    if (state.blockersDeclaredPaused) {
      const trick = tryBuildBotCombatTrick();
      if (trick) return trick;
      if (
        !opp.isAi &&
        (playerHasInstantSpeedPlay(state, oppId) ||
          hasPhaseStop(state, 'combat_blockers'))
      ) {
        return null;
      }
      return { type: 'ADVANCE_PHASE' };
    }

    const assignedBlockers = new Set(
      Object.values(state.combat.blockers).flat()
    );

    for (const atkId of state.combat.attackers) {
      if ((state.combat.blockers[atkId] ?? []).length > 0) continue;
      const attacker = opp.battlefield.find((c) => c.instanceId === atkId);
      if (!attacker) continue;
      const atkStats = getEffectiveStats(attacker, state);

      const availableBlockers = bot.battlefield.filter(
        (b) =>
          !assignedBlockers.has(b.instanceId) &&
          canCreatureBlockAttacker(state, b, attacker)
      );
      if (availableBlockers.length === 0) continue;

      const incomingTotal = state.combat.attackers.reduce((sum, id) => {
        const c = opp.battlefield.find((x) => x.instanceId === id);
        return sum + (c ? getEffectiveStats(c, state).power : 0);
      }, 0);

      for (const blk of availableBlockers) {
        const blkStats = getEffectiveStats(blk, state);
        const killsAttacker =
          blkStats.power >= atkStats.toughness ||
          hasKeyword(blk, state, 'Deathtouch');
        const survives = blkStats.toughness > atkStats.power;

        if (
          (killsAttacker && survives) ||
          (killsAttacker && atkStats.power >= blkStats.power) ||
          incomingTotal >= bot.life ||
          atkStats.power >= 4
        ) {
          return {
            type: 'ASSIGN_BLOCKER',
            blockerId: blk.instanceId,
            attackerId: atkId,
          };
        }
      }
    }

    if (
      tryBuildBotCombatTrick() !== null ||
      (!opp.isAi &&
        (playerHasInstantSpeedPlay(state, oppId) ||
          hasPhaseStop(state, 'combat_blockers')))
    ) {
      return { type: 'PASS_BLOCKER_PRIORITY' };
    }

    return { type: 'ADVANCE_PHASE' };
  }

  if (state.activePlayerId !== botId) return null;

  // 4. Bot Main Phases (Main 1 & Main 2)
  if (state.phase === 'main1' || state.phase === 'main2') {
    // 4a. Play a land if available
    if (bot.landsPlayedThisTurn < bot.maxLandsPerTurn) {
      const playableLands = bot.hand.filter(
        (c) =>
          c.card.types.includes('Land') && canPlayCard(state, botId, c).playable
      );
      if (playableLands.length > 0) {
        playableLands.sort((a, b) => {
          const aTapped = doesPermanentEnterTapped(state, a) ? 1 : 0;
          const bTapped = doesPermanentEnterTapped(state, b) ? 1 : 0;
          return aTapped - bTapped;
        });
        return {
          type: 'PLAY_LAND',
          playerId: botId,
          instanceId: playableLands[0].instanceId,
        };
      }
    }

    // 4b. Activate loyalty abilities on Planeswalkers, Equip unattached Equipment, or crack Fetchlands (SEARCH_LIBRARY)
    for (const perm of bot.battlefield) {
      for (const ab of perm.parsedAbilities) {
        const isLoyalty = ab.kind === 'activated' && ab.cost?.loyaltyDelta !== undefined;
        const isUnattachedEquip =
          ab.kind === 'activated' &&
          perm.card.subtypes?.includes('Equipment') &&
          !perm.attachedToId;
        const isFetchland =
          ab.kind === 'activated' &&
          ab.effects.some((e) => e.type === 'SEARCH_LIBRARY');
        if (!isLoyalty && !isUnattachedEquip && !isFetchland) continue;

        const check = canActivatePermanentAbility(state, botId, perm, ab);
        if (check.activatable) {
          if (check.targetRequirements.length > 0) {
            const targets = pickAllTargetsForAi(
              state,
              botId,
              ab.rawText,
              perm.card.subtypes,
              check.targetRequirements
            );
            if (!targets) continue;
            return {
              type: 'ACTIVATE_ABILITY',
              playerId: botId,
              instanceId: perm.instanceId,
              abilityId: ab.id,
              targetIds: targets,
            };
          }
          return {
            type: 'ACTIVATE_ABILITY',
            playerId: botId,
            instanceId: perm.instanceId,
            abilityId: ab.id,
          };
        }
      }
    }

    // 4c. Cast best highest-CMC playable spell in hand
    const castCandidates = bot.hand.filter((c) => {
      if (c.card.types.includes('Land')) return false;
      const textLower = (c.card.text ?? '').toLowerCase();
      if (textLower.includes('counter target')) return false;
      if (
        c.card.types.includes('Instant') &&
        textLower.includes('gets +') &&
        textLower.includes('until end of turn') &&
        !c.parsedAbilities.some((a) => Boolean(a.modes?.length))
      ) {
        return false;
      }
      if (
        textLower.includes('destroy all creatures') &&
        bot.battlefield.filter((b) => b.card.types.includes('Creature')).length >=
          opp.battlefield.filter((b) => b.card.types.includes('Creature')).length
      ) {
        return false;
      }
      const chk = canPlayCard(state, botId, c, 'hand');
      if (!chk.playable) return false;
      // Don't burn pure mana rituals (e.g. Dark Ritual) unless the extra mana enables a real follow-up spell
      if (isPureManaRitual(c)) {
        const sp = c.parsedAbilities.find((a) => a.kind === 'spell_effect');
        const addMana = sp?.effects.find((e) => e.type === 'ADD_MANA');
        if (!addMana || addMana.type !== 'ADD_MANA') return false;
        const pay = planManaPayment(chk.effectiveBaseCost ?? c.card.manaCost, bot);
        if (!pay.playable) return false;
        const added = addMana.options[0] ?? [];
        const sim = doesExtraManaUnlockSpell(state, botId, added, {
          excludeHandId: c.instanceId,
          basePool: pay.remainingPool,
          tappedIds: pay.tappedSourceIds,
        });
        return sim.unlocked;
      }
      return true;
    });

    castCandidates.sort(
      (a, b) =>
        parseManaCost(b.card.manaCost).cmc - parseManaCost(a.card.manaCost).cmc
    );

    for (const candidate of castCandidates) {
      const action = buildAiCastAction(state, botId, candidate, 'hand');
      if (action) return action;
    }

    // 4c-ii. Crack sacrifice-self mana sources (e.g. Black Lotus) when doing so unlocks a castable spell in hand
    for (const perm of bot.battlefield) {
      if (perm.isFaceDown) continue;
      for (const ab of perm.parsedAbilities) {
        if (ab.kind !== 'mana' || !ab.cost?.sacrificeSelf) continue;
        if (!canActivatePermanentAbility(state, botId, perm, ab).activatable) continue;
        const addMana = ab.effects.find((e) => e.type === 'ADD_MANA');
        if (!addMana || addMana.type !== 'ADD_MANA') continue;

        let bestOptIdx = -1;
        let bestVal = 0;
        for (let i = 0; i < addMana.options.length; i++) {
          const sim = doesExtraManaUnlockSpell(state, botId, addMana.options[i], {
            excludeBattlefieldId: perm.instanceId,
          });
          if (sim.unlocked && sim.bestValue > bestVal) {
            bestVal = sim.bestValue;
            bestOptIdx = i;
          }
        }
        if (bestOptIdx >= 0) {
          return {
            type: 'ACTIVATE_ABILITY',
            playerId: botId,
            instanceId: perm.instanceId,
            abilityId: ab.id,
            manaChoiceIndex: bestOptIdx,
          };
        }
      }
    }

    // 4d. Cast Flashback spells from graveyard if mana remains
    for (const gyCard of bot.graveyard) {
      const action = buildAiCastAction(state, botId, gyCard, 'graveyard');
      if (action) return action;
    }

    return { type: 'ADVANCE_PHASE' };
  }

  // 5. Bot Beginning of Combat & Declare Attackers
  if (state.phase === 'combat_attackers') {
    if (state.attackersDeclaredPaused) {
      if (
        !opp.isAi &&
        (hasPhaseStop(state, 'combat_attackers') ||
          (!state.autoResolveStack && playerHasInstantSpeedPlay(state, oppId)))
      ) {
        return null;
      }
      return { type: 'ADVANCE_PHASE' };
    }

    // CR 507.2: Yield at Beginning of Combat before declaring attackers if human holds an instant/ability or set a stop!
    if (
      state.combat.attackers.length === 0 &&
      !state.combatBeginPriorityPassed &&
      !opp.isAi &&
      (playerHasInstantSpeedPlay(state, oppId) ||
        hasPhaseStop(state, 'combat_attackers'))
    ) {
      return null;
    }

    const oppUntappedBlockers = opp.battlefield.filter(
      (b) => b.card.types.includes('Creature') && !b.tapped
    );

    for (const perm of bot.battlefield) {
      if (!canCreatureAttack(state, perm)) continue;
      if (state.combat.attackers.includes(perm.instanceId)) continue;

      const myStats = getEffectiveStats(perm, state);
      if (myStats.power <= 0) continue;

      const possibleBlockers = oppUntappedBlockers.filter((b) =>
        canCreatureBlockAttacker(state, b, perm)
      );

      const safeAttack =
        possibleBlockers.length === 0 ||
        hasKeyword(perm, state, 'Vigilance') ||
        hasKeyword(perm, state, 'Deathtouch') ||
        possibleBlockers.every((b) => {
          const bs = getEffectiveStats(b, state);
          return bs.power < myStats.toughness || myStats.power >= bs.toughness;
        });

      if (safeAttack) {
        return { type: 'TOGGLE_ATTACKER', instanceId: perm.instanceId };
      }
    }

    return { type: 'ADVANCE_PHASE' };
  }

  // 6. When Bot is attacking and it is Declare Blockers step:
  //    - Before blockers are confirmed (!blockersDeclaredPaused): wait for human defender to declare blockers.
  //    - After blockers are confirmed (blockersDeclaredPaused): Bot may cast a combat trick, then yield if human has instant plays!
  if (state.phase === 'combat_blockers') {
    if (!state.blockersDeclaredPaused) {
      if (!opp.isAi) {
        return null;
      }
      return { type: 'ADVANCE_PHASE' };
    }

    const trick = tryBuildBotCombatTrick();
    if (trick) return trick;

    if (
      !opp.isAi &&
      (playerHasInstantSpeedPlay(state, oppId) ||
        hasPhaseStop(state, 'combat_blockers'))
    ) {
      return null;
    }
    return { type: 'ADVANCE_PHASE' };
  }

  if (state.phase === 'untap') {
    return { type: 'ADVANCE_PHASE' };
  }

  if (
    state.phase === 'upkeep' ||
    state.phase === 'draw' ||
    state.phase === 'combat_damage' ||
    state.phase === 'end'
  ) {
    const humanHoldsPriority =
      !opp.isAi &&
      (hasPhaseStop(state, state.phase) ||
        ((state.phase === 'combat_damage' ||
          state.phase === 'end' ||
          !state.autoResolveStack) &&
          playerHasInstantSpeedPlay(state, oppId)));
    if (humanHoldsPriority) {
      return null;
    }
    return { type: 'ADVANCE_PHASE' };
  }

  return null;
}

