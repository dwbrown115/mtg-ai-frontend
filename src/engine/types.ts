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
  /** True when the card says "with mana value X or less" so legality depends on chosen X. */
  maxManaValueIsX?: boolean;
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
  /** Minimum targets required for this single requirement (defaults to optional ? 0 : 1). */
  minTargets?: number;
  /** Maximum targets allowed for this single requirement (e.g. "up to X target cards", "up to two target creatures"). Defaults to 1. */
  maxTargets?: number | 'X';
  label: string;
  /** Optional metadata identifying which chosen mode owns this target step during multi-mode targeting. */
  modeSlotIndex?: number;
  modeLabel?: string;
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
  | 'ON_BECOMES_BLOCKED'
  | 'ON_BECOMES_BLOCKED_BY_CREATURE'
  | 'ON_COMBAT_DAMAGE_PLAYER'
  | 'ON_EQUIPPED_COMBAT_DAMAGE'
  | 'ON_DEALT_DAMAGE'
  | 'ON_CAST_NONCREATURE'
  | 'ON_CAST_INSTANT_SORCERY'
  | 'ON_CAST_ANY_SPELL'
  | 'ON_OPPONENT_CAST_SPELL'
  | 'ON_TARGETED_BY_OWN_SPELL'
  | 'ON_TARGETED_BY_OPPONENT'
  | 'ON_CYCLE_SELF'
  | 'ON_LANDFALL'
  | 'ON_ENCHANTMENT_ETB'
  | 'ON_OTHER_CREATURE_ETB'
  | 'ON_LEAVE_BATTLEFIELD'
  | 'ON_GAIN_LIFE'
  | 'ON_DRAW_CARD'
  | 'ON_BECOMES_TAPPED'
  | 'ON_TAP_LAND_FOR_MANA'
  | 'ON_UPKEEP'
  | 'ON_EACH_UPKEEP'
  | 'ON_END_STEP'
  | 'ON_EACH_END_STEP'
  | 'ON_SAGA_CHAPTER'
  | 'ON_CUSTOM_TRIGGER';

export type QuantityExpr =
  | number
  | 'X'
  | 'HALF_X_DOWN'
  | 'TARGET_POWER'
  | 'SELF_POWER'
  | 'TARGET_MANA_VALUE'
  | 'ALL_HAND'
  | 'LAST_DISCARDED'
  | 'LAST_AMOUNT'
  | 'LAST_AMOUNT_MINUS_ONE'
  | 'HALF_OPPONENT_LIFE_UP'
  | 'HALF_SELF_LIFE_UP'
  | 'THIRD_LIFE_UP'
  | 'THIRD_HAND_UP'
  | 'HALF_LIBRARY_UP'
  | 'HALF_TARGET_POWER_DOWN'
  | 'SELF_COUNTERS'
  | 'DRAW_TO_SEVEN'
  | 'OWN_SWAMPS'
  | 'DEVOTION'
  | 'NEG_X'
  | 'GREATEST_ARTIFACT_MV'
  | 'GREATEST_CREATURE_TOUGHNESS'
  | 'OPPONENT_EXILE_COUNT'
  | 'SAME_NAME_IN_GRAVEYARDS'
  | 'GREATEST_OWN_PERMANENT_MV'
  | 'COLORS_AMONG_OWN_PERMANENTS'
  | 'TARGET_TOUGHNESS'
  | 'GREATEST_OWN_CREATURE_POWER'
  | 'OPPONENT_HAND_SIZE'
  | 'OWN_HAND_SIZE'
  | 'OPPONENT_HAND_DIFF'
  | 'HIGHEST_PLAYER_LIFE'
  | 'DIFFERENT_GY_MVS'
  | 'TARGET_CONTROLLER_HAND'
  | 'BASIC_LAND_TYPES'
  | 'HALF_EACH_PLAYER_LIFE_DOWN'
  | 'TARGET_PLAYER_ARTIFACTS'
  | 'TARGET_PLAYER_NONBASIC_LANDS_X2'
  | 'OWN_MOUNTAINS'
  | 'OWN_CHOSEN_TYPE'
  | 'OWN_GY_CREATURES_PLUS_ONE'
  | 'ALL_GY_LANDS'
  | 'SACRIFICED_TOUGHNESS'
  | 'OPPONENTS_DEALT_COMBAT_DAMAGE'
  | 'ALL_BUT_ONE_LIFE'
  | 'ATTACKING_CREATURES'
  | 'OWN_CREATURES'
  | 'HALF_STARTING_LIFE_UP'
  | 'DAMAGE_TAKEN_THIS_TURN'
  | 'OPP_ISLANDS'
  | 'OWN_VAMPIRES'
  | { xPlus: number }
  | { countControlledSubtype: string }
  | { countControlledType: string };

export type DynamicStatSource =
  | 'lands'
  | 'creatures'
  | 'artifacts'
  | 'enchantments'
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
  | { kind: 'morbid' }
  | { kind: 'raid' }
  | { kind: 'revolt' }
  | { kind: 'bloodthirst' }
  | { kind: 'corrupted' }
  | { kind: 'spell_mastery' }
  | { kind: 'coven' }
  | { kind: 'celebration' }
  | { kind: 'descend'; count: number }
  | { kind: 'domain_gte'; count: number }
  | { kind: 'self_tapped' }
  | { kind: 'self_no_counters' }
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

export interface HandExileFilter {
  colorless?: boolean;
  colors?: ManaColor[];
  cardTypes?: string[];
  excludeTypes?: string[];
  minManaValue?: number;
  maxManaValue?: number;
  label?: string;
}

export type EffectAtom =
  | {
      type: 'ADD_MANA';
      options: ManaColor[][];
      scaleBySubtype?: string;
      dynamicCount?: QuantityExpr;
      anyOneColor?: boolean;
      anyColorCombo?: boolean;
      manaRestriction?: string;
      /** Replacement mana options when a card is exiled with this permanent (e.g. Ugin's Labyrinth). */
      ifExiledWithSelf?: ManaColor[][];
    }
  | { type: 'DRAW_CARDS'; count: QuantityExpr; scope?: 'controller' | 'target_player' | 'each_player' }
  | {
      type: 'DEAL_DAMAGE';
      amount: QuantityExpr;
      kickedAmount?: QuantityExpr;
      scope: 'target' | 'each_opponent' | 'each_creature' | 'each_creature_defending' | 'controller';
      cantRegenerate?: boolean;
      exileIfDies?: boolean;
      divided?: boolean;
    }
  | {
      type: 'GAIN_LIFE';
      amount: QuantityExpr;
      recipient?: 'controller' | 'target_controller' | 'target_player' | 'each_player';
    }
  | {
      type: 'LOSE_LIFE';
      amount: QuantityExpr;
      scope: 'controller' | 'each_opponent' | 'target_player' | 'each_player';
    }
  | { type: 'DESTROY_TARGET'; cantRegenerate?: boolean; targetSelf?: boolean }
  | { type: 'DESTROY_ALL_CREATURES'; cantRegenerate?: boolean }
  | {
      type: 'DESTROY_ALL';
      cardTypes?: string[];
      excludeColors?: ManaColor[];
      excludeTypes?: string[];
      excludeSubtypes?: string[];
      cantRegenerate?: boolean;
    }
  | { type: 'EXILE_TARGET' }
  | { type: 'EXILE_SELF' }
  | {
      type: 'EXILE_CARDS';
      fromZone: 'graveyard' | 'hand' | 'library_top' | 'battlefield';
      scope:
        | 'self'
        | 'opponent'
        | 'target_player'
        | 'each_player'
        | 'all_attacking'
        | 'own_creatures'
        | 'all_artifacts'
        | 'all_creatures'
        | 'all_enchantments'
        | 'all_graveyards'
        | 'all_tokens'
        | 'self_and_target'
        | 'own_land'
        | 'all_graveyard_creatures'
        | 'all_permanents_and_zones'
        | 'all_opponents_hands_and_graveyards'
        | 'own_other_nonlands'
        | 'until_nonland'
        | 'all_subtype'
        | 'any_graveyard'
        | 'target_creatures';
      cardType?: string;
      subtypeFilter?: string;
      count?: QuantityExpr;
      all?: boolean;
      faceDown?: boolean;
      returnAtEndStep?: boolean;
      returnImmediately?: boolean;
      underControllerControl?: boolean;
      withTimeCounters?: number;
      handFilter?: HandExileFilter;
      optional?: boolean;
    }
  | {
      type: 'PLAY_OR_RETURN_EXILED';
      action: 'return_battlefield' | 'return_hand' | 'cast_free' | 'to_graveyard';
      fromZone?: 'exile' | 'graveyard' | 'library_top';
    }
  | {
      type: 'BOUNCE_TARGET';
      count?: QuantityExpr;
      ownLand?: boolean;
      ownLandOfPlayer?: boolean;
      ownCreatureOfPlayer?: boolean;
      ownCreature?: boolean;
      ownPermanent?: boolean;
      selfAndTarget?: boolean;
      attachedHost?: boolean;
      attachedAuras?: boolean;
      allCreatures?: boolean;
      allPermanents?: boolean;
      nonlandOnly?: boolean;
      colorFilter?: ManaColor;
      allArtifactsOfTargetPlayer?: boolean;
      excludeSubtypes?: string[];
      targetSelf?: boolean;
      allAttacking?: boolean;
      allOtherCreatures?: boolean;
      ownPermanentOfPlayer?: boolean;
      colorOfChoice?: boolean;
    }
  | { type: 'RETURN_SELF_TO_HAND' }
  | {
      type: 'RETURN_FROM_GRAVEYARD';
      destination: 'battlefield' | 'hand' | 'top_of_library';
      count?: QuantityExpr;
      entersTapped?: boolean;
      grantHaste?: boolean;
      returnSelf?: boolean;
      fromOpponent?: boolean;
      allGraveyards?: boolean;
      cardTypes?: string[];
      subtypeFilter?: string;
      eachColor?: boolean;
      withCounter?: { counterType: string; count: number };
    }
  | {
      type: 'COUNTER_TARGET_SPELL';
      exileInstead?: boolean;
      unlessPayCost?: string;
      targetSelfTrigger?: boolean;
      canCounterAbilities?: boolean;
      stealIfPermanent?: boolean;
    }
  | {
      type: 'FIGHT_TARGETS';
      oneWayBite?: boolean;
    }
  | { type: 'ATTACH_TO_TARGET' }
  | {
      type: 'PUMP_PT';
      power: QuantityExpr;
      toughness: QuantityExpr;
      keywords?: string[];
      subtypeFilter?: string;
      untilUntapped?: boolean;
      scope:
        | 'target'
        | 'self'
        | 'own_creatures'
        | 'other_own_creatures'
        | 'own_creature_tokens'
        | 'own_permanents'
        | 'attacking_creatures'
        | 'other_attacking_creatures'
        | 'blocking_creatures'
        | 'all_creatures'
        | 'opponent_creatures';
    }
  | {
      type: 'ADD_COUNTER';
      counterType: string;
      count: QuantityExpr;
      onlyIfKicked?: boolean;
      keywordFilter?: string;
      colorFilter?: ManaColor;
      subtypeFilter?: string;
      grantSuspend?: boolean;
      scope:
        | 'target'
        | 'self'
        | 'own_creatures'
        | 'opponent_creatures'
        | 'attached_host'
        | 'last_created_token'
        | 'exiled_card'
        | 'player_opponent'
        | 'player_self'
        | 'all_creatures'
        | 'all_other_creatures'
        | 'other_own_creatures'
        | 'own_creatures_or_vehicles'
        | 'each_player_creature';
    }
  | {
      type: 'REMOVE_COUNTER';
      counterType?: string;
      count: QuantityExpr;
      scope: 'target' | 'self' | 'all_permanents';
      upTo?: boolean;
      allCounters?: boolean;
    }
  | { type: 'PROLIFERATE' }
  | {
      type: 'ADD_RANDOM_COUNTER_FROM_LIST';
      counterTypes: string[];
      scope: 'self' | 'target';
    }
  | {
      type: 'MOVE_ALL_COUNTERS';
      fromScope: 'self' | 'target';
      toScope: 'target';
    }
  | {
      type: 'MOVE_COUNTERS';
      counterType: string;
      count: QuantityExpr;
      fromScope: 'self' | 'target';
      toScope: 'target' | 'other_creatures';
    }
  | { type: 'OZOLITH_STORE_DEPARTING_COUNTERS' }
  | { type: 'BROODMOTH_RETURN_WITH_FLYING' }
  | {
      type: 'CREATE_TOKEN';
      count: QuantityExpr;
      name: string;
      power: number | QuantityExpr;
      toughness: number | QuantityExpr;
      colors: ManaColor[];
      subtypes: string[];
      types: string[];
      keywords: string[];
      recipient?: 'controller' | 'target_controller' | 'target_player';
      text?: string;
      entersTapped?: boolean;
      entersAttacking?: boolean;
    }
  | {
      type: 'CREATE_TOKEN_COPY';
      count: QuantityExpr;
      scope: 'target' | 'self';
      grantHaste?: boolean;
      sacrificeAtEndStep?: boolean;
    }
  | { type: 'SCRY'; count: QuantityExpr; scope?: 'controller' | 'target_player' }
  | {
      type: 'MILL';
      count: QuantityExpr;
      scope: 'controller' | 'opponent' | 'target_player';
    }
  | {
      type: 'DISCARD';
      count: QuantityExpr;
      scope: 'controller' | 'opponent' | 'target_player' | 'each_player';
      random?: boolean;
      upTo?: boolean;
    }
  | {
      type: 'PREVENT_DAMAGE';
      amount?: QuantityExpr;
      kickedAmount?: QuantityExpr;
      combatOnly?: boolean;
      scope: 'all' | 'target' | 'self';
      redirectTo?: 'self' | 'target';
      gainLifeEqual?: boolean;
    }
  | {
      type: 'UNTAP_PERMANENTS';
      scope:
        | 'self'
        | 'own_creatures'
        | 'other_own_creatures'
        | 'own_lands'
        | 'own_nonland_permanents'
        | 'all_subtype'
        | 'attacking'
        | 'attacked_this_turn'
        | 'up_to_lands'
        | 'target_permanent'
        | 'target_player_basic_lands'
        | 'all_tapped_creatures'
        | 'target_lands'
        | 'target_permanents';
      subtype?: string;
      count?: QuantityExpr;
    }
  | {
      type: 'TAP_PERMANENTS';
      scope:
        | 'self'
        | 'opponent_creatures'
        | 'target_player_creatures'
        | 'target_player_lands'
        | 'own_creatures'
        | 'own_subtype'
        | 'all_other_creatures'
        | 'all_artifacts'
        | 'all_creatures_exclude_color'
        | 'target_creatures'
        | 'target_permanents'
        | 'attached_host'
        | 'all_untapped_creatures';
      subtype?: string;
      excludeColor?: ManaColor;
      count?: QuantityExpr;
      anyNumber?: boolean;
    }
  | { type: 'TAP_OR_UNTAP_TARGET' }
  | {
      type: 'FREEZE_PERMANENT';
      scope: 'target' | 'self' | 'blocked_or_blocking' | 'opponent_creatures_and_lands' | 'all_attacking' | 'target_player_creatures';
    }
  | {
      type: 'SET_COMBAT_RESTRICTION';
      restriction:
        | 'cant_attack'
        | 'cant_block'
        | 'cant_attack_or_block'
        | 'cant_be_blocked'
        | 'goad'
        | 'cant_attack_you'
        | 'remove_from_combat'
        | 'must_attack'
        | 'must_block'
        | 'must_be_blocked'
        | 'must_be_blocked_by_all'
        | 'assign_no_combat_damage'
        | 'defender_can_attack'
        | 'block_any_number'
        | 'becomes_blocked'
        | 'become_unblocked'
        | 'cant_regenerate';
      scope: 'target' | 'self' | 'own_creatures' | 'opponent_creatures' | 'all_attacking' | 'all_creatures';
    }
  | { type: 'SEARCH_BASIC_LAND'; entersTapped: boolean }
  | {
      type: 'SEARCH_LIBRARY';
      filter: LibraryCardFilter | LegacySearchFilter;
      destination: LibraryPickDestination;
      entersTapped?: boolean;
      reveal?: boolean;
      optionalFailToFind?: boolean;
      exileFound?: boolean;
      targetPlayer?: boolean;
      eachPlayer?: boolean;
      count?: number;
      alsoGraveyard?: boolean;
      fromOutsideGame?: boolean;
      exileRest?: boolean;
      splitToHandAndGraveyard?: boolean;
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
      targetOpponentLibrary?: boolean;
    }
  | {
      type: 'GAIN_CONTROL_TARGET';
      untilEndOfTurn: boolean;
      scope?: 'target' | 'all_subtype' | 'all_owners';
      subtype?: string;
      recipient?: 'controller' | 'target_player';
      exchange?: boolean;
    }
  | { type: 'TAP_TARGET' }
  | { type: 'UNTAP_TARGET' }
  | { type: 'SURVEIL'; count: number }
  | { type: 'INVESTIGATE'; count: number }
  | { type: 'CREATE_FOOD'; count: number }
  | { type: 'CREATE_BLOOD'; count: number }
  | { type: 'CREATE_MAP'; count: number }
  | { type: 'EXPLORE'; scope: 'self' | 'target' }
  | { type: 'CONNIVE'; count: number; scope: 'self' | 'target' }
  | { type: 'AMASS'; subtype: string; count: number }
  | { type: 'DISCOVER'; value: number }
  | { type: 'POPULATE' }
  | { type: 'BOLSTER'; count: number }
  | { type: 'SUPPORT'; count: number }
  | { type: 'ADAPT'; count: number }
  | { type: 'MONSTROSITY'; count: number }
  | { type: 'REGENERATE'; scope: 'self' | 'target' }
  | { type: 'GOAD_TARGET' }
  | { type: 'DETAIN_TARGET' }
  | { type: 'SUSPECT_TARGET'; scope: 'self' | 'target' }
  | { type: 'MANIFEST'; count: number }
  | { type: 'CLOAK'; count: number }
  | { type: 'MANIFEST_DREAD' }
  | { type: 'INCUBATE'; count: number }
  | { type: 'TIME_TRAVEL'; count: number }
  | { type: 'EXERT_SELF' }
  | {
      type: 'SACRIFICE_PERMANENT';
      scope:
        | 'self'
        | 'opponent'
        | 'controller'
        | 'target_player'
        | 'all_matching'
        | 'each_player_all_creatures'
        | 'each_player_greatest_mv'
        | 'each_player_balance'
        | 'each_player_colored_permanents';
      cardType?: string;
      subtype?: string;
      count?: QuantityExpr;
    }
  | {
      type: 'SACRIFICE_UNLESS_PAY';
      manaCost?: string;
      payLife?: number;
      returnLandSubtype?: string;
      returnNonSubtype?: string;
    }
  | {
      type: 'OPTIONAL_PAY_COST';
      manaCost?: string;
      payLife?: number;
      who: 'controller' | 'opponent';
      ifPaid?: EffectAtom[];
      ifNotPaid?: EffectAtom[];
    }
  | {
      type: 'DELAYED_TRIGGER';
      when: 'next_end_step' | 'next_upkeep' | 'next_main_phase' | 'end_of_combat';
      action:
        | 'sacrifice'
        | 'destroy'
        | 'exile'
        | 'return_to_hand'
        | 'pay_or_lose'
        | 'return_from_exile'
        | 'add_colorless_mana'
        | 'draw_cards';
      manaCost?: string;
      count?: number;
      tapped?: boolean;
      withPlusOneCounter?: boolean;
      scope?: 'last_created' | 'target' | 'self' | 'opponent';
    }
  | {
      type: 'EXTRA_TURN';
      count: number;
      scope: 'controller' | 'target_player';
      loseAtEndStep?: boolean;
    }
  | {
      type: 'EXTRA_COMBAT_PHASE';
      untapAttackers?: boolean;
      extraMainAfter?: boolean;
    }
  | { type: 'END_TURN'; onlyOnOwnTurn?: boolean }
  | { type: 'END_COMBAT' }
  | {
      type: 'SET_LIFE_TOTAL';
      amount: QuantityExpr;
      scope: 'controller' | 'opponent' | 'target_player' | 'each_player';
    }
  | {
      type: 'WIN_OR_LOSE_GAME';
      outcome: 'win' | 'lose' | 'draw';
      scope: 'controller' | 'opponent' | 'target_player';
      requireCounter?: { counterType: string; minCount: number };
      requirePreviouslyCast?: boolean;
    }
  | { type: 'SET_MONARCH'; scope: 'controller' | 'opponent' }
  | { type: 'EXCHANGE_LIFE_TOTALS'; withSelfToughness?: boolean }
  | {
      type: 'ANIMATE_PERMANENT';
      power: QuantityExpr;
      toughness: QuantityExpr;
      colors?: ManaColor[];
      subtypes?: string[];
      allCreatureTypes?: boolean;
      keywords?: string[];
      stillLand?: boolean;
      scope?: 'self' | 'target' | 'own_artifacts' | 'own_lands' | 'all_lands' | 'target_player_lands';
    }
  | {
      type: 'SET_BASE_PT';
      power?: QuantityExpr;
      toughness?: QuantityExpr;
      scope: 'own_creatures' | 'opponent_creatures' | 'unblocked_creatures' | 'target' | 'self';
      allCreatureTypes?: boolean;
      loseAllAbilities?: boolean;
      keywords?: string[];
    }
  | {
      type: 'SWITCH_PT';
      scope: 'self' | 'target';
    }
  | {
      type: 'MODIFY_CHARACTERISTICS';
      kind:
        | 'add_subtype'
        | 'add_type'
        | 'set_land_type'
        | 'set_color'
        | 'change_text'
        | 'lose_creature_types'
        | 'set_snow'
        | 'remove_snow'
        | 'become_enchantment_lose_abilities'
        | 'copy_revealed_creature'
        | 'remove_keyword'
        | 'grant_protection_color'
        | 'grant_protection_everything'
        | 'grant_ability';
      value?: string;
      scope: 'target' | 'self' | 'own_creatures' | 'controller';
    }
  | { type: 'FLIP_PERMANENT'; requireEmptyTargetGraveyard?: boolean }
  | {
      type: 'PUT_FROM_HAND_TO_BATTLEFIELD';
      cardType?: string;
      subtype?: string;
      multicoloredOnly?: boolean;
      anyNumber?: boolean;
      maxCount?: number;
      entersTapped?: boolean;
      castFree?: boolean;
    }
  | {
      type: 'PUT_HAND_ON_TOP_LIBRARY';
      count: number;
      toBottom?: boolean;
      allHand?: boolean;
      scope?: 'controller' | 'opponent' | 'each_player';
    }
  | {
      type: 'REVEAL_TOP_AND_DRAW';
      repeatable?: boolean;
      loseLifeEqualMv?: boolean;
      allowFreeCast?: boolean;
    }
  | { type: 'REVEAL_TOP_LAND_OR_HAND' }
  | { type: 'REVEAL_UNTIL_CREATURE'; scope: 'controller' | 'target_controller' }
  | {
      type: 'SHUFFLE_LIBRARY';
      scope: 'controller' | 'opponent' | 'each_player' | 'target_player';
      includeHandAndGraveyard?: boolean;
      includeHand?: boolean;
      includeGraveyard?: boolean;
      shuffleSelf?: boolean;
      shuffleTarget?: boolean;
    }
  | {
      type: 'FLIP_COIN';
      repeatCount?: QuantityExpr;
      onWin?: EffectAtom[];
      onLose?: EffectAtom[];
    }
  | { type: 'ROLL_DIE'; sides: number }
  | { type: 'CLASH' }
  | {
      type: 'CHOOSE_OPTION';
      choiceKind: 'creature_type' | 'color' | 'number' | 'creature' | 'basic_land_types' | 'card_name';
    }
  | { type: 'COPY_SPELL'; scope: 'target' | 'self'; chooseNewTargets?: boolean; copyCount?: number }
  | { type: 'CHANGE_TARGETS' }
  | { type: 'CREATE_EMBLEM'; text: string; grantsIndestructible?: boolean; swampBonusMana?: boolean }
  | { type: 'PHASE_OUT_TARGET'; untilSourceLeaves?: boolean; scope?: 'target' | 'self' | 'self_and_target' }
  | {
      type: 'REVEAL_HAND_AND_DISCARD';
      scope: 'opponent' | 'target_player';
      excludeTypes?: string[];
      cardTypes?: string[];
      viewOnly?: boolean;
      randomDiscard?: boolean;
      exileInstead?: boolean;
    }
  | {
      type: 'SEPARATE_INTO_PILES';
      sourceZone: 'library_top' | 'battlefield' | 'graveyard';
      count?: number;
      restDestination: 'graveyard' | 'bottom_of_library' | 'destroy' | 'exile';
    }
  | { type: 'VOTE_OR_JOIN_FORCES'; kind: 'vote_exile' | 'join_forces_draw' }
  | {
      type: 'PUT_ON_LIBRARY';
      position: 'top' | 'bottom' | 'nth_from_top';
      nth?: number;
      scope: 'target' | 'self';
      revealUntilCreature?: boolean;
    }
  | { type: 'CONTROL_TARGET_PLAYER_TURN'; giveExtraTurnAfter?: boolean }
  | { type: 'COMMAND_ZONE_TO_HAND' }
  | { type: 'DRAIN_ALL_LANDS' }
  | {
      type: 'DOUBLE_STAT';
      what: 'power' | 'life' | 'plus_counters';
      scope: 'self' | 'target' | 'controller' | 'target_player' | 'target_controller';
    }
  | { type: 'ENDURE'; count: QuantityExpr; scope?: 'self' | 'target' }
  | { type: 'EARTHBEND'; count: QuantityExpr }
  | { type: 'BLIGHT'; count: QuantityExpr }
  | { type: 'PROLIFERATE_TARGET' }
  | { type: 'CANT_CAST_SPELLS_THIS_TURN'; scope: 'opponents' | 'all' }
  | { type: 'CANT_LOSE_GAME_THIS_TURN' }
  | { type: 'CANT_BE_COUNTERED_THIS_TURN' }
  | { type: 'CANT_GAIN_LIFE'; scope: 'opponent' | 'target_player' | 'each_player'; restOfGame?: boolean }
  | { type: 'TRANSFORM_SELF' }
  | { type: 'LEARN' }
  | { type: 'GRANT_FLASH_THIS_TURN' }
  | { type: 'SKIP_TURNS'; count: number }
  | { type: 'UNATTACH_EQUIPMENT' }
  | { type: 'LOSE_UNSPENT_MANA'; scope: 'target_player' | 'opponent' }
  | { type: 'CLEAR_SUSPECTED'; all?: boolean }
  | { type: 'EXTRA_LAND_PLAY'; count: number }
  | { type: 'ATTACH_PERMANENT'; kind: 'aura' | 'equipment' }
  | { type: 'THE_RING_TEMPTS_YOU' }
  | { type: 'VENTURE_INTO_DUNGEON'; takeInitiative?: boolean }
  | { type: 'ALLOW_CAST_FROM_ZONE'; zone: 'graveyard' | 'exile'; colorFilter?: ManaColor; exileInstead?: boolean }
  | { type: 'BECOME_COPY'; targetType?: string }
  | { type: 'PRESERVE_MANA_THIS_TURN' }
  | { type: 'DAMAGE_CANT_BE_PREVENTED' }
  | { type: 'BONUS_MANA_ON_TAP_LAND'; landSubtype: string; color: ManaColor }
  | { type: 'REPEAT_X_TIMES' }
  | { type: 'TURN_FACE_DOWN'; scope: 'self' | 'target' }
  | {
      type: 'WARD_COUNTER_UNLESS_PAY';
      targetStackId: string;
      wardCostRaw: string;
      wardKind: 'mana' | 'life' | 'discard';
      manaCost?: string;
      lifeAmount?: number;
      discardCount?: number;
      offendingPlayerId: 0 | 1;
    }
  | { type: 'CASCADE'; sourceManaValue: number }
  | { type: 'ANNIHILATOR_SACRIFICE'; count: number; defenderId: 0 | 1 }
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
  maxActivationsPerTurn?: number;
  activationCondition?: BoardCondition;
}

export interface SpellMode {
  label: string;
  targets: TargetRequirement[];
  effects: EffectAtom[];
}

export interface ModalConfig {
  /** Minimum number of modes required (e.g. 2 for "Choose two", 1 for "Choose one or more", 0 for "Choose up to two"). */
  minModes: number;
  /** Maximum number of modes allowed (e.g. 2 for "Choose two", modes.length for "Choose one or more"). */
  maxModes: number;
  /** True when the card says "Choose X —" or "Choose up to X —". */
  countIsX?: boolean;
  /** True when the card says "Choose up to X —" (allows 0..X). */
  upToX?: boolean;
  /** True when the card says "You may choose the same mode more than once." */
  allowRepeatModes?: boolean;
  /** True when the card says "An opponent chooses ..." */
  opponentChooses?: boolean;
  /** Human-readable modal prompt (e.g. "Choose two", "Choose one or more"). */
  headerText?: string;
}

export interface ParsedAbility {
  id: string;
  kind:
    | 'static_keyword'
    | 'static_rule'
    | 'enters_tapped'
    | 'enters_with_counters'
    | 'characteristic_pt'
    | 'static_anthem'
    | 'static_attachment'
    | 'alt_cost_kicker'
    | 'alt_cost_flashback'
    | 'alt_cost_evoke'
    | 'alt_cost_dash'
    | 'alt_cost_blitz'
    | 'alt_cost_unearth'
    | 'alt_cost_escape'
    | 'alt_cost_jump_start'
    | 'alt_cost_buyback'
    | 'alt_cost_madness'
    | 'alt_cost_foretell'
    | 'alt_cost_plot'
    | 'alt_cost_suspend'
    | 'alt_cost_morph'
    | 'alt_cost_disguise'
    | 'hand_cycling'
    | 'hand_typecycling'
    | 'activated_crew'
    | 'activated_saddle'
    | 'activated_outlast'
    | 'mana'
    | 'triggered'
    | 'activated'
    | 'spell_effect';
  rawText: string;
  keywords?: string[];
  entersTappedUnless?: BoardCondition;
  entersTappedIf?: BoardCondition;
  entersTappedPayLife?: number;
  condition?: BoardCondition;
  dynamicPtSource?: DynamicStatSource;
  anthem?: {
    power: number;
    toughness: number;
    otherOnly: boolean;
    globalAll?: boolean;
    selfOnly?: boolean;
    subtype?: string;
    extraSubtypes?: string[];
    colorFilter?: ManaColor;
    requiredKeyword?: string;
    chosenType?: boolean;
    chosenColor?: boolean;
    scaleBySelfCounters?: string;
    scaleBySharedTypes?: boolean;
    keywords?: string[];
    condition?: BoardCondition;
    scaleBy?: DynamicStatSource;
  };
  attachmentEffect?: {
    power: number;
    toughness: number;
    keywords: string[];
    cantAttackOrBlock?: boolean;
    attacksEachCombat?: boolean;
    controlsEnchantedCreature?: boolean;
    onlyDuringOwnTurn?: boolean;
    condition?: BoardCondition;
    scaleBy?: DynamicStatSource | 'colors_controlled';
    grantedAbilityText?: string;
  };
  altCost?: string;
  altParam?: number;
  typecyclingFilter?: string;
  sagaChapters?: number[];
  trigger?: TriggerEvent;
  maxTriggersPerTurn?: number;
  cost?: ActivationCost;
  targets?: TargetRequirement[];
  modes?: SpellMode[];
  modalConfig?: ModalConfig;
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
  /** Face-down origin (Morph, Disguise, Manifest, Cloak) for turn-face-up rules & Ward {2}. */
  faceDownKind?: 'morph' | 'disguise' | 'manifest' | 'cloak' | 'foretell';
  faceDownTurnUpCost?: string;
  castXValue?: number;
  wasKicked?: boolean;
  castFromFlashback?: boolean;
  castWithEvoke?: boolean;
  castWithDash?: boolean;
  castWithBlitz?: boolean;
  castWithUnearth?: boolean;
  castWithBuyback?: boolean;
  castWithJumpStart?: boolean;
  reboundPending?: boolean;
  suspended?: boolean;
  foretoldTurn?: number;
  plottedTurn?: number;
  regeneratedThisTurn?: number;
  phasedOut?: boolean;
  goadedUntilTurn?: number;
  detainedUntilTurn?: number;
  cantAttackUntilTurn?: number;
  cantBlockUntilTurn?: number;
  cantBeBlockedUntilTurn?: number;
  mustBeBlockedUntilTurn?: number;
  mustBeBlockedByAllUntilTurn?: number;
  tempBasePower?: number;
  tempBaseToughness?: number;
  tempIsCreature?: boolean;
  tempSubtypes?: string[];
  tempAllCreatureTypes?: boolean;
  tempLoseAllCreatureTypes?: boolean;
  tempLoseAllAbilities?: boolean;
  isFlipped?: boolean;
  exiledByInstanceId?: string;
  activationsThisTurn?: Record<string, number>;
  triggersThisTurn?: Record<string, number>;
  suspected?: boolean;
  exertedNoUntap?: boolean;
  isRenowned?: boolean;
  isMonstrous?: boolean;
  isSaddled?: boolean;
  crewedUntilEndOfTurn?: boolean;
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
  /** Per-mode execution segments for multi-mode spells so each mode resolves with its own scoped targets. */
  modeSegments?: Array<{
    modeIndex: number;
    label: string;
    effects: EffectAtom[];
    targetIds: string[];
    targetRequirements: TargetRequirement[];
  }>;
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
  emblems?: Array<{
    id: string;
    sourceName: string;
    text: string;
    grantsIndestructible?: boolean;
    swampBonusMana?: boolean;
  }>;
  protectionFromEverythingUntilTurn?: number;
  cantBeAttackedUntilTurn?: number;
  cantCastSpellsUntilTurn?: number;
  cantLoseGameUntilTurn?: number;
  spellsCantBeCounteredUntilTurn?: number;
  cantGainLifeUntilTurn?: number;
  flashUntilTurn?: number;
  skipNextTurns?: number;
  castSpellNames?: string[];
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
    | 'surveil'
    | 'discard'
    | 'mulligan_bottom'
    | 'search_library'
    | 'look_top_library'
    | 'ward_pay'
    | 'annihilator_sacrifice'
    | 'riot_choice'
    | 'fabricate_choice'
    | 'discover_choice'
    | 'exile_from_hand';
  playerId: 0 | 1;
  count: number;
  cardIds: string[];
  prompt: string;
  sourceName?: string;
  sourceInstanceId?: string;
  destination?: LibraryPickDestination;
  entersTapped?: boolean;
  optionalFailToFind?: boolean;
  /** True when the player may choose 0 cards (e.g. "you may exile a ... card from your hand"). */
  optional?: boolean;
  /** True when exiled cards from hand are exiled face down. */
  faceDown?: boolean;
  isCleanup?: boolean;
  /** True when a library search reveals the selected card to both players (CR 701.19b). */
  reveal?: boolean;
  /** For look_top_library: true when all top N cards are revealed ("Reveal the top N cards..."). */
  revealAll?: boolean;
  /** For look_top_library: true when picked card(s) are revealed ("You may reveal a ... card"). */
  revealPicked?: boolean;
  /** Subset of cardIds matching pickFilter for look_top_library or handFilter for exile_from_hand. */
  eligibleCardIds?: string[];
  pickCount?: number;
  pickOptional?: boolean;
  filterLabel?: string;
  restDestination?: LookTopRestDestination;
  /** For ward_pay: details of the Ward trigger awaiting payment or counter. */
  wardTargetStackId?: string;
  wardKind?: 'mana' | 'life' | 'discard';
  wardManaCost?: string;
  wardLifeAmount?: number;
  wardDiscardCount?: number;
  /** For riot_choice / fabricate_choice / discover_choice: semantic choice labels. */
  optionLabels?: [string, string];
  /** For discover_choice: exiled cards that go to bottom of library in random order. */
  discoverExiledIds?: string[];
  /** Remaining effect atoms from the resolving spell/ability to run once this choice completes (e.g. Consider: Surveil 1, then Draw 1). */
  deferredEffects?: {
    controllerId: 0 | 1;
    sourceInstanceId: string;
    sourceCard: AtomicCard;
    effects: EffectAtom[];
    targetIds: string[];
    /** Subsequent modal segments queued to run after this segment finishes. */
    remainingSegments?: Array<{
      effects: EffectAtom[];
      targetIds: string[];
    }>;
    xValue?: number;
    wasKicked?: boolean;
  };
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

export interface TurnTrackers {
  spellsCastThisTurn: number;
  creaturesDiedThisTurn: number;
  permanentsDiedThisTurn: number;
  permanentsLeftByPlayer: [number, number];
  attackedThisTurn: [boolean, boolean];
  damageDealtToPlayerThisTurn: [number, number];
  nonlandEnteredThisTurn: [number, number];
}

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
  /** Per-turn trackers powering Storm, Gravestorm, Morbid, Raid, Revolt, Bloodthirst, Celebration. */
  turnTrackers?: TurnTrackers;
  nextUid: number;
  openHands: boolean;
  autoResolveStack: boolean;
  stopPhases?: TurnPhase[];
  combatBeginPriorityPassed?: boolean;
  attackersDeclaredPaused?: boolean;
  blockersDeclaredPaused?: boolean;
  /** Queued extra turns (e.g. Time Walk, Temporal Mastery, Time Stretch, Final Fortune). */
  extraTurnsQueue?: Array<{ playerId: 0 | 1; loseAtEndStep?: boolean }>;
  /** Extra combat phases queued for the current turn (e.g. Hellkite Charger, Fury of the Horde). */
  extraCombatPhases?: number;
  /** Current Monarch player (draws a card at beginning of their end step; transfers on combat damage). */
  monarchPlayerId?: 0 | 1 | null;
  /** Scheduled delayed triggers (e.g. sacrifice/exile at next end step, Pact upkeep payment). */
  delayedTriggers?: Array<{
    id: string;
    when: 'next_end_step' | 'next_upkeep' | 'next_main_phase' | 'end_of_combat';
    controllerId: 0 | 1;
    action:
      | 'sacrifice'
      | 'destroy'
      | 'exile'
      | 'return_to_hand'
      | 'pay_or_lose'
      | 'return_from_exile'
      | 'add_colorless_mana'
      | 'draw_cards';
    targetInstanceId?: string;
    manaCost?: string;
    count?: number;
    tapped?: boolean;
    withPlusOneCounter?: boolean;
    sourceName: string;
  }>;
  /** Most recently chosen creature type / color / number for modal/choice effects. */
  chosenOption?: { creatureType?: string; color?: ManaColor; number?: number };
  /** Tracks last numeric effect quantity (e.g. damage dealt, cards discarded) for "that much/many" follow-up clauses. */
  lastEffectAmount?: number;
  /** Flag set if the current turn must end with the active player losing (e.g. Final Fortune). */
  loseAtEndOfThisTurn?: boolean;
  /** Flag set if combat damage is prevented for the rest of this turn. */
  preventCombatDamageThisTurn?: boolean;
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
      fromZone?: 'hand' | 'graveyard' | 'exile';
      targetIds?: string[];
      modeIndex?: number;
      /** Selected mode indices for multi-mode spells (e.g. [0, 2] for "Choose two", or [1, 1, 3] when repeats allowed). */
      modeIndices?: number[];
      /** Target IDs grouped per chosen mode slot (supports multi-target modes like "up to X target cards"). */
      modeTargetGroups?: string[][];
      xValue?: number;
      kicked?: boolean;
      evoke?: boolean;
      dash?: boolean;
      blitz?: boolean;
      buyback?: boolean;
      escape?: boolean;
      jumpStart?: boolean;
      faceDown?: 'morph' | 'disguise';
      convokeTapIds?: string[];
      delveExileIds?: string[];
      improviseTapIds?: string[];
    }
  | {
      type: 'CYCLE_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'SUSPEND_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'FORETELL_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'PLOT_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'UNEARTH_CARD';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'TURN_FACE_UP';
      playerId: 0 | 1;
      instanceId: string;
    }
  | {
      type: 'CREW_VEHICLE';
      playerId: 0 | 1;
      vehicleId: string;
      crewIds?: string[];
    }
  | {
      type: 'SADDLE_MOUNT';
      playerId: 0 | 1;
      mountId: string;
      saddleIds?: string[];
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
      graveyardIds?: string[];
      discardIds?: string[];
      sacrificeIds?: string[];
      exileIds?: string[];
      selectedCardId?: string | null;
      pickedIds?: string[];
      orderedRestIds?: string[];
      choiceIndex?: 0 | 1;
      payWard?: boolean;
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
