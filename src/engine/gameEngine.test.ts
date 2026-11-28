import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMaxAffordableX,
  emptyManaPool,
  parseManaCost,
  planManaPayment,
} from './mana';
import { parseCardOracle } from './oracleParser';
import {
  applyGameAction,
  canCreatureAttack,
  canCreatureBlockAttacker,
  canPlayCard,
  createInitialGameState,
  getEffectiveStats,
  getValidTargets,
  hasKeyword,
} from './gameEngine';
import { computeNextBotAction } from './botAi';
import { findCardByName, parseDecklistText, PREBUILT_DECKS } from './decks';
import { AtomicCard } from './types';

test('parseManaCost parses generic, colored, hybrid, and X mana accurately', () => {
  const bolt = parseManaCost('{R}');
  assert.equal(bolt.cmc, 1);
  assert.equal(bolt.colors.R, 1);
  assert.equal(bolt.generic, 0);

  const serra = parseManaCost('{3}{W}{W}');
  assert.equal(serra.cmc, 5);
  assert.equal(serra.generic, 3);
  assert.equal(serra.colors.W, 2);

  const hybrid = parseManaCost('{2}{R/W}');
  assert.equal(hybrid.cmc, 3);
  assert.equal(hybrid.hybrids.length, 1);

  const fireballX4 = parseManaCost('{X}{R}', 4);
  assert.equal(fireballX4.xCount, 1);
  assert.equal(fireballX4.generic, 4);
  assert.equal(fireballX4.colors.R, 1);
  assert.equal(fireballX4.cmc, 5);
});

test('parseCardOracle dynamically compiles unscripted custom MTG cards from raw text', () => {
  const customCard: AtomicCard = {
    name: 'Skyward Archon',
    manaCost: '{2}{W}{U}',
    type: 'Creature — Archon',
    types: ['Creature'],
    subtypes: ['Archon'],
    text: 'Flying, lifelink\nWhen Skyward Archon enters the battlefield, draw two cards and you gain 3 life.',
    power: '3',
    toughness: '4',
  };

  const abilities = parseCardOracle(customCard);
  const kwAb = abilities.find((a) => a.kind === 'static_keyword');
  assert.ok(kwAb);
  assert.ok(kwAb.keywords?.includes('Flying'));
  assert.ok(kwAb.keywords?.includes('Lifelink'));

  const etb = abilities.find((a) => a.kind === 'triggered' && a.trigger === 'ON_ETB');
  assert.ok(etb);
  assert.equal(etb.effects.length, 2);
  assert.deepEqual(etb.effects[0], { type: 'DRAW_CARDS', count: 2 });
  assert.deepEqual(etb.effects[1], {
    type: 'GAIN_LIFE',
    amount: 3,
    recipient: 'controller',
  });
});

test('Smart Auto-Tapper prioritizes basic lands over dual lands and scales Elf mana', () => {
  const mountain = findCardByName('Mountain')!;
  const plains = findCardByName('Plains')!;
  const foundry = findCardByName('Sacred Foundry')!;
  const archdruid = findCardByName('Elvish Archdruid')!;
  const llanowar = findCardByName('Llanowar Elves')!;

  let state = createInitialGameState([mountain], [plains], {
    startingPlayerId: 0,
    skipMulligan: true,
  });

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: mountain,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: foundry,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state.players[0].manaPool = emptyManaPool();

  const plan = planManaPayment('{R}', state.players[0]);
  assert.equal(plan.playable, true);
  assert.equal(plan.tappedSourceIds.length, 1);

  const tappedCard = state.players[0].battlefield.find(
    (b) => b.instanceId === plan.tappedSourceIds[0]
  );
  assert.equal(tappedCard?.card.name, 'Mountain');

  // Test Elvish Archdruid subtype lord (+1/+1 to other Elves) + scaled mana ({G} for each Elf)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: archdruid,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: llanowar,
    toZone: 'battlefield',
  });
  for (const p of state.players[0].battlefield) p.summoningSick = false;

  const llanowarInst = state.players[0].battlefield.find(
    (b) => b.card.name === 'Llanowar Elves'
  )!;
  const archdruidInst = state.players[0].battlefield.find(
    (b) => b.card.name === 'Elvish Archdruid'
  )!;
  assert.equal(getEffectiveStats(llanowarInst, state).power, 2); // 1/1 + 1/1 Elf lord
  assert.equal(getEffectiveStats(archdruidInst, state).power, 2); // otherOnly = true

  // 2 lands + 1 Llanowar (1G) + 1 Archdruid (2G for 2 Elves) = 5 total mana -> X=4 on {X}{R}!
  assert.equal(computeMaxAffordableX('{X}{R}', state.players[0]), 4);
});

test('Full game loop: land drop, spell cast, stack resolution, ETB trigger, and lord anthem', () => {
  const plains = findCardByName('Plains')!;
  const companion = findCardByName('Spirited Companion')!;
  const anthem = findCardByName('Glorious Anthem')!;

  const deck0 = Array(20).fill(plains);
  const deck1 = Array(20).fill(plains);

  let state = createInitialGameState(deck0, deck1, {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: plains,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: companion,
    toZone: 'hand',
  });

  const handPlains = state.players[0].hand.find((c) => c.card.name === 'Plains')!;
  state = applyGameAction(state, {
    type: 'PLAY_LAND',
    playerId: 0,
    instanceId: handPlains.instanceId,
  });
  assert.equal(state.players[0].landsPlayedThisTurn, 1);

  const handSizeBeforeCast = state.players[0].hand.length;
  const companionInst = state.players[0].hand.find(
    (c) => c.card.name === 'Spirited Companion'
  )!;

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: companionInst.instanceId,
  });

  const onBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Spirited Companion'
  );
  assert.ok(onBoard, 'Spirited Companion entered battlefield');
  assert.equal(state.players[0].hand.length, handSizeBeforeCast);

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: anthem,
    toZone: 'battlefield',
  });
  const stats = getEffectiveStats(onBoard, state);
  assert.equal(stats.power, 2);
  assert.equal(stats.toughness, 2);
});

test('Combat engine resolves Trample, Deathtouch, and Lifelink accurately', () => {
  const plains = findCardByName('Plains')!;
  const dreadmaw = findCardByName('Colossal Dreadmaw')!;
  const hawk = findCardByName("Healer's Hawk")!;

  let state = createInitialGameState(
    Array(20).fill(plains),
    Array(20).fill(plains),
    { startingPlayerId: 0, skipMulligan: true }
  );

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: dreadmaw,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: hawk,
    toZone: 'battlefield',
  });

  state.players[0].battlefield[0].summoningSick = false;
  const dreadId = state.players[0].battlefield[0].instanceId;
  const hawkId = state.players[1].battlefield[0].instanceId;

  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'combat_attackers');

  state = applyGameAction(state, { type: 'TOGGLE_ATTACKER', instanceId: dreadId });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'combat_blockers');

  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: hawkId,
    attackerId: dreadId,
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });

  assert.equal(state.players[1].life, 16);
  assert.equal(state.players[1].graveyard.length, 1);
  assert.equal(state.players[1].graveyard[0].card.name, "Healer's Hawk");
});

test('Historical Era 1 (1993 Alpha-FEM): Black Lotus, Dark Ritual, Fireball {X}, Swords to Plowshares LKI, Hymn to Tourach, and Nightmare */*', () => {
  const swamp = findCardByName('Swamp')!;
  const mountain = findCardByName('Mountain')!;
  const plains = findCardByName('Plains')!;
  const lotus = findCardByName('Black Lotus')!;
  const ritual = findCardByName('Dark Ritual')!;
  const fireball = findCardByName('Fireball')!;
  const swords = findCardByName('Swords to Plowshares')!;
  const hymn = findCardByName('Hymn to Tourach')!;
  const nightmare = findCardByName('Nightmare')!;
  const dreadmaw = findCardByName('Colossal Dreadmaw')!;

  let state = createInitialGameState(
    Array(20).fill(swamp),
    Array(20).fill(plains),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );

  // 1. Cast Black Lotus ({0}), crack for {R}{R}{R}, play Mountain, cast Fireball for X=3 at opponent!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: lotus,
    toZone: 'hand',
  });
  const lotusHand = state.players[0].hand.find((c) => c.card.name === 'Black Lotus')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: lotusHand.instanceId,
  });
  const lotusBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Black Lotus'
  )!;
  const lotusManaAb = lotusBoard.parsedAbilities.find((a) => a.kind === 'mana')!;
  // Index 3 of FIVE_COLORS ['W','U','B','R','G'] is 'R'
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: lotusBoard.instanceId,
    abilityId: lotusManaAb.id,
    manaChoiceIndex: 3,
  });
  assert.equal(state.players[0].manaPool.R, 3);
  assert.ok(state.players[0].graveyard.some((c) => c.card.name === 'Black Lotus'));

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: mountain,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: fireball,
    toZone: 'hand',
  });
  const fbInst = state.players[0].hand.find((c) => c.card.name === 'Fireball')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: fbInst.instanceId,
    xValue: 3,
    targetIds: ['player_1'],
  });
  assert.equal(state.players[1].life, 17);

  // 2. Dark Ritual ({B} -> {B}{B}{B}) into Hymn to Tourach (2 random discards)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swamp,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: ritual,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: hymn,
    toZone: 'hand',
  });
  const ritualInst = state.players[0].hand.find((c) => c.card.name === 'Dark Ritual')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: ritualInst.instanceId,
  });
  assert.equal(state.players[0].manaPool.B, 3);

  const p1HandBefore = state.players[1].hand.length;
  const hymnInst = state.players[0].hand.find((c) => c.card.name === 'Hymn to Tourach')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: hymnInst.instanceId,
    targetIds: ['player_1'],
  });
  assert.equal(state.players[1].hand.length, p1HandBefore - 2);

  // 3. Nightmare */* dynamic Swamps + Swords to Plowshares verbatim LKI life gain
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swamp,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swamp,
    toZone: 'battlefield',
  });
  // Player 0 now controls 3 Swamps
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: nightmare,
    toZone: 'battlefield',
  });
  const nightInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Nightmare'
  )!;
  assert.equal(getEffectiveStats(nightInst, state).power, 3);
  assert.equal(getEffectiveStats(nightInst, state).toughness, 3);

  // Spawn 6/6 Dreadmaw on Player 1, cast Swords to Plowshares -> Dreadmaw exiled, Player 1 gains +6 life!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: dreadmaw,
    toZone: 'battlefield',
  });
  const p1Dread = state.players[1].battlefield.find(
    (c) => c.card.name === 'Colossal Dreadmaw'
  )!;
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: plains,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swords,
    toZone: 'hand',
  });
  const swordsInst = state.players[0].hand.find(
    (c) => c.card.name === 'Swords to Plowshares'
  )!;
  const lifeBeforeSwords = state.players[1].life;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: swordsInst.instanceId,
    targetIds: [p1Dread.instanceId],
  });
  assert.equal(state.players[1].life, lifeBeforeSwords + 6);
  assert.ok(state.players[1].exile.some((c) => c.card.name === 'Colossal Dreadmaw'));
});

test('Historical Era 2 (Tempest-Onslaught): Reanimate, Rancor recursion, Pacifism combat lock, Flashback, and Cycling', () => {
  const swamp = findCardByName('Swamp')!;
  const forest = findCardByName('Forest')!;
  const plains = findCardByName('Plains')!;
  const mountain = findCardByName('Mountain')!;
  const reanimate = findCardByName('Reanimate')!;
  const serra = findCardByName('Serra Angel')!; // MV 5
  const rancor = findCardByName('Rancor')!;
  const pacifism = findCardByName('Pacifism')!;
  const murder = findCardByName('Murder')!;
  const firebolt = findCardByName('Firebolt')!;
  const cave = findCardByName('Forgotten Cave')!;

  let state = createInitialGameState(
    Array(25).fill(swamp),
    Array(25).fill(plains),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );

  for (const land of [swamp, swamp, swamp, forest, plains, plains, mountain, mountain, mountain, mountain, mountain]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: land,
      toZone: 'battlefield',
    });
  }

  // 1. Put Serra Angel into Player 1's graveyard, Reanimate it onto Player 0's battlefield (lose 5 life)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: serra,
    toZone: 'hand',
  });
  const p1Serra = state.players[1].hand[state.players[1].hand.length - 1];
  state = applyGameAction(state, {
    type: 'SANDBOX_MOVE_CARD',
    instanceId: p1Serra.instanceId,
    toZone: 'graveyard',
  });

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: reanimate,
    toZone: 'hand',
  });
  const reanimInst = state.players[0].hand.find((c) => c.card.name === 'Reanimate')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: reanimInst.instanceId,
    targetIds: [p1Serra.instanceId],
  });
  const stolenSerra = state.players[0].battlefield.find(
    (c) => c.card.name === 'Serra Angel'
  )!;
  assert.ok(stolenSerra, 'Serra Angel reanimated under Player 0 control');
  assert.equal(state.players[0].life, 15);

  // 2. Enchant Serra Angel with Rancor (+2/+0 and Trample -> 6/4 Trample)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: rancor,
    toZone: 'hand',
  });
  const rancorInst = state.players[0].hand.find((c) => c.card.name === 'Rancor')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: rancorInst.instanceId,
    targetIds: [stolenSerra.instanceId],
  });
  assert.equal(getEffectiveStats(stolenSerra, state).power, 6);
  assert.equal(hasKeyword(stolenSerra, state, 'Trample'), true);

  // Enchant Serra Angel with Pacifism -> cannot attack or block
  stolenSerra.summoningSick = false;
  assert.equal(canCreatureAttack(state, stolenSerra), true);
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: pacifism,
    toZone: 'hand',
  });
  const pacInst = state.players[0].hand.find((c) => c.card.name === 'Pacifism')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: pacInst.instanceId,
    targetIds: [stolenSerra.instanceId],
  });
  assert.equal(canCreatureAttack(state, stolenSerra), false);
  assert.equal(canCreatureBlockAttacker(state, stolenSerra, stolenSerra), false);

  // Destroy Serra Angel -> Rancor goes to graveyard via SBA -> Rancor's leave-graveyard trigger returns Rancor to Player 0's hand!
  state = applyGameAction(state, {
    type: 'SANDBOX_UNTAP_ALL',
    playerId: 0,
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: murder,
    toZone: 'hand',
  });
  const murderInst = state.players[0].hand.find((c) => c.card.name === 'Murder')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: murderInst.instanceId,
    targetIds: [stolenSerra.instanceId],
  });
  assert.ok(
    state.players[0].hand.some((c) => c.card.name === 'Rancor'),
    'Rancor returned to owner hand after enchanted creature died!'
  );

  // 3. Firebolt cast from hand (2 dmg -> goes to graveyard), then cast via Flashback {4}{R} (2 dmg -> goes to exile!)
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: firebolt,
    toZone: 'hand',
  });
  const fbHand = state.players[0].hand.find((c) => c.card.name === 'Firebolt')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: fbHand.instanceId,
    targetIds: ['player_1'],
  });
  assert.equal(state.players[1].life, 18);
  const fbGy = state.players[0].graveyard.find((c) => c.card.name === 'Firebolt')!;
  assert.ok(fbGy);

  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: fbGy.instanceId,
    fromZone: 'graveyard',
    targetIds: ['player_1'],
  });
  assert.equal(state.players[1].life, 16);
  assert.ok(
    state.players[0].exile.some((c) => c.card.name === 'Firebolt'),
    'Flashback spell exiled upon resolution'
  );

  // 4. Cycling Forgotten Cave ({R}: discard to draw 1)
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: cave,
    toZone: 'hand',
  });
  const handBeforeCycle = state.players[0].hand.length;
  const caveInst = state.players[0].hand.find((c) => c.card.name === 'Forgotten Cave')!;
  state = applyGameAction(state, {
    type: 'CYCLE_CARD',
    playerId: 0,
    instanceId: caveInst.instanceId,
  });
  assert.equal(state.players[0].hand.length, handBeforeCycle);
  assert.ok(state.players[0].graveyard.some((c) => c.card.name === 'Forgotten Cave'));
});

test('Historical Era 3 (Mirrodin-HOU): Equipment, Kicker, Doom Blade nonblack filter, Beast Within, Prey Upon Fight, Modal Abrade, and Blood Artist', () => {
  const forest = findCardByName('Forest')!;
  const mountain = findCardByName('Mountain')!;
  const swamp = findCardByName('Swamp')!;
  const warhammer = findCardByName('Loxodon Warhammer')!;
  const lions = findCardByName('Savannah Lions')!;
  const burst = findCardByName('Burst Lightning')!;
  const doomBlade = findCardByName('Doom Blade')!;
  const cutthroat = findCardByName('Vampire Cutthroat')!; // Black creature
  const beastWithin = findCardByName('Beast Within')!;
  const preyUpon = findCardByName('Prey Upon')!;
  const abrade = findCardByName('Abrade')!;
  const bloodArtist = findCardByName('Blood Artist')!;

  let state = createInitialGameState(
    Array(20).fill(forest),
    Array(20).fill(swamp),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );

  for (const l of [forest, forest, forest, mountain, mountain, mountain, swamp, swamp]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: l,
      toZone: 'battlefield',
    });
  }

  // 1. Loxodon Warhammer Equip {3} onto Savannah Lions (2/1 -> 5/1 Trample, Lifelink)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: lions,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: warhammer,
    toZone: 'battlefield',
  });
  const lionInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Savannah Lions'
  )!;
  const hammerInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Loxodon Warhammer'
  )!;
  const equipAb = hammerInst.parsedAbilities.find((a) => a.kind === 'activated')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: hammerInst.instanceId,
    abilityId: equipAb.id,
    targetIds: [lionInst.instanceId],
  });
  assert.equal(getEffectiveStats(lionInst, state).power, 5);
  assert.equal(hasKeyword(lionInst, state, 'Lifelink'), true);
  assert.equal(hasKeyword(lionInst, state, 'Trample'), true);

  // 2. Burst Lightning Kicked ({R} + {4} = 4 damage instead of 2)
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: burst,
    toZone: 'hand',
  });
  const burstInst = state.players[0].hand.find((c) => c.card.name === 'Burst Lightning')!;
  const burstCheck = canPlayCard(state, 0, burstInst);
  assert.equal(burstCheck.canAffordKicker, true);
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: burstInst.instanceId,
    kicked: true,
    targetIds: ['player_1'],
  });
  assert.equal(state.players[1].life, 16);

  // 3. Doom Blade ("target nonblack creature") cannot target black Vampire Cutthroat, CAN target Savannah Lions
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: cutthroat,
    toZone: 'battlefield',
  });
  const blackCreature = state.players[1].battlefield.find(
    (c) => c.card.name === 'Vampire Cutthroat'
  )!;
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: doomBlade,
    toZone: 'hand',
  });
  const dbInst = state.players[0].hand.find((c) => c.card.name === 'Doom Blade')!;
  const dbReq = dbInst.parsedAbilities.find((a) => a.kind === 'spell_effect')!.targets![0];
  const dbValid = getValidTargets(state, 0, dbReq);
  assert.equal(dbValid.includes(blackCreature.instanceId), false);
  assert.equal(dbValid.includes(lionInst.instanceId), true);

  // 4. Beast Within destroys opponent's Cutthroat -> opponent creates 3/3 green Beast token!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: bloodArtist,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: beastWithin,
    toZone: 'hand',
  });
  const bwInst = state.players[0].hand.find((c) => c.card.name === 'Beast Within')!;
  const p0LifeBeforeDeath = state.players[0].life;
  const p1LifeBeforeDeath = state.players[1].life;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: bwInst.instanceId,
    targetIds: [blackCreature.instanceId],
  });
  // Blood Artist triggered when Cutthroat died: opponent lost 1, player 0 gained 1!
  assert.equal(state.players[0].life, p0LifeBeforeDeath + 1);
  assert.equal(state.players[1].life, p1LifeBeforeDeath - 1);
  const beastToken = state.players[1].battlefield.find(
    (c) => c.card.name === 'Beast Token'
  )!;
  assert.ok(beastToken, 'Opponent received 3/3 Beast Token from Beast Within');

  // 5. Prey Upon (2-target Fight): 5/1 Lifelink Lions fights 3/3 Beast Token -> both die, Player 0 gains +5 life from Lifelink!
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: preyUpon,
    toZone: 'hand',
  });
  const preyInst = state.players[0].hand.find((c) => c.card.name === 'Prey Upon')!;
  const p0LifePreFight = state.players[0].life;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: preyInst.instanceId,
    targetIds: [lionInst.instanceId, beastToken.instanceId],
  });
  // Both died (2 deaths => Blood Artist triggers twice: +2 life, +5 lifelink from Lions = +7 total!)
  assert.equal(state.players[0].life, p0LifePreFight + 5 + 2);
  // Loxodon Warhammer stayed on battlefield unattached!
  const hammerAfter = state.players[0].battlefield.find(
    (c) => c.card.name === 'Loxodon Warhammer'
  )!;
  assert.ok(hammerAfter);
  assert.equal(hammerAfter.attachedToId, undefined);

  // 6. Modal Abrade Mode 1 ("Destroy target artifact") destroys Loxodon Warhammer
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: abrade,
    toZone: 'hand',
  });
  const abradeInst = state.players[0].hand.find((c) => c.card.name === 'Abrade')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: abradeInst.instanceId,
    modeIndex: 1,
    targetIds: [hammerAfter.instanceId],
  });
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Loxodon Warhammer')
  );
});

test('Historical Era 4 (Dominaria-RNA): History of Benalia Saga Chapters I-III and Hydroid Krasis ON_CAST_SELF', () => {
  const plains = findCardByName('Plains')!;
  const forest = findCardByName('Forest')!;
  const island = findCardByName('Island')!;
  const benalia = findCardByName('History of Benalia')!;
  const krasis = findCardByName('Hydroid Krasis')!;

  let state = createInitialGameState(
    Array(25).fill(plains),
    Array(25).fill(plains),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );

  for (const l of [plains, plains, plains, forest, forest, island, island]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: l,
      toZone: 'battlefield',
    });
  }

  // 1. Cast Hydroid Krasis with X=4 ({4}{G}{U} = 6 mana) -> ON_CAST_SELF gains 2 life & draws 2, enters as 4/4!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: krasis,
    toZone: 'hand',
  });
  const krasisInst = state.players[0].hand.find((c) => c.card.name === 'Hydroid Krasis')!;
  const handBeforeKrasis = state.players[0].hand.length;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: krasisInst.instanceId,
    xValue: 4,
  });
  assert.equal(state.players[0].life, 22);
  // Lost 1 card (Krasis), drew 2 cards => +1 net hand size
  assert.equal(state.players[0].hand.length, handBeforeKrasis + 1);
  const krasisBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Hydroid Krasis'
  )!;
  assert.equal(getEffectiveStats(krasisBoard, state).power, 4);

  // 2. Cast History of Benalia -> Chapter I creates 1st 2/2 Knight token
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: benalia,
    toZone: 'hand',
  });
  const benInst = state.players[0].hand.find(
    (c) => c.card.name === 'History of Benalia'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: benInst.instanceId,
  });
  assert.equal(
    state.players[0].battlefield.filter((c) => c.card.subtypes?.includes('Knight'))
      .length,
    1
  );

  // Pass Player 0 turn -> Player 1 turn -> back to Player 0 Turn 3 precombat main phase -> Chapter II creates 2nd Knight!
  while (!(state.activePlayerId === 0 && state.turnNumber === 3 && state.phase === 'main1')) {
    state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  }
  assert.equal(
    state.players[0].battlefield.filter((c) => c.card.subtypes?.includes('Knight'))
      .length,
    2
  );

  // Advance to Player 0 Turn 5 precombat main phase -> Chapter III pumps Knights +2/+1 (4/3) and sacrifices History of Benalia!
  while (!(state.activePlayerId === 0 && state.turnNumber === 5 && state.phase === 'main1')) {
    state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  }
  const knights = state.players[0].battlefield.filter((c) =>
    c.card.subtypes?.includes('Knight')
  );
  assert.equal(knights.length, 2);
  assert.equal(getEffectiveStats(knights[0], state).power, 4);
  assert.equal(getEffectiveStats(knights[0], state).toughness, 3);
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'History of Benalia'),
    'Saga sacrificed after Chapter III resolved'
  );
});

test('All 7 Prebuilt decks (including Historical & Ikoria decks) parse with 0 missing cards and Bot AI runs', () => {
  assert.equal(PREBUILT_DECKS.length, 7);
  for (const deck of PREBUILT_DECKS) {
    const parsed = parseDecklistText(deck.decklistText);
    assert.equal(
      parsed.missingNames.length,
      0,
      `Deck ${deck.name} had missing cards: ${parsed.missingNames.join(', ')}`
    );
    assert.equal(parsed.cards.length, 60, `Deck ${deck.name} should have 60 cards`);
  }

  const legacyParsed = parseDecklistText('30 Plains 30 Mountain');
  assert.equal(legacyParsed.cards.length, 60);
  assert.equal(legacyParsed.missingNames.length, 0);

  const d0 = parseDecklistText(PREBUILT_DECKS[4].decklistText).cards;
  const d1 = parseDecklistText(PREBUILT_DECKS[5].decklistText).cards;
  let state = createInitialGameState(d0, d1, {
    mode: 'vs_ai',
    startingPlayerId: 1,
  });

  const mullAction = computeNextBotAction(state, 1);
  assert.ok(mullAction);
  state = applyGameAction(state, mullAction);
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
  if (!state.players[1].hasKeptHand) {
    state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
  }
  assert.equal(state.phase, 'main1');

  const botTurnAction = computeNextBotAction(state, 1);
  assert.ok(botTurnAction);
});

test('London Mulligan (draw 7, tuck N), Free Mulligan, and End-Step Cleanup Discard to 7', () => {
  const plains = findCardByName('Plains')!;
  const mountain = findCardByName('Mountain')!;

  let state = createInitialGameState(
    Array(30).fill(plains),
    Array(30).fill(mountain),
    { mode: 'vs_ai', startingPlayerId: 0, skipMulligan: false }
  );
  assert.equal(state.phase, 'mulligan');
  assert.equal(state.players[0].hand.length, 7);

  // Free tabletop mulligan keeps mulliganCount at 0 and draws 7
  state = applyGameAction(state, { type: 'SANDBOX_MULLIGAN_FREE', playerId: 0 });
  assert.equal(state.players[0].mulliganCount, 0);
  assert.equal(state.players[0].hand.length, 7);

  // Official London Mulligan #1 draws 7, then KEEP_HAND prompts to put 1 on bottom
  state = applyGameAction(state, { type: 'MULLIGAN', playerId: 0 });
  assert.equal(state.players[0].mulliganCount, 1);
  assert.equal(state.players[0].hand.length, 7);

  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
  assert.equal(state.pendingChoice?.kind, 'mulligan_bottom');
  assert.equal(state.pendingChoice?.count, 1);

  const cardToTuck = state.players[0].hand[0].instanceId;
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    bottomIds: [cardToTuck],
  });
  assert.equal(state.pendingChoice, null);
  assert.equal(state.players[0].hand.length, 6);
  assert.equal(
    state.players[0].library[state.players[0].library.length - 1].instanceId,
    cardToTuck
  );
  assert.equal(state.phase, 'main1');

  // Draw 3 extra cards (6 + 3 = 9 cards) and end turn -> Cleanup step prompts discard of 2 cards
  state = applyGameAction(state, {
    type: 'SANDBOX_DRAW',
    playerId: 0,
    count: 3,
  });
  assert.equal(state.players[0].hand.length, 9);

  // main1 -> main2 (no attackers on board) -> end (cleanup prompt)
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.pendingChoice?.kind, 'discard');
  assert.equal(state.pendingChoice?.isCleanup, true);
  assert.equal(state.pendingChoice?.count, 2);

  const discardTwo = state.players[0].hand.slice(0, 2).map((c) => c.instanceId);
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    discardIds: discardTwo,
  });
  assert.equal(state.players[0].hand.length, 7);
  assert.equal(state.players[0].graveyard.length, 2);
  assert.equal(state.activePlayerId, 1);
});

test('Interactive Library Search: Evolving Wilds fetchland and Demonic Tutor', () => {
  const swamp = findCardByName('Swamp')!;
  const mountain = findCardByName('Mountain')!;
  const bolt = findCardByName('Lightning Bolt')!;
  const wilds = findCardByName('Evolving Wilds')!;
  const tutor = findCardByName('Demonic Tutor')!;

  const deck0 = [
    ...Array(10).fill(swamp),
    ...Array(5).fill(mountain),
    ...Array(5).fill(bolt),
  ];
  let state = createInitialGameState(deck0, Array(20).fill(swamp), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });

  // 1. Evolving Wilds cracks to open interactive basic land search -> enters battlefield tapped
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: wilds,
    toZone: 'battlefield',
  });
  const wildsInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Evolving Wilds'
  )!;
  const fetchAb = wildsInst.parsedAbilities.find((a) => a.kind === 'activated')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: wildsInst.instanceId,
    abilityId: fetchAb.id,
  });

  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Evolving Wilds')
  );
  assert.equal(state.pendingChoice?.kind, 'search_library');
  assert.equal(state.pendingChoice?.optionalFailToFind, true);

  const targetMountain = state.players[0].library.find(
    (c) => c.card.name === 'Mountain'
  )!;
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    selectedCardId: targetMountain.instanceId,
  });
  const fetchedOnBoard = state.players[0].battlefield.find(
    (c) => c.instanceId === targetMountain.instanceId
  )!;
  assert.ok(fetchedOnBoard, 'Fetched Mountain entered battlefield');
  assert.equal(fetchedOnBoard.tapped, true, 'Fetched land entered tapped');

  // 2. Demonic Tutor searches any card into hand
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swamp,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: swamp,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: tutor,
    toZone: 'hand',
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
  assert.equal(state.pendingChoice?.optionalFailToFind, false);

  const boltInLib = state.players[0].library.find(
    (c) => c.card.name === 'Lightning Bolt'
  )!;
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    selectedCardId: boltInLib.instanceId,
  });
  assert.ok(
    state.players[0].hand.some((c) => c.instanceId === boltInLib.instanceId),
    'Tutored Lightning Bolt put into hand'
  );
});

test('Control-change mechanics & tabletop state: Control Magic, Act of Treason, Face-Down 2/2, and +1/+1 vs -1/-1 annihilation', () => {
  const island = findCardByName('Island')!;
  const mountain = findCardByName('Mountain')!;
  const dreadmaw = findCardByName('Colossal Dreadmaw')!;
  const controlMagic = findCardByName('Control Magic')!;
  const actOfTreason = findCardByName('Act of Treason')!;

  let state = createInitialGameState(
    Array(20).fill(island),
    Array(20).fill(mountain),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );

  for (const l of [island, island, island, island, mountain, mountain, mountain]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: l,
      toZone: 'battlefield',
    });
  }

  // Spawn tapped Dreadmaw on Player 1's battlefield
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: dreadmaw,
    toZone: 'battlefield',
  });
  const dreadInst = state.players[1].battlefield[0];
  dreadInst.tapped = true;

  // 1. Cast Control Magic -> steals Dreadmaw to Player 0's battlefield
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: controlMagic,
    toZone: 'hand',
  });
  const cmHand = state.players[0].hand.find(
    (c) => c.card.name === 'Control Magic'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: cmHand.instanceId,
    targetIds: [dreadInst.instanceId],
  });
  assert.ok(
    state.players[0].battlefield.some((c) => c.instanceId === dreadInst.instanceId),
    'Control Magic transferred Dreadmaw to Player 0'
  );

  // Move Control Magic to graveyard -> Dreadmaw reverts to Player 1!
  const cmBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Control Magic'
  )!;
  state = applyGameAction(state, {
    type: 'SANDBOX_MOVE_CARD',
    instanceId: cmBoard.instanceId,
    toZone: 'graveyard',
  });
  assert.ok(
    state.players[1].battlefield.some((c) => c.instanceId === dreadInst.instanceId),
    'Destroying Control Magic returned Dreadmaw to Player 1'
  );

  // 2. Cast Act of Treason -> steals, untaps, grants Haste, and returns at end of turn!
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state.players[1].battlefield[0].tapped = true;
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: actOfTreason,
    toZone: 'hand',
  });
  const treasonHand = state.players[0].hand.find(
    (c) => c.card.name === 'Act of Treason'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: treasonHand.instanceId,
    targetIds: [dreadInst.instanceId],
  });
  const stolenDread = state.players[0].battlefield.find(
    (c) => c.instanceId === dreadInst.instanceId
  )!;
  assert.ok(stolenDread);
  assert.equal(stolenDread.tapped, false, 'Act of Treason untapped target');
  assert.equal(
    canCreatureAttack(state, stolenDread),
    true,
    'Act of Treason granted Haste'
  );

  // Test Face-Down 2/2 toggle and +1/+1 vs -1/-1 SBA counter annihilation
  state = applyGameAction(state, {
    type: 'SANDBOX_TOGGLE_FACE_DOWN',
    instanceId: stolenDread.instanceId,
  });
  const afterFlipDown = state.players[0].battlefield.find(
    (c) => c.instanceId === dreadInst.instanceId
  )!;
  assert.equal(getEffectiveStats(afterFlipDown, state).power, 2);
  state = applyGameAction(state, {
    type: 'SANDBOX_TOGGLE_FACE_DOWN',
    instanceId: stolenDread.instanceId,
  });

  state = applyGameAction(state, {
    type: 'SANDBOX_MODIFY_COUNTER',
    instanceId: dreadInst.instanceId,
    counterType: '+1/+1',
    delta: 2,
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_MODIFY_COUNTER',
    instanceId: dreadInst.instanceId,
    counterType: '-1/-1',
    delta: 1,
  });
  const counterChecked = state.players[0].battlefield.find(
    (c) => c.instanceId === dreadInst.instanceId
  )!;
  assert.equal(counterChecked.counters['+1/+1'], 1);
  assert.equal(counterChecked.counters['-1/-1'] ?? 0, 0);

  // End Player 0's turn -> Act of Treason expires and returns Dreadmaw to Player 1!
  while (state.activePlayerId === 0) {
    state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  }
  assert.ok(
    state.players[1].battlefield.some((c) => c.instanceId === dreadInst.instanceId),
    'Act of Treason returned creature to owner at cleanup'
  );
});

test('Instant-speed priority & post-blocker combat trick window vs Bot AI', () => {
  const forest = findCardByName('Forest')!;
  const lions = findCardByName('Savannah Lions')!; // 2/1
  const brontodon = findCardByName('Thrashing Brontodon')!; // 3/4
  const giantGrowth = findCardByName('Giant Growth')!; // +3/+3 instant

  let state = createInitialGameState(
    Array(20).fill(forest),
    Array(20).fill(forest),
    { mode: 'vs_ai', startingPlayerId: 0, skipMulligan: true, autoResolveStack: true }
  );
  // Keep hand at <= 7 so cleanup won't pause
  state.players[0].hand = [];

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: forest,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: lions,
    toZone: 'battlefield',
  });
  state.players[0].battlefield.forEach((c) => {
    c.summoningSick = false;
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: giantGrowth,
    toZone: 'hand',
  });

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: brontodon,
    toZone: 'battlefield',
  });

  const lionsInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Savannah Lions'
  )!;

  // Attack with 2/1 Savannah Lions into 3/4 Brontodon
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // combat_attackers
  state = applyGameAction(state, {
    type: 'TOGGLE_ATTACKER',
    instanceId: lionsInst.instanceId,
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // combat_blockers

  // Bot step 1: assigns Brontodon to block Lions
  const blkAct1 = computeNextBotAction(state, 1);
  assert.equal(blkAct1?.type, 'ASSIGN_BLOCKER');
  state = applyGameAction(state, blkAct1!);

  // Bot step 2: detects human holds Giant Growth with open Forest -> yields priority!
  const blkAct2 = computeNextBotAction(state, 1);
  assert.equal(blkAct2?.type, 'PASS_BLOCKER_PRIORITY');
  state = applyGameAction(state, blkAct2!);
  assert.equal(state.blockersDeclaredPaused, true);
  assert.equal(state.phase, 'combat_blockers');

  // Human casts Giant Growth (+3/+3 -> 5/4) before combat damage!
  const ggInst = state.players[0].hand[0];
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: ggInst.instanceId,
    targetIds: [lionsInst.instanceId],
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });

  // 5/4 Lions kills 3/4 Brontodon and survives!
  assert.ok(
    state.players[0].battlefield.some((c) => c.instanceId === lionsInst.instanceId),
    'Savannah Lions survived combat thanks to post-blocker Giant Growth'
  );
  assert.ok(
    state.players[1].graveyard.some((c) => c.card.name === 'Thrashing Brontodon'),
    'Thrashing Brontodon died to 5/4 pumped attacker'
  );
});

test('Turn-persistent Unspent Mana Pool & Evolving Wilds immediate fetch resolution', () => {
  const mountain = findCardByName('Mountain')!;
  const plains = findCardByName('Plains')!;
  const evolvingWilds = findCardByName('Evolving Wilds')!;
  const bolt = findCardByName('Lightning Bolt')!;

  let state = createInitialGameState(
    [...Array(10).fill(mountain), ...Array(10).fill(plains)],
    Array(20).fill(plains),
    { startingPlayerId: 0, skipMulligan: true, autoResolveStack: false }
  );

  // Spawn 2 Mountains and 1 Evolving Wilds on Player 0's battlefield
  for (const card of [mountain, mountain, evolvingWilds]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card,
      toZone: 'battlefield',
    });
  }

  // Tap both Mountains for {R}{R}
  const mountains = state.players[0].battlefield.filter(
    (c) => c.card.name === 'Mountain'
  );
  for (const m of mountains) {
    const manaAb = m.parsedAbilities.find((a) => a.kind === 'mana')!;
    state = applyGameAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 0,
      instanceId: m.instanceId,
      abilityId: manaAb.id,
    });
  }
  assert.equal(state.players[0].manaPool.R, 2, '2 Red mana floating in pool');

  // Advance from main1 to main2: unspent mana from this turn must remain in manaPool!
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'main2');
  assert.equal(
    state.players[0].manaPool.R,
    2,
    'Unspent tapped mana persists in manaPool during the turn across phases'
  );

  // Cast Lightning Bolt ({R}) -> spends 1 {R} from manaPool, leaving 1 {R} unspent
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: bolt,
    toZone: 'hand',
  });
  const boltInst = state.players[0].hand.find(
    (c) => c.card.name === 'Lightning Bolt'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: boltInst.instanceId,
    targetIds: ['player_1'],
  });
  assert.equal(
    state.players[0].manaPool.R,
    1,
    '1 unspent {R} remains in manaPool after spending 1 {R} on Lightning Bolt'
  );
  state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });

  // Activate Evolving Wilds even with Full Control (autoResolveStack: false) AND even if tapped first
  const wildsInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Evolving Wilds'
  )!;
  state = applyGameAction(state, {
    type: 'SANDBOX_TOGGLE_TAP',
    instanceId: wildsInst.instanceId,
  });
  const wildsAb = wildsInst.parsedAbilities.find((a) => a.kind === 'activated')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: wildsInst.instanceId,
    abilityId: wildsAb.id,
  });

  // Should immediately open search_library pendingChoice!
  assert.equal(state.pendingChoice?.kind, 'search_library');
  const chosenBasicId = state.pendingChoice!.cardIds[0];
  state = applyGameAction(state, {
    type: 'RESOLVE_PENDING_CHOICE',
    selectedCardId: chosenBasicId,
  });
  assert.equal(state.pendingChoice, null);
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Evolving Wilds'),
    'Evolving Wilds is in graveyard'
  );
  const fetchedLand = state.players[0].battlefield.find(
    (c) => c.instanceId === chosenBasicId
  );
  assert.ok(fetchedLand, 'Fetched basic land is on the battlefield');
  assert.equal(fetchedLand!.tapped, true, 'Fetched basic land entered tapped');

  // End Turn -> unspent mana pool empties at end of turn
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // main2 -> end -> pass turn
  assert.equal(
    state.players[0].manaPool.R,
    0,
    'Unspent mana pool empties when turn ends'
  );
});

test('Bot AI pauses at combat_blockers when attacking so the human defender can choose blockers', () => {
  const forest = findCardByName('Forest')!;
  const dreadmaw = findCardByName('Colossal Dreadmaw')!; // 6/6 Trample
  const brontodon = findCardByName('Thrashing Brontodon')!; // 3/4

  let state = createInitialGameState(
    Array(20).fill(forest),
    Array(20).fill(forest),
    { startingPlayerId: 1, skipMulligan: true, mode: 'vs_ai' }
  );
  // Clear Bot's hand so it proceeds straight to combat
  state.players[1].hand = [];

  // Spawn an untapped 6/6 Colossal Dreadmaw for Bot (Player 1) without summoning sickness
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: dreadmaw,
    toZone: 'battlefield',
  });
  state.players[1].battlefield[0].summoningSick = false;

  // Spawn an untapped 3/4 Thrashing Brontodon for Human defender (Player 0)
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: brontodon,
    toZone: 'battlefield',
  });

  // Bot advances Main 1 -> combat_attackers, toggles attacker, advances -> combat_blockers
  const step1 = computeNextBotAction(state, 1);
  assert.equal(step1?.type, 'ADVANCE_PHASE');
  state = applyGameAction(state, step1!);
  assert.equal(state.phase, 'combat_attackers');

  const step2 = computeNextBotAction(state, 1);
  assert.equal(step2?.type, 'TOGGLE_ATTACKER');
  state = applyGameAction(state, step2!);

  const step3 = computeNextBotAction(state, 1);
  assert.equal(step3?.type, 'ADVANCE_PHASE');
  state = applyGameAction(state, step3!);
  assert.equal(state.phase, 'combat_blockers');

  // CRITICAL: Bot MUST yield (return null) in combat_blockers so the human defender can assign blockers!
  const botDuringHumanBlockStep = computeNextBotAction(state, 1);
  assert.equal(
    botDuringHumanBlockStep,
    null,
    'Bot AI must NOT skip the human defender Declare Blockers step'
  );
  assert.equal(state.players[0].life, 20, 'No combat damage dealt before human confirms blocks');

  // Human assigns Thrashing Brontodon (3/4) to block Colossal Dreadmaw (6/6 Trample)
  const humanBlocker = state.players[0].battlefield[0];
  const botAttacker = state.players[1].battlefield[0];
  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: humanBlocker.instanceId,
    attackerId: botAttacker.instanceId,
  });

  // Bot still waits while human reviews block assignment
  assert.equal(computeNextBotAction(state, 1), null);

  // Human confirms blocks -> 4 absorbed by Brontodon, 2 Trample damage reaches Player 0 (life 18 instead of 14!)
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'main2');
  assert.equal(state.players[0].life, 18);
});

test('Bounced permanents get a clean CR 400.7 new object identity, re-play cleanly onto the battlefield, and never destroy themselves on ETB', () => {
  const island = findCardByName('Island')!;
  const swamp = findCardByName('Swamp')!;
  const forest = findCardByName('Forest')!;
  const unsummon = findCardByName('Unsummon')!;
  const murder = findCardByName('Murder')!;
  const sailor = findCardByName('Spectral Sailor')!; // {U} 1/1 Flash, Flying, {3}{U}: Draw a card
  const chupacabra = findCardByName('Ravenous Chupacabra')!; // {2}{B}{B} 2/2 ETB destroy target creature an opponent controls
  const recSage = findCardByName('Reclamation Sage')!; // {2}{G} 2/1 ETB you may destroy target artifact or enchantment
  const warhammer = findCardByName('Loxodon Warhammer')!;

  let state = createInitialGameState(
    Array(20).fill(island),
    Array(20).fill(swamp),
    { startingPlayerId: 0, skipMulligan: true, mode: 'vs_ai', autoResolveStack: true }
  );
  state.players[0].hand = [];
  state.players[1].hand = [];

  for (const land of [island, island, island, swamp, swamp, swamp, swamp, forest]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: land,
      toZone: 'battlefield',
    });
  }
  for (const land of [swamp, swamp, swamp]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: land,
      toZone: 'battlefield',
    });
  }

  // 1. Cast Spectral Sailor, mark 0/1 damage / -1/-1 mods, then test CR 400.7 in a Murder -> Unsummon -> Flash re-cast chain!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: sailor,
    toZone: 'battlefield',
  });
  const initialSailor = state.players[0].battlefield.find(
    (c) => c.card.name === 'Spectral Sailor'
  )!;
  const oldSailorId = initialSailor.instanceId;

  // Give Player 0 Unsummon in hand, and AI (Player 1) casts Murder targeting Spectral Sailor!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: unsummon,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: murder,
    toZone: 'hand',
  });
  const aiMurder = state.players[1].hand[0];
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: aiMurder.instanceId,
    targetIds: [oldSailorId],
  });

  // Murder MUST pause on the stack because Player 0 can respond with Unsummon!
  assert.equal(state.stack.length, 1);
  assert.equal(state.stack[0].card.name, 'Murder');
  assert.ok(
    state.players[0].battlefield.some((c) => c.instanceId === oldSailorId),
    'Targeted creature remains on the battlefield while Murder is on the stack'
  );

  // Player 0 responds with Unsummon targeting Spectral Sailor!
  const unsummonInst = state.players[0].hand.find((c) => c.card.name === 'Unsummon')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: unsummonInst.instanceId,
    targetIds: [oldSailorId],
  });

  // Unsummon resolves FIRST (LIFO), bouncing Spectral Sailor to hand with a NEW instanceId!
  // AND because Spectral Sailor has Flash and Player 0 still has {U} open, priority pauses AGAIN before Murder resolves!
  const bouncedSailor = state.players[0].hand.find(
    (c) => c.card.name === 'Spectral Sailor'
  )!;
  assert.ok(bouncedSailor, 'Bounced Spectral Sailor is in Player 0 hand');
  assert.notEqual(
    bouncedSailor.instanceId,
    oldSailorId,
    'CR 400.7: Bounced card receives a fresh object instanceId'
  );
  assert.equal(
    state.stack.length,
    1,
    'Murder is still on the stack awaiting resolution'
  );

  // Player 0 immediately flashes the bounced Spectral Sailor BACK onto the battlefield BEFORE Murder resolves!
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: bouncedSailor.instanceId,
  });
  // Resolve remaining stack (Spectral Sailor resolves onto battlefield, then stale Murder fizzles!)
  state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });

  const replayedSailor = state.players[0].battlefield.find(
    (c) => c.card.name === 'Spectral Sailor'
  );
  assert.ok(
    replayedSailor,
    'Re-played bounced Spectral Sailor entered and stayed on the battlefield (stale Murder fizzled per CR 400.7!)'
  );
  assert.equal(
    state.players[0].graveyard.some((c) => c.card.name === 'Spectral Sailor'),
    false,
    'Re-played bounced creature must NOT go to the graveyard'
  );

  // 2. Bounced Ravenous Chupacabra & Reclamation Sage re-played onto an empty opponent board stay alive and never destroy friendly permanents!
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: warhammer,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: chupacabra,
    toZone: 'battlefield',
  });
  const chupaBoard = state.players[0].battlefield.find(
    (c) => c.card.name === 'Ravenous Chupacabra'
  )!;
  // Bounce Ravenous Chupacabra to hand and re-cast it when opponent controls 0 creatures!
  state = applyGameAction(state, {
    type: 'SANDBOX_MOVE_CARD',
    instanceId: chupaBoard.instanceId,
    toZone: 'hand',
  });
  const chupaHand = state.players[0].hand.find(
    (c) => c.card.name === 'Ravenous Chupacabra'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: chupaHand.instanceId,
  });
  assert.ok(
    state.players[0].battlefield.some((c) => c.card.name === 'Ravenous Chupacabra'),
    'Re-played Ravenous Chupacabra stays on the battlefield when opponent has 0 creatures'
  );

  // Cast Reclamation Sage when opponent has 0 artifacts/enchantments and Player 0 owns Loxodon Warhammer!
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: recSage,
    toZone: 'hand',
  });
  const sageHand = state.players[0].hand.find(
    (c) => c.card.name === 'Reclamation Sage'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: sageHand.instanceId,
  });
  assert.ok(
    state.players[0].battlefield.some((c) => c.card.name === 'Loxodon Warhammer'),
    'Optional ETB trigger (Reclamation Sage) must NOT destroy own Loxodon Warhammer'
  );
});

test('Official MTG Stack Chain Rulings: CR 605.3b mana tapping, CR 611.3b active effects until graveyard, CR 113.7a + CR 608.2h LKI, and visible AI Counterspell step', () => {
  const island = findCardByName('Island')!;
  const swamp = findCardByName('Swamp')!;
  const forest = findCardByName('Forest')!;
  const mountain = findCardByName('Mountain')!;
  const murder = findCardByName('Murder')!;
  const bolt = findCardByName('Lightning Bolt')!;
  const counterspell = findCardByName('Counterspell')!;
  const archdruid = findCardByName('Elvish Archdruid')!; // Other Elf creatures +1/+1; {T}: Add {G} for each Elf
  const llanowar = findCardByName('Llanowar Elves')!; // 1/1 Elf
  const bloodArtist = findCardByName('Blood Artist')!;
  const cutthroat = findCardByName('Vampire Cutthroat')!; // 1/1
  const warhammer = findCardByName('Loxodon Warhammer')!; // +3/+0, Trample, Lifelink

  // Custom Prodigal Sorcerer ("{T}: Prodigal Sorcerer deals 1 damage to any target.") to verify activated damage LKI!
  const prodigalSorcerer = {
    name: 'Prodigal Sorcerer',
    manaCost: '{2}{U}',
    manaValue: 3,
    colors: ['U'],
    colorIdentity: ['U'],
    type: 'Creature — Human Wizard',
    types: ['Creature'],
    subtypes: ['Human', 'Wizard'],
    text: '{T}: Prodigal Sorcerer deals 1 damage to any target.',
    power: '1',
    toughness: '1',
  };

  let state = createInitialGameState(
    Array(20).fill(island),
    Array(20).fill(swamp),
    { startingPlayerId: 0, skipMulligan: true, mode: 'vs_ai', autoResolveStack: true }
  );
  state.players[0].hand = [];
  state.players[1].hand = [];

  for (const card of [
    forest,
    mountain,
    island,
    island,
    island,
    archdruid,
    llanowar,
    bloodArtist,
    prodigalSorcerer,
    warhammer,
  ]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card,
      toZone: 'battlefield',
    });
  }
  state.players[0].battlefield.forEach((p) => {
    p.summoningSick = false;
  });

  // Equip Loxodon Warhammer onto Prodigal Sorcerer so it has granted Lifelink!
  const hammerInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Loxodon Warhammer'
  )!;
  const sorcInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Prodigal Sorcerer'
  )!;
  const equipAb = hammerInst.parsedAbilities.find((a) => a.kind === 'activated')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: hammerInst.instanceId,
    abilityId: equipAb.id,
    targetIds: [sorcInst.instanceId],
  });
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  assert.equal(hasKeyword(sorcInst, state, 'Lifelink'), true);

  // Give Player 1 swamps and Cutthroat + Murder
  for (const card of [swamp, swamp, swamp, swamp, swamp, swamp, cutthroat]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card,
      toZone: 'battlefield',
    });
  }

  // 1. CR 605.3b + CR 611.3b: AI casts Murder targeting Elvish Archdruid while Player 0 holds Lightning Bolt.
  //    - Murder pauses on the stack.
  //    - Llanowar Elves STILL gets +1/+1 (2/2) from Elvish Archdruid while Murder is on the stack!
  //    - Tapping Elvish Archdruid for {G}{G} mana does NOT prematurely resolve Murder (CR 605.3b)!
  //    - Casting Lightning Bolt on opponent's Cutthroat resolves ABOVE Murder, triggering Blood Artist while Archdruid is still alive!
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: bolt,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: murder,
    toZone: 'hand',
  });
  const archInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Elvish Archdruid'
  )!;
  const llanInst = state.players[0].battlefield.find(
    (c) => c.card.name === 'Llanowar Elves'
  )!;
  const aiMurder1 = state.players[1].hand[0];

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: aiMurder1.instanceId,
    targetIds: [archInst.instanceId],
  });
  assert.equal(state.stack.length, 1, 'Murder paused on stack');
  assert.equal(
    getEffectiveStats(llanInst, state).power,
    2,
    'CR 611.3b: Elvish Archdruid static +1/+1 remains active while Murder is on the stack'
  );

  // Tap Elvish Archdruid for {G}{G} mana in response to Murder!
  const archManaAb = archInst.parsedAbilities.find((a) => a.kind === 'mana')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: archInst.instanceId,
    abilityId: archManaAb.id,
  });
  assert.equal(
    state.players[0].manaPool.G,
    2,
    'Elvish Archdruid produced 2 green mana before dying'
  );
  assert.equal(
    state.stack.length,
    1,
    'CR 605.3b: Tapping for mana MUST NOT auto-resolve Murder on the stack!'
  );
  assert.ok(
    state.players[0].battlefield.some((c) => c.instanceId === archInst.instanceId),
    'Elvish Archdruid is still on the battlefield after tapping for mana'
  );

  // Chain Lightning Bolt targeting AI's Vampire Cutthroat above Murder!
  const boltHand = state.players[0].hand.find((c) => c.card.name === 'Lightning Bolt')!;
  const oppCutthroat = state.players[1].battlefield.find(
    (c) => c.card.name === 'Vampire Cutthroat'
  )!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: boltHand.instanceId,
    targetIds: [oppCutthroat.instanceId],
  });
  // Resolve all remaining chain items: Lightning Bolt kills Cutthroat (Blood Artist drains 1), then Murder kills Archdruid (Blood Artist drains 1)!
  state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Elvish Archdruid'),
    'Murder resolved last and put Elvish Archdruid into the graveyard'
  );
  assert.equal(
    getEffectiveStats(
      state.players[0].battlefield.find((c) => c.card.name === 'Llanowar Elves')!,
      state
    ).power,
    1,
    'Once Elvish Archdruid is in the graveyard, its static +1/+1 ceases'
  );
  assert.equal(state.players[0].life, 22, 'Blood Artist triggered twice (+2 life)');
  assert.equal(state.players[1].life, 18, 'Blood Artist drained opponent twice (-2 life)');

  // 2. CR 113.7a + CR 608.2h: Player 0 activates Prodigal Sorcerer (equipped with Loxodon Warhammer -> Lifelink!)
  //    with autoResolveStack: false (Full Control), then AI destroys Prodigal Sorcerer with Murder IN RESPONSE!
  //    Murder resolves FIRST (killing Prodigal Sorcerer to graveyard), and Prodigal Sorcerer's ability STILL resolves
  //    AND grants +1 life from Last Known Information Lifelink!
  state = applyGameAction(state, { type: 'TOGGLE_AUTO_RESOLVE' }); // Full Control ON
  const sorcNow = state.players[0].battlefield.find(
    (c) => c.card.name === 'Prodigal Sorcerer'
  )!;
  const pingAb = sorcNow.parsedAbilities.find((a) => a.kind === 'activated')!;
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: sorcNow.instanceId,
    abilityId: pingAb.id,
    targetIds: ['player_1'],
  });
  assert.equal(state.stack.length, 1);

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: murder,
    toZone: 'hand',
  });
  const aiMurder2 = state.players[1].hand[0];
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: aiMurder2.instanceId,
    targetIds: [sorcNow.instanceId],
  });
  assert.equal(state.stack.length, 2, 'Chain has [Ping, Murder]');

  const lifeBeforeMurder = state.players[0].life;
  const oppLifeBeforeMurder = state.players[1].life;

  // Step 1 (LIFO): Resolve Murder FIRST -> Prodigal Sorcerer dies (Blood Artist +1/-1), Warhammer detaches!
  state = applyGameAction(state, { type: 'RESOLVE_TOP_STACK' });
  // Also resolve Blood Artist's ON_ANY_CREATURE_DIES trigger that went on top of Ping!
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Prodigal Sorcerer'),
    'Prodigal Sorcerer is already in the graveyard before its ability resolves'
  );
  state = applyGameAction(state, { type: 'RESOLVE_ALL_STACK' });

  // Blood Artist (+1/-1) PLUS Prodigal Sorcerer's orphaned ability (1 dmg to opponent + 1 Lifelink from LKI!)
  assert.equal(
    state.players[1].life,
    oppLifeBeforeMurder - 2,
    'CR 113.7a: Destroyed monster ability on stack STILL resolved for 1 damage (+1 Blood Artist drain)'
  );
  assert.equal(
    state.players[0].life,
    lifeBeforeMurder + 2,
    'CR 608.2h: Destroyed monster ability used Last Known Information (equipped Lifelink) to gain +1 life (+1 Blood Artist)'
  );

  // 3. Visible AI Counterspell step: when AI casts Counterspell on Human's spell, Counterspell stays visibly on the stack for 1 beat before resolving!
  state = applyGameAction(state, { type: 'TOGGLE_AUTO_RESOLVE' }); // Back to normal autoResolveStack: true
  for (const c of [island, island]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: c,
      toZone: 'battlefield',
    });
  }
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: counterspell,
    toZone: 'hand',
  });
  const deadArch = state.players[0].graveyard.find(
    (c) => c.card.name === 'Elvish Archdruid'
  )!;
  state = applyGameAction(state, {
    type: 'SANDBOX_MOVE_CARD',
    instanceId: deadArch.instanceId,
    toZone: 'hand',
  });
  // Tap out Player 0's remaining lands except {1}{G}{G} to cast Elvish Archdruid
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state.players[0].hand = [
    state.players[0].hand.find((c) => c.card.name === 'Elvish Archdruid')!,
  ];

  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: state.players[0].hand[0].instanceId,
  });
  assert.equal(state.stack.length, 1, 'Spell pauses for AI Counterspell');

  const botCounterAct = computeNextBotAction(state, 1);
  assert.equal(botCounterAct?.type, 'CAST_SPELL');
  state = applyGameAction(state, botCounterAct!);

  // CRITICAL: Counterspell must remain visibly on top of the stack ([Elvish Archdruid, Counterspell]) instead of 0ms invisible drain!
  assert.equal(
    state.stack.length,
    2,
    'AI Counterspell stays visibly on the stack chain before resolving'
  );
  assert.equal(state.stack[1].card.name, 'Counterspell');

  // Next AI step resolves Counterspell -> counters Elvish Archdruid!
  const botResolveAct = computeNextBotAction(state, 1);
  assert.equal(botResolveAct?.type, 'RESOLVE_TOP_STACK');
  state = applyGameAction(state, botResolveAct!);
  assert.equal(state.stack.length, 0);
  assert.match(state.log[0].message, /Counterspell counters Elvish Archdruid/i);
});

test('Official MTG Instant timing & priority windows: Untap (CR 502.4), Begin Combat (CR 507.2), Declare Blockers + CR 509.1h, First Strike & Post-Combat Damage (CR 510.3/510.4), and End Step (CR 513.1)', () => {
  const mountain = findCardByName('Mountain')!;
  const island = findCardByName('Island')!;
  const plains = findCardByName('Plains')!;
  const bolt = findCardByName('Lightning Bolt')!;
  const burst = findCardByName('Burst Lightning')!;
  const unsummon = findCardByName('Unsummon')!;
  const opt = findCardByName('Opt')!;
  const sailor = findCardByName('Spectral Sailor')!;
  const brontodon = findCardByName('Thrashing Brontodon')!;

  const firstStriker: AtomicCard = {
    name: 'Boros Swiftbladeanguard',
    manaCost: '{1}{W}',
    type: 'Creature — Human Soldier',
    types: ['Creature'],
    subtypes: ['Human', 'Soldier'],
    keywords: ['First strike'],
    text: 'First strike',
    power: '2',
    toughness: '2',
  };

  const verdict: AtomicCard = {
    name: 'Celestial Verdict',
    manaCost: '{1}{W}',
    type: 'Instant',
    types: ['Instant'],
    subtypes: [],
    text: 'Destroy target attacking or blocking creature.',
  };

  // Start VS AI match (Player 0 = Human, Player 1 = AI)
  let state = createInitialGameState(
    Array(40).fill(mountain),
    Array(40).fill(mountain),
    { startingPlayerId: 0, skipMulligan: true, mode: 'vs_ai', autoResolveStack: true }
  );
  state.players[0].hand = [];
  state.players[1].hand = [];

  // 1. CR 502.4: No player receives priority during Untap step — Instants cannot be cast in 'untap'
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: mountain,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: bolt,
    toZone: 'hand',
  });
  state.phase = 'untap';
  const handBolt = state.players[0].hand[0];
  assert.equal(
    canPlayCard(state, 0, handBolt).playable,
    false,
    'CR 502.4: Instants cannot be cast during the Untap step'
  );

  // 2. Explicit Phase Stop on Upkeep (CR 503.1): TOGGLE_PHASE_STOP pauses in Upkeep even with basic hand
  state = applyGameAction(state, { type: 'TOGGLE_PHASE_STOP', phase: 'upkeep' });
  assert.ok(state.stopPhases?.includes('upkeep'), 'Upkeep phase stop toggled ON');
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'upkeep', 'Engine paused in Upkeep due to explicit phase stop');
  assert.equal(
    canPlayCard(state, 0, state.players[0].hand[0]).playable,
    true,
    'CR 503.1: Instants CAN be cast during Upkeep priority'
  );
  // Untoggle upkeep stop and advance through Draw -> Main 1 -> pass turn to AI (Player 1)
  state = applyGameAction(state, { type: 'TOGGLE_PHASE_STOP', phase: 'upkeep' });
  state.players[0].hand = [];
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // upkeep -> draw -> main1
  assert.equal(state.phase, 'main1');
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // main1 -> combat_attackers (empty board -> main2)
  assert.equal(state.phase, 'main2');
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // main2 -> AI turn (activePlayerId = 1)
  assert.equal(state.activePlayerId, 1);
  assert.equal(state.phase, 'main1');

  // 3. CR 507.2 (Beginning of Combat Priority):
  // Give AI a ready 3/4 Thrashing Brontodon, and give Human an untapped Island + Unsummon + Spectral Sailor
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: brontodon,
    toZone: 'battlefield',
  });
  const aiBrontodonId = state.players[1].battlefield.find(
    (c) => c.card.name === 'Thrashing Brontodon'
  )!.instanceId;
  // Clear summoning sickness on AI Brontodon
  state.players[1].battlefield.find((c) => c.instanceId === aiBrontodonId)!.summoningSick = false;

  for (const c of [island, island, mountain, plains, plains]) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: c,
      toZone: 'battlefield',
    });
  }
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: sailor,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: unsummon,
    toZone: 'hand',
  });

  // AI advances from Main 1 -> enters combat_attackers with 0 attackers declared yet
  state.players[1].hand = [];
  const aiToCombat = computeNextBotAction(state, 1);
  assert.equal(aiToCombat?.type, 'ADVANCE_PHASE');
  state = applyGameAction(state, aiToCombat!);
  assert.equal(state.phase, 'combat_attackers');
  assert.equal(state.combat.attackers.length, 0);

  // Because Human has instant-speed plays, Bot MUST yield at Beginning of Combat (CR 507.2)!
  assert.equal(
    computeNextBotAction(state, 1),
    null,
    'CR 507.2: Bot yields at Beginning of Combat before declaring attackers so Human can cast Instants/Flash'
  );

  // Human passes Beginning of Combat priority -> Bot now declares Thrashing Brontodon as attacker!
  state = applyGameAction(state, { type: 'PASS_PRIORITY' });
  assert.equal(state.combatBeginPriorityPassed, true);
  let safety = 0;
  while (state.phase === 'combat_attackers' && safety++ < 6) {
    const act = computeNextBotAction(state, 1);
    assert.ok(act, 'Bot takes attacker declaration action after Human passes priority');
    state = applyGameAction(state, act);
  }
  assert.equal(state.phase, 'combat_blockers', 'Advanced to Declare Blockers step');
  assert.equal(state.combat.attackers.length, 1);

  // 4. CR 509.1 / CR 509.1h / CR 509.2 (Instants DURING & AFTER Declaring Blockers + Blocked Persistence):
  // During Declare Blockers (!blockersDeclaredPaused), Human flashes in Spectral Sailor BEFORE confirming blocks!
  const sailorInHand = state.players[0].hand.find((c) => c.card.name === 'Spectral Sailor')!;
  assert.equal(canPlayCard(state, 0, sailorInHand).playable, true, 'Flash creature playable during Declare Blockers');
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: sailorInHand.instanceId,
  });
  const sailorOnBoard = state.players[0].battlefield.find((c) => c.card.name === 'Spectral Sailor')!;
  assert.ok(sailorOnBoard, 'Flashed-in Spectral Sailor resolved onto battlefield during Declare Blockers');

  // Human assigns newly flashed-in Spectral Sailor to block AI's 3/4 Thrashing Brontodon!
  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: sailorOnBoard.instanceId,
    attackerId: aiBrontodonId,
  });
  assert.deepEqual(state.combat.blockers[aiBrontodonId], [sailorOnBoard.instanceId]);

  // Human clicks Confirm Blocks (ADVANCE_PHASE) while still holding Unsummon + untapped Island:
  // Engine MUST pause in combat_blockers with blockersDeclaredPaused === true (CR 509.2)!
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(
    state.phase,
    'combat_blockers',
    'CR 509.2: Engine pauses in combat_blockers after blockers are confirmed because Human holds Unsummon'
  );
  assert.equal(state.blockersDeclaredPaused, true);
  assert.ok(
    state.combat.blockedAttackerIds?.includes(aiBrontodonId),
    'CR 509.1h: Attacker is locked in as blocked'
  );

  // Human casts Unsummon on their own blocking Spectral Sailor!
  const unsummonInHand = state.players[0].hand.find((c) => c.card.name === 'Unsummon')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: unsummonInHand.instanceId,
    targetIds: [sailorOnBoard.instanceId],
  });
  assert.ok(
    state.players[0].hand.some((c) => c.card.name === 'Spectral Sailor'),
    'Spectral Sailor bounced safely back to Human hand'
  );

  // Now resolve combat damage: per CR 509.1h, non-Trample Thrashing Brontodon remains blocked and deals 0 damage to Human!
  const humanLifeBefore = state.players[0].life;
  state.players[0].hand = []; // Clear hand so combat finishes cleanly to Main 2
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(
    state.players[0].life,
    humanLifeBefore,
    'CR 509.1h: Blocked non-Trample attacker whose blocker was bounced deals 0 combat damage to defending player!'
  );
  assert.equal(state.phase, 'main2');

  // 5. CR 513.1 (Opponent End Step Priority):
  // Give Human Opt + untapped Island before AI advances from Main 2 -> End Step
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: opt,
    toZone: 'hand',
  });
  const aiMain2Next = computeNextBotAction(state, 1);
  assert.equal(aiMain2Next?.type, 'ADVANCE_PHASE');
  state = applyGameAction(state, aiMain2Next!);
  assert.equal(
    state.phase,
    'end',
    'CR 513.1: Engine pauses in Opponent End Step when Human holds an Instant'
  );
  assert.equal(
    computeNextBotAction(state, 1),
    null,
    'CR 513.1: Bot yields during End Step while Human holds Opt'
  );
  // Human casts Opt on Opponent's End Step!
  const optInHand = state.players[0].hand.find((c) => c.card.name === 'Opt')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: optInHand.instanceId,
  });
  if (state.pendingChoice?.kind === 'scry') {
    state = applyGameAction(state, {
      type: 'RESOLVE_PENDING_CHOICE',
      keepOnTopIds: state.pendingChoice.cardIds,
      bottomIds: [],
    });
  }
  // Clear Human hand and finish AI End Step -> Human Turn 3 Main 1
  state.players[0].hand = [];
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.activePlayerId, 0);
  assert.equal(state.phase, 'main1');

  // 6. CR 510.4 (First Strike Damage Priority) & CR 510.3 / CR 511.2 (After Combat Damage Priority):
  // Human controls 2/2 First Striker; AI controls untapped 3/4 Thrashing Brontodon.
  // Human holds Burst Lightning (2 dmg) AND Celestial Verdict ("Destroy target attacking or blocking creature").
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 0 });
  state = applyGameAction(state, { type: 'SANDBOX_UNTAP_ALL', playerId: 1 });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: firstStriker,
    toZone: 'battlefield',
  });
  const fsInstance = state.players[0].battlefield.find(
    (c) => c.card.name === 'Boros Swiftbladeanguard'
  )!;
  fsInstance.summoningSick = false;

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: burst,
    toZone: 'hand',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: verdict,
    toZone: 'hand',
  });

  // Switch to tabletop_2p briefly for deterministic blocker assignment without AI randomness
  state.mode = 'tabletop_2p';
  state.players[1].isAi = false;

  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // main1 -> combat_attackers
  assert.equal(state.phase, 'combat_attackers');
  state = applyGameAction(state, {
    type: 'TOGGLE_ATTACKER',
    instanceId: fsInstance.instanceId,
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // declare attackers -> combat_blockers
  assert.equal(state.phase, 'combat_blockers');

  // Player 1 blocks 2/2 First Striker with 3/4 Thrashing Brontodon
  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: aiBrontodonId,
    attackerId: fsInstance.instanceId,
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // confirm blocks -> pauses at blockersDeclaredPaused
  assert.equal(state.phase, 'combat_blockers');
  assert.equal(state.blockersDeclaredPaused, true);

  // Advance into Combat Damage -> First Strike tier runs FIRST and pauses at 'first_strike_done' (CR 510.4)!
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'combat_damage');
  assert.equal(
    state.combat.damageStepStage,
    'first_strike_done',
    'CR 510.4: Pauses between First Strike damage and Normal Combat Damage when player holds an Instant!'
  );
  const brontodonAfterFS = state.players[1].battlefield.find(
    (c) => c.instanceId === aiBrontodonId
  )!;
  assert.equal(
    brontodonAfterFS.damageMarked,
    2,
    '3/4 Brontodon has 2 First Strike damage marked on it before Normal Damage'
  );
  assert.ok(
    state.players[0].battlefield.some((c) => c.instanceId === fsInstance.instanceId),
    '2/2 First Striker has NOT taken normal damage yet!'
  );

  // Spawn a non-combat bystander creature on Player 1's board to prove Celestial Verdict strictly filters combat creatures
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: sailor,
    toZone: 'battlefield',
  });
  const bystanderSailorId = state.players[1].battlefield.find(
    (c) => c.card.name === 'Spectral Sailor'
  )!.instanceId;

  // Advance to Normal Combat Damage -> Brontodon deals 3 normal damage (killing 2/2 First Striker),
  // AND engine pauses at 'normal_done' ("after combat damage", CR 510.3 / CR 511.2) BEFORE Main 2!
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(
    state.phase,
    'combat_damage',
    'CR 510.3 / CR 511.2: Pauses AFTER combat damage before Main 2 when player holds an Instant!'
  );
  assert.equal(state.combat.damageStepStage, 'normal_done');
  assert.ok(
    state.players[0].graveyard.some((c) => c.card.name === 'Boros Swiftbladeanguard'),
    '2/2 First Striker died in normal combat damage'
  );

  // Verify surviving 3/4 Brontodon is STILL considered a blocking creature during post-combat-damage priority (CR 509.1g / CR 511.2),
  // while non-combat Spectral Sailor is NOT a legal target!
  const verdictInst = state.players[0].hand.find((c) => c.card.name === 'Celestial Verdict')!;
  const verdictTargetReq = verdictInst.parsedAbilities.find(
    (a) => a.targets && a.targets.length > 0
  )!.targets![0];
  const validVerdictTargets = getValidTargets(state, 0, verdictTargetReq);
  assert.ok(
    validVerdictTargets.includes(aiBrontodonId),
    'CR 509.1g & CR 511.2: Surviving blocker is STILL a legal "attacking or blocking creature" target after combat damage!'
  );
  assert.equal(
    validVerdictTargets.includes(bystanderSailorId),
    false,
    'Non-combat bystander creature is NOT a legal "attacking or blocking creature" target'
  );

  // Cast Burst Lightning (2 damage) AFTER combat damage to finish off 3/4 Brontodon (2 combat dmg + 2 spell dmg = 4 lethal)!
  const burstCard = state.players[0].hand.find((c) => c.card.name === 'Burst Lightning')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: burstCard.instanceId,
    targetIds: [aiBrontodonId],
  });
  assert.ok(
    state.players[1].graveyard.some((c) => c.card.name === 'Thrashing Brontodon'),
    'Burst Lightning cast AFTER combat damage finished off the 3/4 Brontodon (2 combat + 2 burn = 4) before Main 2!'
  );

  // Advance out of combat_damage -> enters Main 2 and clears combat tracking!
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  assert.equal(state.phase, 'main2');
  assert.equal(state.combat.attackers.length, 0);
  assert.equal(state.combat.damageStepStage, 'none');
});





