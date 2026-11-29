import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCounterToRecord,
  counterToKeyword,
  extractKeywordsFromCounters,
  getCounterBadgeMeta,
  normalizeCounterType,
  OFFICIAL_KEYWORD_COUNTERS,
  parsePtCounterDelta,
  proliferateRecord,
  sumPtCounterModifiers,
} from './counters';
import { PREBUILT_DECKS } from './deckPresets';
import { findCardByName, parseDecklistText } from './decks';
import {
  applyGameAction,
  canCreatureAttack,
  canCreatureBlockAttacker,
  createInitialGameState,
  getEffectiveStats,
  getValidTargets,
} from './gameEngine';
import { IKORIA_CARDS } from './ikoriaCards';
import { computeMaxAffordableX, planManaPayment } from './mana';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance, GameState } from './types';

function makeTestState(): GameState {
  const forest = findCardByName('Forest')!;
  const mountain = findCardByName('Mountain')!;
  const s = createInitialGameState(
    Array(20).fill(forest),
    Array(20).fill(mountain),
    {
      mode: 'vs_ai',
      startingPlayerId: 0,
      skipMulligan: true,
      autoResolveStack: false,
    }
  );
  return {
    ...s,
    phase: 'main1',
    activePlayerId: 0,
    stack: [],
    players: [
      {
        ...s.players[0],
        hand: [],
        battlefield: [],
        graveyard: [],
        exile: [],
        manaPool: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
      },
      {
        ...s.players[1],
        hand: [],
        battlefield: [],
        graveyard: [],
        exile: [],
        manaPool: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
      },
    ],
  };
}

function makeInst(
  name: string,
  ownerId: 0 | 1,
  idSuffix: string,
  overrides: Partial<CardInstance> = {}
): CardInstance {
  const card = findCardByName(name);
  assert.ok(card, `Card not found in registry: ${name}`);
  const initialCounters: Record<string, number> = {};
  if (card.types.includes('Planeswalker') && card.loyalty) {
    initialCounters.loyalty = parseInt(card.loyalty, 10) || 0;
  }
  return {
    instanceId: `test_${ownerId}_${idSuffix}`,
    card,
    ownerId,
    controllerId: ownerId,
    zone: 'battlefield',
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: initialCounters,
    attachedToId: null,
    parsedAbilities: parseCardOracle(card),
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    ...overrides,
  };
}

function resolveAllStack(state: GameState): GameState {
  return applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
}

test('Ikoria cards & prebuilt deck resolve completely with 60 mainboard + 6 sideboard', () => {
  assert.ok(IKORIA_CARDS.length >= 18);
  const ikoriaDeck = PREBUILT_DECKS.find((d) => d.id === 'ikoria_behemoths');
  assert.ok(ikoriaDeck, 'ikoria_behemoths preset must exist');
  const parsed = parseDecklistText(ikoriaDeck.decklistText);
  assert.equal(
    parsed.missingNames.length,
    0,
    `Missing Ikoria cards: ${parsed.missingNames.join(', ')}`
  );
  assert.equal(parsed.cards.length, 60);
  assert.equal(parsed.sideboard.length, 6);
});

test('CR 122 counter registry normalizes, parses P/T counters, maps all keyword counters, and cancels +1/+1 with -1/-1 (CR 704.5q)', () => {
  assert.equal(normalizeCounterType('First Strike'), 'first strike');
  assert.equal(normalizeCounterType('−1/−1'), '-1/-1');
  assert.deepEqual(parsePtCounterDelta('+1/+1'), { power: 1, toughness: 1 });
  assert.deepEqual(parsePtCounterDelta('+2/+0'), { power: 2, toughness: 0 });
  assert.deepEqual(parsePtCounterDelta('-0/-1'), { power: 0, toughness: -1 });

  for (const kw of Object.keys(OFFICIAL_KEYWORD_COUNTERS)) {
    assert.ok(counterToKeyword(kw), `Keyword counter should map: ${kw}`);
    const meta = getCounterBadgeMeta(kw, 1);
    assert.ok(meta.shortLabel.length > 0);
  }

  const rec: Record<string, number> = {};
  addCounterToRecord(rec, '+1/+1', 3);
  addCounterToRecord(rec, '+2/+0', 1);
  assert.deepEqual(sumPtCounterModifiers(rec), { power: 5, toughness: 3 });

  addCounterToRecord(rec, 'flying', 1);
  addCounterToRecord(rec, 'trample', 1);
  addCounterToRecord(rec, 'shield', 1);
  const kws = extractKeywordsFromCounters(rec);
  assert.ok(kws.includes('Flying'));
  assert.ok(kws.includes('Trample'));

  const added = proliferateRecord(rec);
  assert.ok(added.length >= 4);
  assert.equal(rec['+1/+1'], 4);
  assert.equal(rec.flying, 2);
  assert.equal(rec.shield, 2);

  // Verify CR 704.5q +1/+1 and -1/-1 cancellation via SBA
  let sbaState = makeTestState();
  const lion = makeInst('Savannah Lions', 0, 'sba_lion', {
    counters: { '+1/+1': 3 },
  });
  sbaState.players[0].battlefield.push(lion);
  sbaState = applyGameAction(sbaState, {
    type: 'SANDBOX_MODIFY_COUNTER',
    instanceId: lion.instanceId,
    counterType: '-1/-1',
    delta: 2,
  });
  const afterSba = sbaState.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.equal(afterSba.counters['+1/+1'], 1);
  assert.equal(afterSba.counters['-1/-1'] ?? 0, 0);
});

test('CR 122.1b keyword counters grant real gameplay rules (flying, reach, hexproof, shroud, defender, haste)', () => {
  const state = makeTestState();
  const flyer = makeInst('Savannah Lions', 0, 'flyer', {
    counters: { flying: 1 },
  });
  const groundBlocker = makeInst('Savannah Lions', 1, 'ground');
  const reachBlocker = makeInst('Savannah Lions', 1, 'reach', {
    counters: { reach: 1 },
  });
  const defenderCreature = makeInst('Savannah Lions', 0, 'def', {
    counters: { defender: 1 },
  });
  const sickHaste = makeInst('Savannah Lions', 0, 'haste', {
    summoningSick: true,
    counters: { haste: 1 },
  });
  const shroudCreature = makeInst('Savannah Lions', 0, 'shroud', {
    counters: { shroud: 1 },
  });
  const hexproofEnemy = makeInst('Savannah Lions', 1, 'hex', {
    counters: { hexproof: 1 },
  });

  state.players[0].battlefield.push(
    flyer,
    defenderCreature,
    sickHaste,
    shroudCreature
  );
  state.players[1].battlefield.push(groundBlocker, reachBlocker, hexproofEnemy);

  assert.equal(canCreatureBlockAttacker(state, groundBlocker, flyer), false);
  assert.equal(canCreatureBlockAttacker(state, reachBlocker, flyer), true);
  assert.equal(canCreatureAttack(state, defenderCreature), false);
  assert.equal(canCreatureAttack(state, sickHaste), true);

  const validTargets = getValidTargets(state, 0, {
    criteria: {
      zone: 'battlefield',
      cardTypes: ['Creature'],
      controller: 'any',
    },
    label: 'Target creature',
  });
  assert.equal(validTargets.includes(shroudCreature.instanceId), false);
  assert.equal(validTargets.includes(hexproofEnemy.instanceId), false);
  assert.equal(validTargets.includes(groundBlocker.instanceId), true);
});

test('Crystalline Giant gains a distinct random Ikoria counter each combat without repeating existing counters', () => {
  let state = makeTestState();
  const giant = makeInst('Crystalline Giant', 0, 'giant');
  state.players[0].battlefield.push(giant);

  for (let i = 0; i < 5; i++) {
    state = {
      ...state,
      phase: 'main1',
      activePlayerId: 0,
      combatBeginPriorityPassed: false,
    };
    state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
    state = resolveAllStack(state);
  }

  const updated = state.players[0].battlefield.find(
    (c) => c.instanceId === giant.instanceId
  )!;
  const distinctTypes = Object.entries(updated.counters).filter(
    ([, n]) => n > 0
  );
  assert.equal(distinctTypes.length, 5);
  for (const [, count] of distinctTypes) {
    assert.equal(
      count,
      1,
      'Crystalline Giant must not pick a counter kind it already has'
    );
  }
});

test('Luminous Broodmoth returns a dying non-flying creature with a flying counter, and does not return it once it has flying', () => {
  let state = makeTestState();
  const moth = makeInst('Luminous Broodmoth', 0, 'moth');
  const lion = makeInst('Savannah Lions', 0, 'lion');
  const murder1 = makeInst('Murder', 0, 'm1');
  const murder2 = makeInst('Murder', 0, 'm2');
  state.players[0].battlefield.push(moth, lion);
  state.players[0].hand.push(murder1, murder2);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murder1.instanceId,
    targetIds: [lion.instanceId],
  });
  state = resolveAllStack(state);

  const returnedLion = state.players[0].battlefield.find(
    (c) => c.card.name === 'Savannah Lions'
  );
  assert.ok(
    returnedLion,
    'Lion should return to battlefield via Luminous Broodmoth'
  );
  assert.equal(returnedLion.counters.flying, 1);
  assert.ok(getEffectiveStats(returnedLion, state).keywords.includes('Flying'));

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murder2.instanceId,
    targetIds: [returnedLion.instanceId],
  });
  state = resolveAllStack(state);

  assert.equal(
    state.players[0].battlefield.some((c) => c.card.name === 'Savannah Lions'),
    false
  );
  assert.equal(
    state.players[0].graveyard.some((c) => c.card.name === 'Savannah Lions'),
    true
  );
});

test('The Ozolith stores counters from leaving creatures and moves them onto target creature at beginning of combat', () => {
  let state = makeTestState();
  const ozolith = makeInst('The Ozolith', 0, 'ozo');
  const donor = makeInst('Savannah Lions', 0, 'donor', {
    counters: { '+1/+1': 2, trample: 1, lifelink: 1 },
  });
  const receiver = makeInst('Savannah Lions', 0, 'recv');
  const murder = makeInst('Murder', 0, 'm1');
  state.players[0].battlefield.push(ozolith, donor, receiver);
  state.players[0].hand.push(murder);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murder.instanceId,
    targetIds: [donor.instanceId],
  });
  state = resolveAllStack(state);

  const ozoAfterDeath = state.players[0].battlefield.find(
    (c) => c.instanceId === ozolith.instanceId
  )!;
  assert.equal(ozoAfterDeath.counters['+1/+1'], 2);
  assert.equal(ozoAfterDeath.counters.trample, 1);
  assert.equal(ozoAfterDeath.counters.lifelink, 1);

  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  state = resolveAllStack(state);

  const ozoAfterMove = state.players[0].battlefield.find(
    (c) => c.instanceId === ozolith.instanceId
  )!;
  const recvAfterMove = state.players[0].battlefield.find(
    (c) => c.instanceId === receiver.instanceId
  )!;
  assert.equal(ozoAfterMove.counters['+1/+1'] ?? 0, 0);
  assert.equal(ozoAfterMove.counters.trample ?? 0, 0);
  assert.equal(recvAfterMove.counters['+1/+1'], 2);
  assert.equal(recvAfterMove.counters.trample, 1);
  assert.equal(recvAfterMove.counters.lifelink, 1);
  const stats = getEffectiveStats(recvAfterMove, state);
  assert.equal(stats.power, 4);
  assert.equal(stats.toughness, 3);
  assert.ok(stats.keywords.includes('Trample'));
  assert.ok(stats.keywords.includes('Lifelink'));
});

test('Heartless Act mode 0 rejects creatures with counters and destroys counterless ones; mode 1 removes up to 3 counters', () => {
  let state = makeTestState();
  const bareCreature = makeInst('Savannah Lions', 1, 'bare');
  const counteredCreature = makeInst('Savannah Lions', 1, 'countered', {
    counters: { '+1/+1': 2, trample: 1, flying: 1 },
  });
  const act1 = makeInst('Heartless Act', 0, 'act1');
  const act2 = makeInst('Heartless Act', 0, 'act2');
  state.players[1].battlefield.push(bareCreature, counteredCreature);
  state.players[0].hand.push(act1, act2);

  const spellAb = act1.parsedAbilities.find((a) => a.kind === 'spell_effect');
  assert.ok(spellAb?.modes && spellAb.modes.length === 2);

  const mode0Targets = getValidTargets(
    state,
    0,
    spellAb.modes[0].targets![0]
  );
  assert.equal(mode0Targets.includes(bareCreature.instanceId), true);
  assert.equal(mode0Targets.includes(counteredCreature.instanceId), false);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: act1.instanceId,
    targetIds: [bareCreature.instanceId],
    modeIndex: 0,
  });
  state = resolveAllStack(state);
  assert.equal(
    state.players[1].graveyard.some((c) => c.card.name === 'Savannah Lions'),
    true
  );

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: act2.instanceId,
    targetIds: [counteredCreature.instanceId],
    modeIndex: 1,
  });
  state = resolveAllStack(state);
  const survived = state.players[1].battlefield.find(
    (c) => c.instanceId === counteredCreature.instanceId
  )!;
  const remainingCount = Object.values(survived.counters).reduce(
    (s, n) => s + n,
    0
  );
  assert.equal(remainingCount, 1);
});

test('Call of the Death-Dweller returns MV <= 3 creature with deathtouch and menace counters, rejecting MV > 3', () => {
  let state = makeTestState();
  const smallDead = makeInst('Savannah Lions', 0, 'small', { zone: 'graveyard' });
  const bigDead = makeInst('Titanoth Rex', 0, 'big', { zone: 'graveyard' });
  const call = makeInst('Call of the Death-Dweller', 0, 'call', { zone: 'hand' });
  state.players[0].graveyard.push(smallDead, bigDead);
  state.players[0].hand.push(call);

  const spellAb = call.parsedAbilities.find((a) => a.kind === 'spell_effect');
  assert.ok(spellAb?.targets?.[0]);
  const targets = getValidTargets(state, 0, spellAb.targets[0]);
  assert.equal(targets.includes(smallDead.instanceId), true);
  assert.equal(targets.includes(bigDead.instanceId), false);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: call.instanceId,
    targetIds: [smallDead.instanceId],
  });
  state = resolveAllStack(state);

  const returned = state.players[0].battlefield.find(
    (c) => c.card.name === 'Savannah Lions'
  )!;
  assert.ok(returned);
  assert.equal(returned.counters.deathtouch, 1);
  assert.equal(returned.counters.menace, 1);
  const stats = getEffectiveStats(returned, state);
  assert.ok(stats.keywords.includes('Deathtouch'));
  assert.ok(stats.keywords.includes('Menace'));
});

test('Ikoria cycling triggers (Titanoth Rex, Void Beckoner, Splendor Mare) put keyword counters on target creature', () => {
  let state = makeTestState();
  const lion = makeInst('Savannah Lions', 0, 'lion');
  const rex = makeInst('Titanoth Rex', 0, 'rex');
  const beckoner = makeInst('Void Beckoner', 0, 'beckoner');
  const mare = makeInst('Splendor Mare', 0, 'mare');
  state.players[0].battlefield.push(lion);
  state.players[0].hand.push(rex, beckoner, mare);

  for (const cycler of [rex, beckoner, mare]) {
    state = applyGameAction(state, {
      type: 'CYCLE_CARD',
      playerId: 0,
      instanceId: cycler.instanceId,
    });
    state = resolveAllStack(state);
  }

  const buffed = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.equal(buffed.counters.trample, 1);
  assert.equal(buffed.counters.deathtouch, 1);
  assert.equal(buffed.counters.lifelink, 1);
});

test('Spontaneous Flight grants persistent flying counter even after Aura is destroyed; Hornbash Mentor enforces non-Human target', () => {
  let state = makeTestState();
  const lion = makeInst('Savannah Lions', 0, 'lion');
  const human = makeInst('Hornbash Mentor', 0, 'human');
  const flight = makeInst('Spontaneous Flight', 0, 'flight');
  const sage = makeInst('Reclamation Sage', 0, 'sage');
  state.players[0].battlefield.push(lion, human);
  state.players[0].hand.push(flight, sage);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: flight.instanceId,
    targetIds: [lion.instanceId],
  });
  state = resolveAllStack(state);

  let lionOnBoard = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.equal(lionOnBoard.counters.flying, 1);
  assert.equal(getEffectiveStats(lionOnBoard, state).power, 4);

  // Remove Spontaneous Flight to graveyard -> flying counter must persist even after +2/+2 is gone!
  const auraOnBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Spontaneous Flight'
  )!;
  assert.ok(auraOnBoard);
  state = applyGameAction(state, {
    type: 'SANDBOX_MOVE_CARD',
    instanceId: auraOnBoard.instanceId,
    toZone: 'graveyard',
  });

  lionOnBoard = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.equal(lionOnBoard.counters.flying, 1);
  const afterStats = getEffectiveStats(lionOnBoard, state);
  assert.equal(afterStats.power, 2);
  assert.ok(afterStats.keywords.includes('Flying'));

  const etbTrigger = human.parsedAbilities.find(
    (a) => a.kind === 'triggered' && a.trigger === 'ON_ETB'
  );
  assert.ok(etbTrigger?.targets?.[0]);
  const etbTargets = getValidTargets(state, 0, etbTrigger.targets[0]);
  assert.equal(etbTargets.includes(lion.instanceId), true);
  assert.equal(etbTargets.includes(human.instanceId), false);
});

test('CR 122.1c Shield counter prevents damage (Lightning Bolt) and destruction (Murder), removing 1 shield counter each time', () => {
  let state = makeTestState();
  const lion = makeInst('Savannah Lions', 0, 'lion');
  const boon1 = makeInst('Boon of Safety', 0, 'boon1');
  const boon2 = makeInst('Boon of Safety', 0, 'boon2');
  const bolt = makeInst('Lightning Bolt', 0, 'bolt');
  const murder = makeInst('Murder', 0, 'murder');
  state.players[0].battlefield.push(lion);
  state.players[0].hand.push(boon1, boon2, bolt, murder);

  for (const boon of [boon1, boon2]) {
    state = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: boon.instanceId,
      targetIds: [lion.instanceId],
    });
    state = resolveAllStack(state);
    // Resolve Boon of Safety scry 1 if pending
    if (state.pendingChoice) {
      state = applyGameAction(state, {
        type: 'RESOLVE_PENDING_CHOICE',
        keepOnTopIds: state.pendingChoice.cardIds,
        bottomIds: [],
      });
    }
  }
  assert.equal(
    state.players[0].battlefield.find((c) => c.instanceId === lion.instanceId)!
      .counters.shield,
    2
  );

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: bolt.instanceId,
    targetIds: [lion.instanceId],
  });
  state = resolveAllStack(state);

  let lionAfter = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.ok(
    lionAfter,
    'Lion should survive Lightning Bolt due to shield counter'
  );
  assert.equal(lionAfter.damageMarked, 0);
  assert.equal(lionAfter.counters.shield, 1);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murder.instanceId,
    targetIds: [lion.instanceId],
  });
  state = resolveAllStack(state);

  lionAfter = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  assert.ok(lionAfter, 'Lion should survive Murder due to shield counter');
  assert.equal(lionAfter.counters.shield ?? 0, 0);
});

test('CR 122.1d Stun counters (Freeze in Place) keep a tapped creature tapped across 2 untap steps', () => {
  let state = makeTestState();
  const enemyLion = makeInst('Savannah Lions', 1, 'elion');
  const freeze = makeInst('Freeze in Place', 0, 'freeze');
  state.players[1].battlefield.push(enemyLion);
  state.players[0].hand.push(freeze);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: freeze.instanceId,
    targetIds: [enemyLion.instanceId],
  });
  state = resolveAllStack(state);
  if (state.pendingChoice) {
    state = applyGameAction(state, {
      type: 'RESOLVE_PENDING_CHOICE',
      keepOnTopIds: state.pendingChoice.cardIds,
      bottomIds: [],
    });
  }

  let b = state.players[1].battlefield.find(
    (c) => c.instanceId === enemyLion.instanceId
  )!;
  assert.equal(b.tapped, true);
  assert.equal(b.counters.stun, 2);

  const advanceToPlayerTurn = (st: GameState, targetPlayer: 0 | 1) => {
    let cur = st;
    let steps = 0;
    while (
      !(cur.activePlayerId === targetPlayer && cur.phase === 'main1') &&
      steps < 25
    ) {
      cur = applyGameAction(cur, { type: 'ADVANCE_PHASE' });
      cur = resolveAllStack(cur);
      steps += 1;
    }
    return cur;
  };

  // Opponent Turn 1: stays tapped, 1 stun left
  state = advanceToPlayerTurn(state, 1);
  b = state.players[1].battlefield.find(
    (c) => c.instanceId === enemyLion.instanceId
  )!;
  assert.equal(b.tapped, true);
  assert.equal(b.counters.stun, 1);

  // Opponent Turn 2: stays tapped, 0 stun left
  state = advanceToPlayerTurn(state, 0);
  state = advanceToPlayerTurn(state, 1);
  b = state.players[1].battlefield.find(
    (c) => c.instanceId === enemyLion.instanceId
  )!;
  assert.equal(b.tapped, true);
  assert.equal(b.counters.stun ?? 0, 0);

  // Opponent Turn 3: untaps normally
  state = advanceToPlayerTurn(state, 0);
  state = advanceToPlayerTurn(state, 1);
  b = state.players[1].battlefield.find(
    (c) => c.instanceId === enemyLion.instanceId
  )!;
  assert.equal(b.tapped, false);
});

test('CR 122.1h Finality counter exiles a dying permanent instead of putting it in graveyard and skips Broodmoth death trigger', () => {
  let state = makeTestState();
  const moth = makeInst('Luminous Broodmoth', 0, 'moth');
  const lion = makeInst('Savannah Lions', 0, 'lion', {
    counters: { finality: 1 },
  });
  const murder = makeInst('Murder', 0, 'm1');
  state.players[0].battlefield.push(moth, lion);
  state.players[0].hand.push(murder);

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murder.instanceId,
    targetIds: [lion.instanceId],
  });
  state = resolveAllStack(state);

  assert.equal(
    state.players[0].battlefield.some((c) => c.card.name === 'Savannah Lions'),
    false
  );
  assert.equal(
    state.players[0].graveyard.some((c) => c.card.name === 'Savannah Lions'),
    false
  );
  assert.equal(
    state.players[0].exile.some((c) => c.card.name === 'Savannah Lions'),
    true,
    'Creature with finality counter must be exiled instead of going to graveyard'
  );
});

test('CR 701.27 Proliferate (Contentious Plan) increments permanent counters and opponent poison counters; 10 poison loses (CR 704.5c)', () => {
  let state = makeTestState();
  const lion = makeInst('Savannah Lions', 0, 'lion', {
    counters: { '+1/+1': 1, shield: 1 },
  });
  const vivien = makeInst("Vivien, Monsters' Advocate", 0, 'viv');
  const plan = makeInst('Contentious Plan', 0, 'plan');
  state.players[0].battlefield.push(lion, vivien);
  state.players[0].hand.push(plan);
  state.players[1].counters = { poison: 9 };

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: plan.instanceId,
  });
  state = resolveAllStack(state);

  const lionAfter = state.players[0].battlefield.find(
    (c) => c.instanceId === lion.instanceId
  )!;
  const vivAfter = state.players[0].battlefield.find(
    (c) => c.instanceId === vivien.instanceId
  )!;
  assert.equal(lionAfter.counters['+1/+1'], 2);
  assert.equal(lionAfter.counters.shield, 2);
  assert.equal(vivAfter.counters.loyalty, 4);
  assert.equal(state.players[1].counters?.poison, 10);
  assert.equal(
    state.winnerId,
    0,
    'Opponent with 10 poison counters must lose per CR 704.5c'
  );
});

test("Vivien, Monsters' Advocate +1 loyalty ability creates a 3/3 Beast token with a vigilance counter", () => {
  let state = makeTestState();
  const vivien = makeInst("Vivien, Monsters' Advocate", 0, 'viv');
  state.players[0].battlefield.push(vivien);

  const loyaltyAbs = vivien.parsedAbilities.filter(
    (a) => a.kind === 'activated' && typeof a.cost?.loyaltyDelta === 'number'
  );
  assert.equal(loyaltyAbs.length, 3);
  assert.equal(loyaltyAbs[0].cost!.loyaltyDelta, 1);
  assert.equal(loyaltyAbs[1].cost!.loyaltyDelta, -2);
  assert.equal(loyaltyAbs[2].cost!.loyaltyDelta, -5);

  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: vivien.instanceId,
    abilityId: loyaltyAbs[0].id,
  });
  state = resolveAllStack(state);

  const vivAfter = state.players[0].battlefield.find(
    (c) => c.instanceId === vivien.instanceId
  )!;
  assert.equal(vivAfter.counters.loyalty, 4);
  const beastToken = state.players[0].battlefield.find(
    (c) => c.isToken && c.card.subtypes?.includes('Beast')
  );
  assert.ok(beastToken, 'Vivien +1 must create a 3/3 Beast token');
  assert.equal(beastToken.counters.vigilance, 1);
  assert.ok(
    getEffectiveStats(beastToken, state).keywords.includes('Vigilance')
  );
});

test('Triomes and comma-separated mana abilities parse into distinct single-mana options (not combined pairs)', () => {
  const triomeCard = findCardByName('Indatha Triome')!;
  assert.ok(triomeCard, 'Indatha Triome must exist in card catalog');

  const parsed = parseCardOracle(triomeCard);
  const manaAb = parsed.find((a) => a.kind === 'mana');
  assert.ok(manaAb, 'Indatha Triome must have a mana ability');
  const addMana = manaAb.effects.find((e) => e.type === 'ADD_MANA');
  assert.ok(addMana && addMana.type === 'ADD_MANA');
  assert.deepEqual(addMana.options, [['W'], ['B'], ['G']]);

  // Verify activating each of the 3 options yields exactly 1 mana of that color
  const expectedColors: Array<'W' | 'B' | 'G'> = ['W', 'B', 'G'];
  for (let idx = 0; idx < expectedColors.length; idx++) {
    let state = makeTestState();
    state.players[0].battlefield = [];
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const triome = makeInst('Indatha Triome', 0, `tri_${idx}`);
    triome.tapped = false;
    state.players[0].battlefield.push(triome);

    // Untapped Indatha Triome must only supply 1 total mana (not 2!)
    assert.equal(computeMaxAffordableX('{X}', state.players[0]), 1);
    assert.equal(planManaPayment('{W}{B}', state.players[0]).playable, false);
    assert.equal(
      planManaPayment(`{${expectedColors[idx]}}`, state.players[0]).playable,
      true
    );

    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: triome.instanceId,
      abilityId: manaAb.id,
      manaChoiceIndex: idx,
    });
    const pool = state.players[0].manaPool;
    const totalPool = pool.W + pool.U + pool.B + pool.R + pool.G + pool.C;
    assert.equal(totalPool, 1, 'Tapping Indatha Triome must add exactly 1 mana');
    assert.equal(pool[expectedColors[idx]], 1);
  }

  // Also verify 5-color comma list, filter lands, and bouncelands
  const mkLand = (name: string, text: string): AtomicCard => ({
    name,
    manaCost: '',
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    type: 'Land',
    types: ['Land'],
    subtypes: [],
    supertypes: [],
    text,
    keywords: [],
  });

  const fiveColor = parseCardOracle(
    mkLand('Five-Color Spire', '{T}: Add {W}, {U}, {B}, {R}, or {G}.')
  ).find((a) => a.kind === 'mana')!.effects[0];
  assert.ok(fiveColor.type === 'ADD_MANA');
  assert.deepEqual(fiveColor.options, [['W'], ['U'], ['B'], ['R'], ['G']]);

  const filterLand = parseCardOracle(
    mkLand('Fetid Heath', '{W/B}, {T}: Add {W}{W}, {W}{B}, or {B}{B}.')
  ).find((a) => a.kind === 'mana')!.effects[0];
  assert.ok(filterLand.type === 'ADD_MANA');
  assert.deepEqual(filterLand.options, [
    ['W', 'W'],
    ['W', 'B'],
    ['B', 'B'],
  ]);

  const bounceLand = parseCardOracle(
    mkLand('Golgari Rot Farm', '{T}: Add {B}{G}.')
  ).find((a) => a.kind === 'mana')!.effects[0];
  assert.ok(bounceLand.type === 'ADD_MANA');
  assert.deepEqual(bounceLand.options, [['B', 'G']]);
});

