import {
  doesPermanentEnterTapped,
  evaluateBoardCondition,
} from './conditions';
import {
  addCounterToRecord,
  extractKeywordsFromCounters,
  getCounterCount,
  getTotalCounterCount,
  hasAnyCounter,
  normalizeCounterType,
  proliferateRecord,
  removeCountersFromRecord,
  sumPtCounterModifiers,
} from './counters';
import {
  matchesLibraryFilter,
  normalizeLibraryFilter,
} from './libraryOps';
import {
  combineManaCosts,
  computeMaxAffordableX,
  emptyManaPool,
  parseManaCost,
  planManaPayment,
} from './mana';
import { parseCardOracle } from './oracleParser';
import {
  AtomicCard,
  CardInstance,
  DynamicStatSource,
  EffectAtom,
  GameAction,
  GameMode,
  GameState,
  ManaColor,
  ParsedAbility,
  PlayerState,
  QuantityExpr,
  RevealCardOutcome,
  RevealEventCard,
  SpellMode,
  StackItem,
  TargetRequirement,
  TriggerEvent,
  TurnPhase,
  ZoneType,
} from './types';

export interface EffectiveStats {
  power: number;
  toughness: number;
  loyalty: number;
  keywords: string[];
}

export interface PlayabilityResult {
  playable: boolean;
  reason?: string;
  targetRequirements: TargetRequirement[];
  modes?: Array<{ index: number; mode: SpellMode; legal: boolean }>;
  hasX?: boolean;
  maxX?: number;
  kickerCost?: string;
  canAffordKicker?: boolean;
  effectiveBaseCost?: string;
}

function cloneGameState(s: GameState): GameState {
  return structuredClone(s);
}

function shuffleInPlace<T>(arr: T[], rng: () => number = Math.random): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  for (const item of arr) {
    if (item && typeof item === 'object' && 'revealedToAll' in item) {
      (item as unknown as CardInstance).revealedToAll = false;
    }
  }
  return arr;
}

function makeCardInstance(
  uid: number,
  ownerId: 0 | 1,
  card: AtomicCard,
  zone: ZoneType,
  isToken = false
): CardInstance {
  const counters: Record<string, number> = {};
  if (card.loyalty && /^\d+$/.test(card.loyalty)) {
    counters.loyalty = parseInt(card.loyalty, 10);
  }
  return {
    instanceId: `c_${uid}`,
    ownerId,
    controllerId: ownerId,
    card,
    parsedAbilities: parseCardOracle(card),
    zone,
    tapped: false,
    summoningSick: true,
    damageMarked: 0,
    deathtouchDamageReceived: false,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    counters,
    loyaltyUsedThisTurn: false,
    isToken,
  };
}

function addLog(
  state: GameState,
  message: string,
  tone: 'info' | 'action' | 'combat' | 'trigger' | 'sandbox' = 'info'
): void {
  const id = `log_${state.nextUid++}`;
  state.log.unshift({
    id,
    turn: state.turnNumber,
    phase: state.phase,
    message,
    tone,
  });
  if (state.log.length > 80) {
    state.log.length = 80;
  }
}

function recordRevealEvent(
  state: GameState,
  playerId: 0 | 1,
  sourceName: string,
  summary: string,
  cards: RevealEventCard[]
): void {
  if (cards.length === 0) return;
  if (!Array.isArray(state.revealHistory)) {
    state.revealHistory = [];
  }
  const id = `rev_${state.nextUid++}`;
  state.revealHistory.unshift({
    id,
    turn: state.turnNumber,
    phase: state.phase,
    playerId,
    playerName: state.players[playerId].name,
    sourceName,
    summary,
    cards: cards.map((entry) => ({
      instanceId: entry.instanceId,
      card: entry.card,
      outcome: entry.outcome,
    })),
  });
  if (state.revealHistory.length > 25) {
    state.revealHistory.length = 25;
  }
}

export interface CreateGameOptions {
  mode?: GameMode;
  player0Name?: string;
  player1Name?: string;
  startingPlayerId?: 0 | 1;
  skipMulligan?: boolean;
  openHands?: boolean;
  autoResolveStack?: boolean;
  sideboard0?: AtomicCard[];
  sideboard1?: AtomicCard[];
  rng?: () => number;
}

export function createInitialGameState(
  deck0: AtomicCard[],
  deck1: AtomicCard[],
  opts: CreateGameOptions = {}
): GameState {
  const rng = opts.rng ?? Math.random;
  const mode = opts.mode ?? 'vs_ai';
  const startingPlayerId: 0 | 1 =
    opts.startingPlayerId ?? (rng() < 0.5 ? 0 : 1);

  let nextUid = 1;

  const buildPlayer = (
    id: 0 | 1,
    name: string,
    isAi: boolean,
    cards: AtomicCard[],
    sideboardCards: AtomicCard[] = []
  ): PlayerState => {
    const library = cards.map((card) =>
      makeCardInstance(nextUid++, id, card, 'library')
    );
    shuffleInPlace(library, rng);
    const hand = library.splice(0, Math.min(7, library.length)).map((c) => ({
      ...c,
      zone: 'hand' as ZoneType,
    }));
    const sideboard = sideboardCards.map((card) =>
      makeCardInstance(nextUid++, id, card, 'sideboard')
    );
    return {
      id,
      name,
      isAi,
      life: 20,
      manaPool: emptyManaPool(),
      landsPlayedThisTurn: 0,
      maxLandsPerTurn: 1,
      mulliganCount: 0,
      hasKeptHand: Boolean(opts.skipMulligan),
      library,
      hand,
      battlefield: [],
      graveyard: [],
      exile: [],
      sideboard,
      counters: {},
    };
  };

  const p0 = buildPlayer(
    0,
    opts.player0Name ?? 'Planeswalker',
    false,
    deck0,
    opts.sideboard0 ?? []
  );
  const p1 = buildPlayer(
    1,
    opts.player1Name ??
      (mode === 'vs_ai'
        ? 'Aether Construct (AI)'
        : mode === 'p2p_multiplayer'
        ? 'Remote Peer'
        : 'Player 2'),
    mode === 'vs_ai',
    deck1,
    opts.sideboard1 ?? []
  );

  const state: GameState = {
    mode,
    turnNumber: 1,
    activePlayerId: startingPlayerId,
    startingPlayerId,
    phase: opts.skipMulligan ? 'main1' : 'mulligan',
    players: [p0, p1],
    stack: [],
    combat: { attackers: [], blockers: {} },
    pendingChoice: null,
    winnerId: null,
    winReason: null,
    log: [],
    revealHistory: [],
    stats: {
      turnsPlayed: 1,
      spellsCast: [0, 0],
      landsPlayed: [0, 0],
      damageDealt: [0, 0],
    },
    nextUid,
    openHands: opts.openHands ?? false,
    autoResolveStack: opts.autoResolveStack ?? true,
    stopPhases: [],
    combatBeginPriorityPassed: false,
    attackersDeclaredPaused: false,
    blockersDeclaredPaused: false,
  };

  addLog(
    state,
    `Match started. ${state.players[startingPlayerId].name} plays first.`,
    'info'
  );

  return state;
}

function evaluateDynamicStatSource(
  source: DynamicStatSource,
  controller: PlayerState
): number {
  switch (source) {
    case 'Swamp':
    case 'Plains':
    case 'Island':
    case 'Mountain':
    case 'Forest':
      return controller.battlefield.filter((p) =>
        p.card.subtypes?.includes(source)
      ).length;
    case 'lands':
      return controller.battlefield.filter((p) => p.card.types.includes('Land'))
        .length;
    case 'creatures':
      return controller.battlefield.filter((p) =>
        p.card.types.includes('Creature')
      ).length;
    case 'graveyard_cards':
      return controller.graveyard.length;
    case 'graveyard_spells':
      return controller.graveyard.filter(
        (c) =>
          c.card.types.includes('Instant') || c.card.types.includes('Sorcery')
      ).length;
  }
}

export function getEffectiveStats(
  perm: CardInstance,
  state: GameState
): EffectiveStats {
  const controller = state.players[perm.controllerId];
  const charPtAb = !perm.isFaceDown
    ? perm.parsedAbilities.find(
        (a) => a.kind === 'characteristic_pt' && a.dynamicPtSource
      )
    : undefined;

  let baseP = perm.isFaceDown
    ? 2
    : perm.card.power && /^-?\d+$/.test(perm.card.power)
    ? parseInt(perm.card.power, 10)
    : 0;
  let baseT = perm.isFaceDown
    ? 2
    : perm.card.toughness && /^-?\d+$/.test(perm.card.toughness)
    ? parseInt(perm.card.toughness, 10)
    : 0;

  if (charPtAb?.dynamicPtSource) {
    const dyn = evaluateDynamicStatSource(charPtAb.dynamicPtSource, controller);
    baseP = dyn;
    baseT = dyn;
  }

  const ptCounterDelta = sumPtCounterModifiers(perm.counters);

  let staticModP = 0;
  let staticModT = 0;
  const kwSet = new Set<string>();

  if (!perm.isFaceDown) {
    for (const ab of perm.parsedAbilities) {
      if (ab.kind === 'static_keyword' && ab.keywords) {
        ab.keywords.forEach((k) => kwSet.add(k));
      }
    }
  }
  // CR 122.1b: Keyword counters grant their corresponding keyword ability in Layer 6
  for (const kw of extractKeywordsFromCounters(perm.counters)) {
    kwSet.add(kw);
  }
  perm.tempKeywords.forEach((k) => kwSet.add(k));

  const isEffectiveCreature =
    Boolean(perm.isFaceDown) || perm.card.types.includes('Creature');

  if (perm.zone === 'battlefield' && isEffectiveCreature) {
    // 1. Static Lord / Anthem modifiers from controller's permanents
    for (const source of controller.battlefield) {
      for (const ab of source.parsedAbilities) {
        if (ab.kind === 'static_anthem' && ab.anthem) {
          if (ab.anthem.otherOnly && source.instanceId === perm.instanceId) {
            continue;
          }
          if (ab.anthem.subtype) {
            const subLower = ab.anthem.subtype.toLowerCase();
            const matchesSub = perm.card.subtypes?.some(
              (s) => s.toLowerCase() === subLower
            );
            if (!matchesSub) continue;
          }
          staticModP += ab.anthem.power;
          staticModT += ab.anthem.toughness;
          ab.anthem.keywords?.forEach((k) => kwSet.add(k));
        }
      }
    }

    // 2. Attached Equipment / Aura modifiers across both players' battlefields
    for (const p of state.players) {
      for (const att of p.battlefield) {
        if (att.attachedToId !== perm.instanceId) continue;
        for (const ab of att.parsedAbilities) {
          if (ab.kind === 'static_attachment' && ab.attachmentEffect) {
            staticModP += ab.attachmentEffect.power;
            staticModT += ab.attachmentEffect.toughness;
            ab.attachmentEffect.keywords.forEach((k) => kwSet.add(k));
          }
        }
      }
    }
  }

  return {
    power: Math.max(
      0,
      baseP + ptCounterDelta.power + perm.tempPowerMod + staticModP
    ),
    toughness:
      baseT + ptCounterDelta.toughness + perm.tempToughnessMod + staticModT,
    loyalty: perm.counters.loyalty ?? 0,
    keywords: Array.from(kwSet),
  };
}

export function isRestrictedFromCombat(
  perm: CardInstance,
  state: GameState
): boolean {
  if (perm.zone !== 'battlefield') return false;
  for (const p of state.players) {
    for (const att of p.battlefield) {
      if (att.attachedToId !== perm.instanceId) continue;
      if (
        att.parsedAbilities.some(
          (ab) =>
            ab.kind === 'static_attachment' &&
            ab.attachmentEffect?.cantAttackOrBlock
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export function hasKeyword(
  perm: CardInstance,
  state: GameState,
  keyword: string
): boolean {
  const target = keyword.toLowerCase();
  return getEffectiveStats(perm, state).keywords.some(
    (k) => k.toLowerCase() === target
  );
}

export function findCardAnywhere(
  state: GameState,
  instanceId: string
): {
  card: CardInstance;
  player: PlayerState;
  zone: Exclude<ZoneType, 'stack'>;
} | null {
  const zones: Array<Exclude<ZoneType, 'stack'>> = [
    'battlefield',
    'hand',
    'graveyard',
    'exile',
    'library',
    'sideboard',
  ];
  for (const p of state.players) {
    for (const z of zones) {
      const found = p[z].find((c) => c.instanceId === instanceId);
      if (found) return { card: found, player: p, zone: z };
    }
  }
  return null;
}

export function getValidTargets(
  state: GameState,
  controllerId: 0 | 1,
  req?: TargetRequirement,
  sourceInstanceId?: string
): string[] {
  if (!req) return [];

  const { criteria } = req;
  const valid: string[] = [];
  const opponentId: 0 | 1 = controllerId === 0 ? 1 : 0;

  if (criteria.zone === 'stack') {
    for (const item of state.stack) {
      if (item.kind === 'spell') {
        valid.push(item.stackId);
      }
    }
    return valid;
  }

  if (criteria.zone === 'graveyard') {
    for (const p of state.players) {
      if (criteria.controller === 'self' && p.id !== controllerId) continue;
      if (criteria.controller === 'opponent' && p.id !== opponentId) continue;

      for (const cardInst of p.graveyard) {
        if (
          criteria.cardTypes &&
          criteria.cardTypes.length > 0 &&
          !criteria.cardTypes.some((t) => cardInst.card.types.includes(t))
        ) {
          continue;
        }
        if (criteria.maxManaValue !== undefined) {
          const mv =
            cardInst.card.manaValue ?? parseManaCost(cardInst.card.manaCost).cmc;
          if (mv > criteria.maxManaValue) continue;
        }
        valid.push(cardInst.instanceId);
      }
    }
    return valid;
  }

  // Battlefield + Player targeting
  if (criteria.includePlayers) {
    if (criteria.controller !== 'opponent') {
      valid.push(`player_${controllerId}`);
    }
    if (criteria.controller !== 'self') {
      valid.push(`player_${opponentId}`);
    }
  }

  // Player-only target (cardTypes explicitly empty array)
  if (criteria.cardTypes && criteria.cardTypes.length === 0) {
    return valid;
  }

  for (const p of state.players) {
    if (criteria.controller === 'self' && p.id !== controllerId) continue;
    if (criteria.controller === 'opponent' && p.id !== opponentId) continue;

    for (const perm of p.battlefield) {
      if (criteria.anotherOnly && sourceInstanceId && perm.instanceId === sourceInstanceId) {
        continue;
      }
      if (hasKeyword(perm, state, 'Shroud')) {
        continue;
      }
      if (p.id !== controllerId && hasKeyword(perm, state, 'Hexproof')) {
        continue;
      }

      if (
        criteria.cardTypes &&
        criteria.cardTypes.length > 0 &&
        !criteria.cardTypes.some((t) => perm.card.types.includes(t))
      ) {
        continue;
      }

      if (
        criteria.excludeTypes &&
        criteria.excludeTypes.some((t) => perm.card.types.includes(t))
      ) {
        continue;
      }

      if (
        criteria.excludeSubtypes &&
        criteria.excludeSubtypes.some((sub) =>
          perm.card.subtypes?.some((s) => s.toLowerCase() === sub.toLowerCase())
        )
      ) {
        continue;
      }

      if (
        criteria.excludeColors &&
        criteria.excludeColors.some((col) => perm.card.colors?.includes(col))
      ) {
        continue;
      }

      if (criteria.mustHaveNoCounters && hasAnyCounter(perm.counters)) {
        continue;
      }
      if (criteria.mustHaveCounters && !hasAnyCounter(perm.counters)) {
        continue;
      }
      if (
        criteria.mustHaveKeyword &&
        !hasKeyword(perm, state, criteria.mustHaveKeyword)
      ) {
        continue;
      }

      if (criteria.mustBeTapped && !perm.tapped) continue;
      const isAttackingNow = state.combat.attackers.includes(perm.instanceId);
      const isBlockingNow =
        Boolean(state.combat.blockingCreatureIds?.includes(perm.instanceId)) ||
        Object.values(state.combat.blockers).some((arr) =>
          arr.includes(perm.instanceId)
        );
      if (criteria.mustBeAttacking && !isAttackingNow) {
        continue;
      }
      if (criteria.mustBeBlocking && !isBlockingNow) {
        continue;
      }
      if (
        criteria.mustBeAttackingOrBlocking &&
        !isAttackingNow &&
        !isBlockingNow
      ) {
        continue;
      }

      if (criteria.maxManaValue !== undefined) {
        const mv = perm.card.manaValue ?? parseManaCost(perm.card.manaCost).cmc;
        if (mv > criteria.maxManaValue) continue;
      }

      if (criteria.maxPower !== undefined || criteria.minPower !== undefined) {
        const effPow = getEffectiveStats(perm, state).power;
        if (criteria.maxPower !== undefined && effPow > criteria.maxPower) {
          continue;
        }
        if (criteria.minPower !== undefined && effPow < criteria.minPower) {
          continue;
        }
      }

      valid.push(perm.instanceId);
    }
  }

  return valid;
}

export function canCycleCard(
  state: GameState,
  playerId: 0 | 1,
  cardInst: CardInstance
): { cyclable: boolean; cost?: string; reason?: string } {
  if (
    state.winnerId !== null ||
    state.phase === 'mulligan' ||
    state.phase === 'untap' ||
    state.pendingChoice
  ) {
    return { cyclable: false, reason: 'Unavailable right now' };
  }
  const player = state.players[playerId];
  if (!player.hand.some((c) => c.instanceId === cardInst.instanceId)) {
    return { cyclable: false, reason: 'Must be in hand' };
  }
  const cyc = cardInst.parsedAbilities.find((a) => a.kind === 'hand_cycling');
  if (!cyc || !cyc.altCost) {
    return { cyclable: false, reason: 'No cycling ability' };
  }
  if (!planManaPayment(cyc.altCost, player).playable) {
    return { cyclable: false, cost: cyc.altCost, reason: 'Insufficient mana' };
  }
  return { cyclable: true, cost: cyc.altCost };
}

export function canPlayCard(
  state: GameState,
  playerId: 0 | 1,
  cardInst: CardInstance,
  fromZone: 'hand' | 'graveyard' = 'hand'
): PlayabilityResult {
  if (state.winnerId !== null) {
    return { playable: false, reason: 'Match ended', targetRequirements: [] };
  }
  if (state.phase === 'mulligan') {
    return {
      playable: false,
      reason: 'Complete mulligan first',
      targetRequirements: [],
    };
  }
  if (state.phase === 'untap') {
    return {
      playable: false,
      reason: 'No priority during Untap step (CR 502.4)',
      targetRequirements: [],
    };
  }
  if (state.pendingChoice) {
    return {
      playable: false,
      reason: 'Resolve pending choice first',
      targetRequirements: [],
    };
  }

  const player = state.players[playerId];
  let effectiveBaseCost = cardInst.card.manaCost;

  if (fromZone === 'hand') {
    const inHand = player.hand.some((c) => c.instanceId === cardInst.instanceId);
    if (!inHand) {
      return { playable: false, reason: 'Not in hand', targetRequirements: [] };
    }
  } else {
    const inGy = player.graveyard.some(
      (c) => c.instanceId === cardInst.instanceId
    );
    if (!inGy) {
      return {
        playable: false,
        reason: 'Not in graveyard',
        targetRequirements: [],
      };
    }
    const flashbackAb = cardInst.parsedAbilities.find(
      (a) => a.kind === 'alt_cost_flashback'
    );
    if (!flashbackAb?.altCost) {
      return {
        playable: false,
        reason: 'No Flashback ability',
        targetRequirements: [],
      };
    }
    effectiveBaseCost = flashbackAb.altCost;
  }

  const isLand = cardInst.card.types.includes('Land');
  const isInstant = cardInst.card.types.includes('Instant');
  const hasFlash = cardInst.parsedAbilities.some(
    (a) =>
      a.kind === 'static_keyword' &&
      a.keywords?.some((k) => k.toLowerCase() === 'flash')
  );
  const opponentId: 0 | 1 = playerId === 0 ? 1 : 0;
  const lockedToSorcerySpeed =
    !isLand &&
    state.players[opponentId].battlefield.some(
      (perm) =>
        !perm.isFaceDown &&
        /opponents? can cast spells only any time they could cast a sorcery/i.test(
          perm.card.text ?? ''
        )
    );
  const isSorcerySpeed = !isInstant && !hasFlash || lockedToSorcerySpeed;
  const isMainPhase = state.phase === 'main1' || state.phase === 'main2';

  if (isLand) {
    if (fromZone !== 'hand') {
      return {
        playable: false,
        reason: 'Lands must be played from hand',
        targetRequirements: [],
      };
    }
    if (state.activePlayerId !== playerId || !isMainPhase) {
      return {
        playable: false,
        reason: 'Lands can only be played in your Main phase',
        targetRequirements: [],
      };
    }
    if (state.stack.length > 0) {
      return {
        playable: false,
        reason: 'Stack must be empty to play a land',
        targetRequirements: [],
      };
    }
    if (player.landsPlayedThisTurn >= player.maxLandsPerTurn) {
      return {
        playable: false,
        reason: 'Already played a land this turn',
        targetRequirements: [],
      };
    }
    return { playable: true, targetRequirements: [] };
  }

  if (isSorcerySpeed) {
    if (state.activePlayerId !== playerId || !isMainPhase) {
      return {
        playable: false,
        reason: lockedToSorcerySpeed
          ? 'Opposing permanent restricts spells to sorcery speed'
          : 'Sorcery-speed spells require your Main phase',
        targetRequirements: [],
      };
    }
    if (state.stack.length > 0) {
      return {
        playable: false,
        reason: lockedToSorcerySpeed
          ? 'Opposing permanent restricts spells to an empty stack'
          : 'Stack must be empty',
        targetRequirements: [],
      };
    }
  }

  const payment = planManaPayment(effectiveBaseCost, player, undefined, 0);
  if (!payment.playable) {
    return {
      playable: false,
      reason: 'Insufficient mana',
      targetRequirements: [],
    };
  }

  const parsedCost = parseManaCost(effectiveBaseCost, 0);
  const hasX = parsedCost.xCount > 0;
  const maxX = hasX ? computeMaxAffordableX(effectiveBaseCost, player) : 0;

  const kickerAb = cardInst.parsedAbilities.find(
    (a) => a.kind === 'alt_cost_kicker'
  );
  const kickerCost = kickerAb?.altCost;
  const canAffordKicker = kickerCost
    ? planManaPayment(
        combineManaCosts(effectiveBaseCost, kickerCost),
        player,
        undefined,
        0
      ).playable
    : false;

  const spellAbility = cardInst.parsedAbilities.find(
    (a) => a.kind === 'spell_effect'
  );

  // Modal spells ("Choose one —")
  if (spellAbility?.modes && spellAbility.modes.length > 0) {
    const modeResults = spellAbility.modes.map((mode, index) => {
      const legal = mode.targets.every(
        (req) =>
          Boolean(req.optional) ||
          getValidTargets(state, playerId, req).length > 0
      );
      return { index, mode, legal };
    });
    const firstLegal = modeResults.find((m) => m.legal);
    if (!firstLegal) {
      return {
        playable: false,
        reason: 'No legal targets for any mode',
        targetRequirements: [],
      };
    }
    return {
      playable: true,
      modes: modeResults,
      targetRequirements: firstLegal.mode.targets,
      hasX,
      maxX,
      kickerCost,
      canAffordKicker,
      effectiveBaseCost,
    };
  }

  const reqs = spellAbility?.targets ?? [];
  for (const req of reqs) {
    if (!req.optional) {
      const validTargets = getValidTargets(state, playerId, req);
      if (validTargets.length === 0) {
        return {
          playable: false,
          reason: 'No legal targets available',
          targetRequirements: reqs,
        };
      }
    }
  }

  return {
    playable: true,
    targetRequirements: reqs,
    hasX,
    maxX,
    kickerCost,
    canAffordKicker,
    effectiveBaseCost,
  };
}

export function canActivatePermanentAbility(
  state: GameState,
  playerId: 0 | 1,
  perm: CardInstance,
  ability: ParsedAbility
): {
  activatable: boolean;
  reason?: string;
  targetRequirements: TargetRequirement[];
} {
  if (
    state.winnerId !== null ||
    state.phase === 'mulligan' ||
    state.phase === 'untap' ||
    state.pendingChoice
  ) {
    return {
      activatable: false,
      reason: 'Unavailable right now',
      targetRequirements: [],
    };
  }
  if (perm.zone !== 'battlefield' || perm.controllerId !== playerId) {
    return {
      activatable: false,
      reason: 'Must control permanent on battlefield',
      targetRequirements: [],
    };
  }
  if (ability.kind !== 'mana' && ability.kind !== 'activated') {
    return {
      activatable: false,
      reason: 'Passive or triggered ability',
      targetRequirements: [],
    };
  }

  const cost = ability.cost ?? {};
  const player = state.players[playerId];
  const isMain = state.phase === 'main1' || state.phase === 'main2';

  if (cost.sorcerySpeedOnly) {
    if (state.activePlayerId !== playerId || !isMain || state.stack.length > 0) {
      return {
        activatable: false,
        reason: 'Requires your Main phase with empty stack',
        targetRequirements: [],
      };
    }
  }

  if (cost.activationCondition) {
    const ok = evaluateBoardCondition(
      state,
      playerId,
      cost.activationCondition,
      perm.instanceId,
      (c) => getEffectiveStats(c, state).power
    );
    if (!ok) {
      return {
        activatable: false,
        reason: 'Boardstate condition not met',
        targetRequirements: [],
      };
    }
  }

  if (cost.loyaltyDelta !== undefined) {
    if (perm.loyaltyUsedThisTurn) {
      return {
        activatable: false,
        reason: 'Already activated a loyalty ability this turn',
        targetRequirements: [],
      };
    }
    const curLoyalty = perm.counters.loyalty ?? 0;
    if (curLoyalty + cost.loyaltyDelta < 0) {
      return {
        activatable: false,
        reason: 'Not enough loyalty counters',
        targetRequirements: [],
      };
    }
  }

  if (cost.tapSelf) {
    const hasManaAbility = perm.parsedAbilities.some((a) => a.kind === 'mana');
    if (perm.tapped && (!cost.sacrificeSelf || hasManaAbility)) {
      return {
        activatable: false,
        reason: 'Already tapped',
        targetRequirements: [],
      };
    }
    if (
      perm.card.types.includes('Creature') &&
      perm.summoningSick &&
      !hasKeyword(perm, state, 'Haste')
    ) {
      return {
        activatable: false,
        reason: 'Summoning sickness',
        targetRequirements: [],
      };
    }
  }

  if (cost.payLife && player.life < cost.payLife) {
    return {
      activatable: false,
      reason: 'Insufficient life',
      targetRequirements: [],
    };
  }

  if (cost.discardCard && player.hand.length === 0) {
    return {
      activatable: false,
      reason: 'No card in hand to discard',
      targetRequirements: [],
    };
  }

  if (cost.removeCounter) {
    const available = cost.removeCounter.counterType
      ? getCounterCount(perm.counters, cost.removeCounter.counterType)
      : getTotalCounterCount(perm.counters);
    if (available < cost.removeCounter.count) {
      return {
        activatable: false,
        reason: `Not enough ${cost.removeCounter.counterType ?? ''} counters`.trim(),
        targetRequirements: [],
      };
    }
  }

  if (cost.manaCost) {
    const plan = planManaPayment(
      cost.manaCost,
      player,
      cost.tapSelf || cost.sacrificeSelf ? perm.instanceId : undefined
    );
    if (!plan.playable) {
      return {
        activatable: false,
        reason: 'Insufficient mana',
        targetRequirements: [],
      };
    }
  }

  const reqs = ability.targets ?? [];
  for (const req of reqs) {
    if (!req.optional) {
      const valid = getValidTargets(state, playerId, req);
      if (valid.length === 0) {
        return {
          activatable: false,
          reason: 'No valid targets',
          targetRequirements: reqs,
        };
      }
    }
  }

  return { activatable: true, targetRequirements: reqs };
}

export function playerHasInstantSpeedPlay(
  state: GameState,
  playerId: 0 | 1
): boolean {
  if (
    state.winnerId !== null ||
    state.phase === 'mulligan' ||
    state.phase === 'untap' ||
    state.pendingChoice
  ) {
    return false;
  }
  const player = state.players[playerId];
  for (const c of player.hand) {
    if (c.card.types.includes('Land')) continue;
    const isInstant = c.card.types.includes('Instant');
    const hasFlash = c.parsedAbilities.some(
      (a) =>
        a.kind === 'static_keyword' &&
        a.keywords?.some((k) => k.toLowerCase() === 'flash')
    );
    if ((isInstant || hasFlash) && canPlayCard(state, playerId, c, 'hand').playable) {
      return true;
    }
    if (canCycleCard(state, playerId, c).cyclable) return true;
  }
  for (const c of player.graveyard) {
    const isInstant = c.card.types.includes('Instant');
    const hasFlash = c.parsedAbilities.some(
      (a) =>
        a.kind === 'static_keyword' &&
        a.keywords?.some((k) => k.toLowerCase() === 'flash')
    );
    if (
      (isInstant || hasFlash) &&
      canPlayCard(state, playerId, c, 'graveyard').playable
    ) {
      return true;
    }
  }
  for (const perm of player.battlefield) {
    if (perm.isFaceDown) continue;
    for (const ab of perm.parsedAbilities) {
      if (ab.kind === 'activated' && !ab.cost?.sorcerySpeedOnly) {
        if (canActivatePermanentAbility(state, playerId, perm, ab).activatable) {
          return true;
        }
      }
    }
  }
  return false;
}

export function hasPhaseStop(state: GameState, phase: TurnPhase): boolean {
  return Boolean(state.stopPhases?.includes(phase));
}

export function anyHumanHasInstantSpeedPlay(
  state: GameState,
  options?: { nonActiveOnly?: boolean }
): boolean {
  for (const p of state.players) {
    if (p.isAi) continue;
    if (options?.nonActiveOnly && p.id === state.activePlayerId) continue;
    if (playerHasInstantSpeedPlay(state, p.id)) return true;
  }
  return false;
}

function shouldPauseInStepForPriority(
  state: GameState,
  step: TurnPhase
): boolean {
  if (state.winnerId !== null) return false;
  if (state.stack.length > 0) return true;
  if (hasPhaseStop(state, step)) return true;
  if (!state.autoResolveStack && anyHumanHasInstantSpeedPlay(state)) {
    return true;
  }

  switch (step) {
    case 'combat_blockers':
    case 'combat_damage':
      return anyHumanHasInstantSpeedPlay(state);
    case 'end':
      return anyHumanHasInstantSpeedPlay(state, { nonActiveOnly: true });
    default:
      return false;
  }
}

function stackItemThreatensPlayerPermanents(
  state: GameState,
  playerId: 0 | 1,
  item: StackItem
): CardInstance[] {
  const player = state.players[playerId];
  const sweepsCreatures = item.effects.some(
    (e) =>
      e.type === 'DESTROY_ALL_CREATURES' ||
      (e.type === 'DEAL_DAMAGE' && e.scope === 'each_creature')
  );
  if (sweepsCreatures) {
    return player.battlefield.filter(
      (p) => p.card.types.includes('Creature') || p.isFaceDown
    );
  }
  const hostileTargetEffect = item.effects.some(
    (e) =>
      e.type === 'DESTROY_TARGET' ||
      e.type === 'EXILE_TARGET' ||
      e.type === 'BOUNCE_TARGET' ||
      e.type === 'DEAL_DAMAGE' ||
      e.type === 'FIGHT_TARGETS' ||
      e.type === 'GAIN_CONTROL_TARGET' ||
      e.type === 'TAP_TARGET'
  );
  if (!hostileTargetEffect || item.targetIds.length === 0) return [];
  return player.battlefield.filter((p) => item.targetIds.includes(p.instanceId));
}

export function canPlayerRespondToStackItem(
  state: GameState,
  responderId: 0 | 1,
  topItem: StackItem
): boolean {
  if (
    state.winnerId !== null ||
    state.phase === 'mulligan' ||
    state.pendingChoice ||
    topItem.controllerId === responderId
  ) {
    return false;
  }

  const responder = state.players[responderId];
  const threatenedPerms = stackItemThreatensPlayerPermanents(
    state,
    responderId,
    topItem
  );

  if (responder.isAi) {
    // 1. Counterspell in hand vs opponent spell
    if (topItem.kind === 'spell') {
      const hasCounter = responder.hand.some((c) => {
        const chk = canPlayCard(state, responderId, c, 'hand');
        return (
          chk.playable &&
          chk.targetRequirements.some((r) => r.criteria.zone === 'stack')
        );
      });
      if (hasCounter) return true;
    }
    // 2. Threatened permanent has an instant-speed activated ability OR AI holds an instant protection spell
    if (threatenedPerms.length > 0) {
      for (const perm of threatenedPerms) {
        for (const ab of perm.parsedAbilities) {
          if (
            ab.kind === 'activated' &&
            !ab.cost?.sorcerySpeedOnly &&
            canActivatePermanentAbility(state, responderId, perm, ab).activatable
          ) {
            return true;
          }
        }
      }
      const dealsDamageOnly = topItem.effects.every(
        (e) => e.type !== 'DESTROY_TARGET' && e.type !== 'EXILE_TARGET'
      );
      for (const c of responder.hand) {
        if (!c.card.types.includes('Instant')) continue;
        const chk = canPlayCard(state, responderId, c, 'hand');
        if (!chk.playable) continue;
        const txt = (c.card.text ?? '').toLowerCase();
        if (dealsDamageOnly && txt.includes('gets +')) return true;
        if (txt.includes('indestructible')) return true;
      }
    }
    return false;
  }

  // Human responder: any instant-speed spell, flash, cycling, flashback, or non-sorcery activated ability
  if (playerHasInstantSpeedPlay(state, responderId)) {
    return true;
  }

  // Also pause if a permanent controlled by the human is threatened on the stack AND has an unused mana ability (CR 605.3b / CR 117.1b)
  for (const perm of threatenedPerms) {
    if (perm.isFaceDown) continue;
    for (const ab of perm.parsedAbilities) {
      if (
        ab.kind === 'mana' &&
        canActivatePermanentAbility(state, responderId, perm, ab).activatable
      ) {
        return true;
      }
    }
  }

  return false;
}

function autoAdvanceStack(state: GameState, initiatorPlayerId?: 0 | 1): void {
  if (!state.autoResolveStack || state.winnerId !== null || state.pendingChoice) {
    return;
  }
  // When AI responds onto a stack containing an opponent's spell/ability (e.g. Counterspell or instant response),
  // keep the chain on the stack for a beat so the player visibly sees the AI's response before LIFO resolution!
  if (
    initiatorPlayerId !== undefined &&
    state.players[initiatorPlayerId].isAi &&
    state.stack.some((s) => s.controllerId !== initiatorPlayerId)
  ) {
    return;
  }

  while (state.stack.length > 0 && !state.pendingChoice && state.winnerId === null) {
    const topItem = state.stack[state.stack.length - 1];
    const oppId: 0 | 1 = topItem.controllerId === 0 ? 1 : 0;
    if (canPlayerRespondToStackItem(state, oppId, topItem)) {
      break;
    }
    resolveTopOfStack(state);
  }
}

function resetCardForZoneChange(
  state: GameState,
  card: CardInstance,
  destZone: ZoneType,
  options?: { assignNewInstanceId?: boolean; preserveController?: boolean }
): void {
  if (options?.assignNewInstanceId) {
    card.instanceId = `c_${state.nextUid++}`;
  }
  if (!options?.preserveController) {
    card.controllerId = card.ownerId;
  }
  card.zone = destZone;
  card.tapped = false;
  card.summoningSick = true;
  card.damageMarked = 0;
  card.deathtouchDamageReceived = false;
  card.tempPowerMod = 0;
  card.tempToughnessMod = 0;
  card.tempKeywords = [];
  card.loyaltyUsedThisTurn = false;
  card.attachedToId = undefined;
  card.tempControlRevertTo = undefined;
  card.isFaceDown = false;
  card.castXValue = undefined;
  card.wasKicked = undefined;
  card.castFromFlashback = undefined;
  card.revealedToAll = false;
  card.counters = {};
  if (card.card.loyalty && /^\d+$/.test(card.card.loyalty)) {
    card.counters.loyalty = parseInt(card.card.loyalty, 10);
  }
}

function transferPermanentControl(
  state: GameState,
  perm: CardInstance,
  newControllerId: 0 | 1,
  untilEndOfTurn = false
): void {
  const oldControllerId = perm.controllerId;
  if (oldControllerId === newControllerId) {
    if (untilEndOfTurn && perm.tempControlRevertTo === undefined) {
      perm.tempControlRevertTo = oldControllerId;
    }
    return;
  }

  const oldController = state.players[oldControllerId];
  const newController = state.players[newControllerId];
  oldController.battlefield = oldController.battlefield.filter(
    (c) => c.instanceId !== perm.instanceId
  );

  // Clean combat references if mid-combat
  state.combat.attackers = state.combat.attackers.filter(
    (id) => id !== perm.instanceId
  );
  delete state.combat.blockers[perm.instanceId];
  for (const atkId of Object.keys(state.combat.blockers)) {
    state.combat.blockers[atkId] = state.combat.blockers[atkId].filter(
      (id) => id !== perm.instanceId
    );
  }

  if (untilEndOfTurn && perm.tempControlRevertTo === undefined) {
    perm.tempControlRevertTo = oldControllerId;
  }
  perm.controllerId = newControllerId;
  if (perm.card.types.includes('Creature') || perm.isFaceDown) {
    perm.summoningSick = true;
  }
  newController.battlefield.push(perm);
}

function drawCardsForPlayer(
  state: GameState,
  playerId: 0 | 1,
  count: number
): void {
  const player = state.players[playerId];
  for (let i = 0; i < count; i++) {
    if (player.library.length === 0) {
      const other: 0 | 1 = playerId === 0 ? 1 : 0;
      state.winnerId = other;
      state.winReason = `${player.name} attempted to draw from an empty library.`;
      addLog(state, state.winReason, 'combat');
      return;
    }
    const top = player.library.shift()!;
    top.zone = 'hand';
    player.hand.push(top);
  }
}

function selectAutoTargetsForTrigger(
  state: GameState,
  controllerId: 0 | 1,
  sourcePerm: CardInstance,
  ab: ParsedAbility,
  reqs: TargetRequirement[]
): { ok: boolean; chosen: string[] } {
  const chosen: string[] = [];
  const oppId: 0 | 1 = controllerId === 0 ? 1 : 0;
  const isHostile = ab.effects.some(
    (e) =>
      e.type === 'DESTROY_TARGET' ||
      e.type === 'EXILE_TARGET' ||
      e.type === 'BOUNCE_TARGET' ||
      e.type === 'DEAL_DAMAGE' ||
      e.type === 'LOSE_LIFE' ||
      e.type === 'TAP_TARGET' ||
      e.type === 'DISCARD'
  );
  const isBeneficial =
    !isHostile &&
    ab.effects.some(
      (e) =>
        e.type === 'PUMP_PT' ||
        e.type === 'ADD_COUNTER' ||
        e.type === 'MOVE_ALL_COUNTERS' ||
        e.type === 'UNTAP_TARGET' ||
        e.type === 'RETURN_FROM_GRAVEYARD' ||
        e.type === 'GAIN_LIFE'
    );

  for (const req of reqs) {
    const candidates = getValidTargets(
      state,
      controllerId,
      req,
      sourcePerm.instanceId
    ).filter((id) => !chosen.includes(id));
    if (candidates.length === 0) {
      if (!req.optional) return { ok: false, chosen: [] };
      continue;
    }

    if (req.criteria.zone === 'graveyard') {
      // Pick highest-CMC card in graveyard
      const sorted = [...candidates].sort((a, b) => {
        const ca = findCardAnywhere(state, a)?.card;
        const cb = findCardAnywhere(state, b)?.card;
        const mva = ca ? ca.card.manaValue ?? parseManaCost(ca.card.manaCost).cmc : 0;
        const mvb = cb ? cb.card.manaValue ?? parseManaCost(cb.card.manaCost).cmc : 0;
        return mvb - mva;
      });
      chosen.push(sorted[0]);
      continue;
    }

    if (isBeneficial) {
      const ownPerms = candidates.filter((id) =>
        state.players[controllerId].battlefield.some((b) => b.instanceId === id)
      );
      if (ownPerms.length > 0) {
        ownPerms.sort((a, b) => {
          const ca = state.players[controllerId].battlefield.find(
            (x) => x.instanceId === a
          )!;
          const cb = state.players[controllerId].battlefield.find(
            (x) => x.instanceId === b
          )!;
          return getEffectiveStats(cb, state).power - getEffectiveStats(ca, state).power;
        });
        chosen.push(ownPerms[0]);
        continue;
      }
      if (candidates.includes(`player_${controllerId}`)) {
        chosen.push(`player_${controllerId}`);
        continue;
      }
      if (req.optional) continue;
    }

    const oppPerms = candidates.filter((id) =>
      state.players[oppId].battlefield.some((b) => b.instanceId === id)
    );
    if (oppPerms.length > 0) {
      oppPerms.sort((a, b) => {
        const ca = state.players[oppId].battlefield.find((x) => x.instanceId === a)!;
        const cb = state.players[oppId].battlefield.find((x) => x.instanceId === b)!;
        return (
          getEffectiveStats(cb, state).power +
          parseManaCost(cb.card.manaCost).cmc -
          (getEffectiveStats(ca, state).power + parseManaCost(ca.card.manaCost).cmc)
        );
      });
      chosen.push(oppPerms[0]);
    } else if (candidates.includes(`player_${oppId}`)) {
      chosen.push(`player_${oppId}`);
    } else if (isHostile && req.optional) {
      // Never auto-destroy/bounce/exile your OWN permanent on an optional ("you may") hostile ETB trigger!
      continue;
    } else {
      const nonSelf = candidates.filter((id) => id !== sourcePerm.instanceId);
      chosen.push(nonSelf[0] ?? candidates[0]);
    }
  }

  // If all requirements were optional and declined (e.g. Reclamation Sage with 0 enemy artifacts/enchantments)
  // and every effect only acts on a target, skip pushing an empty no-op trigger.
  if (reqs.length > 0 && chosen.length === 0) {
    return { ok: false, chosen: [] };
  }

  return { ok: true, chosen };
}

function enqueueTriggeredAbility(
  state: GameState,
  sourcePerm: CardInstance,
  controllerId: 0 | 1,
  ab: ParsedAbility,
  xValue?: number,
  wasKicked?: boolean,
  sourceLkiOverride?: EffectiveStats
): void {
  // CR 603.4 Intervening-if check at trigger time
  if (ab.condition) {
    const condMet = evaluateBoardCondition(
      state,
      controllerId,
      ab.condition,
      sourcePerm.instanceId,
      (c) => getEffectiveStats(c, state).power
    );
    if (!condMet) return;
  }

  const reqs = ab.targets ?? [];
  const sel = selectAutoTargetsForTrigger(
    state,
    controllerId,
    sourcePerm,
    ab,
    reqs
  );
  if (!sel.ok) return;

  const lki =
    sourceLkiOverride ??
    (sourcePerm.zone === 'battlefield'
      ? getEffectiveStats(sourcePerm, state)
      : undefined);

  // CR 603.4: Intervening-if must ALSO be re-checked upon resolution
  const triggerEffects: EffectAtom[] = ab.condition
    ? [{ type: 'CONDITIONAL', condition: ab.condition, effects: ab.effects }]
    : ab.effects;

  state.stack.push({
    stackId: `stk_${state.nextUid++}`,
    sourceInstanceId: sourcePerm.instanceId,
    controllerId,
    title: `${sourcePerm.card.name} trigger`,
    card: sourcePerm.card,
    kind: 'triggered',
    sourceLki: lki,
    effects: triggerEffects,
    targetIds: sel.chosen,
    targetRequirements: reqs,
    xValue,
    wasKicked,
  });
  addLog(
    state,
    `Triggered: ${sourcePerm.card.name} — ${ab.rawText.replace(/~/g, sourcePerm.card.name)}`,
    'trigger'
  );
}

function enqueueTriggersForPermanent(
  state: GameState,
  perm: CardInstance,
  event: TriggerEvent,
  overrideControllerId?: 0 | 1,
  sourceLkiOverride?: EffectiveStats
): void {
  const controllerId = overrideControllerId ?? perm.controllerId;
  for (const ab of perm.parsedAbilities) {
    if (ab.kind === 'triggered' && ab.trigger === event && ab.effects.length > 0) {
      enqueueTriggeredAbility(
        state,
        perm,
        controllerId,
        ab,
        perm.castXValue,
        perm.wasKicked,
        sourceLkiOverride
      );
    }
  }
}

function enqueueBoardTriggers(
  state: GameState,
  controllerId: 0 | 1,
  event: TriggerEvent
): void {
  const perms = [...state.players[controllerId].battlefield];
  for (const perm of perms) {
    enqueueTriggersForPermanent(state, perm, event);
  }
}

function tryUntapPermanent(state: GameState, perm: CardInstance): boolean {
  if (!perm.tapped) return true;
  // CR 122.1d: If a tapped permanent with a stun counter would become untapped, remove a stun counter instead
  if (getCounterCount(perm.counters, 'stun') > 0) {
    removeCountersFromRecord(perm.counters, 1, 'stun');
    addLog(
      state,
      `Stun counter removed from ${perm.card.name} instead of untapping it (CR 122.1d).`,
      'trigger'
    );
    return false;
  }
  perm.tapped = false;
  return true;
}

/**
 * CR 122.1c: Applies damage to a permanent while enforcing Shield counter damage prevention.
 * Returns the actual damage dealt (0 if prevented by a Shield counter, so no Lifelink/Deathtouch applies).
 */
function applyDamageToPermanent(
  state: GameState,
  target: CardInstance,
  amount: number,
  sourceName: string,
  opts?: { hasDeathtouch?: boolean }
): number {
  if (amount <= 0) return 0;
  if (getCounterCount(target.counters, 'shield') > 0) {
    removeCountersFromRecord(target.counters, 1, 'shield');
    addLog(
      state,
      `Shield counter on ${target.card.name} prevents ${amount} damage from ${sourceName} (CR 122.1c)!`,
      'trigger'
    );
    return 0;
  }
  if (target.card.types.includes('Planeswalker')) {
    target.counters.loyalty = Math.max(0, (target.counters.loyalty ?? 0) - amount);
  } else {
    target.damageMarked += amount;
    if (opts?.hasDeathtouch) target.deathtouchDamageReceived = true;
  }
  return amount;
}

function movePermanentsOffBattlefieldSimultaneously(
  state: GameState,
  perms: CardInstance[],
  destZone: 'graveyard' | 'exile' | 'hand' | 'library' | 'sideboard',
  toTop = true
): void {
  // Deduplicate and keep only permanents currently on the battlefield
  const seenIds = new Set<string>();
  const validPerms: CardInstance[] = [];
  for (const perm of perms) {
    if (seenIds.has(perm.instanceId)) continue;
    const onBoard = state.players[perm.controllerId].battlefield.some(
      (b) => b.instanceId === perm.instanceId
    );
    if (!onBoard) continue;
    seenIds.add(perm.instanceId);
    validPerms.push(perm);
  }
  if (validPerms.length === 0) return;

  // CR 603.10a: Leaves-the-battlefield triggers look back in time at the exact game state
  // immediately BEFORE the simultaneous zone change. Snapshot LKI, counters, flying status, and watchers first.
  const departingSnapshots = validPerms.map((perm) => {
    const hasFinality = getCounterCount(perm.counters, 'finality') > 0;
    // CR 122.1h: Finality counter replacement effect exiles a permanent that would go to graveyard
    const effectiveDestZone: 'graveyard' | 'exile' | 'hand' | 'library' | 'sideboard' =
      destZone === 'graveyard' && hasFinality ? 'exile' : destZone;
    return {
      perm,
      departingLki: getEffectiveStats(perm, state),
      departingCounters: { ...perm.counters },
      hadFlying: hasKeyword(perm, state, 'Flying'),
      effectiveDestZone,
      redirectedByFinality: destZone === 'graveyard' && hasFinality,
      departingInstanceId: perm.instanceId,
      prevControllerId: perm.controllerId,
      prevCastXValue: perm.castXValue,
      prevWasKicked: perm.wasKicked,
      wasCreature: perm.card.types.includes('Creature') || Boolean(perm.isFaceDown),
      prevAttachedToId: perm.attachedToId,
      hadControlAura: perm.parsedAbilities.some(
        (a) =>
          a.kind === 'static_attachment' &&
          a.attachmentEffect?.controlsEnchantedCreature
      ),
    };
  });

  const deathWatchers =
    destZone === 'graveyard'
      ? state.players.flatMap((p) =>
          p.battlefield
            .filter((watcher) =>
              watcher.parsedAbilities.some(
                (ab) =>
                  ab.kind === 'triggered' &&
                  ab.trigger === 'ON_ANY_CREATURE_DIES' &&
                  ab.effects.length > 0
              )
            )
            .map((watcher) => ({
              watcher,
              watcherInstanceId: watcher.instanceId,
              controllerId: watcher.controllerId,
              castXValue: watcher.castXValue,
              wasKicked: watcher.wasKicked,
              lki: getEffectiveStats(watcher, state),
              abilities: watcher.parsedAbilities.filter(
                (ab) =>
                  ab.kind === 'triggered' &&
                  ab.trigger === 'ON_ANY_CREATURE_DIES' &&
                  ab.effects.length > 0
              ),
            }))
        )
      : [];

  // Snapshot The Ozolith watchers (creatures leaving battlefield with counters)
  const ozolithWatchers = state.players.flatMap((p) =>
    p.battlefield
      .filter((watcher) =>
        watcher.parsedAbilities.some(
          (ab) =>
            ab.kind === 'triggered' &&
            ab.trigger === 'ON_OWN_CREATURE_LEAVES_WITH_COUNTERS'
        )
      )
      .map((watcher) => ({
        watcher,
        watcherInstanceId: watcher.instanceId,
        controllerId: watcher.controllerId,
      }))
  );

  // Snapshot Luminous Broodmoth watchers (non-flying creatures dying)
  const broodmothWatchers =
    destZone === 'graveyard'
      ? state.players.flatMap((p) =>
          p.battlefield
            .filter((watcher) =>
              watcher.parsedAbilities.some(
                (ab) =>
                  ab.kind === 'triggered' &&
                  ab.trigger === 'ON_OWN_NONFLYING_CREATURE_DIES'
              )
            )
            .map((watcher) => ({
              watcher,
              watcherInstanceId: watcher.instanceId,
              controllerId: watcher.controllerId,
            }))
        )
      : [];

  // Phase 1: Remove all departing permanents from the battlefield and place non-tokens into destination zones
  for (const snap of departingSnapshots) {
    const {
      perm,
      departingLki,
      departingInstanceId,
      prevControllerId,
      effectiveDestZone,
      redirectedByFinality,
    } = snap;

    // Preserve Last Known Information on any activated/triggered abilities from this permanent already on the stack (CR 113.7a & CR 608.2h)
    for (const stk of state.stack) {
      if (stk.sourceInstanceId === departingInstanceId) {
        stk.sourceLki = departingLki;
      }
    }

    const controller = state.players[prevControllerId];
    controller.battlefield = controller.battlefield.filter(
      (c) => c.instanceId !== departingInstanceId
    );

    // Clean combat references
    state.combat.attackers = state.combat.attackers.filter(
      (id) => id !== departingInstanceId
    );
    if (state.combat.blockingCreatureIds) {
      state.combat.blockingCreatureIds = state.combat.blockingCreatureIds.filter(
        (id) => id !== departingInstanceId
      );
    }
    delete state.combat.blockers[departingInstanceId];
    for (const atkId of Object.keys(state.combat.blockers)) {
      state.combat.blockers[atkId] = state.combat.blockers[atkId].filter(
        (id) => id !== departingInstanceId
      );
    }

    if (redirectedByFinality) {
      addLog(
        state,
        `Finality counter exiles ${perm.card.name} instead of putting it into the graveyard (CR 122.1h).`,
        'trigger'
      );
    }

    // CR 400.7: Permanent moving to another zone becomes a brand-new object with clean state and a fresh instanceId,
    // so stale spells/abilities targeting the pre-bounce permanent fizzle instead of destroying a re-played permanent!
    if (!perm.isToken) {
      const owner = state.players[perm.ownerId];
      resetCardForZoneChange(state, perm, effectiveDestZone, {
        assignNewInstanceId: true,
      });

      if (effectiveDestZone === 'library') {
        if (toTop) owner.library.unshift(perm);
        else owner.library.push(perm);
      } else {
        owner[effectiveDestZone].push(perm);
      }
    }
  }

  // Phase 2: Revert Control Magic-style Auras that departed if their enchanted host remains on battlefield
  for (const snap of departingSnapshots) {
    if (snap.hadControlAura && snap.prevAttachedToId) {
      const hostLoc = findCardAnywhere(state, snap.prevAttachedToId);
      if (hostLoc && hostLoc.zone === 'battlefield') {
        let otherControlAuraController: 0 | 1 | null = null;
        for (const p of state.players) {
          for (const att of p.battlefield) {
            if (
              att.attachedToId === snap.prevAttachedToId &&
              att.parsedAbilities.some(
                (ab) =>
                  ab.kind === 'static_attachment' &&
                  ab.attachmentEffect?.controlsEnchantedCreature
              )
            ) {
              otherControlAuraController = att.controllerId;
            }
          }
        }
        const fallbackController =
          otherControlAuraController ??
          hostLoc.card.tempControlRevertTo ??
          hostLoc.card.ownerId;
        transferPermanentControl(state, hostLoc.card, fallbackController, false);
      }
    }
  }

  // Phase 2b: The Ozolith triggers (CR 122.8) — store counters from any departing creature you controlled
  for (const snap of departingSnapshots) {
    if (!snap.wasCreature || !hasAnyCounter(snap.departingCounters)) continue;
    for (const oz of ozolithWatchers) {
      if (oz.controllerId !== snap.prevControllerId) continue;
      if (oz.watcherInstanceId === snap.departingInstanceId) continue;
      const stillOnBoard = state.players[oz.controllerId].battlefield.find(
        (b) => b.instanceId === oz.watcherInstanceId
      );
      if (!stillOnBoard) continue;
      const storedDesc: string[] = [];
      for (const [k, v] of Object.entries(snap.departingCounters)) {
        if (v > 0) {
          addCounterToRecord(stillOnBoard.counters, k, v);
          storedDesc.push(`${v} ${k}`);
        }
      }
      if (storedDesc.length > 0) {
        addLog(
          state,
          `${stillOnBoard.card.name} stores counters from departing ${snap.perm.card.name}: ${storedDesc.join(', ')}.`,
          'trigger'
        );
      }
    }
  }

  // Phase 3: Enqueue all death and leaves-to-graveyard triggers using pre-departure watcher snapshot (CR 603.10a)
  if (destZone === 'graveyard') {
    for (const snap of departingSnapshots) {
      if (snap.effectiveDestZone !== 'graveyard') continue;
      const {
        perm,
        departingLki,
        departingInstanceId,
        prevControllerId,
        prevCastXValue,
        prevWasKicked,
        wasCreature,
        hadFlying,
      } = snap;

      if (wasCreature) {
        for (const ab of perm.parsedAbilities) {
          if (ab.kind === 'triggered' && ab.trigger === 'ON_DIES' && ab.effects.length > 0) {
            enqueueTriggeredAbility(
              state,
              perm,
              prevControllerId,
              ab,
              prevCastXValue,
              prevWasKicked,
              departingLki
            );
          }
        }

        // Every watcher present on the battlefield immediately before the simultaneous deaths sees each dying creature!
        for (const w of deathWatchers) {
          const isSelf = w.watcherInstanceId === departingInstanceId;
          for (const ab of w.abilities) {
            if (isSelf && !ab.rawText.toLowerCase().includes('or another')) {
              continue;
            }
            enqueueTriggeredAbility(
              state,
              w.watcher,
              w.controllerId,
              ab,
              w.castXValue,
              w.wasKicked,
              w.lki
            );
          }
        }

        // Luminous Broodmoth: return non-token non-flying creature you controlled with a flying counter!
        if (!hadFlying && !perm.isToken) {
          const matchingMoth = broodmothWatchers.find(
            (bm) =>
              bm.controllerId === prevControllerId &&
              bm.watcherInstanceId !== departingInstanceId
          );
          if (matchingMoth) {
            const owner = state.players[perm.ownerId];
            const gyIdx = owner.graveyard.findIndex(
              (c) => c.instanceId === perm.instanceId
            );
            if (gyIdx >= 0) {
              const [returned] = owner.graveyard.splice(gyIdx, 1);
              resetCardForZoneChange(state, returned, 'battlefield', {
                preserveController: false,
              });
              returned.controllerId = returned.ownerId;
              addCounterToRecord(returned.counters, 'flying', 1);
              enterBattlefield(state, returned);
              addLog(
                state,
                `${matchingMoth.watcher.card.name} returns ${returned.card.name} to the battlefield with a flying counter!`,
                'trigger'
              );
            }
          }
        }
      }

      enqueueTriggersForPermanent(
        state,
        perm,
        'ON_LEAVE_TO_GRAVEYARD',
        prevControllerId,
        departingLki
      );
    }
  }
}

function movePermanentOffBattlefield(
  state: GameState,
  perm: CardInstance,
  destZone: 'graveyard' | 'exile' | 'hand' | 'library' | 'sideboard',
  toTop = true
): void {
  movePermanentsOffBattlefieldSimultaneously(state, [perm], destZone, toTop);
}

function getMaxSagaChapter(perm: CardInstance): number {
  let maxChap = 0;
  for (const ab of perm.parsedAbilities) {
    if (ab.sagaChapters) {
      for (const ch of ab.sagaChapters) {
        if (ch > maxChap) maxChap = ch;
      }
    }
  }
  return maxChap;
}

function triggerSagaChapter(
  state: GameState,
  sagaPerm: CardInstance,
  chapter: number
): void {
  for (const ab of sagaPerm.parsedAbilities) {
    if (
      ab.kind === 'triggered' &&
      ab.trigger === 'ON_SAGA_CHAPTER' &&
      ab.sagaChapters?.includes(chapter)
    ) {
      enqueueTriggeredAbility(state, sagaPerm, sagaPerm.controllerId, ab);
    }
  }
}

function resolveQuantity(
  expr: QuantityExpr,
  ctx: {
    state: GameState;
    controllerId: 0 | 1;
    xValue: number;
    targetCardSnapshot?: CardInstance | null;
    targetStatsSnapshot?: EffectiveStats | null;
  }
): number {
  if (typeof expr === 'number') return expr;
  if (expr === 'X') return Math.max(0, ctx.xValue);
  if (expr === 'HALF_X_DOWN') return Math.floor(Math.max(0, ctx.xValue) / 2);
  if (expr === 'TARGET_POWER') {
    if (ctx.targetStatsSnapshot) return Math.max(0, ctx.targetStatsSnapshot.power);
    if (ctx.targetCardSnapshot?.card.power) {
      const p = parseInt(ctx.targetCardSnapshot.card.power, 10);
      return Number.isNaN(p) ? 0 : Math.max(0, p);
    }
    return 0;
  }
  if (expr === 'TARGET_MANA_VALUE') {
    if (!ctx.targetCardSnapshot) return 0;
    return (
      ctx.targetCardSnapshot.card.manaValue ??
      parseManaCost(ctx.targetCardSnapshot.card.manaCost).cmc
    );
  }
  const controller = ctx.state.players[ctx.controllerId];
  if ('countControlledSubtype' in expr) {
    const subLower = expr.countControlledSubtype.toLowerCase();
    return controller.battlefield.filter((p) =>
      p.card.subtypes?.some((s) => s.toLowerCase() === subLower)
    ).length;
  }
  if ('countControlledType' in expr) {
    return controller.battlefield.filter((p) =>
      p.card.types.includes(expr.countControlledType)
    ).length;
  }
  return 0;
}

function enterBattlefield(state: GameState, perm: CardInstance): void {
  const player = state.players[perm.controllerId];
  const hasConditionalEntersTapped = perm.parsedAbilities.some(
    (a) =>
      a.kind === 'enters_tapped' &&
      Boolean(a.entersTappedUnless || a.entersTappedIf)
  );
  const entersTapped = doesPermanentEnterTapped(
    state,
    perm,
    (c) => getEffectiveStats(c, state).power
  );
  perm.zone = 'battlefield';
  perm.tapped = entersTapped;
  if (hasConditionalEntersTapped) {
    addLog(
      state,
      `${perm.card.name} enters ${entersTapped ? 'tapped' : 'untapped'} (boardstate condition ${entersTapped ? 'unmet' : 'met'}).`,
      'info'
    );
  }
  perm.summoningSick = perm.card.types.includes('Creature');
  perm.damageMarked = 0;
  perm.deathtouchDamageReceived = false;
  perm.loyaltyUsedThisTurn = false;
  if (
    perm.card.loyalty &&
    /^\d+$/.test(perm.card.loyalty) &&
    perm.counters.loyalty === undefined
  ) {
    perm.counters.loyalty = parseInt(perm.card.loyalty, 10);
  }

  // Apply replacement enters_with_counters abilities (e.g. Endless One, Hydroid Krasis, kicked Untamed Kavu)
  for (const ab of perm.parsedAbilities) {
    if (ab.kind === 'enters_with_counters') {
      for (const eff of ab.effects) {
        if (eff.type === 'ADD_COUNTER') {
          if (eff.onlyIfKicked && !perm.wasKicked) continue;
          const cnt = resolveQuantity(eff.count, {
            state,
            controllerId: perm.controllerId,
            xValue: perm.castXValue ?? 0,
          });
          if (cnt > 0) {
            addCounterToRecord(perm.counters, eff.counterType, cnt);
          }
        }
      }
    }
  }

  player.battlefield.push(perm);

  // Saga Chapter I on ETB
  if (perm.card.subtypes?.includes('Saga')) {
    perm.counters.lore = 1;
    triggerSagaChapter(state, perm, 1);
  }

  // Trigger own ETB abilities
  enqueueTriggersForPermanent(state, perm, 'ON_ETB');

  // Trigger Landfall if Land
  if (perm.card.types.includes('Land')) {
    enqueueBoardTriggers(state, perm.controllerId, 'ON_LANDFALL');
  }
}

function executeEffectAtoms(
  state: GameState,
  controllerId: 0 | 1,
  sourceInstanceId: string,
  sourceCard: AtomicCard,
  effects: EffectAtom[],
  targetIds: string[],
  xValue = 0,
  wasKicked = false,
  sourceLki?: {
    power: number;
    toughness: number;
    loyalty: number;
    keywords: string[];
  }
): void {
  const controller = state.players[controllerId];
  const opponentId: 0 | 1 = controllerId === 0 ? 1 : 0;
  const opponent = state.players[opponentId];
  const primaryTargetId = targetIds[0];

  // Snapshot Last-Known-Information (LKI) on primary target BEFORE destructive effects resolve
  const initialTargetFound = primaryTargetId
    ? findCardAnywhere(state, primaryTargetId)
    : null;
  const targetCardSnapshot: CardInstance | null = initialTargetFound
    ? structuredClone(initialTargetFound.card)
    : null;
  const targetStatsSnapshot: EffectiveStats | null =
    initialTargetFound && initialTargetFound.zone === 'battlefield'
      ? getEffectiveStats(initialTargetFound.card, state)
      : null;
  const targetControllerId: 0 | 1 = initialTargetFound
    ? initialTargetFound.zone === 'battlefield'
      ? initialTargetFound.card.controllerId
      : initialTargetFound.card.ownerId
    : controllerId;

  const qtyCtx = {
    state,
    controllerId,
    xValue,
    targetCardSnapshot,
    targetStatsSnapshot,
  };

  const sourceLoc = findCardAnywhere(state, sourceInstanceId);
  const currentSourceStats =
    sourceLoc?.zone === 'battlefield'
      ? getEffectiveStats(sourceLoc.card, state)
      : sourceLki ?? null;
  const hasLifelink = currentSourceStats
    ? currentSourceStats.keywords.some((k) => k.toLowerCase() === 'lifelink')
    : Boolean(sourceCard.keywords?.some((k) => k.toLowerCase() === 'lifelink'));
  const hasDeathtouch = currentSourceStats
    ? currentSourceStats.keywords.some((k) => k.toLowerCase() === 'deathtouch')
    : Boolean(sourceCard.keywords?.some((k) => k.toLowerCase() === 'deathtouch'));

  let lastCreatedTokens: CardInstance[] = [];
  let lastReturnedToBattlefieldId: string | null = null;

  const dealDamageToTarget = (tid: string, amount: number) => {
    if (amount <= 0) return;
    if (tid === 'player_0' || tid === 'player_1') {
      const pid: 0 | 1 = tid === 'player_0' ? 0 : 1;
      state.players[pid].life -= amount;
      state.stats.damageDealt[controllerId] += amount;
      if (hasLifelink) controller.life += amount;
      addLog(
        state,
        `${sourceCard.name} deals ${amount} damage to ${state.players[pid].name}.`,
        'combat'
      );
      return;
    }
    const found = findCardAnywhere(state, tid);
    if (found && found.zone === 'battlefield') {
      const dealt = applyDamageToPermanent(
        state,
        found.card,
        amount,
        sourceCard.name,
        { hasDeathtouch }
      );
      if (dealt > 0) {
        if (hasLifelink) controller.life += dealt;
        addLog(
          state,
          `${sourceCard.name} deals ${dealt} damage to ${found.card.card.name}.`,
          'combat'
        );
      }
    }
  };

  for (const eff of effects) {
    switch (eff.type) {
      case 'ADD_MANA': {
        const chosen = eff.options[0] ?? ['C'];
        let multiplier = 1;
        if (eff.scaleBySubtype) {
          const subLower = eff.scaleBySubtype.toLowerCase();
          multiplier = controller.battlefield.filter((p) =>
            p.card.subtypes?.some((s) => s.toLowerCase() === subLower)
          ).length;
        }
        for (let i = 0; i < multiplier; i++) {
          for (const c of chosen) {
            controller.manaPool[c] += 1;
          }
        }
        if (multiplier > 0) {
          addLog(
            state,
            `${controller.name} adds ${Array(multiplier)
              .fill(chosen.map((c) => `{${c}}`).join(''))
              .join('')} to mana pool.`,
            'action'
          );
        }
        break;
      }
      case 'DRAW_CARDS': {
        const count = resolveQuantity(eff.count, qtyCtx);
        if (count > 0) {
          drawCardsForPlayer(state, controllerId, count);
          addLog(
            state,
            `${controller.name} draws ${count} card${count > 1 ? 's' : ''}.`,
            'action'
          );
        }
        break;
      }
      case 'GAIN_LIFE': {
        const amount = resolveQuantity(eff.amount, qtyCtx);
        if (amount > 0) {
          const recipientId =
            eff.recipient === 'target_controller' ? targetControllerId : controllerId;
          state.players[recipientId].life += amount;
          addLog(
            state,
            `${state.players[recipientId].name} gains ${amount} life.`,
            'action'
          );
        }
        break;
      }
      case 'LOSE_LIFE': {
        const amount = resolveQuantity(eff.amount, qtyCtx);
        if (amount <= 0) break;
        if (eff.scope === 'controller') {
          controller.life -= amount;
          addLog(state, `${controller.name} loses ${amount} life.`, 'action');
        } else if (eff.scope === 'each_opponent') {
          opponent.life -= amount;
          state.stats.damageDealt[controllerId] += amount;
          addLog(state, `${opponent.name} loses ${amount} life.`, 'combat');
        } else if (primaryTargetId === 'player_0' || primaryTargetId === 'player_1') {
          const pid: 0 | 1 = primaryTargetId === 'player_0' ? 0 : 1;
          state.players[pid].life -= amount;
          if (pid !== controllerId) state.stats.damageDealt[controllerId] += amount;
          addLog(
            state,
            `${state.players[pid].name} loses ${amount} life.`,
            'combat'
          );
        }
        break;
      }
      case 'DEAL_DAMAGE': {
        const expr =
          wasKicked && eff.kickedAmount !== undefined
            ? eff.kickedAmount
            : eff.amount;
        const amount = resolveQuantity(expr, qtyCtx);
        if (amount <= 0) break;
        if (eff.scope === 'each_opponent') {
          dealDamageToTarget(`player_${opponentId}`, amount);
        } else if (eff.scope === 'controller') {
          dealDamageToTarget(`player_${controllerId}`, amount);
        } else if (eff.scope === 'each_creature') {
          let totalDealt = 0;
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (perm.card.types.includes('Creature')) {
                totalDealt += applyDamageToPermanent(
                  state,
                  perm,
                  amount,
                  sourceCard.name,
                  { hasDeathtouch }
                );
              }
            }
          }
          if (hasLifelink && totalDealt > 0) controller.life += totalDealt;
          addLog(
            state,
            `${sourceCard.name} deals ${amount} damage to each creature.`,
            'combat'
          );
        } else if (primaryTargetId) {
          dealDamageToTarget(primaryTargetId, amount);
        }
        break;
      }
      case 'FIGHT_TARGETS': {
        const id1 = targetIds[0];
        const id2 = targetIds[1];
        if (!id1 || !id2) break;
        const loc1 = findCardAnywhere(state, id1);
        const loc2 = findCardAnywhere(state, id2);
        if (
          !loc1 ||
          !loc2 ||
          loc1.zone !== 'battlefield' ||
          loc2.zone !== 'battlefield'
        ) {
          break;
        }
        const c1 = loc1.card;
        const c2 = loc2.card;
        const st1 = getEffectiveStats(c1, state);
        const st2 = getEffectiveStats(c2, state);

        if (st1.power > 0) {
          const d1 = applyDamageToPermanent(state, c2, st1.power, c1.card.name, {
            hasDeathtouch: hasKeyword(c1, state, 'Deathtouch'),
          });
          if (d1 > 0 && hasKeyword(c1, state, 'Lifelink')) {
            state.players[c1.controllerId].life += d1;
          }
        }
        if (!eff.oneWayBite && st2.power > 0) {
          const d2 = applyDamageToPermanent(state, c1, st2.power, c2.card.name, {
            hasDeathtouch: hasKeyword(c2, state, 'Deathtouch'),
          });
          if (d2 > 0 && hasKeyword(c2, state, 'Lifelink')) {
            state.players[c2.controllerId].life += d2;
          }
        }
        addLog(
          state,
          `${c1.card.name} (${st1.power}/${st1.toughness}) ${
            eff.oneWayBite ? 'bites' : 'fights'
          } ${c2.card.name} (${st2.power}/${st2.toughness})!`,
          'combat'
        );
        break;
      }
      case 'ATTACH_TO_TARGET': {
        if (!primaryTargetId) break;
        const self = findCardAnywhere(state, sourceInstanceId);
        const target = findCardAnywhere(state, primaryTargetId);
        if (
          self &&
          self.zone === 'battlefield' &&
          target &&
          target.zone === 'battlefield'
        ) {
          self.card.attachedToId = target.card.instanceId;
          addLog(
            state,
            `${self.card.card.name} attaches to ${target.card.card.name}.`,
            'action'
          );
        }
        break;
      }
      case 'RETURN_SELF_TO_HAND': {
        const self = findCardAnywhere(state, sourceInstanceId);
        if (self && self.zone === 'graveyard') {
          self.player.graveyard = self.player.graveyard.filter(
            (c) => c.instanceId !== sourceInstanceId
          );
          const owner = state.players[self.card.ownerId];
          resetCardForZoneChange(state, self.card, 'hand');
          owner.hand.push(self.card);
          addLog(
            state,
            `${self.card.card.name} returns from graveyard to ${owner.name}'s hand.`,
            'trigger'
          );
        }
        break;
      }
      case 'RETURN_FROM_GRAVEYARD': {
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'graveyard') {
          found.player.graveyard = found.player.graveyard.filter(
            (c) => c.instanceId !== primaryTargetId
          );
          if (eff.destination === 'battlefield') {
            resetCardForZoneChange(state, found.card, 'battlefield', {
              preserveController: true,
            });
            found.card.controllerId = controllerId;
            enterBattlefield(state, found.card);
            lastReturnedToBattlefieldId = found.card.instanceId;
            addLog(
              state,
              `${controller.name} returns ${found.card.card.name} from graveyard to the battlefield.`,
              'action'
            );
          } else {
            const owner = state.players[found.card.ownerId];
            resetCardForZoneChange(state, found.card, 'hand');
            owner.hand.push(found.card);
            addLog(
              state,
              `${found.card.card.name} returns from graveyard to ${owner.name}'s hand.`,
              'action'
            );
          }
        }
        break;
      }
      case 'DESTROY_TARGET': {
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'battlefield') {
          if (hasKeyword(found.card, state, 'Indestructible')) {
            addLog(state, `${found.card.card.name} is Indestructible!`, 'info');
          } else if (getCounterCount(found.card.counters, 'shield') > 0) {
            removeCountersFromRecord(found.card.counters, 1, 'shield');
            addLog(
              state,
              `Shield counter on ${found.card.card.name} prevents destruction (CR 122.1c)!`,
              'trigger'
            );
          } else {
            addLog(state, `${found.card.card.name} is destroyed.`, 'combat');
            movePermanentOffBattlefield(state, found.card, 'graveyard');
          }
        }
        break;
      }
      case 'DESTROY_ALL_CREATURES': {
        const allCreatures: CardInstance[] = [];
        for (const p of state.players) {
          for (const perm of p.battlefield) {
            if (
              (perm.card.types.includes('Creature') || perm.isFaceDown) &&
              !hasKeyword(perm, state, 'Indestructible')
            ) {
              if (getCounterCount(perm.counters, 'shield') > 0) {
                removeCountersFromRecord(perm.counters, 1, 'shield');
                addLog(
                  state,
                  `Shield counter on ${perm.card.name} prevents destruction (CR 122.1c)!`,
                  'trigger'
                );
              } else {
                allCreatures.push(perm);
              }
            }
          }
        }
        movePermanentsOffBattlefieldSimultaneously(state, allCreatures, 'graveyard');
        addLog(
          state,
          `${sourceCard.name} destroys ${allCreatures.length} creature(s).`,
          'combat'
        );
        break;
      }
      case 'EXILE_TARGET': {
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'battlefield') {
          addLog(state, `${found.card.card.name} is exiled.`, 'action');
          movePermanentOffBattlefield(state, found.card, 'exile');
        }
        break;
      }
      case 'BOUNCE_TARGET': {
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'battlefield') {
          addLog(
            state,
            `${found.card.card.name} returned to owner's hand.`,
            'action'
          );
          movePermanentOffBattlefield(state, found.card, 'hand');
        }
        break;
      }
      case 'COUNTER_TARGET_SPELL': {
        if (!primaryTargetId) break;
        const idx = state.stack.findIndex((s) => s.stackId === primaryTargetId);
        if (idx >= 0) {
          const countered = state.stack.splice(idx, 1)[0];
          if (countered.spellInstance && !countered.spellInstance.isToken) {
            finishSpellToPostStackZone(state, countered.spellInstance);
          }
          addLog(state, `${sourceCard.name} counters ${countered.title}!`, 'action');
        }
        break;
      }
      case 'PUMP_PT': {
        const applyPump = (perm: CardInstance) => {
          perm.tempPowerMod += eff.power;
          perm.tempToughnessMod += eff.toughness;
          if (eff.keywords) {
            perm.tempKeywords.push(...eff.keywords);
          }
        };
        if (eff.scope === 'self') {
          const self = findCardAnywhere(state, sourceInstanceId);
          if (self && self.zone === 'battlefield') {
            applyPump(self.card);
            addLog(
              state,
              `${self.card.card.name} gets ${eff.power >= 0 ? '+' : ''}${eff.power}/${eff.toughness >= 0 ? '+' : ''}${eff.toughness} until end of turn.`,
              'action'
            );
          }
        } else if (eff.scope === 'own_creatures') {
          const subLower = eff.subtypeFilter?.toLowerCase();
          for (const perm of controller.battlefield) {
            if (!perm.card.types.includes('Creature')) continue;
            if (
              subLower &&
              !perm.card.subtypes?.some((s) => s.toLowerCase() === subLower)
            ) {
              continue;
            }
            applyPump(perm);
          }
          addLog(
            state,
            `${controller.name}'s ${eff.subtypeFilter ? `${eff.subtypeFilter} ` : ''}creatures get ${eff.power >= 0 ? '+' : ''}${eff.power}/${eff.toughness >= 0 ? '+' : ''}${eff.toughness} until end of turn.`,
            'action'
          );
        } else if (eff.scope === 'own_permanents') {
          for (const perm of controller.battlefield) {
            applyPump(perm);
          }
          addLog(
            state,
            `${controller.name}'s permanents gain ${eff.keywords?.join(', ') ?? 'buff'} until end of turn.`,
            'action'
          );
        } else if (primaryTargetId) {
          const found = findCardAnywhere(state, primaryTargetId);
          if (found && found.zone === 'battlefield') {
            applyPump(found.card);
            addLog(
              state,
              `${found.card.card.name} gets ${eff.power >= 0 ? '+' : ''}${eff.power}/${eff.toughness >= 0 ? '+' : ''}${eff.toughness}${eff.keywords?.length ? ` (${eff.keywords.join(', ')})` : ''} until end of turn.`,
              'action'
            );
          }
        }
        break;
      }
      case 'ADD_COUNTER': {
        if (eff.onlyIfKicked && !wasKicked) break;
        const count = resolveQuantity(eff.count, qtyCtx);
        if (count <= 0) break;
        const normType = normalizeCounterType(eff.counterType);
        const applyCounter = (perm: CardInstance) => {
          addCounterToRecord(perm.counters, normType, count);
          addLog(
            state,
            `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on ${perm.card.name}.`,
            'action'
          );
        };
        if (eff.scope === 'self') {
          const self = findCardAnywhere(state, sourceInstanceId);
          if (self && self.zone === 'battlefield') applyCounter(self.card);
        } else if (eff.scope === 'attached_host') {
          const self = findCardAnywhere(state, sourceInstanceId);
          const hostId = self?.card.attachedToId;
          if (hostId) {
            const host = findCardAnywhere(state, hostId);
            if (host && host.zone === 'battlefield') applyCounter(host.card);
          }
        } else if (eff.scope === 'last_created_token') {
          for (const tok of lastCreatedTokens) {
            if (tok.zone === 'battlefield') applyCounter(tok);
          }
        } else if (eff.scope === 'own_creatures') {
          let affected = 0;
          for (const perm of controller.battlefield) {
            if (!perm.card.types.includes('Creature') && !perm.isFaceDown) continue;
            if (eff.keywordFilter && !hasKeyword(perm, state, eff.keywordFilter)) {
              continue;
            }
            addCounterToRecord(perm.counters, normType, count);
            affected++;
          }
          if (affected > 0) {
            addLog(
              state,
              `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on ${affected} creature${affected > 1 ? 's' : ''}${
                eff.keywordFilter ? ` with ${eff.keywordFilter}` : ''
              }.`,
              'action'
            );
          }
        } else if (eff.scope === 'player_self') {
          if (!controller.counters) controller.counters = {};
          addCounterToRecord(controller.counters, normType, count);
          addLog(
            state,
            `${controller.name} gets ${count} ${normType} counter${count > 1 ? 's' : ''}.`,
            'action'
          );
        } else if (eff.scope === 'player_opponent') {
          const targetPlayer =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : opponent;
          if (!targetPlayer.counters) targetPlayer.counters = {};
          addCounterToRecord(targetPlayer.counters, normType, count);
          addLog(
            state,
            `${targetPlayer.name} gets ${count} ${normType} counter${count > 1 ? 's' : ''}.`,
            'action'
          );
        } else {
          const resolvedId = lastReturnedToBattlefieldId ?? primaryTargetId;
          if (resolvedId) {
            const found = findCardAnywhere(state, resolvedId);
            if (found && found.zone === 'battlefield') applyCounter(found.card);
          }
        }
        break;
      }
      case 'REMOVE_COUNTER': {
        const count = resolveQuantity(eff.count, qtyCtx);
        if (count <= 0) break;
        const targetId = eff.scope === 'self' ? sourceInstanceId : primaryTargetId;
        if (!targetId) break;
        const found = findCardAnywhere(state, targetId);
        if (found && found.zone === 'battlefield') {
          const removedEntries = removeCountersFromRecord(
            found.card.counters,
            count,
            eff.counterType
          );
          const totalRemoved = removedEntries.reduce((s, r) => s + r.removed, 0);
          if (totalRemoved > 0) {
            const detail = removedEntries
              .map((r) => `${r.removed} ${r.type}`)
              .join(', ');
            addLog(
              state,
              `Removed ${detail} counter${totalRemoved > 1 ? 's' : ''} from ${found.card.card.name}.`,
              'action'
            );
          }
        }
        break;
      }
      case 'PROLIFERATE': {
        // CR 701.27: Choose any number of permanents and/or players that have a counter, then give each 1 more of each kind it already has
        const NEGATIVE_ONLY = new Set(['-1/-1', 'stun', 'finality']);
        let proliferatedCount = 0;
        for (const p of state.players) {
          const isOwn = p.id === controllerId;
          for (const perm of p.battlefield) {
            const keys = Object.entries(perm.counters)
              .filter(([, v]) => v > 0)
              .map(([k]) => k);
            if (keys.length === 0) continue;
            const hasPositive = keys.some((k) => !NEGATIVE_ONLY.has(k));
            const hasNegative = keys.some((k) => NEGATIVE_ONLY.has(k));
            if ((isOwn && hasPositive) || (!isOwn && hasNegative)) {
              const added = proliferateRecord(perm.counters);
              if (added.length > 0) proliferatedCount++;
            }
          }
          if (p.counters) {
            const pKeys = Object.entries(p.counters)
              .filter(([, v]) => v > 0)
              .map(([k]) => k);
            if (pKeys.length > 0) {
              const shouldProlifPlayer = isOwn
                ? pKeys.some((k) => k !== 'poison')
                : pKeys.includes('poison');
              if (shouldProlifPlayer) {
                const added = proliferateRecord(p.counters);
                if (added.length > 0) proliferatedCount++;
              }
            }
          }
        }
        addLog(
          state,
          `${controller.name} proliferates (${proliferatedCount} permanent/player${proliferatedCount === 1 ? '' : 's'} updated).`,
          'action'
        );
        break;
      }
      case 'ADD_RANDOM_COUNTER_FROM_LIST': {
        const targetId = eff.scope === 'self' ? sourceInstanceId : primaryTargetId;
        if (!targetId) break;
        const found = findCardAnywhere(state, targetId);
        if (found && found.zone === 'battlefield') {
          const missing = eff.counterTypes.filter(
            (ct) => getCounterCount(found.card.counters, ct) === 0
          );
          if (missing.length > 0) {
            const chosen = missing[Math.floor(Math.random() * missing.length)];
            addCounterToRecord(found.card.counters, chosen, 1);
            addLog(
              state,
              `${found.card.card.name} randomly gains a ${chosen} counter!`,
              'trigger'
            );
          }
        }
        break;
      }
      case 'MOVE_ALL_COUNTERS': {
        const src = findCardAnywhere(state, sourceInstanceId);
        const dst = primaryTargetId ? findCardAnywhere(state, primaryTargetId) : null;
        if (
          src &&
          src.zone === 'battlefield' &&
          dst &&
          dst.zone === 'battlefield' &&
          src.card.instanceId !== dst.card.instanceId &&
          hasAnyCounter(src.card.counters)
        ) {
          const movedList: string[] = [];
          for (const [k, v] of Object.entries(src.card.counters)) {
            if (v > 0) {
              addCounterToRecord(dst.card.counters, k, v);
              movedList.push(`${v} ${k}`);
            }
          }
          src.card.counters = {};
          if (movedList.length > 0) {
            addLog(
              state,
              `Moved ${movedList.join(', ')} counter(s) from ${src.card.card.name} onto ${dst.card.card.name}!`,
              'trigger'
            );
          }
        }
        break;
      }
      case 'OZOLITH_STORE_DEPARTING_COUNTERS':
      case 'BROODMOTH_RETURN_WITH_FLYING': {
        // Handled directly inside movePermanentsOffBattlefieldSimultaneously using pre-departure LKI snapshot
        break;
      }
      case 'CREATE_TOKEN': {
        const count = resolveQuantity(eff.count, qtyCtx);
        if (count <= 0) break;
        const recipientId =
          eff.recipient === 'target_controller' ? targetControllerId : controllerId;
        lastCreatedTokens = [];
        for (let i = 0; i < count; i++) {
          const tokenCard: AtomicCard = {
            name: eff.name,
            manaValue: 0,
            colors: eff.colors,
            colorIdentity: eff.colors,
            type: `Token ${eff.types.join(' ')}${eff.subtypes.length ? ` — ${eff.subtypes.join(' ')}` : ''}`,
            types: eff.types,
            subtypes: eff.subtypes,
            keywords: eff.keywords,
            text: eff.text ?? eff.keywords.join(', '),
            power: eff.types.includes('Creature') ? String(eff.power) : undefined,
            toughness: eff.types.includes('Creature')
              ? String(eff.toughness)
              : undefined,
          };
          const inst = makeCardInstance(
            state.nextUid++,
            recipientId,
            tokenCard,
            'battlefield',
            true
          );
          enterBattlefield(state, inst);
          lastCreatedTokens.push(inst);
        }
        addLog(
          state,
          `${state.players[recipientId].name} creates ${count} ${eff.name}${count > 1 ? 's' : ''}.`,
          'action'
        );
        break;
      }
      case 'SEARCH_BASIC_LAND':
      case 'SEARCH_LIBRARY': {
        const rawFilter =
          eff.type === 'SEARCH_BASIC_LAND' ? 'basic_land' : eff.filter;
        const normalizedFilter = normalizeLibraryFilter(rawFilter);
        const destination =
          eff.type === 'SEARCH_BASIC_LAND' ? 'battlefield' : eff.destination;
        const entersTapped = Boolean(eff.entersTapped);
        const reveal =
          eff.type === 'SEARCH_BASIC_LAND'
            ? true
            : eff.reveal ??
              (destination === 'battlefield' || normalizedFilter.kind !== 'any');
        const optionalFailToFind =
          eff.type === 'SEARCH_BASIC_LAND'
            ? true
            : eff.optionalFailToFind ?? normalizedFilter.kind !== 'any';

        const matchingCards = controller.library.filter((c) =>
          matchesLibraryFilter(c.card, normalizedFilter)
        );
        if (matchingCards.length === 0) {
          shuffleInPlace(controller.library);
          addLog(
            state,
            `${controller.name} searches library (no matching ${normalizedFilter.label}s found) and shuffles.`,
            'info'
          );
          break;
        }

        if (controller.isAi) {
          let chosen = matchingCards[0];
          if (normalizedFilter.kind === 'basic_land') {
            chosen = [...matchingCards].sort((a, b) => {
              const countA = controller.battlefield.filter(
                (p) => p.card.name === a.card.name
              ).length;
              const countB = controller.battlefield.filter(
                (p) => p.card.name === b.card.name
              ).length;
              return countA - countB;
            })[0];
          } else {
            const landsOnBoard = controller.battlefield.filter((p) =>
              p.card.types.includes('Land')
            ).length;
            chosen = [...matchingCards].sort((a, b) => {
              if (landsOnBoard < 3) {
                const aLand = a.card.types.includes('Land') ? 1 : 0;
                const bLand = b.card.types.includes('Land') ? 1 : 0;
                if (aLand !== bLand) return bLand - aLand;
              }
              return (b.card.manaValue ?? 0) - (a.card.manaValue ?? 0);
            })[0];
          }
          controller.library = controller.library.filter(
            (c) => c.instanceId !== chosen.instanceId
          );
          shuffleInPlace(controller.library);

          if (destination === 'battlefield') {
            enterBattlefield(state, chosen);
            if (entersTapped) chosen.tapped = true;
            recordRevealEvent(
              state,
              controllerId,
              sourceCard.name,
              `${controller.name} searched and put ${chosen.card.name} onto the battlefield${entersTapped ? ' tapped' : ''}.`,
              [
                {
                  instanceId: chosen.instanceId,
                  card: chosen.card,
                  outcome: 'battlefield',
                },
              ]
            );
            addLog(
              state,
              `${controller.name} searches library, puts ${chosen.card.name} onto the battlefield${entersTapped ? ' tapped' : ''}, and shuffles.`,
              'action'
            );
          } else if (destination === 'top_of_library') {
            chosen.zone = 'library';
            chosen.revealedToAll = reveal;
            controller.library.unshift(chosen);
            if (reveal) {
              recordRevealEvent(
                state,
                controllerId,
                sourceCard.name,
                `${controller.name} revealed ${chosen.card.name} and put it on top of their library.`,
                [
                  {
                    instanceId: chosen.instanceId,
                    card: chosen.card,
                    outcome: 'top_of_library',
                  },
                ]
              );
              addLog(
                state,
                `${controller.name} searches library, reveals ${chosen.card.name}, shuffles, and puts it on top of library.`,
                'action'
              );
            } else {
              addLog(
                state,
                `${controller.name} searches library, shuffles, and puts a card on top of library (not revealed).`,
                'action'
              );
            }
          } else {
            chosen.zone = 'hand';
            chosen.revealedToAll = reveal;
            controller.hand.push(chosen);
            if (reveal) {
              recordRevealEvent(
                state,
                controllerId,
                sourceCard.name,
                `${controller.name} revealed ${chosen.card.name} and put it into their hand.`,
                [
                  {
                    instanceId: chosen.instanceId,
                    card: chosen.card,
                    outcome: 'hand',
                  },
                ]
              );
              addLog(
                state,
                `${controller.name} searches library, reveals ${chosen.card.name}, puts it into hand, and shuffles.`,
                'action'
              );
            } else {
              addLog(
                state,
                `${controller.name} searches library, puts a card into hand (not revealed), and shuffles.`,
                'action'
              );
            }
          }
        } else {
          const destText =
            destination === 'battlefield'
              ? `onto the battlefield${entersTapped ? ' tapped' : ''}`
              : destination === 'top_of_library'
              ? 'on top of your library'
              : 'into your hand';
          state.pendingChoice = {
            kind: 'search_library',
            playerId: controllerId,
            count: 1,
            cardIds: matchingCards.map((c) => c.instanceId),
            sourceName: sourceCard.name,
            destination,
            entersTapped,
            reveal,
            optionalFailToFind,
            filterLabel: normalizedFilter.label,
            prompt: `Search your library for a ${normalizedFilter.label}${
              reveal && destination !== 'battlefield' ? ', reveal it,' : ''
            } and put it ${destText}, then shuffle.`,
          };
        }
        break;
      }
      case 'LOOK_TOP_LIBRARY': {
        const count = Math.max(0, resolveQuantity(eff.count, qtyCtx));
        const topCards = controller.library.slice(
          0,
          Math.min(count, controller.library.length)
        );
        if (topCards.length === 0) {
          addLog(
            state,
            `${controller.name} has no cards left in library to ${
              eff.revealAll ? 'reveal' : 'look at'
            }.`,
            'info'
          );
          break;
        }

        const eligibleCards =
          eff.pickCount > 0
            ? topCards.filter((c) =>
                matchesLibraryFilter(c.card, eff.pickFilter)
              )
            : [];
        const maxPick = Math.min(eff.pickCount, eligibleCards.length);

        if (controller.isAi) {
          const landsOnBoard = controller.battlefield.filter((p) =>
            p.card.types.includes('Land')
          ).length;
          const sortedEligible = [...eligibleCards].sort((a, b) => {
            if (landsOnBoard < 3) {
              const aLand = a.card.types.includes('Land') ? 1 : 0;
              const bLand = b.card.types.includes('Land') ? 1 : 0;
              if (aLand !== bLand) return bLand - aLand;
            }
            return (b.card.manaValue ?? 0) - (a.card.manaValue ?? 0);
          });
          const picked = sortedEligible.slice(0, maxPick);
          const pickedSet = new Set(picked.map((c) => c.instanceId));
          const rest = topCards.filter((c) => !pickedSet.has(c.instanceId));

          controller.library.splice(0, topCards.length);

          for (const cardInst of picked) {
            if (eff.pickDestination === 'battlefield') {
              enterBattlefield(state, cardInst);
              if (eff.entersTapped) cardInst.tapped = true;
            } else if (eff.pickDestination === 'top_of_library') {
              cardInst.zone = 'library';
              cardInst.revealedToAll = eff.revealAll || eff.revealPicked;
              controller.library.unshift(cardInst);
            } else {
              cardInst.zone = 'hand';
              cardInst.revealedToAll = eff.revealAll || eff.revealPicked;
              controller.hand.push(cardInst);
            }
          }

          if (eff.restDestination === 'top_of_library') {
            for (const c of rest) {
              c.zone = 'library';
              c.revealedToAll = eff.revealAll;
            }
            controller.library.unshift(...rest);
          } else {
            for (const c of rest) {
              c.revealedToAll = false;
              if (eff.restDestination === 'graveyard') {
                c.zone = 'graveyard';
                controller.graveyard.push(c);
              } else if (eff.restDestination === 'exile') {
                c.zone = 'exile';
                controller.exile.push(c);
              } else {
                c.zone = 'library';
                controller.library.push(c);
              }
            }
          }

          const pickOutcome: RevealCardOutcome =
            eff.pickDestination === 'battlefield'
              ? 'battlefield'
              : eff.pickDestination === 'top_of_library'
              ? 'top_of_library'
              : 'hand';
          const restOutcome: RevealCardOutcome = eff.restDestination;

          if (eff.revealAll) {
            const entries: RevealEventCard[] = topCards.map((c) => ({
              instanceId: c.instanceId,
              card: c.card,
              outcome: pickedSet.has(c.instanceId) ? pickOutcome : restOutcome,
            }));
            recordRevealEvent(
              state,
              controllerId,
              sourceCard.name,
              `${controller.name} revealed the top ${topCards.length} cards (${
                picked.length > 0
                  ? `took ${picked.map((p) => p.card.name).join(', ')}`
                  : 'took none'
              }, rest → ${eff.restDestination.replace(/_/g, ' ')}).`,
              entries
            );
            addLog(
              state,
              `${controller.name} reveals top ${topCards.length} (${topCards
                .map((c) => c.card.name)
                .join(', ')})${
                picked.length > 0
                  ? `, puts ${picked.map((c) => c.card.name).join(', ')} into ${eff.pickDestination.replace(/_/g, ' ')}`
                  : ''
              }, rest to ${eff.restDestination.replace(/_/g, ' ')}.`,
              'action'
            );
          } else if (eff.revealPicked && picked.length > 0) {
            recordRevealEvent(
              state,
              controllerId,
              sourceCard.name,
              `${controller.name} looked at top ${topCards.length} and revealed ${picked
                .map((p) => p.card.name)
                .join(', ')} (→ ${eff.pickDestination.replace(/_/g, ' ')}).`,
              picked.map((p) => ({
                instanceId: p.instanceId,
                card: p.card,
                outcome: pickOutcome,
              }))
            );
            addLog(
              state,
              `${controller.name} looks at top ${topCards.length}, reveals ${picked
                .map((c) => c.card.name)
                .join(', ')} and puts ${picked.length > 1 ? 'them' : 'it'} into ${eff.pickDestination.replace(/_/g, ' ')}, rest to ${eff.restDestination.replace(/_/g, ' ')}.`,
              'action'
            );
          } else {
            addLog(
              state,
              `${controller.name} looks at top ${topCards.length} cards, puts ${picked.length} into ${eff.pickDestination.replace(/_/g, ' ')} (not revealed), rest to ${eff.restDestination.replace(/_/g, ' ')}.`,
              'action'
            );
          }
        } else {
          const restText =
            eff.restDestination === 'graveyard'
              ? 'put the rest into your graveyard'
              : eff.restDestination === 'exile'
              ? 'exile the rest'
              : eff.restDestination === 'top_of_library'
              ? 'put the rest back on top of your library in any order'
              : 'put the rest on the bottom of your library in any order';
          const pickDestText =
            eff.pickDestination === 'battlefield'
              ? `onto the battlefield${eff.entersTapped ? ' tapped' : ''}`
              : eff.pickDestination === 'top_of_library'
              ? 'on top of your library'
              : 'into your hand';
          const leadVerb = eff.revealAll ? 'Reveal' : 'Look at';
          const prompt =
            eff.pickCount === 0
              ? `${leadVerb} the top ${topCards.length} card${
                  topCards.length === 1 ? '' : 's'
                } of your library and ${restText}.`
              : `${leadVerb} the top ${topCards.length} card${
                  topCards.length === 1 ? '' : 's'
                } of your library. ${
                  eff.pickOptional ? 'You may choose up to ' : 'Choose '
                }${eff.pickCount >= 99 ? 'any number of' : eff.pickCount} ${
                  eff.pickFilter.label
                }${eff.pickCount > 1 ? 's' : ''}${
                  !eff.revealAll && eff.revealPicked ? ' (revealed)' : ''
                } to put ${pickDestText}, and ${restText}.`;

          state.pendingChoice = {
            kind: 'look_top_library',
            playerId: controllerId,
            count: topCards.length,
            cardIds: topCards.map((c) => c.instanceId),
            eligibleCardIds: eligibleCards.map((c) => c.instanceId),
            sourceName: sourceCard.name,
            revealAll: eff.revealAll,
            revealPicked: eff.revealPicked,
            pickCount: eff.pickCount,
            pickOptional: eff.pickOptional,
            destination: eff.pickDestination,
            entersTapped: eff.entersTapped,
            restDestination: eff.restDestination,
            filterLabel: eff.pickFilter.label,
            prompt,
          };
        }
        break;
      }
      case 'GAIN_CONTROL_TARGET': {
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'battlefield') {
          transferPermanentControl(
            state,
            found.card,
            controllerId,
            eff.untilEndOfTurn
          );
          addLog(
            state,
            `${controller.name} gains control of ${found.card.card.name}${
              eff.untilEndOfTurn ? ' until end of turn' : ''
            }.`,
            'action'
          );
        }
        break;
      }
      case 'SCRY': {
        const topCards = controller.library.slice(0, eff.count);
        if (topCards.length === 0) break;
        if (controller.isAi) {
          const landsInPlay = controller.battlefield.filter((c) =>
            c.card.types.includes('Land')
          ).length;
          const keep: CardInstance[] = [];
          const bottom: CardInstance[] = [];
          for (const c of topCards) {
            const isLand = c.card.types.includes('Land');
            if (landsInPlay >= 5 && isLand) bottom.push(c);
            else keep.push(c);
          }
          controller.library.splice(0, topCards.length, ...keep);
          controller.library.push(...bottom);
          addLog(state, `${controller.name} scries ${topCards.length}.`, 'info');
        } else {
          state.pendingChoice = {
            kind: 'scry',
            playerId: controllerId,
            count: topCards.length,
            cardIds: topCards.map((c) => c.instanceId),
            prompt: `Scry ${topCards.length}: Choose cards to put on the bottom of your library`,
          };
        }
        break;
      }
      case 'MILL': {
        const targetPlayer = eff.scope === 'opponent' ? opponent : controller;
        const milled = targetPlayer.library.splice(0, eff.count);
        for (const m of milled) {
          m.zone = 'graveyard';
          targetPlayer.graveyard.push(m);
        }
        addLog(
          state,
          `${targetPlayer.name} mills ${milled.length} card(s).`,
          'action'
        );
        break;
      }
      case 'DISCARD': {
        let targetPlayer = controller;
        if (eff.scope === 'opponent') {
          targetPlayer = opponent;
        } else if (
          eff.scope === 'target_player' &&
          (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
        ) {
          targetPlayer = state.players[primaryTargetId === 'player_0' ? 0 : 1];
        }
        if (targetPlayer.hand.length === 0) break;

        if (eff.random) {
          const count = Math.min(eff.count, targetPlayer.hand.length);
          const discardedNames: string[] = [];
          for (let i = 0; i < count; i++) {
            const rIdx = Math.floor(Math.random() * targetPlayer.hand.length);
            const [d] = targetPlayer.hand.splice(rIdx, 1);
            d.zone = 'graveyard';
            targetPlayer.graveyard.push(d);
            discardedNames.push(d.card.name);
          }
          addLog(
            state,
            `${targetPlayer.name} discards at random: ${discardedNames.join(', ')}.`,
            'action'
          );
          break;
        }

        if (targetPlayer.isAi || targetPlayer.hand.length <= eff.count) {
          const discarded = targetPlayer.hand.splice(0, eff.count);
          for (const d of discarded) {
            d.zone = 'graveyard';
            targetPlayer.graveyard.push(d);
          }
          addLog(
            state,
            `${targetPlayer.name} discards ${discarded.length} card(s).`,
            'action'
          );
        } else {
          state.pendingChoice = {
            kind: 'discard',
            playerId: targetPlayer.id,
            count: eff.count,
            cardIds: targetPlayer.hand.map((c) => c.instanceId),
            prompt: `Discard ${eff.count} card${eff.count > 1 ? 's' : ''} from your hand`,
          };
        }
        break;
      }
      case 'TAP_TARGET': {
        if (primaryTargetId) {
          const found = findCardAnywhere(state, primaryTargetId);
          if (found && found.zone === 'battlefield') found.card.tapped = true;
        }
        break;
      }
      case 'UNTAP_TARGET': {
        if (primaryTargetId) {
          const found = findCardAnywhere(state, primaryTargetId);
          if (found && found.zone === 'battlefield') {
            tryUntapPermanent(state, found.card);
          }
        }
        break;
      }
      case 'CONDITIONAL': {
        const rawMet = evaluateBoardCondition(
          state,
          controllerId,
          eff.condition,
          sourceInstanceId,
          (c) => getEffectiveStats(c, state).power
        );
        const shouldRun = eff.negate ? !rawMet : rawMet;
        if (shouldRun) {
          executeEffectAtoms(
            state,
            controllerId,
            sourceInstanceId,
            sourceCard,
            eff.effects,
            targetIds,
            xValue,
            wasKicked,
            sourceLki
          );
        }
        break;
      }
      case 'MANUAL_NOTE': {
        addLog(
          state,
          `Tabletop Rule (${sourceCard.name}): "${eff.text}" — use Sandbox tools if manual adjustment is needed.`,
          'sandbox'
        );
        break;
      }
    }
  }
}

export function checkStateBasedActions(state: GameState): void {
  if (state.winnerId !== null) return;

  // 1. Check life totals (CR 704.5a) & Poison counters (CR 704.5c: 10 or more poison counters loses)
  const p0Poison = getCounterCount(state.players[0].counters, 'poison');
  const p1Poison = getCounterCount(state.players[1].counters, 'poison');
  const p0Dead = state.players[0].life <= 0 || p0Poison >= 10;
  const p1Dead = state.players[1].life <= 0 || p1Poison >= 10;
  if (p0Dead || p1Dead) {
    if (p0Dead && p1Dead) {
      state.winnerId = state.activePlayerId === 0 ? 1 : 0;
      state.winReason = 'Both players lost simultaneously.';
    } else if (p0Dead) {
      state.winnerId = 1;
      state.winReason =
        p0Poison >= 10
          ? `${state.players[0].name} reached ${p0Poison} poison counters (CR 704.5c).`
          : `${state.players[0].name} was reduced to ${state.players[0].life} life.`;
    } else {
      state.winnerId = 0;
      state.winReason =
        p1Poison >= 10
          ? `${state.players[1].name} reached ${p1Poison} poison counters (CR 704.5c).`
          : `${state.players[1].name} was reduced to ${state.players[1].life} life.`;
    }
    addLog(
      state,
      `Victory: ${state.players[state.winnerId].name}! (${state.winReason})`,
      'combat'
    );
    return;
  }

  // 2. Iterative SBA loop (creatures, planeswalkers, legends, Auras, Equipment, Sagas)
  let changed = true;
  let guard = 0;
  while (changed && guard < 12) {
    changed = false;
    guard++;
    const sbaDyingBatch: CardInstance[] = [];

    for (const p of state.players) {
      // Legendary rule check
      const legendsByName = new Map<string, CardInstance[]>();
      for (const perm of p.battlefield) {
        if (perm.card.supertypes?.includes('Legendary')) {
          const list = legendsByName.get(perm.card.name) ?? [];
          list.push(perm);
          legendsByName.set(perm.card.name, list);
        }
      }
      for (const [, list] of legendsByName.entries()) {
        while (list.length > 1) {
          const oldest = list.shift()!;
          addLog(
            state,
            `Legend rule: ${oldest.card.name} is put into graveyard.`,
            'info'
          );
          movePermanentOffBattlefield(state, oldest, 'graveyard');
          changed = true;
        }
      }

      for (const perm of [...p.battlefield]) {
        // Rule 704.5q: +1/+1 and -1/-1 counters cancel each other out 1-for-1
        const plusC = perm.counters['+1/+1'] ?? 0;
        const minusC = perm.counters['-1/-1'] ?? 0;
        if (plusC > 0 && minusC > 0) {
          const cancel = Math.min(plusC, minusC);
          if (plusC - cancel <= 0) delete perm.counters['+1/+1'];
          else perm.counters['+1/+1'] = plusC - cancel;
          if (minusC - cancel <= 0) delete perm.counters['-1/-1'];
          else perm.counters['-1/-1'] = minusC - cancel;
          changed = true;
        }

        // Aura attachment SBA: unattached Auras or Auras whose enchanted permanent left battlefield / became an illegal type go to graveyard
        if (perm.card.subtypes?.includes('Aura') && !perm.isFaceDown) {
          const host = perm.attachedToId
            ? findCardAnywhere(state, perm.attachedToId)
            : null;
          const auraReqTypes = perm.parsedAbilities.find(
            (a) => a.kind === 'spell_effect' && a.targets?.length
          )?.targets?.[0]?.criteria.cardTypes;
          const hostMatchesType =
            host &&
            host.zone === 'battlefield' &&
            (!auraReqTypes ||
              auraReqTypes.length === 0 ||
              auraReqTypes.some(
                (t) =>
                  host.card.card.types.includes(t) ||
                  (t === 'Creature' && Boolean(host.card.isFaceDown))
              ));
          if (!hostMatchesType) {
            addLog(
              state,
              `${perm.card.name} is unattached and goes to the graveyard.`,
              'info'
            );
            movePermanentOffBattlefield(state, perm, 'graveyard');
            changed = true;
            continue;
          }

          // Static Control Magic Aura enforcement
          const grantsControl = perm.parsedAbilities.some(
            (ab) =>
              ab.kind === 'static_attachment' &&
              ab.attachmentEffect?.controlsEnchantedCreature
          );
          if (grantsControl && host.card.controllerId !== perm.controllerId) {
            transferPermanentControl(state, host.card, perm.controllerId, false);
            addLog(
              state,
              `${state.players[perm.controllerId].name} controls ${host.card.card.name} via ${perm.card.name}.`,
              'action'
            );
            changed = true;
            continue;
          }
        }

        // Equipment attachment SBA: if equipped creature left battlefield, detach Equipment (stays on board)
        if (perm.card.subtypes?.includes('Equipment') && perm.attachedToId) {
          const host = findCardAnywhere(state, perm.attachedToId);
          if (
            !host ||
            host.zone !== 'battlefield' ||
            host.card.controllerId !== perm.controllerId
          ) {
            perm.attachedToId = undefined;
          }
        }

        // Saga final chapter SBA: sacrifice after final chapter ability has left the stack
        if (perm.card.subtypes?.includes('Saga')) {
          const maxChap = getMaxSagaChapter(perm);
          const hasPendingSagaStack = state.stack.some(
            (s) => s.sourceInstanceId === perm.instanceId
          );
          if (
            maxChap > 0 &&
            (perm.counters.lore ?? 0) >= maxChap &&
            !hasPendingSagaStack
          ) {
            addLog(
              state,
              `${perm.card.name} completes Chapter ${maxChap} and is sacrificed.`,
              'info'
            );
            movePermanentOffBattlefield(state, perm, 'graveyard');
            changed = true;
            continue;
          }
        }

        if (perm.card.types.includes('Creature') || perm.isFaceDown) {
          const stats = getEffectiveStats(perm, state);
          if (stats.toughness <= 0) {
            addLog(state, `${perm.card.name} dies (0 toughness).`, 'combat');
            sbaDyingBatch.push(perm);
            continue;
          }
          const lethal =
            perm.damageMarked >= stats.toughness ||
            (perm.damageMarked > 0 && perm.deathtouchDamageReceived);
          if (lethal && !hasKeyword(perm, state, 'Indestructible')) {
            if (getCounterCount(perm.counters, 'shield') > 0) {
              removeCountersFromRecord(perm.counters, 1, 'shield');
              perm.damageMarked = 0;
              perm.deathtouchDamageReceived = false;
              addLog(
                state,
                `Shield counter on ${perm.card.name} prevents lethal destruction (CR 122.1c)!`,
                'trigger'
              );
              changed = true;
            } else {
              addLog(state, `${perm.card.name} dies from lethal damage.`, 'combat');
              sbaDyingBatch.push(perm);
            }
          }
        } else if (perm.card.types.includes('Planeswalker')) {
          if ((perm.counters.loyalty ?? 0) <= 0) {
            addLog(
              state,
              `${perm.card.name} has 0 loyalty and goes to the graveyard.`,
              'combat'
            );
            sbaDyingBatch.push(perm);
          }
        }
      }
    }
    if (sbaDyingBatch.length > 0) {
      movePermanentsOffBattlefieldSimultaneously(state, sbaDyingBatch, 'graveyard');
      changed = true;
    }
  }
}

function finishSpellToPostStackZone(
  state: GameState,
  spellInstance: CardInstance
): void {
  if (spellInstance.isToken) return;
  const owner = state.players[spellInstance.ownerId];
  const wasFlashback = Boolean(spellInstance.castFromFlashback);
  if (wasFlashback) {
    resetCardForZoneChange(state, spellInstance, 'exile');
    owner.exile.push(spellInstance);
  } else {
    resetCardForZoneChange(state, spellInstance, 'graveyard');
    owner.graveyard.push(spellInstance);
  }
}

function resolveTopOfStack(state: GameState): void {
  const item = state.stack.pop();
  if (!item) return;

  // Validate target legality on resolution (fizzles ONLY if ALL chosen mandatory targets became illegal)
  const reqs = item.targetRequirements ?? [];
  const mandatoryReqs = reqs.filter((r) => !r.optional);
  if (mandatoryReqs.length > 0 && item.targetIds.length > 0) {
    let anyTargetStillLegal = false;
    for (let i = 0; i < reqs.length; i++) {
      const tid = item.targetIds[i];
      if (!tid) continue;
      const legalNow = getValidTargets(
        state,
        item.controllerId,
        reqs[i],
        item.sourceInstanceId
      );
      if (legalNow.includes(tid)) {
        anyTargetStillLegal = true;
        break;
      }
    }
    if (!anyTargetStillLegal) {
      addLog(state, `${item.title} fizzles (targets no longer legal).`, 'info');
      if (item.kind === 'spell' && item.spellInstance) {
        finishSpellToPostStackZone(state, item.spellInstance);
      }
      return;
    }
  }

  if (item.kind === 'spell' && item.spellInstance) {
    const isPerm =
      !item.card.types.includes('Instant') && !item.card.types.includes('Sorcery');
    if (isPerm) {
      item.spellInstance.controllerId = item.controllerId;
      if (item.card.subtypes?.includes('Aura')) {
        const host = item.targetIds[0]
          ? findCardAnywhere(state, item.targetIds[0])
          : null;
        if (!host || host.zone !== 'battlefield') {
          addLog(
            state,
            `${item.title} fizzles (enchanted target no longer on battlefield).`,
            'info'
          );
          finishSpellToPostStackZone(state, item.spellInstance);
          checkStateBasedActions(state);
          return;
        }
        item.spellInstance.attachedToId = item.targetIds[0];
      }
      enterBattlefield(state, item.spellInstance);
      addLog(state, `${item.card.name} enters the battlefield.`, 'action');
    } else {
      executeEffectAtoms(
        state,
        item.controllerId,
        item.sourceInstanceId,
        item.card,
        item.effects,
        item.targetIds,
        item.xValue ?? 0,
        Boolean(item.wasKicked),
        item.sourceLki
      );
      finishSpellToPostStackZone(state, item.spellInstance);
    }
  } else {
    executeEffectAtoms(
      state,
      item.controllerId,
      item.sourceInstanceId,
      item.card,
      item.effects,
      item.targetIds,
      item.xValue ?? 0,
      Boolean(item.wasKicked),
      item.sourceLki
    );
  }

  checkStateBasedActions(state);
}

export function canCreatureAttack(state: GameState, perm: CardInstance): boolean {
  if (!perm.card.types.includes('Creature') && !perm.isFaceDown) return false;
  if (perm.tapped) return false;
  if (isRestrictedFromCombat(perm, state)) return false;
  if (hasKeyword(perm, state, 'Defender')) return false;
  if (perm.summoningSick && !hasKeyword(perm, state, 'Haste')) return false;
  return true;
}

export function canCreatureBlockAttacker(
  state: GameState,
  blocker: CardInstance,
  attacker: CardInstance
): boolean {
  if (
    (!blocker.card.types.includes('Creature') && !blocker.isFaceDown) ||
    blocker.tapped
  ) {
    return false;
  }
  if (isRestrictedFromCombat(blocker, state)) return false;
  if (
    hasKeyword(attacker, state, 'Flying') &&
    !hasKeyword(blocker, state, 'Flying') &&
    !hasKeyword(blocker, state, 'Reach')
  ) {
    return false;
  }
  if (!attacker.isFaceDown) {
    const powerEvasionMatch = (attacker.card.text ?? '').match(
      /can't be blocked by creatures with power (\d+) or less/i
    );
    if (powerEvasionMatch) {
      const maxBlockedPower = parseInt(powerEvasionMatch[1], 10);
      if (getEffectiveStats(blocker, state).power <= maxBlockedPower) {
        return false;
      }
    }
  }
  return true;
}

function lockInDeclaredBlockers(state: GameState): void {
  const atkPlayer = state.players[state.activePlayerId];
  const defPlayerId: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
  const defPlayer = state.players[defPlayerId];
  const blockedSet = new Set<string>(state.combat.blockedAttackerIds ?? []);

  const blockingSet = new Set<string>(state.combat.blockingCreatureIds ?? []);
  for (const atkId of state.combat.attackers) {
    const attacker = atkPlayer.battlefield.find((c) => c.instanceId === atkId);
    if (!attacker) continue;
    const validBlockerIds = (state.combat.blockers[atkId] ?? []).filter((bid) =>
      defPlayer.battlefield.some((b) => b.instanceId === bid)
    );
    const minBlockersNeeded = hasKeyword(attacker, state, 'Menace') ? 2 : 1;
    if (validBlockerIds.length >= minBlockersNeeded) {
      blockedSet.add(atkId);
      for (const bid of validBlockerIds) {
        blockingSet.add(bid);
      }
    }
  }
  state.combat.blockedAttackerIds = Array.from(blockedSet);
  state.combat.blockingCreatureIds = Array.from(blockingSet);
}

function aiHasPostBlockerCombatTrick(state: GameState): boolean {
  for (const p of state.players) {
    if (!p.isAi) continue;
    for (const c of p.hand) {
      if (!c.card.types.includes('Instant')) continue;
      if (!canPlayCard(state, p.id, c, 'hand').playable) continue;
      const txt = (c.card.text ?? '').toLowerCase();
      if (
        txt.includes('gets +') ||
        txt.includes('double strike') ||
        txt.includes('indestructible')
      ) {
        return true;
      }
    }
  }
  return false;
}

function anyCombatantHasFirstOrDoubleStrike(state: GameState): boolean {
  const atkPlayer = state.players[state.activePlayerId];
  const defPlayerId: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
  const defPlayer = state.players[defPlayerId];

  for (const atkId of state.combat.attackers) {
    const atk = atkPlayer.battlefield.find((c) => c.instanceId === atkId);
    if (
      atk &&
      (hasKeyword(atk, state, 'First strike') ||
        hasKeyword(atk, state, 'Double strike'))
    ) {
      return true;
    }
    for (const bid of state.combat.blockers[atkId] ?? []) {
      const blk = defPlayer.battlefield.find((b) => b.instanceId === bid);
      if (
        blk &&
        (hasKeyword(blk, state, 'First strike') ||
          hasKeyword(blk, state, 'Double strike'))
      ) {
        return true;
      }
    }
  }
  return false;
}

function runCombatDamageTier(
  state: GameState,
  tier: 'first_strike' | 'normal'
): void {
  const atkPlayerId = state.activePlayerId;
  const defPlayerId: 0 | 1 = atkPlayerId === 0 ? 1 : 0;
  const atkPlayer = state.players[atkPlayerId];
  const defPlayer = state.players[defPlayerId];
  const dealtFirstStrike = new Set<string>(state.combat.firstStrikeDealtIds ?? []);

  for (const atkId of [...state.combat.attackers]) {
    const attacker = atkPlayer.battlefield.find((c) => c.instanceId === atkId);
    if (!attacker) continue;

    const atkStats = getEffectiveStats(attacker, state);
    const atkFirst = hasKeyword(attacker, state, 'First strike');
    const atkDouble = hasKeyword(attacker, state, 'Double strike');
    const atkDealsInTier =
      tier === 'first_strike'
        ? atkFirst || atkDouble
        : !dealtFirstStrike.has(attacker.instanceId) || atkDouble;

    const blockerIds = (state.combat.blockers[atkId] ?? []).filter((bid) =>
      defPlayer.battlefield.some((b) => b.instanceId === bid)
    );

    const effectiveBlockers =
      hasKeyword(attacker, state, 'Menace') &&
      blockerIds.length === 1 &&
      !state.combat.blockedAttackerIds?.includes(atkId)
        ? []
        : blockerIds
            .map((bid) => defPlayer.battlefield.find((b) => b.instanceId === bid)!)
            .filter(Boolean);

    // CR 509.1h: Once an attacker becomes blocked, it remains blocked even if all blockers leave combat!
    const wasDeclaredBlocked =
      Boolean(state.combat.blockedAttackerIds?.includes(atkId)) ||
      effectiveBlockers.length > 0;

    if (atkDealsInTier && atkStats.power > 0) {
      if (tier === 'first_strike') {
        dealtFirstStrike.add(attacker.instanceId);
      }
      let remainingAtkPower = atkStats.power;
      const atkDeathtouch = hasKeyword(attacker, state, 'Deathtouch');
      const atkLifelink = hasKeyword(attacker, state, 'Lifelink');
      const atkTrample = hasKeyword(attacker, state, 'Trample');

      if (!wasDeclaredBlocked) {
        defPlayer.life -= remainingAtkPower;
        state.stats.damageDealt[atkPlayerId] += remainingAtkPower;
        if (atkLifelink) atkPlayer.life += remainingAtkPower;
        addLog(
          state,
          `${attacker.card.name} deals ${remainingAtkPower} combat damage to ${defPlayer.name}.`,
          'combat'
        );
        enqueueTriggersForPermanent(state, attacker, 'ON_COMBAT_DAMAGE_PLAYER');
      } else {
        let totalDealt = 0;
        for (let i = 0; i < effectiveBlockers.length && remainingAtkPower > 0; i++) {
          const blk = effectiveBlockers[i];
          const blkStats = getEffectiveStats(blk, state);
          const neededForLethal = atkDeathtouch
            ? 1
            : Math.max(1, blkStats.toughness - blk.damageMarked);
          const isLastBlocker = i === effectiveBlockers.length - 1;
          const assigned =
            isLastBlocker && !atkTrample
              ? remainingAtkPower
              : Math.min(remainingAtkPower, neededForLethal);

          const dealt = applyDamageToPermanent(
            state,
            blk,
            assigned,
            attacker.card.name,
            { hasDeathtouch: atkDeathtouch && assigned > 0 }
          );
          remainingAtkPower -= assigned;
          totalDealt += dealt;
        }

        if (atkTrample && remainingAtkPower > 0) {
          defPlayer.life -= remainingAtkPower;
          state.stats.damageDealt[atkPlayerId] += remainingAtkPower;
          totalDealt += remainingAtkPower;
          addLog(
            state,
            `${attacker.card.name} tramples ${remainingAtkPower} damage to ${defPlayer.name}!`,
            'combat'
          );
          enqueueTriggersForPermanent(state, attacker, 'ON_COMBAT_DAMAGE_PLAYER');
        } else if (effectiveBlockers.length === 0) {
          addLog(
            state,
            `${attacker.card.name} remains blocked (CR 509.1h) and deals no combat damage.`,
            'combat'
          );
        }

        if (atkLifelink && totalDealt > 0) {
          atkPlayer.life += totalDealt;
        }
      }
    }

    for (const blk of effectiveBlockers) {
      const blkStats = getEffectiveStats(blk, state);
      const blkFirst = hasKeyword(blk, state, 'First strike');
      const blkDouble = hasKeyword(blk, state, 'Double strike');
      const blkDeals =
        tier === 'first_strike'
          ? blkFirst || blkDouble
          : !dealtFirstStrike.has(blk.instanceId) || blkDouble;

      if (blkDeals && blkStats.power > 0) {
        if (tier === 'first_strike') {
          dealtFirstStrike.add(blk.instanceId);
        }
        const blkDealt = applyDamageToPermanent(
          state,
          attacker,
          blkStats.power,
          blk.card.name,
          { hasDeathtouch: hasKeyword(blk, state, 'Deathtouch') }
        );
        if (blkDealt > 0 && hasKeyword(blk, state, 'Lifelink')) {
          defPlayer.life += blkDealt;
        }
      }
    }
  }

  state.combat.firstStrikeDealtIds = Array.from(dealtFirstStrike);
  checkStateBasedActions(state);
}

function resetCombatTracking(): GameState['combat'] {
  return {
    attackers: [],
    blockers: {},
    blockedAttackerIds: [],
    blockingCreatureIds: [],
    damageStepStage: 'none',
    firstStrikeDealtIds: [],
  };
}

function enterOrAdvanceCombatDamageStep(state: GameState): void {
  const stage = state.combat.damageStepStage ?? 'none';

  if (stage === 'none') {
    if (anyCombatantHasFirstOrDoubleStrike(state)) {
      runCombatDamageTier(state, 'first_strike');
      state.combat.damageStepStage = 'first_strike_done';
      autoAdvanceStack(state);
      if (state.winnerId !== null) return;
      // CR 510.4: Grant priority between First Strike damage and Normal Combat Damage if any instant play or stop exists
      if (shouldPauseInStepForPriority(state, 'combat_damage')) {
        addLog(
          state,
          'First strike combat damage dealt — priority open before normal combat damage.',
          'combat'
        );
        return;
      }
    }

    runCombatDamageTier(state, 'normal');
    state.combat.damageStepStage = 'normal_done';
    autoAdvanceStack(state);
    if (state.winnerId !== null) return;

    // CR 510.3 & CR 511.2: Grant priority AFTER combat damage while surviving attackers/blockers are still in combat!
    if (shouldPauseInStepForPriority(state, 'combat_damage')) {
      addLog(
        state,
        'Combat damage dealt — priority open before Postcombat Main Phase.',
        'combat'
      );
      return;
    }

    state.combat = resetCombatTracking();
    state.phase = 'main2';
    return;
  }

  if (stage === 'first_strike_done') {
    runCombatDamageTier(state, 'normal');
    state.combat.damageStepStage = 'normal_done';
    autoAdvanceStack(state);
    if (state.winnerId !== null) return;

    if (shouldPauseInStepForPriority(state, 'combat_damage')) {
      addLog(
        state,
        'Combat damage dealt — priority open before Postcombat Main Phase.',
        'combat'
      );
      return;
    }

    state.combat = resetCombatTracking();
    state.phase = 'main2';
    return;
  }

  // stage === 'normal_done': leave combat and enter Postcombat Main Phase (Main 2)
  state.combat = resetCombatTracking();
  state.phase = 'main2';
}

function emptyAllManaPools(state: GameState): void {
  state.players[0].manaPool = emptyManaPool();
  state.players[1].manaPool = emptyManaPool();
}

function beginPrecombatMainPhase(state: GameState): void {
  state.phase = 'main1';
  const active = state.players[state.activePlayerId];
  // Advance controlled Sagas by +1 lore counter at beginning of precombat main phase
  for (const perm of [...active.battlefield]) {
    if (perm.card.subtypes?.includes('Saga')) {
      const nextLore = (perm.counters.lore ?? 0) + 1;
      perm.counters.lore = nextLore;
      triggerSagaChapter(state, perm, nextLore);
    }
  }
  autoAdvanceStack(state);
}

function completeEndOfTurnCleanupAndPass(state: GameState): void {
  for (const p of state.players) {
    for (const perm of [...p.battlefield]) {
      perm.damageMarked = 0;
      perm.deathtouchDamageReceived = false;
      perm.tempPowerMod = 0;
      perm.tempToughnessMod = 0;
      perm.tempKeywords = [];
      if (perm.tempControlRevertTo !== undefined) {
        const revertTo = perm.tempControlRevertTo;
        perm.tempControlRevertTo = undefined;
        transferPermanentControl(state, perm, revertTo, false);
        addLog(
          state,
          `Control of ${perm.card.name} returns to ${state.players[revertTo].name}.`,
          'info'
        );
      }
    }
  }
  emptyAllManaPools(state);
  checkStateBasedActions(state);
  if (state.winnerId !== null) return;

  const nextActive: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
  state.activePlayerId = nextActive;
  state.turnNumber += 1;
  state.stats.turnsPlayed = state.turnNumber;
  state.combat = resetCombatTracking();
  state.combatBeginPriorityPassed = false;
  state.attackersDeclaredPaused = false;
  state.blockersDeclaredPaused = false;
  state.phase = 'untap';
  addLog(
    state,
    `Turn ${state.turnNumber}: ${state.players[nextActive].name}'s turn.`,
    'info'
  );
  advancePhaseInternal(state);
}

function selectAiCardsToBottomOrDiscard(
  cards: CardInstance[],
  count: number
): CardInstance[] {
  const copy = [...cards];
  const picked: CardInstance[] = [];
  for (let i = 0; i < count && copy.length > 0; i++) {
    const landCount = copy.filter((c) => c.card.types.includes('Land')).length;
    if (landCount > 3) {
      const landIdx = copy.findIndex((c) => c.card.types.includes('Land'));
      if (landIdx >= 0) {
        picked.push(copy.splice(landIdx, 1)[0]);
        continue;
      }
    }
    copy.sort(
      (a, b) =>
        parseManaCost(b.card.manaCost).cmc - parseManaCost(a.card.manaCost).cmc
    );
    picked.push(copy.shift()!);
  }
  return picked;
}

function advancePhaseInternal(state: GameState): void {
  if (state.winnerId !== null) return;

  // If ADVANCE_PHASE is invoked while a cleanup discard prompt is already open (e.g. headless loops), auto-finish cleanup
  if (state.pendingChoice?.isCleanup) {
    const p = state.players[state.pendingChoice.playerId];
    const excess = Math.max(0, p.hand.length - 7);
    if (excess > 0) {
      const autoDisc = selectAiCardsToBottomOrDiscard(p.hand, excess);
      const discIds = new Set(autoDisc.map((c) => c.instanceId));
      p.hand = p.hand.filter((c) => !discIds.has(c.instanceId));
      for (const d of autoDisc) {
        d.zone = 'graveyard';
        p.graveyard.push(d);
      }
      addLog(
        state,
        `${p.name} discards ${autoDisc.length} card(s) to hand size.`,
        'info'
      );
    }
    state.pendingChoice = null;
    completeEndOfTurnCleanupAndPass(state);
    return;
  }

  if (state.stack.length > 0) {
    resolveTopOfStack(state);
    return;
  }

  const active = state.players[state.activePlayerId];

  switch (state.phase) {
    case 'mulligan': {
      state.players[0].hasKeptHand = true;
      state.players[1].hasKeptHand = true;
      state.phase = 'main1';
      addLog(state, `Turn 1 begins (${active.name}).`, 'info');
      break;
    }
    case 'untap': {
      for (const perm of active.battlefield) {
        tryUntapPermanent(state, perm);
        perm.summoningSick = false;
        perm.loyaltyUsedThisTurn = false;
      }
      active.landsPlayedThisTurn = 0;
      state.phase = 'upkeep';
      enqueueBoardTriggers(state, state.activePlayerId, 'ON_UPKEEP');
      autoAdvanceStack(state);
      if (state.winnerId === null && !shouldPauseInStepForPriority(state, 'upkeep')) {
        advancePhaseInternal(state);
      }
      break;
    }
    case 'upkeep': {
      state.phase = 'draw';
      const skipFirstTurnDraw =
        state.turnNumber === 1 && state.activePlayerId === state.startingPlayerId;
      if (!skipFirstTurnDraw) {
        drawCardsForPlayer(state, state.activePlayerId, 1);
        addLog(state, `${active.name} draws a card for turn.`, 'info');
      }
      autoAdvanceStack(state);
      if (state.winnerId === null && !shouldPauseInStepForPriority(state, 'draw')) {
        beginPrecombatMainPhase(state);
      }
      break;
    }
    case 'draw': {
      beginPrecombatMainPhase(state);
      break;
    }
    case 'main1': {
      const hasPotentialAttackers = active.battlefield.some((p) =>
        canCreatureAttack(state, p)
      );
      const hasBeginCombatTriggers = active.battlefield.some((p) =>
        p.parsedAbilities.some(
          (ab) =>
            ab.kind === 'triggered' &&
            ab.trigger === 'ON_BEGIN_COMBAT' &&
            (!ab.effects.some((e) => e.type === 'MOVE_ALL_COUNTERS') ||
              hasAnyCounter(p.counters))
        )
      );
      if (
        hasPotentialAttackers ||
        hasBeginCombatTriggers ||
        hasPhaseStop(state, 'combat_attackers') ||
        hasPhaseStop(state, 'combat_blockers') ||
        hasPhaseStop(state, 'combat_damage')
      ) {
        state.phase = 'combat_attackers';
        state.combat = resetCombatTracking();
        state.combatBeginPriorityPassed = false;
        state.attackersDeclaredPaused = false;
        state.blockersDeclaredPaused = false;

        // Fire Beginning of Combat triggers (e.g. Crystalline Giant, The Ozolith)
        for (const perm of [...active.battlefield]) {
          for (const ab of perm.parsedAbilities) {
            if (
              ab.kind === 'triggered' &&
              ab.trigger === 'ON_BEGIN_COMBAT' &&
              ab.effects.length > 0
            ) {
              if (
                ab.effects.some((e) => e.type === 'MOVE_ALL_COUNTERS') &&
                !hasAnyCounter(perm.counters)
              ) {
                continue;
              }
              enqueueTriggeredAbility(state, perm, state.activePlayerId, ab);
            }
          }
        }
        autoAdvanceStack(state);
      } else {
        state.phase = 'main2';
      }
      break;
    }
    case 'combat_attackers': {
      if (state.attackersDeclaredPaused) {
        state.attackersDeclaredPaused = false;
        state.blockersDeclaredPaused = false;
        state.phase = 'combat_blockers';
        break;
      }
      if (state.combat.attackers.length === 0) {
        state.combat = resetCombatTracking();
        state.phase = 'main2';
        break;
      }
      for (const atkId of state.combat.attackers) {
        const perm = active.battlefield.find((c) => c.instanceId === atkId);
        if (perm) {
          if (!hasKeyword(perm, state, 'Vigilance')) {
            perm.tapped = true;
          }
          enqueueTriggersForPermanent(state, perm, 'ON_ATTACK');
        }
      }
      addLog(
        state,
        `${active.name} attacks with ${state.combat.attackers.length} creature(s).`,
        'combat'
      );
      autoAdvanceStack(state);
      // CR 508.2: Pause in Declare Attackers if triggers remain on stack, stop is set, or Full Control with instant play
      if (
        state.stack.length > 0 ||
        hasPhaseStop(state, 'combat_attackers') ||
        (!state.autoResolveStack && anyHumanHasInstantSpeedPlay(state))
      ) {
        state.attackersDeclaredPaused = true;
        break;
      }
      state.attackersDeclaredPaused = false;
      state.blockersDeclaredPaused = false;
      state.phase = 'combat_blockers';
      break;
    }
    case 'combat_blockers': {
      if (!state.blockersDeclaredPaused) {
        lockInDeclaredBlockers(state);
        // CR 509.2: Grant post-blocker priority whenever any player can cast combat tricks/instants or a stop is set!
        if (
          shouldPauseInStepForPriority(state, 'combat_blockers') ||
          aiHasPostBlockerCombatTrick(state)
        ) {
          state.blockersDeclaredPaused = true;
          addLog(
            state,
            'Blockers declared — cast instants or abilities before combat damage.',
            'combat'
          );
          break;
        }
      }
      state.blockersDeclaredPaused = false;
      state.phase = 'combat_damage';
      enterOrAdvanceCombatDamageStep(state);
      break;
    }
    case 'combat_damage': {
      enterOrAdvanceCombatDamageStep(state);
      break;
    }
    case 'main2': {
      state.phase = 'end';
      enqueueBoardTriggers(state, state.activePlayerId, 'ON_END_STEP');
      autoAdvanceStack(state);
      // CR 513.1: Grant End Step priority if triggers remain, stop is set, or opponent has an instant-speed play!
      if (state.winnerId === null && !shouldPauseInStepForPriority(state, 'end')) {
        advancePhaseInternal(state);
      }
      break;
    }
    case 'end': {
      if (active.hand.length > 7) {
        const excess = active.hand.length - 7;
        if (active.isAi) {
          const toDisc = selectAiCardsToBottomOrDiscard(active.hand, excess);
          const discSet = new Set(toDisc.map((c) => c.instanceId));
          active.hand = active.hand.filter((c) => !discSet.has(c.instanceId));
          for (const d of toDisc) {
            d.zone = 'graveyard';
            active.graveyard.push(d);
          }
          addLog(
            state,
            `${active.name} discards ${toDisc.length} card(s) down to 7 for Cleanup.`,
            'info'
          );
        } else {
          state.pendingChoice = {
            kind: 'discard',
            playerId: active.id,
            count: excess,
            cardIds: active.hand.map((c) => c.instanceId),
            isCleanup: true,
            prompt: `Cleanup Step: Discard ${excess} card${
              excess > 1 ? 's' : ''
            } down to maximum hand size (7).`,
          };
          return;
        }
      }
      completeEndOfTurnCleanupAndPass(state);
      break;
    }
  }
}

function beginOpeningTurnIfReady(state: GameState): void {
  if (
    state.phase === 'mulligan' &&
    state.players[0].hasKeptHand &&
    state.players[1].hasKeptHand &&
    !state.pendingChoice
  ) {
    state.phase = 'main1';
    addLog(
      state,
      `Opening hands kept. ${state.players[state.activePlayerId].name} begins Main Phase 1.`,
      'info'
    );
  }
}

export function applyGameAction(prevState: GameState, action: GameAction): GameState {
  const state = cloneGameState(prevState);

  switch (action.type) {
    case 'TOGGLE_OPEN_HANDS': {
      state.openHands = !state.openHands;
      return state;
    }
    case 'REVEAL_CARD': {
      const player = state.players[action.playerId];
      const card = player.hand.find((c) => c.instanceId === action.instanceId);
      if (!card) return state;
      card.revealedToAll = true;
      recordRevealEvent(
        state,
        action.playerId,
        'Hand Reveal',
        `${player.name} revealed ${card.card.name} from their hand.`,
        [
          {
            instanceId: card.instanceId,
            card: card.card,
            outcome: 'revealed',
          },
        ]
      );
      addLog(
        state,
        `${player.name} reveals ${card.card.name} from their hand.`,
        'action'
      );
      return state;
    }
    case 'REVEAL_HAND': {
      const player = state.players[action.playerId];
      if (player.hand.length === 0) return state;
      for (const c of player.hand) {
        c.revealedToAll = true;
      }
      recordRevealEvent(
        state,
        action.playerId,
        'Reveal Hand',
        `${player.name} revealed their entire hand (${player.hand.length} card${
          player.hand.length === 1 ? '' : 's'
        }).`,
        player.hand.map((c) => ({
          instanceId: c.instanceId,
          card: c.card,
          outcome: 'revealed',
        }))
      );
      addLog(
        state,
        `${player.name} reveals their hand: ${player.hand
          .map((c) => c.card.name)
          .join(', ')}.`,
        'action'
      );
      return state;
    }
    case 'TOGGLE_AUTO_RESOLVE': {
      state.autoResolveStack = !state.autoResolveStack;
      return state;
    }
    case 'PASS_BLOCKER_PRIORITY': {
      lockInDeclaredBlockers(state);
      state.blockersDeclaredPaused = true;
      addLog(
        state,
        'Blockers declared — cast combat tricks or resolve combat damage.',
        'combat'
      );
      return state;
    }
    case 'PASS_PRIORITY': {
      if (state.stack.length > 0) {
        resolveTopOfStack(state);
        return state;
      }
      if (
        state.phase === 'combat_attackers' &&
        !state.attackersDeclaredPaused &&
        state.combat.attackers.length === 0 &&
        !state.combatBeginPriorityPassed
      ) {
        state.combatBeginPriorityPassed = true;
        addLog(state, 'Beginning of Combat priority passed.', 'combat');
        return state;
      }
      advancePhaseInternal(state);
      return state;
    }
    case 'CONCEDE': {
      if (state.winnerId !== null) return state;
      const conceding = state.players[action.playerId];
      const winnerId: 0 | 1 = action.playerId === 0 ? 1 : 0;
      state.winnerId = winnerId;
      state.winReason = `${conceding.name} conceded the match.`;
      addLog(state, `${conceding.name} concedes.`, 'info');
      return state;
    }
    case 'TOGGLE_PHASE_STOP': {
      const cur = new Set<TurnPhase>(state.stopPhases ?? []);
      if (cur.has(action.phase)) {
        cur.delete(action.phase);
      } else {
        cur.add(action.phase);
      }
      state.stopPhases = Array.from(cur);
      return state;
    }
    case 'KEEP_HAND': {
      if (state.winnerId !== null || state.phase !== 'mulligan') return state;
      const p = state.players[action.playerId];
      if (p.hasKeptHand) return state;
      p.hasKeptHand = true;
      const toBottom = Math.min(p.mulliganCount, Math.max(0, p.hand.length - 1));
      if (toBottom > 0) {
        if (p.isAi) {
          const chosen = selectAiCardsToBottomOrDiscard(p.hand, toBottom);
          const chosenIds = new Set(chosen.map((c) => c.instanceId));
          p.hand = p.hand.filter((c) => !chosenIds.has(c.instanceId));
          for (const c of chosen) {
            c.zone = 'library';
            p.library.push(c);
          }
          addLog(
            state,
            `${p.name} keeps ${p.hand.length} cards (put ${toBottom} on bottom of library).`,
            'info'
          );
        } else {
          state.pendingChoice = {
            kind: 'mulligan_bottom',
            playerId: p.id,
            count: toBottom,
            cardIds: p.hand.map((c) => c.instanceId),
            prompt: `London Mulligan: Select ${toBottom} card${
              toBottom > 1 ? 's' : ''
            } to put on the bottom of your library.`,
          };
          return state;
        }
      } else {
        addLog(state, `${p.name} keeps a ${p.hand.length}-card hand.`, 'info');
      }
      beginOpeningTurnIfReady(state);
      return state;
    }
    case 'MULLIGAN': {
      if (state.winnerId !== null || state.phase !== 'mulligan') return state;
      const p = state.players[action.playerId];
      if (p.hasKeptHand || p.mulliganCount >= 6) return state;
      p.mulliganCount += 1;
      for (const c of p.hand) {
        c.zone = 'library';
        p.library.push(c);
      }
      p.hand = [];
      shuffleInPlace(p.library);
      // CR 103.4: Drawing a mulligan hand of fewer than 7 cards from a micro-deck does NOT cause a deckout loss
      const drawCount = Math.min(7, p.library.length);
      const drawn = p.library.splice(0, drawCount);
      for (const c of drawn) {
        c.zone = 'hand';
        p.hand.push(c);
      }
      const keepCount = Math.max(0, Math.min(p.hand.length, Math.max(1, 7 - p.mulliganCount)));
      addLog(
        state,
        `${p.name} takes London Mulligan #${p.mulliganCount} (draws ${drawCount}, will keep ${keepCount}).`,
        'info'
      );
      return state;
    }
    case 'SANDBOX_MULLIGAN_FREE': {
      if (state.winnerId !== null) return state;
      const p = state.players[action.playerId];
      for (const c of p.hand) {
        c.zone = 'library';
        p.library.push(c);
      }
      p.hand = [];
      shuffleInPlace(p.library);
      const drawCount = Math.min(7, p.library.length);
      const drawn = p.library.splice(0, drawCount);
      for (const c of drawn) {
        c.zone = 'hand';
        p.hand.push(c);
      }
      addLog(
        state,
        `Tabletop: ${p.name} takes a friendly free ${drawCount}-card mulligan.`,
        'sandbox'
      );
      return state;
    }
    case 'ADVANCE_PHASE': {
      advancePhaseInternal(state);
      return state;
    }
    case 'PLAY_LAND': {
      const cardInst = state.players[action.playerId].hand.find(
        (c) => c.instanceId === action.instanceId
      );
      if (!cardInst) return state;
      const check = canPlayCard(state, action.playerId, cardInst, 'hand');
      if (!check.playable) return state;

      const player = state.players[action.playerId];
      const idx = player.hand.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const [landInst] = player.hand.splice(idx, 1);
      resetCardForZoneChange(state, landInst, 'battlefield', {
        preserveController: true,
      });
      landInst.controllerId = action.playerId;
      player.landsPlayedThisTurn += 1;
      state.stats.landsPlayed[action.playerId] += 1;
      addLog(state, `${player.name} plays ${landInst.card.name}.`, 'action');
      enterBattlefield(state, landInst);
      autoAdvanceStack(state, action.playerId);
      return state;
    }
    case 'CYCLE_CARD': {
      const player = state.players[action.playerId];
      const idx = player.hand.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = player.hand[idx];
      const check = canCycleCard(state, action.playerId, cardInst);
      if (!check.cyclable || !check.cost) return state;

      const payment = planManaPayment(check.cost, player);
      if (!payment.playable) return state;
      for (const srcId of payment.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = payment.remainingPool;

      player.hand.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'graveyard');
      state.players[cardInst.ownerId].graveyard.push(cardInst);
      addLog(state, `${player.name} cycles ${cardInst.card.name}.`, 'action');
      // Enqueue "When you cycle ~" triggers (e.g. Titanoth Rex, Void Beckoner, Splendor Mare)
      enqueueTriggersForPermanent(state, cardInst, 'ON_CYCLE_SELF', action.playerId);
      drawCardsForPlayer(state, action.playerId, 1);
      autoAdvanceStack(state, action.playerId);
      return state;
    }
    case 'CAST_SPELL': {
      const fromZone = action.fromZone ?? 'hand';
      const player = state.players[action.playerId];
      const sourceArr = fromZone === 'graveyard' ? player.graveyard : player.hand;
      const idx = sourceArr.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = sourceArr[idx];

      const check = canPlayCard(state, action.playerId, cardInst, fromZone);
      if (!check.playable) return state;

      const spellEffect = cardInst.parsedAbilities.find(
        (a) => a.kind === 'spell_effect'
      );
      let effectsToRun: EffectAtom[] = spellEffect?.effects ?? [];
      let reqsToUse: TargetRequirement[] = spellEffect?.targets ?? [];

      if (spellEffect?.modes && spellEffect.modes.length > 0) {
        const modeIdx =
          action.modeIndex !== undefined && spellEffect.modes[action.modeIndex]
            ? action.modeIndex
            : check.modes?.find((m) => m.legal)?.index ?? 0;
        const selectedMode = spellEffect.modes[modeIdx];
        effectsToRun = selectedMode.effects;
        reqsToUse = selectedMode.targets;
      }

      // Validate all mandatory targets BEFORE deducting mana or moving the card out of hand/graveyard!
      const chosenTargets = action.targetIds ?? [];
      for (let i = 0; i < reqsToUse.length; i++) {
        const req = reqsToUse[i];
        const tid = chosenTargets[i];
        if (!tid) {
          if (!req.optional) return state;
          continue;
        }
        const legal = getValidTargets(
          state,
          action.playerId,
          req,
          cardInst.instanceId
        );
        if (!legal.includes(tid)) return state;
      }

      const xVal = Math.max(0, action.xValue ?? 0);
      const isKicked = Boolean(action.kicked && check.kickerCost);
      const totalCostString = isKicked
        ? combineManaCosts(check.effectiveBaseCost, check.kickerCost)
        : check.effectiveBaseCost;

      const payment = planManaPayment(totalCostString, player, undefined, xVal);
      if (!payment.playable) return state;

      for (const srcId of payment.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = payment.remainingPool;

      sourceArr.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'stack', {
        preserveController: true,
      });
      cardInst.controllerId = action.playerId;
      cardInst.castXValue = xVal;
      cardInst.wasKicked = isKicked;
      cardInst.castFromFlashback = fromZone === 'graveyard';
      state.stats.spellsCast[action.playerId] += 1;

      state.stack.push({
        stackId: `stk_${state.nextUid++}`,
        sourceInstanceId: cardInst.instanceId,
        controllerId: action.playerId,
        title: `${cardInst.card.name}${isKicked ? ' (Kicked)' : ''}${
          fromZone === 'graveyard' ? ' (Flashback)' : ''
        }`,
        card: cardInst.card,
        kind: 'spell',
        spellInstance: cardInst,
        effects: effectsToRun,
        targetIds: chosenTargets,
        targetRequirements: reqsToUse,
        xValue: xVal,
        wasKicked: isKicked,
      });

      addLog(
        state,
        `${player.name} casts ${cardInst.card.name}${
          check.hasX ? ` (X=${xVal})` : ''
        }${isKicked ? ' [Kicked]' : ''}${
          fromZone === 'graveyard' ? ' [Flashback]' : ''
        }.`,
        'action'
      );

      // Enqueue ON_CAST_SELF triggers (e.g. Hydroid Krasis) on top of the spell on the stack!
      enqueueTriggersForPermanent(state, cardInst, 'ON_CAST_SELF', action.playerId);

      if (!cardInst.card.types.includes('Creature')) {
        enqueueBoardTriggers(state, action.playerId, 'ON_CAST_NONCREATURE');
      }

      autoAdvanceStack(state, action.playerId);
      return state;
    }
    case 'ACTIVATE_ABILITY': {
      const player = state.players[action.playerId];
      const perm = player.battlefield.find((b) => b.instanceId === action.instanceId);
      if (!perm) return state;
      const ability = perm.parsedAbilities.find((a) => a.id === action.abilityId);
      if (!ability) return state;

      const check = canActivatePermanentAbility(state, action.playerId, perm, ability);
      if (!check.activatable) return state;

      // Validate mandatory targets BEFORE paying costs!
      const reqs = ability.targets ?? [];
      const chosenTargets = action.targetIds ?? [];
      for (let i = 0; i < reqs.length; i++) {
        const req = reqs[i];
        const tid = chosenTargets[i];
        if (!tid) {
          if (!req.optional) return state;
          continue;
        }
        const legal = getValidTargets(state, action.playerId, req, perm.instanceId);
        if (!legal.includes(tid)) return state;
      }

      const cost = ability.cost ?? {};
      if (cost.manaCost) {
        const plan = planManaPayment(
          cost.manaCost,
          player,
          cost.tapSelf || cost.sacrificeSelf ? perm.instanceId : undefined
        );
        if (!plan.playable) return state;
        for (const srcId of plan.tappedSourceIds) {
          const p = player.battlefield.find((b) => b.instanceId === srcId);
          if (p) p.tapped = true;
        }
        player.manaPool = plan.remainingPool;
      }

      // Snapshot Last Known Information (CR 608.2h) and source instanceId BEFORE paying tap/loyalty/sacrifice costs!
      const sourceInstanceIdBeforeCost = perm.instanceId;
      const sourceLkiBeforeCost = getEffectiveStats(perm, state);

      // Compute subtype multiplier before sacrificing if applicable
      const addMana = ability.effects.find((e) => e.type === 'ADD_MANA');
      let manaScaleMultiplier = 1;
      if (addMana && addMana.type === 'ADD_MANA' && addMana.scaleBySubtype) {
        const subLower = addMana.scaleBySubtype.toLowerCase();
        manaScaleMultiplier = player.battlefield.filter((p) =>
          p.card.subtypes?.some((s) => s.toLowerCase() === subLower)
        ).length;
      }

      if (cost.tapSelf) perm.tapped = true;
      if (cost.payLife) player.life -= cost.payLife;
      if (cost.loyaltyDelta !== undefined) {
        perm.counters.loyalty = (perm.counters.loyalty ?? 0) + cost.loyaltyDelta;
        perm.loyaltyUsedThisTurn = true;
      }
      if (cost.removeCounter) {
        removeCountersFromRecord(
          perm.counters,
          cost.removeCounter.count,
          cost.removeCounter.counterType
        );
      }
      if (cost.discardCard && player.hand.length > 0) {
        const d = player.hand.pop()!;
        resetCardForZoneChange(state, d, 'graveyard');
        state.players[d.ownerId].graveyard.push(d);
      }
      if (cost.sacrificeSelf) {
        movePermanentOffBattlefield(state, perm, 'graveyard');
      }

      if (ability.kind === 'mana') {
        if (addMana && addMana.type === 'ADD_MANA') {
          let optIdx = action.manaChoiceIndex;
          if (optIdx === undefined) {
            if (addMana.options.length > 1) {
              // Pick the color option most demanded by spells in the player's hand
              const colorDemand: Record<string, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
              for (const handCard of player.hand) {
                if (handCard.card.types.includes('Land')) continue;
                const parsed = parseManaCost(handCard.card.manaCost);
                for (const col of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
                  colorDemand[col] += parsed.colors[col];
                }
              }
              let bestIdx = 0;
              let bestScore = -1;
              for (let i = 0; i < addMana.options.length; i++) {
                const score = addMana.options[i].reduce(
                  (sum, col) => sum + (colorDemand[col] ?? 0),
                  0
                );
                if (score > bestScore) {
                  bestScore = score;
                  bestIdx = i;
                }
              }
              optIdx = bestIdx;
            } else {
              optIdx = 0;
            }
          }
          const chosen = addMana.options[optIdx] ?? addMana.options[0] ?? ['C'];
          for (let i = 0; i < manaScaleMultiplier; i++) {
            for (const c of chosen) {
              player.manaPool[c] += 1;
            }
          }
        }
        checkStateBasedActions(state);
        // CR 605.3b: Mana abilities do NOT use the stack and NEVER auto-resolve items already on the stack!
        return state;
      }

      state.stack.push({
        stackId: `stk_${state.nextUid++}`,
        sourceInstanceId: sourceInstanceIdBeforeCost,
        controllerId: action.playerId,
        title: `${perm.card.name} ability`,
        card: perm.card,
        kind: 'activated',
        sourceLki: sourceLkiBeforeCost,
        effects: ability.effects,
        targetIds: chosenTargets,
        targetRequirements: reqs,
      });
      addLog(
        state,
        `${player.name} activates ${perm.card.name}: ${ability.rawText.replace(/~/g, perm.card.name)}`,
        'action'
      );

      checkStateBasedActions(state);
      const hasInteractiveSearch =
        !player.isAi &&
        ability.effects.some(
          (e) =>
            e.type === 'SEARCH_LIBRARY' ||
            e.type === 'SEARCH_BASIC_LAND' ||
            e.type === 'LOOK_TOP_LIBRARY'
        );
      if (hasInteractiveSearch && !state.autoResolveStack) {
        const topItem = state.stack[state.stack.length - 1];
        const oppId: 0 | 1 = action.playerId === 0 ? 1 : 0;
        if (topItem && !canPlayerRespondToStackItem(state, oppId, topItem)) {
          resolveTopOfStack(state);
        }
      } else {
        autoAdvanceStack(state, action.playerId);
      }
      return state;
    }
    case 'RESOLVE_TOP_STACK': {
      resolveTopOfStack(state);
      return state;
    }
    case 'RESOLVE_ALL_STACK': {
      while (state.stack.length > 0 && !state.pendingChoice && state.winnerId === null) {
        resolveTopOfStack(state);
      }
      return state;
    }
    case 'COUNTER_STACK_ITEM': {
      const idx = state.stack.findIndex((s) => s.stackId === action.stackId);
      if (idx >= 0) {
        const [removed] = state.stack.splice(idx, 1);
        if (removed.spellInstance) {
          finishSpellToPostStackZone(state, removed.spellInstance);
        }
        addLog(state, `Sandbox: Countered ${removed.title} on the stack.`, 'sandbox');
      }
      return state;
    }
    case 'TOGGLE_ATTACKER': {
      if (state.phase !== 'combat_attackers' || state.attackersDeclaredPaused) {
        return state;
      }
      const active = state.players[state.activePlayerId];
      const perm = active.battlefield.find((c) => c.instanceId === action.instanceId);
      if (!perm || !canCreatureAttack(state, perm)) return state;

      const idx = state.combat.attackers.indexOf(action.instanceId);
      if (idx >= 0) {
        state.combat.attackers.splice(idx, 1);
      } else {
        state.combat.attackers.push(action.instanceId);
      }
      return state;
    }
    case 'ATTACK_ALL': {
      if (state.phase !== 'combat_attackers' || state.attackersDeclaredPaused) {
        return state;
      }
      const active = state.players[state.activePlayerId];
      state.combat.attackers = active.battlefield
        .filter((c) => canCreatureAttack(state, c))
        .map((c) => c.instanceId);
      return state;
    }
    case 'ASSIGN_BLOCKER': {
      if (state.phase !== 'combat_blockers' || state.blockersDeclaredPaused) {
        return state;
      }
      const defId: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
      const defPlayer = state.players[defId];
      const atkPlayer = state.players[state.activePlayerId];
      const blocker = defPlayer.battlefield.find(
        (c) => c.instanceId === action.blockerId
      );
      if (!blocker) return state;

      for (const atkId of Object.keys(state.combat.blockers)) {
        state.combat.blockers[atkId] = state.combat.blockers[atkId].filter(
          (id) => id !== action.blockerId
        );
      }

      if (action.attackerId) {
        const attacker = atkPlayer.battlefield.find(
          (c) => c.instanceId === action.attackerId
        );
        if (
          attacker &&
          state.combat.attackers.includes(action.attackerId) &&
          canCreatureBlockAttacker(state, blocker, attacker)
        ) {
          if (!state.combat.blockers[action.attackerId]) {
            state.combat.blockers[action.attackerId] = [];
          }
          state.combat.blockers[action.attackerId].push(action.blockerId);
        }
      }
      return state;
    }
    case 'RESOLVE_PENDING_CHOICE': {
      const choice = state.pendingChoice;
      if (!choice) return state;
      const player = state.players[choice.playerId];
      const wasCleanup = Boolean(choice.isCleanup);

      if (choice.kind === 'scry') {
        const bottomSet = new Set(action.bottomIds ?? []);
        const topSlice = player.library.splice(0, choice.count);
        const keepTop = topSlice.filter((c) => !bottomSet.has(c.instanceId));
        const sendBottom = topSlice.filter((c) => bottomSet.has(c.instanceId));
        player.library.unshift(...keepTop);
        player.library.push(...sendBottom);
        addLog(
          state,
          `${player.name} scries (${keepTop.length} top, ${sendBottom.length} bottom).`,
          'info'
        );
      } else if (choice.kind === 'mulligan_bottom') {
        const bottomSet = new Set(action.bottomIds ?? []);
        const toBottom = player.hand.filter((c) => bottomSet.has(c.instanceId));
        player.hand = player.hand.filter((c) => !bottomSet.has(c.instanceId));
        for (const c of toBottom) {
          c.zone = 'library';
          c.revealedToAll = false;
          player.library.push(c);
        }
        addLog(
          state,
          `${player.name} keeps ${player.hand.length} cards (${toBottom.length} put on bottom of library).`,
          'info'
        );
      } else if (choice.kind === 'search_library') {
        const chosenId = action.selectedCardId;
        const shouldReveal = Boolean(
          choice.reveal ?? choice.destination === 'battlefield'
        );
        const sourceLabel = choice.sourceName ?? 'Library Search';

        if (chosenId) {
          const idx = player.library.findIndex(
            (c) => c.instanceId === chosenId
          );
          if (idx >= 0) {
            const [picked] = player.library.splice(idx, 1);
            shuffleInPlace(player.library);
            if (choice.destination === 'battlefield') {
              enterBattlefield(state, picked);
              if (choice.entersTapped) picked.tapped = true;
              recordRevealEvent(
                state,
                choice.playerId,
                sourceLabel,
                `${player.name} searched and put ${picked.card.name} onto the battlefield${
                  choice.entersTapped ? ' tapped' : ''
                }.`,
                [
                  {
                    instanceId: picked.instanceId,
                    card: picked.card,
                    outcome: 'battlefield',
                  },
                ]
              );
              addLog(
                state,
                `${player.name} searches library, puts ${picked.card.name} onto the battlefield${
                  choice.entersTapped ? ' tapped' : ''
                }, and shuffles.`,
                'action'
              );
            } else if (choice.destination === 'top_of_library') {
              picked.zone = 'library';
              picked.revealedToAll = shouldReveal;
              player.library.unshift(picked);
              if (shouldReveal) {
                recordRevealEvent(
                  state,
                  choice.playerId,
                  sourceLabel,
                  `${player.name} revealed ${picked.card.name} and put it on top of their library.`,
                  [
                    {
                      instanceId: picked.instanceId,
                      card: picked.card,
                      outcome: 'top_of_library',
                    },
                  ]
                );
                addLog(
                  state,
                  `${player.name} searches library, reveals ${picked.card.name}, shuffles, and puts it on top of library.`,
                  'action'
                );
              } else {
                addLog(
                  state,
                  `${player.name} searches library, shuffles, and puts a card on top of library (not revealed).`,
                  'action'
                );
              }
            } else {
              picked.zone = 'hand';
              picked.revealedToAll = shouldReveal;
              player.hand.push(picked);
              if (shouldReveal) {
                recordRevealEvent(
                  state,
                  choice.playerId,
                  sourceLabel,
                  `${player.name} revealed ${picked.card.name} and put it into their hand.`,
                  [
                    {
                      instanceId: picked.instanceId,
                      card: picked.card,
                      outcome: 'hand',
                    },
                  ]
                );
                addLog(
                  state,
                  `${player.name} searches library, reveals ${picked.card.name}, puts it into hand, and shuffles.`,
                  'action'
                );
              } else {
                addLog(
                  state,
                  `${player.name} searches library, puts a card into hand (not revealed), and shuffles.`,
                  'action'
                );
              }
            }
          }
        } else {
          shuffleInPlace(player.library);
          addLog(
            state,
            `${player.name} searches library (fails to find) and shuffles.`,
            'info'
          );
        }
      } else if (choice.kind === 'look_top_library') {
        const lookedIdSet = new Set(choice.cardIds);
        const lookedMap = new Map<string, CardInstance>();
        for (const c of player.library) {
          if (lookedIdSet.has(c.instanceId)) {
            lookedMap.set(c.instanceId, c);
          }
        }
        const lookedCards = choice.cardIds
          .map((id) => lookedMap.get(id))
          .filter((c): c is CardInstance => Boolean(c));

        // Remove looked-at cards from library before placing them in destinations
        player.library = player.library.filter(
          (c) => !lookedIdSet.has(c.instanceId)
        );

        const eligibleSet = new Set(choice.eligibleCardIds ?? choice.cardIds);
        const maxPick = choice.pickCount ?? 1;
        const requestedPickIds =
          action.pickedIds ??
          (action.selectedCardId ? [action.selectedCardId] : []);
        const validPickedIds = requestedPickIds
          .filter((id) => eligibleSet.has(id) && lookedMap.has(id))
          .slice(0, maxPick);
        const pickedSet = new Set(validPickedIds);

        const pickedCards = validPickedIds
          .map((id) => lookedMap.get(id)!)
          .filter(Boolean);

        // Preserve user-specified order for remaining cards (for bottom/top ordering)
        const remainingPool = lookedCards.filter(
          (c) => !pickedSet.has(c.instanceId)
        );
        const orderedRestIds = action.orderedRestIds ?? [];
        const orderedRest: CardInstance[] = [];
        const addedRest = new Set<string>();
        for (const id of orderedRestIds) {
          if (!pickedSet.has(id) && lookedMap.has(id) && !addedRest.has(id)) {
            orderedRest.push(lookedMap.get(id)!);
            addedRest.add(id);
          }
        }
        for (const c of remainingPool) {
          if (!addedRest.has(c.instanceId)) {
            orderedRest.push(c);
            addedRest.add(c.instanceId);
          }
        }

        const pickDest = choice.destination ?? 'hand';
        const restDest = choice.restDestination ?? 'bottom_of_library';
        const revealAll = Boolean(choice.revealAll);
        const revealPicked = Boolean(choice.revealPicked || revealAll);
        const sourceLabel = choice.sourceName ?? 'Top of Library';

        // Move picked cards
        if (pickDest === 'top_of_library') {
          for (const c of pickedCards) {
            c.zone = 'library';
            c.revealedToAll = revealPicked;
          }
          player.library.unshift(...pickedCards);
        } else {
          for (const c of pickedCards) {
            if (pickDest === 'battlefield') {
              enterBattlefield(state, c);
              if (choice.entersTapped) c.tapped = true;
            } else {
              c.zone = 'hand';
              c.revealedToAll = revealPicked;
              player.hand.push(c);
            }
          }
        }

        // Move remaining cards
        if (restDest === 'top_of_library') {
          for (const c of orderedRest) {
            c.zone = 'library';
            c.revealedToAll = revealAll;
          }
          player.library.unshift(...orderedRest);
        } else {
          for (const c of orderedRest) {
            c.revealedToAll = false;
            if (restDest === 'graveyard') {
              c.zone = 'graveyard';
              player.graveyard.push(c);
            } else if (restDest === 'exile') {
              c.zone = 'exile';
              player.exile.push(c);
            } else {
              c.zone = 'library';
              player.library.push(c);
            }
          }
        }

        const pickOutcome: RevealCardOutcome =
          pickDest === 'battlefield'
            ? 'battlefield'
            : pickDest === 'top_of_library'
            ? 'top_of_library'
            : 'hand';
        const restOutcome: RevealCardOutcome = restDest;

        if (revealAll) {
          const entries: RevealEventCard[] = lookedCards.map((c) => ({
            instanceId: c.instanceId,
            card: c.card,
            outcome: pickedSet.has(c.instanceId) ? pickOutcome : restOutcome,
          }));
          recordRevealEvent(
            state,
            choice.playerId,
            sourceLabel,
            `${player.name} revealed the top ${lookedCards.length} cards (${
              pickedCards.length > 0
                ? `took ${pickedCards.map((c) => c.card.name).join(', ')}`
                : 'took none'
            }, rest → ${restDest.replace(/_/g, ' ')}).`,
            entries
          );
          addLog(
            state,
            `${player.name} reveals top ${lookedCards.length} (${lookedCards
              .map((c) => c.card.name)
              .join(', ')})${
              pickedCards.length > 0
                ? `, puts ${pickedCards
                    .map((c) => c.card.name)
                    .join(', ')} into ${pickDest.replace(/_/g, ' ')}`
                : ''
            }, rest to ${restDest.replace(/_/g, ' ')}.`,
            'action'
          );
        } else if (revealPicked && pickedCards.length > 0) {
          recordRevealEvent(
            state,
            choice.playerId,
            sourceLabel,
            `${player.name} looked at top ${lookedCards.length} and revealed ${pickedCards
              .map((c) => c.card.name)
              .join(', ')} (→ ${pickDest.replace(/_/g, ' ')}).`,
            pickedCards.map((c) => ({
              instanceId: c.instanceId,
              card: c.card,
              outcome: pickOutcome,
            }))
          );
          addLog(
            state,
            `${player.name} looks at top ${lookedCards.length}, reveals ${pickedCards
              .map((c) => c.card.name)
              .join(', ')} and puts ${
              pickedCards.length > 1 ? 'them' : 'it'
            } into ${pickDest.replace(/_/g, ' ')}, rest to ${restDest.replace(
              /_/g,
              ' '
            )}.`,
            'action'
          );
        } else {
          addLog(
            state,
            `${player.name} looks at top ${lookedCards.length} cards${
              pickedCards.length > 0
                ? `, puts ${pickedCards.length} into ${pickDest.replace(
                    /_/g,
                    ' '
                  )} (not revealed)`
                : ''
            }, rest to ${restDest.replace(/_/g, ' ')}.`,
            'action'
          );
        }
      } else if (choice.kind === 'discard') {
        const discSet = new Set(action.discardIds ?? []);
        const toDiscard = player.hand.filter((c) => discSet.has(c.instanceId));
        player.hand = player.hand.filter((c) => !discSet.has(c.instanceId));
        for (const d of toDiscard) {
          d.zone = 'graveyard';
          d.revealedToAll = false;
          player.graveyard.push(d);
        }
        addLog(
          state,
          `${player.name} discards ${toDiscard.length} card(s).`,
          'action'
        );
      }

      state.pendingChoice = null;

      if (choice.kind === 'mulligan_bottom') {
        beginOpeningTurnIfReady(state);
        return state;
      }

      if (wasCleanup && state.phase === 'end') {
        completeEndOfTurnCleanupAndPass(state);
        return state;
      }

      autoAdvanceStack(state, choice.playerId);
      return state;
    }

    // ============== TABLETOP SANDBOX ACTIONS ==============
    case 'SANDBOX_MOVE_CARD': {
      const found = findCardAnywhere(state, action.instanceId);
      if (!found) return state;
      const { card, player, zone: fromZone } = found;
      if (fromZone === action.toZone && action.toZone !== 'library') return state;

      if (fromZone === 'battlefield') {
        movePermanentOffBattlefield(
          state,
          card,
          action.toZone as 'graveyard' | 'exile' | 'hand' | 'library' | 'sideboard',
          action.toTopOfLibrary ?? true
        );
      } else {
        player[fromZone] = player[fromZone].filter(
          (c) => c.instanceId !== card.instanceId
        );
        if (action.toZone === 'battlefield') {
          resetCardForZoneChange(state, card, 'battlefield', {
            preserveController: true,
          });
          enterBattlefield(state, card);
        } else if (action.toZone === 'library') {
          resetCardForZoneChange(state, card, 'library');
          const owner = state.players[card.ownerId];
          if (action.toTopOfLibrary ?? true) owner.library.unshift(card);
          else owner.library.push(card);
        } else {
          resetCardForZoneChange(state, card, action.toZone);
          const owner = state.players[card.ownerId];
          owner[action.toZone].push(card);
        }
      }
      addLog(
        state,
        `Tabletop: Moved ${card.card.name} from ${fromZone} to ${action.toZone}.`,
        'sandbox'
      );
      checkStateBasedActions(state);
      return state;
    }
    case 'SANDBOX_TOGGLE_TAP': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        found.card.tapped = !found.card.tapped;
        addLog(
          state,
          `Tabletop: ${found.card.tapped ? 'Tapped' : 'Untapped'} ${found.card.card.name}.`,
          'sandbox'
        );
      }
      return state;
    }
    case 'SANDBOX_UNTAP_ALL': {
      const p = state.players[action.playerId];
      for (const perm of p.battlefield) perm.tapped = false;
      addLog(state, `Tabletop: Untapped all permanents for ${p.name}.`, 'sandbox');
      return state;
    }
    case 'SANDBOX_MODIFY_COUNTER': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        const normType = normalizeCounterType(action.counterType);
        addCounterToRecord(found.card.counters, normType, action.delta);
        addLog(
          state,
          `Tabletop: Adjusted ${normType} counter on ${found.card.card.name} (${action.delta > 0 ? '+' : ''}${action.delta}).`,
          'sandbox'
        );
        checkStateBasedActions(state);
      }
      return state;
    }
    case 'SANDBOX_MODIFY_PLAYER_COUNTER': {
      const p = state.players[action.playerId];
      if (!p.counters) p.counters = {};
      const normType = normalizeCounterType(action.counterType);
      addCounterToRecord(p.counters, normType, action.delta);
      addLog(
        state,
        `Tabletop: Adjusted ${normType} counter on ${p.name} (${action.delta > 0 ? '+' : ''}${action.delta}).`,
        'sandbox'
      );
      checkStateBasedActions(state);
      return state;
    }
    case 'SANDBOX_PUMP_CARD': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        found.card.tempPowerMod += action.powerDelta;
        found.card.tempToughnessMod += action.toughnessDelta;
        checkStateBasedActions(state);
      }
      return state;
    }
    case 'SANDBOX_CREATE_TOKEN': {
      const tokenCard: AtomicCard = {
        name: action.name,
        manaValue: 0,
        colors: action.colors,
        colorIdentity: action.colors,
        type: `Token ${action.types.join(' ')}${action.subtypes.length ? ` — ${action.subtypes.join(' ')}` : ''}`,
        types: action.types,
        subtypes: action.subtypes,
        keywords: action.keywords,
        text: action.text ?? action.keywords.join(', '),
        power: action.types.includes('Creature') ? String(action.power) : undefined,
        toughness: action.types.includes('Creature')
          ? String(action.toughness)
          : undefined,
      };
      const inst = makeCardInstance(
        state.nextUid++,
        action.playerId,
        tokenCard,
        'battlefield',
        true
      );
      enterBattlefield(state, inst);
      addLog(state, `Tabletop: Created ${action.name} token.`, 'sandbox');
      return state;
    }
    case 'SANDBOX_CLONE_PERMANENT': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        const clone = makeCardInstance(
          state.nextUid++,
          found.card.controllerId,
          structuredClone(found.card.card),
          'battlefield',
          true
        );
        enterBattlefield(state, clone);
        addLog(
          state,
          `Tabletop: Created token copy of ${found.card.card.name}.`,
          'sandbox'
        );
        checkStateBasedActions(state);
      }
      return state;
    }
    case 'SANDBOX_ADJUST_LIFE': {
      const p = state.players[action.playerId];
      p.life += action.delta;
      addLog(
        state,
        `Tabletop: ${p.name} life ${action.delta > 0 ? '+' : ''}${action.delta} (now ${p.life}).`,
        'sandbox'
      );
      checkStateBasedActions(state);
      return state;
    }
    case 'SANDBOX_ADJUST_MANA': {
      const p = state.players[action.playerId];
      p.manaPool[action.color as ManaColor] = Math.max(
        0,
        p.manaPool[action.color as ManaColor] + action.delta
      );
      return state;
    }
    case 'SANDBOX_DRAW': {
      drawCardsForPlayer(state, action.playerId, action.count);
      addLog(
        state,
        `Tabletop: ${state.players[action.playerId].name} draws ${action.count}.`,
        'sandbox'
      );
      return state;
    }
    case 'SANDBOX_SHUFFLE': {
      shuffleInPlace(state.players[action.playerId].library);
      addLog(
        state,
        `Tabletop: ${state.players[action.playerId].name} shuffles library.`,
        'sandbox'
      );
      return state;
    }
    case 'SANDBOX_CHANGE_CONTROLLER': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        const nextCtrl: 0 | 1 = found.card.controllerId === 0 ? 1 : 0;
        found.card.tempControlRevertTo = undefined;
        transferPermanentControl(state, found.card, nextCtrl, false);
        addLog(
          state,
          `Tabletop: Transferred control of ${found.card.card.name} to ${state.players[nextCtrl].name}.`,
          'sandbox'
        );
        checkStateBasedActions(state);
      }
      return state;
    }
    case 'SANDBOX_SET_NOTE': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found) {
        const trimmed = action.note.trim();
        found.card.customNote = trimmed.length > 0 ? trimmed : undefined;
        addLog(
          state,
          trimmed
            ? `Tabletop: Marked ${found.card.card.name} ("${trimmed}").`
            : `Tabletop: Cleared note on ${found.card.card.name}.`,
          'sandbox'
        );
      }
      return state;
    }
    case 'SANDBOX_TOGGLE_FACE_DOWN': {
      const found = findCardAnywhere(state, action.instanceId);
      if (found && found.zone === 'battlefield') {
        found.card.isFaceDown = !found.card.isFaceDown;
        addLog(
          state,
          `Tabletop: Turned ${found.card.card.name} ${
            found.card.isFaceDown ? 'face-down (2/2)' : 'face-up'
          }.`,
          'sandbox'
        );
        checkStateBasedActions(state);
      }
      return state;
    }
    case 'SANDBOX_ROLL_DIE': {
      const p = state.players[action.playerId];
      const rolled =
        action.result ?? Math.floor(Math.random() * action.sides) + 1;
      if (action.sides === 2) {
        addLog(
          state,
          `Tabletop: ${p.name} flipped a coin — ${rolled === 1 ? 'Heads' : 'Tails'}!`,
          'sandbox'
        );
      } else {
        addLog(
          state,
          `Tabletop: ${p.name} rolled a d${action.sides} — ${rolled}.`,
          'sandbox'
        );
      }
      return state;
    }
    case 'SANDBOX_SPAWN_CARD': {
      const inst = makeCardInstance(
        state.nextUid++,
        action.playerId,
        action.card,
        action.toZone,
        false
      );
      if (action.toZone === 'battlefield') {
        enterBattlefield(state, inst);
      } else {
        state.players[action.playerId].hand.push(inst);
      }
      addLog(
        state,
        `Tabletop: Spawned ${action.card.name} into ${state.players[action.playerId].name}'s ${action.toZone}.`,
        'sandbox'
      );
      return state;
    }
  }
}
