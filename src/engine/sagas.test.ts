import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGameAction,
  canActivatePermanentAbility,
  createInitialGameState,
  getEffectiveStats,
} from './gameEngine';
import { parseCardOracle } from './oracleParser';
import { matchesLibraryFilter } from './libraryOps';
import { AtomicCard, GameState } from './types';

function makeBasicForest(): AtomicCard {
  return {
    name: 'Forest',
    manaValue: 0,
    colors: [],
    colorIdentity: ['G'],
    type: 'Basic Land — Forest',
    supertypes: ['Basic'],
    types: ['Land'],
    subtypes: ['Forest'],
    text: '({T}: Add {G}.)',
  };
}

function makeUrzasSaga(): AtomicCard {
  return {
    name: "Urza's Saga",
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    type: 'Enchantment Land — Urza’s Saga',
    types: ['Enchantment', 'Land'],
    subtypes: ["Urza's", 'Saga'],
    text: `(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)
I — This Saga gains "{T}: Add {C}."
II — This Saga gains "{2}, {T}: Create a 0/0 colorless Construct artifact creature token with 'This token gets +1/+1 for each artifact you control.'"
III — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.`,
  };
}

function makeFableOfTheMirrorBreaker(): AtomicCard {
  return {
    name: 'Fable of the Mirror-Breaker',
    manaCost: '{2}{R}',
    manaValue: 3,
    colors: ['R'],
    colorIdentity: ['R'],
    type: 'Enchantment — Saga',
    types: ['Enchantment'],
    subtypes: ['Saga'],
    text: `(As this Saga enters and after your draw step, add a lore counter.)
I — Create a 2/2 red Goblin Shaman creature token with "Whenever this token attacks, create a Treasure token."
II — You may discard up to two cards. If you do, draw that many cards.
III — Exile this Saga, then return it to the battlefield transformed under your control.`,
  };
}

function advanceToNextPlayer0Main1(state: GameState): GameState {
  const startTurn = state.turnNumber;
  let guard = 0;
  while (
    !(state.activePlayerId === 0 && state.phase === 'main1' && state.turnNumber > startTurn) &&
    guard < 40
  ) {
    if (state.pendingChoice) {
      state = applyGameAction(state, {
        type: 'RESOLVE_PENDING_CHOICE',
        discardIds: [],
        selectedCardId: null,
      });
    } else if (state.stack.length > 0) {
      state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
    } else {
      state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
    }
    guard++;
  }
  assert.equal(state.activePlayerId, 0);
  assert.equal(state.phase, 'main1');
  assert.ok(state.turnNumber > startTurn);
  return state;
}

describe("Sagas & Urza's Saga End-to-End", () => {
  it("parses Urza's Saga Chapters I, II, and III faithfully", () => {
    const abilities = parseCardOracle(makeUrzasSaga());
    const chap1 = abilities.find((a) => a.sagaChapters?.includes(1));
    const chap2 = abilities.find((a) => a.sagaChapters?.includes(2));
    const chap3 = abilities.find((a) => a.sagaChapters?.includes(3));

    assert.ok(chap1, 'Chapter I parsed');
    assert.equal(chap1.effects.length, 1);
    assert.equal(chap1.effects[0].type, 'MODIFY_CHARACTERISTICS');
    if (chap1.effects[0].type === 'MODIFY_CHARACTERISTICS') {
      assert.equal(chap1.effects[0].kind, 'grant_ability');
      assert.equal(chap1.effects[0].value, '{T}: Add {C}.');
    }

    assert.ok(chap2, 'Chapter II parsed');
    assert.equal(chap2.effects.length, 1);
    assert.equal(chap2.effects[0].type, 'MODIFY_CHARACTERISTICS');
    if (chap2.effects[0].type === 'MODIFY_CHARACTERISTICS') {
      assert.equal(chap2.effects[0].kind, 'grant_ability');
      assert.match(chap2.effects[0].value ?? '', /^\{2\}, \{T\}: Create a 0\/0 colorless Construct/i);
    }

    assert.ok(chap3, 'Chapter III parsed');
    const searchEff = chap3.effects.find((e) => e.type === 'SEARCH_LIBRARY');
    assert.ok(searchEff && searchEff.type === 'SEARCH_LIBRARY', 'Chapter III has SEARCH_LIBRARY');
    assert.equal(searchEff.destination, 'battlefield');
    assert.equal(typeof searchEff.filter, 'object');
    if (typeof searchEff.filter !== 'string') {
      assert.equal(searchEff.filter.kind, 'artifact');
      assert.deepEqual(searchEff.filter.exactManaCosts, ['{0}', '{1}']);
    }
  });

  it("enforces CR 202.1 exact mana cost {0} or {1} for Urza's Saga Chapter III search", () => {
    const solRing: AtomicCard = {
      name: 'Sol Ring',
      manaCost: '{1}',
      manaValue: 1,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      text: '{T}: Add {C}{C}.',
    };
    const moxOpal: AtomicCard = {
      name: 'Mox Opal',
      manaCost: '{0}',
      manaValue: 0,
      colors: [],
      colorIdentity: [],
      type: 'Legendary Artifact',
      supertypes: ['Legendary'],
      types: ['Artifact'],
      text: 'Metalcraft — {T}: Add one mana of any color.',
    };
    const esperSentinel: AtomicCard = {
      name: 'Esper Sentinel',
      manaCost: '{W}',
      manaValue: 1,
      colors: ['W'],
      colorIdentity: ['W'],
      type: 'Artifact Creature — Human Soldier',
      types: ['Artifact', 'Creature'],
      subtypes: ['Human', 'Soldier'],
      power: '1',
      toughness: '1',
      text: '',
    };
    const arcaneSignet: AtomicCard = {
      name: 'Arcane Signet',
      manaCost: '{2}',
      manaValue: 2,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      text: '{T}: Add one mana of any color.',
    };
    const lotusBloom: AtomicCard = {
      name: 'Lotus Bloom',
      manaCost: '',
      manaValue: 0,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      text: 'Suspend 3—{0}',
    };

    const filter = {
      kind: 'artifact' as const,
      exactManaCosts: ['{0}', '{1}'],
      label: 'artifact card (mana cost {0} or {1})',
    };

    assert.equal(matchesLibraryFilter(solRing, filter), true);
    assert.equal(matchesLibraryFilter(moxOpal, filter), true);
    assert.equal(matchesLibraryFilter(esperSentinel, filter), false);
    assert.equal(matchesLibraryFilter(arcaneSignet, filter), false);
    assert.equal(matchesLibraryFilter(lotusBloom, filter), false);
  });

  it("plays Urza's Saga through Chapters I, II (scaling Construct), Chapter III response window, search, and sacrifice", () => {
    const solRing: AtomicCard = {
      name: 'Sol Ring',
      manaCost: '{1}',
      manaValue: 1,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      text: '{T}: Add {C}{C}.',
    };
    const esperSentinel: AtomicCard = {
      name: 'Esper Sentinel',
      manaCost: '{W}',
      manaValue: 1,
      colors: ['W'],
      colorIdentity: ['W'],
      type: 'Artifact Creature — Human Soldier',
      types: ['Artifact', 'Creature'],
      subtypes: ['Human', 'Soldier'],
      power: '1',
      toughness: '1',
      text: '',
    };
    const arcaneSignet: AtomicCard = {
      name: 'Arcane Signet',
      manaCost: '{2}',
      manaValue: 2,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      text: '{T}: Add one mana of any color.',
    };
    const darksteelRelic: AtomicCard = {
      name: 'Darksteel Relic',
      manaCost: '{0}',
      manaValue: 0,
      colors: [],
      colorIdentity: [],
      type: 'Artifact',
      types: ['Artifact'],
      keywords: ['Indestructible'],
      text: 'Indestructible',
    };

    const deck0 = [
      ...Array.from({ length: 14 }, () => makeBasicForest()),
      solRing,
      esperSentinel,
      arcaneSignet,
    ];
    const deck1 = Array.from({ length: 16 }, () => makeBasicForest());

    let state = createInitialGameState(deck0, deck1, {
      mode: 'sandbox',
      startingPlayerId: 0,
      skipMulligan: true,
      rng: () => 0.999999,
    });

    // Guarantee Sol Ring, Esper Sentinel, and Arcane Signet are at the bottom of Player 0's library
    // so Turn 2 and Turn 3 draw steps draw Forests and leave all three artifacts in the library for Chapter III
    const ensureInLibrary = (card: AtomicCard) => {
      const inLib = state.players[0].library.some((c) => c.card.name === card.name);
      if (!inLib) {
        const idx = state.players[0].hand.findIndex((c) => c.card.name === card.name);
        if (idx >= 0) {
          const [moved] = state.players[0].hand.splice(idx, 1);
          moved.zone = 'library';
          state.players[0].library.push(moved);
        }
      }
    };
    ensureInLibrary(solRing);
    ensureInLibrary(esperSentinel);
    ensureInLibrary(arcaneSignet);

    // Turn 1: Put Urza's Saga into hand and play it as a land drop
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeUrzasSaga(),
      toZone: 'hand',
    });
    const sagaInHand = state.players[0].hand.find((c) => c.card.name === "Urza's Saga");
    assert.ok(sagaInHand, "Urza's Saga in hand");

    state = applyGameAction(state, {
      type: 'PLAY_LAND',
      playerId: 0,
      instanceId: sagaInHand.instanceId,
    });

    let saga = state.players[0].battlefield.find((c) => c.card.name === "Urza's Saga");
    assert.ok(saga, "Urza's Saga on battlefield");
    assert.equal(saga.counters.lore, 1, 'Chapter I lore counter');

    // Verify Chapter I granted {T}: Add {C} with a unique granted_* id
    const manaAb = saga.parsedAbilities.find((a) => a.kind === 'mana');
    assert.ok(manaAb, 'Chapter I granted mana ability');
    assert.ok(manaAb.id.startsWith('granted_'), 'Granted ability has unique id');
    assert.equal(
      new Set(saga.parsedAbilities.map((a) => a.id)).size,
      saga.parsedAbilities.length,
      'All ability IDs on Saga are unique'
    );

    // Tap Urza's Saga for {C}
    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: saga.instanceId,
      abilityId: manaAb.id,
    });
    assert.equal(state.players[0].manaPool.C, 1, "Tapped Urza's Saga for {C}");

    // Turn 2: Advance to Player 0's next Main 1 -> Chapter II resolves
    state = advanceToNextPlayer0Main1(state);
    saga = state.players[0].battlefield.find((c) => c.card.name === "Urza's Saga");
    assert.ok(saga, "Urza's Saga still on battlefield on Turn 2");
    assert.equal(saga.counters.lore, 2, 'Chapter II lore counter');

    // Verify NO premature 0/0 Construct was created when Chapter II resolved
    assert.equal(
      state.players[0].battlefield.filter((c) => c.card.subtypes?.includes('Construct')).length,
      0,
      'Chapter II grants ability instead of spawning a dead 0/0 token'
    );

    const constructAb = saga.parsedAbilities.find(
      (a) => a.kind === 'activated' && a.id.startsWith('granted_')
    );
    assert.ok(constructAb, 'Chapter II granted Construct activated ability');
    assert.equal(constructAb.cost?.manaCost, '{2}');
    assert.equal(constructAb.cost?.tapSelf, true);
    assert.ok(
      constructAb.rawText.includes('This token gets +1/+1'),
      'Granted Construct ability preserves "This token" wording'
    );

    // With only 1 other Forest, {2}, {T} MUST NOT be activatable (Urza's Saga can't pay its own {2} AND tap)
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeBasicForest(),
      toZone: 'battlefield',
    });
    saga = state.players[0].battlefield.find((c) => c.card.name === "Urza's Saga")!;
    const checkOneForest = canActivatePermanentAbility(state, 0, saga, constructAb);
    assert.equal(checkOneForest.activatable, false, 'Cannot pay {2} + {T} with only 1 other Forest');

    // Spawn 2nd Forest -> now {2}, {T} IS activatable!
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeBasicForest(),
      toZone: 'battlefield',
    });
    saga = state.players[0].battlefield.find((c) => c.card.name === "Urza's Saga")!;
    const checkTwoForests = canActivatePermanentAbility(state, 0, saga, constructAb);
    assert.equal(checkTwoForests.activatable, true, 'Can pay {2} + {T} with 2 other Forests');

    // Activate Chapter II to make Construct #1!
    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: saga.instanceId,
      abilityId: constructAb.id,
    });

    let constructs = state.players[0].battlefield.filter((c) =>
      c.card.subtypes?.includes('Construct')
    );
    assert.equal(constructs.length, 1, 'Construct #1 created and survived SBAs');
    assert.equal(constructs[0].card.types.includes('Artifact'), true);
    assert.equal(constructs[0].card.types.includes('Creature'), true);
    let stats1 = getEffectiveStats(constructs[0], state);
    assert.equal(stats1.power, 1, '1 artifact -> 1/1 Construct');
    assert.equal(stats1.toughness, 1, '1 artifact -> 1/1 Construct');

    // Spawn Darksteel Relic -> Construct scales immediately to 2/2
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: darksteelRelic,
      toZone: 'battlefield',
    });
    constructs = state.players[0].battlefield.filter((c) =>
      c.card.subtypes?.includes('Construct')
    );
    stats1 = getEffectiveStats(constructs[0], state);
    assert.equal(stats1.power, 2, '2 artifacts -> 2/2 Construct');
    assert.equal(stats1.toughness, 2, '2 artifacts -> 2/2 Construct');

    // Turn 3: Advance to Player 0's Main 1 -> Chapter III triggers and PAUSES for human response!
    state = advanceToNextPlayer0Main1(state);
    saga = state.players[0].battlefield.find((c) => c.card.name === "Urza's Saga");
    assert.ok(saga, "Urza's Saga still on battlefield while Chapter III is on the stack");
    assert.equal(saga.counters.lore, 3, 'Chapter III lore counter');
    assert.equal(state.stack.length, 1, 'Chapter III paused on stack so player can respond');

    // Respond to Chapter III by activating Chapter II for Construct #2!
    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: saga.instanceId,
      abilityId: constructAb.id,
    });

    // Construct #2 resolved, and now Chapter III opened the search_library pendingChoice!
    constructs = state.players[0].battlefield.filter((c) =>
      c.card.subtypes?.includes('Construct')
    );
    assert.equal(constructs.length, 2, 'Construct #2 created in response to Chapter III');
    for (const c of constructs) {
      const s = getEffectiveStats(c, state);
      assert.equal(s.power, 3, '3 artifacts (2 Constructs + Relic) -> 3/3');
      assert.equal(s.toughness, 3, '3 artifacts (2 Constructs + Relic) -> 3/3');
    }

    assert.ok(state.pendingChoice, 'Chapter III opened library search choice');
    assert.equal(state.pendingChoice.kind, 'search_library');
    const eligibleNames = state.pendingChoice.cardIds.map(
      (id) => state.players[0].library.find((c) => c.instanceId === id)?.card.name
    );
    assert.ok(eligibleNames.includes('Sol Ring'), 'Sol Ring ({1}) is eligible');
    assert.ok(!eligibleNames.includes('Esper Sentinel'), 'Esper Sentinel ({W}) is NOT eligible');
    assert.ok(!eligibleNames.includes('Arcane Signet'), 'Arcane Signet ({2}) is NOT eligible');

    const solRingInst = state.players[0].library.find((c) => c.card.name === 'Sol Ring')!;
    state = applyGameAction(state, {
      type: 'RESOLVE_PENDING_CHOICE',
      selectedCardId: solRingInst.instanceId,
    });

    // Sol Ring is now on the battlefield, Constructs are 4/4, and Urza's Saga was sacrificed to graveyard!
    assert.ok(
      state.players[0].battlefield.some((c) => c.card.name === 'Sol Ring'),
      'Sol Ring put onto battlefield by Chapter III'
    );
    constructs = state.players[0].battlefield.filter((c) =>
      c.card.subtypes?.includes('Construct')
    );
    for (const c of constructs) {
      const s = getEffectiveStats(c, state);
      assert.equal(s.power, 4, '4 artifacts (2 Constructs + Relic + Sol Ring) -> 4/4');
      assert.equal(s.toughness, 4, '4 artifacts (2 Constructs + Relic + Sol Ring) -> 4/4');
    }
    assert.equal(
      state.players[0].battlefield.some((c) => c.card.name === "Urza's Saga"),
      false,
      "Urza's Saga sacrificed after Chapter III resolved"
    );
    const sagaInGy = state.players[0].graveyard.find((c) => c.card.name === "Urza's Saga");
    assert.ok(sagaInGy, "Urza's Saga moved to graveyard");
    assert.equal(
      sagaInGy.parsedAbilities.some((a) => a.id.startsWith('granted_')),
      false,
      'Granted abilities stripped on zone change'
    );
  });

  it('transforms Fable of the Mirror-Breaker on Chapter III without sacrificing it and gives Goblin Shaman its Treasure trigger', () => {
    const deck0 = Array.from({ length: 16 }, () => makeBasicForest());
    const deck1 = Array.from({ length: 16 }, () => makeBasicForest());
    let state = createInitialGameState(deck0, deck1, {
      mode: 'sandbox',
      startingPlayerId: 0,
      skipMulligan: true,
    });

    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeFableOfTheMirrorBreaker(),
      toZone: 'battlefield',
    });

    // Chapter I created Goblin Shaman with attack Treasure trigger
    const goblin = state.players[0].battlefield.find(
      (c) => c.card.subtypes?.includes('Goblin')
    );
    assert.ok(goblin, 'Fable Chapter I created Goblin Shaman token');
    assert.ok(
      goblin.parsedAbilities.some(
        (a) =>
          a.kind === 'triggered' &&
          a.trigger === 'ON_ATTACK' &&
          a.effects.some((e) => e.type === 'CREATE_TOKEN' && e.name === 'Treasure')
      ),
      'Goblin Shaman token has Treasure attack trigger'
    );

    // Advance to Chapter II then Chapter III
    state = advanceToNextPlayer0Main1(state);
    state = advanceToNextPlayer0Main1(state);

    const fable = state.players[0].battlefield.find(
      (c) => c.card.name === 'Fable of the Mirror-Breaker'
    );
    assert.ok(fable, 'Transformed Fable stays on battlefield (NOT sacrificed by Saga SBA)');
    assert.equal(fable.isFlipped, true, 'Fable is transformed to back face');
    assert.equal(fable.counters.lore ?? 0, 0, 'Lore counters cleared on exile-and-return transformed');
  });
});
