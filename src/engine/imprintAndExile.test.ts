import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialGameState,
  matchesHandExileFilter,
  applyGameAction,
} from './gameEngine';
import { getAvailableManaSources } from './mana';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance } from './types';

const UGINS_LABYRINTH: AtomicCard = {
  name: "Ugin's Labyrinth",
  manaValue: 0,
  colors: [],
  colorIdentity: [],
  type: 'Land',
  types: ['Land'],
  subtypes: [],
  text: "Imprint — When this land enters, you may exile a colorless card with mana value 7 or greater from your hand.\n{T}: Add {C}. If a card is exiled with this land, add {C}{C} instead.\n{T}: Return the exiled card to its owner's hand.",
};

const ISOCHRON_SCEPTER: AtomicCard = {
  name: 'Isochron Scepter',
  manaCost: '{2}',
  manaValue: 2,
  colors: [],
  colorIdentity: [],
  type: 'Artifact',
  types: ['Artifact'],
  subtypes: [],
  text: 'Imprint — When this artifact enters, you may exile an instant card with mana value 2 or less from your hand.\n{2}, {T}: You may copy the exiled card. If you do, you may cast the copy without paying its mana cost.',
};

const CHROME_MOX: AtomicCard = {
  name: 'Chrome Mox',
  manaCost: '{0}',
  manaValue: 0,
  colors: [],
  colorIdentity: [],
  type: 'Artifact',
  types: ['Artifact'],
  subtypes: [],
  text: 'Imprint — When this artifact enters, you may exile a nonartifact, nonland card from your hand.\n{T}: Add one mana of any of the exiled card\'s colors.',
};

const ULAMOGS_CRUSHER: AtomicCard = {
  name: "Ulamog's Crusher",
  manaCost: '{8}',
  manaValue: 8,
  colors: [],
  colorIdentity: [],
  type: 'Creature — Eldrazi',
  types: ['Creature'],
  subtypes: ['Eldrazi'],
  power: '8',
  toughness: '8',
  text: 'Annihilator 2\nThis creature attacks each combat if able.',
};

const ARTISAN_OF_KOZILEK: AtomicCard = {
  name: 'Artisan of Kozilek',
  manaCost: '{9}',
  manaValue: 9,
  colors: [],
  colorIdentity: [],
  type: 'Creature — Eldrazi',
  types: ['Creature'],
  subtypes: ['Eldrazi'],
  power: '10',
  toughness: '9',
  text: 'Annihilator 2',
};

const DEVOID_ELDRAZI: AtomicCard = {
  name: 'Breaker of Armies (Devoid Test)',
  manaCost: '{6}{U}',
  manaValue: 7,
  colors: ['U'],
  colorIdentity: ['U'],
  type: 'Creature — Eldrazi',
  types: ['Creature'],
  subtypes: ['Eldrazi'],
  keywords: ['Devoid'],
  power: '7',
  toughness: '7',
  text: 'Devoid (This card has no color.)',
};

const THOUGHT_KNOT_SEER: AtomicCard = {
  name: 'Thought-Knot Seer',
  manaCost: '{3}{C}',
  manaValue: 4,
  colors: [],
  colorIdentity: [],
  type: 'Creature — Eldrazi',
  types: ['Creature'],
  subtypes: ['Eldrazi'],
  power: '4',
  toughness: '4',
  text: '',
};

const ELESH_NORN: AtomicCard = {
  name: 'Elesh Norn, Grand Cenobite',
  manaCost: '{5}{W}{W}',
  manaValue: 7,
  colors: ['W'],
  colorIdentity: ['W'],
  type: 'Legendary Creature — Phyrexian Praetor',
  types: ['Creature'],
  subtypes: ['Phyrexian', 'Praetor'],
  power: '4',
  toughness: '7',
  text: 'Vigilance',
};

const SAVANNAH_LIONS: AtomicCard = {
  name: 'Savannah Lions',
  manaCost: '{W}',
  manaValue: 1,
  colors: ['W'],
  colorIdentity: ['W'],
  type: 'Creature — Cat',
  types: ['Creature'],
  subtypes: ['Cat'],
  power: '2',
  toughness: '1',
  text: '',
};

const MOUNTAIN: AtomicCard = {
  name: 'Mountain',
  manaValue: 0,
  colors: [],
  colorIdentity: ['R'],
  type: 'Basic Land — Mountain',
  supertypes: ['Basic'],
  types: ['Land'],
  subtypes: ['Mountain'],
  text: '({T}: Add {R}.)',
};

const LIGHTNING_BOLT: AtomicCard = {
  name: 'Lightning Bolt',
  manaCost: '{R}',
  manaValue: 1,
  colors: ['R'],
  colorIdentity: ['R'],
  type: 'Instant',
  types: ['Instant'],
  subtypes: [],
  text: 'Lightning Bolt deals 3 damage to any target.',
};

function makeMainPhaseState(p0HandCards: AtomicCard[]) {
  const deck: AtomicCard[] = Array.from({ length: 20 }, () => MOUNTAIN);
  let state = createInitialGameState(deck, deck, {
    mode: 'tabletop_2p',
    startingPlayerId: 0,
  });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
  state.phase = 'main1';
  state.activePlayerId = 0;
  state.players[0].landsPlayedThisTurn = 0;
  state.players[0].hand = p0HandCards.map((card): CardInstance => ({
    instanceId: `c_${state.nextUid++}`,
    card,
    ownerId: 0,
    controllerId: 0,
    zone: 'hand',
    tapped: false,
    summoningSick: true,
    damageMarked: 0,
    counters: {},
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    parsedAbilities: parseCardOracle(card),
  }));
  return state;
}

test('Parser: Ugin\'s Labyrinth parses count 1, optional, colorless MV>=7 filter, and conditional {C}{C} mana', () => {
  const abilities = parseCardOracle(UGINS_LABYRINTH);
  const etb = abilities.find((a) => a.kind === 'triggered' && a.trigger === 'ON_ETB');
  assert.ok(etb, 'Expected ON_ETB trigger');
  assert.equal(etb.effects.length, 1);
  const exileEff = etb.effects[0];
  assert.equal(exileEff.type, 'EXILE_CARDS');
  if (exileEff.type === 'EXILE_CARDS') {
    assert.equal(exileEff.fromZone, 'hand');
    assert.equal(exileEff.count, 1, 'Must NOT misread mana value 7 as count 7');
    assert.equal(exileEff.all, false);
    assert.equal(exileEff.optional, true);
    assert.equal(exileEff.handFilter?.colorless, true);
    assert.equal(exileEff.handFilter?.minManaValue, 7);
    assert.equal(exileEff.handFilter?.cardTypes, undefined, 'Must NOT pick up "land" from "When this land enters"');
  }

  const manaAb = abilities.find((a) => a.kind === 'mana');
  assert.ok(manaAb, 'Expected mana ability');
  assert.equal(manaAb.effects.length, 1, 'Conditional mana replacement must attach to the single ADD_MANA atom');
  const addMana = manaAb.effects[0];
  assert.equal(addMana.type, 'ADD_MANA');
  if (addMana.type === 'ADD_MANA') {
    assert.deepEqual(addMana.options, [['C']]);
    assert.deepEqual(addMana.ifExiledWithSelf, [['C', 'C']]);
  }

  const returnAb = abilities.find(
    (a) => a.kind === 'activated' && a.effects.some((e) => e.type === 'PLAY_OR_RETURN_EXILED')
  );
  assert.ok(returnAb, 'Expected activated ability to return exiled card to hand');
});

test('Parser: Isochron Scepter, Chrome Mox, and multi-card hand exile with MV qualifiers parse accurate counts & filters', () => {
  const scepterEtb = parseCardOracle(ISOCHRON_SCEPTER).find(
    (a) => a.kind === 'triggered' && a.trigger === 'ON_ETB'
  );
  assert.ok(scepterEtb);
  const scepterEff = scepterEtb.effects[0];
  assert.equal(scepterEff.type, 'EXILE_CARDS');
  if (scepterEff.type === 'EXILE_CARDS') {
    assert.equal(scepterEff.count, 1, 'Must NOT misread mana value 2 as count 2');
    assert.equal(scepterEff.optional, true);
    assert.deepEqual(scepterEff.handFilter?.cardTypes, ['Instant']);
    assert.equal(scepterEff.handFilter?.maxManaValue, 2);
  }

  const moxEtb = parseCardOracle(CHROME_MOX).find(
    (a) => a.kind === 'triggered' && a.trigger === 'ON_ETB'
  );
  assert.ok(moxEtb);
  const moxEff = moxEtb.effects[0];
  assert.equal(moxEff.type, 'EXILE_CARDS');
  if (moxEff.type === 'EXILE_CARDS') {
    assert.equal(moxEff.count, 1);
    assert.equal(moxEff.optional, true);
    assert.deepEqual(moxEff.handFilter?.excludeTypes, ['Artifact', 'Land']);
  }

  const syntheticTwo: AtomicCard = {
    name: 'Test Double Exile',
    manaCost: '{2}{U}',
    manaValue: 3,
    colors: ['U'],
    type: 'Sorcery',
    types: ['Sorcery'],
    text: 'Exile two blue cards with mana value 3 or less from your hand.',
  };
  const synSp = parseCardOracle(syntheticTwo).find((a) => a.kind === 'spell_effect');
  assert.ok(synSp);
  const synEff = synSp.effects[0];
  assert.equal(synEff.type, 'EXILE_CARDS');
  if (synEff.type === 'EXILE_CARDS') {
    assert.equal(synEff.count, 2, 'Must parse "two" and NOT "3" from mana value 3 or less');
    assert.deepEqual(synEff.handFilter?.colors, ['U']);
    assert.equal(synEff.handFilter?.maxManaValue, 3);
  }
});

test('Filter: matchesHandExileFilter enforces colorless (including Devoid), colors, types, and mana value bounds', () => {
  const uginFilter = { colorless: true, minManaValue: 7 };
  assert.equal(matchesHandExileFilter(ULAMOGS_CRUSHER, uginFilter), true);
  assert.equal(matchesHandExileFilter(DEVOID_ELDRAZI, uginFilter), true);
  assert.equal(matchesHandExileFilter(THOUGHT_KNOT_SEER, uginFilter), false);
  assert.equal(matchesHandExileFilter(ELESH_NORN, uginFilter), false);
  assert.equal(matchesHandExileFilter(MOUNTAIN, uginFilter), false);

  const scepterFilter = { cardTypes: ['Instant'], maxManaValue: 2 };
  assert.equal(matchesHandExileFilter(LIGHTNING_BOLT, scepterFilter), true);
  assert.equal(matchesHandExileFilter(SAVANNAH_LIONS, scepterFilter), false);
});

test('Engine: Ugin\'s Labyrinth prompts player to choose 1 eligible card, exiles ONLY that card, taps for {C}{C}, and returns it to hand', () => {
  let state = makeMainPhaseState([
    UGINS_LABYRINTH,
    ULAMOGS_CRUSHER,
    THOUGHT_KNOT_SEER,
    ELESH_NORN,
    SAVANNAH_LIONS,
    MOUNTAIN,
  ]);
  const labId = state.players[0].hand[0].instanceId;
  const crusherId = state.players[0].hand[1].instanceId;

  // Play Ugin's Labyrinth
  state = applyGameAction(state, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: labId,
  });

  // Hand must still have all 5 other cards untouched while awaiting choice!
  assert.equal(state.players[0].hand.length, 5, 'Must NOT exile entire hand automatically');
  assert.equal(state.players[0].exile.length, 0);
  assert.ok(state.pendingChoice, 'Expected interactive exile_from_hand pendingChoice');
  assert.equal(state.pendingChoice.kind, 'exile_from_hand');
  assert.equal(state.pendingChoice.optional, true);
  assert.equal(state.pendingChoice.count, 1);
  assert.deepEqual(
    state.pendingChoice.eligibleCardIds,
    [crusherId],
    'Only Ulamog\'s Crusher (colorless MV 8) should be eligible'
  );

  // Confirm exiling Ulamog's Crusher
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    exileIds: [crusherId],
  });

  assert.equal(state.pendingChoice, null);
  assert.equal(state.players[0].hand.length, 4, 'Other 4 cards must remain in hand');
  assert.equal(state.players[0].exile.length, 1, 'Exactly 1 card should be exiled');
  assert.equal(state.players[0].exile[0].card.name, "Ulamog's Crusher");

  const labOnBoard = state.players[0].battlefield.find((p) => p.card.name === "Ugin's Labyrinth");
  assert.ok(labOnBoard);
  assert.equal(
    state.players[0].exile[0].exiledByInstanceId,
    labOnBoard.instanceId,
    'Exiled card must stay linked to Ugin\'s Labyrinth'
  );

  // Auto-tapper mana source inspection must see {C}{C}
  const manaSources = getAvailableManaSources(state.players[0]);
  const labSource = manaSources.find((s) => s.instanceId === labOnBoard.instanceId);
  assert.ok(labSource);
  assert.deepEqual(labSource.options, [['C', 'C']]);

  // Tapping Ugin's Labyrinth must add {C}{C}
  const manaAb = labOnBoard.parsedAbilities.find((a) => a.kind === 'mana')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: labOnBoard.instanceId,
    abilityId: manaAb.id,
  });
  assert.equal(state.players[0].manaPool.C, 2, 'Imprinted Ugin\'s Labyrinth must add {C}{C}');

  // Untap Ugin's Labyrinth and return the exiled card to owner's hand
  state = applyGameAction(state, {
    type: 'SANDBOX_TOGGLE_TAP',
    instanceId: labOnBoard.instanceId,
  });
  const returnAb = labOnBoard.parsedAbilities.find(
    (a) => a.kind === 'activated' && a.effects.some((e) => e.type === 'PLAY_OR_RETURN_EXILED')
  )!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: labOnBoard.instanceId,
    abilityId: returnAb.id,
  });
  // Resolve stack if needed
  if (state.stack.length > 0) {
    state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
  }

  assert.equal(state.players[0].exile.length, 0, 'Exiled card should leave exile');
  assert.equal(state.players[0].hand.length, 5, 'Ulamog\'s Crusher should return to hand');
  assert.ok(
    state.players[0].hand.some((c) => c.card.name === "Ulamog's Crusher" && !c.exiledByInstanceId),
    'Returned card must have cleared exiledByInstanceId'
  );

  // Untap again and verify Ugin's Labyrinth now produces only {C}
  state = applyGameAction(state, {
    type: 'SANDBOX_TOGGLE_TAP',
    instanceId: labOnBoard.instanceId,
  });
  state.players[0].manaPool.C = 0;
  const sourcesAfterReturn = getAvailableManaSources(state.players[0]);
  const labAfterReturn = sourcesAfterReturn.find((s) => s.instanceId === labOnBoard.instanceId);
  assert.deepEqual(labAfterReturn?.options, [['C']]);
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: labOnBoard.instanceId,
    abilityId: manaAb.id,
  });
  assert.equal(state.players[0].manaPool.C, 1, 'Unimprinted Ugin\'s Labyrinth must revert to {C}');
});

test('Engine: declining Ugin\'s Labyrinth keeps all cards in hand and taps for {C}', () => {
  let state = makeMainPhaseState([UGINS_LABYRINTH, ULAMOGS_CRUSHER, ARTISAN_OF_KOZILEK, MOUNTAIN]);
  const labId = state.players[0].hand[0].instanceId;

  state = applyGameAction(state, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: labId,
  });
  assert.equal(state.pendingChoice?.kind, 'exile_from_hand');
  assert.equal(state.pendingChoice?.eligibleCardIds?.length, 2);
  assert.equal(state.pendingChoice?.count, 1);

  // Decline optional exile
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    exileIds: [],
  });
  assert.equal(state.pendingChoice, null);
  assert.equal(state.players[0].hand.length, 3);
  assert.equal(state.players[0].exile.length, 0);

  const labOnBoard = state.players[0].battlefield.find((p) => p.card.name === "Ugin's Labyrinth")!;
  const manaAb = labOnBoard.parsedAbilities.find((a) => a.kind === 'mana')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: labOnBoard.instanceId,
    abilityId: manaAb.id,
  });
  assert.equal(state.players[0].manaPool.C, 1);
});

test('Engine: playing Ugin\'s Labyrinth with no eligible cards in hand exiles nothing and does not stall', () => {
  let state = makeMainPhaseState([UGINS_LABYRINTH, SAVANNAH_LIONS, ELESH_NORN, THOUGHT_KNOT_SEER]);
  const labId = state.players[0].hand[0].instanceId;

  state = applyGameAction(state, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: labId,
  });

  assert.equal(state.pendingChoice, null, 'No empty choice modal should appear');
  assert.equal(state.players[0].hand.length, 3, 'All 3 non-matching cards must stay in hand');
  assert.equal(state.players[0].exile.length, 0);
});
