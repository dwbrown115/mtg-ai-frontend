import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { auditCardCorpus, SampledMtgCard } from './cardInterpretationAudit';
import { scryfallPayloadToAtomicCard } from './decks';
import {
  applyGameAction,
  createInitialGameState,
  getEffectiveStats,
} from './gameEngine';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance, GameState } from './types';

const FIXTURE_PATH = path.resolve(
  process.cwd(),
  'src/engine/__fixtures__/mtg500Sample.json'
);
const SAMPLE_500: SampledMtgCard[] = JSON.parse(
  fs.readFileSync(FIXTURE_PATH, 'utf8')
);

function findSampleCard(name: string): AtomicCard {
  const raw = SAMPLE_500.find((c) => c.name === name);
  assert.ok(raw, `Expected "${name}" to exist in the 500-card sample fixture`);
  return scryfallPayloadToAtomicCard(raw);
}

function makeFillerLand(): AtomicCard {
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

function makeBasicDeck(extra: AtomicCard[] = []): AtomicCard[] {
  const land = makeFillerLand();
  const base = [...extra];
  while (base.length < 20) base.push(land);
  return base;
}

function makeInstance(
  card: AtomicCard,
  id: string,
  ownerId: 0 | 1,
  zone: CardInstance['zone'] = 'battlefield'
): CardInstance {
  return {
    instanceId: id,
    ownerId,
    controllerId: ownerId,
    card,
    parsedAbilities: parseCardOracle(card),
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    deathtouchDamageReceived: false,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    counters: {},
    loyaltyUsedThisTurn: false,
  };
}

function makeReadyState(p0Extra: AtomicCard[] = [], p1Extra: AtomicCard[] = []): GameState {
  const state = createInitialGameState(
    makeBasicDeck(p0Extra),
    makeBasicDeck(p1Extra),
    { mode: 'tabletop_2p', startingPlayerId: 0 }
  );
  state.phase = 'main1';
  state.activePlayerId = 0;
  state.players[0].battlefield = [];
  state.players[1].battlefield = [];
  return state;
}

test('500-card cross-era corpus (1993–2026) audits with 0 crashes and 100% semantic soundness', () => {
  assert.equal(SAMPLE_500.length, 500, 'Fixture must contain exactly 500 cards');
  const uniqueNames = new Set(SAMPLE_500.map((c) => c.name));
  assert.equal(uniqueNames.size, 500, 'All 500 sampled cards must be distinct');

  const { summary } = auditCardCorpus(SAMPLE_500);
  assert.equal(summary.totalCards, 500);
  assert.equal(summary.yearsCovered, 34, 'Must span all 34 years from 1993 to 2026');
  assert.deepEqual(summary.yearRange, [1993, 2026]);
  assert.equal(summary.runtimeCrashes, 0, 'Zero cards may crash or produce NaN stats');
  assert.equal(
    summary.issueCounts.false_etb_fallthrough ?? 0,
    0,
    'Non-ETB permanent text must never be misclassified as ON_ETB'
  );
  assert.equal(
    summary.semanticallySoundCards,
    500,
    `Expected all 500 cards to pass semantic fidelity checks, got issues: ${JSON.stringify(summary.issueCounts)}`
  );
  assert.ok(
    summary.fullyExecutableCards >= 475,
    `Expected >= 475/500 (95%) fully executable cards with zero MANUAL_NOTE fallbacks, got ${summary.fullyExecutableCards}`
  );
  for (const [era, stats] of Object.entries(summary.byEra)) {
    assert.equal(
      stats.semanticallySound,
      stats.total,
      `Era ${era} should be 100% semantically sound`
    );
  }
});

test('Sampled Shockland (Watery Grave) and Vivid land (Vivid Marsh) parse enters-tapped, counters, and mana properly', () => {
  const wateryGrave = findSampleCard('Watery Grave');
  const wgAbs = parseCardOracle(wateryGrave);
  assert.ok(
    wgAbs.some((a) => a.kind === 'enters_tapped' && a.entersTappedPayLife === 2),
    'Watery Grave must parse Shockland entersTappedPayLife = 2'
  );
  assert.ok(
    wgAbs.some((a) => a.kind === 'mana' && a.effects.some((e) => e.type === 'ADD_MANA')),
    'Watery Grave must produce mana ability for {U} or {B}'
  );

  const vividMarsh = findSampleCard('Vivid Marsh');
  const vmAbs = parseCardOracle(vividMarsh);
  assert.ok(
    vmAbs.some((a) => a.kind === 'enters_tapped'),
    'Vivid Marsh must enter tapped'
  );
  assert.ok(
    vmAbs.some(
      (a) =>
        a.kind === 'enters_with_counters' &&
        a.effects.some(
          (e) =>
            e.type === 'ADD_COUNTER' &&
            e.counterType === 'charge' &&
            e.count === 2
        )
    ),
    'Vivid Marsh must enter with 2 charge counters'
  );
});

test('Sampled global tribal lords (Watcher Sliver & Crystalline Sliver) buff Slivers across both battlefields', () => {
  const watcher = findSampleCard('Watcher Sliver');
  const crystalline = findSampleCard('Crystalline Sliver');

  const state = makeReadyState();
  const p0Watcher = makeInstance(watcher, 'w1', 0);
  const p1Crystalline = makeInstance(crystalline, 'c1', 1);
  state.players[0].battlefield.push(p0Watcher);
  state.players[1].battlefield.push(p1Crystalline);

  // Watcher Sliver (2/2) gives ALL Slivers +0/+2; Crystalline Sliver (2/2) gives ALL Slivers Shroud
  const wStats = getEffectiveStats(p0Watcher, state);
  const cStats = getEffectiveStats(p1Crystalline, state);

  assert.equal(wStats.power, 2);
  assert.equal(wStats.toughness, 4, 'Watcher Sliver should buff itself to 2/4');
  assert.ok(
    wStats.keywords.some((k) => k.toLowerCase() === 'shroud'),
    'Opponent Crystalline Sliver must grant Shroud globally to P0 Sliver'
  );
  assert.equal(cStats.power, 2);
  assert.equal(
    cStats.toughness,
    4,
    'P0 Watcher Sliver must buff opponent Crystalline Sliver globally to 2/4'
  );
});

test('Sampled conditional self-buff (Dragonloft Idol) updates dynamically based on boardstate', () => {
  const idol = findSampleCard('Dragonloft Idol');
  const dragon = findSampleCard('Bladewing the Risen');

  const state = makeReadyState();
  const idolInst = makeInstance(idol, 'idol1', 0);
  state.players[0].battlefield.push(idolInst);

  // Without a Dragon, Dragonloft Idol is a 3/3 without Flying or Trample
  const before = getEffectiveStats(idolInst, state);
  assert.equal(before.power, 3);
  assert.equal(before.toughness, 3);
  assert.ok(!before.keywords.some((k) => k.toLowerCase() === 'flying'));

  // Once a Dragon enters P0's battlefield, Dragonloft Idol becomes 4/4 with Flying and Trample
  state.players[0].battlefield.push(makeInstance(dragon, 'drg1', 0));
  const after = getEffectiveStats(idolInst, state);
  assert.equal(after.power, 4);
  assert.equal(after.toughness, 4);
  assert.ok(after.keywords.some((k) => k.toLowerCase() === 'flying'));
  assert.ok(after.keywords.some((k) => k.toLowerCase() === 'trample'));
});

test('Sampled filtered boardwipes (Wakening Sun\'s Avatar, Bane of Progress) execute DESTROY_ALL accurately', () => {
  const avatar = findSampleCard("Wakening Sun's Avatar");
  const avatarAbs = parseCardOracle(avatar);
  const etbWipe = avatarAbs.find(
    (a) =>
      a.kind === 'triggered' &&
      a.trigger === 'ON_ETB' &&
      a.effects.some((e) => e.type === 'DESTROY_ALL')
  );
  assert.ok(etbWipe, "Wakening Sun's Avatar must parse ETB DESTROY_ALL");
  const wipeAtom = etbWipe.effects.find((e) => e.type === 'DESTROY_ALL');
  assert.ok(wipeAtom && wipeAtom.type === 'DESTROY_ALL');
  assert.deepEqual(wipeAtom.cardTypes, ['Creature']);
  assert.deepEqual(wipeAtom.excludeSubtypes, ['Dinosaur']);

  const bane = findSampleCard('Bane of Progress');
  const baneAbs = parseCardOracle(bane);
  const baneWipe = baneAbs
    .flatMap((a) => a.effects)
    .find((e) => e.type === 'DESTROY_ALL');
  assert.ok(baneWipe && baneWipe.type === 'DESTROY_ALL');
  assert.ok(baneWipe.cardTypes?.includes('Artifact'));
  assert.ok(baneWipe.cardTypes?.includes('Enchantment'));
});

test('Sampled compound spell (Kiss of the Amesha) executes both life gain and card draw', () => {
  const kiss = findSampleCard('Kiss of the Amesha');
  const state = makeReadyState();
  const kissInst = makeInstance(kiss, 'kiss1', 0, 'hand');
  state.players[0].hand.push(kissInst);
  // Supply {4}{W}{U}
  state.players[0].manaPool = { W: 2, U: 2, B: 0, R: 0, G: 0, C: 2 };

  const startLife = state.players[0].life;
  const startHand = state.players[0].hand.length;

  let next = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: 'kiss1',
    targetIds: ['player_0'],
  });
  // Resolve top of stack
  next = applyGameAction(next, { type: 'RESOLVE_TOP_STACK' });

  assert.equal(next.players[0].life, startLife + 7, 'Target player should gain 7 life');
  assert.equal(
    next.players[0].hand.length,
    startHand - 1 + 2,
    'Target player should draw 2 cards after casting Kiss of the Amesha'
  );
});

test('Sampled library look-top (Fertile Thicket), token copy (Kiki-Jiki), Exert attack (Rhet-Crop Spearmaster), and Equipment (Commander\'s Plate)', () => {
  const thicket = findSampleCard('Fertile Thicket');
  const thicketAbs = parseCardOracle(thicket);
  assert.ok(
    thicketAbs.some((a) => a.effects.some((e) => e.type === 'LOOK_TOP_LIBRARY')),
    'Fertile Thicket must parse optional "you may look at the top five cards" as LOOK_TOP_LIBRARY'
  );

  const kiki = findSampleCard('Kiki-Jiki, Mirror Breaker');
  const kikiAbs = parseCardOracle(kiki);
  const copyAtom = kikiAbs
    .flatMap((a) => a.effects)
    .find((e) => e.type === 'CREATE_TOKEN_COPY');
  assert.ok(
    copyAtom && copyAtom.type === 'CREATE_TOKEN_COPY' && copyAtom.grantHaste,
    'Kiki-Jiki must parse CREATE_TOKEN_COPY with grantHaste'
  );

  const spearmaster = findSampleCard('Rhet-Crop Spearmaster');
  const smAbs = parseCardOracle(spearmaster);
  const exertTrig = smAbs.find(
    (a) =>
      a.kind === 'triggered' &&
      a.trigger === 'ON_ATTACK' &&
      a.effects.some((e) => e.type === 'EXERT_SELF') &&
      a.effects.some((e) => e.type === 'PUMP_PT' && e.power === 1 && e.toughness === 0)
  );
  assert.ok(
    exertTrig,
    'Rhet-Crop Spearmaster must compile Exert-on-attack reflexive trigger with EXERT_SELF + PUMP_PT'
  );

  const plate = findSampleCard("Commander's Plate");
  const plateAbs = parseCardOracle(plate);
  assert.ok(
    plateAbs.some(
      (a) =>
        a.kind === 'static_attachment' &&
        a.attachmentEffect?.power === 3 &&
        a.attachmentEffect?.toughness === 3
    ),
    "Commander's Plate must compile static_attachment +3/+3"
  );
});

test('Gameplay: Reveal-hand-and-discard (Duress) strips noncreature nonland card from opponent hand', () => {
  const duress: AtomicCard = {
    name: 'Duress',
    manaCost: '{B}',
    manaValue: 1,
    colors: ['B'],
    colorIdentity: ['B'],
    type: 'Sorcery',
    supertypes: [],
    types: ['Sorcery'],
    subtypes: [],
    text: 'Target opponent reveals their hand. You choose a noncreature, nonland card from it. That player discards that card.',
  };
  const bolt: AtomicCard = {
    name: 'Lightning Bolt',
    manaCost: '{R}',
    manaValue: 1,
    colors: ['R'],
    colorIdentity: ['R'],
    type: 'Instant',
    supertypes: [],
    types: ['Instant'],
    subtypes: [],
    text: 'Lightning Bolt deals 3 damage to any target.',
  };
  const bear: AtomicCard = {
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    manaValue: 2,
    colors: ['G'],
    colorIdentity: ['G'],
    type: 'Creature — Bear',
    supertypes: [],
    types: ['Creature'],
    subtypes: ['Bear'],
    power: '2',
    toughness: '2',
    text: '',
  };

  const state = makeReadyState();
  state.players[0].hand = [makeInstance(duress, 'dur1', 0, 'hand')];
  state.players[0].manaPool = { W: 0, U: 0, B: 1, R: 0, G: 0, C: 0 };
  state.players[1].hand = [
    makeInstance(makeFillerLand(), 'opp_land', 1, 'hand'),
    makeInstance(bear, 'opp_bear', 1, 'hand'),
    makeInstance(bolt, 'opp_bolt', 1, 'hand'),
  ];

  let next = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: 'dur1',
    targetIds: ['player_1'],
  });
  next = applyGameAction(next, { type: 'RESOLVE_TOP_STACK' });

  assert.equal(
    next.players[1].graveyard.some((c) => c.card.name === 'Lightning Bolt'),
    true,
    'Duress should force opponent to discard Lightning Bolt (the only noncreature, nonland card)'
  );
  assert.equal(
    next.players[1].hand.length,
    2,
    'Land and creature should remain in opponent hand'
  );
});

test('Gameplay: Extra turn (Time Warp), Mass Bounce (Upheaval), and Mass Reanimation (Open the Vaults)', () => {
  const timeWarp: AtomicCard = {
    name: 'Time Warp',
    manaCost: '{3}{U}{U}',
    manaValue: 5,
    colors: ['U'],
    colorIdentity: ['U'],
    type: 'Sorcery',
    supertypes: [],
    types: ['Sorcery'],
    subtypes: [],
    text: 'Target player takes an extra turn after this one.',
  };
  const upheaval: AtomicCard = {
    name: 'Upheaval',
    manaCost: '{4}{U}{U}',
    manaValue: 6,
    colors: ['U'],
    colorIdentity: ['U'],
    type: 'Sorcery',
    supertypes: [],
    types: ['Sorcery'],
    subtypes: [],
    text: "Return all permanents to their owners' hands.",
  };
  const openVaults: AtomicCard = {
    name: 'Open the Vaults',
    manaCost: '{4}{W}{W}',
    manaValue: 6,
    colors: ['W'],
    colorIdentity: ['W'],
    type: 'Sorcery',
    supertypes: [],
    types: ['Sorcery'],
    subtypes: [],
    text: 'Return all artifact and enchantment cards from all graveyards to the battlefield under their owners\' control.',
  };
  const solRing: AtomicCard = {
    name: 'Sol Ring',
    manaCost: '{1}',
    manaValue: 1,
    colors: [],
    colorIdentity: [],
    type: 'Artifact',
    supertypes: [],
    types: ['Artifact'],
    subtypes: [],
    text: '{T}: Add {C}{C}.',
  };

  let state = makeReadyState();
  state.players[0].hand = [
    makeInstance(timeWarp, 'tw1', 0, 'hand'),
    makeInstance(upheaval, 'uph1', 0, 'hand'),
    makeInstance(openVaults, 'ov1', 0, 'hand'),
  ];
  state.players[0].battlefield.push(makeInstance(makeFillerLand(), 'f0', 0));
  state.players[1].battlefield.push(makeInstance(makeFillerLand(), 'f1', 1));
  state.players[0].graveyard.push(makeInstance(solRing, 'sr0', 0, 'graveyard'));
  state.players[1].graveyard.push(makeInstance(solRing, 'sr1', 1, 'graveyard'));
  state.players[0].manaPool = { W: 2, U: 4, B: 0, R: 0, G: 0, C: 12 };

  // Cast Time Warp
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: 'tw1',
    targetIds: ['player_0'],
  });
  state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });
  assert.ok(
    (state.extraTurnsQueue ?? []).some((t) => t.playerId === 0),
    'Time Warp must enqueue an extra turn for player 0'
  );

  // Cast Upheaval
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: 'uph1',
  });
  state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(state.players[0].battlefield.length, 0, 'Upheaval bounces all P0 permanents');
  assert.equal(state.players[1].battlefield.length, 0, 'Upheaval bounces all P1 permanents');

  // Cast Open the Vaults
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: 'ov1',
  });
  state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    state.players[0].battlefield.some((p) => p.card.name === 'Sol Ring'),
    true,
    'Open the Vaults returns P0 Sol Ring to P0 battlefield'
  );
  assert.equal(
    state.players[1].battlefield.some((p) => p.card.name === 'Sol Ring'),
    true,
    'Open the Vaults returns P1 Sol Ring to P1 battlefield'
  );
});

test('Gameplay: Color-filtered global anthem (Sulfur Elemental) and SWITCH_PT (Phantasmal Fiend)', () => {
  const sulfur: AtomicCard = {
    name: 'Sulfur Elemental',
    manaCost: '{2}{R}',
    manaValue: 3,
    colors: ['R'],
    colorIdentity: ['R'],
    type: 'Creature — Elemental',
    supertypes: [],
    types: ['Creature'],
    subtypes: ['Elemental'],
    power: '3',
    toughness: '2',
    text: 'Flash\nSplit second\nWhite creatures get +1/-1.',
  };
  const whiteKnight: AtomicCard = {
    name: 'Savannah Lions',
    manaCost: '{W}',
    manaValue: 1,
    colors: ['W'],
    colorIdentity: ['W'],
    type: 'Creature — Cat',
    supertypes: [],
    types: ['Creature'],
    subtypes: ['Cat'],
    power: '2',
    toughness: '2',
    text: '',
  };
  const fiend: AtomicCard = {
    name: 'Phantasmal Fiend',
    manaCost: '{3}{B}',
    manaValue: 4,
    colors: ['B'],
    colorIdentity: ['B'],
    type: 'Creature — Illusion',
    supertypes: [],
    types: ['Creature'],
    subtypes: ['Illusion'],
    power: '1',
    toughness: '5',
    text: "{1}{U}: Switch Phantasmal Fiend's power and toughness until end of turn.",
  };

  let state = makeReadyState();
  const sInst = makeInstance(sulfur, 'se1', 0);
  const wInst = makeInstance(whiteKnight, 'wk1', 1);
  const fInst = makeInstance(fiend, 'pf1', 0);
  state.players[0].battlefield.push(sInst, fInst);
  state.players[1].battlefield.push(wInst);

  // Sulfur Elemental gives White creatures +1/-1 globally (Savannah Lions 2/2 -> 3/1) without affecting itself or black creatures
  const wStats = getEffectiveStats(wInst, state);
  const fStatsBefore = getEffectiveStats(fInst, state);
  assert.equal(wStats.power, 3, 'White creature gets +1 power from Sulfur Elemental');
  assert.equal(wStats.toughness, 1, 'White creature gets -1 toughness from Sulfur Elemental');
  assert.equal(fStatsBefore.power, 1);
  assert.equal(fStatsBefore.toughness, 5);

  // Activate Phantasmal Fiend switch P/T ({1}{U})
  const switchAb = fInst.parsedAbilities.find(
    (a) => a.kind === 'activated' && a.effects.some((e) => e.type === 'SWITCH_PT')
  );
  assert.ok(switchAb, 'Phantasmal Fiend must parse activated SWITCH_PT ability');
  state.players[0].manaPool = { W: 0, U: 1, B: 0, R: 0, G: 0, C: 1 };
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: 'pf1',
    abilityId: switchAb.id,
  });
  state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });

  const fAfter = state.players[0].battlefield.find((c) => c.instanceId === 'pf1')!;
  const fStatsAfter = getEffectiveStats(fAfter, state);
  assert.equal(fStatsAfter.power, 5, 'SWITCH_PT should swap 1/5 into 5/1');
  assert.equal(fStatsAfter.toughness, 1, 'SWITCH_PT should swap 1/5 into 5/1');
});

