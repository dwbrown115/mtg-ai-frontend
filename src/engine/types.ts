import type {
  LegacySearchFilter,
  LibraryCardFilter,
  LibraryPickDestination,
  LookTopRestDestination,
} from './libraryOps';

export type ManaColor = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';

export type ManaPool = Record<ManaColor, number>;

export interface ParsedManaCost {
  generic: number;
  colors: Record<ManaColor, number>;
  hybrids: Array<[ManaColor, ManaColor]>;
  xCount: number;
  cmc: number;
  symbols: string[];
}

export type ZoneType =
  | 'library'
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'exile'
  | 'stack'
  | 'sideboard';

export type TurnPhase =
  | 'mulligan'
  | 'untap'
  | 'upkeep'
  | 'draw'
  | 'main1'
  | 'combat_attackers'
  | 'combat_blockers'
  | 'combat_damage'
  | 'main2'
  | 'end';

export interface AtomicCard {
  name: string;
  manaCost?: string;
  manaValue?: number;
  colors?: string[];
  colorIdentity?: string[];
  type: string;
  supertypes?: string[];
  types: string[];
  subtypes?: string[];
  keywords?: string[];
  text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  printings?: string[];
  imageUrl?: string;
}

export interface TargetCriteria {
  zone: 'battlefield' | 'graveyard' | 'stack';
  includePlayers?: boolean;
  cardTypes?: string[];
  excludeTypes?: string[];
  excludeSubtypes?: string[];
  excludeColors?: ManaColor[];
  controller?: 'any' | 'self' | 'opponent';
  maxManaValue?: number;
  maxPower?: number;
  minPower?: number;
  mustBeTapped?: boolean;
  mustBeAttacking?: boolean;
  mustBeBlocking?: boolean;
  mustBeAttackingOrBlocking?: boolean;
  mustHaveNoCounters?: boolean;
  mustHaveCounters?: boolean;
  mustHaveKeyword?: string;
  anotherOnly?: boolean;
}

export interface TargetRequirement {
  criteria: TargetCriteria;
  optional?: boolean;
  label: string;
}

export type TriggerEvent =
  | 'ON_CAST_SELF'
  | 'ON_ETB'
  | 'ON_DIES'
  | 'ON_ANY_CREATURE_DIES'
  | 'ON_OWN_NONFLYING_CREATURE_DIES'
  | 'ON_OWN_CREATURE_LEAVES_WITH_COUNTERS'
  | 'ON_LEAVE_TO_GRAVEYARD'
  | 'ON_BEGIN_COMBAT'
  | 'ON_ATTACK'
  | 'ON_COMBAT_DAMAGE_PLAYER'
  | 'ON_CAST_NONCREATURE'
  | 'ON_CYCLE_SELF'
  | 'ON_LANDFALL'
  | 'ON_UPKEEP'
  | 'ON_END_STEP'
  | 'ON_SAGA_CHAPTER';

export type QuantityExpr =
  | number
  | 'X'
  | 'HALF_X_DOWN'
  | 'TARGET_POWER'
  | 'TARGET_MANA_VALUE'
  | { countControlledSubtype: string }
  | { countControlledType: string };

export type DynamicStatSource =
  | 'lands'
  | 'creatures'
  | 'Swamp'
  | 'Plains'
  | 'Island'
  | 'Mountain'
  | 'Forest'
  | 'graveyard_cards'
  | 'graveyard_spells';

export interface BoardPermanentFilter {
  cardType?: string;
  subtype?: string;
  supertype?: string;
  color?: ManaColor;
  keyword?: string;
  excludeSelf?: boolean;
  excludeNonland?: boolean;
  minPower?: number;
  maxPower?: number;
  mustBeTapped?: boolean;
  mustBeUntapped?: boolean;
  mustHaveCounters?: boolean;
}

export type BoardCondition =
  | {
      kind: 'control_count';
      controller: 'self' | 'opponent' | 'any';
      filter: BoardPermanentFilter;
      comparator: 'gte' | 'lte' | 'eq';
      count: number;
    }
  | {
      kind: 'hand_contains';
      filter: BoardPermanentFilter;
      excludeSelf?: boolean;
    }
  | {
      kind: 'hand_count';
      controller: 'self' | 'opponent';
      comparator: 'gte' | 'lte' | 'eq';
      count: number;
    }
  | {
      kind: 'graveyard_count';
      controller: 'self' | 'opponent';
      cardType?: string;
      comparator: 'gte' | 'lte' | 'eq';
      count: number;
    }
  | {
      kind: 'graveyard_card_types';
      controller: 'self' | 'opponent';
      comparator: 'gte' | 'lte';
      count: number;
    }
  | {
      kind: 'life_compare';
      controller: 'self' | 'opponent';
      comparator: 'gte' | 'lte';
      amount: number;
    }
  | {
      kind: 'opponent_more_lands';
    }
  | {
      kind: 'opponent_count_gte';
      count: number;
    }
  | {
      kind: 'or';
      conditions: BoardCondition[];
    }
  | {
      kind: 'and';
      conditions: BoardCondition[];
    }
  | {
      kind: 'not';
      condition: BoardCondition;
    };

export type EffectAtom =
  | {
      type: 'ADD_MANA';
      options: ManaColor[][];
      scaleBySubtype?: string;
    }
  | { type: 'DRAW_CARDS'; count: QuantityExpr }
  | {
      type: 'DEAL_DAMAGE';
      amount: QuantityExpr;
      kickedAmount?: QuantityExpr;
      scope: 'target' | 'each_opponent' | 'each_creature' | 'controller';
    }
  | {
      type: 'GAIN_LIFE';
      amount: QuantityExpr;
      recipient?: 'controller' | 'target_controller';
    }
  | {
      type: 'LOSE_LIFE';
      amount: QuantityExpr;
      scope: 'controller' | 'each_opponent' | 'target_player';
    }
  | { type: 'DESTROY_TARGET' }
  | { type: 'DESTROY_ALL_CREATURES' }
  | { type: 'EXILE_TARGET' }
  | { type: 'BOUNCE_TARGET' }
  | { type: 'RETURN_SELF_TO_HAND' }
  | {
      type: 'RETURN_FROM_GRAVEYARD';
      destination: 'battlefield' | 'hand';
    }
  | { type: 'COUNTER_TARGET_SPELL' }
  | {
      type: 'FIGHT_TARGETS';
      oneWayBite?: boolean;
    }
  | { type: 'ATTACH_TO_TARGET' }
  | {
      type: 'PUMP_PT';
      power: number;
      toughness: number;
      keywords?: string[];
      subtypeFilter?: string;
      scope: 'target' | 'self' | 'own_creatures' | 'own_permanents';
    }
  | {
      type: 'ADD_COUNTER';
      counterType: string;
      count: QuantityExpr;
      onlyIfKicked?: boolean;
      keywordFilter?: string;
      scope:
        | 'target'
        | 'self'
        | 'own_creatures'
        | 'attached_host'
        | 'last_created_token'
        | 'player_opponent'
        | 'player_self';
    }
  | {
      type: 'REMOVE_COUNTER';
      counterType?: string;
      count: QuantityExpr;
      scope: 'target' | 'self';
      upTo?: boolean;
    }
  | { type: 'PROLIFERATE' }
  | {
      type: 'ADD_RANDOM_COUNTER_FROM_LIST';
      counterTypes: string[];
      scope: 'self' | 'target';
    }
  | {
      type: 'MOVE_ALL_COUNTERS';
      fromScope: 'self';
      toScope: 'target';
    }
  | { type: 'OZOLITH_STORE_DEPARTING_COUNTERS' }
  | { type: 'BROODMOTH_RETURN_WITH_FLYING' }
  | {
      type: 'CREATE_TOKEN';
      count: QuantityExpr;
      name: string;
      power: number;
      toughness: number;
      colors: ManaColor[];
      subtypes: string[];
      types: string[];
      keywords: string[];
      recipient?: 'controller' | 'target_controller';
      text?: string;
    }
  | { type: 'SCRY'; count: number }
  | { type: 'MILL'; count: number; scope: 'controller' | 'opponent' }
  | {
      type: 'DISCARD';
      count: number;
      scope: 'controller' | 'opponent' | 'target_player';
      random?: boolean;
    }
  | { type: 'SEARCH_BASIC_LAND'; entersTapped: boolean }
  | {
      type: 'SEARCH_LIBRARY';
      filter: LibraryCardFilter | LegacySearchFilter;
      destination: LibraryPickDestination;
      entersTapped?: boolean;
      reveal?: boolean;
      optionalFailToFind?: boolean;
    }
  | {
      type: 'LOOK_TOP_LIBRARY';
      count: QuantityExpr;
      revealAll: boolean;
      pickCount: number;
      pickOptional: boolean;
      pickFilter: LibraryCardFilter;
      pickDestination: LibraryPickDestination;
      entersTapped?: boolean;
      revealPicked: boolean;
      restDestination: LookTopRestDestination;
    }
  | { type: 'GAIN_CONTROL_TARGET'; untilEndOfTurn: boolean }
  | { type: 'TAP_TARGET' }
  | { type: 'UNTAP_TARGET' }
  | {
      type: 'CONDITIONAL';
      condition: BoardCondition;
      negate?: boolean;
      effects: EffectAtom[];
    }
  | { type: 'MANUAL_NOTE'; text: string };

export interface ActivationCost {
  manaCost?: string;
  tapSelf?: boolean;
  sacrificeSelf?: boolean;
  payLife?: number;
  loyaltyDelta?: number;
  discardCard?: boolean;
  removeCounter?: { counterType?: string; count: number };
  sorcerySpeedOnly?: boolean;
  activationCondition?: BoardCondition;
}

export interface SpellMode {
  label: string;
  targets: TargetRequirement[];
  effects: EffectAtom[];
}

export interface ParsedAbility {
  id: string;
  kind:
    | 'static_keyword'
    | 'enters_tapped'
    | 'enters_with_counters'
    | 'characteristic_pt'
    | 'static_anthem'
    | 'static_attachment'
    | 'alt_cost_kicker'
    | 'alt_cost_flashback'
    | 'hand_cycling'
    | 'mana'
    | 'triggered'
    | 'activated'
    | 'spell_effect';
  rawText: string;
  keywords?: string[];
  entersTappedUnless?: BoardCondition;
  entersTappedIf?: BoardCondition;
  condition?: BoardCondition;
  dynamicPtSource?: DynamicStatSource;
  anthem?: {
    power: number;
    toughness: number;
    otherOnly: boolean;
    subtype?: string;
    keywords?: string[];
  };
  attachmentEffect?: {
    power: number;
    toughness: number;
    keywords: string[];
    cantAttackOrBlock?: boolean;
    controlsEnchantedCreature?: boolean;
  };
  altCost?: string;
  sagaChapters?: number[];
  trigger?: TriggerEvent;
  cost?: ActivationCost;
  targets?: TargetRequirement[];
  modes?: SpellMode[];
  effects: EffectAtom[];
}

export interface CardInstance {
  instanceId: string;
  ownerId: 0 | 1;
  controllerId: 0 | 1;
  card: AtomicCard;
  parsedAbilities: ParsedAbility[];
  zone: ZoneType;
  tapped: boolean;
  summoningSick: boolean;
  damageMarked: number;
  deathtouchDamageReceived: boolean;
  tempPowerMod: number;
  tempToughnessMod: number;
  tempKeywords: string[];
  counters: Record<string, number>;
  loyaltyUsedThisTurn: boolean;
  attachedToId?: string;
  tempControlRevertTo?: 0 | 1;
  customNote?: string;
  isFaceDown?: boolean;
  castXValue?: number;
  wasKicked?: boolean;
  castFromFlashback?: boolean;
  isToken?: boolean;
  /** True while this card is publicly known/revealed to both players in a hidden zone (hand or top of library). */
  revealedToAll?: boolean;
}

export interface StackItem {
  stackId: string;
  sourceInstanceId: string;
  controllerId: 0 | 1;
  title: string;
  card: AtomicCard;
  kind: 'spell' | 'triggered' | 'activated';
  spellInstance?: CardInstance;
  sourceLki?: {
    power: number;
    toughness: number;
    loyalty: number;
    keywords: string[];
  };
  effects: EffectAtom[];
  targetIds: string[];
  targetRequirements?: TargetRequirement[];
  xValue?: number;
  wasKicked?: boolean;
}

export interface PlayerState {
  id: 0 | 1;
  name: string;
  isAi: boolean;
  life: number;
  manaPool: ManaPool;
  landsPlayedThisTurn: number;
  maxLandsPerTurn: number;
  mulliganCount: number;
  hasKeptHand: boolean;
  library: CardInstance[];
  hand: CardInstance[];
  battlefield: CardInstance[];
  graveyard: CardInstance[];
  exile: CardInstance[];
  sideboard: CardInstance[];
  counters?: Record<string, number>;
}

export interface CombatState {
  attackers: string[];
  blockers: Record<string, string[]>;
  blockedAttackerIds?: string[];
  blockingCreatureIds?: string[];
  damageStepStage?: 'none' | 'first_strike_done' | 'normal_done';
  firstStrikeDealtIds?: string[];
}

export type RevealCardOutcome =
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'top_of_library'
  | 'bottom_of_library'
  | 'exile'
  | 'revealed';

export interface RevealEventCard {
  instanceId: string;
  card: AtomicCard;
  outcome: RevealCardOutcome;
}

export interface RevealEvent {
  id: string;
  turn: number;
  phase: TurnPhase;
  playerId: 0 | 1;
  playerName: string;
  sourceName: string;
  summary: string;
  cards: RevealEventCard[];
}

export interface PendingChoice {
  kind:
    | 'scry'
    | 'discard'
    | 'mulligan_bottom'
    | 'search_library'
    | 'look_top_library';
  playerId: 0 | 1;
  count: number;
  cardIds: string[];
  prompt: string;
  sourceName?: string;
  destination?: LibraryPickDestination;
  entersTapped?: boolean;
  optionalFailToFind?: boolean;
  isCleanup?: boolean;
  /** True when a library search reveals the selected card to both players (CR 701.19b). */
  reveal?: boolean;
  /** For look_top_library: true when all top N cards are revealed ("Reveal the top N cards..."). */
  revealAll?: boolean;
  /** For look_top_library: true when picked card(s) are revealed ("You may reveal a ... card"). */
  revealPicked?: boolean;
  /** Subset of cardIds matching pickFilter for look_top_library. */
  eligibleCardIds?: string[];
  pickCount?: number;
  pickOptional?: boolean;
  filterLabel?: string;
  restDestination?: LookTopRestDestination;
}

export interface LogEntry {
  id: string;
  turn: number;
  phase: TurnPhase;
  message: string;
  tone?: 'info' | 'action' | 'combat' | 'trigger' | 'sandbox';
}

export interface GameStats {
  turnsPlayed: number;
  spellsCast: [number, number];
  landsPlayed: [number, number];
  damageDealt: [number, number];
}

export type GameMode = 'vs_ai' | 'tabletop_2p' | 'p2p_multiplayer';

export type MatchFormat = 'bo1' | 'bo3';

export interface GameState {
  mode: GameMode;
  turnNumber: number;
  activePlayerId: 0 | 1;
  startingPlayerId: 0 | 1;
  phase: TurnPhase;
  players: [PlayerState, PlayerState];
  stack: StackItem[];
  combat: CombatState;
  pendingChoice: PendingChoice | null;
  winnerId: 0 | 1 | null;
  winReason: string | null;
  log: LogEntry[];
  /** Shared history of revealed cards visible to both players. */
  revealHistory: RevealEvent[];
  stats: GameStats;
  nextUid: number;
  openHands: boolean;
  autoResolveStack: boolean;
  stopPhases?: TurnPhase[];
  combatBeginPriorityPassed?: boolean;
  attackersDeclaredPaused?: boolean;
  blockersDeclaredPaused?: boolean;
}

export type GameAction =
  | { type: 'KEEP_HAND'; playerId: 0 | 1 }
  | { type: 'MULLIGAN'; playerId: 0 | 1 }
  | { type: 'ADVANCE_PHASE' }
  | { type: 'PLAY_LAND'; playerId: 0 | 1; instanceId: string }
  | {
      type: 'CAST_SPELL';
      playerId: 0 | 1;
      instanceId: string;
      fromZone?: 'hand' | 'graveyard';
      targetIds?: string[];
      modeIndex?: number;
      xValue?: number;
      kicked?: boolean;
    }
  | {
      type: 'CYCLE_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'ACTIVATE_ABILITY';
      playerId: 0 | 1;
      instanceId: string;
      abilityId: string;
      manaChoiceIndex?: number;
      targetIds?: string[];
    }
  | { type: 'RESOLVE_TOP_STACK' }
  | { type: 'RESOLVE_ALL_STACK' }
  | { type: 'COUNTER_STACK_ITEM'; stackId: string }
  | { type: 'TOGGLE_ATTACKER'; instanceId: string }
  | { type: 'ATTACK_ALL' }
  | { type: 'ASSIGN_BLOCKER'; blockerId: string; attackerId: string | null }
  | {
      type: 'RESOLVE_PENDING_CHOICE';
      keepOnTopIds?: string[];
      bottomIds?: string[];
      discardIds?: string[];
      selectedCardId?: string | null;
      pickedIds?: string[];
      orderedRestIds?: string[];
    }
  | { type: 'REVEAL_CARD'; playerId: 0 | 1; instanceId: string }
  | { type: 'REVEAL_HAND'; playerId: 0 | 1 }
  | { type: 'PASS_BLOCKER_PRIORITY' }
  | { type: 'PASS_PRIORITY' }
  | { type: 'CONCEDE'; playerId: 0 | 1 }
  | { type: 'TOGGLE_PHASE_STOP'; phase: TurnPhase }
  | { type: 'TOGGLE_OPEN_HANDS' }
  | { type: 'TOGGLE_AUTO_RESOLVE' }
  // Tabletop Sandbox Actions
  | {
      type: 'SANDBOX_MOVE_CARD';
      instanceId: string;
      toZone: Exclude<ZoneType, 'stack'>;
      toTopOfLibrary?: boolean;
    }
  | { type: 'SANDBOX_TOGGLE_TAP'; instanceId: string }
  | { type: 'SANDBOX_UNTAP_ALL'; playerId: 0 | 1 }
  | {
      type: 'SANDBOX_MODIFY_COUNTER';
      instanceId: string;
      counterType: string;
      delta: number;
    }
  | {
      type: 'SANDBOX_MODIFY_PLAYER_COUNTER';
      playerId: 0 | 1;
      counterType: string;
      delta: number;
    }
  | {
      type: 'SANDBOX_PUMP_CARD';
      instanceId: string;
      powerDelta: number;
      toughnessDelta: number;
    }
  | {
      type: 'SANDBOX_CREATE_TOKEN';
      playerId: 0 | 1;
      name: string;
      power: number;
      toughness: number;
      colors: ManaColor[];
      types: string[];
      subtypes: string[];
      keywords: string[];
      text?: string;
    }
  | { type: 'SANDBOX_CLONE_PERMANENT'; instanceId: string }
  | { type: 'SANDBOX_ADJUST_LIFE'; playerId: 0 | 1; delta: number }
  | {
      type: 'SANDBOX_ADJUST_MANA';
      playerId: 0 | 1;
      color: ManaColor;
      delta: number;
    }
  | { type: 'SANDBOX_DRAW'; playerId: 0 | 1; count: number }
  | { type: 'SANDBOX_SHUFFLE'; playerId: 0 | 1 }
  | { type: 'SANDBOX_MULLIGAN_FREE'; playerId: 0 | 1 }
  | { type: 'SANDBOX_CHANGE_CONTROLLER'; instanceId: string }
  | { type: 'SANDBOX_SET_NOTE'; instanceId: string; note: string }
  | { type: 'SANDBOX_TOGGLE_FACE_DOWN'; instanceId: string }
  | {
      type: 'SANDBOX_ROLL_DIE';
      playerId: 0 | 1;
      sides: 2 | 6 | 20;
      result?: number;
    }
  | {
      type: 'SANDBOX_SPAWN_CARD';
      playerId: 0 | 1;
      card: AtomicCard;
      toZone: 'hand' | 'battlefield';
    };
