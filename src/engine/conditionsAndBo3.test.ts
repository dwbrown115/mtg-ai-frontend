import assert from 'node:assert/strict';
import test from 'node:test';
import { computeNextBotAction } from './botAi';
import {
  doesPermanentEnterTapped,
  evaluateBoardCondition,
  parseBoardCondition,
} from './conditions';
import {
  applyGameAction,
  canActivatePermanentAbility,
  createInitialGameState,
} from './gameEngine';
import {
  advanceToNextGame,
  applySideboardSwapInSeries,
  computeSideboardDiff,
  createMatchSeries,
  markSeatSideboardReady,
  recordGameResult,
  restoreGame1Decklist,
  setNextStarterInSeries,
  validateSideboardedDeck,
} from './matchSeries';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance, GameState } from './types';

let testInstSeq = 1;
function makeCardInstance(
  card: AtomicCard,
  ownerId: 0 | 1,
  zone: CardInstance['zone'] = 'battlefield'
): CardInstance {
  const baseLoyalty = card.loyalty ? parseInt(card.loyalty, 10) || 0 : 0;
  return {
    instanceId: `test_inst_${testInstSeq++}`,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: baseLoyalty > 0 ? { loyalty: baseLoyalty } : {},
    parsedAbilities: parseCardOracle(card),
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    tempTypes: [],
    tempSubtypes: [],
    tempAbilities: [],
  };
}

function makeCard(partial: Partial<AtomicCard> & { name: string }): AtomicCard {
  return {
    name: partial.name,
    manaCost: partial.manaCost ?? '',
    manaValue: partial.manaValue ?? 0,
    colors: partial.colors ?? [],
    colorIdentity: partial.colorIdentity ?? [],
    types: partial.types ?? ['Land'],
    supertypes: partial.supertypes ?? [],
    subtypes: partial.subtypes ?? [],
    type: partial.type ?? 'Land',
    text: partial.text ?? '',
    power: partial.power,
    toughness: partial.toughness,
    loyalty: partial.loyalty,
    keywords: partial.keywords ?? [],
    layout: 'normal',
  };
}

const BASIC_FOREST = makeCard({
  name: 'Forest',
  types: ['Land'],
  supertypes: ['Basic'],
  subtypes: ['Forest'],
  type: 'Basic Land — Forest',
  text: '({T}: Add {G}.)',
});

const BASIC_PLAINS = makeCard({
  name: 'Plains',
  types: ['Land'],
  supertypes: ['Basic'],
  subtypes: ['Plains'],
  type: 'Basic Land — Plains',
  text: '({T}: Add {W}.)',
});

const BASIC_MOUNTAIN = makeCard({
  name: 'Mountain',
  types: ['Land'],
  supertypes: ['Basic'],
  subtypes: ['Mountain'],
  type: 'Basic Land — Mountain',
  text: '({T}: Add {R}.)',
});

const INDATHA_TRIOME = makeCard({
  name: 'Indatha Triome',
  types: ['Land'],
  subtypes: ['Plains', 'Swamp', 'Forest'],
  type: 'Land — Plains Swamp Forest',
  text: '({T}: Add {W}, {B}, or {G}.)\nIndatha Triome enters the battlefield tapped.\nCycling {3}',
});

const SHIFTING_WOODLAND = makeCard({
  name: 'Shifting Woodland',
  types: ['Land'],
  type: 'Land',
  text: 'This land enters tapped unless you control a Forest.\n{T}: Add {G}.\nDelirium — {2}{G}{G}: Draw a card. Activate only if there are four or more card types among cards in your graveyard.',
});

const SUNPETAL_GROVE = makeCard({
  name: 'Sunpetal Grove',
  types: ['Land'],
  type: 'Land',
  text: 'Sunpetal Grove enters the battlefield tapped unless you control a Forest or a Plains.\n{T}: Add {G} or {W}.',
});

const BLOOMING_MARSH = makeCard({
  name: 'Blooming Marsh',
  types: ['Land'],
  type: 'Land',
  text: 'This land enters tapped unless you control two or fewer other lands.\n{T}: Add {B} or {G}.',
});

const OVERGROWN_FARMLAND = makeCard({
  name: 'Overgrown Farmland',
  types: ['Land'],
  type: 'Land',
  text: 'Overgrown Farmland enters the battlefield tapped unless you control two or more other lands.\n{T}: Add {G} or {W}.',
});

const CANOPY_VISTA = makeCard({
  name: 'Canopy Vista',
  types: ['Land'],
  subtypes: ['Forest', 'Plains'],
  type: 'Land — Forest Plains',
  text: '({T}: Add {G} or {W}.)\nCanopy Vista enters the battlefield tapped unless you control two or more basic lands.',
});

const FORTIFIED_VILLAGE = makeCard({
  name: 'Fortified Village',
  types: ['Land'],
  type: 'Land',
  text: "As Fortified Village enters the battlefield, you may reveal a Forest or Plains card from your hand. If you don't, Fortified Village enters the battlefield tapped.\n{T}: Add {G} or {W}.",
});

function createBlankMain1State(): GameState {
  const filler = Array.from({ length: 20 }, () => BASIC_FOREST);
  const state = createInitialGameState(filler, filler, {
    mode: 'vs_ai',
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  state.phase = 'main1';
  state.activePlayerId = 0;
  state.players[0].hand = [];
  state.players[0].battlefield = [];
  state.players[0].graveyard = [];
  state.players[0].landsPlayedThisTurn = 0;
  return state;
}

test('Shifting Woodland enters tapped with 0 Forests, untapped with Forest or Triome (Forest subtype)', () => {
  // 1) No Forest on board -> enters tapped
  const s1 = createBlankMain1State();
  const woodland1 = makeCardInstance(SHIFTING_WOODLAND, 0);
  s1.players[0].hand = [woodland1];
  const after1 = applyGameAction(s1, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: woodland1.instanceId,
  });
  const onBoard1 = after1.players[0].battlefield.find(
    (c) => c.instanceId === woodland1.instanceId
  );
  assert.ok(onBoard1, 'Shifting Woodland should enter the battlefield');
  assert.equal(onBoard1.tapped, true, 'Should enter tapped with 0 Forests');

  // 2) Basic Forest on board -> enters untapped
  const s2 = createBlankMain1State();
  s2.players[0].battlefield = [makeCardInstance(BASIC_FOREST, 0)];
  const woodland2 = makeCardInstance(SHIFTING_WOODLAND, 0);
  s2.players[0].hand = [woodland2];
  const after2 = applyGameAction(s2, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: woodland2.instanceId,
  });
  const onBoard2 = after2.players[0].battlefield.find(
    (c) => c.instanceId === woodland2.instanceId
  );
  assert.ok(onBoard2);
  assert.equal(
    onBoard2.tapped,
    false,
    'Should enter untapped when controlling a basic Forest'
  );

  // 3) Indatha Triome (subtype Forest) on board -> enters untapped
  const s3 = createBlankMain1State();
  s3.players[0].battlefield = [makeCardInstance(INDATHA_TRIOME, 0)];
  const woodland3 = makeCardInstance(SHIFTING_WOODLAND, 0);
  s3.players[0].hand = [woodland3];
  const after3 = applyGameAction(s3, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: woodland3.instanceId,
  });
  const onBoard3 = after3.players[0].battlefield.find(
    (c) => c.instanceId === woodland3.instanceId
  );
  assert.ok(onBoard3);
  assert.equal(
    onBoard3.tapped,
    false,
    'Should enter untapped when controlling a non-basic Forest (Indatha Triome)'
  );
});

test('Shifting Woodland Delirium activated ability requires 4+ card types in graveyard', () => {
  const state = createBlankMain1State();
  const woodland = makeCardInstance(SHIFTING_WOODLAND, 0);
  state.players[0].battlefield = [woodland];
  state.players[0].manaPool.G = 4;

  const deliriumAb = woodland.parsedAbilities.find(
    (a) => a.kind === 'activated'
  );
  assert.ok(deliriumAb, 'Should parse Delirium activated ability');
  assert.equal(
    deliriumAb.cost?.manaCost,
    '{2}{G}{G}',
    'Should strip Delirium ability word and parse {2}{G}{G} mana cost'
  );
  assert.ok(
    deliriumAb.cost?.activationCondition,
    'Should parse activationCondition for Delirium'
  );

  // 3 card types in graveyard -> NOT activatable
  state.players[0].graveyard = [
    makeCardInstance(BASIC_FOREST, 0),
    makeCardInstance(
      makeCard({
        name: 'Shock',
        types: ['Instant'],
        type: 'Instant',
        text: 'Shock deals 2 damage to any target.',
      }),
      0
    ),
    makeCardInstance(
      makeCard({
        name: 'Grizzly Bears',
        types: ['Creature'],
        type: 'Creature — Bear',
        power: '2',
        toughness: '2',
      }),
      0
    ),
  ];
  const check3 = canActivatePermanentAbility(state, 0, woodland, deliriumAb);
  assert.equal(
    check3.activatable,
    false,
    'Delirium should be blocked with only 3 card types in graveyard'
  );

  // Add 4th card type (Sorcery) -> activatable!
  state.players[0].graveyard.push(
    makeCardInstance(
      makeCard({
        name: 'Divination',
        types: ['Sorcery'],
        type: 'Sorcery',
        text: 'Draw two cards.',
      }),
      0
    )
  );
  const check4 = canActivatePermanentAbility(state, 0, woodland, deliriumAb);
  assert.equal(
    check4.activatable,
    true,
    'Delirium should be activatable with 4 card types in graveyard'
  );
});

test('Checkland, Fastland, Slowland, Tangoland, and Reveal Land boardstate evaluation', () => {
  // Checkland: Sunpetal Grove (Forest or Plains)
  const sCheck = createBlankMain1State();
  sCheck.players[0].battlefield = [makeCardInstance(BASIC_MOUNTAIN, 0)];
  assert.equal(
    doesPermanentEnterTapped(sCheck, makeCardInstance(SUNPETAL_GROVE, 0)),
    true,
    'Sunpetal Grove tapped with only Mountain'
  );
  sCheck.players[0].battlefield.push(makeCardInstance(BASIC_PLAINS, 0));
  assert.equal(
    doesPermanentEnterTapped(sCheck, makeCardInstance(SUNPETAL_GROVE, 0)),
    false,
    'Sunpetal Grove untapped with Plains'
  );

  // Fastland: Blooming Marsh (two or fewer other lands)
  const sFast = createBlankMain1State();
  sFast.players[0].battlefield = [
    makeCardInstance(BASIC_FOREST, 0),
    makeCardInstance(BASIC_PLAINS, 0),
  ];
  assert.equal(
    doesPermanentEnterTapped(sFast, makeCardInstance(BLOOMING_MARSH, 0)),
    false,
    'Fastland untapped with 2 other lands'
  );
  sFast.players[0].battlefield.push(makeCardInstance(BASIC_MOUNTAIN, 0));
  assert.equal(
    doesPermanentEnterTapped(sFast, makeCardInstance(BLOOMING_MARSH, 0)),
    true,
    'Fastland tapped with 3 other lands'
  );

  // Slowland: Overgrown Farmland (two or more other lands)
  const sSlow = createBlankMain1State();
  sSlow.players[0].battlefield = [makeCardInstance(BASIC_FOREST, 0)];
  assert.equal(
    doesPermanentEnterTapped(sSlow, makeCardInstance(OVERGROWN_FARMLAND, 0)),
    true,
    'Slowland tapped with 1 other land'
  );
  sSlow.players[0].battlefield.push(makeCardInstance(BASIC_MOUNTAIN, 0));
  assert.equal(
    doesPermanentEnterTapped(sSlow, makeCardInstance(OVERGROWN_FARMLAND, 0)),
    false,
    'Slowland untapped with 2 other lands'
  );

  // Tangoland: Canopy Vista (two or more basic lands)
  const sTango = createBlankMain1State();
  sTango.players[0].battlefield = [
    makeCardInstance(BASIC_FOREST, 0),
    makeCardInstance(INDATHA_TRIOME, 0),
  ];
  assert.equal(
    doesPermanentEnterTapped(sTango, makeCardInstance(CANOPY_VISTA, 0)),
    true,
    'Tangoland tapped with only 1 basic land + 1 nonbasic'
  );
  sTango.players[0].battlefield.push(makeCardInstance(BASIC_PLAINS, 0));
  assert.equal(
    doesPermanentEnterTapped(sTango, makeCardInstance(CANOPY_VISTA, 0)),
    false,
    'Tangoland untapped with 2 basic lands'
  );

  // Reveal land: Fortified Village (reveal a Forest or Plains card from hand)
  const sReveal = createBlankMain1State();
  sReveal.players[0].hand = [makeCardInstance(BASIC_MOUNTAIN, 0)];
  assert.equal(
    doesPermanentEnterTapped(sReveal, makeCardInstance(FORTIFIED_VILLAGE, 0)),
    true,
    'Reveal land tapped with no Forest/Plains in hand'
  );
  sReveal.players[0].hand.push(makeCardInstance(BASIC_FOREST, 0));
  assert.equal(
    doesPermanentEnterTapped(sReveal, makeCardInstance(FORTIFIED_VILLAGE, 0)),
    false,
    'Reveal land untapped when holding a Forest in hand'
  );
});

test('Intervening-if ETB trigger obeys CR 603.4 (trigger time AND resolution time)', () => {
  const GROVE_SCOUT = makeCard({
    name: 'Grove Scout',
    manaCost: '{1}{G}',
    manaValue: 2,
    colors: ['G'],
    types: ['Creature'],
    subtypes: ['Elf', 'Scout'],
    type: 'Creature — Elf Scout',
    power: '2',
    toughness: '2',
    text: 'When Grove Scout enters the battlefield, if you control a Forest, draw a card.',
  });

  // Case A: 0 Forests on board -> trigger does not even go on stack
  const sA = createBlankMain1State();
  const scoutA = makeCardInstance(GROVE_SCOUT, 0);
  sA.players[0].hand = [scoutA];
  sA.players[0].manaPool.G = 2;
  let nextA = applyGameAction(sA, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: scoutA.instanceId,
    fromZone: 'hand',
  });
  nextA = applyGameAction(nextA, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    nextA.stack.length,
    0,
    'Intervening-if trigger must not trigger if condition is false'
  );
  assert.equal(nextA.players[0].hand.length, 0);

  // Case B: Forest on board -> triggers and draws a card
  const sB = createBlankMain1State();
  const forestB = makeCardInstance(BASIC_FOREST, 0);
  sB.players[0].battlefield = [forestB];
  const scoutB = makeCardInstance(GROVE_SCOUT, 0);
  sB.players[0].hand = [scoutB];
  sB.players[0].manaPool.G = 2;
  let nextB = applyGameAction(sB, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: scoutB.instanceId,
    fromZone: 'hand',
  });
  nextB = applyGameAction(nextB, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    nextB.stack.length,
    1,
    'Intervening-if trigger should be on the stack'
  );
  nextB = applyGameAction(nextB, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    nextB.players[0].hand.length,
    1,
    'Should draw 1 card when Forest is still controlled on resolution'
  );

  // Case C: Forest removed BEFORE trigger resolves -> fizzles on resolution (CR 603.4)
  const sC = createBlankMain1State();
  const forestC = makeCardInstance(BASIC_FOREST, 0);
  sC.players[0].battlefield = [forestC];
  const scoutC = makeCardInstance(GROVE_SCOUT, 0);
  sC.players[0].hand = [scoutC];
  sC.players[0].manaPool.G = 2;
  let nextC = applyGameAction(sC, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: scoutC.instanceId,
    fromZone: 'hand',
  });
  nextC = applyGameAction(nextC, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(nextC.stack.length, 1);
  // Remove the Forest before resolving the trigger
  nextC.players[0].battlefield = nextC.players[0].battlefield.filter(
    (c) => c.instanceId !== forestC.instanceId
  );
  nextC = applyGameAction(nextC, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    nextC.players[0].hand.length,
    0,
    'Trigger must do nothing if condition became false before resolution'
  );
});

test('Conditional spell effects (Metalcraft / Ferocious / artifact check) evaluate live boardstate', () => {
  const FEROCIOUS_DRAW = makeCard({
    name: 'Savage Insight',
    manaCost: '{1}{G}',
    manaValue: 2,
    colors: ['G'],
    types: ['Sorcery'],
    type: 'Sorcery',
    text: 'If you control a creature with power 4 or greater, draw two cards.',
  });

  const parsed = parseCardOracle(FEROCIOUS_DRAW);
  assert.ok(parsed.some((a) => a.effects.some((e) => e.type === 'CONDITIONAL')));

  const state = createBlankMain1State();
  const spell = makeCardInstance(FEROCIOUS_DRAW, 0);
  state.players[0].hand = [spell];
  state.players[0].manaPool.G = 2;
  state.players[0].battlefield = [
    makeCardInstance(
      makeCard({
        name: 'Beast',
        types: ['Creature'],
        type: 'Creature — Beast',
        power: '4',
        toughness: '4',
      }),
      0
    ),
  ];

  let next = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: spell.instanceId,
    fromZone: 'hand',
  });
  next = applyGameAction(next, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    next.players[0].hand.length,
    2,
    'Ferocious conditional spell should draw 2 cards with a 4/4 on board'
  );
});

test('Bot AI prioritizes playing basic Forest before conditional checkland so Turn 2 checkland enters untapped', () => {
  const state = createBlankMain1State();
  state.activePlayerId = 1;
  const woodland = makeCardInstance(SHIFTING_WOODLAND, 1);
  const forest = makeCardInstance(BASIC_FOREST, 1);
  state.players[1].hand = [woodland, forest];
  state.players[1].battlefield = [];
  state.players[1].landsPlayedThisTurn = 0;

  const action = computeNextBotAction(state, 1);
  assert.ok(action && action.type === 'PLAY_LAND');
  assert.equal(
    action.instanceId,
    forest.instanceId,
    'Bot should play untapped Forest on Turn 1 instead of tapped Shifting Woodland'
  );
});

test('parseBoardCondition handles Threshold, Metalcraft, and life totals', () => {
  const condThresh = parseBoardCondition(
    'there are seven or more cards in your graveyard'
  );
  assert.equal(condThresh?.kind, 'graveyard_count');

  const condMetal = parseBoardCondition('you control three or more artifacts');
  assert.equal(condMetal?.kind, 'control_count');

  const condLife = parseBoardCondition('you have 30 or more life');
  assert.equal(condLife?.kind, 'life_compare');

  const state = createBlankMain1State();
  state.players[0].life = 32;
  assert.equal(evaluateBoardCondition(state, 0, condLife!), true);
  state.players[0].life = 20;
  assert.equal(evaluateBoardCondition(state, 0, condLife!), false);
});

test('Best-of-3 match series tracks wins, play/draw choice, sideboard swaps, diff, validation, and Game 1 restore', () => {
  const deck0 = [
    'Deck',
    '24 Forest',
    '36 Grizzly Bears',
    '',
    'Sideboard',
    '4 Naturalize',
    '2 Soul-Guide Lantern',
  ].join('\n');
  const deck1 = ['Deck', '24 Plains', '36 Savannah Lions'].join('\n');

  // Start Bo3 series
  let series = createMatchSeries('bo3', deck0, deck1, 0);
  assert.equal(series.gameNumber, 1);
  assert.deepEqual(series.wins, [0, 0]);
  assert.equal(series.inSideboarding, false);

  // Seat 0 wins Game 1 -> 1-0, entering sideboarding, seat 1 (loser) gets play/draw choice
  series = recordGameResult(series, 0);
  assert.deepEqual(series.wins, [1, 0]);
  assert.equal(series.matchWinnerId, null);
  assert.equal(series.inSideboarding, true);
  assert.equal(series.lastGameLoserId, 1);
  assert.equal(series.nextStartingPlayerId, 1);

  // Double-recording same game is idempotent
  const dup = recordGameResult(series, 0);
  assert.deepEqual(dup.wins, [1, 0]);

  // Swap 2 Grizzly Bears out, 2 Naturalize in
  series = applySideboardSwapInSeries(
    series,
    0,
    'Grizzly Bears',
    'to_sideboard'
  );
  series = applySideboardSwapInSeries(
    series,
    0,
    'Grizzly Bears',
    'to_sideboard'
  );

  // At 58 mainboard cards, validation must block starting Game 2
  const invalidCheck = validateSideboardedDeck(
    series.originalDecklists[0],
    series.activeDecklists[0]
  );
  assert.equal(invalidCheck.valid, false);

  // Bring in 2 Naturalize -> 60 cards (valid) + 1 extra Soul-Guide Lantern -> 61 cards (legal per MTR 3.16)
  series = applySideboardSwapInSeries(series, 0, 'Naturalize', 'to_mainboard');
  series = applySideboardSwapInSeries(series, 0, 'Naturalize', 'to_mainboard');
  const valid60 = validateSideboardedDeck(
    series.originalDecklists[0],
    series.activeDecklists[0]
  );
  assert.equal(valid60.valid, true);
  assert.equal(valid60.warning, null);

  series = applySideboardSwapInSeries(
    series,
    0,
    'Soul-Guide Lantern',
    'to_mainboard'
  );
  const valid61 = validateSideboardedDeck(
    series.originalDecklists[0],
    series.activeDecklists[0]
  );
  assert.equal(valid61.valid, true);
  assert.ok(valid61.warning?.includes('61'));

  const diff = computeSideboardDiff(
    series.originalDecklists[0],
    series.activeDecklists[0]
  );
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.mainCount, 61);
  assert.equal(diff.sideboardCount, 5);
  assert.deepEqual(
    diff.broughtIn.sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: 'Naturalize', count: 2 },
      { name: 'Soul-Guide Lantern', count: 1 },
    ]
  );
  assert.deepEqual(diff.takenOut, [{ name: 'Grizzly Bears', count: 2 }]);

  // Loser (seat 1) decides to Draw instead of Play (so seat 0 goes first)
  series = setNextStarterInSeries(series, 0);
  assert.equal(series.nextStartingPlayerId, 0);

  // Readiness & advancing to Game 2
  series = markSeatSideboardReady(series, 0, true);
  series = markSeatSideboardReady(series, 1, true);
  assert.deepEqual(series.sideboardReady, [true, true]);

  series = advanceToNextGame(series);
  assert.equal(series.gameNumber, 2);
  assert.equal(series.inSideboarding, false);
  assert.deepEqual(series.sideboardReady, [false, false]);

  // Seat 1 wins Game 2 -> 1-1, entering Game 3 sideboarding, seat 0 is loser
  series = recordGameResult(series, 1);
  assert.deepEqual(series.wins, [1, 1]);
  assert.equal(series.inSideboarding, true);
  assert.equal(series.lastGameLoserId, 0);
  assert.equal(series.nextStartingPlayerId, 0);

  // Restore Game 1 decklist clears all diffs
  series = restoreGame1Decklist(series, 0);
  const restoredDiff = computeSideboardDiff(
    series.originalDecklists[0],
    series.activeDecklists[0]
  );
  assert.equal(restoredDiff.hasChanges, false);
  assert.equal(restoredDiff.mainCount, 60);
  assert.equal(restoredDiff.sideboardCount, 6);

  // Advance to Game 3 and Seat 0 wins 2-1 -> Match complete
  series = advanceToNextGame(series);
  assert.equal(series.gameNumber, 3);
  series = recordGameResult(series, 0);
  assert.deepEqual(series.wins, [2, 1]);
  assert.equal(series.matchWinnerId, 0);
  assert.equal(series.inSideboarding, false);
});
