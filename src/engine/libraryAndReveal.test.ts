import assert from 'node:assert/strict';
import test from 'node:test';
import { redactStateForSeat, validatePeerAction } from '../p2p/p2pProtocol';
import { findCardByName } from './decks';
import { applyGameAction, createInitialGameState } from './gameEngine';
import {
  matchesLibraryFilter,
  parseLookTopBlock,
  parseSearchLibraryBlock,
} from './libraryOps';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, GameState } from './types';

function makeLand(name: string, subtype: string): AtomicCard {
  return {
    name,
    manaCost: '',
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    type: `Basic Land — ${subtype}`,
    types: ['Land'],
    subtypes: [subtype],
    supertypes: ['Basic'],
    text: '',
    keywords: [],
  };
}

function makeCreature(
  name: string,
  manaCost: string,
  manaValue: number,
  colors: AtomicCard['colors'],
  subtypes: string[] = ['Beast']
): AtomicCard {
  return {
    name,
    manaCost,
    manaValue,
    colors,
    colorIdentity: colors,
    type: `Creature — ${subtypes.join(' ')}`,
    types: ['Creature'],
    subtypes,
    supertypes: [],
    power: '3',
    toughness: '3',
    text: '',
    keywords: [],
  };
}

function makeArtifact(name: string): AtomicCard {
  return {
    name,
    manaCost: '{2}',
    manaValue: 2,
    colors: [],
    colorIdentity: [],
    type: 'Artifact',
    types: ['Artifact'],
    subtypes: [],
    supertypes: [],
    text: '{T}: Add {C}.',
    keywords: [],
  };
}

function makeSorcery(
  name: string,
  manaCost: string,
  manaValue: number,
  colors: AtomicCard['colors'],
  text: string
): AtomicCard {
  return {
    name,
    manaCost,
    manaValue,
    colors,
    colorIdentity: colors,
    type: 'Sorcery',
    types: ['Sorcery'],
    subtypes: [],
    supertypes: [],
    text,
    keywords: [],
  };
}

function setupMainPhaseGame(
  p0Deck: AtomicCard[],
  p1Deck: AtomicCard[] = Array.from({ length: 20 }, () => makeLand('Forest', 'Forest'))
): GameState {
  const state = createInitialGameState(p0Deck, p1Deck, {
    mode: 'tabletop_2p',
    startingPlayerId: 0,
    skipMulligan: true,
    openHands: false,
    rng: () => 0.1,
  });
  return state;
}

test('Parser: Ancient Stirrings parses as LOOK_TOP_LIBRARY (5, colorless, revealPicked=true, revealAll=false, rest=bottom)', () => {
  const card = findCardByName('Ancient Stirrings')!;
  assert.ok(card, 'Ancient Stirrings should be registered');
  const parsed = parseCardOracle(card);
  const spell = parsed.find((a) => a.kind === 'spell_effect');
  assert.ok(spell);
  assert.equal(spell.effects.length, 1);
  const eff = spell.effects[0];
  assert.equal(eff.type, 'LOOK_TOP_LIBRARY');
  if (eff.type === 'LOOK_TOP_LIBRARY') {
    assert.equal(eff.count, 5);
    assert.equal(eff.revealAll, false);
    assert.equal(eff.revealPicked, true);
    assert.equal(eff.pickCount, 1);
    assert.equal(eff.pickOptional, true);
    assert.equal(eff.pickFilter.kind, 'colorless');
    assert.equal(eff.pickDestination, 'hand');
    assert.equal(eff.restDestination, 'bottom_of_library');
  }
});

test('Parser: Malevolent Rumble parses as LOOK_TOP_LIBRARY (4, revealAll=true, permanent, rest=graveyard) + 0/1 Eldrazi Spawn token', () => {
  const card = findCardByName('Malevolent Rumble')!;
  assert.ok(card, 'Malevolent Rumble should be registered');
  const parsed = parseCardOracle(card);
  const spell = parsed.find((a) => a.kind === 'spell_effect');
  assert.ok(spell);
  assert.equal(spell.effects.length, 2);

  const lookEff = spell.effects[0];
  assert.equal(lookEff.type, 'LOOK_TOP_LIBRARY');
  if (lookEff.type === 'LOOK_TOP_LIBRARY') {
    assert.equal(lookEff.count, 4);
    assert.equal(lookEff.revealAll, true);
    assert.equal(lookEff.revealPicked, true);
    assert.equal(lookEff.pickFilter.kind, 'permanent');
    assert.equal(lookEff.pickDestination, 'hand');
    assert.equal(lookEff.restDestination, 'graveyard');
  }

  const tokenEff = spell.effects[1];
  assert.equal(tokenEff.type, 'CREATE_TOKEN');
  if (tokenEff.type === 'CREATE_TOKEN') {
    assert.equal(tokenEff.power, 0);
    assert.equal(tokenEff.toughness, 1);
    assert.deepEqual(tokenEff.subtypes, ['Eldrazi', 'Spawn']);
    assert.equal(tokenEff.text, 'Sacrifice this creature: Add {C}.');
  }
});

test('Parser: Impulse parses as non-reveal LOOK_TOP_LIBRARY (4, any, revealAll=false, revealPicked=false)', () => {
  const card = findCardByName('Impulse')!;
  const parsed = parseCardOracle(card);
  const spell = parsed.find((a) => a.kind === 'spell_effect');
  assert.ok(spell);
  const eff = spell.effects[0];
  assert.equal(eff.type, 'LOOK_TOP_LIBRARY');
  if (eff.type === 'LOOK_TOP_LIBRARY') {
    assert.equal(eff.count, 4);
    assert.equal(eff.revealAll, false);
    assert.equal(eff.revealPicked, false);
    assert.equal(eff.pickFilter.kind, 'any');
    assert.equal(eff.restDestination, 'bottom_of_library');
  }
});

test('Parser: Reveal-type vs Non-Reveal-type Library Searches', () => {
  const demonic = parseSearchLibraryBlock(findCardByName('Demonic Tutor')!.text!);
  assert.ok(demonic);
  assert.equal(demonic.effect.reveal, false);
  assert.equal(demonic.effect.destination, 'hand');
  assert.equal(demonic.effect.filter.kind, 'any');
  assert.equal(demonic.effect.optionalFailToFind, false);

  const vampiric = parseSearchLibraryBlock(findCardByName('Vampiric Tutor')!.text!);
  assert.ok(vampiric);
  assert.equal(vampiric.effect.reveal, false);
  assert.equal(vampiric.effect.destination, 'top_of_library');
  assert.equal(vampiric.effect.filter.kind, 'any');
  assert.match(vampiric.remainingText, /lose 2 life/i);

  const eladamri = parseSearchLibraryBlock(findCardByName("Eladamri's Call")!.text!);
  assert.ok(eladamri);
  assert.equal(eladamri.effect.reveal, true);
  assert.equal(eladamri.effect.destination, 'hand');
  assert.equal(eladamri.effect.filter.kind, 'creature');
  assert.equal(eladamri.effect.optionalFailToFind, true);

  const worldly = parseSearchLibraryBlock(findCardByName('Worldly Tutor')!.text!);
  assert.ok(worldly);
  assert.equal(worldly.effect.reveal, true);
  assert.equal(worldly.effect.destination, 'top_of_library');
  assert.equal(worldly.effect.filter.kind, 'creature');

  const sylvan = parseSearchLibraryBlock(findCardByName('Sylvan Scrying')!.text!);
  assert.ok(sylvan);
  assert.equal(sylvan.effect.reveal, true);
  assert.equal(sylvan.effect.destination, 'hand');
  assert.equal(sylvan.effect.filter.kind, 'land');

  const lookStockUp = parseLookTopBlock(
    'Look at the top five cards of your library. Put two of them into your hand and the rest on the bottom of your library in any order.'
  );
  assert.ok(lookStockUp);
  assert.equal(lookStockUp.effect.count, 5);
  assert.equal(lookStockUp.effect.pickCount, 2);
  assert.equal(lookStockUp.effect.revealPicked, false);
});

test('Gameplay: Ancient Stirrings filters colorless cards, reveals ONLY the picked card, and orders rest on bottom', () => {
  const forest = makeLand('Forest', 'Forest');
  const solRing = makeArtifact('Mind Stone');
  const greenBeast = makeCreature('Leatherback Baloth', '{G}{G}{G}', 3, ['G']);
  const greenSpell = makeSorcery('Rampant Test', '{1}{G}', 2, ['G'], 'Draw a card.');
  const eldrazi = makeCreature('Thought-Knot Seer', '{3}{C}', 4, [], ['Eldrazi']);

  const baseDeck = Array.from({ length: 20 }, () => forest);
  let state = setupMainPhaseGame(baseDeck);

  // Set exact top 5 cards of P0 library: [greenBeast, solRing, greenSpell, eldrazi, greenBeast]
  const ancientStirrings = findCardByName('Ancient Stirrings')!;
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: ancientStirrings,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'G',
    delta: 1,
  });

  // Replace top 5 library entries deterministically
  const top5Cards = [greenBeast, solRing, greenSpell, eldrazi, greenBeast];
  for (let i = 0; i < 5; i++) {
    state.players[0].library[i].card = top5Cards[i];
    state.players[0].library[i].parsedAbilities = parseCardOracle(top5Cards[i]);
  }
  const expectedTopIds = state.players[0].library.slice(0, 5).map((c) => c.instanceId);

  const stirringsInst = state.players[0].hand.find(
    (c) => c.card.name === 'Ancient Stirrings'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: stirringsInst.instanceId,
  });

  // Pending choice should be look_top_library with ONLY solRing and eldrazi eligible!
  assert.equal(state.pendingChoice?.kind, 'look_top_library');
  assert.equal(state.pendingChoice?.revealAll, false);
  assert.equal(state.pendingChoice?.revealPicked, true);
  assert.deepEqual(state.pendingChoice?.cardIds, expectedTopIds);
  assert.deepEqual(state.pendingChoice?.eligibleCardIds, [
    expectedTopIds[1],
    expectedTopIds[3],
  ]);

  // Pick Thought-Knot Seer (expectedTopIds[3]) and order rest in reverse
  const restOrder = [
    expectedTopIds[4],
    expectedTopIds[2],
    expectedTopIds[1],
    expectedTopIds[0],
  ];
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    pickedIds: [expectedTopIds[3]],
    orderedRestIds: restOrder,
  });

  assert.equal(state.pendingChoice, null);
  const inHand = state.players[0].hand.find(
    (c) => c.instanceId === expectedTopIds[3]
  );
  assert.ok(inHand, 'Picked colorless card should be in hand');
  assert.equal(inHand.revealedToAll, true, 'Picked card must be marked revealedToAll');

  // Last 4 cards of library should match exact orderedRestIds
  const bottom4Ids = state.players[0].library.slice(-4).map((c) => c.instanceId);
  assert.deepEqual(bottom4Ids, restOrder);

  // Reveal history must contain ONLY Thought-Knot Seer (the 4 bottomed cards stay secret!)
  assert.equal(state.revealHistory.length, 1);
  assert.equal(state.revealHistory[0].sourceName, 'Ancient Stirrings');
  assert.equal(state.revealHistory[0].cards.length, 1);
  assert.equal(state.revealHistory[0].cards[0].card.name, 'Thought-Knot Seer');
  assert.equal(state.revealHistory[0].cards[0].outcome, 'hand');
});

test('Gameplay: Malevolent Rumble reveals ALL 4 cards, sends rest to graveyard, and creates Eldrazi Spawn token', () => {
  const forest = makeLand('Forest', 'Forest');
  const greenBeast = makeCreature('Tarmogoyf', '{1}{G}', 2, ['G']);
  const sorc = makeSorcery('Explore Test', '{1}{G}', 2, ['G'], 'Draw a card.');
  const rumble = findCardByName('Malevolent Rumble')!;

  let state = setupMainPhaseGame(Array.from({ length: 20 }, () => forest));
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: rumble,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'G',
    delta: 2,
  });

  const top4 = [sorc, greenBeast, forest, sorc];
  for (let i = 0; i < 4; i++) {
    state.players[0].library[i].card = top4[i];
    state.players[0].library[i].parsedAbilities = parseCardOracle(top4[i]);
  }
  const top4Ids = state.players[0].library.slice(0, 4).map((c) => c.instanceId);

  const rumbleInst = state.players[0].hand.find(
    (c) => c.card.name === 'Malevolent Rumble'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: rumbleInst.instanceId,
  });

  // Only permanent cards (greenBeast & forest) are eligible
  assert.equal(state.pendingChoice?.kind, 'look_top_library');
  assert.equal(state.pendingChoice?.revealAll, true);
  assert.deepEqual(state.pendingChoice?.eligibleCardIds, [
    top4Ids[1],
    top4Ids[2],
  ]);

  // Pick Tarmogoyf
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    pickedIds: [top4Ids[1]],
  });

  assert.equal(state.pendingChoice, null);
  const picked = state.players[0].hand.find((c) => c.instanceId === top4Ids[1]);
  assert.ok(picked);
  assert.equal(picked.revealedToAll, true);

  // Other 3 cards went to graveyard (plus Malevolent Rumble itself)
  const gyIds = new Set(state.players[0].graveyard.map((c) => c.instanceId));
  assert.ok(gyIds.has(top4Ids[0]));
  assert.ok(gyIds.has(top4Ids[2]));
  assert.ok(gyIds.has(top4Ids[3]));

  // Reveal history must record ALL 4 cards with exact outcomes
  assert.equal(state.revealHistory.length, 1);
  assert.equal(state.revealHistory[0].cards.length, 4);
  assert.equal(state.revealHistory[0].cards[1].outcome, 'hand');
  assert.equal(state.revealHistory[0].cards[0].outcome, 'graveyard');
  assert.equal(state.revealHistory[0].cards[2].outcome, 'graveyard');
  assert.equal(state.revealHistory[0].cards[3].outcome, 'graveyard');

  // Eldrazi Spawn 0/1 token was created with sacrifice mana ability
  const spawn = state.players[0].battlefield.find((p) =>
    p.card.subtypes.includes('Spawn')
  );
  assert.ok(spawn, 'Eldrazi Spawn token should be on the battlefield');
  assert.equal(spawn.card.power, '0');
  assert.equal(spawn.card.toughness, '1');
  assert.ok(
    spawn.parsedAbilities.some((a) => a.kind === 'mana' && a.cost?.sacrificeSelf),
    'Eldrazi Spawn should have Sacrifice: Add {C} mana ability'
  );
});

test('Gameplay: Non-reveal Look (Impulse) and Non-reveal Search (Demonic Tutor) never leak to revealHistory or opponent', () => {
  const forest = makeLand('Forest', 'Forest');
  const beast = makeCreature('Questing Beast', '{2}{G}{G}', 4, ['G']);
  let state = setupMainPhaseGame([
    ...Array.from({ length: 15 }, () => forest),
    beast,
    beast,
    beast,
    beast,
    beast,
  ]);

  // 1. Cast Impulse (non-reveal top 4)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: findCardByName('Impulse')!,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'U',
    delta: 2,
  });
  const impulseInst = state.players[0].hand.find((c) => c.card.name === 'Impulse')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: impulseInst.instanceId,
  });

  assert.equal(state.pendingChoice?.kind, 'look_top_library');
  assert.equal(state.pendingChoice?.revealPicked, false);
  const impulsePickId = state.pendingChoice!.cardIds[0];
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    pickedIds: [impulsePickId],
  });

  assert.equal(state.revealHistory.length, 0, 'Impulse must NOT add to revealHistory');
  const impulseCardInHand = state.players[0].hand.find(
    (c) => c.instanceId === impulsePickId
  );
  assert.equal(impulseCardInHand?.revealedToAll, false);

  // 2. Cast Demonic Tutor (non-reveal search)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: findCardByName('Demonic Tutor')!,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'B',
    delta: 2,
  });
  const tutorInst = state.players[0].hand.find(
    (c) => c.card.name === 'Demonic Tutor'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: tutorInst.instanceId,
  });

  assert.equal(state.pendingChoice?.kind, 'search_library');
  assert.equal(state.pendingChoice?.reveal, false);
  const targetBeast = state.players[0].library.find(
    (c) => c.card.name === 'Questing Beast'
  )!;
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    selectedCardId: targetBeast.instanceId,
  });

  assert.equal(state.revealHistory.length, 0, 'Demonic Tutor must NOT reveal');
  const tutored = state.players[0].hand.find(
    (c) => c.instanceId === targetBeast.instanceId
  );
  assert.ok(tutored);
  assert.equal(tutored.revealedToAll, false);
  assert.doesNotMatch(
    state.log[0].message,
    /Questing Beast/,
    'Private tutor log must not leak card name'
  );
});

test('Gameplay & P2P: Reveal-type search (Eladamri\'s Call) reveals card to both players and clears when played', () => {
  const forest = makeLand('Forest', 'Forest');
  const angel = makeCreature('Serra Angel', '{3}{W}{W}', 5, ['W'], ['Angel']);
  let state = setupMainPhaseGame([
    ...Array.from({ length: 16 }, () => forest),
    angel,
    angel,
    angel,
    angel,
  ]);

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: findCardByName("Eladamri's Call")!,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'G',
    delta: 1,
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'W',
    delta: 1,
  });

  const callInst = state.players[0].hand.find(
    (c) => c.card.name === "Eladamri's Call"
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: callInst.instanceId,
  });

  assert.equal(state.pendingChoice?.kind, 'search_library');
  assert.equal(state.pendingChoice?.reveal, true);

  // While pendingChoice is open for seat 0, P2P redaction for seat 0 keeps choice cards visible,
  // while seat 1 still sees seat 0's library redacted!
  const seat0RedactedDuringChoice = redactStateForSeat(state, 0);
  const choiceId = state.pendingChoice!.cardIds[0];
  const visibleToChooser = seat0RedactedDuringChoice.players[0].library.find(
    (c) => c.instanceId === choiceId
  );
  assert.equal(visibleToChooser?.card.name, 'Serra Angel');

  const seat1RedactedDuringChoice = redactStateForSeat(state, 1);
  const hiddenFromOpp = seat1RedactedDuringChoice.players[0].library.find(
    (c) => c.instanceId === choiceId
  );
  assert.equal(hiddenFromOpp?.card.name, 'Hidden Card');

  // Resolve search
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    selectedCardId: choiceId,
  });

  assert.equal(state.revealHistory.length, 1);
  assert.equal(state.revealHistory[0].cards[0].card.name, 'Serra Angel');
  assert.match(state.log[0].message, /reveals Serra Angel/);

  // Now check P2P redaction for opponent (seat 1):
  // The revealed Serra Angel in P0's hand MUST stay visible, while unrevealed hand cards remain redacted!
  const redactedForOpp = redactStateForSeat(state, 1);
  const oppVisibleAngel = redactedForOpp.players[0].hand.find(
    (c) => c.instanceId === choiceId
  );
  assert.equal(oppVisibleAngel?.card.name, 'Serra Angel');
  assert.equal(oppVisibleAngel?.revealedToAll, true);
  assert.equal(redactedForOpp.revealHistory.length, 1);

  const otherHiddenCard = redactedForOpp.players[0].hand.find(
    (c) => c.instanceId !== choiceId
  );
  assert.equal(otherHiddenCard?.card.name, 'Hidden Card');

  // Manual REVEAL_CARD validation in P2P
  assert.equal(
    validatePeerAction(state, 0, {
      type: 'REVEAL_CARD',
      playerId: 0,
      instanceId: state.players[0].hand[0].instanceId,
    }).allowed,
    true
  );
  assert.equal(
    validatePeerAction(state, 1, {
      type: 'REVEAL_CARD',
      playerId: 0,
      instanceId: state.players[0].hand[0].instanceId,
    }).allowed,
    false
  );

  // Casting the revealed Serra Angel clears revealedToAll as it leaves hand
  state = applyGameAction(state, {
    type: 'SANDBOX_ADJUST_MANA',
    playerId: 0,
    color: 'W',
    delta: 5,
  });
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: choiceId,
  });
  const onBoard = state.players[0].battlefield.find(
    (c) => c.instanceId === choiceId
  );
  assert.ok(onBoard);
  assert.equal(onBoard.revealedToAll, false);
});

test('Manual REVEAL_CARD and REVEAL_HAND actions record shared RevealEvents', () => {
  const forest = makeLand('Forest', 'Forest');
  let state = setupMainPhaseGame(Array.from({ length: 20 }, () => forest));
  const firstHandId = state.players[0].hand[0].instanceId;

  state = applyGameAction(state, {
    type: 'REVEAL_CARD',
    playerId: 0,
    instanceId: firstHandId,
  });
  assert.equal(state.players[0].hand[0].revealedToAll, true);
  assert.equal(state.revealHistory.length, 1);
  assert.equal(state.revealHistory[0].sourceName, 'Hand Reveal');

  state = applyGameAction(state, {
    type: 'REVEAL_HAND',
    playerId: 1,
  });
  assert.ok(state.players[1].hand.every((c) => c.revealedToAll === true));
  assert.equal(state.revealHistory.length, 2);
  assert.equal(state.revealHistory[0].sourceName, 'Reveal Hand');
  assert.equal(state.revealHistory[0].cards.length, state.players[1].hand.length);
});

test('matchesLibraryFilter handles colorless, permanent, subtype, and maxManaValue accurately', () => {
  const forest = makeLand('Forest', 'Forest');
  const artifact = makeArtifact('Sol Ring');
  const greenCreature = makeCreature('Llanowar Elves', '{G}', 1, ['G'], ['Elf', 'Druid']);
  const greenSorcery = makeSorcery('Cultivate', '{2}{G}', 3, ['G'], '');

  assert.equal(matchesLibraryFilter(forest, { kind: 'colorless', label: 'colorless' }), true);
  assert.equal(matchesLibraryFilter(artifact, { kind: 'colorless', label: 'colorless' }), true);
  assert.equal(matchesLibraryFilter(greenCreature, { kind: 'colorless', label: 'colorless' }), false);

  assert.equal(matchesLibraryFilter(greenCreature, { kind: 'permanent', label: 'permanent' }), true);
  assert.equal(matchesLibraryFilter(forest, { kind: 'permanent', label: 'permanent' }), true);
  assert.equal(matchesLibraryFilter(greenSorcery, { kind: 'permanent', label: 'permanent' }), false);

  assert.equal(
    matchesLibraryFilter(greenCreature, { kind: 'subtype', subtypes: ['Elf'], label: 'Elf' }),
    true
  );
  assert.equal(
    matchesLibraryFilter(greenCreature, {
      kind: 'creature',
      maxManaValue: 1,
      label: 'creature (MV <= 1)',
    }),
    true
  );
  assert.equal(
    matchesLibraryFilter(greenCreature, {
      kind: 'creature',
      maxManaValue: 0,
      label: 'creature (MV <= 0)',
    }),
    false
  );
});
