import {
  cardHasSubtype,
  computeAffinityReduction,
  evaluateBlockEvasion,
  getEffectiveColors,
  getNumericKeywordTotal,
  getWardCostFromKeywords,
  hasHexproofFromSource,
  hasProtectionFromSource,
} from './abilities';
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
  LibraryCardFilter,
  matchesLibraryFilter,
  normalizeLibraryFilter,
} from './libraryOps';
import {
  combineManaCosts,
  computeMaxAffordableX,
  emptyManaPool,
  getEffectiveAddManaOptions,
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
  HandExileFilter,
  ManaColor,
  ModalConfig,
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
  TurnTrackers,
  ZoneType,
} from './types';

export function matchesHandExileFilter(
  card: AtomicCard,
  filter?: HandExileFilter
): boolean {
  if (!filter) return true;
  const colors = getEffectiveColors(card);
  if (filter.colorless && colors.length > 0) return false;
  if (filter.colors && filter.colors.length > 0) {
    if (!filter.colors.some((c) => colors.includes(c))) return false;
  }
  if (filter.excludeTypes && filter.excludeTypes.length > 0) {
    if (filter.excludeTypes.some((t) => card.types.includes(t))) return false;
  }
  if (filter.cardTypes && filter.cardTypes.length > 0) {
    if (!filter.cardTypes.some((t) => card.types.includes(t))) return false;
  }
  const mv = card.manaValue ?? parseManaCost(card.manaCost).cmc;
  if (filter.minManaValue !== undefined && mv < filter.minManaValue) return false;
  if (filter.maxManaValue !== undefined && mv > filter.maxManaValue) return false;
  return true;
}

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
  modalConfig?: ModalConfig;
  hasX?: boolean;
  maxX?: number;
  kickerCost?: string;
  canAffordKicker?: boolean;
  effectiveBaseCost?: string;
  affinityReduction?: number;
  evokeCost?: string;
  dashCost?: string;
  blitzCost?: string;
  buybackCost?: string;
  escapeCost?: string;
  foretellCost?: string;
  plotCost?: string;
  suspendCost?: string;
  morphCost?: string;
  disguiseCost?: string;
}

function createFreshTurnTrackers(): TurnTrackers {
  return {
    spellsCastThisTurn: 0,
    creaturesDiedThisTurn: 0,
    permanentsDiedThisTurn: 0,
    permanentsLeftByPlayer: [0, 0],
    attackedThisTurn: [false, false],
    damageDealtToPlayerThisTurn: [0, 0],
    nonlandEnteredThisTurn: [0, 0],
  };
}

function ensureTurnTrackers(state: GameState): TurnTrackers {
  if (!state.turnTrackers) {
    state.turnTrackers = createFreshTurnTrackers();
  }
  return state.turnTrackers;
}

function reduceGenericManaCost(
  cost: string | undefined,
  reduction: number
): string {
  if (!cost || reduction <= 0) return cost ?? '';
  let rem = reduction;
  let generic = 0;
  const coloredParts: string[] = [];
  for (const m of cost.matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1];
    if (/^\d+$/.test(sym)) {
      generic += parseInt(sym, 10);
    } else {
      coloredParts.push(`{${sym}}`);
    }
  }
  const newGeneric = Math.max(0, generic - rem);
  return `${newGeneric > 0 ? `{${newGeneric}}` : ''}${coloredParts.join('')}` || '{0}';
}

function stackHasSplitSecond(state: GameState): boolean {
  return state.stack.some((item) => {
    const kws = item.card.keywords ?? [];
    if (kws.some((k) => k.toLowerCase() === 'split second')) return true;
    return Boolean(
      item.spellInstance?.parsedAbilities.some(
        (ab) =>
          ab.kind === 'static_keyword' &&
          ab.keywords?.some((k) => k.toLowerCase() === 'split second')
      )
    );
  });
}

function isPermanentCreature(perm: CardInstance): boolean {
  return (
    Boolean(perm.isFaceDown) ||
    Boolean(perm.tempIsCreature) ||
    perm.card.types.includes('Creature') ||
    Boolean(perm.crewedUntilEndOfTurn)
  );
}

function removeFromCombat(state: GameState, instanceId: string): void {
  state.combat.attackers = state.combat.attackers.filter((id) => id !== instanceId);
  if (state.combat.blockingCreatureIds) {
    state.combat.blockingCreatureIds = state.combat.blockingCreatureIds.filter(
      (id) => id !== instanceId
    );
  }
  delete state.combat.blockers[instanceId];
  for (const atkId of Object.keys(state.combat.blockers)) {
    state.combat.blockers[atkId] = state.combat.blockers[atkId].filter(
      (id) => id !== instanceId
    );
  }
}

function makeTokenInstance(
  state: GameState,
  controllerId: 0 | 1,
  spec: {
    name: string;
    power?: number;
    toughness?: number;
    colors?: ManaColor[];
    types?: string[];
    subtypes?: string[];
    keywords?: string[];
    text?: string;
  }
): CardInstance {
  const types = spec.types ?? ['Creature'];
  const subtypes = spec.subtypes ?? [spec.name];
  const tokenCard: AtomicCard = {
    name: spec.name,
    manaCost: '',
    manaValue: 0,
    colors: spec.colors ?? [],
    colorIdentity: spec.colors ?? [],
    types,
    subtypes,
    supertypes: [],
    type: `Token ${types.join(' ')}${subtypes.length ? ` — ${subtypes.join(' ')}` : ''}`,
    power: spec.power !== undefined ? String(spec.power) : undefined,
    toughness: spec.toughness !== undefined ? String(spec.toughness) : undefined,
    keywords: spec.keywords ?? [],
    text: spec.text ?? (spec.keywords?.join(', ') ?? ''),
  };
  return makeCardInstance(state.nextUid++, controllerId, tokenCard, 'battlefield', true);
}

/**
 * Checks Indestructible, Shield counters, Regeneration shields, and Umbra Armor before destroying a permanent.
 * Returns true if destruction was prevented (permanent survives).
 */
function tryPreventDestruction(
  state: GameState,
  perm: CardInstance,
  cantRegenerate = false
): boolean {
  if (hasKeyword(perm, state, 'Indestructible')) {
    addLog(state, `${perm.card.name} is Indestructible!`, 'info');
    return true;
  }
  if (getCounterCount(perm.counters, 'shield') > 0) {
    removeCountersFromRecord(perm.counters, 1, 'shield');
    perm.damageMarked = 0;
    perm.deathtouchDamageReceived = false;
    addLog(
      state,
      `Shield counter on ${perm.card.name} prevents destruction (CR 122.1c)!`,
      'trigger'
    );
    return true;
  }
  // CR 701.15: Regeneration replacement shield (bypassed if "can't be regenerated")
  if (!cantRegenerate && (perm.regeneratedThisTurn ?? 0) > 0) {
    perm.regeneratedThisTurn = (perm.regeneratedThisTurn ?? 1) - 1;
    perm.tapped = true;
    perm.damageMarked = 0;
    perm.deathtouchDamageReceived = false;
    removeFromCombat(state, perm.instanceId);
    addLog(
      state,
      `${perm.card.name} regenerates instead of being destroyed (tapped, damage cleared, removed from combat)!`,
      'trigger'
    );
    return true;
  }
  // CR 702.89: Umbra armor (formerly Totem armor)
  for (const p of state.players) {
    const umbraAura = p.battlefield.find(
      (att) =>
        att.attachedToId === perm.instanceId &&
        !att.phasedOut &&
        (hasKeyword(att, state, 'Umbra armor') ||
          hasKeyword(att, state, 'Totem armor'))
    );
    if (umbraAura) {
      perm.damageMarked = 0;
      perm.deathtouchDamageReceived = false;
      addLog(
        state,
        `Umbra armor: ${umbraAura.card.name} is destroyed instead of ${perm.card.name}!`,
        'trigger'
      );
      movePermanentOffBattlefield(state, umbraAura, 'graveyard');
      return true;
    }
  }
  return false;
}

/**
 * CR 702.21: Whenever a permanent with Ward becomes the target of a spell or ability an opponent controls,
 * push a Ward counter-unless-pay triggered ability onto the stack.
 */
function enqueueWardTriggersForTargets(
  state: GameState,
  casterId: 0 | 1,
  targetStackId: string,
  targetIds: string[]
): void {
  const seen = new Set<string>();
  for (const tid of targetIds) {
    if (!tid || seen.has(tid) || tid.startsWith('player_')) continue;
    seen.add(tid);
    const found = findCardAnywhere(state, tid);
    if (!found || found.zone !== 'battlefield') continue;
    const perm = found.card;
    if (perm.controllerId === casterId || perm.phasedOut) continue;
    const stats = getEffectiveStats(perm, state);
    const ward = getWardCostFromKeywords(stats.keywords);
    if (!ward) continue;
    state.stack.push({
      stackId: `stk_${state.nextUid++}`,
      sourceInstanceId: perm.instanceId,
      controllerId: perm.controllerId,
      title: `${perm.card.name} — ${ward.raw}`,
      card: perm.card,
      kind: 'triggered',
      effects: [
        {
          type: 'WARD_COUNTER_UNLESS_PAY',
          targetStackId,
          wardCostRaw: ward.raw,
          wardKind: ward.kind,
          manaCost: ward.manaCost,
          lifeAmount: ward.lifeAmount,
          discardCount: ward.discardCount,
          offendingPlayerId: casterId,
        },
      ],
      targetIds: [targetStackId],
      targetRequirements: [],
    });
    addLog(
      state,
      `${perm.card.name}'s ${ward.raw} triggers against ${state.players[casterId].name}'s spell/ability!`,
      'trigger'
    );
  }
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
    turnTrackers: createFreshTurnTrackers(),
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
      return controller.battlefield.filter(
        (p) => !p.phasedOut && p.card.types.includes('Land')
      ).length;
    case 'creatures':
      return controller.battlefield.filter(
        (p) => !p.phasedOut && p.card.types.includes('Creature')
      ).length;
    case 'artifacts':
      return controller.battlefield.filter(
        (p) => !p.phasedOut && p.card.types.includes('Artifact')
      ).length;
    case 'enchantments':
      return controller.battlefield.filter(
        (p) => !p.phasedOut && p.card.types.includes('Enchantment')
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
    : perm.tempBasePower !== undefined
    ? perm.tempBasePower
    : perm.card.power && /^-?\d+$/.test(perm.card.power)
    ? parseInt(perm.card.power, 10)
    : 0;
  let baseT = perm.isFaceDown
    ? 2
    : perm.tempBaseToughness !== undefined
    ? perm.tempBaseToughness
    : perm.card.toughness && /^-?\d+$/.test(perm.card.toughness)
    ? parseInt(perm.card.toughness, 10)
    : 0;

  if (charPtAb?.dynamicPtSource && perm.tempBasePower === undefined) {
    const dyn = evaluateDynamicStatSource(charPtAb.dynamicPtSource, controller);
    baseP = dyn;
    baseT = dyn;
  }

  const ptCounterDelta = sumPtCounterModifiers(perm.counters);

  let staticModP = 0;
  let staticModT = 0;
  const kwSet = new Set<string>();

  if (!perm.isFaceDown && !perm.tempLoseAllAbilities) {
    for (const ab of perm.parsedAbilities) {
      if (ab.kind === 'static_keyword' && ab.keywords) {
        ab.keywords.forEach((k) => kwSet.add(k));
      }
    }
  } else if (perm.faceDownKind === 'disguise' || perm.faceDownKind === 'cloak') {
    // CR 702.168 / 701.58: Face-down disguised/cloaked creatures have Ward {2}
    kwSet.add('Ward {2}');
  }
  if (perm.suspected) {
    kwSet.add('Menace');
  }
  // CR 122.1b: Keyword counters grant their corresponding keyword ability in Layer 6
  for (const kw of extractKeywordsFromCounters(perm.counters)) {
    kwSet.add(kw);
  }
  perm.tempKeywords.forEach((k) => kwSet.add(k));

  const isEffectiveCreature = isPermanentCreature(perm);

  if (perm.zone === 'battlefield' && !perm.phasedOut && isEffectiveCreature) {
    // 0. Emblem grants (e.g. Elspeth, Knight-Errant)
    const ownerEmblems = state.players[perm.controllerId].emblems;
    if (ownerEmblems?.some((e) => e.grantsIndestructible)) {
      kwSet.add('Indestructible');
    }

    // 1. Static Lord / Anthem / Self-buff modifiers across battlefields
    for (const p of state.players) {
      for (const source of p.battlefield) {
        if (source.phasedOut || source.isFaceDown) continue;
        for (const ab of source.parsedAbilities) {
          if (ab.kind === 'static_anthem' && ab.anthem) {
            if (ab.anthem.selfOnly) {
              if (source.instanceId !== perm.instanceId) continue;
            } else if (!ab.anthem.globalAll && source.controllerId !== perm.controllerId) {
              continue;
            }
            if (ab.anthem.otherOnly && source.instanceId === perm.instanceId) {
              continue;
            }
            if (ab.anthem.subtype) {
              const allSubs = [ab.anthem.subtype, ...(ab.anthem.extraSubtypes ?? [])];
              const matchesSub =
                !perm.isFaceDown &&
                allSubs.some((sub) => cardHasSubtype(perm.card, sub, Array.from(kwSet)));
              if (!matchesSub) continue;
            }
            if (ab.anthem.chosenType) {
              const chosenSub = state.chosenOption?.creatureType;
              if (!chosenSub || perm.isFaceDown || !cardHasSubtype(perm.card, chosenSub, Array.from(kwSet))) {
                continue;
              }
            }
            if (ab.anthem.chosenColor) {
              const chosenCol = state.chosenOption?.color;
              if (!chosenCol || perm.isFaceDown || !getEffectiveColors(perm.card).includes(chosenCol)) {
                continue;
              }
            }
            if (ab.anthem.colorFilter) {
              if (perm.isFaceDown || !getEffectiveColors(perm.card).includes(ab.anthem.colorFilter)) {
                continue;
              }
            }
            if (ab.anthem.requiredKeyword) {
              const reqLower = ab.anthem.requiredKeyword.toLowerCase();
              const hasReq = Array.from(kwSet).some((k) => k.toLowerCase() === reqLower);
              if (!hasReq) continue;
            }
            if (ab.anthem.condition) {
              const met = evaluateBoardCondition(
                state,
                source.controllerId,
                ab.anthem.condition,
                source.instanceId
              );
              if (!met) continue;
            }
            let mult = 1;
            if (ab.anthem.scaleBy) {
              mult = evaluateDynamicStatSource(
                ab.anthem.scaleBy,
                state.players[source.controllerId]
              );
            } else if (ab.anthem.scaleBySelfCounters) {
              mult = getCounterCount(source.counters, ab.anthem.scaleBySelfCounters);
            } else if (ab.anthem.scaleBySharedTypes) {
              const permSubs = new Set(
                (perm.card.subtypes ?? []).map((s) => s.toLowerCase())
              );
              let shared = 0;
              if (permSubs.size > 0 || perm.tempAllCreatureTypes) {
                for (const pl of state.players) {
                  for (const other of pl.battlefield) {
                    if (
                      other.instanceId === perm.instanceId ||
                      other.phasedOut ||
                      other.isFaceDown ||
                      !isPermanentCreature(other)
                    ) {
                      continue;
                    }
                    const otherSubs = other.card.subtypes ?? [];
                    if (
                      perm.tempAllCreatureTypes ||
                      other.tempAllCreatureTypes ||
                      otherSubs.some((s) => permSubs.has(s.toLowerCase()))
                    ) {
                      shared++;
                    }
                  }
                }
              }
              mult = shared;
            }
            staticModP += ab.anthem.power * mult;
            staticModT += ab.anthem.toughness * mult;
            ab.anthem.keywords?.forEach((k) => kwSet.add(k));
          }
        }
      }
    }

    // 2. Attached Equipment / Aura modifiers across both players' battlefields
    for (const p of state.players) {
      for (const att of p.battlefield) {
        if (att.phasedOut || att.attachedToId !== perm.instanceId) continue;
        for (const ab of att.parsedAbilities) {
          if (ab.kind === 'static_attachment' && ab.attachmentEffect) {
            if (
              ab.attachmentEffect.onlyDuringOwnTurn &&
              state.activePlayerId !== att.controllerId
            ) {
              continue;
            }
            if (ab.attachmentEffect.condition) {
              const met = evaluateBoardCondition(
                state,
                att.controllerId,
                ab.attachmentEffect.condition,
                att.instanceId
              );
              if (!met) continue;
            }
            let mult = 1;
            if (ab.attachmentEffect.scaleBy === 'colors_controlled') {
              const colorSet = new Set<string>();
              for (const bp of state.players[att.controllerId].battlefield) {
                if (bp.phasedOut || bp.isFaceDown) continue;
                for (const col of getEffectiveColors(bp.card)) colorSet.add(col);
              }
              mult = colorSet.size;
            } else if (ab.attachmentEffect.scaleBy) {
              mult = evaluateDynamicStatSource(
                ab.attachmentEffect.scaleBy,
                state.players[att.controllerId]
              );
            }
            staticModP += ab.attachmentEffect.power * mult;
            staticModT += ab.attachmentEffect.toughness * mult;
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
  if (perm.phasedOut) return true;
  if (
    perm.detainedUntilTurn !== undefined &&
    perm.detainedUntilTurn >= state.turnNumber
  ) {
    return true;
  }
  for (const p of state.players) {
    for (const att of p.battlefield) {
      if (att.phasedOut || att.attachedToId !== perm.instanceId) continue;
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

export function resolveEffectiveModalBounds(
  modalConfig: ModalConfig | undefined,
  modeCount: number,
  xValue?: number
): { minModes: number; maxModes: number; allowRepeatModes: boolean } {
  const safeCount = Math.max(1, modeCount);
  const allowRepeatModes = Boolean(modalConfig?.allowRepeatModes);
  if (modalConfig?.countIsX) {
    const x = Math.max(0, xValue ?? 0);
    const maxModes = allowRepeatModes ? x : Math.min(safeCount, x);
    const minModes = modalConfig.upToX ? 0 : maxModes;
    return { minModes, maxModes, allowRepeatModes };
  }
  const minModes = modalConfig?.minModes ?? 1;
  const maxModes = modalConfig?.maxModes ?? 1;
  return {
    minModes: allowRepeatModes ? minModes : Math.min(minModes, safeCount),
    maxModes: allowRepeatModes ? maxModes : Math.min(maxModes, safeCount),
    allowRepeatModes,
  };
}

export function isModeLegalForX(
  state: GameState,
  playerId: 0 | 1,
  mode: SpellMode,
  cardInst: CardInstance,
  xValue?: number
): boolean {
  return mode.targets.every((req) => {
    if (req.optional || req.minTargets === 0) return true;
    return (
      getValidTargets(
        state,
        playerId,
        req,
        cardInst.instanceId,
        cardInst.card,
        xValue
      ).length > 0
    );
  });
}

export function getValidTargets(
  state: GameState,
  controllerId: 0 | 1,
  req?: TargetRequirement,
  sourceInstanceId?: string,
  sourceCardOverride?: AtomicCard,
  xValue?: number
): string[] {
  if (!req) return [];

  const { criteria } = req;
  const valid: string[] = [];
  const opponentId: 0 | 1 = controllerId === 0 ? 1 : 0;

  // Resolve source card & keywords for Protection (T) and Hexproof-from checks
  let sourceCard: AtomicCard | undefined = sourceCardOverride;
  let sourceKeywords: string[] = sourceCardOverride?.keywords ?? [];
  if (!sourceCard && sourceInstanceId) {
    const foundSrc = findCardAnywhere(state, sourceInstanceId);
    if (foundSrc) {
      sourceCard = foundSrc.card.card;
      sourceKeywords =
        foundSrc.zone === 'battlefield'
          ? getEffectiveStats(foundSrc.card, state).keywords
          : foundSrc.card.card.keywords ?? [];
    } else {
      const stkSrc = state.stack.find(
        (s) => s.sourceInstanceId === sourceInstanceId
      );
      if (stkSrc) {
        sourceCard = stkSrc.card;
        sourceKeywords = stkSrc.sourceLki?.keywords ?? stkSrc.card.keywords ?? [];
      }
    }
  }

  if (criteria.zone === 'stack') {
    for (const item of state.stack) {
      if (item.kind === 'spell') {
        valid.push(item.stackId);
      }
    }
    return valid;
  }

  const effMaxMv =
    criteria.maxManaValueIsX && xValue !== undefined
      ? xValue
      : criteria.maxManaValue;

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
        if (effMaxMv !== undefined) {
          const mv =
            cardInst.card.manaValue ?? parseManaCost(cardInst.card.manaCost).cmc;
          if (mv > effMaxMv) continue;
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
      // CR 702.26: Phased-out permanents are treated as though they do not exist
      if (perm.phasedOut) continue;
      if (criteria.anotherOnly && sourceInstanceId && perm.instanceId === sourceInstanceId) {
        continue;
      }
      const permStats = getEffectiveStats(perm, state);
      const permKwsLower = permStats.keywords.map((k) => k.toLowerCase());
      if (permKwsLower.includes('shroud')) {
        continue;
      }
      if (p.id !== controllerId && permKwsLower.includes('hexproof')) {
        continue;
      }
      // CR 702.11d: Hexproof from [quality] blocks opponent targeting from matching source
      if (
        p.id !== controllerId &&
        sourceCard &&
        hasHexproofFromSource(permStats.keywords, sourceCard, sourceKeywords)
      ) {
        continue;
      }
      // CR 702.16b: Protection (T in DEBT) prevents targeting by any matching source
      if (
        sourceCard &&
        hasProtectionFromSource(permStats.keywords, sourceCard, sourceKeywords)
      ) {
        continue;
      }

      if (
        criteria.cardTypes &&
        criteria.cardTypes.length > 0 &&
        !criteria.cardTypes.some(
          (t) =>
            perm.card.types.includes(t) ||
            (t === 'Creature' && isPermanentCreature(perm))
        )
      ) {
        continue;
      }

      if (
        criteria.excludeTypes &&
        criteria.excludeTypes.some(
          (t) =>
            perm.card.types.includes(t) ||
            (t === 'Creature' && isPermanentCreature(perm))
        )
      ) {
        continue;
      }

      if (
        criteria.excludeSubtypes &&
        criteria.excludeSubtypes.some((sub) =>
          cardHasSubtype(perm.card, sub, permStats.keywords)
        )
      ) {
        continue;
      }

      if (criteria.excludeColors) {
        const effColors = perm.isFaceDown
          ? []
          : getEffectiveColors(perm.card, permStats.keywords);
        if (criteria.excludeColors.some((col) => effColors.includes(col))) {
          continue;
        }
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

      if (effMaxMv !== undefined) {
        const mv = perm.isFaceDown
          ? 0
          : perm.card.manaValue ?? parseManaCost(perm.card.manaCost).cmc;
        if (mv > effMaxMv) continue;
      }

      if (criteria.maxPower !== undefined || criteria.minPower !== undefined) {
        const effPow = permStats.power;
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
): { cyclable: boolean; cost?: string; isTypecycling?: boolean; reason?: string } {
  if (
    state.winnerId !== null ||
    state.phase === 'mulligan' ||
    state.phase === 'untap' ||
    state.pendingChoice
  ) {
    return { cyclable: false, reason: 'Unavailable right now' };
  }
  if (stackHasSplitSecond(state)) {
    return { cyclable: false, reason: 'Split second prevents activated abilities' };
  }
  const player = state.players[playerId];
  if (!player.hand.some((c) => c.instanceId === cardInst.instanceId)) {
    return { cyclable: false, reason: 'Must be in hand' };
  }
  const cyc = cardInst.parsedAbilities.find(
    (a) => a.kind === 'hand_cycling' || a.kind === 'hand_typecycling'
  );
  if (!cyc || !cyc.altCost) {
    return { cyclable: false, reason: 'No cycling ability' };
  }
  if (!planManaPayment(cyc.altCost, player).playable) {
    return { cyclable: false, cost: cyc.altCost, reason: 'Insufficient mana' };
  }
  return {
    cyclable: true,
    cost: cyc.altCost,
    isTypecycling: cyc.kind === 'hand_typecycling',
  };
}

export function canPlayCard(
  state: GameState,
  playerId: 0 | 1,
  cardInst: CardInstance,
  fromZone: 'hand' | 'graveyard' | 'exile' = 'hand',
  opts?: {
    evoke?: boolean;
    dash?: boolean;
    blitz?: boolean;
    escape?: boolean;
    jumpStart?: boolean;
    faceDown?: 'morph' | 'disguise';
    extraGenericReduction?: number;
  }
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
  // CR 702.61: Split second blocks casting any spell while it's on the stack
  if (stackHasSplitSecond(state)) {
    return {
      playable: false,
      reason: 'Split second prevents casting spells while on stack',
      targetRequirements: [],
    };
  }

  const player = state.players[playerId];
  let effectiveBaseCost = cardInst.card.manaCost;
  const isLand = cardInst.card.types.includes('Land');

  if (fromZone === 'hand') {
    const inHand = player.hand.some((c) => c.instanceId === cardInst.instanceId);
    if (!inHand) {
      return { playable: false, reason: 'Not in hand', targetRequirements: [] };
    }
    if (opts?.evoke) {
      const ab = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_evoke');
      if (!ab?.altCost) return { playable: false, reason: 'No Evoke ability', targetRequirements: [] };
      effectiveBaseCost = ab.altCost;
    } else if (opts?.dash) {
      const ab = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_dash');
      if (!ab?.altCost) return { playable: false, reason: 'No Dash ability', targetRequirements: [] };
      effectiveBaseCost = ab.altCost;
    } else if (opts?.blitz) {
      const ab = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_blitz');
      if (!ab?.altCost) return { playable: false, reason: 'No Blitz ability', targetRequirements: [] };
      effectiveBaseCost = ab.altCost;
    } else if (opts?.faceDown === 'morph' || opts?.faceDown === 'disguise') {
      const ab = cardInst.parsedAbilities.find(
        (a) =>
          a.kind === (opts.faceDown === 'disguise' ? 'alt_cost_disguise' : 'alt_cost_morph')
      );
      if (!ab) return { playable: false, reason: `No ${opts.faceDown} ability`, targetRequirements: [] };
      effectiveBaseCost = '{3}';
    }
  } else if (fromZone === 'graveyard') {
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
    const escapeAb = cardInst.parsedAbilities.find(
      (a) => a.kind === 'alt_cost_escape'
    );
    const jumpStartAb = cardInst.parsedAbilities.find(
      (a) => a.kind === 'alt_cost_jump_start'
    );
    if (opts?.escape || (!flashbackAb && escapeAb)) {
      if (!escapeAb?.altCost) {
        return { playable: false, reason: 'No Escape ability', targetRequirements: [] };
      }
      const needExile = escapeAb.altParam ?? 3;
      const otherGyCards = player.graveyard.filter(
        (c) => c.instanceId !== cardInst.instanceId
      ).length;
      if (otherGyCards < needExile) {
        return {
          playable: false,
          reason: `Escape requires ${needExile} other graveyard cards`,
          targetRequirements: [],
        };
      }
      effectiveBaseCost = escapeAb.altCost;
    } else if (opts?.jumpStart || (!flashbackAb && jumpStartAb)) {
      if (!jumpStartAb) {
        return { playable: false, reason: 'No Jump-start ability', targetRequirements: [] };
      }
      if (player.hand.length === 0) {
        return {
          playable: false,
          reason: 'Jump-start requires discarding a card from hand',
          targetRequirements: [],
        };
      }
      effectiveBaseCost = cardInst.card.manaCost;
    } else if (flashbackAb?.altCost) {
      effectiveBaseCost = flashbackAb.altCost;
    } else {
      return {
        playable: false,
        reason: 'No Flashback, Escape, or Jump-start ability',
        targetRequirements: [],
      };
    }
  } else if (fromZone === 'exile') {
    const inExile = player.exile.some((c) => c.instanceId === cardInst.instanceId);
    if (!inExile) {
      return { playable: false, reason: 'Not in exile', targetRequirements: [] };
    }
    if (cardInst.foretoldTurn !== undefined) {
      if (cardInst.foretoldTurn >= state.turnNumber) {
        return {
          playable: false,
          reason: 'Foretold cards cannot be cast on the turn they were foretold (CR 702.143)',
          targetRequirements: [],
        };
      }
      const foretellAb = cardInst.parsedAbilities.find(
        (a) => a.kind === 'alt_cost_foretell'
      );
      effectiveBaseCost = foretellAb?.altCost ?? cardInst.card.manaCost;
    } else if (cardInst.plottedTurn !== undefined) {
      if (cardInst.plottedTurn >= state.turnNumber) {
        return {
          playable: false,
          reason: 'Plotted cards cannot be cast on the turn they were plotted (CR 702.170)',
          targetRequirements: [],
        };
      }
      effectiveBaseCost = '{0}';
    } else {
      return {
        playable: false,
        reason: 'Card in exile cannot be cast',
        targetRequirements: [],
      };
    }
  }

  // CR 702.41: Affinity generic mana cost reduction
  const cardKws = [
    ...(cardInst.card.keywords ?? []),
    ...cardInst.parsedAbilities
      .filter((a) => a.kind === 'static_keyword')
      .flatMap((a) => a.keywords ?? []),
  ];
  const affinityReduction =
    !isLand && !opts?.faceDown
      ? computeAffinityReduction(cardKws, player.battlefield)
      : 0;
  const totalGenericReduction =
    affinityReduction + (opts?.extraGenericReduction ?? 0);
  if (totalGenericReduction > 0) {
    effectiveBaseCost = reduceGenericManaCost(
      effectiveBaseCost,
      totalGenericReduction
    );
  }

  const isInstant = cardInst.card.types.includes('Instant') && !opts?.faceDown;
  const hasFlash =
    !opts?.faceDown &&
    ((player.flashUntilTurn !== undefined && player.flashUntilTurn >= state.turnNumber) ||
      cardInst.parsedAbilities.some(
        (a) =>
          a.kind === 'static_keyword' &&
          a.keywords?.some((k) => k.toLowerCase() === 'flash')
      ));
  const opponentId: 0 | 1 = playerId === 0 ? 1 : 0;
  const lockedToSorcerySpeed =
    !isLand &&
    state.players[opponentId].battlefield.some(
      (perm) =>
        !perm.isFaceDown &&
        !perm.phasedOut &&
        /opponents? can cast spells only any time they could cast a sorcery/i.test(
          perm.card.text ?? ''
        )
    );
  const isPlottedCast = fromZone === 'exile' && cardInst.plottedTurn !== undefined;
  const isSorcerySpeed =
    isPlottedCast || (!isInstant && !hasFlash) || lockedToSorcerySpeed;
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
      affinityReduction,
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

  const altHints = {
    affinityReduction,
    evokeCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_evoke')?.altCost,
    dashCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_dash')?.altCost,
    blitzCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_blitz')?.altCost,
    buybackCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_buyback')?.altCost,
    escapeCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_escape')?.altCost,
    foretellCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_foretell')?.altCost,
    plotCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_plot')?.altCost,
    suspendCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_suspend')?.altCost,
    morphCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_morph')?.altCost,
    disguiseCost: cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_disguise')?.altCost,
  };

  if (opts?.faceDown) {
    return {
      playable: true,
      targetRequirements: [],
      effectiveBaseCost,
      ...altHints,
    };
  }

  const spellAbility = cardInst.parsedAbilities.find(
    (a) => a.kind === 'spell_effect'
  );

  // Modal spells ("Choose one —", "Choose two —", "Choose one or more —", "Choose X —", etc.)
  if (spellAbility?.modes && spellAbility.modes.length > 0) {
    const modalConfig: ModalConfig = spellAbility.modalConfig ?? {
      minModes: 1,
      maxModes: 1,
      headerText: 'Choose one',
    };
    const modeResults = spellAbility.modes.map((mode, index) => {
      const legal = isModeLegalForX(
        state,
        playerId,
        mode,
        cardInst,
        hasX ? maxX : undefined
      );
      return { index, mode, legal };
    });
    const legalCount = modeResults.filter((m) => m.legal).length;
    const minNeeded = modalConfig.countIsX
      ? 0
      : modalConfig.allowRepeatModes
      ? modalConfig.minModes > 0
        ? 1
        : 0
      : modalConfig.minModes;
    if (legalCount < minNeeded) {
      return {
        playable: false,
        reason:
          minNeeded > 1
            ? `Needs at least ${minNeeded} legal modes (only ${legalCount} available)`
            : 'No legal targets for any mode',
        targetRequirements: [],
        modes: modeResults,
        modalConfig,
      };
    }
    const firstLegal = modeResults.find((m) => m.legal);
    return {
      playable: true,
      modes: modeResults,
      modalConfig,
      targetRequirements: firstLegal?.mode.targets ?? [],
      hasX,
      maxX,
      kickerCost,
      canAffordKicker,
      effectiveBaseCost,
      ...altHints,
    };
  }

  const reqs = spellAbility?.targets ?? [];
  for (const req of reqs) {
    if (!req.optional) {
      const validTargets = getValidTargets(
        state,
        playerId,
        req,
        cardInst.instanceId,
        cardInst.card
      );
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
    ...altHints,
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
  if (perm.zone !== 'battlefield' || perm.controllerId !== playerId || perm.phasedOut) {
    return {
      activatable: false,
      reason: 'Must control phased-in permanent on battlefield',
      targetRequirements: [],
    };
  }
  if (
    perm.detainedUntilTurn !== undefined &&
    perm.detainedUntilTurn >= state.turnNumber
  ) {
    return {
      activatable: false,
      reason: 'Detained permanent cannot activate abilities',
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
  // CR 702.61: Split second blocks non-mana activated abilities
  if (ability.kind !== 'mana' && stackHasSplitSecond(state)) {
    return {
      activatable: false,
      reason: 'Split second prevents non-mana activated abilities',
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
      isPermanentCreature(perm) &&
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
      const valid = getValidTargets(
        state,
        playerId,
        req,
        perm.instanceId,
        perm.card
      );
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
    // CR 714.4: Give human controller a response window before their Saga's final chapter
    // resolves and sacrifices the Saga (e.g. Urza's Saga Chapter III -> float {C} or make a Construct!).
    if (
      topItem.kind === 'triggered' &&
      topItem.sourceInstanceId &&
      !state.players[topItem.controllerId].isAi
    ) {
      const sagaPerm = state.players[topItem.controllerId].battlefield.find(
        (p) =>
          p.instanceId === topItem.sourceInstanceId &&
          !p.isFlipped &&
          p.card.subtypes?.includes('Saga')
      );
      if (sagaPerm) {
        const maxChap = getMaxSagaChapter(sagaPerm);
        if (maxChap > 0 && (sagaPerm.counters.lore ?? 0) >= maxChap) {
          const canActivateSagaInResponse = sagaPerm.parsedAbilities.some(
            (ab) =>
              (ab.kind === 'mana' || ab.kind === 'activated') &&
              canActivatePermanentAbility(state, topItem.controllerId, sagaPerm, ab)
                .activatable
          );
          if (canActivateSagaInResponse) {
            break;
          }
        }
      }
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
  card.faceDownKind = undefined;
  card.faceDownTurnUpCost = undefined;
  card.castXValue = undefined;
  card.wasKicked = undefined;
  card.castFromFlashback = undefined;
  card.castWithEvoke = undefined;
  card.castWithDash = undefined;
  card.castWithBlitz = undefined;
  card.castWithUnearth = undefined;
  card.castWithBuyback = undefined;
  card.castWithJumpStart = undefined;
  card.reboundPending = undefined;
  card.suspended = undefined;
  card.foretoldTurn = undefined;
  card.plottedTurn = undefined;
  card.regeneratedThisTurn = undefined;
  card.phasedOut = undefined;
  card.goadedUntilTurn = undefined;
  card.detainedUntilTurn = undefined;
  card.suspected = undefined;
  card.exertedNoUntap = undefined;
  card.isRenowned = undefined;
  card.isMonstrous = undefined;
  card.isSaddled = undefined;
  card.crewedUntilEndOfTurn = undefined;
  card.revealedToAll = false;
  if (destZone !== 'exile') {
    card.exiledByInstanceId = undefined;
  }
  card.counters = {};
  card.parsedAbilities = card.parsedAbilities.filter(
    (a) => !a.id.startsWith('granted_')
  );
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
  removeFromCombat(state, perm.instanceId);

  if (untilEndOfTurn && perm.tempControlRevertTo === undefined) {
    perm.tempControlRevertTo = oldControllerId;
  }
  perm.controllerId = newControllerId;
  if (isPermanentCreature(perm)) {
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
    enqueueBoardTriggers(state, playerId, 'ON_DRAW_CARD');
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

  const hasModes = Boolean(ab.modes && ab.modes.length > 0 && ab.effects.length === 0);
  let chosenEffects = ab.effects;
  let reqs = ab.targets ?? [];
  let sel: { ok: boolean; chosen: string[] } = { ok: false, chosen: [] };
  if (hasModes && ab.modes) {
    for (const m of ab.modes) {
      const mReqs = m.targets ?? [];
      const mSel = selectAutoTargetsForTrigger(state, controllerId, sourcePerm, ab, mReqs);
      if (mSel.ok) {
        chosenEffects = m.effects;
        reqs = mReqs;
        sel = mSel;
        break;
      }
    }
    if (!sel.ok) return;
  } else {
    sel = selectAutoTargetsForTrigger(
      state,
      controllerId,
      sourcePerm,
      ab,
      reqs
    );
    if (!sel.ok) return;
  }

  const lki =
    sourceLkiOverride ??
    (sourcePerm.zone === 'battlefield'
      ? getEffectiveStats(sourcePerm, state)
      : undefined);

  // CR 603.4: Intervening-if must ALSO be re-checked upon resolution
  const triggerEffects: EffectAtom[] = ab.condition
    ? [{ type: 'CONDITIONAL', condition: ab.condition, effects: chosenEffects }]
    : chosenEffects;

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
    if (
      ab.kind === 'triggered' &&
      ab.trigger === event &&
      (ab.effects.length > 0 || (ab.modes && ab.modes.length > 0))
    ) {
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

function tryUntapPermanent(
  state: GameState,
  perm: CardInstance,
  isUntapStep = false
): boolean {
  if (!perm.tapped) return true;
  // CR 701.39: Exerted permanents don't untap during their controller's next untap step
  if (isUntapStep && perm.exertedNoUntap) {
    perm.exertedNoUntap = false;
    addLog(
      state,
      `${perm.card.name} does not untap this turn (Exerted).`,
      'info'
    );
    return false;
  }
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
 * CR 122.1c / 702.16e / 702.64 / 702.80 / 702.90:
 * Applies damage to a permanent while enforcing Protection (D), Absorb N, Shield counters,
 * Wither/Infect (-1/-1 counters), and Enrage (ON_DEALT_DAMAGE).
 * Returns the actual damage dealt.
 */
function applyDamageToPermanent(
  state: GameState,
  target: CardInstance,
  amount: number,
  sourceName: string,
  opts?: {
    hasDeathtouch?: boolean;
    hasWither?: boolean;
    hasInfect?: boolean;
    sourceCard?: AtomicCard;
    sourceKeywords?: string[];
  }
): number {
  if (amount <= 0) return 0;
  const targetStats = getEffectiveStats(target, state);

  // CR 702.16e: Protection (D in DEBT) prevents all damage from matching sources
  if (
    opts?.sourceCard &&
    hasProtectionFromSource(
      targetStats.keywords,
      opts.sourceCard,
      opts.sourceKeywords ?? []
    )
  ) {
    addLog(
      state,
      `${target.card.name}'s Protection prevents ${amount} damage from ${sourceName}!`,
      'trigger'
    );
    return 0;
  }

  // CR 702.64: Absorb N prevents N damage from each source
  const absorbN = getNumericKeywordTotal(targetStats.keywords, 'absorb');
  const postAbsorb = Math.max(0, amount - absorbN);
  if (absorbN > 0) {
    addLog(
      state,
      `${target.card.name} absorbs ${Math.min(amount, absorbN)} damage (Absorb ${absorbN}).`,
      'trigger'
    );
  }
  if (postAbsorb <= 0) return 0;

  if (getCounterCount(target.counters, 'shield') > 0) {
    removeCountersFromRecord(target.counters, 1, 'shield');
    addLog(
      state,
      `Shield counter on ${target.card.name} prevents ${postAbsorb} damage from ${sourceName} (CR 122.1c)!`,
      'trigger'
    );
    return 0;
  }

  if (target.card.types.includes('Planeswalker')) {
    target.counters.loyalty = Math.max(
      0,
      (target.counters.loyalty ?? 0) - postAbsorb
    );
  } else if ((opts?.hasWither || opts?.hasInfect) && isPermanentCreature(target)) {
    // CR 702.80 / 702.90: Wither & Infect deal damage to creatures in the form of -1/-1 counters
    addCounterToRecord(target.counters, '-1/-1', postAbsorb);
    addLog(
      state,
      `${sourceName} puts ${postAbsorb} -1/-1 counter${postAbsorb > 1 ? 's' : ''} on ${target.card.name} (${opts?.hasInfect ? 'Infect' : 'Wither'}).`,
      'combat'
    );
  } else {
    target.damageMarked += postAbsorb;
    if (opts?.hasDeathtouch) target.deathtouchDamageReceived = true;
  }

  // Fire Enrage / ON_DEALT_DAMAGE triggers
  enqueueTriggersForPermanent(state, target, 'ON_DEALT_DAMAGE');
  return postAbsorb;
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

  const trackers = ensureTurnTrackers(state);

  // CR 603.10a: Leaves-the-battlefield triggers look back in time at the exact game state
  // immediately BEFORE the simultaneous zone change. Snapshot LKI, counters, flying status, and watchers first.
  const departingSnapshots = validPerms.map((perm) => {
    const hasFinality = getCounterCount(perm.counters, 'finality') > 0;
    const wasUnearthed = Boolean(perm.castWithUnearth);
    // CR 122.1h (Finality) & CR 702.84a (Unearth): redirect to exile
    const effectiveDestZone: 'graveyard' | 'exile' | 'hand' | 'library' | 'sideboard' =
      (destZone === 'graveyard' && hasFinality) ||
      (wasUnearthed && destZone !== 'exile')
        ? 'exile'
        : destZone;
    const lki = getEffectiveStats(perm, state);
    return {
      perm,
      departingLki: lki,
      departingCounters: { ...perm.counters },
      hadFlying: lki.keywords.some((k) => k.toLowerCase() === 'flying'),
      effectiveDestZone,
      redirectedByFinality: destZone === 'graveyard' && hasFinality,
      redirectedByUnearth: wasUnearthed && destZone !== 'exile',
      wasBlitzed: Boolean(perm.castWithBlitz),
      departingInstanceId: perm.instanceId,
      prevControllerId: perm.controllerId,
      prevCastXValue: perm.castXValue,
      prevWasKicked: perm.wasKicked,
      wasCreature: isPermanentCreature(perm),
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

    // Track leaves-the-battlefield & death counts for Revolt, Morbid, Gravestorm
    trackers.permanentsLeftByPlayer[prevControllerId] += 1;
    if (effectiveDestZone === 'graveyard') {
      trackers.permanentsDiedThisTurn += 1;
      if (snap.wasCreature) {
        trackers.creaturesDiedThisTurn += 1;
      }
    }

    if (redirectedByFinality) {
      addLog(
        state,
        `Finality counter exiles ${perm.card.name} instead of putting it into the graveyard (CR 122.1h).`,
        'trigger'
      );
    } else if (snap.redirectedByUnearth) {
      addLog(
        state,
        `Unearth exiles ${perm.card.name} instead of putting it anywhere else (CR 702.84a).`,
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
        departingCounters,
        departingInstanceId,
        prevControllerId,
        prevCastXValue,
        prevWasKicked,
        wasCreature,
        hadFlying,
        wasBlitzed,
      } = snap;

      if (wasCreature) {
        // CR 702.152: Blitz — when a blitzed creature dies, draw a card
        if (wasBlitzed) {
          drawCardsForPlayer(state, prevControllerId, 1);
          addLog(
            state,
            `Blitz trigger: ${state.players[prevControllerId].name} draws a card as ${perm.card.name} dies!`,
            'trigger'
          );
        }

        const kwsLower = departingLki.keywords.map((k) => k.toLowerCase());

        // CR 702.135: Afterlife N — create N 1/1 white and black Spirit creature tokens with flying
        const afterlifeN = getNumericKeywordTotal(departingLki.keywords, 'afterlife');
        if (afterlifeN > 0) {
          for (let i = 0; i < afterlifeN; i++) {
            const spirit = makeTokenInstance(state, prevControllerId, {
              name: 'Spirit',
              power: 1,
              toughness: 1,
              colors: ['W', 'B'],
              types: ['Creature'],
              subtypes: ['Spirit'],
              keywords: ['Flying'],
            });
            enterBattlefield(state, spirit);
          }
          addLog(
            state,
            `Afterlife ${afterlifeN}: ${state.players[prevControllerId].name} creates ${afterlifeN} 1/1 Spirit token(s) with Flying.`,
            'trigger'
          );
        }

        // CR 702.43: Modular — move +1/+1 counters to another artifact creature you control
        const modularN = getNumericKeywordTotal(departingLki.keywords, 'modular');
        const plusCounters = getCounterCount(departingCounters, '+1/+1');
        if (modularN > 0 && plusCounters > 0) {
          const recipient = state.players[prevControllerId].battlefield.find(
            (b) =>
              !b.phasedOut &&
              b.card.types.includes('Artifact') &&
              isPermanentCreature(b)
          );
          if (recipient) {
            addCounterToRecord(recipient.counters, '+1/+1', plusCounters);
            addLog(
              state,
              `Modular: ${perm.card.name} moves ${plusCounters} +1/+1 counter(s) onto ${recipient.card.name}!`,
              'trigger'
            );
          }
        }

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

        // CR 702.93: Undying — return without +1/+1 counters -> returns with a +1/+1 counter
        let returnedByKeyword = false;
        if (
          !perm.isToken &&
          kwsLower.includes('undying') &&
          getCounterCount(departingCounters, '+1/+1') === 0
        ) {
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
            addCounterToRecord(returned.counters, '+1/+1', 1);
            enterBattlefield(state, returned);
            addLog(
              state,
              `Undying: ${returned.card.name} returns to the battlefield with a +1/+1 counter!`,
              'trigger'
            );
            returnedByKeyword = true;
          }
        }

        // CR 702.79: Persist — return without -1/-1 counters -> returns with a -1/-1 counter
        if (
          !returnedByKeyword &&
          !perm.isToken &&
          kwsLower.includes('persist') &&
          getCounterCount(departingCounters, '-1/-1') === 0
        ) {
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
            addCounterToRecord(returned.counters, '-1/-1', 1);
            enterBattlefield(state, returned);
            addLog(
              state,
              `Persist: ${returned.card.name} returns to the battlefield with a -1/-1 counter!`,
              'trigger'
            );
            returnedByKeyword = true;
          }
        }

        // Luminous Broodmoth: return non-token non-flying creature you controlled with a flying counter!
        if (!returnedByKeyword && !hadFlying && !perm.isToken) {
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
    sourceInstanceId?: string;
    targetCardSnapshot?: CardInstance | null;
    targetStatsSnapshot?: EffectiveStats | null;
  }
): number {
  if (typeof expr === 'number') return expr;
  const controller = ctx.state.players[ctx.controllerId];
  const opponent = ctx.state.players[ctx.controllerId === 0 ? 1 : 0];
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
  if (expr === 'SELF_POWER') {
    if (ctx.sourceInstanceId) {
      const loc = findCardAnywhere(ctx.state, ctx.sourceInstanceId);
      if (loc && loc.zone === 'battlefield') {
        return Math.max(0, getEffectiveStats(loc.card, ctx.state).power);
      }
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
  if (expr === 'ALL_HAND') return controller.hand.length;
  if (expr === 'LAST_DISCARDED' || expr === 'LAST_AMOUNT') {
    return Math.max(0, ctx.state.lastEffectAmount ?? ctx.xValue ?? 1);
  }
  if (expr === 'LAST_AMOUNT_MINUS_ONE') {
    return Math.max(0, (ctx.state.lastEffectAmount ?? ctx.xValue ?? 1) - 1);
  }
  if (expr === 'HALF_OPPONENT_LIFE_UP') {
    return Math.ceil(Math.max(0, opponent.life) / 2);
  }
  if (expr === 'HALF_SELF_LIFE_UP') {
    return Math.ceil(Math.max(0, controller.life) / 2);
  }
  if (expr === 'THIRD_LIFE_UP') {
    return Math.ceil(Math.max(0, opponent.life) / 3);
  }
  if (expr === 'THIRD_HAND_UP') {
    return Math.ceil(opponent.hand.length / 3);
  }
  if (expr === 'HALF_TARGET_POWER_DOWN') {
    const p = ctx.targetStatsSnapshot?.power ?? 0;
    return Math.floor(Math.max(0, p) / 2);
  }
  if (expr === 'SELF_COUNTERS') {
    if (ctx.sourceInstanceId) {
      const loc = findCardAnywhere(ctx.state, ctx.sourceInstanceId);
      if (loc) return getTotalCounterCount(loc.card.counters);
    }
    return 0;
  }
  if (expr === 'DRAW_TO_SEVEN') {
    return Math.max(0, 7 - controller.hand.length);
  }
  if (expr === 'OWN_SWAMPS') {
    return controller.battlefield.filter(
      (p) => !p.phasedOut && p.card.subtypes?.some((s) => s.toLowerCase() === 'swamp')
    ).length;
  }
  if (expr === 'HALF_LIBRARY_UP') {
    return Math.ceil(opponent.library.length / 2);
  }
  if (expr === 'DEVOTION') {
    const col = ctx.state.chosenOption?.color ?? 'G';
    let dev = 0;
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || perm.isFaceDown) continue;
      const mc = perm.card.manaCost ?? '';
      const matches = mc.match(new RegExp(`\\{${col}\\}`, 'gi'));
      if (matches) dev += matches.length;
    }
    return dev;
  }
  if (expr === 'NEG_X') return -Math.max(0, ctx.xValue);
  if (expr === 'GREATEST_ARTIFACT_MV') {
    let maxMv = 0;
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || !perm.card.types.includes('Artifact')) continue;
      const mv = perm.card.manaValue ?? parseManaCost(perm.card.manaCost).cmc;
      if (mv > maxMv) maxMv = mv;
    }
    return maxMv;
  }
  if (expr === 'GREATEST_CREATURE_TOUGHNESS') {
    let maxT = 0;
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || !isPermanentCreature(perm)) continue;
      const t = getEffectiveStats(perm, ctx.state).toughness;
      if (t > maxT) maxT = t;
    }
    return maxT;
  }
  if (expr === 'OPPONENT_EXILE_COUNT') {
    return opponent.exile.length;
  }
  if (expr === 'SAME_NAME_IN_GRAVEYARDS') {
    const srcName = ctx.sourceInstanceId
      ? findCardAnywhere(ctx.state, ctx.sourceInstanceId)?.card.card.name
      : undefined;
    if (!srcName) return 0;
    let cnt = 0;
    for (const pl of ctx.state.players) {
      cnt += pl.graveyard.filter((c) => c.card.name === srcName).length;
    }
    return cnt;
  }
  if (expr === 'GREATEST_OWN_CREATURE_POWER') {
    let maxP = 0;
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || !isPermanentCreature(perm)) continue;
      const p = getEffectiveStats(perm, ctx.state).power;
      if (p > maxP) maxP = p;
    }
    return maxP;
  }
  if (expr === 'OPPONENT_HAND_SIZE') {
    return opponent.hand.length;
  }
  if (expr === 'GREATEST_OWN_PERMANENT_MV') {
    let maxMv = 0;
    for (const perm of controller.battlefield) {
      if (perm.phasedOut) continue;
      const mv = perm.card.manaValue ?? parseManaCost(perm.card.manaCost).cmc;
      if (mv > maxMv) maxMv = mv;
    }
    return maxMv;
  }
  if (expr === 'COLORS_AMONG_OWN_PERMANENTS') {
    const colorSet = new Set<string>();
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || perm.isFaceDown) continue;
      for (const c of perm.card.colors ?? []) colorSet.add(c);
    }
    return colorSet.size;
  }
  if (expr === 'TARGET_TOUGHNESS') {
    if (ctx.targetStatsSnapshot) return Math.max(0, ctx.targetStatsSnapshot.toughness);
    if (ctx.targetCardSnapshot?.card.toughness) {
      const t = parseInt(ctx.targetCardSnapshot.card.toughness, 10);
      return Number.isNaN(t) ? 0 : Math.max(0, t);
    }
    return 0;
  }
  if (expr === 'OWN_HAND_SIZE') {
    return controller.hand.length;
  }
  if (expr === 'OPPONENT_HAND_DIFF') {
    return Math.max(0, opponent.hand.length - controller.hand.length);
  }
  if (expr === 'HIGHEST_PLAYER_LIFE') {
    return Math.max(controller.life, opponent.life);
  }
  if (expr === 'DIFFERENT_GY_MVS') {
    const mvs = new Set<number>();
    for (const c of controller.graveyard) {
      mvs.add(c.card.manaValue ?? parseManaCost(c.card.manaCost).cmc);
    }
    return mvs.size;
  }
  if (expr === 'TARGET_CONTROLLER_HAND') {
    if (ctx.targetCardSnapshot) {
      return ctx.state.players[ctx.targetCardSnapshot.controllerId].hand.length;
    }
    return opponent.hand.length;
  }
  if (expr === 'BASIC_LAND_TYPES') {
    const basicTypes = new Set<string>();
    const BASICS = ['plains', 'island', 'swamp', 'mountain', 'forest'];
    for (const perm of controller.battlefield) {
      if (perm.phasedOut || !perm.card.types.includes('Land')) continue;
      for (const s of perm.card.subtypes ?? []) {
        if (BASICS.includes(s.toLowerCase())) basicTypes.add(s.toLowerCase());
      }
    }
    return basicTypes.size;
  }
  if (expr === 'HALF_EACH_PLAYER_LIFE_DOWN') {
    return Math.floor(Math.max(0, opponent.life) / 2);
  }
  if (expr === 'TARGET_PLAYER_ARTIFACTS') {
    return opponent.battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Artifact')).length;
  }
  if (expr === 'TARGET_PLAYER_NONBASIC_LANDS_X2') {
    const nonbasics = opponent.battlefield.filter(
      (p) => !p.phasedOut && p.card.types.includes('Land') && !(p.card.supertypes ?? []).includes('Basic')
    ).length;
    return nonbasics * 2;
  }
  if (expr === 'OWN_MOUNTAINS') {
    return controller.battlefield.filter(
      (p) => !p.phasedOut && p.card.subtypes?.some((s) => s.toLowerCase() === 'mountain')
    ).length;
  }
  if (expr === 'OWN_CHOSEN_TYPE') {
    const sub = ctx.state.chosenOption?.creatureType;
    return controller.battlefield.filter(
      (p) => !p.phasedOut && (!sub || cardHasSubtype(p.card, sub))
    ).length;
  }
  if (expr === 'OWN_GY_CREATURES_PLUS_ONE') {
    return 1 + controller.graveyard.filter((c) => c.card.types.includes('Creature')).length;
  }
  if (expr === 'ALL_GY_LANDS') {
    let total = 0;
    for (const pl of ctx.state.players) {
      total += pl.graveyard.filter((c) => c.card.types.includes('Land')).length;
    }
    return total;
  }
  if (expr === 'SACRIFICED_TOUGHNESS') {
    return Math.max(0, ctx.state.lastEffectAmount ?? 1);
  }
  if (expr === 'OPPONENTS_DEALT_COMBAT_DAMAGE') {
    return (ctx.state.turnTrackers?.damageDealtToPlayerThisTurn?.[opponent.id] ?? 0) > 0 ? 1 : 0;
  }
  if (expr === 'ALL_BUT_ONE_LIFE') {
    return Math.max(0, controller.life - 1);
  }
  if (expr === 'ATTACKING_CREATURES') {
    return Math.max(1, ctx.state.combat.attackers.length);
  }
  if (expr === 'OWN_CREATURES') {
    return controller.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p)).length;
  }
  if (expr === 'HALF_STARTING_LIFE_UP') {
    return Math.ceil(20 / 2);
  }
  if (expr === 'DAMAGE_TAKEN_THIS_TURN') {
    return ctx.state.turnTrackers?.damageDealtToPlayerThisTurn?.[controller.id] ?? 0;
  }
  if (expr === 'OPP_ISLANDS') {
    return opponent.battlefield.filter(
      (p) => !p.phasedOut && p.card.subtypes?.some((s) => s.toLowerCase() === 'island')
    ).length;
  }
  if (expr === 'OWN_VAMPIRES') {
    return controller.battlefield.filter(
      (p) => !p.phasedOut && cardHasSubtype(p.card, 'Vampire')
    ).length;
  }
  if ('xPlus' in expr) {
    return Math.max(0, ctx.xValue) + expr.xPlus;
  }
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
  const opponentId: 0 | 1 = perm.controllerId === 0 ? 1 : 0;
  const trackers = ensureTurnTrackers(state);

  const hasConditionalEntersTapped =
    !perm.isFaceDown &&
    perm.parsedAbilities.some(
      (a) =>
        a.kind === 'enters_tapped' &&
        Boolean(a.entersTappedUnless || a.entersTappedIf)
    );
  const entersTapped = perm.isFaceDown
    ? false
    : doesPermanentEnterTapped(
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
  perm.summoningSick = isPermanentCreature(perm);
  perm.damageMarked = 0;
  perm.deathtouchDamageReceived = false;
  perm.loyaltyUsedThisTurn = false;

  // Dash / Blitz / Unearth grant Haste
  if (perm.castWithDash || perm.castWithBlitz || perm.castWithUnearth) {
    if (!perm.tempKeywords.includes('Haste')) {
      perm.tempKeywords.push('Haste');
    }
  }

  if (
    !perm.isFaceDown &&
    perm.card.loyalty &&
    /^\d+$/.test(perm.card.loyalty) &&
    perm.counters.loyalty === undefined
  ) {
    perm.counters.loyalty = parseInt(perm.card.loyalty, 10);
  }

  // Apply replacement enters_with_counters abilities (e.g. Endless One, Hydroid Krasis, kicked Untamed Kavu)
  if (!perm.isFaceDown) {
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

    const permKws = getEffectiveStats(perm, state).keywords;
    const kwsLower = permKws.map((k) => k.toLowerCase());

    // CR 702.43: Modular N enters with N +1/+1 counters
    const modularN = getNumericKeywordTotal(permKws, 'modular');
    if (modularN > 0) {
      addCounterToRecord(perm.counters, '+1/+1', modularN);
    }

    // CR 702.54: Bloodthirst N enters with N +1/+1 counters if opponent was dealt damage this turn
    const bloodthirstN = getNumericKeywordTotal(permKws, 'bloodthirst');
    if (bloodthirstN > 0 && trackers.damageDealtToPlayerThisTurn[opponentId] > 0) {
      addCounterToRecord(perm.counters, '+1/+1', bloodthirstN);
      addLog(
        state,
        `Bloodthirst ${bloodthirstN}: ${perm.card.name} enters with ${bloodthirstN} +1/+1 counter(s)!`,
        'trigger'
      );
    }

    // CR 702.63: Vanishing N enters with N time counters
    const vanishingN = getNumericKeywordTotal(permKws, 'vanishing');
    if (vanishingN > 0) {
      addCounterToRecord(perm.counters, 'time', vanishingN);
    }

    // CR 702.32: Fading N enters with N fade counters
    const fadingN = getNumericKeywordTotal(permKws, 'fading');
    if (fadingN > 0) {
      addCounterToRecord(perm.counters, 'fade', fadingN);
    }

    // CR 702.136: Riot — choose +1/+1 counter or Haste
    if (kwsLower.includes('riot')) {
      if (player.isAi) {
        if (state.phase === 'main1' && state.activePlayerId === player.id) {
          perm.tempKeywords.push('Haste');
          addLog(state, `Riot: ${perm.card.name} enters with Haste.`, 'trigger');
        } else {
          addCounterToRecord(perm.counters, '+1/+1', 1);
          addLog(state, `Riot: ${perm.card.name} enters with a +1/+1 counter.`, 'trigger');
        }
      } else {
        state.pendingChoice = {
          kind: 'riot_choice',
          playerId: player.id,
          count: 1,
          cardIds: [perm.instanceId],
          sourceInstanceId: perm.instanceId,
          sourceName: perm.card.name,
          optionLabels: ['Enters with a +1/+1 counter', 'Enters with Haste'],
          prompt: `Riot (${perm.card.name}): Choose +1/+1 counter or Haste.`,
        };
      }
    }
  }

  // Snapshot existing creatures before push (for Evolve & Alliance checks)
  const existingOwnBoard = [...player.battlefield];

  player.battlefield.push(perm);

  if (!perm.card.types.includes('Land')) {
    trackers.nonlandEnteredThisTurn[perm.controllerId] += 1;
  }

  if (!perm.isFaceDown) {
    const permKws = getEffectiveStats(perm, state).keywords;
    const kwsLower = permKws.map((k) => k.toLowerCase());

    // Saga Chapter I on ETB
    if (perm.card.subtypes?.includes('Saga')) {
      perm.counters.lore = 1;
      triggerSagaChapter(state, perm, 1);
    }

    // CR 702.92: Living weapon — create 0/0 black Phyrexian Germ token and attach
    if (kwsLower.includes('living weapon')) {
      const germ = makeTokenInstance(state, perm.controllerId, {
        name: 'Phyrexian Germ',
        power: 0,
        toughness: 0,
        colors: ['B'],
        types: ['Creature'],
        subtypes: ['Phyrexian', 'Germ'],
      });
      perm.attachedToId = germ.instanceId;
      enterBattlefield(state, germ);
      addLog(
        state,
        `Living weapon: ${perm.card.name} creates a 0/0 Phyrexian Germ token and attaches to it!`,
        'trigger'
      );
    }

    // CR 702.163: For Mirrodin! — create 2/2 red Rebel token and attach
    if (kwsLower.includes('for mirrodin!')) {
      const rebel = makeTokenInstance(state, perm.controllerId, {
        name: 'Rebel',
        power: 2,
        toughness: 2,
        colors: ['R'],
        types: ['Creature'],
        subtypes: ['Rebel'],
      });
      perm.attachedToId = rebel.instanceId;
      enterBattlefield(state, rebel);
      addLog(
        state,
        `For Mirrodin!: ${perm.card.name} creates a 2/2 Rebel token and attaches to it!`,
        'trigger'
      );
    }

    // CR 702.165: Backup N — put N +1/+1 counters on target creature you control (prefer another)
    const backupN = getNumericKeywordTotal(permKws, 'backup');
    if (backupN > 0) {
      const otherOwn = existingOwnBoard.find(
        (b) => !b.phasedOut && isPermanentCreature(b)
      );
      const target = otherOwn ?? perm;
      addCounterToRecord(target.counters, '+1/+1', backupN);
      addLog(
        state,
        `Backup ${backupN}: ${perm.card.name} puts ${backupN} +1/+1 counter(s) on ${target.card.name}.`,
        'trigger'
      );
    }

    // CR 702.123: Fabricate N — choose N +1/+1 counters or N 1/1 Servo tokens
    const fabricateN = getNumericKeywordTotal(permKws, 'fabricate');
    if (fabricateN > 0) {
      if (player.isAi) {
        if (fabricateN >= 2) {
          for (let i = 0; i < fabricateN; i++) {
            const servo = makeTokenInstance(state, player.id, {
              name: 'Servo',
              power: 1,
              toughness: 1,
              colors: [],
              types: ['Artifact', 'Creature'],
              subtypes: ['Servo'],
            });
            enterBattlefield(state, servo);
          }
          addLog(
            state,
            `Fabricate ${fabricateN}: ${player.name} creates ${fabricateN} 1/1 Servo token(s).`,
            'trigger'
          );
        } else {
          addCounterToRecord(perm.counters, '+1/+1', fabricateN);
          addLog(
            state,
            `Fabricate ${fabricateN}: ${perm.card.name} gets ${fabricateN} +1/+1 counter(s).`,
            'trigger'
          );
        }
      } else if (!state.pendingChoice) {
        state.pendingChoice = {
          kind: 'fabricate_choice',
          playerId: player.id,
          count: fabricateN,
          cardIds: [perm.instanceId],
          sourceInstanceId: perm.instanceId,
          sourceName: perm.card.name,
          optionLabels: [
            `Put ${fabricateN} +1/+1 counter${fabricateN > 1 ? 's' : ''} on ${perm.card.name}`,
            `Create ${fabricateN} 1/1 colorless Servo artifact creature token${fabricateN > 1 ? 's' : ''}`,
          ],
          prompt: `Fabricate ${fabricateN} (${perm.card.name}): Choose counters or Servo tokens.`,
        };
      }
    }

    // Trigger own ETB abilities
    enqueueTriggersForPermanent(state, perm, 'ON_ETB');
  }

  // CR 702.74: Evoke — if cast with evoke cost, sacrifice it when it enters
  if (perm.castWithEvoke) {
    state.stack.push({
      stackId: `stk_${state.nextUid++}`,
      sourceInstanceId: perm.instanceId,
      controllerId: perm.controllerId,
      title: `${perm.card.name} (Evoke sacrifice)`,
      card: perm.card,
      kind: 'triggered',
      effects: [{ type: 'SACRIFICE_PERMANENT', scope: 'self' }],
      targetIds: [],
      targetRequirements: [],
    });
    addLog(state, `Evoke trigger placed on stack to sacrifice ${perm.card.name}.`, 'trigger');
  }

  // Trigger Landfall if Land
  if (perm.card.types.includes('Land')) {
    enqueueBoardTriggers(state, perm.controllerId, 'ON_LANDFALL');
  }

  // Constellation / Eerie: Enchantment ETB triggers
  if (!perm.isFaceDown && perm.card.types.includes('Enchantment')) {
    enqueueBoardTriggers(state, perm.controllerId, 'ON_ENCHANTMENT_ETB');
  }

  // Evolve (CR 702.100) & Alliance (ON_OTHER_CREATURE_ETB)
  if (isPermanentCreature(perm)) {
    const enteringStats = getEffectiveStats(perm, state);
    for (const other of existingOwnBoard) {
      if (other.phasedOut || other.instanceId === perm.instanceId) continue;
      if (isPermanentCreature(other) && hasKeyword(other, state, 'Evolve')) {
        const otherStats = getEffectiveStats(other, state);
        if (
          enteringStats.power > otherStats.power ||
          enteringStats.toughness > otherStats.toughness
        ) {
          addCounterToRecord(other.counters, '+1/+1', 1);
          addLog(
            state,
            `Evolve: ${other.card.name} gets a +1/+1 counter (${perm.card.name} entered)!`,
            'trigger'
          );
        }
      }
      enqueueTriggersForPermanent(state, other, 'ON_OTHER_CREATURE_ETB');
    }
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
  const sourceKeywords = currentSourceStats
    ? currentSourceStats.keywords
    : sourceCard.keywords ?? [];
  const hasLifelink = sourceKeywords.some((k) => k.toLowerCase() === 'lifelink');
  const hasDeathtouch = sourceKeywords.some((k) => k.toLowerCase() === 'deathtouch');
  const hasWither = sourceKeywords.some((k) => k.toLowerCase() === 'wither');
  const hasInfect = sourceKeywords.some((k) => k.toLowerCase() === 'infect');

  let lastCreatedTokens: CardInstance[] = [];
  let lastReturnedToBattlefieldId: string | null = null;

  const dealDamageToTarget = (tid: string, amount: number) => {
    if (amount <= 0) return;
    if (tid === 'player_0' || tid === 'player_1') {
      const pid: 0 | 1 = tid === 'player_0' ? 0 : 1;
      const trackers = ensureTurnTrackers(state);
      trackers.damageDealtToPlayerThisTurn[pid] += amount;
      state.stats.damageDealt[controllerId] += amount;
      if (hasInfect) {
        if (!state.players[pid].counters) state.players[pid].counters = {};
        addCounterToRecord(state.players[pid].counters!, 'poison', amount);
        addLog(
          state,
          `${sourceCard.name} (Infect) gives ${state.players[pid].name} ${amount} poison counter(s)!`,
          'combat'
        );
      } else {
        state.players[pid].life -= amount;
        addLog(
          state,
          `${sourceCard.name} deals ${amount} damage to ${state.players[pid].name}.`,
          'combat'
        );
      }
      if (hasLifelink) {
        controller.life += amount;
        enqueueBoardTriggers(state, controllerId, 'ON_GAIN_LIFE');
      }
      return;
    }
    const found = findCardAnywhere(state, tid);
    if (found && found.zone === 'battlefield' && !found.card.phasedOut) {
      const dealt = applyDamageToPermanent(
        state,
        found.card,
        amount,
        sourceCard.name,
        {
          hasDeathtouch,
          hasWither,
          hasInfect,
          sourceCard,
          sourceKeywords,
        }
      );
      if (dealt > 0) {
        if (hasLifelink) {
          controller.life += dealt;
          enqueueBoardTriggers(state, controllerId, 'ON_GAIN_LIFE');
        }
        addLog(
          state,
          `${sourceCard.name} deals ${dealt} damage to ${found.card.card.name}.`,
          'combat'
        );
      }
    }
  };

  const hadPendingAtEntry = Boolean(state.pendingChoice);
  for (let effIdx = 0; effIdx < effects.length; effIdx++) {
    const eff = effects[effIdx];
    switch (eff.type) {
      case 'ADD_MANA': {
        const effectiveOptions = getEffectiveAddManaOptions(
          eff,
          sourceInstanceId,
          [state.players[0].exile, state.players[1].exile]
        );
        const chosenCol = state.chosenOption?.color;
        const chosen =
          chosenCol && eff.anyOneColor
            ? [chosenCol]
            : effectiveOptions[0] ?? ['C'];
        let multiplier = 1;
        if (eff.scaleBySubtype) {
          multiplier = controller.battlefield.filter(
            (p) => !p.phasedOut && cardHasSubtype(p.card, eff.scaleBySubtype!)
          ).length;
        } else if (eff.dynamicCount !== undefined) {
          multiplier = resolveQuantity(eff.dynamicCount, {
            ...qtyCtx,
            sourceInstanceId,
          });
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
              .join('')} to mana pool${eff.manaRestriction ? ` (${eff.manaRestriction})` : ''}.`,
            'action'
          );
        }
        break;
      }
      case 'DRAW_CARDS': {
        const count = resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId });
        if (count > 0) {
          if (eff.scope === 'each_player') {
            for (const p of state.players) {
              drawCardsForPlayer(state, p.id, count);
              addLog(state, `${p.name} draws ${count} card${count > 1 ? 's' : ''}.`, 'action');
            }
          } else {
            const drawPid: 0 | 1 =
              eff.scope === 'target_player' &&
              (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
                ? primaryTargetId === 'player_0'
                  ? 0
                  : 1
                : controllerId;
            drawCardsForPlayer(state, drawPid, count);
            addLog(
              state,
              `${state.players[drawPid].name} draws ${count} card${count > 1 ? 's' : ''}.`,
              'action'
            );
          }
        }
        break;
      }
      case 'GAIN_LIFE': {
        const amount = resolveQuantity(eff.amount, qtyCtx);
        if (amount > 0) {
          if (eff.recipient === 'each_player') {
            for (const p of state.players) {
              if (p.cantGainLifeUntilTurn !== undefined && state.turnNumber <= p.cantGainLifeUntilTurn) {
                addLog(state, `${p.name} can't gain life.`, 'info');
                continue;
              }
              p.life += amount;
              addLog(state, `${p.name} gains ${amount} life.`, 'action');
              enqueueBoardTriggers(state, p.id, 'ON_GAIN_LIFE');
            }
          } else {
            let recipientId: 0 | 1 = controllerId;
            if (eff.recipient === 'target_controller') {
              recipientId = targetControllerId;
            } else if (
              eff.recipient === 'target_player' &&
              (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ) {
              recipientId = primaryTargetId === 'player_0' ? 0 : 1;
            }
            const rp = state.players[recipientId];
            if (rp.cantGainLifeUntilTurn !== undefined && state.turnNumber <= rp.cantGainLifeUntilTurn) {
              addLog(state, `${rp.name} can't gain life.`, 'info');
              break;
            }
            rp.life += amount;
            addLog(
              state,
              `${rp.name} gains ${amount} life.`,
              'action'
            );
            enqueueBoardTriggers(state, recipientId, 'ON_GAIN_LIFE');
          }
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
        } else if (eff.scope === 'each_player') {
          for (const p of state.players) {
            p.life -= amount;
            if (p.id !== controllerId) state.stats.damageDealt[controllerId] += amount;
            addLog(state, `${p.name} loses ${amount} life.`, 'combat');
          }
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
        const amount = resolveQuantity(expr, { ...qtyCtx, sourceInstanceId });
        if (amount <= 0) break;
        state.lastEffectAmount = amount;
        if (eff.scope === 'each_opponent') {
          dealDamageToTarget(`player_${opponentId}`, amount);
        } else if (eff.scope === 'controller') {
          dealDamageToTarget(`player_${controllerId}`, amount);
        } else if (eff.scope === 'each_creature' || eff.scope === 'each_creature_defending') {
          let totalDealt = 0;
          const targetPlayers =
            eff.scope === 'each_creature_defending' ? [opponent] : state.players;
          for (const p of targetPlayers) {
            for (const perm of p.battlefield) {
              if (!perm.phasedOut && isPermanentCreature(perm)) {
                totalDealt += applyDamageToPermanent(
                  state,
                  perm,
                  amount,
                  sourceCard.name,
                  {
                    hasDeathtouch,
                    hasWither,
                    hasInfect,
                    sourceCard,
                    sourceKeywords,
                  }
                );
              }
            }
          }
          if (hasLifelink && totalDealt > 0) {
            controller.life += totalDealt;
            enqueueBoardTriggers(state, controllerId, 'ON_GAIN_LIFE');
          }
          addLog(
            state,
            `${sourceCard.name} deals ${amount} damage to each ${eff.scope === 'each_creature_defending' ? "opponent's " : ''}creature.`,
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
            hasWither: hasKeyword(c1, state, 'Wither'),
            hasInfect: hasKeyword(c1, state, 'Infect'),
            sourceCard: c1.card,
            sourceKeywords: st1.keywords,
          });
          if (d1 > 0 && hasKeyword(c1, state, 'Lifelink')) {
            state.players[c1.controllerId].life += d1;
          }
        }
        if (!eff.oneWayBite && st2.power > 0) {
          const d2 = applyDamageToPermanent(state, c1, st2.power, c2.card.name, {
            hasDeathtouch: hasKeyword(c2, state, 'Deathtouch'),
            hasWither: hasKeyword(c2, state, 'Wither'),
            hasInfect: hasKeyword(c2, state, 'Infect'),
            sourceCard: c2.card,
            sourceKeywords: st2.keywords,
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
        if (eff.allGraveyards) {
          let totalReturned = 0;
          for (const pl of state.players) {
            const matching = pl.graveyard.filter((c) => {
              if (eff.cardTypes && eff.cardTypes.length > 0) {
                return eff.cardTypes.some((t) => c.card.types.includes(t));
              }
              return true;
            });
            const ids = new Set(matching.map((c) => c.instanceId));
            pl.graveyard = pl.graveyard.filter((c) => !ids.has(c.instanceId));
            for (const c of matching) {
              resetCardForZoneChange(state, c, 'battlefield', { preserveController: true });
              c.controllerId = pl.id;
              enterBattlefield(state, c);
              if (eff.entersTapped) c.tapped = true;
              totalReturned++;
            }
          }
          addLog(state, `${sourceCard.name} returns ${totalReturned} card(s) from all graveyards to the battlefield.`, 'action');
          break;
        }
        if (eff.returnSelf) {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'graveyard') {
            selfLoc.player.graveyard = selfLoc.player.graveyard.filter(
              (c) => c.instanceId !== sourceInstanceId
            );
            if (eff.destination === 'battlefield') {
              resetCardForZoneChange(state, selfLoc.card, 'battlefield', {
                preserveController: true,
              });
              selfLoc.card.controllerId = controllerId;
              enterBattlefield(state, selfLoc.card);
              if (eff.entersTapped) selfLoc.card.tapped = true;
              if (eff.withCounter && eff.withCounter.count > 0) {
                addCounterToRecord(
                  selfLoc.card.counters,
                  eff.withCounter.counterType,
                  eff.withCounter.count
                );
              }
              lastReturnedToBattlefieldId = selfLoc.card.instanceId;
              addLog(state, `${selfLoc.card.card.name} returns from graveyard to the battlefield.`, 'action');
            } else if (eff.destination === 'top_of_library') {
              resetCardForZoneChange(state, selfLoc.card, 'library');
              selfLoc.player.library.unshift(selfLoc.card);
              addLog(state, `${selfLoc.card.card.name} put on top of library from graveyard.`, 'action');
            } else {
              resetCardForZoneChange(state, selfLoc.card, 'hand');
              selfLoc.player.hand.push(selfLoc.card);
              addLog(state, `${selfLoc.card.card.name} returns from graveyard to hand.`, 'action');
            }
          }
          break;
        }
        const retTargetId =
          primaryTargetId ??
          (eff.fromOpponent
            ? opponent.graveyard[opponent.graveyard.length - 1]?.instanceId
            : controller.graveyard[controller.graveyard.length - 1]?.instanceId);
        if (!retTargetId) break;
        const found = findCardAnywhere(state, retTargetId);
        if (found && found.zone === 'graveyard') {
          found.player.graveyard = found.player.graveyard.filter(
            (c) => c.instanceId !== retTargetId
          );
          if (eff.destination === 'battlefield') {
            resetCardForZoneChange(state, found.card, 'battlefield', {
              preserveController: true,
            });
            found.card.controllerId = controllerId;
            enterBattlefield(state, found.card);
            if (eff.entersTapped) found.card.tapped = true;
            if (eff.grantHaste && !found.card.tempKeywords.includes('Haste')) {
              found.card.tempKeywords.push('Haste');
            }
            lastReturnedToBattlefieldId = found.card.instanceId;
            addLog(
              state,
              `${controller.name} returns ${found.card.card.name} from graveyard to the battlefield.`,
              'action'
            );
          } else if (eff.destination === 'top_of_library') {
            const owner = state.players[found.card.ownerId];
            resetCardForZoneChange(state, found.card, 'library');
            owner.library.unshift(found.card);
            addLog(
              state,
              `${found.card.card.name} put on top of ${owner.name}'s library.`,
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
        const tgtId = eff.targetSelf ? sourceInstanceId : primaryTargetId;
        if (!tgtId) break;
        const found = findCardAnywhere(state, tgtId);
        if (found && found.zone === 'battlefield' && !found.card.phasedOut) {
          if (!tryPreventDestruction(state, found.card, Boolean(eff.cantRegenerate))) {
            addLog(state, `${found.card.card.name} is destroyed.`, 'combat');
            movePermanentOffBattlefield(state, found.card, 'graveyard');
          }
        }
        break;
      }
      case 'DESTROY_ALL_CREATURES': {
        const allCreatures: CardInstance[] = [];
        for (const p of state.players) {
          for (const perm of [...p.battlefield]) {
            if (!perm.phasedOut && isPermanentCreature(perm)) {
              if (!tryPreventDestruction(state, perm, Boolean(eff.cantRegenerate))) {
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
      case 'DESTROY_ALL': {
        const toDestroy: CardInstance[] = [];
        for (const p of state.players) {
          for (const perm of [...p.battlefield]) {
            if (perm.phasedOut) continue;
            if (eff.cardTypes && eff.cardTypes.length > 0) {
              const matchesType = eff.cardTypes.some((ct) =>
                ct === 'Creature'
                  ? isPermanentCreature(perm)
                  : perm.card.types.includes(ct)
              );
              if (!matchesType) continue;
            }
            if (eff.excludeTypes && eff.excludeTypes.length > 0) {
              const excludedType = eff.excludeTypes.some((et) =>
                et === 'Creature'
                  ? isPermanentCreature(perm)
                  : perm.card.types.includes(et)
              );
              if (excludedType) continue;
            }
            if (eff.excludeColors && eff.excludeColors.length > 0) {
              const colors = getEffectiveColors(perm.card);
              if (eff.excludeColors.some((c) => colors.includes(c))) continue;
            }
            if (eff.excludeSubtypes && eff.excludeSubtypes.length > 0) {
              const kw = getEffectiveStats(perm, state).keywords;
              if (
                eff.excludeSubtypes.some((sub) => cardHasSubtype(perm.card, sub, kw))
              ) {
                continue;
              }
            }
            if (!tryPreventDestruction(state, perm, Boolean(eff.cantRegenerate))) {
              toDestroy.push(perm);
            }
          }
        }
        movePermanentsOffBattlefieldSimultaneously(state, toDestroy, 'graveyard');
        addLog(
          state,
          `${sourceCard.name} destroys ${toDestroy.length} permanent(s).`,
          'combat'
        );
        break;
      }
      case 'EXILE_TARGET': {
        const idsToExile = targetIds.length > 0 ? targetIds : primaryTargetId ? [primaryTargetId] : [];
        for (const tid of idsToExile) {
          if (!tid) continue;
          const found = findCardAnywhere(state, tid);
          if (!found) continue;
          if (found.zone === 'battlefield') {
            addLog(state, `${found.card.card.name} is exiled.`, 'action');
            movePermanentOffBattlefield(state, found.card, 'exile');
          } else if (found.zone === 'graveyard') {
            found.player.graveyard = found.player.graveyard.filter(
              (c) => c.instanceId !== found.card.instanceId
            );
            resetCardForZoneChange(state, found.card, 'exile');
            state.players[found.card.ownerId].exile.push(found.card);
            addLog(
              state,
              `${found.card.card.name} is exiled from ${found.player.name}'s graveyard.`,
              'action'
            );
          }
        }
        break;
      }
      case 'EXILE_SELF': {
        const selfLoc = findCardAnywhere(state, sourceInstanceId);
        if (selfLoc) {
          if (selfLoc.zone === 'battlefield') {
            movePermanentOffBattlefield(state, selfLoc.card, 'exile');
          } else if (selfLoc.zone === 'graveyard') {
            selfLoc.player.graveyard = selfLoc.player.graveyard.filter(
              (c) => c.instanceId !== sourceInstanceId
            );
            resetCardForZoneChange(state, selfLoc.card, 'exile');
            selfLoc.player.exile.push(selfLoc.card);
          }
          addLog(state, `${sourceCard.name} is exiled.`, 'action');
        }
        break;
      }
      case 'EXILE_CARDS': {
        if (eff.withTimeCounters) {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc) {
            const owner = state.players[selfLoc.card.ownerId];
            if (selfLoc.zone === 'battlefield') {
              movePermanentOffBattlefield(state, selfLoc.card, 'exile');
            } else {
              if (selfLoc.zone === 'graveyard') {
                owner.graveyard = owner.graveyard.filter((c) => c.instanceId !== sourceInstanceId);
              } else if (selfLoc.zone === 'hand') {
                owner.hand = owner.hand.filter((c) => c.instanceId !== sourceInstanceId);
              }
              resetCardForZoneChange(state, selfLoc.card, 'exile');
              owner.exile.push(selfLoc.card);
            }
            addCounterToRecord(selfLoc.card.counters, 'time', eff.withTimeCounters);
            selfLoc.card.suspended = true;
            addLog(
              state,
              `${selfLoc.card.card.name} is exiled with ${eff.withTimeCounters} time counters (suspended).`,
              'action'
            );
          }
        } else if (eff.fromZone === 'battlefield' && eff.scope === 'all_attacking') {
          const toExile: CardInstance[] = [];
          for (const atkId of [...state.combat.attackers]) {
            const loc = findCardAnywhere(state, atkId);
            if (loc && loc.zone === 'battlefield' && !loc.card.phasedOut) {
              toExile.push(loc.card);
            }
          }
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles ${toExile.length} attacking creature(s).`, 'combat');
        } else if (eff.fromZone === 'battlefield' && eff.scope === 'self_and_target') {
          const toExile: CardInstance[] = [];
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'battlefield') toExile.push(selfLoc.card);
          if (primaryTargetId) {
            const tLoc = findCardAnywhere(state, primaryTargetId);
            if (tLoc && tLoc.zone === 'battlefield' && tLoc.card.instanceId !== sourceInstanceId) {
              toExile.push(tLoc.card);
            }
          }
          for (const c of toExile) c.exiledByInstanceId = sourceInstanceId;
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles ${toExile.map((c) => c.card.name).join(' and ')}.`, 'action');
        } else if (eff.fromZone === 'battlefield' && eff.scope === 'own_land') {
          const land = controller.battlefield.find((p) => !p.phasedOut && p.card.types.includes('Land'));
          if (land) {
            land.exiledByInstanceId = sourceInstanceId;
            movePermanentOffBattlefield(state, land, 'exile');
            addLog(state, `${controller.name} exiles ${land.card.name}.`, 'action');
          }
        } else if (eff.fromZone === 'battlefield' && eff.scope === 'all_permanents_and_zones') {
          const toExile: CardInstance[] = [];
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (
                !perm.phasedOut &&
                (perm.card.types.includes('Artifact') ||
                  isPermanentCreature(perm) ||
                  perm.card.types.includes('Land'))
              ) {
                toExile.push(perm);
              }
            }
            for (const c of [...pl.graveyard]) {
              resetCardForZoneChange(state, c, 'exile');
              pl.exile.push(c);
            }
            pl.graveyard = [];
            for (const c of [...pl.hand]) {
              resetCardForZoneChange(state, c, 'exile');
              pl.exile.push(c);
            }
            pl.hand = [];
          }
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles all artifacts, creatures, lands, graveyards, and hands!`, 'action');
        } else if (
          eff.fromZone === 'battlefield' &&
          (eff.scope === 'own_creatures' ||
            eff.scope === 'all_artifacts' ||
            eff.scope === 'all_creatures' ||
            eff.scope === 'all_enchantments' ||
            eff.scope === 'all_tokens')
        ) {
          const toExile: CardInstance[] = [];
          const players = eff.scope === 'own_creatures' ? [controller] : state.players;
          for (const pl of players) {
            for (const perm of pl.battlefield) {
              if (perm.phasedOut) continue;
              if (
                (eff.scope === 'own_creatures' || eff.scope === 'all_creatures') &&
                isPermanentCreature(perm)
              ) {
                toExile.push(perm);
              } else if (eff.scope === 'all_artifacts' && perm.card.types.includes('Artifact')) {
                toExile.push(perm);
              } else if (eff.scope === 'all_enchantments' && perm.card.types.includes('Enchantment')) {
                toExile.push(perm);
              } else if (eff.scope === 'all_tokens' && perm.isToken) {
                if (!eff.subtypeFilter || cardHasSubtype(perm.card, eff.subtypeFilter)) {
                  toExile.push(perm);
                }
              }
            }
          }
          for (const c of toExile) c.exiledByInstanceId = sourceInstanceId;
          state.lastEffectAmount = toExile.length;
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles ${toExile.length} permanent(s).`, 'action');
        } else if (eff.fromZone === 'hand') {
          const players =
            eff.scope === 'each_player'
              ? state.players
              : [
                  eff.scope === 'opponent'
                    ? opponent
                    : eff.scope === 'target_player' &&
                      (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
                    ? state.players[primaryTargetId === 'player_0' ? 0 : 1]
                    : controller,
                ];
          let totalExiled = 0;
          for (const tp of players) {
            const eligible = tp.hand.filter((c) =>
              matchesHandExileFilter(c.card, eff.handFilter)
            );
            if (eff.all) {
              const eligibleIds = new Set(eligible.map((c) => c.instanceId));
              tp.hand = tp.hand.filter((c) => !eligibleIds.has(c.instanceId));
              for (const c of eligible) {
                resetCardForZoneChange(state, c, 'exile');
                c.exiledByInstanceId = sourceInstanceId;
                if (eff.faceDown) c.isFaceDown = true;
                tp.exile.push(c);
              }
              totalExiled += eligible.length;
              continue;
            }

            const cnt = resolveQuantity(eff.count ?? 1, qtyCtx);
            if (cnt <= 0) continue;

            if (eligible.length === 0) {
              addLog(
                state,
                `${sourceCard.name}: ${tp.name} has no eligible ${eff.handFilter?.label ?? 'card'} in hand to exile.`,
                'info'
              );
              continue;
            }

            const maxPick = Math.min(cnt, eligible.length);
            if (!tp.isAi && !state.pendingChoice) {
              const filterDesc =
                eff.handFilter?.label ?? (maxPick === 1 ? 'card' : 'cards');
              const prompt = eff.optional
                ? `${sourceCard.name}: You may exile ${
                    maxPick === 1 ? 'a' : `up to ${maxPick}`
                  } ${filterDesc} from your hand${eff.faceDown ? ' face down' : ''}.`
                : `${sourceCard.name}: Choose ${maxPick} ${filterDesc} from your hand to exile${
                    eff.faceDown ? ' face down' : ''
                  }.`;
              const remaining = effects.slice(effIdx + 1);
              state.pendingChoice = {
                kind: 'exile_from_hand',
                playerId: tp.id,
                count: maxPick,
                cardIds: tp.hand.map((c) => c.instanceId),
                eligibleCardIds: eligible.map((c) => c.instanceId),
                optional: Boolean(eff.optional),
                faceDown: Boolean(eff.faceDown),
                sourceInstanceId,
                sourceName: sourceCard.name,
                filterLabel: eff.handFilter?.label,
                prompt,
                deferredEffects:
                  remaining.length > 0
                    ? {
                        controllerId,
                        sourceInstanceId,
                        sourceCard,
                        effects: remaining,
                        targetIds,
                        xValue,
                        wasKicked,
                      }
                    : undefined,
              };
              return;
            }

            // AI or fallback when a choice is already pending: select only matching eligible cards
            const sortedEligible = [...eligible].sort((a, b) => {
              const mvA = a.card.manaValue ?? parseManaCost(a.card.manaCost).cmc;
              const mvB = b.card.manaValue ?? parseManaCost(b.card.manaCost).cmc;
              return eff.optional ? mvB - mvA : mvA - mvB;
            });
            const picked = sortedEligible.slice(0, maxPick);
            const pickedIds = new Set(picked.map((c) => c.instanceId));
            tp.hand = tp.hand.filter((c) => !pickedIds.has(c.instanceId));
            for (const c of picked) {
              resetCardForZoneChange(state, c, 'exile');
              c.exiledByInstanceId = sourceInstanceId;
              if (eff.faceDown) c.isFaceDown = true;
              tp.exile.push(c);
            }
            totalExiled += picked.length;
          }
          if (totalExiled > 0) {
            state.lastEffectAmount = totalExiled;
            addLog(
              state,
              `${sourceCard.name} exiles ${totalExiled} card${totalExiled === 1 ? '' : 's'} from hand.`,
              'action'
            );
          }
        } else if (eff.fromZone === 'graveyard') {
          const targets =
            eff.scope === 'all_graveyards' || eff.scope === 'all_graveyard_creatures'
              ? state.players
              : [
                  eff.scope === 'opponent'
                    ? opponent
                    : eff.scope === 'target_player' &&
                      (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
                    ? state.players[primaryTargetId === 'player_0' ? 0 : 1]
                    : controller,
                ];
          const typeFilter = eff.scope === 'all_graveyard_creatures' ? 'Creature' : eff.cardType;
          let totalExiled = 0;
          for (const tp of targets) {
            const matching = tp.graveyard.filter(
              (c) => !typeFilter || c.card.types.includes(typeFilter)
            );
            const toExile =
              eff.all || eff.scope === 'all_graveyard_creatures'
                ? matching
                : matching.slice(0, resolveQuantity(eff.count ?? 1, qtyCtx));
            const ids = new Set(toExile.map((c) => c.instanceId));
            tp.graveyard = tp.graveyard.filter((c) => !ids.has(c.instanceId));
            for (const c of toExile) {
              resetCardForZoneChange(state, c, 'exile');
              c.exiledByInstanceId = sourceInstanceId;
              tp.exile.push(c);
            }
            totalExiled += toExile.length;
          }
          addLog(state, `${sourceCard.name} exiles ${totalExiled} card(s) from graveyard(s).`, 'action');
        } else if (eff.scope === 'all_subtype' && eff.subtypeFilter) {
          const toExile: CardInstance[] = [];
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (!perm.phasedOut && cardHasSubtype(perm.card, eff.subtypeFilter)) {
                toExile.push(perm);
              }
            }
          }
          for (const c of toExile) c.exiledByInstanceId = sourceInstanceId;
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles ${toExile.length} ${eff.subtypeFilter}(s).`, 'action');
        } else if (eff.scope === 'any_graveyard') {
          const maxCnt = resolveQuantity(eff.count ?? 1, qtyCtx);
          let exiledCount = 0;
          for (const pl of [opponent, controller]) {
            if (exiledCount >= maxCnt) break;
            const idx = pl.graveyard.findIndex(
              (c) => !eff.cardType || c.card.types.includes(eff.cardType)
            );
            if (idx >= 0) {
              const [c] = pl.graveyard.splice(idx, 1);
              resetCardForZoneChange(state, c, 'exile');
              c.exiledByInstanceId = sourceInstanceId;
              pl.exile.push(c);
              exiledCount++;
            }
          }
          addLog(state, `${sourceCard.name} exiles ${exiledCount} card(s) from a graveyard.`, 'action');
        } else if (eff.scope === 'target_creatures') {
          const maxCnt = resolveQuantity(eff.count ?? 1, qtyCtx);
          const toExile: CardInstance[] = [];
          if (primaryTargetId) {
            const loc = findCardAnywhere(state, primaryTargetId);
            if (loc && loc.zone === 'battlefield' && !loc.card.phasedOut) toExile.push(loc.card);
          }
          for (const perm of opponent.battlefield) {
            if (toExile.length >= maxCnt) break;
            if (!perm.phasedOut && isPermanentCreature(perm) && !toExile.some((x) => x.instanceId === perm.instanceId)) {
              toExile.push(perm);
            }
          }
          for (const c of toExile) c.exiledByInstanceId = sourceInstanceId;
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(state, `${sourceCard.name} exiles ${toExile.length} creature(s).`, 'action');
        } else if (eff.scope === 'all_opponents_hands_and_graveyards') {
          let totalExiled = 0;
          for (const c of [...opponent.hand]) {
            resetCardForZoneChange(state, c, 'exile');
            c.exiledByInstanceId = sourceInstanceId;
            opponent.exile.push(c);
            totalExiled++;
          }
          opponent.hand = [];
          for (const c of [...opponent.graveyard]) {
            resetCardForZoneChange(state, c, 'exile');
            c.exiledByInstanceId = sourceInstanceId;
            opponent.exile.push(c);
            totalExiled++;
          }
          opponent.graveyard = [];
          state.lastEffectAmount = totalExiled;
          addLog(
            state,
            `${sourceCard.name} exiles ${totalExiled} card(s) from ${opponent.name}'s hand and graveyard.`,
            'action'
          );
        } else if (eff.scope === 'own_other_nonlands') {
          const toExile = controller.battlefield.filter(
            (p) =>
              !p.phasedOut &&
              p.instanceId !== sourceInstanceId &&
              !p.card.types.includes('Land')
          );
          for (const c of toExile) c.exiledByInstanceId = sourceInstanceId;
          state.lastEffectAmount = toExile.length;
          movePermanentsOffBattlefieldSimultaneously(state, toExile, 'exile');
          addLog(
            state,
            `${sourceCard.name} exiles ${toExile.length} other nonland permanent(s) you control.`,
            'action'
          );
        } else if (eff.fromZone === 'library_top' && eff.scope === 'until_nonland') {
          const exiled: CardInstance[] = [];
          while (controller.library.length > 0) {
            const top = controller.library.shift()!;
            resetCardForZoneChange(state, top, 'exile');
            top.exiledByInstanceId = sourceInstanceId;
            if (eff.faceDown) top.isFaceDown = true;
            controller.exile.push(top);
            exiled.push(top);
            if (!top.card.types.includes('Land')) break;
          }
          state.lastEffectAmount = exiled.length;
          addLog(
            state,
            `${sourceCard.name} exiles ${exiled.length} card(s) from top of library until a nonland card is exiled.`,
            'action'
          );
        } else if (eff.fromZone === 'library_top') {
          const players = eff.scope === 'each_player'
            ? state.players
            : [eff.scope === 'opponent' ? opponent : controller];
          const cnt = resolveQuantity(eff.count ?? 1, qtyCtx);
          let totalExiled = 0;
          for (const tp of players) {
            const exiled = tp.library.splice(0, cnt);
            for (const c of exiled) {
              resetCardForZoneChange(state, c, 'exile');
              c.exiledByInstanceId = sourceInstanceId;
              if (eff.faceDown) c.isFaceDown = true;
              tp.exile.push(c);
            }
            totalExiled += exiled.length;
          }
          addLog(
            state,
            `Exiled ${totalExiled} card(s) from top of librar${players.length > 1 ? 'ies' : 'y'}${eff.faceDown ? ' face down' : ''}.`,
            'action'
          );
        }
        break;
      }
      case 'PLAY_OR_RETURN_EXILED': {
        if (eff.action === 'to_graveyard') {
          const tgt =
            (primaryTargetId ? findCardAnywhere(state, primaryTargetId) : null) ??
            (() => {
              for (const p of state.players) {
                const faceUp = p.exile.find((c) => !c.isFaceDown);
                if (faceUp) return { card: faceUp, zone: 'exile' as const, player: p };
              }
              return null;
            })();
          if (tgt && tgt.zone === 'exile') {
            const owner = state.players[tgt.card.ownerId];
            owner.exile = owner.exile.filter((c) => c.instanceId !== tgt.card.instanceId);
            resetCardForZoneChange(state, tgt.card, 'graveyard');
            owner.graveyard.push(tgt.card);
            addLog(state, `${tgt.card.card.name} is put from exile into ${owner.name}'s graveyard.`, 'action');
          }
          break;
        }
        const linked: Array<{ player: PlayerState; card: CardInstance }> = [];
        for (const p of state.players) {
          for (const c of p.exile) {
            if (c.exiledByInstanceId === sourceInstanceId) {
              linked.push({ player: p, card: c });
            }
          }
        }
        for (const item of linked) {
          item.player.exile = item.player.exile.filter(
            (c) => c.instanceId !== item.card.instanceId
          );
          item.card.exiledByInstanceId = undefined;
          if (eff.action === 'return_battlefield') {
            resetCardForZoneChange(state, item.card, 'battlefield', { preserveController: true });
            item.card.controllerId = controllerId;
            enterBattlefield(state, item.card);
            addLog(state, `${item.card.card.name} returns from exile to the battlefield.`, 'action');
          } else {
            resetCardForZoneChange(state, item.card, 'hand');
            state.players[item.card.ownerId].hand.push(item.card);
            addLog(state, `${item.card.card.name} returns from exile to hand.`, 'action');
          }
        }
        break;
      }
      case 'BOUNCE_TARGET': {
        if (eff.allPermanents) {
          const activeColorFilter = eff.colorOfChoice
            ? state.chosenOption?.color
            : eff.colorFilter;
          const toBounce: CardInstance[] = [];
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (perm.phasedOut) continue;
              if (eff.nonlandOnly && perm.card.types.includes('Land')) continue;
              if (
                activeColorFilter &&
                !getEffectiveColors(perm.card).includes(activeColorFilter)
              ) {
                continue;
              }
              toBounce.push(perm);
            }
          }
          movePermanentsOffBattlefieldSimultaneously(state, toBounce, 'hand');
          addLog(state, `${sourceCard.name} returns ${toBounce.length} permanent(s) to owners' hands.`, 'action');
          break;
        }
        if (eff.allAttacking) {
          const toBounce: CardInstance[] = [];
          for (const atkId of [...state.combat.attackers]) {
            const loc = findCardAnywhere(state, atkId);
            if (loc && loc.zone === 'battlefield' && !loc.card.phasedOut) {
              toBounce.push(loc.card);
            }
          }
          movePermanentsOffBattlefieldSimultaneously(state, toBounce, 'hand');
          addLog(state, `${sourceCard.name} returns ${toBounce.length} attacking creature(s) to owners' hands.`, 'action');
          break;
        }
        if (eff.allCreatures || eff.allOtherCreatures) {
          const excl = new Set((eff.excludeSubtypes ?? []).map((s) => s.toLowerCase()));
          const toBounce: CardInstance[] = [];
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (perm.phasedOut || !isPermanentCreature(perm)) continue;
              if (eff.allOtherCreatures && perm.instanceId === sourceInstanceId) continue;
              const kw = getEffectiveStats(perm, state).keywords;
              if (excl.size > 0 && Array.from(excl).some((sub) => cardHasSubtype(perm.card, sub, kw))) {
                continue;
              }
              toBounce.push(perm);
            }
          }
          movePermanentsOffBattlefieldSimultaneously(state, toBounce, 'hand');
          addLog(state, `${sourceCard.name} returns ${toBounce.length} creature(s) to owners' hands.`, 'action');
          break;
        }
        if (eff.allArtifactsOfTargetPlayer) {
          const tp =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : opponent;
          const toBounce = tp.battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Artifact'));
          movePermanentsOffBattlefieldSimultaneously(state, toBounce, 'hand');
          addLog(state, `${sourceCard.name} returns ${toBounce.length} artifact(s) to ${tp.name}'s hand.`, 'action');
          break;
        }
        if (eff.selfAndTarget) {
          const toBounce: CardInstance[] = [];
          const self = findCardAnywhere(state, sourceInstanceId);
          if (self && self.zone === 'battlefield') toBounce.push(self.card);
          if (primaryTargetId) {
            const tgt = findCardAnywhere(state, primaryTargetId);
            if (tgt && tgt.zone === 'battlefield' && tgt.card.instanceId !== sourceInstanceId) {
              toBounce.push(tgt.card);
            }
          }
          movePermanentsOffBattlefieldSimultaneously(state, toBounce, 'hand');
          addLog(state, `${sourceCard.name} returns ${toBounce.map((c) => c.card.name).join(' and ')} to owners' hands.`, 'action');
          break;
        }
        if (eff.targetSelf) {
          const self = findCardAnywhere(state, sourceInstanceId);
          if (self && self.zone === 'battlefield') {
            addLog(state, `${self.card.card.name} returns to owner's hand.`, 'action');
            movePermanentOffBattlefield(state, self.card, 'hand');
          }
          break;
        }
        if (eff.ownCreature || eff.ownPermanent) {
          const cand = controller.battlefield.find(
            (p) => !p.phasedOut && (!eff.ownCreature || isPermanentCreature(p))
          );
          if (cand) {
            addLog(state, `${controller.name} returns ${cand.card.name} to hand.`, 'action');
            movePermanentOffBattlefield(state, cand, 'hand');
          }
          break;
        }
        if (eff.ownCreatureOfPlayer || eff.ownPermanentOfPlayer) {
          const tp =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : state.players[state.activePlayerId];
          const cand = tp.battlefield.find(
            (p) => !p.phasedOut && (!eff.ownCreatureOfPlayer || isPermanentCreature(p))
          );
          if (cand) {
            addLog(state, `${tp.name} returns ${cand.card.name} to hand.`, 'action');
            movePermanentOffBattlefield(state, cand, 'hand');
          }
          break;
        }
        if (eff.ownLand || eff.ownLandOfPlayer) {
          const tp =
            eff.ownLandOfPlayer && primaryTargetId === 'player_0'
              ? state.players[0]
              : eff.ownLandOfPlayer && primaryTargetId === 'player_1'
              ? state.players[1]
              : eff.ownLandOfPlayer
              ? opponent
              : controller;
          const land = tp.battlefield.find(
            (p) => !p.phasedOut && p.card.types.includes('Land')
          );
          if (land) {
            addLog(state, `${tp.name} returns ${land.card.name} to hand.`, 'action');
            movePermanentOffBattlefield(state, land, 'hand');
          }
          break;
        }
        if (eff.attachedHost) {
          const self = findCardAnywhere(state, sourceInstanceId);
          const hostId = self?.card.attachedToId;
          if (hostId) {
            const host = findCardAnywhere(state, hostId);
            if (host && host.zone === 'battlefield') {
              addLog(state, `${host.card.card.name} returned to owner's hand.`, 'action');
              movePermanentOffBattlefield(state, host.card, 'hand');
            }
          }
          break;
        }
        if (eff.attachedAuras && primaryTargetId) {
          let bounced = 0;
          for (const p of state.players) {
            for (const att of [...p.battlefield]) {
              if (att.attachedToId === primaryTargetId && att.card.subtypes?.includes('Aura')) {
                movePermanentOffBattlefield(state, att, 'hand');
                bounced++;
              }
            }
          }
          addLog(state, `Returned ${bounced} attached Aura(s) to owners' hands.`, 'action');
          break;
        }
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
        const targetStackIdx = primaryTargetId
          ? state.stack.findIndex((s) => s.stackId === primaryTargetId)
          : eff.targetSelfTrigger && state.stack.length > 0
          ? state.stack.length - 1
          : -1;
        if (targetStackIdx >= 0) {
          const targetItem = state.stack[targetStackIdx];
          const spellController = state.players[targetItem.controllerId];
          if (
            spellController.spellsCantBeCounteredUntilTurn !== undefined &&
            state.turnNumber <= spellController.spellsCantBeCounteredUntilTurn
          ) {
            addLog(state, `${targetItem.title} can't be countered this turn!`, 'info');
            break;
          }
          const countered = state.stack.splice(targetStackIdx, 1)[0];
          if (countered.spellInstance && !countered.spellInstance.isToken) {
            const isPermanentSpell = countered.spellInstance.card.types.some((t) =>
              ['Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle'].includes(t)
            );
            if (eff.stealIfPermanent && isPermanentSpell) {
              resetCardForZoneChange(state, countered.spellInstance, 'battlefield', {
                preserveController: true,
              });
              countered.spellInstance.controllerId = controllerId;
              enterBattlefield(state, countered.spellInstance);
              addLog(
                state,
                `${sourceCard.name} counters ${countered.title} and puts it onto the battlefield under ${controller.name}'s control!`,
                'action'
              );
              break;
            } else if (eff.exileInstead) {
              const owner = state.players[countered.spellInstance.ownerId];
              resetCardForZoneChange(state, countered.spellInstance, 'exile');
              owner.exile.push(countered.spellInstance);
            } else {
              finishSpellToPostStackZone(state, countered.spellInstance);
            }
          }
          addLog(
            state,
            `${sourceCard.name} counters ${countered.title}${eff.exileInstead ? ' and exiles it' : ''}!`,
            'action'
          );
        }
        break;
      }
      case 'PUMP_PT': {
        const pVal = resolveQuantity(eff.power, { ...qtyCtx, sourceInstanceId });
        const tVal = resolveQuantity(eff.toughness, { ...qtyCtx, sourceInstanceId });
        const applyPump = (perm: CardInstance) => {
          perm.tempPowerMod += pVal;
          perm.tempToughnessMod += tVal;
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
              `${self.card.card.name} gets ${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal} until end of turn.`,
              'action'
            );
          }
        } else if (
          eff.scope === 'attacking_creatures' ||
          eff.scope === 'other_attacking_creatures'
        ) {
          for (const atkId of state.combat.attackers) {
            if (eff.scope === 'other_attacking_creatures' && atkId === sourceInstanceId) {
              continue;
            }
            const loc = findCardAnywhere(state, atkId);
            if (loc && loc.zone === 'battlefield') {
              applyPump(loc.card);
            }
          }
          addLog(
            state,
            `Attacking creatures gain ${eff.keywords?.join(', ') || `${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal}`} until end of turn.`,
            'action'
          );
        } else if (eff.scope === 'blocking_creatures') {
          const blockerIds = new Set<string>(
            Object.values(state.combat.blockers).flat()
          );
          for (const bId of blockerIds) {
            const loc = findCardAnywhere(state, bId);
            if (loc && loc.zone === 'battlefield') applyPump(loc.card);
          }
          addLog(
            state,
            `Blocking creatures get ${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal} until end of turn.`,
            'action'
          );
        } else if (
          eff.scope === 'own_creatures' ||
          eff.scope === 'other_own_creatures' ||
          eff.scope === 'own_creature_tokens'
        ) {
          const subLower = eff.subtypeFilter?.toLowerCase();
          for (const perm of controller.battlefield) {
            if (!isPermanentCreature(perm)) continue;
            if (eff.scope === 'other_own_creatures' && perm.instanceId === sourceInstanceId) continue;
            if (eff.scope === 'own_creature_tokens' && !perm.isToken) continue;
            if (
              subLower &&
              !cardHasSubtype(perm.card, eff.subtypeFilter!)
            ) {
              continue;
            }
            applyPump(perm);
          }
          addLog(
            state,
            `${controller.name}'s ${eff.scope === 'own_creature_tokens' ? 'creature tokens' : `${eff.subtypeFilter ? `${eff.subtypeFilter} ` : ''}creatures`} get ${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal} until end of turn.`,
            'action'
          );
        } else if (eff.scope === 'all_creatures' || eff.scope === 'opponent_creatures') {
          const players = eff.scope === 'all_creatures' ? state.players : [opponent];
          let affected = 0;
          for (const pl of players) {
            for (const perm of pl.battlefield) {
              if (!perm.phasedOut && isPermanentCreature(perm)) {
                applyPump(perm);
                affected++;
              }
            }
          }
          addLog(
            state,
            `${affected} creature(s) get ${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal}${eff.keywords?.length ? ` (${eff.keywords.join(', ')})` : ''} until end of turn.`,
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
              `${found.card.card.name} gets ${pVal >= 0 ? '+' : ''}${pVal}/${tVal >= 0 ? '+' : ''}${tVal}${eff.keywords?.length ? ` (${eff.keywords.join(', ')})` : ''} until end of turn.`,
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
        } else if (
          eff.scope === 'own_creatures' ||
          eff.scope === 'other_own_creatures' ||
          eff.scope === 'own_creatures_or_vehicles' ||
          eff.scope === 'all_creatures'
        ) {
          const pools = eff.scope === 'all_creatures' ? state.players : [controller];
          let affected = 0;
          for (const pl of pools) {
            for (const perm of pl.battlefield) {
              if (perm.phasedOut) continue;
              if (eff.scope === 'other_own_creatures' && perm.instanceId === sourceInstanceId) {
                continue;
              }
              const isVeh = cardHasSubtype(perm.card, 'Vehicle');
              const isCr = isPermanentCreature(perm) || perm.isFaceDown;
              if (eff.scope === 'own_creatures_or_vehicles') {
                if (!isCr && !isVeh) continue;
              } else if (!isCr) {
                continue;
              }
              if (eff.keywordFilter && !hasKeyword(perm, state, eff.keywordFilter)) {
                continue;
              }
              if (eff.colorFilter && !getEffectiveColors(perm.card).includes(eff.colorFilter)) {
                continue;
              }
              if (eff.subtypeFilter && !cardHasSubtype(perm.card, eff.subtypeFilter)) {
                continue;
              }
              addCounterToRecord(perm.counters, normType, count);
              affected++;
            }
          }
          if (affected > 0) {
            addLog(
              state,
              `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on ${affected} permanent${affected > 1 ? 's' : ''}${
                eff.keywordFilter ? ` with ${eff.keywordFilter}` : ''
              }.`,
              'action'
            );
          }
        } else if (eff.scope === 'all_other_creatures') {
          let affected = 0;
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (perm.phasedOut || perm.instanceId === sourceInstanceId || !isPermanentCreature(perm)) continue;
              addCounterToRecord(perm.counters, normType, count);
              affected++;
            }
          }
          if (affected > 0) {
            addLog(state, `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on ${affected} other creature(s).`, 'action');
          }
        } else if (eff.scope === 'each_player_creature') {
          for (const pl of state.players) {
            const cr = pl.battlefield.find((p) => !p.phasedOut && isPermanentCreature(p));
            if (cr) applyCounter(cr);
          }
        } else if (eff.scope === 'opponent_creatures') {
          let affected = 0;
          for (const perm of opponent.battlefield) {
            if (perm.phasedOut || !isPermanentCreature(perm)) continue;
            addCounterToRecord(perm.counters, normType, count);
            affected++;
          }
          if (affected > 0) {
            addLog(
              state,
              `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on ${affected} opposing creature${affected > 1 ? 's' : ''}.`,
              'action'
            );
          }
        } else if (eff.scope === 'exiled_card') {
          const exiledCard =
            [...opponent.exile, ...controller.exile]
              .reverse()
              .find((c) => c.exiledByInstanceId === sourceInstanceId) ??
            opponent.exile[opponent.exile.length - 1] ??
            controller.exile[controller.exile.length - 1];
          if (exiledCard) {
            addCounterToRecord(exiledCard.counters, normType, count);
            if (eff.grantSuspend) exiledCard.suspended = true;
            addLog(
              state,
              `Put ${count} ${normType} counter${count > 1 ? 's' : ''} on exiled ${exiledCard.card.name}${eff.grantSuspend ? ' (gains suspend)' : ''}.`,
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
        const removeFromPerm = (perm: CardInstance, rawCount: number): number => {
          const effCount = eff.allCounters ? getTotalCounterCount(perm.counters) : rawCount;
          if (effCount <= 0) return 0;
          const removedEntries = removeCountersFromRecord(
            perm.counters,
            effCount,
            eff.counterType
          );
          return removedEntries.reduce((s, r) => s + r.removed, 0);
        };
        if (eff.scope === 'all_permanents') {
          const count = eff.allCounters ? 9999 : resolveQuantity(eff.count, qtyCtx);
          let totalRemoved = 0;
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (perm.phasedOut) continue;
              totalRemoved += removeFromPerm(perm, count);
            }
          }
          state.lastEffectAmount = totalRemoved;
          if (totalRemoved > 0) {
            addLog(
              state,
              `${sourceCard.name} removes ${totalRemoved} ${eff.counterType ? `${eff.counterType} ` : ''}counter(s) from all permanents.`,
              'action'
            );
          }
          break;
        }
        const count = eff.allCounters ? 9999 : resolveQuantity(eff.count, qtyCtx);
        if (count <= 0) break;
        const targetId = eff.scope === 'self' ? sourceInstanceId : primaryTargetId;
        if (!targetId) break;
        const found = findCardAnywhere(state, targetId);
        if (found && found.zone === 'battlefield') {
          const effCount = eff.allCounters
            ? getTotalCounterCount(found.card.counters)
            : count;
          const removedEntries = removeCountersFromRecord(
            found.card.counters,
            effCount,
            eff.counterType
          );
          const totalRemoved = removedEntries.reduce((s, r) => s + r.removed, 0);
          state.lastEffectAmount = totalRemoved;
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
        const src =
          eff.fromScope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        const dst =
          eff.fromScope === 'target'
            ? (() => {
                const alt = controller.battlefield.find(
                  (p) => !p.phasedOut && isPermanentCreature(p) && p.instanceId !== src?.card.instanceId
                );
                return alt ? { card: alt, zone: 'battlefield' as const, player: controller } : null;
              })()
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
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
      case 'MOVE_COUNTERS': {
        const src =
          eff.fromScope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        if (!src || src.zone !== 'battlefield') break;
        const normType = normalizeCounterType(eff.counterType);
        const avail = getCounterCount(src.card.counters, normType);
        const toMove = Math.min(avail, resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId }));
        if (toMove <= 0) break;
        const dst =
          eff.fromScope === 'target' || eff.toScope === 'other_creatures'
            ? controller.battlefield.find(
                (p) => !p.phasedOut && p.instanceId !== src.card.instanceId && isPermanentCreature(p)
              )
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)?.card
            : undefined;
        if (dst && dst.zone === 'battlefield') {
          removeCountersFromRecord(src.card.counters, toMove, normType);
          addCounterToRecord(dst.counters, normType, toMove);
          addLog(
            state,
            `Moved ${toMove} ${normType} counter(s) from ${src.card.card.name} to ${dst.card.name}.`,
            'action'
          );
        }
        break;
      }
      case 'OZOLITH_STORE_DEPARTING_COUNTERS':
      case 'BROODMOTH_RETURN_WITH_FLYING': {
        // Handled directly inside movePermanentsOffBattlefieldSimultaneously using pre-departure LKI snapshot
        break;
      }
      case 'CREATE_TOKEN': {
        const count = resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId });
        if (count <= 0) break;
        const tokPower = resolveQuantity(eff.power, { ...qtyCtx, sourceInstanceId });
        const tokToughness = resolveQuantity(eff.toughness, { ...qtyCtx, sourceInstanceId });
        const recipientId: 0 | 1 =
          eff.recipient === 'target_controller'
            ? targetControllerId
            : eff.recipient === 'target_player' &&
              (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ? primaryTargetId === 'player_0'
              ? 0
              : 1
            : controllerId;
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
            power: eff.types.includes('Creature') ? String(tokPower) : undefined,
            toughness: eff.types.includes('Creature')
              ? String(tokToughness)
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
          if (eff.entersTapped) inst.tapped = true;
          if (eff.entersAttacking && state.activePlayerId === recipientId) {
            inst.tapped = true;
            inst.summoningSick = false;
            if (!state.combat.attackers.includes(inst.instanceId)) {
              state.combat.attackers.push(inst.instanceId);
            }
          }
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

        if (eff.type === 'SEARCH_LIBRARY' && eff.fromOutsideGame) {
          const sbMatches = (controller.sideboard ?? []).filter((c) =>
            matchesLibraryFilter(c.card, normalizedFilter)
          );
          if (sbMatches.length > 0) {
            const chosen = sbMatches[0];
            controller.sideboard = controller.sideboard.filter(
              (c) => c.instanceId !== chosen.instanceId
            );
            chosen.zone = 'hand';
            chosen.revealedToAll = true;
            controller.hand.push(chosen);
            addLog(
              state,
              `${controller.name} brings ${chosen.card.name} from outside the game (sideboard) into hand.`,
              'action'
            );
          } else {
            addLog(
              state,
              `${controller.name} searches outside the game (no matching ${normalizedFilter.label} in sideboard).`,
              'info'
            );
          }
          break;
        }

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
        if (eff.scope === 'all_owners') {
          let restored = 0;
          for (const pl of state.players) {
            for (const perm of [...pl.battlefield]) {
              if (!perm.phasedOut && isPermanentCreature(perm) && perm.ownerId !== perm.controllerId) {
                transferPermanentControl(state, perm, perm.ownerId, false);
                restored++;
              }
            }
          }
          addLog(state, `${sourceCard.name}: Each player regains control of ${restored} creature(s) they own.`, 'action');
          break;
        }
        if (eff.scope === 'all_subtype' && eff.subtype) {
          let stolen = 0;
          for (const p of state.players) {
            if (p.id === controllerId) continue;
            for (const perm of [...p.battlefield]) {
              if (!perm.phasedOut && cardHasSubtype(perm.card, eff.subtype)) {
                transferPermanentControl(state, perm, controllerId, eff.untilEndOfTurn);
                stolen++;
              }
            }
          }
          addLog(
            state,
            `${controller.name} gains control of ${stolen} ${eff.subtype}(s).`,
            'action'
          );
          break;
        }
        if (!primaryTargetId) break;
        const found = findCardAnywhere(state, primaryTargetId);
        if (found && found.zone === 'battlefield') {
          if (eff.exchange) {
            const oppId: 0 | 1 = found.card.controllerId;
            const givePerm = controller.battlefield.find(
              (p) => !p.phasedOut && p.instanceId !== found.card.instanceId
            );
            transferPermanentControl(state, found.card, controllerId, eff.untilEndOfTurn);
            if (givePerm && oppId !== controllerId) {
              transferPermanentControl(state, givePerm, oppId, eff.untilEndOfTurn);
            }
            addLog(
              state,
              `${controller.name} exchanges control of ${givePerm?.card.name ?? 'a permanent'} and ${found.card.card.name}.`,
              'action'
            );
          } else {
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
        }
        break;
      }
      case 'SCRY': {
        const scryCount = resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId });
        if (scryCount <= 0) break;
        const scryPlayer =
          eff.scope === 'target_player' &&
          (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ? state.players[primaryTargetId === 'player_0' ? 0 : 1]
            : controller;
        const topCards = scryPlayer.library.slice(0, scryCount);
        if (topCards.length === 0) break;
        if (scryPlayer.isAi) {
          const landsInPlay = scryPlayer.battlefield.filter((c) =>
            c.card.types.includes('Land')
          ).length;
          const keep: CardInstance[] = [];
          const bottom: CardInstance[] = [];
          for (const c of topCards) {
            const isLand = c.card.types.includes('Land');
            if (landsInPlay >= 5 && isLand) bottom.push(c);
            else keep.push(c);
          }
          scryPlayer.library.splice(0, topCards.length, ...keep);
          scryPlayer.library.push(...bottom);
          addLog(state, `${scryPlayer.name} scries ${topCards.length}.`, 'info');
        } else {
          state.pendingChoice = {
            kind: 'scry',
            playerId: scryPlayer.id,
            count: topCards.length,
            cardIds: topCards.map((c) => c.instanceId),
            prompt: `Scry ${topCards.length}: Choose cards to put on the bottom of your library`,
          };
        }
        break;
      }
      case 'MILL': {
        const targetPlayer =
          eff.scope === 'opponent'
            ? opponent
            : eff.scope === 'target_player' &&
              (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ? state.players[primaryTargetId === 'player_0' ? 0 : 1]
            : controller;
        const millCount = resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId });
        const milled = targetPlayer.library.splice(0, millCount);
        for (const m of milled) {
          m.zone = 'graveyard';
          targetPlayer.graveyard.push(m);
        }
        state.lastEffectAmount = milled.length;
        addLog(
          state,
          `${targetPlayer.name} mills ${milled.length} card(s).`,
          'action'
        );
        break;
      }
      case 'DISCARD': {
        const discardCount = resolveQuantity(eff.count, qtyCtx);
        if (discardCount <= 0) break;
        const targetPlayers: PlayerState[] =
          eff.scope === 'each_player'
            ? [controller, opponent]
            : eff.scope === 'opponent'
            ? [opponent]
            : eff.scope === 'target_player' &&
              (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ? [state.players[primaryTargetId === 'player_0' ? 0 : 1]]
            : [controller];

        let totalDiscarded = 0;
        for (const targetPlayer of targetPlayers) {
          if (targetPlayer.hand.length === 0) continue;

          if (eff.random) {
            const count = Math.min(discardCount, targetPlayer.hand.length);
            const discardedNames: string[] = [];
            for (let i = 0; i < count; i++) {
              const rIdx = Math.floor(Math.random() * targetPlayer.hand.length);
              const [d] = targetPlayer.hand.splice(rIdx, 1);
              d.zone = 'graveyard';
              targetPlayer.graveyard.push(d);
              discardedNames.push(d.card.name);
            }
            totalDiscarded += count;
            addLog(
              state,
              `${targetPlayer.name} discards at random: ${discardedNames.join(', ')}.`,
              'action'
            );
            continue;
          }

          if (
            targetPlayer.isAi ||
            targetPlayer.hand.length <= discardCount ||
            eff.scope === 'each_player'
          ) {
            const discarded = targetPlayer.hand.splice(0, discardCount);
            for (const d of discarded) {
              d.zone = 'graveyard';
              targetPlayer.graveyard.push(d);
            }
            totalDiscarded += discarded.length;
            addLog(
              state,
              `${targetPlayer.name} discards ${discarded.length} card(s).`,
              'action'
            );
          } else {
            state.pendingChoice = {
              kind: 'discard',
              playerId: targetPlayer.id,
              count: discardCount,
              cardIds: targetPlayer.hand.map((c) => c.instanceId),
              prompt: `Discard ${discardCount} card${discardCount > 1 ? 's' : ''} from your hand`,
            };
          }
        }
        state.lastEffectAmount = totalDiscarded;
        break;
      }
      case 'CREATE_TOKEN_COPY': {
        const count = resolveQuantity(eff.count, qtyCtx);
        if (count <= 0) break;
        const sourceToCopy =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        if (!sourceToCopy || sourceToCopy.zone !== 'battlefield') break;
        const orig = sourceToCopy.card;
        for (let i = 0; i < count; i++) {
          const clonedCard: AtomicCard = {
            ...orig.card,
            types: [...orig.card.types],
            subtypes: orig.card.subtypes ? [...orig.card.subtypes] : [],
            supertypes: orig.card.supertypes ? [...orig.card.supertypes] : [],
            colors: [...(orig.card.colors ?? [])],
            colorIdentity: [...(orig.card.colorIdentity ?? [])],
          };
          const tokenInst: CardInstance = {
            instanceId: `tok_copy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            ownerId: controllerId,
            controllerId,
            card: clonedCard,
            parsedAbilities: orig.parsedAbilities.map((a) => ({ ...a })),
            zone: 'battlefield',
            tapped: false,
            summoningSick: clonedCard.types.includes('Creature'),
            damageMarked: 0,
            deathtouchDamageReceived: false,
            tempPowerMod: 0,
            tempToughnessMod: 0,
            tempKeywords: eff.grantHaste ? ['Haste'] : [],
            counters: {},
            loyaltyUsedThisTurn: false,
            isToken: true,
          };
          controller.battlefield.push(tokenInst);
          enterBattlefield(state, tokenInst);
        }
        addLog(
          state,
          `${controller.name} creates ${count} token cop${count > 1 ? 'ies' : 'y'} of ${orig.card.name}${eff.grantHaste ? ' with Haste' : ''}.`,
          'action'
        );
        break;
      }
      case 'PREVENT_DAMAGE': {
        const amt = eff.amount ? resolveQuantity(eff.amount, qtyCtx) : undefined;
        if (eff.scope === 'target' && primaryTargetId) {
          const found = findCardAnywhere(state, primaryTargetId);
          if (found && found.zone === 'battlefield') {
            found.card.damageMarked = Math.max(
              0,
              found.card.damageMarked - (amt ?? found.card.damageMarked)
            );
          }
        }
        addLog(
          state,
          `${sourceCard.name}: Prevents ${amt !== undefined ? `the next ${amt}` : 'all'} ${eff.combatOnly ? 'combat ' : ''}damage this turn.`,
          'info'
        );
        break;
      }
      case 'UNTAP_PERMANENTS': {
        if (eff.scope === 'self') {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'battlefield') {
            selfLoc.card.tapped = false;
            addLog(state, `${selfLoc.card.card.name} untaps.`, 'action');
          }
        } else if (eff.scope === 'target_lands' || eff.scope === 'target_permanents') {
          const limit = resolveQuantity(eff.count ?? 2, { ...qtyCtx, sourceInstanceId });
          let count = 0;
          for (const perm of controller.battlefield) {
            if (count >= limit) break;
            if (perm.phasedOut || !perm.tapped) continue;
            if (eff.scope === 'target_lands' && !perm.card.types.includes('Land')) continue;
            perm.tapped = false;
            count++;
          }
          addLog(state, `${sourceCard.name} untaps ${count} permanent(s).`, 'action');
        } else if (eff.scope === 'all_tapped_creatures') {
          let count = 0;
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (!perm.phasedOut && isPermanentCreature(perm) && perm.tapped) {
                perm.tapped = false;
                count++;
              }
            }
          }
          addLog(state, `${sourceCard.name} untaps ${count} tapped creature(s).`, 'action');
        } else if (eff.scope === 'own_creatures') {
          let count = 0;
          for (const perm of controller.battlefield) {
            if (!perm.phasedOut && isPermanentCreature(perm) && perm.tapped) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} creature(s).`, 'action');
        } else if (eff.scope === 'all_subtype' && eff.subtype) {
          let count = 0;
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (perm.phasedOut || !perm.tapped) continue;
              const kw = getEffectiveStats(perm, state).keywords;
              if (
                cardHasSubtype(perm.card, eff.subtype, kw) ||
                perm.card.types.some(
                  (t) => t.toLowerCase() === eff.subtype!.toLowerCase()
                )
              ) {
                perm.tapped = false;
                count++;
              }
            }
          }
          addLog(
            state,
            `${sourceCard.name} untaps ${count} ${eff.subtype}(s).`,
            'action'
          );
        } else if (eff.scope === 'other_own_creatures') {
          let count = 0;
          for (const perm of controller.battlefield) {
            if (
              !perm.phasedOut &&
              perm.instanceId !== sourceInstanceId &&
              isPermanentCreature(perm) &&
              perm.tapped
            ) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} other creature(s).`, 'action');
        } else if (eff.scope === 'own_lands') {
          let count = 0;
          for (const perm of controller.battlefield) {
            if (!perm.phasedOut && perm.card.types.includes('Land') && perm.tapped) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} land(s).`, 'action');
        } else if (eff.scope === 'own_nonland_permanents') {
          let count = 0;
          for (const perm of controller.battlefield) {
            if (!perm.phasedOut && !perm.card.types.includes('Land') && perm.tapped) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} nonland permanent(s).`, 'action');
        } else if (eff.scope === 'up_to_lands') {
          const limit = resolveQuantity(eff.count ?? 2, { ...qtyCtx, sourceInstanceId });
          let count = 0;
          for (const perm of controller.battlefield) {
            if (count >= limit) break;
            if (!perm.phasedOut && perm.card.types.includes('Land') && perm.tapped) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} land(s).`, 'action');
        } else if (eff.scope === 'target_permanent' && primaryTargetId) {
          const loc = findCardAnywhere(state, primaryTargetId);
          if (loc && loc.zone === 'battlefield') {
            loc.card.tapped = false;
            addLog(state, `${loc.card.card.name} untaps.`, 'action');
          }
        } else if (eff.scope === 'target_player_basic_lands') {
          const tp =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : controller;
          let count = 0;
          for (const perm of tp.battlefield) {
            if (!perm.phasedOut && perm.tapped && perm.card.supertypes?.includes('Basic') && perm.card.types.includes('Land')) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${tp.name} untaps ${count} basic land(s).`, 'action');
        } else if (eff.scope === 'attacking' || eff.scope === 'attacked_this_turn') {
          let count = 0;
          const attackerIds = new Set(state.combat.attackers);
          for (const perm of controller.battlefield) {
            if (perm.phasedOut || !isPermanentCreature(perm) || !perm.tapped) continue;
            if (
              attackerIds.has(perm.instanceId) ||
              (eff.scope === 'attacked_this_turn' && perm.tapped)
            ) {
              perm.tapped = false;
              count++;
            }
          }
          addLog(state, `${controller.name} untaps ${count} attacking creature(s).`, 'action');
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
      case 'SURVEIL': {
        const count = Math.min(eff.count, controller.library.length);
        if (count <= 0) break;
        if (controller.isAi) {
          const topSlice = controller.library.splice(0, count);
          const keepTop: CardInstance[] = [];
          const toGy: CardInstance[] = [];
          for (const c of topSlice) {
            const landCount = controller.battlefield.filter((b) =>
              b.card.types.includes('Land')
            ).length;
            if (c.card.types.includes('Land') && landCount >= 5) {
              toGy.push(c);
            } else {
              keepTop.push(c);
            }
          }
          controller.library.unshift(...keepTop);
          for (const g of toGy) {
            resetCardForZoneChange(state, g, 'graveyard');
            controller.graveyard.push(g);
          }
          addLog(
            state,
            `${controller.name} surveils ${count} (${keepTop.length} top, ${toGy.length} graveyard).`,
            'action'
          );
        } else {
          const topCards = controller.library.slice(0, count);
          state.pendingChoice = {
            kind: 'surveil',
            playerId: controllerId,
            count,
            cardIds: topCards.map((c) => c.instanceId),
            sourceName: sourceCard.name,
            prompt: `Surveil ${count} (${sourceCard.name}): Choose any cards to put into your graveyard.`,
          };
        }
        break;
      }
      case 'INVESTIGATE': {
        for (let i = 0; i < eff.count; i++) {
          const clue = makeTokenInstance(state, controllerId, {
            name: 'Clue',
            types: ['Artifact'],
            subtypes: ['Clue'],
            text: '{2}, Sacrifice this artifact: Draw a card.',
          });
          enterBattlefield(state, clue);
        }
        addLog(
          state,
          `${controller.name} investigates (creates ${eff.count} Clue token${eff.count > 1 ? 's' : ''}).`,
          'action'
        );
        break;
      }
      case 'CREATE_FOOD': {
        for (let i = 0; i < eff.count; i++) {
          const food = makeTokenInstance(state, controllerId, {
            name: 'Food',
            types: ['Artifact'],
            subtypes: ['Food'],
            text: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
          });
          enterBattlefield(state, food);
        }
        addLog(
          state,
          `${controller.name} creates ${eff.count} Food token${eff.count > 1 ? 's' : ''}.`,
          'action'
        );
        break;
      }
      case 'CREATE_BLOOD': {
        for (let i = 0; i < eff.count; i++) {
          const blood = makeTokenInstance(state, controllerId, {
            name: 'Blood',
            types: ['Artifact'],
            subtypes: ['Blood'],
            text: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.',
          });
          enterBattlefield(state, blood);
        }
        addLog(
          state,
          `${controller.name} creates ${eff.count} Blood token${eff.count > 1 ? 's' : ''}.`,
          'action'
        );
        break;
      }
      case 'CREATE_MAP': {
        for (let i = 0; i < eff.count; i++) {
          const mapTok = makeTokenInstance(state, controllerId, {
            name: 'Map',
            types: ['Artifact'],
            subtypes: ['Map'],
            text: '{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.',
          });
          enterBattlefield(state, mapTok);
        }
        addLog(
          state,
          `${controller.name} creates ${eff.count} Map token${eff.count > 1 ? 's' : ''}.`,
          'action'
        );
        break;
      }
      case 'EXPLORE': {
        const targetLoc =
          eff.scope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        const explorer =
          targetLoc && targetLoc.zone === 'battlefield' ? targetLoc.card : null;
        if (!explorer || controller.library.length === 0) break;
        const top = controller.library[0];
        if (top.card.types.includes('Land')) {
          controller.library.shift();
          top.zone = 'hand';
          top.revealedToAll = true;
          controller.hand.push(top);
          recordRevealEvent(
            state,
            controllerId,
            `${explorer.card.name} (Explore)`,
            `${controller.name} revealed ${top.card.name} (Land) and put it into hand.`,
            [{ instanceId: top.instanceId, card: top.card, outcome: 'hand' }]
          );
          addLog(
            state,
            `${explorer.card.name} explores: reveals ${top.card.name} and puts it into hand.`,
            'action'
          );
        } else {
          addCounterToRecord(explorer.counters, '+1/+1', 1);
          top.revealedToAll = true;
          recordRevealEvent(
            state,
            controllerId,
            `${explorer.card.name} (Explore)`,
            `${controller.name} revealed ${top.card.name} (nonland); ${explorer.card.name} gets a +1/+1 counter.`,
            [{ instanceId: top.instanceId, card: top.card, outcome: 'top_of_library' }]
          );
          addLog(
            state,
            `${explorer.card.name} explores: reveals ${top.card.name}, gets a +1/+1 counter.`,
            'action'
          );
        }
        break;
      }
      case 'CONNIVE': {
        const targetLoc =
          eff.scope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        const conniver =
          targetLoc && targetLoc.zone === 'battlefield' ? targetLoc.card : null;
        drawCardsForPlayer(state, controllerId, eff.count);
        let nonlandDiscarded = 0;
        for (let i = 0; i < eff.count && controller.hand.length > 0; i++) {
          const disc = selectAiCardsToBottomOrDiscard(controller.hand, 1)[0];
          if (!disc) break;
          controller.hand = controller.hand.filter((c) => c.instanceId !== disc.instanceId);
          if (!disc.card.types.includes('Land')) nonlandDiscarded++;
          resetCardForZoneChange(state, disc, 'graveyard');
          state.players[disc.ownerId].graveyard.push(disc);
        }
        if (conniver && nonlandDiscarded > 0) {
          addCounterToRecord(conniver.counters, '+1/+1', nonlandDiscarded);
        }
        addLog(
          state,
          `${conniver?.card.name ?? sourceCard.name} connives ${eff.count} (+${nonlandDiscarded}/+${nonlandDiscarded}).`,
          'action'
        );
        break;
      }
      case 'AMASS': {
        const armyType = eff.subtype || 'Zombie';
        let army = controller.battlefield.find(
          (p) =>
            !p.phasedOut &&
            isPermanentCreature(p) &&
            cardHasSubtype(p.card, 'Army', getEffectiveStats(p, state).keywords)
        );
        if (!army) {
          army = makeTokenInstance(state, controllerId, {
            name: `${armyType} Army`,
            power: 0,
            toughness: 0,
            colors: ['B'],
            types: ['Creature'],
            subtypes: [armyType, 'Army'],
          });
          addCounterToRecord(army.counters, '+1/+1', eff.count);
          enterBattlefield(state, army);
        } else {
          if (!army.card.subtypes?.includes(armyType)) {
            army.card = {
              ...army.card,
              subtypes: [...(army.card.subtypes ?? []), armyType],
            };
          }
          addCounterToRecord(army.counters, '+1/+1', eff.count);
        }
        addLog(
          state,
          `${controller.name} amasses ${armyType}s ${eff.count} (${army.card.name} gets ${eff.count} +1/+1 counter(s)).`,
          'action'
        );
        break;
      }
      case 'DISCOVER': {
        const maxMv = eff.value;
        const exiled: CardInstance[] = [];
        let hit: CardInstance | null = null;
        while (controller.library.length > 0) {
          const top = controller.library.shift()!;
          exiled.push(top);
          const mv = top.card.manaValue ?? parseManaCost(top.card.manaCost).cmc;
          if (!top.card.types.includes('Land') && mv <= maxMv) {
            hit = top;
            break;
          }
        }
        const rest = exiled.filter((c) => c.instanceId !== hit?.instanceId);
        if (rest.length > 0) {
          shuffleInPlace(rest);
          for (const r of rest) {
            r.zone = 'library';
            controller.library.push(r);
          }
        }
        if (hit) {
          recordRevealEvent(
            state,
            controllerId,
            `${sourceCard.name} (Discover ${maxMv})`,
            `${controller.name} discovered ${hit.card.name} (MV ${hit.card.manaValue ?? 0}).`,
            [{ instanceId: hit.instanceId, card: hit.card, outcome: 'exile' }]
          );
          hit.zone = 'exile';
          controller.exile.push(hit);
          if (controller.isAi) {
            // Cast free immediately
            controller.exile = controller.exile.filter((c) => c.instanceId !== hit!.instanceId);
            const spAb = hit.parsedAbilities.find((a) => a.kind === 'spell_effect');
            const autoTargets = spAb?.targets
              ? selectAutoTargetsForTrigger(state, controllerId, hit, spAb, spAb.targets).chosen
              : [];
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: hit.instanceId,
              controllerId,
              title: `${hit.card.name} (Discovered)`,
              card: hit.card,
              kind: 'spell',
              spellInstance: hit,
              effects: spAb?.effects ?? [],
              targetIds: autoTargets,
              targetRequirements: spAb?.targets ?? [],
            });
            addLog(state, `${controller.name} casts discovered ${hit.card.name} without paying its mana cost!`, 'action');
          } else {
            state.pendingChoice = {
              kind: 'discover_choice',
              playerId: controllerId,
              count: 1,
              cardIds: [hit.instanceId],
              discoverExiledIds: [hit.instanceId],
              sourceName: sourceCard.name,
              optionLabels: [`Cast ${hit.card.name} without paying its mana cost`, `Put ${hit.card.name} into your hand`],
              prompt: `Discover ${maxMv}: Cast ${hit.card.name} for free or put it into your hand?`,
            };
          }
        } else {
          addLog(state, `Discover ${maxMv} found no eligible nonland card.`, 'info');
        }
        break;
      }
      case 'CASCADE': {
        const maxMv = eff.sourceManaValue;
        const exiled: CardInstance[] = [];
        let hit: CardInstance | null = null;
        while (controller.library.length > 0) {
          const top = controller.library.shift()!;
          exiled.push(top);
          const mv = top.card.manaValue ?? parseManaCost(top.card.manaCost).cmc;
          if (!top.card.types.includes('Land') && mv < maxMv) {
            hit = top;
            break;
          }
        }
        const rest = exiled.filter((c) => c.instanceId !== hit?.instanceId);
        if (rest.length > 0) {
          shuffleInPlace(rest);
          for (const r of rest) {
            r.zone = 'library';
            controller.library.push(r);
          }
        }
        if (hit) {
          recordRevealEvent(
            state,
            controllerId,
            `${sourceCard.name} (Cascade)`,
            `${controller.name} cascaded into ${hit.card.name} (MV ${hit.card.manaValue ?? 0})!`,
            [{ instanceId: hit.instanceId, card: hit.card, outcome: 'battlefield' }]
          );
          const spAb = hit.parsedAbilities.find((a) => a.kind === 'spell_effect');
          const reqs = spAb?.targets ?? [];
          const autoTargets = reqs.length
            ? selectAutoTargetsForTrigger(state, controllerId, hit, spAb!, reqs).chosen
            : [];
          const canCastHit =
            reqs.every((r, idx) => Boolean(r.optional) || Boolean(autoTargets[idx]));
          if (canCastHit) {
            hit.zone = 'stack';
            hit.controllerId = controllerId;
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: hit.instanceId,
              controllerId,
              title: `${hit.card.name} (Cascade)`,
              card: hit.card,
              kind: 'spell',
              spellInstance: hit,
              effects: spAb?.effects ?? [],
              targetIds: autoTargets,
              targetRequirements: reqs,
            });
            addLog(
              state,
              `Cascade (${sourceCard.name}): ${controller.name} casts ${hit.card.name} without paying its mana cost!`,
              'trigger'
            );
          } else {
            hit.zone = 'library';
            controller.library.push(hit);
            addLog(
              state,
              `Cascade revealed ${hit.card.name} (no legal targets — put on bottom).`,
              'info'
            );
          }
        } else {
          addLog(state, `Cascade (${sourceCard.name}) found no card with MV < ${maxMv}.`, 'info');
        }
        break;
      }
      case 'POPULATE': {
        const tokenCreature = controller.battlefield.find(
          (p) => !p.phasedOut && p.isToken && isPermanentCreature(p)
        );
        if (tokenCreature) {
          const copy = makeCardInstance(
            state.nextUid++,
            controllerId,
            structuredClone(tokenCreature.card),
            'battlefield',
            true
          );
          enterBattlefield(state, copy);
          addLog(
            state,
            `Populate: ${controller.name} creates a token copy of ${tokenCreature.card.name}!`,
            'action'
          );
        }
        break;
      }
      case 'BOLSTER': {
        const ownCreatures = controller.battlefield.filter(
          (p) => !p.phasedOut && isPermanentCreature(p)
        );
        if (ownCreatures.length === 0) break;
        ownCreatures.sort(
          (a, b) => getEffectiveStats(a, state).toughness - getEffectiveStats(b, state).toughness
        );
        const chosen = ownCreatures[0];
        addCounterToRecord(chosen.counters, '+1/+1', eff.count);
        addLog(
          state,
          `Bolster ${eff.count}: puts ${eff.count} +1/+1 counter(s) on ${chosen.card.name}.`,
          'action'
        );
        break;
      }
      case 'SUPPORT': {
        const candidates = controller.battlefield.filter(
          (p) =>
            !p.phasedOut &&
            isPermanentCreature(p) &&
            p.instanceId !== sourceInstanceId
        );
        const picked = candidates.slice(0, eff.count);
        for (const c of picked) {
          addCounterToRecord(c.counters, '+1/+1', 1);
        }
        if (picked.length > 0) {
          addLog(
            state,
            `Support ${eff.count}: puts a +1/+1 counter on ${picked.map((c) => c.card.name).join(', ')}.`,
            'action'
          );
        }
        break;
      }
      case 'ADAPT': {
        const self = findCardAnywhere(state, sourceInstanceId);
        if (
          self &&
          self.zone === 'battlefield' &&
          getCounterCount(self.card.counters, '+1/+1') === 0
        ) {
          addCounterToRecord(self.card.counters, '+1/+1', eff.count);
          addLog(
            state,
            `${self.card.card.name} adapts ${eff.count} (+${eff.count}/+${eff.count}).`,
            'action'
          );
        }
        break;
      }
      case 'MONSTROSITY': {
        const self = findCardAnywhere(state, sourceInstanceId);
        if (self && self.zone === 'battlefield' && !self.card.isMonstrous) {
          const n = resolveQuantity(eff.count, qtyCtx);
          if (n > 0) addCounterToRecord(self.card.counters, '+1/+1', n);
          self.card.isMonstrous = true;
          addLog(
            state,
            `${self.card.card.name} becomes Monstrous (+${n}/+${n})!`,
            'action'
          );
        }
        break;
      }
      case 'REGENERATE': {
        const loc =
          eff.scope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        if (loc && loc.zone === 'battlefield') {
          loc.card.regeneratedThisTurn = (loc.card.regeneratedThisTurn ?? 0) + 1;
          addLog(
            state,
            `${loc.card.card.name} gains a Regeneration shield this turn.`,
            'action'
          );
        }
        break;
      }
      case 'GOAD_TARGET': {
        if (primaryTargetId) {
          const loc = findCardAnywhere(state, primaryTargetId);
          if (loc && loc.zone === 'battlefield') {
            loc.card.goadedUntilTurn = state.turnNumber + 2;
            addLog(state, `${loc.card.card.name} is Goaded until your next turn!`, 'action');
          }
        }
        break;
      }
      case 'DETAIN_TARGET': {
        if (primaryTargetId) {
          const loc = findCardAnywhere(state, primaryTargetId);
          if (loc && loc.zone === 'battlefield') {
            loc.card.detainedUntilTurn = state.turnNumber + 2;
            addLog(
              state,
              `${loc.card.card.name} is Detained until your next turn (cannot attack, block, or activate abilities).`,
              'action'
            );
          }
        }
        break;
      }
      case 'SUSPECT_TARGET': {
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc && loc.zone === 'battlefield') {
          loc.card.suspected = true;
          addLog(
            state,
            `${loc.card.card.name} becomes Suspected (gains Menace and cannot block).`,
            'action'
          );
        }
        break;
      }
      case 'MANIFEST':
      case 'CLOAK': {
        if (controller.library.length === 0) break;
        const top = controller.library.shift()!;
        top.isFaceDown = true;
        top.faceDownKind = eff.type === 'CLOAK' ? 'cloak' : 'manifest';
        if (top.card.types.includes('Creature')) {
          top.faceDownTurnUpCost = top.card.manaCost || '{0}';
        }
        enterBattlefield(state, top);
        addLog(
          state,
          `${controller.name} ${eff.type === 'CLOAK' ? 'cloaks' : 'manifests'} the top card of their library as a face-down 2/2 creature${eff.type === 'CLOAK' ? ' with Ward {2}' : ''}.`,
          'action'
        );
        break;
      }
      case 'MANIFEST_DREAD': {
        const slice = controller.library.splice(0, Math.min(2, controller.library.length));
        if (slice.length === 0) break;
        // Prefer manifesting a creature card if one of the two is a creature
        const creatureIdx = slice.findIndex((c) => c.card.types.includes('Creature'));
        const chosenIdx = creatureIdx >= 0 ? creatureIdx : 0;
        const chosen = slice.splice(chosenIdx, 1)[0];
        chosen.isFaceDown = true;
        chosen.faceDownKind = 'manifest';
        if (chosen.card.types.includes('Creature')) {
          chosen.faceDownTurnUpCost = chosen.card.manaCost || '{0}';
        }
        enterBattlefield(state, chosen);
        for (const rem of slice) {
          resetCardForZoneChange(state, rem, 'graveyard');
          controller.graveyard.push(rem);
        }
        addLog(
          state,
          `${controller.name} manifests dread (manifests 1 face-down 2/2, mills ${slice.length}).`,
          'action'
        );
        break;
      }
      case 'INCUBATE': {
        const n = resolveQuantity(eff.count, qtyCtx);
        const inc = makeTokenInstance(state, controllerId, {
          name: 'Incubator',
          power: 0,
          toughness: 0,
          types: ['Artifact'],
          subtypes: ['Incubator'],
          text: '{2}: Transform this artifact into a 0/0 Phyrexian artifact creature.',
        });
        if (n > 0) addCounterToRecord(inc.counters, '+1/+1', n);
        enterBattlefield(state, inc);
        addLog(
          state,
          `${controller.name} incubates ${n} (creates Incubator token with ${n} +1/+1 counter(s)).`,
          'action'
        );
        break;
      }
      case 'TIME_TRAVEL': {
        for (let step = 0; step < eff.count; step++) {
          for (const card of [...controller.exile]) {
            if (card.suspended && getCounterCount(card.counters, 'time') > 0) {
              removeCountersFromRecord(card.counters, 1, 'time');
            }
          }
          for (const perm of controller.battlefield) {
            if (getCounterCount(perm.counters, 'time') > 0) {
              addCounterToRecord(perm.counters, 'time', 1);
            }
          }
        }
        addLog(state, `${controller.name} time travels ${eff.count} time(s).`, 'action');
        break;
      }
      case 'EXERT_SELF': {
        const self = findCardAnywhere(state, sourceInstanceId);
        if (self && self.zone === 'battlefield') {
          self.card.exertedNoUntap = true;
          addLog(
            state,
            `${self.card.card.name} is Exerted (won't untap during your next untap step).`,
            'action'
          );
        }
        break;
      }
      case 'SACRIFICE_PERMANENT': {
        if (eff.scope === 'self') {
          const self = findCardAnywhere(state, sourceInstanceId);
          if (self && self.zone === 'battlefield') {
            addLog(state, `${self.card.card.name} is sacrificed.`, 'action');
            movePermanentOffBattlefield(state, self.card, 'graveyard');
          }
        } else if (eff.scope === 'each_player_colored_permanents') {
          const toSac: CardInstance[] = [];
          for (const pl of state.players) {
            for (const p of pl.battlefield) {
              if (!p.phasedOut && getEffectiveColors(p.card).length > 0) toSac.push(p);
            }
          }
          if (toSac.length > 0) {
            movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
          }
          addLog(state, `Each player sacrifices all colored permanents they control (${toSac.length} sacrificed).`, 'combat');
        } else if (eff.scope === 'each_player_all_creatures') {
          const toSac: CardInstance[] = [];
          for (const pl of state.players) {
            for (const p of pl.battlefield) {
              if (!p.phasedOut && isPermanentCreature(p)) toSac.push(p);
            }
          }
          if (toSac.length > 0) {
            movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
          }
          addLog(state, `Each player sacrifices all creatures they control (${toSac.length} sacrificed).`, 'combat');
        } else if (eff.scope === 'each_player_greatest_mv') {
          const toSac: CardInstance[] = [];
          for (const pl of state.players) {
            const elig = pl.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p));
            if (elig.length === 0) continue;
            const best = [...elig].sort(
              (a, b) => (b.card.manaValue ?? 0) - (a.card.manaValue ?? 0)
            )[0];
            toSac.push(best);
          }
          if (toSac.length > 0) {
            movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
            addLog(state, `Each player sacrifices their greatest mana value creature (${toSac.map((c) => c.card.name).join(', ')}).`, 'combat');
          }
        } else if (eff.scope === 'each_player_balance') {
          const p0Count = state.players[0].battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p)).length;
          const p1Count = state.players[1].battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p)).length;
          const minCount = Math.min(p0Count, p1Count);
          const toSac: CardInstance[] = [];
          for (const pl of state.players) {
            const cr = pl.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p));
            if (cr.length > minCount) {
              toSac.push(...cr.slice(0, cr.length - minCount));
            }
          }
          if (toSac.length > 0) {
            movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
            addLog(state, `Balance: players sacrifice ${toSac.length} excess creature(s).`, 'combat');
          }
        } else {
          const targetP = eff.scope === 'opponent' ? opponent : controller;
          const candidates = targetP.battlefield.filter((p) => {
            if (p.phasedOut) return false;
            if (!eff.subtype) return true;
            const kw = getEffectiveStats(p, state).keywords;
            return (
              cardHasSubtype(p.card, eff.subtype, kw) ||
              p.card.types.some((t) => t.toLowerCase() === eff.subtype!.toLowerCase())
            );
          });
          const sacCount =
            eff.scope === 'all_matching'
              ? candidates.length
              : Math.max(0, resolveQuantity(eff.count ?? 1, qtyCtx));
          const toSac = candidates.slice(0, sacCount);
          if (toSac.length > 0) {
            movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
            addLog(
              state,
              `${targetP.name} sacrifices ${toSac.map((c) => c.card.name).join(', ')}.`,
              'combat'
            );
          }
        }
        break;
      }
      case 'DOUBLE_STAT': {
        if (eff.what === 'life') {
          const tp =
            eff.scope === 'target_player'
              ? primaryTargetId === 'player_0'
                ? state.players[0]
                : primaryTargetId === 'player_1'
                ? state.players[1]
                : controller
              : eff.scope === 'target_controller'
              ? state.players[targetControllerId]
              : controller;
          const gain = Math.max(0, tp.life);
          tp.life += gain;
          addLog(state, `${tp.name} doubles their life total to ${tp.life}!`, 'action');
          if (gain > 0) enqueueBoardTriggers(state, tp.id, 'ON_GAIN_LIFE');
        } else if (eff.what === 'power') {
          const loc = primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
          if (loc && loc.zone === 'battlefield') {
            const st = getEffectiveStats(loc.card, state);
            loc.card.tempPowerMod += st.power;
            addLog(
              state,
              `${loc.card.card.name}'s power is doubled until end of turn!`,
              'action'
            );
          }
        } else if (eff.what === 'plus_counters') {
          const loc = primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
          if (loc && loc.zone === 'battlefield') {
            for (const [k, v] of Object.entries({ ...loc.card.counters })) {
              if (v > 0) addCounterToRecord(loc.card.counters, k, v);
            }
            addLog(state, `Doubled all counters on ${loc.card.card.name}!`, 'action');
          }
        }
        break;
      }
      case 'WARD_COUNTER_UNLESS_PAY': {
        const stkIdx = state.stack.findIndex((s) => s.stackId === eff.targetStackId);
        if (stkIdx < 0) break;
        const targetItem = state.stack[stkIdx];
        const payer = state.players[targetItem.controllerId];
        const canPay =
          eff.wardKind === 'mana'
            ? planManaPayment(eff.manaCost ?? '{0}', payer).playable
            : eff.wardKind === 'life'
            ? payer.life > (eff.lifeAmount ?? 0)
            : payer.hand.length >= (eff.discardCount ?? 1);

        if (payer.isAi) {
          if (canPay) {
            if (eff.wardKind === 'mana') {
              const pay = planManaPayment(eff.manaCost ?? '{0}', payer);
              for (const srcId of pay.tappedSourceIds) {
                const land = payer.battlefield.find((b) => b.instanceId === srcId);
                if (land) land.tapped = true;
              }
              payer.manaPool = pay.remainingPool;
            } else if (eff.wardKind === 'life') {
              payer.life -= eff.lifeAmount ?? 0;
            } else {
              const disc = selectAiCardsToBottomOrDiscard(
                payer.hand,
                eff.discardCount ?? 1
              );
              const discIds = new Set(disc.map((c) => c.instanceId));
              payer.hand = payer.hand.filter((c) => !discIds.has(c.instanceId));
              for (const d of disc) {
                resetCardForZoneChange(state, d, 'graveyard');
                state.players[d.ownerId].graveyard.push(d);
              }
            }
            addLog(state, `${payer.name} pays ${eff.wardCostRaw} for ${targetItem.title}.`, 'action');
          } else {
            const [countered] = state.stack.splice(stkIdx, 1);
            if (countered.spellInstance && !countered.spellInstance.isToken) {
              finishSpellToPostStackZone(state, countered.spellInstance);
            }
            addLog(
              state,
              `${sourceCard.name}'s ${eff.wardCostRaw} counters ${countered.title}!`,
              'trigger'
            );
          }
        } else {
          state.pendingChoice = {
            kind: 'ward_pay',
            playerId: payer.id,
            count: eff.discardCount ?? 1,
            cardIds:
              eff.wardKind === 'discard'
                ? payer.hand.map((c) => c.instanceId)
                : [],
            sourceName: sourceCard.name,
            wardTargetStackId: eff.targetStackId,
            wardKind: eff.wardKind,
            wardManaCost: eff.manaCost,
            wardLifeAmount: eff.lifeAmount,
            wardDiscardCount: eff.discardCount,
            prompt: `${sourceCard.name} has ${eff.wardCostRaw}. Pay the Ward cost or let ${targetItem.title} be countered?`,
          };
        }
        break;
      }
      case 'ANNIHILATOR_SACRIFICE': {
        const defP = state.players[eff.defenderId];
        const eligible = defP.battlefield.filter((p) => !p.phasedOut);
        const sacCount = Math.min(eff.count, eligible.length);
        if (sacCount <= 0) break;
        if (defP.isAi || sacCount === eligible.length) {
          const sorted = [...eligible].sort((a, b) => {
            const mvA = a.card.manaValue ?? 0;
            const mvB = b.card.manaValue ?? 0;
            return mvA - mvB;
          });
          const toSac = sorted.slice(0, sacCount);
          movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
          addLog(
            state,
            `Annihilator ${eff.count}: ${defP.name} sacrifices ${toSac.map((c) => c.card.name).join(', ')}!`,
            'combat'
          );
        } else {
          state.pendingChoice = {
            kind: 'annihilator_sacrifice',
            playerId: defP.id,
            count: sacCount,
            cardIds: eligible.map((p) => p.instanceId),
            sourceName: sourceCard.name,
            prompt: `Annihilator ${eff.count} (${sourceCard.name}): Choose ${sacCount} permanent${sacCount > 1 ? 's' : ''} to sacrifice.`,
          };
        }
        break;
      }
      case 'TAP_PERMANENTS': {
        let tappedCount = 0;
        if (eff.scope === 'attached_host') {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          const hostId = selfLoc?.card.attachedToId;
          if (hostId) {
            const hostLoc = findCardAnywhere(state, hostId);
            if (hostLoc && hostLoc.zone === 'battlefield' && !hostLoc.card.tapped) {
              hostLoc.card.tapped = true;
              tappedCount = 1;
            }
          }
        } else if (eff.scope === 'all_creatures_exclude_color') {
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (perm.phasedOut || perm.tapped || !isPermanentCreature(perm)) continue;
              if (eff.excludeColor && (perm.card.colors ?? []).includes(eff.excludeColor)) continue;
              perm.tapped = true;
              tappedCount++;
            }
          }
        } else if (eff.scope === 'target_player_lands') {
          const tp =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : opponent;
          for (const perm of tp.battlefield) {
            if (!perm.phasedOut && perm.card.types.includes('Land') && !perm.tapped) {
              perm.tapped = true;
              tappedCount++;
            }
          }
        } else if (eff.scope === 'opponent_creatures' || eff.scope === 'target_player_creatures') {
          const tp =
            eff.scope === 'target_player_creatures' && primaryTargetId === 'player_0'
              ? state.players[0]
              : eff.scope === 'target_player_creatures' && primaryTargetId === 'player_1'
              ? state.players[1]
              : opponent;
          for (const perm of tp.battlefield) {
            if (!perm.phasedOut && isPermanentCreature(perm) && !perm.tapped) {
              perm.tapped = true;
              tappedCount++;
            }
          }
        } else if (eff.scope === 'all_other_creatures') {
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (!perm.phasedOut && perm.instanceId !== sourceInstanceId && isPermanentCreature(perm) && !perm.tapped) {
                perm.tapped = true;
                tappedCount++;
              }
            }
          }
        } else if (eff.scope === 'self') {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'battlefield' && !selfLoc.card.tapped) {
            selfLoc.card.tapped = true;
            tappedCount = 1;
          }
        } else if (eff.scope === 'target_permanents') {
          const maxTap = resolveQuantity(eff.count ?? 2, { ...qtyCtx, sourceInstanceId });
          for (const perm of opponent.battlefield) {
            if (tappedCount >= maxTap) break;
            if (!perm.phasedOut && !perm.tapped) {
              perm.tapped = true;
              tappedCount++;
            }
          }
        } else if (eff.scope === 'all_untapped_creatures') {
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (!perm.phasedOut && isPermanentCreature(perm) && !perm.tapped) {
                perm.tapped = true;
                tappedCount++;
              }
            }
          }
        } else if (eff.scope === 'all_artifacts') {
          for (const p of state.players) {
            for (const perm of p.battlefield) {
              if (!perm.phasedOut && perm.card.types.includes('Artifact') && !perm.tapped) {
                perm.tapped = true;
                tappedCount++;
              }
            }
          }
        } else if (eff.scope === 'target_creatures') {
          const maxTap = resolveQuantity(eff.count ?? 1, { ...qtyCtx, sourceInstanceId });
          for (const perm of opponent.battlefield) {
            if (tappedCount >= maxTap) break;
            if (!perm.phasedOut && isPermanentCreature(perm) && !perm.tapped) {
              perm.tapped = true;
              tappedCount++;
            }
          }
        } else {
          const maxTap = eff.anyNumber
            ? controller.battlefield.length
            : resolveQuantity(eff.count ?? 1, { ...qtyCtx, sourceInstanceId });
          for (const perm of controller.battlefield) {
            if (tappedCount >= maxTap) break;
            if (perm.phasedOut || perm.tapped || !isPermanentCreature(perm)) continue;
            if (eff.scope === 'own_subtype' && eff.subtype && !cardHasSubtype(perm.card, eff.subtype)) {
              continue;
            }
            perm.tapped = true;
            tappedCount++;
          }
        }
        state.lastEffectAmount = tappedCount;
        addLog(state, `${sourceCard.name} taps ${tappedCount} permanent(s).`, 'action');
        break;
      }
      case 'TAP_OR_UNTAP_TARGET': {
        if (primaryTargetId) {
          const found = findCardAnywhere(state, primaryTargetId);
          if (found && found.zone === 'battlefield') {
            found.card.tapped = !found.card.tapped;
            addLog(
              state,
              `${found.card.card.name} is ${found.card.tapped ? 'tapped' : 'untapped'}.`,
              'action'
            );
          }
        }
        break;
      }
      case 'FREEZE_PERMANENT': {
        if (eff.scope === 'all_attacking') {
          let cnt = 0;
          for (const atkId of state.combat.attackers) {
            const loc = findCardAnywhere(state, atkId);
            if (loc && loc.zone === 'battlefield') {
              loc.card.exertedNoUntap = true;
              cnt++;
            }
          }
          addLog(state, `${sourceCard.name}: ${cnt} attacking creature(s) won't untap next untap step.`, 'action');
          break;
        }
        if (eff.scope === 'target_player_creatures') {
          const tp =
            primaryTargetId === 'player_0'
              ? state.players[0]
              : primaryTargetId === 'player_1'
              ? state.players[1]
              : opponent;
          let cnt = 0;
          for (const perm of tp.battlefield) {
            if (!perm.phasedOut && isPermanentCreature(perm)) {
              perm.exertedNoUntap = true;
              cnt++;
            }
          }
          addLog(state, `${sourceCard.name}: ${cnt} creature(s) controlled by ${tp.name} won't untap next untap step.`, 'action');
          break;
        }
        if (eff.scope === 'opponent_creatures_and_lands') {
          let cnt = 0;
          for (const perm of opponent.battlefield) {
            if (
              !perm.phasedOut &&
              (isPermanentCreature(perm) || perm.card.types.includes('Land'))
            ) {
              perm.exertedNoUntap = true;
              cnt++;
            }
          }
          addLog(
            state,
            `${sourceCard.name}: ${cnt} opposing creature(s)/land(s) won't untap during their controller's next untap step.`,
            'action'
          );
          break;
        }
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc && loc.zone === 'battlefield') {
          loc.card.exertedNoUntap = true;
          addLog(
            state,
            `${loc.card.card.name} won't untap during its controller's next untap step.`,
            'action'
          );
        }
        break;
      }
      case 'SET_COMBAT_RESTRICTION': {
        if (eff.restriction === 'assign_no_combat_damage') {
          state.preventCombatDamageThisTurn = true;
          addLog(state, `${sourceCard.name}: Combat damage is not assigned this combat.`, 'combat');
          break;
        }
        if (eff.restriction === 'cant_attack_you') {
          controller.cantBeAttackedUntilTurn = state.turnNumber + 1;
          addLog(state, `${sourceCard.name}: Creatures can't attack ${controller.name} until next turn.`, 'action');
          break;
        }
        if (eff.restriction === 'remove_from_combat') {
          const removed = state.combat.attackers.length;
          state.combat.attackers = [];
          state.combat.blockers = {};
          addLog(state, `${sourceCard.name} removes ${removed} creature(s) from combat.`, 'combat');
          break;
        }
        if (
          eff.scope === 'all_creatures' ||
          eff.scope === 'opponent_creatures' ||
          eff.scope === 'own_creatures'
        ) {
          const players =
            eff.scope === 'all_creatures'
              ? state.players
              : eff.scope === 'own_creatures'
              ? [controller]
              : [opponent];
          let affected = 0;
          for (const p of players) {
            for (const perm of p.battlefield) {
              if (perm.phasedOut || !isPermanentCreature(perm)) continue;
              if (eff.restriction === 'cant_attack') perm.cantAttackUntilTurn = state.turnNumber;
              else if (eff.restriction === 'cant_block') perm.cantBlockUntilTurn = state.turnNumber;
              else if (eff.restriction === 'cant_be_blocked') perm.cantBeBlockedUntilTurn = state.turnNumber;
              else if (eff.restriction === 'must_be_blocked') perm.mustBeBlockedUntilTurn = state.turnNumber;
              else if (eff.restriction === 'must_be_blocked_by_all') {
                perm.mustBeBlockedUntilTurn = state.turnNumber;
                perm.mustBeBlockedByAllUntilTurn = state.turnNumber;
              }
              else if (eff.restriction === 'goad') perm.goadedUntilTurn = state.turnNumber + 1;
              else if (eff.restriction === 'defender_can_attack') {
                perm.tempKeywords = perm.tempKeywords.filter((k) => k.toLowerCase() !== 'defender');
              }
              affected++;
            }
          }
          addLog(
            state,
            `${sourceCard.name}: ${affected} creature(s) ${eff.restriction.replace(/_/g, ' ')}.`,
            'action'
          );
          break;
        }
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc && loc.zone === 'battlefield') {
          if (eff.restriction === 'cant_attack') {
            loc.card.cantAttackUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'cant_block') {
            loc.card.cantBlockUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'cant_attack_or_block') {
            loc.card.cantAttackUntilTurn = state.turnNumber;
            loc.card.cantBlockUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'cant_be_blocked') {
            loc.card.cantBeBlockedUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'must_be_blocked') {
            loc.card.mustBeBlockedUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'must_be_blocked_by_all') {
            loc.card.mustBeBlockedUntilTurn = state.turnNumber;
            loc.card.mustBeBlockedByAllUntilTurn = state.turnNumber;
          } else if (eff.restriction === 'becomes_blocked') {
            if (!state.combat.blockers[loc.card.instanceId]) {
              state.combat.blockers[loc.card.instanceId] = [];
            }
          } else if (eff.restriction === 'become_unblocked') {
            delete state.combat.blockers[loc.card.instanceId];
          } else if (eff.restriction === 'cant_regenerate') {
            loc.card.regeneratedThisTurn = 0;
          } else if (eff.restriction === 'goad' || eff.restriction === 'must_attack') {
            loc.card.goadedUntilTurn = state.turnNumber + 1;
          }
          addLog(
            state,
            `${loc.card.card.name} ${eff.restriction.replace(/_/g, ' ')} this turn.`,
            'action'
          );
        }
        break;
      }
      case 'SACRIFICE_UNLESS_PAY': {
        const selfLoc = findCardAnywhere(state, sourceInstanceId);
        if (!selfLoc || selfLoc.zone !== 'battlefield') break;
        let paid = false;
        if (eff.returnLandSubtype) {
          const matchLand = controller.battlefield.find(
            (p) =>
              !p.phasedOut &&
              p.instanceId !== sourceInstanceId &&
              cardHasSubtype(p.card, eff.returnLandSubtype!)
          );
          if (matchLand) {
            movePermanentOffBattlefield(state, matchLand, 'hand');
            paid = true;
            addLog(state, `${controller.name} returns ${matchLand.card.name} to hand to keep ${selfLoc.card.card.name}.`, 'action');
          }
        } else if (eff.returnNonSubtype) {
          const matchLand = controller.battlefield.find(
            (p) =>
              !p.phasedOut &&
              p.instanceId !== sourceInstanceId &&
              p.card.types.includes('Land') &&
              !cardHasSubtype(p.card, eff.returnNonSubtype!)
          );
          if (matchLand) {
            movePermanentOffBattlefield(state, matchLand, 'hand');
            paid = true;
            addLog(state, `${controller.name} returns ${matchLand.card.name} to hand to keep ${selfLoc.card.card.name}.`, 'action');
          }
        } else if (eff.payLife !== undefined) {
          if (controller.life > eff.payLife) {
            controller.life -= eff.payLife;
            paid = true;
            addLog(state, `${controller.name} pays ${eff.payLife} life to keep ${selfLoc.card.card.name}.`, 'action');
          }
        } else if (eff.manaCost) {
          const plan = planManaPayment(eff.manaCost, controller);
          if (plan.playable) {
            for (const sid of plan.tappedSourceIds) {
              const land = controller.battlefield.find((b) => b.instanceId === sid);
              if (land) land.tapped = true;
            }
            paid = true;
            addLog(state, `${controller.name} pays ${eff.manaCost} to keep ${selfLoc.card.card.name}.`, 'action');
          }
        }
        if (!paid) {
          addLog(state, `${controller.name} sacrifices ${selfLoc.card.card.name}.`, 'action');
          movePermanentOffBattlefield(state, selfLoc.card, 'graveyard');
        }
        break;
      }
      case 'OPTIONAL_PAY_COST': {
        const payer = eff.who === 'opponent' ? opponent : controller;
        let paid = false;
        if (eff.manaCost) {
          const plan = planManaPayment(eff.manaCost, payer);
          if (plan.playable) {
            for (const sid of plan.tappedSourceIds) {
              const land = payer.battlefield.find((b) => b.instanceId === sid);
              if (land) land.tapped = true;
            }
            paid = true;
            addLog(state, `${payer.name} pays ${eff.manaCost} for ${sourceCard.name}.`, 'action');
          }
        }
        const branch = paid ? eff.ifPaid : eff.ifNotPaid;
        if (branch && branch.length > 0) {
          executeEffectAtoms(
            state,
            controllerId,
            sourceInstanceId,
            sourceCard,
            branch,
            targetIds,
            xValue,
            wasKicked
          );
        }
        break;
      }
      case 'DELAYED_TRIGGER': {
        if (!state.delayedTriggers) state.delayedTriggers = [];
        const targetId =
          eff.scope === 'last_created'
            ? lastCreatedTokens[0]?.instanceId ?? lastReturnedToBattlefieldId ?? primaryTargetId
            : eff.scope === 'self'
            ? sourceInstanceId
            : primaryTargetId;
        state.delayedTriggers.push({
          id: `dt_${state.nextUid++}`,
          when: eff.when,
          controllerId,
          action: eff.action,
          targetInstanceId: targetId,
          manaCost: eff.manaCost,
          count: eff.count,
          tapped: eff.tapped,
          withPlusOneCounter: eff.withPlusOneCounter,
          sourceName: sourceCard.name,
        });
        addLog(
          state,
          `Scheduled delayed trigger (${eff.when.replace(/_/g, ' ')}): ${eff.action.replace(/_/g, ' ')}.`,
          'trigger'
        );
        break;
      }
      case 'EXTRA_TURN': {
        const recipientId: 0 | 1 =
          eff.scope === 'target_player' &&
          (primaryTargetId === 'player_0' || primaryTargetId === 'player_1')
            ? primaryTargetId === 'player_0'
              ? 0
              : 1
            : controllerId;
        if (!state.extraTurnsQueue) state.extraTurnsQueue = [];
        for (let i = 0; i < eff.count; i++) {
          state.extraTurnsQueue.push({
            playerId: recipientId,
            loseAtEndStep: eff.loseAtEndStep,
          });
        }
        addLog(
          state,
          `${state.players[recipientId].name} takes ${eff.count} extra turn${eff.count > 1 ? 's' : ''} after this one!`,
          'action'
        );
        break;
      }
      case 'EXTRA_COMBAT_PHASE': {
        if (eff.untapAttackers) {
          for (const atkId of state.combat.attackers) {
            const loc = findCardAnywhere(state, atkId);
            if (loc && loc.zone === 'battlefield') loc.card.tapped = false;
          }
        }
        state.extraCombatPhases = (state.extraCombatPhases ?? 0) + 1;
        addLog(
          state,
          `${controller.name} gets an additional combat phase this turn!`,
          'combat'
        );
        break;
      }
      case 'END_TURN': {
        if (!eff.onlyOnOwnTurn || state.activePlayerId === controllerId) {
          state.stack = [];
          addLog(state, `${sourceCard.name} ends the turn immediately!`, 'action');
          completeEndOfTurnCleanupAndPass(state);
          return;
        }
        break;
      }
      case 'END_COMBAT': {
        state.combat.attackers = [];
        state.combat.blockers = {};
        state.combat.blockedAttackerIds = [];
        state.combat.blockingCreatureIds = [];
        state.phase = 'main2';
        addLog(state, `${sourceCard.name} ends the combat phase!`, 'combat');
        break;
      }
      case 'SET_LIFE_TOTAL': {
        const newLife = Math.max(0, resolveQuantity(eff.amount, { ...qtyCtx, sourceInstanceId }));
        const players =
          eff.scope === 'each_player'
            ? state.players
            : eff.scope === 'opponent'
            ? [opponent]
            : eff.scope === 'target_player'
            ? [
                primaryTargetId === 'player_0'
                  ? state.players[0]
                  : primaryTargetId === 'player_1'
                  ? state.players[1]
                  : opponent,
              ]
            : [controller];
        for (const tp of players) {
          tp.life = newLife;
          addLog(state, `${tp.name}'s life total becomes ${newLife}.`, 'action');
        }
        break;
      }
      case 'WIN_OR_LOSE_GAME': {
        if (eff.requireCounter) {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          const cnt = selfLoc
            ? getCounterCount(selfLoc.card.counters, eff.requireCounter.counterType)
            : 0;
          if (cnt < eff.requireCounter.minCount) break;
        }
        if (eff.requirePreviouslyCast) {
          const priorCount = (controller.castSpellNames ?? []).filter(
            (n) => n === sourceCard.name
          ).length;
          if (priorCount < 2) break;
        }
        const affectedId: 0 | 1 =
          eff.scope === 'opponent'
            ? opponentId
            : eff.scope === 'target_player'
            ? primaryTargetId === 'player_0'
              ? 0
              : primaryTargetId === 'player_1'
              ? 1
              : opponentId
            : controllerId;
        if (
          eff.outcome === 'lose' &&
          state.players[affectedId].cantLoseGameUntilTurn !== undefined &&
          state.turnNumber <= state.players[affectedId].cantLoseGameUntilTurn!
        ) {
          addLog(state, `${state.players[affectedId].name} can't lose the game this turn!`, 'info');
          break;
        }
        if (eff.outcome === 'draw') {
          state.winReason = `${sourceCard.name}: The game is a draw!`;
          addLog(state, state.winReason, 'info');
          break;
        }
        state.winnerId = eff.outcome === 'win' ? affectedId : affectedId === 0 ? 1 : 0;
        state.winReason = `${sourceCard.name}: ${state.players[affectedId].name} ${eff.outcome === 'win' ? 'wins' : 'loses'} the game!`;
        addLog(state, state.winReason, 'info');
        break;
      }
      case 'SET_MONARCH': {
        const newMonarch: 0 | 1 = eff.scope === 'opponent' ? opponentId : controllerId;
        state.monarchPlayerId = newMonarch;
        addLog(
          state,
          `${state.players[newMonarch].name} becomes the Monarch!`,
          'action'
        );
        break;
      }
      case 'EXCHANGE_LIFE_TOTALS': {
        if (eff.withSelfToughness) {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'battlefield') {
            const curTough = getEffectiveStats(selfLoc.card, state).toughness;
            const prevOppLife = opponent.life;
            opponent.life = Math.max(0, curTough);
            selfLoc.card.tempBaseToughness = prevOppLife;
            addLog(
              state,
              `${sourceCard.name} exchanges toughness (${curTough}) with ${opponent.name}'s life total (${prevOppLife})!`,
              'action'
            );
          }
          break;
        }
        const tmp = controller.life;
        controller.life = opponent.life;
        opponent.life = tmp;
        addLog(
          state,
          `${controller.name} (${controller.life}) and ${opponent.name} (${opponent.life}) exchange life totals!`,
          'action'
        );
        break;
      }
      case 'ANIMATE_PERMANENT': {
        const pVal = resolveQuantity(eff.power, { ...qtyCtx, sourceInstanceId });
        const tVal = resolveQuantity(eff.toughness, { ...qtyCtx, sourceInstanceId });
        const targets =
          eff.scope === 'own_artifacts'
            ? controller.battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Artifact'))
            : eff.scope === 'own_lands'
            ? controller.battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Land'))
            : eff.scope === 'all_lands'
            ? state.players.flatMap((pl) => pl.battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Land')))
            : eff.scope === 'target_player_lands'
            ? (primaryTargetId === 'player_0'
                ? state.players[0]
                : primaryTargetId === 'player_1'
                ? state.players[1]
                : controller
              ).battlefield.filter((p) => !p.phasedOut && p.card.types.includes('Land'))
            : eff.scope === 'target' && primaryTargetId
            ? (() => {
                const tLoc = findCardAnywhere(state, primaryTargetId);
                return tLoc && tLoc.zone === 'battlefield' ? [tLoc.card] : [];
              })()
            : (() => {
                const selfLoc = findCardAnywhere(state, sourceInstanceId);
                return selfLoc && selfLoc.zone === 'battlefield' ? [selfLoc.card] : [];
              })();
        for (const perm of targets) {
          perm.tempIsCreature = true;
          perm.tempBasePower = pVal;
          perm.tempBaseToughness = tVal;
          if (eff.allCreatureTypes) perm.tempAllCreatureTypes = true;
          if (eff.subtypes) {
            perm.tempSubtypes = [...(perm.tempSubtypes ?? []), ...eff.subtypes];
          }
          if (eff.keywords) {
            perm.tempKeywords.push(...eff.keywords);
          }
        }
        if (targets.length > 0) {
          addLog(
            state,
            `${targets.length === 1 ? targets[0].card.name : `${targets.length} permanent(s)`} become ${pVal}/${tVal} creature(s) until end of turn.`,
            'action'
          );
        }
        break;
      }
      case 'SET_BASE_PT': {
        const pVal = eff.power !== undefined ? resolveQuantity(eff.power, { ...qtyCtx, sourceInstanceId }) : undefined;
        const tVal = eff.toughness !== undefined ? resolveQuantity(eff.toughness, { ...qtyCtx, sourceInstanceId }) : undefined;
        const targets =
          eff.scope === 'own_creatures'
            ? controller.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p))
            : eff.scope === 'opponent_creatures'
            ? opponent.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p))
            : eff.scope === 'unblocked_creatures'
            ? state.combat.attackers
                .filter((id) => !(state.combat.blockers[id]?.length))
                .map((id) => findCardAnywhere(state, id)?.card)
                .filter((c): c is CardInstance => Boolean(c))
            : eff.scope === 'self'
            ? controller.battlefield.filter((p) => p.instanceId === sourceInstanceId)
            : primaryTargetId
            ? [findCardAnywhere(state, primaryTargetId)?.card].filter((c): c is CardInstance => Boolean(c))
            : [];
        for (const perm of targets) {
          if (pVal !== undefined) perm.tempBasePower = pVal;
          if (tVal !== undefined) perm.tempBaseToughness = tVal;
          if (eff.allCreatureTypes) perm.tempAllCreatureTypes = true;
          if (eff.loseAllAbilities) perm.tempLoseAllAbilities = true;
          if (eff.keywords) perm.tempKeywords.push(...eff.keywords);
        }
        addLog(
          state,
          `${targets.length} creature(s) have base stats updated (${pVal ?? '*'}/${tVal ?? '*'}) until end of turn.`,
          'action'
        );
        break;
      }
      case 'MODIFY_CHARACTERISTICS': {
        if (eff.kind === 'grant_protection_everything') {
          controller.protectionFromEverythingUntilTurn = state.turnNumber + 1;
          addLog(state, `${controller.name} gains protection from everything until their next turn!`, 'action');
          break;
        }
        const targets =
          eff.scope === 'own_creatures'
            ? controller.battlefield.filter((p) => !p.phasedOut && isPermanentCreature(p))
            : (() => {
                const loc =
                  eff.scope === 'self'
                    ? findCardAnywhere(state, sourceInstanceId)
                    : primaryTargetId
                    ? findCardAnywhere(state, primaryTargetId)
                    : null;
                return loc && loc.zone === 'battlefield' ? [loc.card] : [];
              })();
        for (const perm of targets) {
          if (eff.kind === 'lose_creature_types') {
            perm.tempLoseAllCreatureTypes = true;
          } else if (eff.kind === 'become_enchantment_lose_abilities') {
            perm.tempLoseAllAbilities = true;
          } else if (eff.kind === 'set_land_type' && eff.value) {
            perm.tempSubtypes = [eff.value];
          } else if (eff.kind === 'add_subtype') {
            const sub = eff.value ?? state.chosenOption?.creatureType ?? 'Sliver';
            perm.tempSubtypes = [...(perm.tempSubtypes ?? []), sub];
          } else if (eff.kind === 'add_type' && eff.value) {
            if (!perm.card.types.includes(eff.value)) {
              perm.card = { ...perm.card, types: [...perm.card.types, eff.value] };
            }
          } else if (eff.kind === 'remove_keyword' && eff.value) {
            const rmLower = eff.value.toLowerCase();
            perm.tempKeywords = perm.tempKeywords.filter((k) => k.toLowerCase() !== rmLower);
          } else if (eff.kind === 'grant_protection_color') {
            const colName = eff.value ?? state.chosenOption?.color ?? 'red';
            perm.tempKeywords.push(`Protection from ${colName}`);
          } else if (eff.kind === 'grant_ability' && eff.value) {
            const syntheticCard: AtomicCard = {
              ...perm.card,
              text: eff.value,
            };
            const granted = parseCardOracle(syntheticCard).map((g, _idx, arr) => ({
              ...g,
              id: `granted_${state.nextUid++}_${g.id}`,
              rawText: arr.length === 1 ? eff.value! : g.rawText,
            }));
            if (granted.length > 0) {
              perm.parsedAbilities = [...perm.parsedAbilities, ...granted];
            }
          }
        }
        if (targets.length > 0) {
          addLog(
            state,
            `${sourceCard.name} modifies ${targets.length === 1 ? targets[0].card.name : `${targets.length} permanent(s)`} (${eff.kind.replace(/_/g, ' ')}).`,
            'action'
          );
        }
        break;
      }
      case 'FLIP_PERMANENT': {
        const selfLoc = findCardAnywhere(state, sourceInstanceId);
        if (selfLoc && selfLoc.zone === 'battlefield') {
          if (eff.requireEmptyTargetGraveyard && opponent.graveyard.length > 0) break;
          selfLoc.card.isFlipped = true;
          addLog(state, `${selfLoc.card.card.name} flips!`, 'trigger');
        }
        break;
      }
      case 'PUT_FROM_HAND_TO_BATTLEFIELD': {
        const eligible = controller.hand.filter((c) => {
          if (eff.castFree) return !c.card.types.includes('Land') && !c.card.types.includes('Creature');
          if (eff.cardType && !c.card.types.includes(eff.cardType)) return false;
          if (eff.subtype && !cardHasSubtype(c.card, eff.subtype)) return false;
          if (eff.multicoloredOnly && (c.card.colors?.length ?? 0) < 2) return false;
          return true;
        });
        const limit = eff.anyNumber ? eligible.length : eff.maxCount ?? 1;
        const toPut = eligible.slice(0, limit);
        const putIds = new Set(toPut.map((c) => c.instanceId));
        controller.hand = controller.hand.filter((c) => !putIds.has(c.instanceId));
        for (const c of toPut) {
          if (eff.castFree && (c.card.types.includes('Instant') || c.card.types.includes('Sorcery'))) {
            resetCardForZoneChange(state, c, 'graveyard');
            controller.graveyard.push(c);
          } else {
            enterBattlefield(state, c);
            if (eff.entersTapped) c.tapped = true;
          }
        }
        addLog(
          state,
          `${controller.name} ${eff.castFree ? 'casts' : 'puts'} ${toPut.length} card(s) from hand${eff.castFree ? ' without paying mana cost' : ' onto the battlefield'}.`,
          'action'
        );
        break;
      }
      case 'PUT_HAND_ON_TOP_LIBRARY': {
        const affectedPlayers =
          eff.scope === 'each_player'
            ? state.players
            : [eff.scope === 'opponent' ? opponent : controller];
        for (const tp of affectedPlayers) {
          const cnt = eff.allHand ? tp.hand.length : Math.min(eff.count, tp.hand.length);
          const moved = tp.hand.splice(tp.hand.length - cnt, cnt);
          for (const c of moved) {
            c.zone = 'library';
            if (eff.toBottom) tp.library.push(c);
            else tp.library.unshift(c);
          }
          addLog(
            state,
            `${tp.name} puts ${moved.length} card(s) from hand on ${eff.toBottom ? 'the bottom' : 'top'} of library.`,
            'action'
          );
        }
        break;
      }
      case 'REVEAL_TOP_AND_DRAW': {
        if (controller.library.length === 0) break;
        const top = controller.library.shift()!;
        top.revealedToAll = true;
        top.zone = 'hand';
        controller.hand.push(top);
        const mv = top.card.manaValue ?? parseManaCost(top.card.manaCost).cmc;
        state.lastEffectAmount = mv;
        recordRevealEvent(state, controllerId, sourceCard.name, `Revealed ${top.card.name} from top of library`, [
          { instanceId: top.instanceId, card: top.card, outcome: 'hand' },
        ]);
        addLog(
          state,
          `${controller.name} reveals ${top.card.name} from top of library and puts it into hand.`,
          'action'
        );
        break;
      }
      case 'REVEAL_TOP_LAND_OR_HAND': {
        if (controller.library.length === 0) break;
        const top = controller.library.shift()!;
        top.revealedToAll = true;
        if (top.card.types.includes('Land')) {
          enterBattlefield(state, top);
          recordRevealEvent(state, controllerId, sourceCard.name, `Revealed land ${top.card.name} onto battlefield`, [
            { instanceId: top.instanceId, card: top.card, outcome: 'battlefield' },
          ]);
          addLog(state, `${controller.name} reveals ${top.card.name} and puts it onto the battlefield!`, 'action');
        } else {
          top.zone = 'hand';
          controller.hand.push(top);
          recordRevealEvent(state, controllerId, sourceCard.name, `Revealed ${top.card.name} into hand`, [
            { instanceId: top.instanceId, card: top.card, outcome: 'hand' },
          ]);
          addLog(state, `${controller.name} reveals ${top.card.name} and puts it into hand.`, 'action');
        }
        break;
      }
      case 'SHUFFLE_LIBRARY': {
        if (eff.shuffleTarget && primaryTargetId) {
          const tgtLoc = findCardAnywhere(state, primaryTargetId);
          if (tgtLoc && tgtLoc.zone === 'battlefield') {
            const owner = state.players[tgtLoc.card.ownerId];
            movePermanentOffBattlefield(state, tgtLoc.card, 'library');
            if (!tgtLoc.card.isToken) {
              shuffleInPlace(owner.library);
            }
            addLog(state, `${tgtLoc.card.card.name} is shuffled into ${owner.name}'s library.`, 'action');
          }
          break;
        }
        if (eff.shuffleSelf) {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc) {
            const owner = state.players[selfLoc.card.ownerId];
            if (selfLoc.zone === 'graveyard') {
              owner.graveyard = owner.graveyard.filter((c) => c.instanceId !== sourceInstanceId);
            } else if (selfLoc.zone === 'battlefield') {
              movePermanentOffBattlefield(state, selfLoc.card, 'library');
            }
            selfLoc.card.zone = 'library';
            owner.library.push(selfLoc.card);
            shuffleInPlace(owner.library);
            addLog(state, `${selfLoc.card.card.name} is shuffled into ${owner.name}'s library.`, 'action');
          }
          break;
        }
        const playersToShuffle =
          eff.scope === 'each_player'
            ? state.players
            : eff.scope === 'opponent'
            ? [opponent]
            : eff.scope === 'target_player' && primaryTargetId === 'player_0'
            ? [state.players[0]]
            : eff.scope === 'target_player' && primaryTargetId === 'player_1'
            ? [state.players[1]]
            : [controller];
        for (const p of playersToShuffle) {
          if (eff.includeHandAndGraveyard || eff.includeHand) {
            for (const c of [...p.hand]) {
              resetCardForZoneChange(state, c, 'library');
              p.library.push(c);
            }
            p.hand = [];
          }
          if (eff.includeHandAndGraveyard || eff.includeGraveyard) {
            for (const c of [...p.graveyard]) {
              resetCardForZoneChange(state, c, 'library');
              p.library.push(c);
            }
            p.graveyard = [];
          }
          shuffleInPlace(p.library);
          addLog(state, `${p.name} shuffles their library.`, 'info');
        }
        break;
      }
      case 'FLIP_COIN': {
        const won = Math.random() < 0.5;
        addLog(
          state,
          `${controller.name} flips a coin: ${won ? 'Heads (Win)' : 'Tails (Lose)'}!`,
          'trigger'
        );
        const branch = won ? eff.onWin : eff.onLose;
        if (branch && branch.length > 0) {
          executeEffectAtoms(
            state,
            controllerId,
            sourceInstanceId,
            sourceCard,
            branch,
            targetIds,
            xValue,
            wasKicked
          );
        }
        break;
      }
      case 'CHOOSE_OPTION': {
        if (!state.chosenOption) state.chosenOption = {};
        if (eff.choiceKind === 'color') {
          state.chosenOption.color = state.chosenOption.color ?? 'G';
        } else if (eff.choiceKind === 'creature_type') {
          const firstSub = controller.battlefield.find(
            (p) => p.card.subtypes && p.card.subtypes.length > 0
          )?.card.subtypes?.[0];
          state.chosenOption.creatureType = firstSub ?? 'Human';
        } else if (eff.choiceKind === 'number') {
          state.chosenOption.number = Math.max(1, xValue || 2);
          state.lastEffectAmount = state.chosenOption.number;
        }
        addLog(state, `${controller.name} makes a choice (${eff.choiceKind.replace(/_/g, ' ')}).`, 'info');
        break;
      }
      case 'COPY_SPELL': {
        const targetStack = primaryTargetId
          ? state.stack.find((s) => s.stackId === primaryTargetId)
          : state.stack[state.stack.length - 1];
        if (targetStack) {
          const copies = eff.copyCount ?? 1;
          for (let i = 0; i < copies; i++) {
            state.stack.push({
              ...targetStack,
              stackId: `stk_copy_${state.nextUid++}`,
              controllerId,
              title: `${targetStack.title} (Copy)`,
              spellInstance: undefined,
            });
          }
          addLog(state, `${controller.name} copies ${targetStack.title}${copies > 1 ? ` ${copies} times` : ''}!`, 'action');
        }
        break;
      }
      case 'CHANGE_TARGETS': {
        const targetStack = primaryTargetId
          ? state.stack.find((s) => s.stackId === primaryTargetId)
          : state.stack[state.stack.length - 1];
        if (targetStack && targetStack.targetIds.length > 0) {
          targetStack.targetIds = targetStack.targetIds.map((tid) => {
            if (tid === 'player_0') return 'player_1';
            if (tid === 'player_1') return 'player_0';
            return tid;
          });
          addLog(state, `${sourceCard.name} changes the target(s) of ${targetStack.title}!`, 'action');
        }
        break;
      }
      case 'CREATE_EMBLEM': {
        if (!controller.emblems) controller.emblems = [];
        controller.emblems.push({
          id: `emb_${state.nextUid++}`,
          sourceName: sourceCard.name,
          text: eff.text,
          grantsIndestructible: eff.grantsIndestructible,
          swampBonusMana: eff.swampBonusMana,
        });
        addLog(state, `${controller.name} gets an emblem: "${eff.text}"`, 'action');
        break;
      }
      case 'PHASE_OUT_TARGET': {
        if (eff.scope === 'self_and_target') {
          const selfLoc = findCardAnywhere(state, sourceInstanceId);
          if (selfLoc && selfLoc.zone === 'battlefield') selfLoc.card.phasedOut = true;
          const tLoc = primaryTargetId ? findCardAnywhere(state, primaryTargetId) : null;
          if (tLoc && tLoc.zone === 'battlefield') tLoc.card.phasedOut = true;
          addLog(state, `${sourceCard.name} and target creature phase out.`, 'action');
          break;
        }
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc && loc.zone === 'battlefield') {
          loc.card.phasedOut = true;
          addLog(state, `${loc.card.card.name} phases out.`, 'action');
        }
        break;
      }
      case 'ENDURE': {
        const n = Math.max(0, resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId }));
        if (n <= 0) break;
        const targetLoc =
          eff.scope === 'target' && primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        if (targetLoc && targetLoc.zone === 'battlefield') {
          addCounterToRecord(targetLoc.card.counters, '+1/+1', n);
          addLog(state, `Endure ${n}: Put ${n} +1/+1 counter(s) on ${targetLoc.card.card.name}.`, 'action');
        } else {
          const spiritCard: AtomicCard = {
            name: 'Spirit',
            type: 'Token Creature — Spirit',
            types: ['Creature'],
            subtypes: ['Spirit'],
            colors: ['W'],
            power: String(n),
            toughness: String(n),
            manaValue: 0,
            text: '',
          };
          const tok = makeCardInstance(state.nextUid++, controllerId, spiritCard, 'battlefield', true);
          enterBattlefield(state, tok);
          addLog(state, `Endure ${n}: Created a ${n}/${n} white Spirit token.`, 'action');
        }
        break;
      }
      case 'EARTHBEND': {
        const n = Math.max(1, resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId }));
        const land = controller.battlefield.find((p) => !p.phasedOut && p.card.types.includes('Land'));
        if (land) {
          land.tempIsCreature = true;
          land.tempBasePower = 0;
          land.tempBaseToughness = 0;
          land.tempKeywords.push('Haste');
          addCounterToRecord(land.counters, '+1/+1', n);
          addLog(state, `Earthbend ${n}: ${land.card.name} becomes a 0/0 creature with haste and ${n} +1/+1 counter(s).`, 'action');
        }
        break;
      }
      case 'BLIGHT': {
        const n = Math.max(1, resolveQuantity(eff.count, { ...qtyCtx, sourceInstanceId }));
        const cr = controller.battlefield.find((p) => !p.phasedOut && isPermanentCreature(p));
        if (cr) {
          addCounterToRecord(cr.counters, '-1/-1', n);
          addLog(state, `Blight ${n}: Put ${n} -1/-1 counter(s) on ${cr.card.name}.`, 'action');
        }
        break;
      }
      case 'PROLIFERATE_TARGET': {
        if (primaryTargetId) {
          const loc = findCardAnywhere(state, primaryTargetId);
          if (loc && loc.zone === 'battlefield') {
            for (const [k, v] of Object.entries({ ...loc.card.counters })) {
              if (v > 0) addCounterToRecord(loc.card.counters, k, 1);
            }
            addLog(state, `Proliferated counters on ${loc.card.card.name}.`, 'action');
          }
        }
        break;
      }
      case 'CANT_CAST_SPELLS_THIS_TURN': {
        if (eff.scope === 'all') {
          state.players[0].cantCastSpellsUntilTurn = state.turnNumber;
          state.players[1].cantCastSpellsUntilTurn = state.turnNumber;
          addLog(state, `${sourceCard.name}: Players can't cast spells this turn.`, 'action');
        } else {
          opponent.cantCastSpellsUntilTurn = state.turnNumber;
          addLog(state, `${sourceCard.name}: ${opponent.name} can't cast spells this turn.`, 'action');
        }
        break;
      }
      case 'CANT_LOSE_GAME_THIS_TURN': {
        controller.cantLoseGameUntilTurn = state.turnNumber;
        addLog(state, `${sourceCard.name}: ${controller.name} can't lose the game this turn.`, 'action');
        break;
      }
      case 'CANT_BE_COUNTERED_THIS_TURN': {
        controller.spellsCantBeCounteredUntilTurn = state.turnNumber;
        addLog(state, `${sourceCard.name}: Spells ${controller.name} controls can't be countered this turn.`, 'action');
        break;
      }
      case 'TRANSFORM_SELF': {
        const selfLoc = findCardAnywhere(state, sourceInstanceId);
        if (selfLoc && selfLoc.zone === 'battlefield') {
          selfLoc.card.isFlipped = !selfLoc.card.isFlipped;
          if (selfLoc.card.card.subtypes?.includes('Saga') && selfLoc.card.isFlipped) {
            // CR 714.4 / NEO Sagas: Exiling and returning transformed removes Lore counters
            delete selfLoc.card.counters.lore;
            selfLoc.card.summoningSick = true;
          }
          addLog(
            state,
            `${selfLoc.card.card.name} transforms (${selfLoc.card.isFlipped ? 'back face' : 'front face'}).`,
            'action'
          );
        }
        break;
      }
      case 'LEARN': {
        // CR 701.46: Reveal a Lesson card from outside the game (sideboard) and put it into hand, or rummage (discard 1, draw 1)
        const lessonIdx = (controller.sideboard ?? []).findIndex((c) =>
          cardHasSubtype(c.card, 'Lesson')
        );
        if (lessonIdx >= 0 && controller.sideboard) {
          const [lesson] = controller.sideboard.splice(lessonIdx, 1);
          lesson.zone = 'hand';
          lesson.revealedToAll = true;
          controller.hand.push(lesson);
          addLog(
            state,
            `Learn: ${controller.name} brings Lesson ${lesson.card.name} from sideboard into hand.`,
            'action'
          );
        } else if (controller.hand.length > 0) {
          const discarded = controller.hand.shift()!;
          resetCardForZoneChange(state, discarded, 'graveyard');
          state.players[discarded.ownerId].graveyard.push(discarded);
          drawCardsForPlayer(state, controllerId, 1);
          addLog(
            state,
            `Learn: ${controller.name} discards ${discarded.card.name} and draws a card.`,
            'action'
          );
        }
        break;
      }
      case 'GRANT_FLASH_THIS_TURN': {
        controller.flashUntilTurn = state.turnNumber;
        addLog(
          state,
          `${sourceCard.name}: ${controller.name} may cast spells as though they had flash this turn.`,
          'action'
        );
        break;
      }
      case 'SKIP_TURNS': {
        controller.skipNextTurns = (controller.skipNextTurns ?? 0) + Math.max(1, eff.count);
        addLog(
          state,
          `${controller.name} will skip their next ${eff.count} turn${eff.count > 1 ? 's' : ''}.`,
          'action'
        );
        break;
      }
      case 'UNATTACH_EQUIPMENT': {
        const eq = controller.battlefield.find(
          (p) =>
            !p.phasedOut &&
            p.attachedToId !== undefined &&
            cardHasSubtype(p.card, 'Equipment')
        );
        if (eq) {
          eq.attachedToId = undefined;
          addLog(state, `${sourceCard.name} unattaches ${eq.card.name}.`, 'action');
        }
        break;
      }
      case 'LOSE_UNSPENT_MANA': {
        const tp =
          eff.scope === 'target_player' && primaryTargetId === 'player_0'
            ? state.players[0]
            : eff.scope === 'target_player' && primaryTargetId === 'player_1'
            ? state.players[1]
            : opponent;
        tp.manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
        addLog(state, `${tp.name} loses all unspent mana.`, 'action');
        break;
      }
      case 'CLEAR_SUSPECTED': {
        if (eff.all) {
          let cleared = 0;
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (perm.suspected) {
                perm.suspected = false;
                cleared++;
              }
            }
          }
          addLog(state, `${sourceCard.name}: ${cleared} creature(s) are no longer suspected.`, 'action');
          break;
        }
        const loc = primaryTargetId
          ? findCardAnywhere(state, primaryTargetId)
          : findCardAnywhere(state, sourceInstanceId);
        if (loc && loc.zone === 'battlefield') {
          loc.card.suspected = false;
          addLog(state, `${loc.card.card.name} is no longer suspected.`, 'action');
        }
        break;
      }
      case 'EXTRA_LAND_PLAY': {
        controller.landsPlayedThisTurn -= Math.max(1, eff.count);
        addLog(
          state,
          `${controller.name} may play ${eff.count} additional land${eff.count > 1 ? 's' : ''} this turn.`,
          'action'
        );
        break;
      }
      case 'ATTACH_PERMANENT': {
        const host =
          (primaryTargetId ? findCardAnywhere(state, primaryTargetId) : null) ??
          findCardAnywhere(state, sourceInstanceId);
        if (host && host.zone === 'battlefield') {
          let attached = 0;
          for (const pl of state.players) {
            for (const perm of pl.battlefield) {
              if (perm.phasedOut || perm.instanceId === host.card.instanceId) continue;
              const matchKind =
                eff.kind === 'aura'
                  ? cardHasSubtype(perm.card, 'Aura')
                  : cardHasSubtype(perm.card, 'Equipment');
              if (matchKind && perm.attachedToId !== host.card.instanceId) {
                perm.attachedToId = host.card.instanceId;
                attached++;
                if (eff.kind === 'equipment') break;
              }
            }
            if (eff.kind === 'equipment' && attached > 0) break;
          }
          addLog(state, `${sourceCard.name} attaches ${attached} ${eff.kind}(s) to ${host.card.card.name}.`, 'action');
        }
        break;
      }
      case 'THE_RING_TEMPTS_YOU': {
        if (!controller.counters) controller.counters = {};
        addCounterToRecord(controller.counters, 'ring_tempt', 1);
        addLog(
          state,
          `The Ring tempts ${controller.name} (level ${getCounterCount(controller.counters, 'ring_tempt')}).`,
          'action'
        );
        break;
      }
      case 'VENTURE_INTO_DUNGEON': {
        if (!controller.counters) controller.counters = {};
        addCounterToRecord(controller.counters, 'dungeon_room', 1);
        const room = getCounterCount(controller.counters, 'dungeon_room');
        if (room % 4 === 1) {
          // Scry 1 / Secret Entrance
          if (controller.library.length > 0) {
            addLog(state, `${controller.name} ventures into the dungeon (room ${room}).`, 'action');
          }
        } else if (room % 4 === 2) {
          opponent.life -= 1;
          addLog(state, `${controller.name} ventures into the dungeon (room ${room}: opponent loses 1 life).`, 'action');
        } else if (room % 4 === 3) {
          controller.manaPool.C += 1;
          addLog(state, `${controller.name} ventures into the dungeon (room ${room}).`, 'action');
        } else {
          drawCardsForPlayer(state, controllerId, 1);
          addLog(state, `${controller.name} completes a dungeon room and draws a card!`, 'action');
        }
        break;
      }
      case 'ALLOW_CAST_FROM_ZONE': {
        addLog(
          state,
          `${controller.name} may cast eligible spell(s) from ${eff.zone} this turn${eff.exileInstead ? ' (exiled on resolution)' : ''}.`,
          'action'
        );
        break;
      }
      case 'BECOME_COPY': {
        const selfLoc = findCardAnywhere(state, sourceInstanceId);
        const tgtLoc = primaryTargetId ? findCardAnywhere(state, primaryTargetId) : null;
        if (selfLoc && selfLoc.zone === 'battlefield' && tgtLoc && tgtLoc.zone === 'battlefield') {
          selfLoc.card.card = { ...tgtLoc.card.card };
          selfLoc.card.parsedAbilities = parseCardOracle(selfLoc.card.card);
          addLog(state, `${sourceCard.name} becomes a copy of ${tgtLoc.card.card.name}!`, 'action');
        }
        break;
      }
      case 'PRESERVE_MANA_THIS_TURN': {
        addLog(state, `${controller.name} won't lose unspent mana as steps and phases end this turn.`, 'action');
        break;
      }
      case 'DAMAGE_CANT_BE_PREVENTED': {
        state.preventCombatDamageThisTurn = false;
        addLog(state, `${sourceCard.name}: Damage can't be prevented this turn.`, 'action');
        break;
      }
      case 'BONUS_MANA_ON_TAP_LAND': {
        controller.manaPool[eff.color] = (controller.manaPool[eff.color] ?? 0) + 1;
        addLog(
          state,
          `${sourceCard.name}: Tapping a ${eff.landSubtype} for mana adds an additional {${eff.color}} this turn.`,
          'action'
        );
        break;
      }
      case 'REPEAT_X_TIMES': {
        const times = Math.max(1, xValue);
        state.lastEffectAmount = times;
        addLog(state, `${sourceCard.name} repeats process ${times} time(s).`, 'action');
        break;
      }
      case 'TURN_FACE_DOWN': {
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : findCardAnywhere(state, sourceInstanceId);
        if (loc && loc.zone === 'battlefield') {
          loc.card.isFaceDown = true;
          addLog(state, `${loc.card.card.name} is turned face down.`, 'action');
        }
        break;
      }
      case 'CANT_GAIN_LIFE': {
        const until = eff.restOfGame ? 999999 : state.turnNumber;
        const affected =
          eff.scope === 'each_player'
            ? state.players
            : eff.scope === 'target_player' && primaryTargetId === 'player_0'
            ? [state.players[0]]
            : eff.scope === 'target_player' && primaryTargetId === 'player_1'
            ? [state.players[1]]
            : [opponent];
        for (const p of affected) {
          p.cantGainLifeUntilTurn = Math.max(p.cantGainLifeUntilTurn ?? 0, until);
        }
        addLog(
          state,
          `${sourceCard.name}: ${affected.map((p) => p.name).join(' and ')} can't gain life${eff.restOfGame ? ' for the rest of the game' : ' this turn'}.`,
          'action'
        );
        break;
      }
      case 'REVEAL_HAND_AND_DISCARD': {
        const tp =
          eff.scope === 'target_player' && primaryTargetId === 'player_0'
            ? state.players[0]
            : eff.scope === 'target_player' && primaryTargetId === 'player_1'
            ? state.players[1]
            : opponent;
        for (const c of tp.hand) c.revealedToAll = true;
        recordRevealEvent(
          state,
          tp.id,
          sourceCard.name,
          `${tp.name} reveals their hand`,
          tp.hand.map((c) => ({ instanceId: c.instanceId, card: c.card, outcome: 'revealed' as RevealCardOutcome }))
        );
        if (eff.viewOnly) {
          addLog(state, `${tp.name} reveals their hand (${tp.hand.length} card(s)).`, 'action');
          break;
        }
        const eligibleIndices = tp.hand
          .map((c, idx) => ({ c, idx }))
          .filter(({ c }) => {
            if (eff.excludeTypes?.some((t) => c.card.types.includes(t))) return false;
            if (eff.cardTypes && eff.cardTypes.length > 0) {
              return eff.cardTypes.some((t) => c.card.types.includes(t));
            }
            return true;
          })
          .map((x) => x.idx);
        const pickIdx =
          eligibleIndices.length > 0
            ? eff.randomDiscard
              ? eligibleIndices[Math.floor(Math.random() * eligibleIndices.length)]
              : eligibleIndices[0]
            : -1;
        if (pickIdx >= 0) {
          const [picked] = tp.hand.splice(pickIdx, 1);
          if (eff.exileInstead) {
            resetCardForZoneChange(state, picked, 'exile');
            picked.exiledByInstanceId = sourceInstanceId;
            tp.exile.push(picked);
            addLog(state, `${controller.name} exiles ${picked.card.name} from ${tp.name}'s hand.`, 'action');
          } else {
            resetCardForZoneChange(state, picked, 'graveyard');
            tp.graveyard.push(picked);
            addLog(state, `${controller.name} chooses ${picked.card.name}; ${tp.name} discards it.`, 'action');
          }
        } else {
          addLog(state, `${tp.name} reveals their hand (no eligible card to discard).`, 'action');
        }
        break;
      }
      case 'SEPARATE_INTO_PILES': {
        if (eff.sourceZone === 'library_top') {
          const cnt = Math.min(eff.count ?? 5, controller.library.length);
          const revealed = controller.library.splice(0, cnt);
          const half = Math.ceil(revealed.length / 2);
          const keep = revealed.slice(0, half);
          const rest = revealed.slice(half);
          for (const c of keep) {
            c.zone = 'hand';
            c.revealedToAll = true;
            controller.hand.push(c);
          }
          for (const c of rest) {
            if (eff.restDestination === 'graveyard') {
              resetCardForZoneChange(state, c, 'graveyard');
              controller.graveyard.push(c);
            } else {
              resetCardForZoneChange(state, c, 'library');
              controller.library.push(c);
            }
          }
          recordRevealEvent(
            state,
            controllerId,
            sourceCard.name,
            `Separated ${revealed.length} cards into piles (${keep.length} to hand)`,
            [
              ...keep.map((c) => ({ instanceId: c.instanceId, card: c.card, outcome: 'hand' as RevealCardOutcome })),
              ...rest.map((c) => ({
                instanceId: c.instanceId,
                card: c.card,
                outcome: (eff.restDestination === 'graveyard' ? 'graveyard' : 'bottom_of_library') as RevealCardOutcome,
              })),
            ]
          );
          addLog(
            state,
            `${sourceCard.name}: ${controller.name} puts ${keep.length} card(s) into hand and ${rest.length} into ${eff.restDestination.replace(/_/g, ' ')}.`,
            'action'
          );
        } else if (eff.sourceZone === 'graveyard') {
          const creatures = controller.graveyard.filter((c) => c.card.types.includes('Creature'));
          const half = Math.ceil(creatures.length / 2);
          const toReturn = creatures.slice(0, half);
          const toExile = creatures.slice(half);
          const movedIds = new Set(creatures.map((c) => c.instanceId));
          controller.graveyard = controller.graveyard.filter((c) => !movedIds.has(c.instanceId));
          for (const c of toReturn) {
            enterBattlefield(state, c);
          }
          for (const c of toExile) {
            resetCardForZoneChange(state, c, 'exile');
            controller.exile.push(c);
          }
          addLog(
            state,
            `${sourceCard.name}: Returned ${toReturn.length} creature(s) from graveyard to battlefield and exiled ${toExile.length}.`,
            'action'
          );
        } else {
          const perms = opponent.battlefield.filter((p) => !p.phasedOut);
          const toDestroy = perms.filter((_, idx) => idx % 2 === 1);
          movePermanentsOffBattlefieldSimultaneously(state, toDestroy, 'graveyard');
          addLog(state, `${sourceCard.name} destroys ${toDestroy.length} permanent(s) in the smaller pile.`, 'action');
        }
        break;
      }
      case 'VOTE_OR_JOIN_FORCES': {
        if (eff.kind === 'vote_exile') {
          const target = opponent.battlefield.find(
            (p) => !p.phasedOut && !p.card.types.includes('Land')
          );
          if (target) {
            movePermanentOffBattlefield(state, target, 'exile');
            addLog(state, `${sourceCard.name}: Voted to exile ${target.card.name}.`, 'action');
          }
        } else {
          const cnt = Math.max(1, xValue || 2);
          drawCardsForPlayer(state, 0, cnt);
          drawCardsForPlayer(state, 1, cnt);
          addLog(state, `${sourceCard.name}: Each player draws ${cnt} cards.`, 'action');
        }
        break;
      }
      case 'PUT_ON_LIBRARY': {
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc) {
          const owner = state.players[loc.card.ownerId];
          if (loc.zone === 'battlefield') {
            movePermanentOffBattlefield(state, loc.card, 'library');
          } else {
            if (loc.zone === 'graveyard') {
              owner.graveyard = owner.graveyard.filter((c) => c.instanceId !== loc.card.instanceId);
            } else if (loc.zone === 'hand') {
              owner.hand = owner.hand.filter((c) => c.instanceId !== loc.card.instanceId);
            }
            resetCardForZoneChange(state, loc.card, 'library');
            owner.library.unshift(loc.card);
          }
          // Reposition inside owner.library
          owner.library = owner.library.filter((c) => c.instanceId !== loc.card.instanceId);
          if (eff.position === 'bottom') {
            owner.library.push(loc.card);
          } else if (eff.position === 'nth_from_top' && eff.nth) {
            const idx = Math.min(Math.max(0, eff.nth - 1), owner.library.length);
            owner.library.splice(idx, 0, loc.card);
          } else {
            owner.library.unshift(loc.card);
          }
          addLog(
            state,
            `${loc.card.card.name} is put on ${eff.position === 'bottom' ? 'the bottom of' : eff.position === 'nth_from_top' ? `${eff.nth}th from the top of` : 'top of'} ${owner.name}'s library.`,
            'action'
          );
          if (eff.revealUntilCreature) {
            const cIdx = owner.library.findIndex((c) => c.card.types.includes('Creature'));
            if (cIdx >= 0) {
              const [foundCreature] = owner.library.splice(cIdx, 1);
              foundCreature.controllerId = owner.id;
              enterBattlefield(state, foundCreature);
              shuffleInPlace(owner.library);
              addLog(state, `${owner.name} reveals ${foundCreature.card.name} and puts it onto the battlefield!`, 'action');
            }
          }
        }
        break;
      }
      case 'CONTROL_TARGET_PLAYER_TURN': {
        addLog(
          state,
          `${controller.name} will control ${opponent.name} during their next turn${eff.giveExtraTurnAfter ? ' (then they take an extra turn)' : ''}.`,
          'action'
        );
        if (eff.giveExtraTurnAfter) {
          if (!state.extraTurnsQueue) state.extraTurnsQueue = [];
          state.extraTurnsQueue.push({ playerId: opponentId });
        }
        break;
      }
      case 'COMMAND_ZONE_TO_HAND': {
        addLog(state, `${controller.name} puts their commander from the command zone into their hand.`, 'action');
        break;
      }
      case 'DRAIN_ALL_LANDS': {
        let tapped = 0;
        for (const p of state.players) {
          for (const perm of p.battlefield) {
            if (!perm.phasedOut && perm.card.types.includes('Land') && !perm.tapped) {
              perm.tapped = true;
              tapped++;
            }
          }
        }
        addLog(state, `${sourceCard.name} taps ${tapped} land(s) and empties mana pools.`, 'action');
        break;
      }
      case 'SWITCH_PT': {
        const loc =
          eff.scope === 'self'
            ? findCardAnywhere(state, sourceInstanceId)
            : primaryTargetId
            ? findCardAnywhere(state, primaryTargetId)
            : null;
        if (loc && loc.zone === 'battlefield' && isPermanentCreature(loc.card)) {
          const cur = getEffectiveStats(loc.card, state);
          loc.card.tempBasePower = cur.toughness;
          loc.card.tempBaseToughness = cur.power;
          loc.card.tempPowerMod = 0;
          loc.card.tempToughnessMod = 0;
          addLog(
            state,
            `${loc.card.card.name}'s power and toughness are switched (${cur.toughness}/${cur.power}) until end of turn.`,
            'action'
          );
        }
        break;
      }
      case 'ROLL_DIE': {
        const roll = 1 + Math.floor(Math.random() * Math.max(2, eff.sides));
        state.lastEffectAmount = roll;
        addLog(state, `${controller.name} rolls a d${eff.sides}: ${roll}!`, 'trigger');
        break;
      }
      case 'CLASH': {
        const myTop = controller.library[0];
        const oppTop = opponent.library[0];
        const myMv = myTop ? myTop.card.manaValue ?? parseManaCost(myTop.card.manaCost).cmc : -1;
        const oppMv = oppTop ? oppTop.card.manaValue ?? parseManaCost(oppTop.card.manaCost).cmc : -1;
        const won = myMv > oppMv;
        addLog(
          state,
          `Clash: ${controller.name} reveals ${myTop?.card.name ?? 'nothing'} (MV ${Math.max(0, myMv)}) vs ${opponent.name}'s ${oppTop?.card.name ?? 'nothing'} (MV ${Math.max(0, oppMv)}) — ${controller.name} ${won ? 'wins' : 'does not win'}!`,
          'trigger'
        );
        break;
      }
      case 'REVEAL_UNTIL_CREATURE': {
        const tp =
          eff.scope === 'target_controller' && primaryTargetId
            ? state.players[findCardAnywhere(state, primaryTargetId)?.card.controllerId ?? opponentId]
            : controller;
        const cIdx = tp.library.findIndex((c) => c.card.types.includes('Creature'));
        if (cIdx >= 0) {
          const [foundCreature] = tp.library.splice(cIdx, 1);
          foundCreature.controllerId = tp.id;
          enterBattlefield(state, foundCreature);
          shuffleInPlace(tp.library);
          addLog(state, `${tp.name} reveals ${foundCreature.card.name} from library and puts it onto the battlefield!`, 'action');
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

    // If this effect opened a new interactive PendingChoice (e.g. Surveil 1 on Consider, Scry 1 on Opt),
    // defer any remaining effects (like Draw a card) until the player resolves the choice!
    if (!hadPendingAtEntry && state.pendingChoice && effIdx + 1 < effects.length) {
      state.pendingChoice.deferredEffects = {
        controllerId,
        sourceInstanceId,
        sourceCard,
        effects: effects.slice(effIdx + 1),
        targetIds,
        xValue,
        wasKicked,
      };
      return;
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
        if (perm.phasedOut) continue;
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

        // Aura attachment SBA: unattached Auras or Auras whose enchanted permanent left battlefield / gained Protection / became illegal type go to graveyard
        if (perm.card.subtypes?.includes('Aura') && !perm.isFaceDown) {
          const host = perm.attachedToId
            ? findCardAnywhere(state, perm.attachedToId)
            : null;
          const auraReqTypes = perm.parsedAbilities.find(
            (a) => a.kind === 'spell_effect' && a.targets?.length
          )?.targets?.[0]?.criteria.cardTypes;
          const hostProtectedFromAura =
            host &&
            host.zone === 'battlefield' &&
            hasProtectionFromSource(
              getEffectiveStats(host.card, state).keywords,
              perm.card,
              getEffectiveStats(perm, state).keywords
            );
          const hostMatchesType =
            host &&
            host.zone === 'battlefield' &&
            !host.card.phasedOut &&
            !hostProtectedFromAura &&
            (!auraReqTypes ||
              auraReqTypes.length === 0 ||
              auraReqTypes.some(
                (t) =>
                  host.card.card.types.includes(t) ||
                  (t === 'Creature' && isPermanentCreature(host.card))
              ));
          if (!hostMatchesType) {
            addLog(
              state,
              `${perm.card.name} is unattached${hostProtectedFromAura ? ' (host has Protection)' : ''} and goes to the graveyard.`,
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

        // Equipment attachment SBA: detach if host left battlefield, phased out, changed controller, or has Protection (E in DEBT)
        if (perm.card.subtypes?.includes('Equipment') && perm.attachedToId) {
          const host = findCardAnywhere(state, perm.attachedToId);
          const hostProtected =
            host &&
            host.zone === 'battlefield' &&
            hasProtectionFromSource(
              getEffectiveStats(host.card, state).keywords,
              perm.card,
              getEffectiveStats(perm, state).keywords
            );
          if (
            !host ||
            host.zone !== 'battlefield' ||
            host.card.phasedOut ||
            host.card.controllerId !== perm.controllerId ||
            hostProtected
          ) {
            perm.attachedToId = undefined;
            if (hostProtected) {
              addLog(
                state,
                `${perm.card.name} falls off ${host.card.card.name} (Protection).`,
                'info'
              );
            }
          }
        }

        // Saga final chapter SBA: sacrifice after final chapter ability has left the stack
        if (!perm.isFlipped && perm.card.subtypes?.includes('Saga')) {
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

        if (isPermanentCreature(perm)) {
          const stats = getEffectiveStats(perm, state);
          if (stats.toughness <= 0) {
            addLog(state, `${perm.card.name} dies (0 toughness).`, 'combat');
            sbaDyingBatch.push(perm);
            continue;
          }
          const lethal =
            perm.damageMarked >= stats.toughness ||
            (perm.damageMarked > 0 && perm.deathtouchDamageReceived);
          if (lethal) {
            if (tryPreventDestruction(state, perm)) {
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
  spellInstance: CardInstance,
  wasCountered = false
): void {
  if (spellInstance.isToken) return;
  const owner = state.players[spellInstance.ownerId];
  const wasFlashback = Boolean(spellInstance.castFromFlashback);
  const wasJumpStart = Boolean(spellInstance.castWithJumpStart);
  const wasBuyback = Boolean(spellInstance.castWithBuyback) && !wasCountered;
  const hasRebound =
    !wasCountered &&
    !wasFlashback &&
    !wasJumpStart &&
    !spellInstance.reboundPending &&
    (spellInstance.card.types.includes('Instant') ||
      spellInstance.card.types.includes('Sorcery')) &&
    spellInstance.parsedAbilities.some(
      (a) =>
        a.kind === 'static_keyword' &&
        a.keywords?.some((k) => k.toLowerCase() === 'rebound')
    );

  if (wasBuyback) {
    resetCardForZoneChange(state, spellInstance, 'hand');
    owner.hand.push(spellInstance);
    addLog(
      state,
      `Buyback: ${spellInstance.card.name} returns to ${owner.name}'s hand!`,
      'action'
    );
  } else if (hasRebound) {
    resetCardForZoneChange(state, spellInstance, 'exile');
    spellInstance.reboundPending = true;
    owner.exile.push(spellInstance);
    addLog(
      state,
      `Rebound: ${spellInstance.card.name} is exiled and will rebound on your next upkeep!`,
      'trigger'
    );
  } else if (wasFlashback || wasJumpStart) {
    resetCardForZoneChange(state, spellInstance, 'exile');
    owner.exile.push(spellInstance);
  } else {
    resetCardForZoneChange(state, spellInstance, 'graveyard');
    owner.graveyard.push(spellInstance);
  }
}

function executeModeSegments(
  state: GameState,
  controllerId: 0 | 1,
  sourceInstanceId: string,
  sourceCard: AtomicCard,
  segments: Array<{ effects: EffectAtom[]; targetIds: string[] }>,
  xValue = 0,
  wasKicked = false,
  sourceLki?: {
    power: number;
    toughness: number;
    loyalty: number;
    keywords: string[];
  }
): void {
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const hadPendingBefore = Boolean(state.pendingChoice);
    executeEffectAtoms(
      state,
      controllerId,
      sourceInstanceId,
      sourceCard,
      seg.effects,
      seg.targetIds,
      xValue,
      wasKicked,
      sourceLki
    );
    if (!hadPendingBefore && state.pendingChoice && sIdx + 1 < segments.length) {
      const rest = segments.slice(sIdx + 1);
      if (state.pendingChoice.deferredEffects) {
        state.pendingChoice.deferredEffects.remainingSegments = [
          ...(state.pendingChoice.deferredEffects.remainingSegments ?? []),
          ...rest,
        ];
      } else {
        state.pendingChoice.deferredEffects = {
          controllerId,
          sourceInstanceId,
          sourceCard,
          effects: [],
          targetIds: [],
          remainingSegments: rest,
          xValue,
          wasKicked,
        };
      }
      return;
    }
  }
}

function resolveTopOfStack(state: GameState): void {
  const item = state.stack.pop();
  if (!item) return;

  // Validate target legality on resolution (CR 608.2b: fizzles ONLY if ALL chosen targets became illegal)
  const reqs = item.targetRequirements ?? [];
  if (item.modeSegments && item.modeSegments.length > 0) {
    let anyChosenTarget = false;
    let anyTargetStillLegal = false;
    for (const seg of item.modeSegments) {
      if (seg.targetIds.length === 0) continue;
      for (let rIdx = 0; rIdx < seg.targetRequirements.length; rIdx++) {
        const req = seg.targetRequirements[rIdx];
        const segIds =
          seg.targetRequirements.length === 1
            ? seg.targetIds
            : seg.targetIds[rIdx]
            ? [seg.targetIds[rIdx]]
            : [];
        if (segIds.length === 0) continue;
        anyChosenTarget = true;
        const legalNow = getValidTargets(
          state,
          item.controllerId,
          req,
          item.sourceInstanceId,
          item.card,
          item.xValue
        );
        if (segIds.some((tid) => legalNow.includes(tid))) {
          anyTargetStillLegal = true;
          break;
        }
      }
      if (anyTargetStillLegal) break;
    }
    if (anyChosenTarget && !anyTargetStillLegal) {
      addLog(state, `${item.title} fizzles (targets no longer legal).`, 'info');
      if (item.kind === 'spell' && item.spellInstance) {
        finishSpellToPostStackZone(state, item.spellInstance);
      }
      return;
    }
  } else {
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
          item.sourceInstanceId,
          item.card,
          item.xValue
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
      if (item.modeSegments && item.modeSegments.length > 0) {
        executeModeSegments(
          state,
          item.controllerId,
          item.sourceInstanceId,
          item.card,
          item.modeSegments.map((s) => ({ effects: s.effects, targetIds: s.targetIds })),
          item.xValue ?? 0,
          Boolean(item.wasKicked),
          item.sourceLki
        );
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
      finishSpellToPostStackZone(state, item.spellInstance);
    }
  } else {
    if (item.modeSegments && item.modeSegments.length > 0) {
      executeModeSegments(
        state,
        item.controllerId,
        item.sourceInstanceId,
        item.card,
        item.modeSegments.map((s) => ({ effects: s.effects, targetIds: s.targetIds })),
        item.xValue ?? 0,
        Boolean(item.wasKicked),
        item.sourceLki
      );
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
  }

  checkStateBasedActions(state);
}

export function canCreatureAttack(state: GameState, perm: CardInstance): boolean {
  if (perm.phasedOut || !isPermanentCreature(perm)) return false;
  if (perm.tapped) return false;
  if (perm.cantAttackUntilTurn !== undefined && perm.cantAttackUntilTurn >= state.turnNumber) {
    return false;
  }
  const defendingPlayer = state.players[perm.controllerId === 0 ? 1 : 0];
  if (
    defendingPlayer.cantBeAttackedUntilTurn !== undefined &&
    state.turnNumber <= defendingPlayer.cantBeAttackedUntilTurn
  ) {
    return false;
  }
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
  if (blocker.phasedOut || !isPermanentCreature(blocker) || blocker.tapped) {
    return false;
  }
  if (blocker.cantBlockUntilTurn !== undefined && blocker.cantBlockUntilTurn >= state.turnNumber) {
    return false;
  }
  if (attacker.cantBeBlockedUntilTurn !== undefined && attacker.cantBeBlockedUntilTurn >= state.turnNumber) {
    return false;
  }
  if (isRestrictedFromCombat(blocker, state)) return false;

  const atkStats = getEffectiveStats(attacker, state);
  const blkStats = getEffectiveStats(blocker, state);
  const defPlayer = state.players[blocker.controllerId];

  const evasion = evaluateBlockEvasion({
    attackerCard: attacker.card,
    attackerKeywords: atkStats.keywords,
    attackerPower: atkStats.power,
    blockerCard: blocker.card,
    blockerKeywords: blkStats.keywords,
    blockerPower: blkStats.power,
    blockerDetained:
      blocker.detainedUntilTurn !== undefined &&
      blocker.detainedUntilTurn >= state.turnNumber,
    blockerSuspected: Boolean(blocker.suspected),
    defenderBattlefield: defPlayer.battlefield,
  });
  if (!evasion.canBlock) return false;

  if (!attacker.isFaceDown) {
    const powerEvasionMatch = (attacker.card.text ?? '').match(
      /can't be blocked by creatures with power (\d+) or less/i
    );
    if (powerEvasionMatch) {
      const maxBlockedPower = parseInt(powerEvasionMatch[1], 10);
      if (blkStats.power <= maxBlockedPower) {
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
      defPlayer.battlefield.some((b) => b.instanceId === bid && !b.phasedOut)
    );
    const minBlockersNeeded = hasKeyword(attacker, state, 'Menace') ? 2 : 1;
    const atkStats = getEffectiveStats(attacker, state);

    if (validBlockerIds.length >= minBlockersNeeded) {
      blockedSet.add(atkId);
      const blockers = validBlockerIds
        .map((bid) => defPlayer.battlefield.find((b) => b.instanceId === bid)!)
        .filter(Boolean);

      enqueueTriggersForPermanent(state, attacker, 'ON_BECOMES_BLOCKED');

      // CR 702.25: Flanking — blockers without flanking get -1/-1 until end of turn
      if (hasKeyword(attacker, state, 'Flanking')) {
        for (const blk of blockers) {
          if (!hasKeyword(blk, state, 'Flanking')) {
            blk.tempPowerMod -= 1;
            blk.tempToughnessMod -= 1;
            addLog(
              state,
              `Flanking: ${blk.card.name} gets -1/-1 until end of turn.`,
              'combat'
            );
          }
        }
      }

      // CR 702.45: Bushido N on attacker and blockers
      const atkBushido = getNumericKeywordTotal(atkStats.keywords, 'bushido');
      if (atkBushido > 0) {
        attacker.tempPowerMod += atkBushido;
        attacker.tempToughnessMod += atkBushido;
        addLog(
          state,
          `Bushido ${atkBushido}: ${attacker.card.name} gets +${atkBushido}/+${atkBushido} until end of turn.`,
          'combat'
        );
      }

      // CR 702.23: Rampage N — +N/+N for each blocker beyond the first
      const rampageN = getNumericKeywordTotal(atkStats.keywords, 'rampage');
      if (rampageN > 0 && blockers.length > 1) {
        const bonus = rampageN * (blockers.length - 1);
        attacker.tempPowerMod += bonus;
        attacker.tempToughnessMod += bonus;
        addLog(
          state,
          `Rampage ${rampageN}: ${attacker.card.name} gets +${bonus}/+${bonus} (${blockers.length} blockers).`,
          'combat'
        );
      }

      // CR 702.130: Afflict N — defending player loses N life when blocked
      const afflictN = getNumericKeywordTotal(atkStats.keywords, 'afflict');
      if (afflictN > 0) {
        defPlayer.life -= afflictN;
        addLog(
          state,
          `Afflict ${afflictN}: ${defPlayer.name} loses ${afflictN} life!`,
          'combat'
        );
      }

      for (const blk of blockers) {
        blockingSet.add(blk.instanceId);
        const blkBushido = getNumericKeywordTotal(
          getEffectiveStats(blk, state).keywords,
          'bushido'
        );
        if (blkBushido > 0) {
          blk.tempPowerMod += blkBushido;
          blk.tempToughnessMod += blkBushido;
          addLog(
            state,
            `Bushido ${blkBushido}: ${blk.card.name} gets +${blkBushido}/+${blkBushido} until end of turn.`,
            'combat'
          );
        }
      }
    } else {
      // CR 702.68: Frenzy N — if unblocked, gets +N/+0 until end of turn
      const frenzyN = getNumericKeywordTotal(atkStats.keywords, 'frenzy');
      if (frenzyN > 0) {
        attacker.tempPowerMod += frenzyN;
        addLog(
          state,
          `Frenzy ${frenzyN}: unblocked ${attacker.card.name} gets +${frenzyN}/+0 until end of turn!`,
          'combat'
        );
      }
    }
  }
  state.combat.blockedAttackerIds = Array.from(blockedSet);
  state.combat.blockingCreatureIds = Array.from(blockingSet);
  checkStateBasedActions(state);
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

function applyCombatPlayerDamageTriggers(
  state: GameState,
  attacker: CardInstance,
  atkStats: EffectiveStats,
  damageAmount: number,
  atkPlayer: PlayerState,
  defPlayer: PlayerState
): void {
  if (damageAmount <= 0) return;
  const trackers = ensureTurnTrackers(state);
  trackers.damageDealtToPlayerThisTurn[defPlayer.id] += damageAmount;
  state.stats.damageDealt[atkPlayer.id] += damageAmount;

  const hasInfect = atkStats.keywords.some((k) => k.toLowerCase() === 'infect');
  if (hasInfect) {
    if (!defPlayer.counters) defPlayer.counters = {};
    addCounterToRecord(defPlayer.counters, 'poison', damageAmount);
    addLog(
      state,
      `${attacker.card.name} (Infect) deals ${damageAmount} poison counter(s) to ${defPlayer.name}!`,
      'combat'
    );
  } else {
    defPlayer.life -= damageAmount;
    addLog(
      state,
      `${attacker.card.name} deals ${damageAmount} combat damage to ${defPlayer.name}.`,
      'combat'
    );
  }

  // CR 702.164 (Toxic N) & CR 702.70 (Poisonous N)
  const toxicN =
    getNumericKeywordTotal(atkStats.keywords, 'toxic') +
    getNumericKeywordTotal(atkStats.keywords, 'poisonous');
  if (toxicN > 0) {
    if (!defPlayer.counters) defPlayer.counters = {};
    addCounterToRecord(defPlayer.counters, 'poison', toxicN);
    addLog(
      state,
      `${attacker.card.name} (Toxic/Poisonous) gives ${defPlayer.name} ${toxicN} poison counter(s)!`,
      'combat'
    );
  }

  // CR 702.112: Renown N
  const renownN = getNumericKeywordTotal(atkStats.keywords, 'renown');
  if (renownN > 0 && !attacker.isRenowned) {
    attacker.isRenowned = true;
    addCounterToRecord(attacker.counters, '+1/+1', renownN);
    addLog(
      state,
      `Renown ${renownN}: ${attacker.card.name} becomes renowned with ${renownN} +1/+1 counter(s)!`,
      'trigger'
    );
  }

  // CR 702.115: Ingest — defending player exiles the top card of their library
  if (atkStats.keywords.some((k) => k.toLowerCase() === 'ingest')) {
    if (defPlayer.library.length > 0) {
      const exiled = defPlayer.library.shift()!;
      resetCardForZoneChange(state, exiled, 'exile');
      defPlayer.exile.push(exiled);
      addLog(
        state,
        `Ingest: ${defPlayer.name} exiles ${exiled.card.name} from the top of their library.`,
        'trigger'
      );
    }
  }

  enqueueTriggersForPermanent(state, attacker, 'ON_COMBAT_DAMAGE_PLAYER');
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
    if (!attacker || attacker.phasedOut) continue;

    const atkStats = getEffectiveStats(attacker, state);
    const atkFirst = hasKeyword(attacker, state, 'First strike');
    const atkDouble = hasKeyword(attacker, state, 'Double strike');
    const atkDealsInTier =
      tier === 'first_strike'
        ? atkFirst || atkDouble
        : !dealtFirstStrike.has(attacker.instanceId) || atkDouble;

    const blockerIds = (state.combat.blockers[atkId] ?? []).filter((bid) =>
      defPlayer.battlefield.some((b) => b.instanceId === bid && !b.phasedOut)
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
      const atkWither = hasKeyword(attacker, state, 'Wither');
      const atkInfect = hasKeyword(attacker, state, 'Infect');

      if (!wasDeclaredBlocked) {
        applyCombatPlayerDamageTriggers(
          state,
          attacker,
          atkStats,
          remainingAtkPower,
          atkPlayer,
          defPlayer
        );
        if (atkLifelink) {
          atkPlayer.life += remainingAtkPower;
          enqueueBoardTriggers(state, atkPlayerId, 'ON_GAIN_LIFE');
        }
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
            {
              hasDeathtouch: atkDeathtouch && assigned > 0,
              hasWither: atkWither,
              hasInfect: atkInfect,
              sourceCard: attacker.card,
              sourceKeywords: atkStats.keywords,
            }
          );
          remainingAtkPower -= assigned;
          totalDealt += dealt;
        }

        if (atkTrample && remainingAtkPower > 0) {
          applyCombatPlayerDamageTriggers(
            state,
            attacker,
            atkStats,
            remainingAtkPower,
            atkPlayer,
            defPlayer
          );
          totalDealt += remainingAtkPower;
        } else if (effectiveBlockers.length === 0) {
          addLog(
            state,
            `${attacker.card.name} remains blocked (CR 509.1h) and deals no combat damage.`,
            'combat'
          );
        }

        if (atkLifelink && totalDealt > 0) {
          atkPlayer.life += totalDealt;
          enqueueBoardTriggers(state, atkPlayerId, 'ON_GAIN_LIFE');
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
          {
            hasDeathtouch: hasKeyword(blk, state, 'Deathtouch'),
            hasWither: hasKeyword(blk, state, 'Wither'),
            hasInfect: hasKeyword(blk, state, 'Infect'),
            sourceCard: blk.card,
            sourceKeywords: blkStats.keywords,
          }
        );
        if (blkDealt > 0 && hasKeyword(blk, state, 'Lifelink')) {
          defPlayer.life += blkDealt;
          enqueueBoardTriggers(state, defPlayerId, 'ON_GAIN_LIFE');
        }
      }
    }
  }

  state.combat.firstStrikeDealtIds = Array.from(dealtFirstStrike);
  checkStateBasedActions(state);
}

function finishCombatAndEnterMain2(state: GameState): void {
  // CR 702.147: Decayed — sacrifice attacking creatures with Decayed at end of combat
  const atkPlayer = state.players[state.activePlayerId];
  const decayedAttackers = state.combat.attackers
    .map((id) => atkPlayer.battlefield.find((c) => c.instanceId === id))
    .filter(
      (c): c is CardInstance =>
        Boolean(c) && hasKeyword(c!, state, 'Decayed')
    );
  if (decayedAttackers.length > 0) {
    movePermanentsOffBattlefieldSimultaneously(state, decayedAttackers, 'graveyard');
    addLog(
      state,
      `Decayed: ${decayedAttackers.map((c) => c.card.name).join(', ')} sacrificed at end of combat.`,
      'combat'
    );
  }
  state.combat = resetCombatTracking();
  state.phase = 'main2';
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

    finishCombatAndEnterMain2(state);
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

    finishCombatAndEnterMain2(state);
    return;
  }

  // stage === 'normal_done': leave combat and enter Postcombat Main Phase (Main 2)
  finishCombatAndEnterMain2(state);
}

function emptyAllManaPools(state: GameState): void {
  state.players[0].manaPool = emptyManaPool();
  state.players[1].manaPool = emptyManaPool();
}

function beginPrecombatMainPhase(state: GameState): void {
  state.phase = 'main1';
  const active = state.players[state.activePlayerId];
  // Scheduled next_main_phase delayed triggers (e.g. Mana Drain)
  if (state.delayedTriggers && state.delayedTriggers.length > 0) {
    const mainTriggers = state.delayedTriggers.filter(
      (dt) => dt.when === 'next_main_phase' && dt.controllerId === state.activePlayerId
    );
    state.delayedTriggers = state.delayedTriggers.filter(
      (dt) => !(dt.when === 'next_main_phase' && dt.controllerId === state.activePlayerId)
    );
    for (const dt of mainTriggers) {
      if (dt.action === 'add_colorless_mana') {
        const amt = dt.count ?? 1;
        active.manaPool.C += amt;
        addLog(state, `${dt.sourceName}: ${active.name} adds {C} x${amt}.`, 'trigger');
      }
    }
  }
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
      perm.tempBasePower = undefined;
      perm.tempBaseToughness = undefined;
      perm.tempIsCreature = false;
      perm.tempSubtypes = undefined;
      perm.tempAllCreatureTypes = false;
      perm.tempLoseAllCreatureTypes = false;
      perm.tempLoseAllAbilities = false;
      perm.regeneratedThisTurn = 0;
      perm.crewedUntilEndOfTurn = false;
      perm.isSaddled = false;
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

  let nextActive: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
  state.loseAtEndOfThisTurn = false;
  if (state.extraTurnsQueue && state.extraTurnsQueue.length > 0) {
    const extra = state.extraTurnsQueue.shift()!;
    nextActive = extra.playerId;
    if (extra.loseAtEndStep) {
      state.loseAtEndOfThisTurn = true;
    }
    addLog(
      state,
      `Extra Turn: ${state.players[nextActive].name} takes their extra turn!`,
      'trigger'
    );
  }
  if ((state.players[nextActive].skipNextTurns ?? 0) > 0) {
    state.players[nextActive].skipNextTurns = (state.players[nextActive].skipNextTurns ?? 1) - 1;
    addLog(
      state,
      `${state.players[nextActive].name} skips their turn.`,
      'info'
    );
    nextActive = nextActive === 0 ? 1 : 0;
  }
  state.activePlayerId = nextActive;
  state.turnNumber += 1;
  state.stats.turnsPlayed = state.turnNumber;
  state.turnTrackers = createFreshTurnTrackers();
  state.combat = resetCombatTracking();
  state.combatBeginPriorityPassed = false;
  state.attackersDeclaredPaused = false;
  state.blockersDeclaredPaused = false;
  state.extraCombatPhases = 0;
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
      // CR 502.1: Phasing happens simultaneously at the beginning of Untap step
      for (const perm of active.battlefield) {
        if (perm.phasedOut) {
          perm.phasedOut = false;
          addLog(state, `${perm.card.name} phases in.`, 'info');
        } else if (hasKeyword(perm, state, 'Phasing')) {
          perm.phasedOut = true;
          addLog(state, `${perm.card.name} phases out.`, 'info');
        }
      }
      for (const perm of active.battlefield) {
        if (perm.phasedOut) continue;
        tryUntapPermanent(state, perm, true);
        perm.summoningSick = false;
        perm.loyaltyUsedThisTurn = false;
      }
      active.landsPlayedThisTurn = 0;
      state.phase = 'upkeep';

      // Upkeep keyword triggers: Vanishing, Fading, Suspend, Rebound
      for (const perm of [...active.battlefield]) {
        if (perm.phasedOut) continue;
        const kws = getEffectiveStats(perm, state).keywords;
        const hasVanishing = kws.some((k) => /^vanishing\b/i.test(k));
        if (hasVanishing && getCounterCount(perm.counters, 'time') > 0) {
          removeCountersFromRecord(perm.counters, 1, 'time');
          const left = getCounterCount(perm.counters, 'time');
          addLog(
            state,
            `Vanishing: removed a time counter from ${perm.card.name} (${left} remaining).`,
            'trigger'
          );
          if (left <= 0) {
            addLog(state, `Vanishing: ${perm.card.name} is sacrificed!`, 'trigger');
            movePermanentOffBattlefield(state, perm, 'graveyard');
            continue;
          }
        }
        const hasFading = kws.some((k) => /^fading\b/i.test(k));
        if (hasFading) {
          if (getCounterCount(perm.counters, 'fade') > 0) {
            removeCountersFromRecord(perm.counters, 1, 'fade');
            addLog(
              state,
              `Fading: removed a fade counter from ${perm.card.name} (${getCounterCount(perm.counters, 'fade')} remaining).`,
              'trigger'
            );
          } else {
            addLog(state, `Fading: ${perm.card.name} has no fade counters and is sacrificed!`, 'trigger');
            movePermanentOffBattlefield(state, perm, 'graveyard');
          }
        }
      }

      // CR 702.62: Suspend — remove a time counter on upkeep; when 0, cast without paying mana cost!
      for (const exCard of [...active.exile]) {
        if (exCard.suspended && getCounterCount(exCard.counters, 'time') > 0) {
          removeCountersFromRecord(exCard.counters, 1, 'time');
          const rem = getCounterCount(exCard.counters, 'time');
          addLog(
            state,
            `Suspend: removed a time counter from ${exCard.card.name} (${rem} remaining).`,
            'trigger'
          );
          if (rem <= 0) {
            active.exile = active.exile.filter((c) => c.instanceId !== exCard.instanceId);
            exCard.suspended = false;
            exCard.zone = 'stack';
            exCard.controllerId = state.activePlayerId;
            if (exCard.card.types.includes('Creature')) {
              exCard.tempKeywords.push('Haste');
            }
            const spAb = exCard.parsedAbilities.find((a) => a.kind === 'spell_effect');
            const reqs = spAb?.targets ?? [];
            const autoTargets = reqs.length
              ? selectAutoTargetsForTrigger(state, state.activePlayerId, exCard, spAb!, reqs).chosen
              : [];
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: exCard.instanceId,
              controllerId: state.activePlayerId,
              title: `${exCard.card.name} (Suspend)`,
              card: exCard.card,
              kind: 'spell',
              spellInstance: exCard,
              effects: spAb?.effects ?? [],
              targetIds: autoTargets,
              targetRequirements: reqs,
            });
            addLog(
              state,
              `Suspend completes! ${active.name} casts ${exCard.card.name} without paying its mana cost!`,
              'trigger'
            );
          }
        } else if (exCard.reboundPending) {
          // CR 702.88: Rebound — cast from exile without paying its mana cost at upkeep
          active.exile = active.exile.filter((c) => c.instanceId !== exCard.instanceId);
          exCard.reboundPending = false;
          exCard.zone = 'stack';
          exCard.controllerId = state.activePlayerId;
          const spAb = exCard.parsedAbilities.find((a) => a.kind === 'spell_effect');
          const reqs = spAb?.targets ?? [];
          const autoTargets = reqs.length
            ? selectAutoTargetsForTrigger(state, state.activePlayerId, exCard, spAb!, reqs).chosen
            : [];
          state.stack.push({
            stackId: `stk_${state.nextUid++}`,
            sourceInstanceId: exCard.instanceId,
            controllerId: state.activePlayerId,
            title: `${exCard.card.name} (Rebound)`,
            card: exCard.card,
            kind: 'spell',
            spellInstance: exCard,
            effects: spAb?.effects ?? [],
            targetIds: autoTargets,
            targetRequirements: reqs,
          });
          addLog(
            state,
            `Rebound: ${active.name} casts ${exCard.card.name} from exile without paying its mana cost!`,
            'trigger'
          );
        }
      }

      if (state.delayedTriggers && state.delayedTriggers.length > 0) {
        const upkeepTriggers = state.delayedTriggers.filter(
          (dt) => dt.when === 'next_upkeep' && dt.controllerId === state.activePlayerId
        );
        state.delayedTriggers = state.delayedTriggers.filter(
          (dt) => !(dt.when === 'next_upkeep' && dt.controllerId === state.activePlayerId)
        );
        for (const dt of upkeepTriggers) {
          if (dt.action === 'draw_cards') {
            const cnt = dt.count ?? 1;
            drawCardsForPlayer(state, dt.controllerId, cnt);
            addLog(state, `${dt.sourceName}: ${state.players[dt.controllerId].name} draws ${cnt} card(s).`, 'trigger');
          } else if (dt.action === 'pay_or_lose' && dt.manaCost) {
            const p = state.players[dt.controllerId];
            const plan = planManaPayment(dt.manaCost, p);
            if (plan.playable) {
              for (const srcId of plan.tappedSourceIds) {
                const perm = p.battlefield.find((b) => b.instanceId === srcId);
                if (perm) perm.tapped = true;
              }
              p.manaPool = plan.remainingPool;
              addLog(state, `${p.name} pays ${dt.manaCost} for ${dt.sourceName}.`, 'trigger');
            } else {
              addLog(
                state,
                `${p.name} cannot pay ${dt.manaCost} for ${dt.sourceName} and loses the game!`,
                'trigger'
              );
              state.winnerId = dt.controllerId === 0 ? 1 : 0;
            }
          }
        }
      }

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
        !p.phasedOut &&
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
          if (perm.phasedOut) continue;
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

      const trackers = ensureTurnTrackers(state);
      trackers.attackedThisTurn[state.activePlayerId] = true;
      const defPlayerId: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;
      const defPlayer = state.players[defPlayerId];

      const attackingPerms = state.combat.attackers
        .map((id) => active.battlefield.find((c) => c.instanceId === id))
        .filter((c): c is CardInstance => Boolean(c) && !c!.phasedOut);

      for (const perm of attackingPerms) {
        if (!hasKeyword(perm, state, 'Vigilance')) {
          perm.tapped = true;
        }
        enqueueTriggersForPermanent(state, perm, 'ON_ATTACK');
      }

      // CR 702.83: Exalted — if exactly one creature attacks alone, +1/+1 per Exalted permanent
      if (attackingPerms.length === 1) {
        const exaltedCount = active.battlefield.filter(
          (p) => !p.phasedOut && hasKeyword(p, state, 'Exalted')
        ).length;
        if (exaltedCount > 0) {
          attackingPerms[0].tempPowerMod += exaltedCount;
          attackingPerms[0].tempToughnessMod += exaltedCount;
          addLog(
            state,
            `Exalted (${exaltedCount}): ${attackingPerms[0].card.name} gets +${exaltedCount}/+${exaltedCount} until end of turn!`,
            'trigger'
          );
        }
      }

      // Attacking keyword triggers: Battle Cry, Melee, Dethrone, Training, Mentor, Annihilator
      const maxAttackerPower = Math.max(
        0,
        ...attackingPerms.map((a) => getEffectiveStats(a, state).power)
      );
      for (const perm of attackingPerms) {
        const stats = getEffectiveStats(perm, state);
        const kwsLower = stats.keywords.map((k) => k.toLowerCase());

        // CR 702.91: Battle cry — each other attacking creature gets +1/+0
        if (kwsLower.includes('battle cry')) {
          for (const other of attackingPerms) {
            if (other.instanceId !== perm.instanceId) {
              other.tempPowerMod += 1;
            }
          }
          if (attackingPerms.length > 1) {
            addLog(
              state,
              `Battle cry (${perm.card.name}): other attacking creatures get +1/+0 until end of turn.`,
              'trigger'
            );
          }
        }

        // CR 702.121: Melee — +1/+1 for attacking opponent
        if (kwsLower.includes('melee')) {
          perm.tempPowerMod += 1;
          perm.tempToughnessMod += 1;
          addLog(state, `Melee: ${perm.card.name} gets +1/+1 until end of turn.`, 'trigger');
        }

        // CR 702.105: Dethrone — +1/+1 counter if defending player has >= life
        if (kwsLower.includes('dethrone') && defPlayer.life >= active.life) {
          addCounterToRecord(perm.counters, '+1/+1', 1);
          addLog(state, `Dethrone: ${perm.card.name} gets a +1/+1 counter!`, 'trigger');
        }

        // CR 702.149: Training — +1/+1 counter if another attacker has greater power
        if (kwsLower.includes('training') && maxAttackerPower > stats.power) {
          addCounterToRecord(perm.counters, '+1/+1', 1);
          addLog(state, `Training: ${perm.card.name} gets a +1/+1 counter!`, 'trigger');
        }

        // CR 702.134: Mentor — put a +1/+1 counter on another attacker with lesser power
        if (kwsLower.includes('mentor')) {
          const trainee = attackingPerms.find(
            (o) =>
              o.instanceId !== perm.instanceId &&
              getEffectiveStats(o, state).power < stats.power
          );
          if (trainee) {
            addCounterToRecord(trainee.counters, '+1/+1', 1);
            addLog(
              state,
              `Mentor (${perm.card.name}): puts a +1/+1 counter on ${trainee.card.name}!`,
              'trigger'
            );
          }
        }

        // CR 702.86: Annihilator N — defending player sacrifices N permanents
        const annihilatorN = getNumericKeywordTotal(stats.keywords, 'annihilator');
        if (annihilatorN > 0) {
          state.stack.push({
            stackId: `stk_${state.nextUid++}`,
            sourceInstanceId: perm.instanceId,
            controllerId: state.activePlayerId,
            title: `${perm.card.name} — Annihilator ${annihilatorN}`,
            card: perm.card,
            kind: 'triggered',
            effects: [
              {
                type: 'ANNIHILATOR_SACRIFICE',
                count: annihilatorN,
                defenderId: defPlayerId,
              },
            ],
            targetIds: [],
            targetRequirements: [],
          });
          addLog(
            state,
            `Annihilator ${annihilatorN} triggers for ${perm.card.name}!`,
            'trigger'
          );
        }
      }

      addLog(
        state,
        `${active.name} attacks with ${state.combat.attackers.length} creature(s).`,
        'combat'
      );
      autoAdvanceStack(state);
      // CR 508.2: Pause in Declare Attackers if triggers remain on stack, pendingChoice is open, stop is set, or Full Control with instant play
      if (
        state.stack.length > 0 ||
        state.pendingChoice ||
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
      // Monarch end-step card draw (CR 722.2)
      if (state.monarchPlayerId === state.activePlayerId) {
        drawCardsForPlayer(state, state.activePlayerId, 1);
        addLog(state, `Monarch: ${active.name} draws a card at end step.`, 'trigger');
      }
      // Final Fortune end-step loss check
      if (state.loseAtEndOfThisTurn) {
        state.winnerId = state.activePlayerId === 0 ? 1 : 0;
        state.winReason = `${active.name} loses the game at the end of their extra turn!`;
        addLog(state, state.winReason, 'info');
        return;
      }
      // Scheduled delayed triggers for next_end_step (e.g. Kiki-Jiki, Zirilan, Necropotence)
      if (state.delayedTriggers && state.delayedTriggers.length > 0) {
        const remaining: typeof state.delayedTriggers = [];
        for (const dt of state.delayedTriggers) {
          if (dt.when !== 'next_end_step' && dt.when !== 'end_of_combat') {
            remaining.push(dt);
            continue;
          }
          if (dt.targetInstanceId) {
            const loc = findCardAnywhere(state, dt.targetInstanceId);
            if (loc) {
              if (dt.action === 'sacrifice' && loc.zone === 'battlefield') {
                movePermanentOffBattlefield(state, loc.card, 'graveyard');
                addLog(state, `${dt.sourceName}: ${loc.card.card.name} sacrificed.`, 'trigger');
              } else if (dt.action === 'destroy' && loc.zone === 'battlefield') {
                movePermanentOffBattlefield(state, loc.card, 'graveyard');
                addLog(state, `${dt.sourceName}: ${loc.card.card.name} destroyed.`, 'trigger');
              } else if (dt.action === 'exile' && loc.zone === 'battlefield') {
                movePermanentOffBattlefield(state, loc.card, 'exile');
                addLog(state, `${dt.sourceName}: ${loc.card.card.name} exiled.`, 'trigger');
              } else if (dt.action === 'return_to_hand' && loc.zone === 'exile') {
                loc.player.exile = loc.player.exile.filter((c) => c.instanceId !== loc.card.instanceId);
                resetCardForZoneChange(state, loc.card, 'hand');
                state.players[loc.card.ownerId].hand.push(loc.card);
                addLog(state, `${dt.sourceName}: ${loc.card.card.name} put into hand at end step.`, 'trigger');
              } else if (dt.action === 'return_from_exile' && loc.zone === 'exile') {
                loc.player.exile = loc.player.exile.filter((c) => c.instanceId !== loc.card.instanceId);
                resetCardForZoneChange(state, loc.card, 'battlefield', { preserveController: true });
                loc.card.controllerId = dt.controllerId;
                enterBattlefield(state, loc.card);
                if (dt.tapped) loc.card.tapped = true;
                if (dt.withPlusOneCounter) addCounterToRecord(loc.card.counters, '+1/+1', 1);
                addLog(state, `${dt.sourceName}: ${loc.card.card.name} returns from exile to the battlefield!`, 'trigger');
              }
            }
          }
        }
        state.delayedTriggers = remaining;
      }
      // End-step delayed triggers for Dash (return to hand), Blitz (sacrifice), Unearth (exile)
      for (const perm of [...active.battlefield]) {
        if (perm.castWithDash) {
          addLog(state, `Dash: ${perm.card.name} returns to ${active.name}'s hand.`, 'trigger');
          movePermanentOffBattlefield(state, perm, 'hand');
        } else if (perm.castWithBlitz) {
          addLog(state, `Blitz: ${perm.card.name} is sacrificed at the beginning of the end step.`, 'trigger');
          movePermanentOffBattlefield(state, perm, 'graveyard');
        } else if (perm.castWithUnearth) {
          addLog(state, `Unearth: ${perm.card.name} is exiled at the beginning of the end step.`, 'trigger');
          movePermanentOffBattlefield(state, perm, 'exile');
        }
      }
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

      const typecycAb = cardInst.parsedAbilities.find(
        (a) => a.kind === 'hand_typecycling'
      );

      player.hand.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'graveyard');
      state.players[cardInst.ownerId].graveyard.push(cardInst);
      addLog(
        state,
        `${player.name} ${typecycAb ? 'typecycles' : 'cycles'} ${cardInst.card.name}.`,
        'action'
      );
      // Enqueue "When you cycle ~" triggers (e.g. Titanoth Rex, Void Beckoner, Splendor Mare)
      enqueueTriggersForPermanent(state, cardInst, 'ON_CYCLE_SELF', action.playerId);

      if (typecycAb && typecycAb.typecyclingFilter) {
        const rawF = typecycAb.typecyclingFilter;
        const typeFilter: LibraryCardFilter =
          rawF === 'basic_land'
            ? { kind: 'basic_land', label: 'basic land' }
            : ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].includes(rawF)
            ? { kind: 'subtype', subtypes: [rawF], label: rawF }
            : {
                kind: 'custom_types',
                cardTypes: [rawF],
                subtypes: [rawF],
                label: rawF,
              };
        executeEffectAtoms(
          state,
          action.playerId,
          cardInst.instanceId,
          cardInst.card,
          [
            {
              type: 'SEARCH_LIBRARY',
              filter: typeFilter,
              destination: 'hand',
              reveal: true,
            },
          ],
          []
        );
      } else {
        drawCardsForPlayer(state, action.playerId, 1);
      }
      autoAdvanceStack(state, action.playerId);
      return state;
    }
    case 'CAST_SPELL': {
      const fromZone = action.fromZone ?? 'hand';
      const player = state.players[action.playerId];
      const sourceArr =
        fromZone === 'graveyard'
          ? player.graveyard
          : fromZone === 'exile'
          ? player.exile
          : player.hand;
      const idx = sourceArr.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = sourceArr[idx];

      // Compute Convoke / Delve / Improvise generic cost reduction if provided
      const cardKws = [
        ...(cardInst.card.keywords ?? []),
        ...cardInst.parsedAbilities
          .filter((a) => a.kind === 'static_keyword')
          .flatMap((a) => a.keywords ?? []),
      ].map((k) => k.toLowerCase());

      let extraReduction = 0;
      const validConvokePerms: CardInstance[] = [];
      if (cardKws.includes('convoke') && action.convokeTapIds?.length) {
        for (const id of action.convokeTapIds) {
          const p = player.battlefield.find(
            (b) => b.instanceId === id && !b.tapped && !b.phasedOut && isPermanentCreature(b)
          );
          if (p) validConvokePerms.push(p);
        }
        extraReduction += validConvokePerms.length;
      }
      const validDelveCards: CardInstance[] = [];
      if (cardKws.includes('delve') && action.delveExileIds?.length) {
        for (const id of action.delveExileIds) {
          const g = player.graveyard.find(
            (c) => c.instanceId === id && c.instanceId !== cardInst.instanceId
          );
          if (g) validDelveCards.push(g);
        }
        extraReduction += validDelveCards.length;
      }
      const validImprovisePerms: CardInstance[] = [];
      if (cardKws.includes('improvise') && action.improviseTapIds?.length) {
        for (const id of action.improviseTapIds) {
          const p = player.battlefield.find(
            (b) =>
              b.instanceId === id &&
              !b.tapped &&
              !b.phasedOut &&
              b.card.types.includes('Artifact')
          );
          if (p) validImprovisePerms.push(p);
        }
        extraReduction += validImprovisePerms.length;
      }

      const check = canPlayCard(state, action.playerId, cardInst, fromZone, {
        evoke: action.evoke,
        dash: action.dash,
        blitz: action.blitz,
        escape: action.escape,
        jumpStart: action.jumpStart,
        faceDown: action.faceDown,
        extraGenericReduction: extraReduction,
      });
      if (!check.playable) return state;

      const xVal = Math.max(0, action.xValue ?? 0);
      const spellEffect = action.faceDown
        ? undefined
        : cardInst.parsedAbilities.find((a) => a.kind === 'spell_effect');
      let effectsToRun: EffectAtom[] = spellEffect?.effects ?? [];
      let reqsToUse: TargetRequirement[] = spellEffect?.targets ?? [];
      let chosenTargets: string[] = action.targetIds ?? [];
      let modeSegments: StackItem['modeSegments'] = undefined;

      if (spellEffect?.modes && spellEffect.modes.length > 0) {
        const bounds = resolveEffectiveModalBounds(
          spellEffect.modalConfig,
          spellEffect.modes.length,
          xVal
        );
        let rawModeIndices: number[];
        if (action.modeIndices !== undefined) {
          rawModeIndices = [...action.modeIndices];
        } else if (action.modeIndex !== undefined) {
          rawModeIndices = [action.modeIndex];
        } else {
          // Fallback: pick first minModes legal modes
          rawModeIndices = [];
          for (let i = 0; i < spellEffect.modes.length && rawModeIndices.length < bounds.minModes; i++) {
            if (isModeLegalForX(state, action.playerId, spellEffect.modes[i], cardInst, xVal)) {
              rawModeIndices.push(i);
            }
          }
        }

        // Validate mode count & indices against card's modal rules
        if (
          rawModeIndices.length < bounds.minModes ||
          rawModeIndices.length > bounds.maxModes
        ) {
          return state;
        }
        for (const mIdx of rawModeIndices) {
          if (mIdx < 0 || mIdx >= spellEffect.modes.length) return state;
        }
        if (!bounds.allowRepeatModes && new Set(rawModeIndices).size !== rawModeIndices.length) {
          return state;
        }

        // Pair each chosen mode slot with its targets (either via modeTargetGroups or flat targetIds)
        let flatCursor = 0;
        const pairedSlots = rawModeIndices.map((mIdx, slotIdx) => {
          const mode = spellEffect.modes![mIdx];
          let segTargets: string[];
          if (action.modeTargetGroups && action.modeTargetGroups[slotIdx] !== undefined) {
            segTargets = [...action.modeTargetGroups[slotIdx]];
          } else {
            segTargets = [];
            for (let rIdx = 0; rIdx < mode.targets.length; rIdx++) {
              const tid = chosenTargets[flatCursor];
              if (tid !== undefined) {
                segTargets.push(tid);
              }
              flatCursor++;
            }
          }
          return { mIdx, slotIdx, mode, segTargets };
        });

        // Validate all targets per mode slot against current board & X value
        for (const slot of pairedSlots) {
          const reqs = slot.mode.targets;
          if (reqs.length === 1 && reqs[0].maxTargets !== undefined) {
            const req = reqs[0];
            const maxAllowed =
              req.maxTargets === 'X' ? xVal : Math.max(0, req.maxTargets ?? 1);
            const minAllowed = req.minTargets ?? (req.optional ? 0 : 1);
            if (
              slot.segTargets.length < minAllowed ||
              slot.segTargets.length > maxAllowed
            ) {
              return state;
            }
            if (new Set(slot.segTargets).size !== slot.segTargets.length) {
              return state;
            }
            const legal = getValidTargets(
              state,
              action.playerId,
              req,
              cardInst.instanceId,
              cardInst.card,
              xVal
            );
            for (const tid of slot.segTargets) {
              if (!legal.includes(tid)) return state;
            }
          } else {
            for (let rIdx = 0; rIdx < reqs.length; rIdx++) {
              const req = reqs[rIdx];
              const tid = slot.segTargets[rIdx];
              if (!tid) {
                if (!req.optional && req.minTargets !== 0) return state;
                continue;
              }
              const legal = getValidTargets(
                state,
                action.playerId,
                req,
                cardInst.instanceId,
                cardInst.card,
                xVal
              );
              if (!legal.includes(tid)) return state;
            }
          }
        }

        // CR 700.2d / 608.2c: Modes resolve in the order printed on the card (stable sort by mode index)
        const orderedSlots = [...pairedSlots].sort(
          (a, b) => a.mIdx - b.mIdx || a.slotIdx - b.slotIdx
        );
        modeSegments = orderedSlots.map((slot) => ({
          modeIndex: slot.mIdx,
          label: slot.mode.label,
          effects: slot.mode.effects,
          targetIds: slot.segTargets,
          targetRequirements: slot.mode.targets,
        }));
        effectsToRun = orderedSlots.flatMap((slot) => slot.mode.effects);
        reqsToUse = orderedSlots.flatMap((slot) => slot.mode.targets);
        chosenTargets = orderedSlots.flatMap((slot) => slot.segTargets);
      } else {
        // Validate all mandatory targets for non-modal spell BEFORE deducting mana or moving the card
        for (let i = 0; i < reqsToUse.length; i++) {
          const req = reqsToUse[i];
          const tid = chosenTargets[i];
          if (!tid) {
            if (!req.optional && req.minTargets !== 0) return state;
            continue;
          }
          const legal = getValidTargets(
            state,
            action.playerId,
            req,
            cardInst.instanceId,
            cardInst.card,
            xVal
          );
          if (!legal.includes(tid)) return state;
        }
      }

      const isKicked = Boolean(action.kicked && check.kickerCost);
      const isBuyback = Boolean(action.buyback && check.buybackCost);
      let totalCostString = check.effectiveBaseCost ?? cardInst.card.manaCost;
      if (isKicked && check.kickerCost) {
        totalCostString = combineManaCosts(totalCostString, check.kickerCost);
      }
      if (isBuyback && check.buybackCost) {
        totalCostString = combineManaCosts(totalCostString, check.buybackCost);
      }

      const payment = planManaPayment(totalCostString, player, undefined, xVal);
      if (!payment.playable) return state;

      // Pay Escape exile cost or Jump-start discard cost
      const isEscape = Boolean(
        fromZone === 'graveyard' &&
          (action.escape ||
            (!cardInst.parsedAbilities.some((a) => a.kind === 'alt_cost_flashback') &&
              cardInst.parsedAbilities.some((a) => a.kind === 'alt_cost_escape')))
      );
      const isJumpStart = Boolean(
        fromZone === 'graveyard' &&
          (action.jumpStart ||
            (!cardInst.parsedAbilities.some((a) => a.kind === 'alt_cost_flashback') &&
              !isEscape &&
              cardInst.parsedAbilities.some((a) => a.kind === 'alt_cost_jump_start')))
      );

      for (const srcId of payment.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      for (const p of validConvokePerms) p.tapped = true;
      for (const p of validImprovisePerms) p.tapped = true;
      if (validDelveCards.length > 0) {
        const delveIds = new Set(validDelveCards.map((c) => c.instanceId));
        player.graveyard = player.graveyard.filter((c) => !delveIds.has(c.instanceId));
        for (const d of validDelveCards) {
          resetCardForZoneChange(state, d, 'exile');
          state.players[d.ownerId].exile.push(d);
        }
      }
      player.manaPool = payment.remainingPool;

      const updatedIdx = sourceArr.findIndex((c) => c.instanceId === cardInst.instanceId);
      if (updatedIdx >= 0) sourceArr.splice(updatedIdx, 1);

      if (isEscape) {
        const escAb = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_escape');
        const needExile = escAb?.altParam ?? 3;
        const exiledForEsc = player.graveyard.splice(0, needExile);
        for (const e of exiledForEsc) {
          resetCardForZoneChange(state, e, 'exile');
          state.players[e.ownerId].exile.push(e);
        }
      }
      if (isJumpStart && player.hand.length > 0) {
        const d = player.hand.pop()!;
        resetCardForZoneChange(state, d, 'graveyard');
        state.players[d.ownerId].graveyard.push(d);
      }

      const wasForetold = fromZone === 'exile' && cardInst.foretoldTurn !== undefined;
      const wasPlotted = fromZone === 'exile' && cardInst.plottedTurn !== undefined;

      resetCardForZoneChange(state, cardInst, 'stack', {
        preserveController: true,
      });
      cardInst.controllerId = action.playerId;
      cardInst.castXValue = xVal;
      cardInst.wasKicked = isKicked;
      cardInst.castFromFlashback =
        fromZone === 'graveyard' && !isEscape && !isJumpStart;
      cardInst.castWithEvoke = Boolean(action.evoke);
      cardInst.castWithDash = Boolean(action.dash);
      cardInst.castWithBlitz = Boolean(action.blitz);
      cardInst.castWithBuyback = isBuyback;
      cardInst.castWithJumpStart = isJumpStart;

      if (action.faceDown) {
        cardInst.isFaceDown = true;
        cardInst.faceDownKind = action.faceDown;
        const turnUpAb = cardInst.parsedAbilities.find(
          (a) =>
            a.kind ===
            (action.faceDown === 'disguise' ? 'alt_cost_disguise' : 'alt_cost_morph')
        );
        cardInst.faceDownTurnUpCost = turnUpAb?.altCost ?? cardInst.card.manaCost;
      }

      const trackers = ensureTurnTrackers(state);
      const priorSpellsThisTurn = trackers.spellsCastThisTurn;
      trackers.spellsCastThisTurn += 1;
      state.stats.spellsCast[action.playerId] += 1;
      if (!player.castSpellNames) player.castSpellNames = [];
      player.castSpellNames.push(cardInst.card.name);

      const spellStackId = `stk_${state.nextUid++}`;
      const tags: string[] = [];
      if (isKicked) tags.push('Kicked');
      if (isBuyback) tags.push('Buyback');
      if (action.evoke) tags.push('Evoke');
      if (action.dash) tags.push('Dash');
      if (action.blitz) tags.push('Blitz');
      if (isEscape) tags.push('Escape');
      if (isJumpStart) tags.push('Jump-start');
      if (cardInst.castFromFlashback) tags.push('Flashback');
      if (wasForetold) tags.push('Foretell');
      if (wasPlotted) tags.push('Plot');
      if (action.faceDown) tags.push(action.faceDown === 'disguise' ? 'Disguise' : 'Morph');

      const displayTitle = action.faceDown
        ? `Face-down Creature (${action.faceDown === 'disguise' ? 'Disguise' : 'Morph'})`
        : `${cardInst.card.name}${tags.length ? ` (${tags.join(', ')})` : ''}`;

      state.stack.push({
        stackId: spellStackId,
        sourceInstanceId: cardInst.instanceId,
        controllerId: action.playerId,
        title: displayTitle,
        card: cardInst.card,
        kind: 'spell',
        spellInstance: cardInst,
        effects: effectsToRun,
        targetIds: chosenTargets,
        targetRequirements: reqsToUse,
        ...(modeSegments ? { modeSegments } : {}),
        xValue: xVal,
        wasKicked: isKicked,
      });

      addLog(
        state,
        `${player.name} casts ${action.faceDown ? 'a face-down creature' : cardInst.card.name}${
          check.hasX ? ` (X=${xVal})` : ''
        }${modeSegments && modeSegments.length > 0 ? ` [${modeSegments.length} mode${modeSegments.length > 1 ? 's' : ''}]` : ''}${
          tags.length ? ` [${tags.join(', ')}]` : ''
        }.`,
        'action'
      );

      // CR 702.21: Enqueue Ward triggers for any opponent permanents targeted
      enqueueWardTriggersForTargets(state, action.playerId, spellStackId, chosenTargets);

      if (!action.faceDown) {
        // CR 702.40: Storm — copy spell for each other spell cast earlier this turn!
        if (cardKws.includes('storm') && priorSpellsThisTurn > 0) {
          for (let i = 0; i < priorSpellsThisTurn; i++) {
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: cardInst.instanceId,
              controllerId: action.playerId,
              title: `${cardInst.card.name} (Storm copy #${i + 1})`,
              card: cardInst.card,
              kind: 'triggered',
              effects: effectsToRun,
              targetIds: chosenTargets,
              targetRequirements: reqsToUse,
              xValue: xVal,
              wasKicked: isKicked,
            });
          }
          addLog(
            state,
            `Storm (${priorSpellsThisTurn}): ${priorSpellsThisTurn} copy(ies) of ${cardInst.card.name} placed on the stack!`,
            'trigger'
          );
        }

        // CR 702.69: Gravestorm — copy spell for each permanent put into graveyard this turn
        if (cardKws.includes('gravestorm') && trackers.permanentsDiedThisTurn > 0) {
          for (let i = 0; i < trackers.permanentsDiedThisTurn; i++) {
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: cardInst.instanceId,
              controllerId: action.playerId,
              title: `${cardInst.card.name} (Gravestorm copy #${i + 1})`,
              card: cardInst.card,
              kind: 'triggered',
              effects: effectsToRun,
              targetIds: chosenTargets,
              targetRequirements: reqsToUse,
              xValue: xVal,
              wasKicked: isKicked,
            });
          }
          addLog(
            state,
            `Gravestorm (${trackers.permanentsDiedThisTurn}): ${trackers.permanentsDiedThisTurn} copy(ies) of ${cardInst.card.name} placed on the stack!`,
            'trigger'
          );
        }

        // CR 702.85: Cascade — exile until nonland with strictly lesser MV and cast free
        const cascadeCount = cardKws.filter((k) => k === 'cascade').length;
        for (let c = 0; c < cascadeCount; c++) {
          const mv = cardInst.card.manaValue ?? parseManaCost(cardInst.card.manaCost).cmc;
          state.stack.push({
            stackId: `stk_${state.nextUid++}`,
            sourceInstanceId: cardInst.instanceId,
            controllerId: action.playerId,
            title: `${cardInst.card.name} — Cascade`,
            card: cardInst.card,
            kind: 'triggered',
            effects: [{ type: 'CASCADE', sourceManaValue: mv }],
            targetIds: [],
            targetRequirements: [],
          });
          addLog(state, `Cascade triggers for ${cardInst.card.name} (MV ${mv})!`, 'trigger');
        }

        // Enqueue ON_CAST_SELF triggers (e.g. Hydroid Krasis, Ulamog) on top of the spell on the stack!
        enqueueTriggersForPermanent(state, cardInst, 'ON_CAST_SELF', action.playerId);

        // Heroic / Valiant: own permanent targeted by your spell
        for (const tid of chosenTargets) {
          if (!tid || tid.startsWith('player_')) continue;
          const ownTarget = player.battlefield.find(
            (b) => b.instanceId === tid && !b.phasedOut
          );
          if (ownTarget) {
            enqueueTriggersForPermanent(state, ownTarget, 'ON_TARGETED_BY_OWN_SPELL');
          }
        }

        // Magecraft / Instant or Sorcery triggers
        if (
          cardInst.card.types.includes('Instant') ||
          cardInst.card.types.includes('Sorcery')
        ) {
          enqueueBoardTriggers(state, action.playerId, 'ON_CAST_INSTANT_SORCERY');
        }

        if (!cardInst.card.types.includes('Creature')) {
          enqueueBoardTriggers(state, action.playerId, 'ON_CAST_NONCREATURE');
        }

        enqueueBoardTriggers(state, action.playerId, 'ON_CAST_ANY_SPELL');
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
        const legal = getValidTargets(
          state,
          action.playerId,
          req,
          perm.instanceId,
          perm.card
        );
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
        manaScaleMultiplier = player.battlefield.filter(
          (p) => !p.phasedOut && cardHasSubtype(p.card, addMana.scaleBySubtype!)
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
          const effectiveOptions = getEffectiveAddManaOptions(
            addMana,
            sourceInstanceIdBeforeCost,
            [state.players[0].exile, state.players[1].exile]
          );
          let optIdx = action.manaChoiceIndex;
          if (optIdx === undefined) {
            if (effectiveOptions.length > 1) {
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
              for (let i = 0; i < effectiveOptions.length; i++) {
                const score = effectiveOptions[i].reduce(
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
          const chosen = effectiveOptions[optIdx] ?? effectiveOptions[0] ?? ['C'];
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

      const abilityStackId = `stk_${state.nextUid++}`;
      const effectiveAbilityEffects =
        ability.effects.length > 0
          ? ability.effects
          : ability.modes && ability.modes.length > 0
          ? ability.modes[0].effects
          : [];
      state.stack.push({
        stackId: abilityStackId,
        sourceInstanceId: sourceInstanceIdBeforeCost,
        controllerId: action.playerId,
        title: `${perm.card.name} ability`,
        card: perm.card,
        kind: 'activated',
        sourceLki: sourceLkiBeforeCost,
        effects: effectiveAbilityEffects,
        targetIds: chosenTargets,
        targetRequirements: reqs,
      });
      addLog(
        state,
        `${player.name} activates ${perm.card.name}: ${ability.rawText.replace(/~/g, perm.card.name)}`,
        'action'
      );

      // CR 702.21: Ward triggers against opponent activated abilities too
      enqueueWardTriggersForTargets(state, action.playerId, abilityStackId, chosenTargets);

      checkStateBasedActions(state);
      const hasInteractiveSearch =
        !player.isAi &&
        effectiveAbilityEffects.some(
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
          finishSpellToPostStackZone(state, removed.spellInstance, true);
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
      } else if (choice.kind === 'surveil') {
        const gySet = new Set(action.graveyardIds ?? action.bottomIds ?? []);
        const topSlice = player.library.splice(0, choice.count);
        const keepTop = topSlice.filter((c) => !gySet.has(c.instanceId));
        const sendGy = topSlice.filter((c) => gySet.has(c.instanceId));
        player.library.unshift(...keepTop);
        for (const g of sendGy) {
          resetCardForZoneChange(state, g, 'graveyard');
          player.graveyard.push(g);
        }
        addLog(
          state,
          `${player.name} surveils ${choice.count} (${keepTop.length} top, ${sendGy.length} graveyard).`,
          'action'
        );
      } else if (choice.kind === 'ward_pay') {
        const stkIdx = state.stack.findIndex(
          (s) => s.stackId === choice.wardTargetStackId
        );
        if (stkIdx >= 0) {
          const targetItem = state.stack[stkIdx];
          let paid = false;
          if (action.payWard) {
            if (choice.wardKind === 'mana' && choice.wardManaCost) {
              const pay = planManaPayment(choice.wardManaCost, player);
              if (pay.playable) {
                for (const srcId of pay.tappedSourceIds) {
                  const land = player.battlefield.find((b) => b.instanceId === srcId);
                  if (land) land.tapped = true;
                }
                player.manaPool = pay.remainingPool;
                paid = true;
              }
            } else if (choice.wardKind === 'life' && choice.wardLifeAmount) {
              if (player.life >= choice.wardLifeAmount) {
                player.life -= choice.wardLifeAmount;
                paid = true;
              }
            } else if (choice.wardKind === 'discard') {
              const need = choice.wardDiscardCount ?? 1;
              const discIds = new Set(action.discardIds ?? []);
              const chosenDisc = player.hand.filter((c) => discIds.has(c.instanceId));
              if (chosenDisc.length >= need) {
                const toBin = chosenDisc.slice(0, need);
                const binSet = new Set(toBin.map((c) => c.instanceId));
                player.hand = player.hand.filter((c) => !binSet.has(c.instanceId));
                for (const d of toBin) {
                  resetCardForZoneChange(state, d, 'graveyard');
                  state.players[d.ownerId].graveyard.push(d);
                }
                paid = true;
              }
            }
          }
          if (paid) {
            addLog(
              state,
              `${player.name} pays Ward cost for ${targetItem.title}.`,
              'action'
            );
          } else {
            const [countered] = state.stack.splice(stkIdx, 1);
            if (countered.spellInstance && !countered.spellInstance.isToken) {
              finishSpellToPostStackZone(state, countered.spellInstance, true);
            }
            addLog(
              state,
              `${choice.sourceName ?? 'Ward'} counters ${countered.title} (Ward cost unpaid)!`,
              'trigger'
            );
          }
        }
      } else if (choice.kind === 'annihilator_sacrifice') {
        const sacSet = new Set(action.sacrificeIds ?? []);
        let toSac = player.battlefield.filter(
          (p) => !p.phasedOut && sacSet.has(p.instanceId)
        );
        if (toSac.length < choice.count) {
          const remaining = player.battlefield.filter(
            (p) => !p.phasedOut && !sacSet.has(p.instanceId)
          );
          toSac = [...toSac, ...remaining.slice(0, choice.count - toSac.length)];
        }
        toSac = toSac.slice(0, choice.count);
        if (toSac.length > 0) {
          movePermanentsOffBattlefieldSimultaneously(state, toSac, 'graveyard');
          addLog(
            state,
            `Annihilator: ${player.name} sacrifices ${toSac.map((c) => c.card.name).join(', ')}.`,
            'combat'
          );
        }
      } else if (choice.kind === 'riot_choice') {
        const perm = choice.sourceInstanceId
          ? player.battlefield.find((p) => p.instanceId === choice.sourceInstanceId)
          : undefined;
        if (perm) {
          if (action.choiceIndex === 1) {
            if (!perm.tempKeywords.includes('Haste')) {
              perm.tempKeywords.push('Haste');
            }
            addLog(state, `Riot: ${perm.card.name} enters with Haste!`, 'trigger');
          } else {
            addCounterToRecord(perm.counters, '+1/+1', 1);
            addLog(state, `Riot: ${perm.card.name} enters with a +1/+1 counter!`, 'trigger');
          }
        }
      } else if (choice.kind === 'fabricate_choice') {
        const perm = choice.sourceInstanceId
          ? player.battlefield.find((p) => p.instanceId === choice.sourceInstanceId)
          : undefined;
        if (action.choiceIndex === 1) {
          for (let i = 0; i < choice.count; i++) {
            const servo = makeTokenInstance(state, player.id, {
              name: 'Servo',
              power: 1,
              toughness: 1,
              colors: [],
              types: ['Artifact', 'Creature'],
              subtypes: ['Servo'],
            });
            enterBattlefield(state, servo);
          }
          addLog(
            state,
            `Fabricate ${choice.count}: ${player.name} creates ${choice.count} 1/1 Servo token(s)!`,
            'trigger'
          );
        } else if (perm) {
          addCounterToRecord(perm.counters, '+1/+1', choice.count);
          addLog(
            state,
            `Fabricate ${choice.count}: ${perm.card.name} gets ${choice.count} +1/+1 counter(s)!`,
            'trigger'
          );
        }
      } else if (choice.kind === 'discover_choice') {
        const cardId = choice.discoverExiledIds?.[0] ?? choice.cardIds[0];
        const exIdx = player.exile.findIndex((c) => c.instanceId === cardId);
        if (exIdx >= 0) {
          const [card] = player.exile.splice(exIdx, 1);
          if (action.choiceIndex === 0) {
            card.zone = 'stack';
            card.controllerId = player.id;
            const spAb = card.parsedAbilities.find((a) => a.kind === 'spell_effect');
            const reqs = spAb?.targets ?? [];
            const autoTargets = reqs.length
              ? selectAutoTargetsForTrigger(state, player.id, card, spAb!, reqs).chosen
              : [];
            state.stack.push({
              stackId: `stk_${state.nextUid++}`,
              sourceInstanceId: card.instanceId,
              controllerId: player.id,
              title: `${card.card.name} (Discovered)`,
              card: card.card,
              kind: 'spell',
              spellInstance: card,
              effects: spAb?.effects ?? [],
              targetIds: autoTargets,
              targetRequirements: reqs,
            });
            addLog(
              state,
              `Discover: ${player.name} casts ${card.card.name} without paying its mana cost!`,
              'action'
            );
          } else {
            card.zone = 'hand';
            player.hand.push(card);
            addLog(
              state,
              `Discover: ${player.name} puts ${card.card.name} into their hand.`,
              'action'
            );
          }
        }
      } else if (choice.kind === 'exile_from_hand') {
        const eligibleSet = new Set(choice.eligibleCardIds ?? choice.cardIds);
        const requestedIds = Array.from(new Set(action.exileIds ?? [])).filter(
          (id) => eligibleSet.has(id)
        );
        let toExile = player.hand
          .filter((c) => requestedIds.includes(c.instanceId))
          .slice(0, choice.count);

        if (!choice.optional && toExile.length < choice.count) {
          const pickedIds = new Set(toExile.map((c) => c.instanceId));
          const fill = player.hand.filter(
            (c) => eligibleSet.has(c.instanceId) && !pickedIds.has(c.instanceId)
          );
          toExile = [...toExile, ...fill.slice(0, choice.count - toExile.length)];
        }

        if (toExile.length === 0) {
          state.lastEffectAmount = 0;
          addLog(
            state,
            `${player.name} declines to exile a card${
              choice.sourceName ? ` for ${choice.sourceName}` : ''
            }.`,
            'action'
          );
        } else {
          const exileSet = new Set(toExile.map((c) => c.instanceId));
          player.hand = player.hand.filter((c) => !exileSet.has(c.instanceId));
          for (const c of toExile) {
            resetCardForZoneChange(state, c, 'exile');
            if (choice.sourceInstanceId) {
              c.exiledByInstanceId = choice.sourceInstanceId;
            }
            if (choice.faceDown) c.isFaceDown = true;
            player.exile.push(c);
          }
          state.lastEffectAmount = toExile.length;
          addLog(
            state,
            `${player.name} exiles ${toExile
              .map((c) => (choice.faceDown ? 'a card face down' : c.card.name))
              .join(', ')} from hand${
              choice.sourceName ? ` (${choice.sourceName})` : ''
            }.`,
            'action'
          );
        }
      }

      state.pendingChoice = null;

      if (choice.deferredEffects) {
        const def = choice.deferredEffects;
        if (def.effects.length > 0) {
          const hadPendingBefore = Boolean(state.pendingChoice);
          executeEffectAtoms(
            state,
            def.controllerId,
            def.sourceInstanceId,
            def.sourceCard,
            def.effects,
            def.targetIds,
            def.xValue ?? 0,
            def.wasKicked ?? false
          );
          const nextPending = state.pendingChoice as GameState['pendingChoice'];
          if (!hadPendingBefore && nextPending && def.remainingSegments?.length) {
            if (nextPending.deferredEffects) {
              nextPending.deferredEffects.remainingSegments = [
                ...(nextPending.deferredEffects.remainingSegments ?? []),
                ...def.remainingSegments,
              ];
            } else {
              nextPending.deferredEffects = {
                controllerId: def.controllerId,
                sourceInstanceId: def.sourceInstanceId,
                sourceCard: def.sourceCard,
                effects: [],
                targetIds: [],
                remainingSegments: def.remainingSegments,
                xValue: def.xValue,
                wasKicked: def.wasKicked,
              };
            }
          }
        }
        if (!state.pendingChoice && def.remainingSegments && def.remainingSegments.length > 0) {
          executeModeSegments(
            state,
            def.controllerId,
            def.sourceInstanceId,
            def.sourceCard,
            def.remainingSegments,
            def.xValue ?? 0,
            def.wasKicked ?? false
          );
        }
      }

      if (choice.kind === 'mulligan_bottom') {
        beginOpeningTurnIfReady(state);
        return state;
      }

      if (wasCleanup && state.phase === 'end') {
        completeEndOfTurnCleanupAndPass(state);
        return state;
      }

      checkStateBasedActions(state);
      autoAdvanceStack(state, choice.playerId);
      return state;
    }

    // ============== SPECIAL KEYWORD ACTIONS (SUSPEND, FORETELL, PLOT, UNEARTH, TURN FACE UP, CREW, SADDLE) ==============
    case 'SUSPEND_CARD': {
      const player = state.players[action.playerId];
      if (state.winnerId !== null || state.pendingChoice || stackHasSplitSecond(state)) return state;
      const idx = player.hand.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = player.hand[idx];
      const suspAb = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_suspend');
      if (!suspAb?.altCost || !suspAb.altParam) return state;
      const isInstant = cardInst.card.types.includes('Instant') || cardInst.card.keywords?.some((k) => k.toLowerCase() === 'flash');
      const isMain = state.phase === 'main1' || state.phase === 'main2';
      if (!isInstant && (state.activePlayerId !== action.playerId || !isMain || state.stack.length > 0)) {
        return state;
      }
      const pay = planManaPayment(suspAb.altCost, player);
      if (!pay.playable) return state;
      for (const srcId of pay.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = pay.remainingPool;
      player.hand.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'exile');
      cardInst.suspended = true;
      addCounterToRecord(cardInst.counters, 'time', suspAb.altParam);
      player.exile.push(cardInst);
      addLog(
        state,
        `${player.name} suspends ${cardInst.card.name} with ${suspAb.altParam} time counter(s).`,
        'action'
      );
      return state;
    }
    case 'FORETELL_CARD': {
      const player = state.players[action.playerId];
      const isMain = state.phase === 'main1' || state.phase === 'main2';
      if (
        state.winnerId !== null ||
        state.pendingChoice ||
        state.activePlayerId !== action.playerId ||
        !isMain
      ) {
        return state;
      }
      const idx = player.hand.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = player.hand[idx];
      if (!cardInst.parsedAbilities.some((a) => a.kind === 'alt_cost_foretell')) return state;
      const pay = planManaPayment('{2}', player);
      if (!pay.playable) return state;
      for (const srcId of pay.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = pay.remainingPool;
      player.hand.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'exile');
      cardInst.foretoldTurn = state.turnNumber;
      player.exile.push(cardInst);
      addLog(
        state,
        `${player.name} foretells a card face down in exile ({2}).`,
        'action'
      );
      return state;
    }
    case 'PLOT_CARD': {
      const player = state.players[action.playerId];
      const isMain = state.phase === 'main1' || state.phase === 'main2';
      if (
        state.winnerId !== null ||
        state.pendingChoice ||
        state.activePlayerId !== action.playerId ||
        !isMain ||
        state.stack.length > 0
      ) {
        return state;
      }
      const idx = player.hand.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = player.hand[idx];
      const plotAb = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_plot');
      if (!plotAb?.altCost) return state;
      const pay = planManaPayment(plotAb.altCost, player);
      if (!pay.playable) return state;
      for (const srcId of pay.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = pay.remainingPool;
      player.hand.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'exile');
      cardInst.plottedTurn = state.turnNumber;
      player.exile.push(cardInst);
      addLog(
        state,
        `${player.name} plots ${cardInst.card.name} into exile (${plotAb.altCost}).`,
        'action'
      );
      return state;
    }
    case 'UNEARTH_CARD': {
      const player = state.players[action.playerId];
      const isMain = state.phase === 'main1' || state.phase === 'main2';
      if (
        state.winnerId !== null ||
        state.pendingChoice ||
        state.activePlayerId !== action.playerId ||
        !isMain ||
        state.stack.length > 0 ||
        stackHasSplitSecond(state)
      ) {
        return state;
      }
      const idx = player.graveyard.findIndex((c) => c.instanceId === action.instanceId);
      if (idx < 0) return state;
      const cardInst = player.graveyard[idx];
      const unearthAb = cardInst.parsedAbilities.find((a) => a.kind === 'alt_cost_unearth');
      if (!unearthAb?.altCost) return state;
      const pay = planManaPayment(unearthAb.altCost, player);
      if (!pay.playable) return state;
      for (const srcId of pay.tappedSourceIds) {
        const perm = player.battlefield.find((b) => b.instanceId === srcId);
        if (perm) perm.tapped = true;
      }
      player.manaPool = pay.remainingPool;
      player.graveyard.splice(idx, 1);
      resetCardForZoneChange(state, cardInst, 'battlefield', {
        preserveController: false,
      });
      cardInst.controllerId = action.playerId;
      cardInst.castWithUnearth = true;
      enterBattlefield(state, cardInst);
      addLog(
        state,
        `${player.name} unearths ${cardInst.card.name} with Haste! (Exile at end step or if it leaves battlefield.)`,
        'action'
      );
      autoAdvanceStack(state, action.playerId);
      return state;
    }
    case 'TURN_FACE_UP': {
      // CR 702.37e / 702.168 / 701.34: Turning a face-down permanent face up is a special action (doesn't use stack, bypasses Split Second!)
      const player = state.players[action.playerId];
      if (state.winnerId !== null || state.pendingChoice) return state;
      const perm = player.battlefield.find(
        (b) => b.instanceId === action.instanceId && b.isFaceDown && !b.phasedOut
      );
      if (!perm) return state;
      const turnUpCost = perm.faceDownTurnUpCost;
      if (!turnUpCost) return state;
      const pay = planManaPayment(turnUpCost, player);
      if (!pay.playable) return state;
      for (const srcId of pay.tappedSourceIds) {
        const land = player.battlefield.find((b) => b.instanceId === srcId);
        if (land) land.tapped = true;
      }
      player.manaPool = pay.remainingPool;
      const wasMegamorph = perm.parsedAbilities.some(
        (a) => a.kind === 'alt_cost_morph' && /^megamorph\b/i.test(a.rawText)
      );
      perm.isFaceDown = false;
      perm.faceDownKind = undefined;
      perm.faceDownTurnUpCost = undefined;
      if (wasMegamorph) {
        addCounterToRecord(perm.counters, '+1/+1', 1);
      }
      addLog(
        state,
        `${player.name} turns ${perm.card.name} face up (${turnUpCost})${wasMegamorph ? ' [Megamorph +1/+1]' : ''}!`,
        'action'
      );
      checkStateBasedActions(state);
      return state;
    }
    case 'CREW_VEHICLE': {
      const player = state.players[action.playerId];
      if (state.winnerId !== null || state.pendingChoice || stackHasSplitSecond(state)) return state;
      const vehicle = player.battlefield.find(
        (b) => b.instanceId === action.vehicleId && !b.phasedOut
      );
      if (!vehicle) return state;
      const crewAb = vehicle.parsedAbilities.find((a) => a.kind === 'activated_crew');
      const crewNeeded =
        crewAb?.altParam ??
        getNumericKeywordTotal(getEffectiveStats(vehicle, state).keywords, 'crew');
      if (crewNeeded <= 0) return state;

      // Use explicitly selected crew creatures, or auto-pick untapped creatures with sufficient total power
      let crewers: CardInstance[] = [];
      const explicitCrewIds = action.crewIds ?? [];
      if (explicitCrewIds.length > 0) {
        crewers = explicitCrewIds
          .map((id: string) =>
            player.battlefield.find(
              (b) =>
                b.instanceId === id &&
                b.instanceId !== vehicle.instanceId &&
                !b.tapped &&
                !b.phasedOut &&
                isPermanentCreature(b)
            )
          )
          .filter((c): c is CardInstance => Boolean(c));
      } else {
        const candidates = player.battlefield
          .filter(
            (b) =>
              b.instanceId !== vehicle.instanceId &&
              !b.tapped &&
              !b.phasedOut &&
              isPermanentCreature(b) &&
              getEffectiveStats(b, state).power > 0
          )
          .sort(
            (a, b) =>
              getEffectiveStats(a, state).power - getEffectiveStats(b, state).power
          );
        let sum = 0;
        for (const c of candidates) {
          crewers.push(c);
          sum += getEffectiveStats(c, state).power;
          if (sum >= crewNeeded) break;
        }
      }

      const totalPower = crewers.reduce(
        (sum, c) => sum + getEffectiveStats(c, state).power,
        0
      );
      if (totalPower < crewNeeded) return state;

      for (const c of crewers) {
        c.tapped = true;
      }
      vehicle.crewedUntilEndOfTurn = true;
      addLog(
        state,
        `${player.name} crews ${vehicle.card.name} (Crew ${crewNeeded}) by tapping ${crewers.map((c) => c.card.name).join(', ')}!`,
        'action'
      );
      return state;
    }
    case 'SADDLE_MOUNT': {
      const player = state.players[action.playerId];
      const isMain = state.phase === 'main1' || state.phase === 'main2';
      if (
        state.winnerId !== null ||
        state.pendingChoice ||
        state.activePlayerId !== action.playerId ||
        !isMain ||
        state.stack.length > 0 ||
        stackHasSplitSecond(state)
      ) {
        return state;
      }
      const mount = player.battlefield.find(
        (b) => b.instanceId === action.mountId && !b.phasedOut
      );
      if (!mount) return state;
      const saddleAb = mount.parsedAbilities.find((a) => a.kind === 'activated_saddle');
      const saddleNeeded =
        saddleAb?.altParam ??
        getNumericKeywordTotal(getEffectiveStats(mount, state).keywords, 'saddle');
      if (saddleNeeded <= 0) return state;

      let riders: CardInstance[] = [];
      const explicitSaddleIds = action.saddleIds ?? [];
      if (explicitSaddleIds.length > 0) {
        riders = explicitSaddleIds
          .map((id: string) =>
            player.battlefield.find(
              (b) =>
                b.instanceId === id &&
                b.instanceId !== mount.instanceId &&
                !b.tapped &&
                !b.phasedOut &&
                isPermanentCreature(b)
            )
          )
          .filter((c): c is CardInstance => Boolean(c));
      } else {
        const candidates = player.battlefield
          .filter(
            (b) =>
              b.instanceId !== mount.instanceId &&
              !b.tapped &&
              !b.phasedOut &&
              isPermanentCreature(b) &&
              getEffectiveStats(b, state).power > 0
          )
          .sort(
            (a, b) =>
              getEffectiveStats(a, state).power - getEffectiveStats(b, state).power
          );
        let sum = 0;
        for (const c of candidates) {
          riders.push(c);
          sum += getEffectiveStats(c, state).power;
          if (sum >= saddleNeeded) break;
        }
      }

      const totalPower = riders.reduce(
        (sum, c) => sum + getEffectiveStats(c, state).power,
        0
      );
      if (totalPower < saddleNeeded) return state;

      for (const r of riders) {
        r.tapped = true;
      }
      mount.isSaddled = true;
      addLog(
        state,
        `${player.name} saddles ${mount.card.name} (Saddle ${saddleNeeded}) by tapping ${riders.map((r) => r.card.name).join(', ')}!`,
        'action'
      );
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
        autoAdvanceStack(state);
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
