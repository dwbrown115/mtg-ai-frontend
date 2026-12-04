import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyGameAction,
  canPlayCard,
  createInitialGameState,
  getValidTargets,
  isModeLegalForX,
  resolveEffectiveModalBounds,
} from './gameEngine';
import { parseCardOracle, parseModalHeader } from './oracleParser';
import { AtomicCard } from './types';

function makeBasicWastes(): AtomicCard {
  return {
    name: 'Wastes',
    manaValue: 0,
    colors: [],
    colorIdentity: [],
    type: 'Basic Land',
    types: ['Land'],
    text: '{T}: Add {C}.',
  };
}

function makeKozileksCommand(): AtomicCard {
  return {
    name: "Kozilek's Command",
    manaCost: '{X}{C}{C}',
    manaValue: 2,
    colors: [],
    colorIdentity: [],
    type: 'Kindred Instant — Eldrazi',
    types: ['Kindred', 'Instant'],
    subtypes: ['Eldrazi'],
    text:
      'Choose two —\n' +
      '• Target player creates X 0/1 colorless Eldrazi Spawn creature tokens with "Sacrifice this token: Add {C}."\n' +
      '• Target player scries X, then draws a card.\n' +
      '• Exile target creature with mana value X or less.\n' +
      '• Exile up to X target cards from graveyards.',
  };
}

function makeFieryConfluence(): AtomicCard {
  return {
    name: 'Fiery Confluence',
    manaCost: '{2}{R}{R}',
    manaValue: 4,
    colors: ['R'],
    colorIdentity: ['R'],
    type: 'Sorcery',
    types: ['Sorcery'],
    text:
      'Choose three. You may choose the same mode more than once.\n' +
      '• Fiery Confluence deals 1 damage to each creature.\n' +
      '• Fiery Confluence deals 2 damage to each opponent.\n' +
      '• Destroy target artifact.',
  };
}

function makeSublimeEpiphanyStyle(): AtomicCard {
  return {
    name: 'Modal Surge',
    manaCost: '{2}{U}',
    manaValue: 3,
    colors: ['U'],
    colorIdentity: ['U'],
    type: 'Instant',
    types: ['Instant'],
    text:
      'Choose one or more —\n' +
      '• Draw a card.\n' +
      '• You gain 3 life.\n' +
      '• Return target creature to its owner\'s hand.',
  };
}

function makeCreature(name: string, manaCost: string, mv: number, pt = '2'): AtomicCard {
  return {
    name,
    manaCost,
    manaValue: mv,
    colors: [],
    colorIdentity: [],
    type: 'Creature — Bear',
    types: ['Creature'],
    subtypes: ['Bear'],
    power: pt,
    toughness: pt,
    text: '',
  };
}

describe('Modal "Choose X" Spells & Kozilek\'s Command', () => {
  it('parses all modal header variants accurately', () => {
    assert.deepEqual(parseModalHeader('Choose one —', 3), {
      minModes: 1,
      maxModes: 1,
      allowRepeatModes: false,
      opponentChooses: false,
      headerText: 'Choose one',
    });

    assert.deepEqual(parseModalHeader('Choose two —', 4), {
      minModes: 2,
      maxModes: 2,
      allowRepeatModes: false,
      opponentChooses: false,
      headerText: 'Choose two',
    });

    assert.deepEqual(parseModalHeader('Choose one or more —', 4), {
      minModes: 1,
      maxModes: 4,
      allowRepeatModes: false,
      opponentChooses: false,
      headerText: 'Choose one or more',
    });

    assert.deepEqual(parseModalHeader('Choose up to two —', 4), {
      minModes: 0,
      maxModes: 2,
      allowRepeatModes: false,
      opponentChooses: false,
      headerText: 'Choose up to two',
    });

    const repeatCfg = parseModalHeader(
      'Choose three. You may choose the same mode more than once.',
      3
    );
    assert.equal(repeatCfg.minModes, 3);
    assert.equal(repeatCfg.maxModes, 3);
    assert.equal(repeatCfg.allowRepeatModes, true);

    const chooseXCfg = parseModalHeader('Choose X —', 4);
    assert.equal(chooseXCfg.countIsX, true);
    assert.deepEqual(resolveEffectiveModalBounds(chooseXCfg, 4, 2), {
      minModes: 2,
      maxModes: 2,
      allowRepeatModes: false,
    });
    assert.deepEqual(resolveEffectiveModalBounds(chooseXCfg, 4, 5), {
      minModes: 4,
      maxModes: 4,
      allowRepeatModes: false,
    });
  });

  it("parses all 4 modes of Kozilek's Command cleanly with exact targets and X rules", () => {
    const parsed = parseCardOracle(makeKozileksCommand());
    const spellAb = parsed.find((a) => a.kind === 'spell_effect');
    assert.ok(spellAb, 'spell_effect parsed');
    assert.equal(spellAb.modes?.length, 4, '4 modes parsed');
    assert.equal(spellAb.modalConfig?.minModes, 2);
    assert.equal(spellAb.modalConfig?.maxModes, 2);
    assert.equal(spellAb.modalConfig?.allowRepeatModes, false);

    // Mode 1: Target player creates X Eldrazi Spawn tokens
    const m0 = spellAb.modes![0];
    assert.equal(m0.targets.length, 1);
    assert.equal(m0.targets[0].criteria.includePlayers, true);
    assert.deepEqual(m0.targets[0].criteria.cardTypes, []);
    assert.equal(m0.effects[0]?.type, 'CREATE_TOKEN');
    if (m0.effects[0]?.type === 'CREATE_TOKEN') {
      assert.equal(m0.effects[0].count, 'X');
      assert.equal(m0.effects[0].recipient, 'target_player');
      assert.ok(m0.effects[0].text?.includes('Add {C}'));
    }

    // Mode 2: Target player scries X, then draws a card
    const m1 = spellAb.modes![1];
    assert.equal(m1.targets.length, 1);
    assert.equal(m1.targets[0].criteria.includePlayers, true);
    assert.equal(m1.effects[0]?.type, 'SCRY');
    if (m1.effects[0]?.type === 'SCRY') {
      assert.equal(m1.effects[0].count, 'X');
      assert.equal(m1.effects[0].scope, 'target_player');
    }
    assert.equal(m1.effects[1]?.type, 'DRAW_CARDS');
    if (m1.effects[1]?.type === 'DRAW_CARDS') {
      assert.equal(m1.effects[1].count, 1);
      assert.equal(m1.effects[1].scope, 'target_player');
    }

    // Mode 3: Exile target creature with mana value X or less
    const m2 = spellAb.modes![2];
    assert.equal(m2.targets.length, 1);
    assert.deepEqual(m2.targets[0].criteria.cardTypes, ['Creature']);
    assert.equal(m2.targets[0].criteria.maxManaValueIsX, true);
    assert.equal(m2.effects[0]?.type, 'EXILE_TARGET');

    // Mode 4: Exile up to X target cards from graveyards
    const m3 = spellAb.modes![3];
    assert.equal(m3.targets.length, 1);
    assert.equal(m3.targets[0].criteria.zone, 'graveyard');
    assert.equal(m3.targets[0].optional, true);
    assert.equal(m3.targets[0].minTargets, 0);
    assert.equal(m3.targets[0].maxTargets, 'X');
    assert.equal(m3.effects[0]?.type, 'EXILE_TARGET');
  });

  it("enforces exact 2-mode selection, dynamic MV <= X filtering, Eldrazi Spawn tokens, and creature exile on Kozilek's Command", () => {
    const deck = Array.from({ length: 16 }, () => makeBasicWastes());
    let state = createInitialGameState(deck, deck, {
      mode: 'tabletop_2p',
      startingPlayerId: 0,
      skipMulligan: true,
      rng: () => 0.5,
    });

    // Give Player 0 4 colorless mana (enough for X=2 -> {2}{C}{C}) and Kozilek's Command
    state.players[0].manaPool.C = 4;
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeKozileksCommand(),
      toZone: 'hand',
    });
    // Put a 2-MV bear and a 5-MV wurm on Opponent's battlefield
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: makeCreature('Runic Bear', '{2}', 2, '2'),
      toZone: 'battlefield',
    });
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: makeCreature('Colossal Wurm', '{5}', 5, '6'),
      toZone: 'battlefield',
    });

    const koz = state.players[0].hand.find((c) => c.card.name === "Kozilek's Command")!;
    const bear = state.players[1].battlefield.find((c) => c.card.name === 'Runic Bear')!;
    const wurm = state.players[1].battlefield.find((c) => c.card.name === 'Colossal Wurm')!;

    const check = canPlayCard(state, 0, koz, 'hand');
    assert.equal(check.playable, true);
    assert.equal(check.maxX, 2);
    assert.equal(check.modalConfig?.minModes, 2);
    assert.equal(check.modalConfig?.maxModes, 2);

    // Mode 3 legality reacts dynamically to X: MV 2 bear is illegal at X=1, legal at X=2; MV 5 wurm is illegal at X=2
    const mode3 = check.modes![2].mode;
    assert.equal(isModeLegalForX(state, 0, mode3, koz, 1), false, 'No MV<=1 creatures on board');
    assert.equal(isModeLegalForX(state, 0, mode3, koz, 2), true, 'Bear (MV 2) legal at X=2');
    const validAtX2 = getValidTargets(state, 0, mode3.targets[0], koz.instanceId, koz.card, 2);
    assert.deepEqual(validAtX2, [bear.instanceId], 'Only MV<=2 creature is targetable when X=2');

    // Reject casting with only 1 mode
    const afterSingleMode = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: koz.instanceId,
      modeIndices: [0],
      modeTargetGroups: [['player_0']],
      xValue: 2,
    });
    assert.equal(
      afterSingleMode.players[0].hand.some((c) => c.instanceId === koz.instanceId),
      true,
      'Must reject casting Choose Two with only 1 mode'
    );

    // Reject duplicate modes (repeats not allowed on Kozilek's Command)
    const afterDupMode = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: koz.instanceId,
      modeIndices: [0, 0],
      modeTargetGroups: [['player_0'], ['player_0']],
      xValue: 2,
    });
    assert.equal(
      afterDupMode.players[0].hand.some((c) => c.instanceId === koz.instanceId),
      true,
      'Must reject choosing the same mode twice when repeats are disallowed'
    );

    // Reject targeting MV 5 Wurm when X=2
    const afterIllegalMv = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: koz.instanceId,
      modeIndices: [0, 2],
      modeTargetGroups: [['player_0'], [wurm.instanceId]],
      xValue: 2,
    });
    assert.equal(
      afterIllegalMv.players[0].hand.some((c) => c.instanceId === koz.instanceId),
      true,
      'Must reject targeting MV 5 creature when X=2'
    );

    // Cast legally with Mode 1 (target self) + Mode 3 (exile Bear) at X=2
    state = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: koz.instanceId,
      modeIndices: [0, 2],
      modeTargetGroups: [['player_0'], [bear.instanceId]],
      xValue: 2,
    });
    state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });

    const spawns = state.players[0].battlefield.filter((p) =>
      p.card.subtypes?.includes('Spawn')
    );
    assert.equal(spawns.length, 2, 'Created X=2 Eldrazi Spawn tokens for Player 0');
    assert.equal(
      state.players[1].battlefield.some((p) => p.instanceId === bear.instanceId),
      false,
      'Opponent Bear removed from battlefield'
    );
    assert.equal(
      state.players[1].exile.some((p) => p.card.name === 'Runic Bear'),
      true,
      'Opponent Bear exiled'
    );
    assert.equal(
      state.players[1].battlefield.some((p) => p.instanceId === wurm.instanceId),
      true,
      'Untargeted Wurm remains on battlefield'
    );

    // Verify Eldrazi Spawn token has working "Sacrifice this token: Add {C}." mana ability
    const spawnManaAb = spawns[0].parsedAbilities.find(
      (a) => a.kind === 'mana' || a.kind === 'activated'
    );
    assert.ok(spawnManaAb, 'Eldrazi Spawn token parses sacrifice mana ability');
    const manaBefore = state.players[0].manaPool.C;
    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: spawns[0].instanceId,
      abilityId: spawnManaAb.id,
    });
    assert.equal(state.players[0].manaPool.C, manaBefore + 1, 'Sacrificing Eldrazi Spawn adds {C}');
  });

  it("resolves Kozilek's Command Mode 2 (Scry X -> Draw) chained with Mode 4 (Exile up to X graveyard cards)", () => {
    const deck = Array.from({ length: 16 }, () => makeBasicWastes());
    let state = createInitialGameState(deck, deck, {
      mode: 'tabletop_2p',
      startingPlayerId: 0,
      skipMulligan: true,
      rng: () => 0.5,
    });

    state.players[0].manaPool.C = 4; // X = 2
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeKozileksCommand(),
      toZone: 'hand',
    });

    // Move 2 cards from Opponent's hand to Opponent's graveyard
    const gyCard1 = state.players[1].hand[0];
    const gyCard2 = state.players[1].hand[1];
    state = applyGameAction(state, {
      type: 'SANDBOX_MOVE_CARD',
      instanceId: gyCard1.instanceId,
      toZone: 'graveyard',
    });
    state = applyGameAction(state, {
      type: 'SANDBOX_MOVE_CARD',
      instanceId: gyCard2.instanceId,
      toZone: 'graveyard',
    });

    const koz = state.players[0].hand.find((c) => c.card.name === "Kozilek's Command")!;
    const handBefore = state.players[0].hand.length - 1; // excluding Kozilek's Command

    // Cast with Mode 2 (Scry 2 then draw, targeting self) + Mode 4 (Exile BOTH graveyard cards)
    state = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: koz.instanceId,
      modeIndices: [1, 3],
      modeTargetGroups: [['player_0'], [gyCard1.instanceId, gyCard2.instanceId]],
      xValue: 2,
    });
    state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });

    // Mode 2's Scry 2 pauses for human input; remaining draw + Mode 4 exile are deferred!
    assert.equal(state.pendingChoice?.kind, 'scry', 'Scry X opened interactive choice');
    assert.equal(state.pendingChoice?.count, 2, 'Scry count equals X=2');

    // Resolve Scry 2 (put first on bottom, keep second on top)
    const scryIds = state.pendingChoice!.cardIds;
    state = applyGameAction(state, {
      type: 'RESOLVE_PENDING_CHOICE',
      keepOnTopIds: [scryIds[1]],
      bottomIds: [scryIds[0]],
    });

    assert.equal(state.pendingChoice, null, 'Scry resolved');
    assert.equal(state.players[0].hand.length, handBefore + 1, 'Deferred Draw 1 executed after Scry');
    assert.equal(
      state.players[1].graveyard.length,
      0,
      'Deferred Mode 4 exiled both targeted graveyard cards'
    );
    assert.equal(
      state.players[1].exile.filter(
        (c) => c.instanceId === gyCard1.instanceId || c.instanceId === gyCard2.instanceId
      ).length,
      2,
      'Both targeted graveyard cards moved to exile'
    );
  });

  it('supports repeat-mode spells (Fiery Confluence) and Choose one or more spells independently', () => {
    const deck = Array.from({ length: 16 }, () => makeBasicWastes());
    let state = createInitialGameState(deck, deck, {
      mode: 'tabletop_2p',
      startingPlayerId: 0,
      skipMulligan: true,
      rng: () => 0.5,
    });

    // Test Fiery Confluence: choosing Mode 2 ("deals 2 damage to each opponent") THREE times = 6 damage!
    state.players[0].manaPool.R = 4;
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeFieryConfluence(),
      toZone: 'hand',
    });
    const fc = state.players[0].hand.find((c) => c.card.name === 'Fiery Confluence')!;
    const oppLifeBefore = state.players[1].life;

    state = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: fc.instanceId,
      modeIndices: [1, 1, 1],
      modeTargetGroups: [[], [], []],
    });
    state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
    assert.equal(
      state.players[1].life,
      oppLifeBefore - 6,
      'Fiery Confluence choosing mode 2 three times deals 6 total damage'
    );

    // Test Choose one or more: picking 2 modes (Draw a card + Gain 3 life)
    state.players[0].manaPool.U = 3;
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: makeSublimeEpiphanyStyle(),
      toZone: 'hand',
    });
    const ms = state.players[0].hand.find((c) => c.card.name === 'Modal Surge')!;
    const lifeBefore = state.players[0].life;
    const handBefore = state.players[0].hand.length - 1;

    state = applyGameAction(state, {
      type: 'CAST_SPELL',
      playerId: 0,
      instanceId: ms.instanceId,
      modeIndices: [0, 1],
      modeTargetGroups: [[], []],
    });
    state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
    assert.equal(state.players[0].life, lifeBefore + 3, 'Mode 2 gained 3 life');
    assert.equal(state.players[0].hand.length, handBefore + 1, 'Mode 1 drew 1 card');
  });
});
