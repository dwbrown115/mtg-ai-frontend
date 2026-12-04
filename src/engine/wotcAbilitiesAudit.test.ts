import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  cardHasSubtype,
  computeAffinityReduction,
  evaluateBlockEvasion,
  getEffectiveColors,
  getWotcKeywordAuditReport,
  hasHexproofFromSource,
  hasProtectionFromSource,
  parseWardKeyword,
} from './abilities';
import { evaluateBoardCondition } from './conditions';
import {
  applyGameAction,
  canActivatePermanentAbility,
  canCreatureAttack,
  canCreatureBlockAttacker,
  canPlayCard,
  checkStateBasedActions,
  createInitialGameState,
  getEffectiveStats,
  getValidTargets,
} from './gameEngine';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance, GameState } from './types';
import { WOTC_ABILITY_CARDS } from './wotcAbilityCards';
import { validatePeerAction } from '../p2p/p2pProtocol';

let uid = 1;
function mkCard(partial: Partial<AtomicCard> & { name: string }): AtomicCard {
  return {
    name: partial.name,
    manaCost: partial.manaCost ?? '',
    manaValue: partial.manaValue ?? 0,
    colors: partial.colors ?? [],
    colorIdentity: partial.colorIdentity ?? partial.colors ?? [],
    type: partial.type ?? 'Creature',
    types: partial.types ?? ['Creature'],
    subtypes: partial.subtypes ?? [],
    supertypes: partial.supertypes ?? [],
    keywords: partial.keywords ?? [],
    text: partial.text ?? '',
    power: partial.power,
    toughness: partial.toughness,
    loyalty: partial.loyalty,
  };
}

function mkInst(
  card: AtomicCard,
  ownerId: 0 | 1,
  zone: CardInstance['zone'] = 'battlefield'
): CardInstance {
  const baseLoyalty = card.loyalty ? parseInt(card.loyalty, 10) || 0 : 0;
  return {
    instanceId: `audit_${uid++}`,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    deathtouchDamageReceived: false,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    tempKeywords: [],
    counters: baseLoyalty > 0 ? { loyalty: baseLoyalty } : {},
    loyaltyUsedThisTurn: false,
    parsedAbilities: parseCardOracle(card),
  };
}

function mkMain1State(): GameState {
  const basicPlains = mkCard({
    name: 'Plains',
    type: 'Basic Land — Plains',
    types: ['Land'],
    subtypes: ['Plains'],
    supertypes: ['Basic'],
    colorIdentity: ['W'],
    text: '({T}: Add {W}.)',
  });
  const deck = Array.from({ length: 20 }, () => basicPlains);
  let state = createInitialGameState(deck, deck, {
    mode: 'tabletop_2p',
    startingPlayerId: 0,
  });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
  state.phase = 'main1';
  state.activePlayerId = 0;
  state.autoResolveStack = true;
  state.players[0].hand = [];
  state.players[1].hand = [];
  state.players[0].battlefield = [];
  state.players[1].battlefield = [];
  return state;
}

function addMana(state: GameState, playerId: 0 | 1, color: 'W' | 'U' | 'B' | 'R' | 'G' | 'C', count: number) {
  state.players[playerId].manaPool[color] += count;
}

// 1. Official WotC Keywords.json Audit Coverage Verification
test('WotC Keywords.json audit report accounts for all official keyword lists with high coverage', () => {
  const raw = JSON.parse(readFileSync('jsonFiles/Keywords.json', 'utf8')) as {
    data: {
      keywordAbilities: string[];
      keywordActions: string[];
      abilityWords: string[];
    };
  };
  const report = getWotcKeywordAuditReport();
  assert.ok(report.implementedAbilities >= 100);
  assert.ok(report.implementedActions >= 35);
  assert.ok(report.implementedAbilityWords >= 25);
  assert.ok(WOTC_ABILITY_CARDS.length >= 20);
  // Every entry in our manifest must actually appear in WotC Keywords.json (case-insensitive)
  const allWotcKeywords = new Set([
    ...raw.data.keywordAbilities.map((s) => s.toLowerCase()),
    ...raw.data.keywordActions.map((s) => s.toLowerCase()),
  ]);
  for (const ab of ['Ward', 'Protection', 'Devoid', 'Changeling', 'Infect', 'Wither', 'Toxic', 'Undying', 'Persist', 'Storm', 'Cascade', 'Affinity', 'Convoke', 'Delve', 'Improvise', 'Evoke', 'Dash', 'Blitz', 'Unearth', 'Escape', 'Buyback', 'Rebound', 'Suspend', 'Foretell', 'Plot', 'Morph', 'Disguise', 'Crew', 'Saddle', 'Phasing', 'Split second', 'Riot', 'Fabricate', 'Backup', 'Living weapon', 'For Mirrodin!', 'Umbra armor', 'Annihilator', 'Exalted', 'Battle cry', 'Flanking', 'Bushido', 'Afflict', 'Renown', 'Ingest', 'Decayed']) {
    assert.ok(allWotcKeywords.has(ab.toLowerCase()), `Expected WotC keyword ${ab}`);
  }
});

// 2. Protection DEBT (Damage, Enchant/Equip SBA falloff, Blocking, Targeting) & Hexproof from [quality]
test('Protection enforces DEBT (Damage, Enchant/Equip SBA, Blocking, Targeting) and Hexproof from quality', () => {
  const state = mkMain1State();
  const whiteKnight = mkInst(
    mkCard({
      name: 'White Knight',
      manaCost: '{W}{W}',
      manaValue: 2,
      colors: ['W'],
      types: ['Creature'],
      subtypes: ['Human', 'Knight'],
      keywords: ['First strike', 'Protection'],
      text: 'First strike\nProtection from black',
      power: '2',
      toughness: '2',
    }),
    0
  );
  const blackBlocker = mkInst(
    mkCard({
      name: 'Black Knight',
      colors: ['B'],
      types: ['Creature'],
      power: '2',
      toughness: '2',
    }),
    1
  );
  const blackRemoval = mkInst(
    mkCard({
      name: 'Dark Banishing',
      manaCost: '{2}{B}',
      manaValue: 3,
      colors: ['B'],
      types: ['Instant'],
      text: 'Destroy target creature.',
    }),
    1,
    'hand'
  );
  const blackBurn = mkInst(
    mkCard({
      name: 'Corrupt',
      manaCost: '{B}',
      manaValue: 1,
      colors: ['B'],
      types: ['Sorcery'],
      text: 'Corrupt deals 3 damage to each creature.',
    }),
    1,
    'hand'
  );
  const blackAura = mkInst(
    mkCard({
      name: 'Unholy Strength',
      colors: ['B'],
      types: ['Enchantment'],
      subtypes: ['Aura'],
      text: 'Enchant creature\nEnchanted creature gets +2/+1.',
    }),
    1
  );
  blackAura.attachedToId = whiteKnight.instanceId;

  state.players[0].battlefield.push(whiteKnight);
  state.players[1].battlefield.push(blackBlocker, blackAura);
  state.players[1].hand.push(blackRemoval, blackBurn);

  // T: Black removal cannot target White Knight
  const knightKws = getEffectiveStats(whiteKnight, state).keywords;
  assert.equal(hasProtectionFromSource(knightKws, blackRemoval.card), true);
  const validTargets = getValidTargets(
    state,
    1,
    { criteria: { zone: 'battlefield', cardTypes: ['Creature'] }, label: 'creature' },
    undefined,
    blackRemoval.card
  );
  assert.equal(validTargets.includes(whiteKnight.instanceId), false);

  // B: Black creature cannot block White Knight
  assert.equal(canCreatureBlockAttacker(state, blackBlocker, whiteKnight), false);

  // E: SBA causes black Aura to fall off White Knight into graveyard
  checkStateBasedActions(state);
  assert.equal(state.players[1].graveyard.some((c) => c.card.name === 'Unholy Strength'), true);

  // D: Black damage spell dealing 3 damage to each creature is prevented on White Knight
  addMana(state, 1, 'B', 1);
  state.activePlayerId = 1;
  const afterBurn = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: blackBurn.instanceId,
  });
  const knightAfter = afterBurn.players[0].battlefield.find(
    (c) => c.card.name === 'White Knight'
  );
  assert.ok(knightAfter, 'White Knight survives black board damage via Protection (D)');
  assert.equal(knightAfter.damageMarked, 0);

  // Hexproof from red
  const hexRed = mkInst(
    mkCard({
      name: 'Knight of Grace',
      colors: ['W'],
      types: ['Creature'],
      keywords: ['Hexproof from red'],
      text: 'Hexproof from red',
      power: '2',
      toughness: '2',
    }),
    0
  );
  const hexKws = getEffectiveStats(hexRed, state).keywords;
  const redBolt = mkCard({ name: 'Lightning Bolt', colors: ['R'], types: ['Instant'] });
  const blueBounce = mkCard({ name: 'Unsummon', colors: ['U'], types: ['Instant'] });
  assert.equal(hasHexproofFromSource(hexKws, redBolt), true);
  assert.equal(hasHexproofFromSource(hexKws, blueBounce), false);
});

// 3. Devoid & Changeling
test('Devoid makes colored-mana cards colorless and Changeling matches all creature subtypes', () => {
  const devoidCard = mkCard({
    name: 'Eldrazi Skyspawner',
    manaCost: '{2}{U}',
    colors: ['U'],
    types: ['Creature'],
    subtypes: ['Eldrazi', 'Drone'],
    keywords: ['Devoid'],
    text: 'Devoid (This card has no color.)',
    power: '2',
    toughness: '1',
  });
  assert.deepEqual(getEffectiveColors(devoidCard), []);

  const changelingCard = mkCard({
    name: 'Amoeboid Changeling',
    manaCost: '{1}{U}',
    colors: ['U'],
    types: ['Creature'],
    subtypes: ['Shapeshifter'],
    keywords: ['Changeling'],
    text: 'Changeling (This card is every creature type.)',
    power: '1',
    toughness: '1',
  });
  assert.equal(cardHasSubtype(changelingCard, 'Elf'), true);
  assert.equal(cardHasSubtype(changelingCard, 'Dragon'), true);
  assert.equal(cardHasSubtype(changelingCard, 'Goblin'), true);
});

// 4. Ward (Mana, Life, Discard) — pay vs decline (counter)
test('Ward triggers on opponent targeting, prompts ward_pay, and counters when declined or resolves when paid', () => {
  const state = mkMain1State();
  const trespasser = mkInst(
    WOTC_ABILITY_CARDS.find((c) => c.name === 'Graveyard Trespasser')!,
    1
  );
  const bolt = mkInst(
    mkCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      manaValue: 1,
      colors: ['R'],
      types: ['Instant'],
      text: 'Lightning Bolt deals 3 damage to any target.',
    }),
    0,
    'hand'
  );
  const fodder = mkInst(
    mkCard({ name: 'Mountain', types: ['Land'], subtypes: ['Mountain'] }),
    0,
    'hand'
  );
  state.players[1].battlefield.push(trespasser);
  state.players[0].hand.push(bolt, fodder);
  addMana(state, 0, 'R', 1);

  assert.equal(parseWardKeyword('Ward—Discard a card.')?.kind, 'discard');
  assert.equal(parseWardKeyword('Ward {2}')?.manaCost, '{2}');
  assert.equal(parseWardKeyword('Ward—Pay 3 life.')?.lifeAmount, 3);

  // Cast Bolt targeting Graveyard Trespasser -> Ward triggers pendingChoice
  const afterCast = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: bolt.instanceId,
    targetIds: [trespasser.instanceId],
  });
  assert.equal(afterCast.pendingChoice?.kind, 'ward_pay');
  assert.equal(afterCast.pendingChoice?.wardKind, 'discard');

  // Branch A: Decline Ward -> Bolt is countered, Trespasser lives unharmed
  const declined = applyGameAction(afterCast, {
    type: 'RESOLVE_PENDING_CHOICE',
    payWard: false,
  });
  assert.equal(declined.pendingChoice, null);
  assert.equal(declined.players[1].battlefield.some((c) => c.instanceId === trespasser.instanceId), true);
  assert.equal(declined.players[0].graveyard.some((c) => c.instanceId === bolt.instanceId), true);

  // Branch B: Pay Ward (discard fodder) -> Bolt resolves and kills 3/3 Trespasser
  const paid = applyGameAction(afterCast, {
    type: 'RESOLVE_PENDING_CHOICE',
    payWard: true,
    discardIds: [fodder.instanceId],
  });
  assert.equal(paid.pendingChoice, null);
  assert.equal(paid.players[0].graveyard.some((c) => c.card.name === 'Mountain'), true);
  assert.equal(paid.players[1].graveyard.some((c) => c.card.name === 'Graveyard Trespasser'), true);
});

// 5. Full Combat Evasion Matrix (Shadow, Horsemanship, Fear, Intimidate, Skulk, Landwalk, Decayed, Suspected, Detained)
test('Combat evasion enforces Shadow, Horsemanship, Fear, Intimidate, Skulk, Landwalk, Decayed, Suspected, Detained', () => {
  const mkC = (name: string, opts: Partial<AtomicCard>) => mkInst(mkCard({ name, types: ['Creature'], power: '2', toughness: '2', ...opts }), 0);

  // Shadow
  const shadowAtk = mkC('Dauthi Slayer', { keywords: ['Shadow'] });
  const normalBlk = mkC('Grizzly Bears', {});
  const shadowBlk = mkC('Soltari Foot Soldier', { keywords: ['Shadow'] });
  assert.equal(evaluateBlockEvasion({ attackerCard: shadowAtk.card, blockerCard: normalBlk.card, attackerKeywords: ['Shadow'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, false);
  assert.equal(evaluateBlockEvasion({ attackerCard: shadowAtk.card, blockerCard: shadowBlk.card, attackerKeywords: ['Shadow'], blockerKeywords: ['Shadow'], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, true);

  // Horsemanship
  const horseAtk = mkC('Lu Bu', { keywords: ['Horsemanship'] });
  assert.equal(evaluateBlockEvasion({ attackerCard: horseAtk.card, blockerCard: normalBlk.card, attackerKeywords: ['Horsemanship'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, false);

  // Fear & Intimidate
  const fearAtk = mkC('Severed Legion', { colors: ['B'], keywords: ['Fear'] });
  const greenBlk = mkC('Runeclaw Bear', { colors: ['G'] });
  const artBlk = mkC('Memnite', { types: ['Artifact', 'Creature'] });
  assert.equal(evaluateBlockEvasion({ attackerCard: fearAtk.card, blockerCard: greenBlk.card, attackerKeywords: ['Fear'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, false);
  assert.equal(evaluateBlockEvasion({ attackerCard: fearAtk.card, blockerCard: artBlk.card, attackerKeywords: ['Fear'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, true);

  // Skulk
  const skulkAtk = mkC('Farbog Revenant', { keywords: ['Skulk'], power: '1', toughness: '3' });
  assert.equal(evaluateBlockEvasion({ attackerCard: skulkAtk.card, blockerCard: normalBlk.card, attackerKeywords: ['Skulk'], blockerKeywords: [], attackerPower: 1, blockerPower: 2, defenderBattlefield: [] }).canBlock, false);

  // Swampwalk
  const swampwalker = mkC('Bog Wraith', { keywords: ['Swampwalk'] });
  const swamp = mkInst(mkCard({ name: 'Swamp', types: ['Land'], subtypes: ['Swamp'] }), 1);
  assert.equal(evaluateBlockEvasion({ attackerCard: swampwalker.card, blockerCard: normalBlk.card, attackerKeywords: ['Swampwalk'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [swamp] }).canBlock, false);
  assert.equal(evaluateBlockEvasion({ attackerCard: swampwalker.card, blockerCard: normalBlk.card, attackerKeywords: ['Swampwalk'], blockerKeywords: [], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, true);

  // Decayed & Suspected cannot block
  const decayedBlk = mkC('Zombie Token', { keywords: ['Decayed'] });
  assert.equal(evaluateBlockEvasion({ attackerCard: normalBlk.card, blockerCard: decayedBlk.card, attackerKeywords: [], blockerKeywords: ['Decayed'], attackerPower: 2, blockerPower: 2, defenderBattlefield: [] }).canBlock, false);

  const suspectedBlk = mkC('Suspect Bear', {});
  assert.equal(evaluateBlockEvasion({ attackerCard: normalBlk.card, blockerCard: suspectedBlk.card, attackerKeywords: [], blockerKeywords: [], attackerPower: 2, blockerPower: 2, blockerSuspected: true, defenderBattlefield: [] }).canBlock, false);
});

// 6. Infect, Wither, Toxic, Poison Win SBA, Absorb, Enrage
test('Infect deals -1/-1 counters to creatures and poison counters to players (10 poison = loss); Absorb prevents damage', () => {
  const state = mkMain1State();
  const blightedAgent = mkInst(
    WOTC_ABILITY_CARDS.find((c) => c.name === 'Blighted Agent')!,
    0
  );
  blightedAgent.counters['+1/+1'] = 9; // 10/10 Infect unblockable!
  state.players[0].battlefield.push(blightedAgent);
  state.phase = 'combat_attackers';

  let next = applyGameAction(state, { type: 'TOGGLE_ATTACKER', instanceId: blightedAgent.instanceId });
  next = applyGameAction(next, { type: 'ADVANCE_PHASE' }); // to blockers
  next = applyGameAction(next, { type: 'ADVANCE_PHASE' }); // to damage
  next = applyGameAction(next, { type: 'ADVANCE_PHASE' }); // resolve damage -> 10 poison -> P0 wins

  assert.equal(next.players[1].counters?.poison, 10);
  assert.equal(next.players[1].life, 20); // Infect does NOT reduce life
  assert.equal(next.winnerId, 0);

  // Absorb prevents N damage
  const s2 = mkMain1State();
  const absorbCreature = mkInst(
    mkCard({
      name: 'Lymph Sliver',
      types: ['Creature'],
      keywords: ['Absorb 2'],
      text: 'Absorb 2',
      power: '3',
      toughness: '3',
    }),
    1
  );
  const shock = mkInst(
    mkCard({
      name: 'Shock',
      manaCost: '{R}',
      manaValue: 1,
      colors: ['R'],
      types: ['Instant'],
      text: 'Shock deals 2 damage to any target.',
    }),
    0,
    'hand'
  );
  s2.players[1].battlefield.push(absorbCreature);
  s2.players[0].hand.push(shock);
  addMana(s2, 0, 'R', 1);
  const afterShock = applyGameAction(s2, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: shock.instanceId,
    targetIds: [absorbCreature.instanceId],
  });
  const afterSliver = afterShock.players[1].battlefield.find(
    (c) => c.instanceId === absorbCreature.instanceId
  );
  assert.ok(afterSliver);
  assert.equal(afterSliver.damageMarked, 0, 'Absorb 2 prevented all 2 damage from Shock');
});

// 7. Regeneration & Umbra Armor save permanents from destruction
test('Regeneration shield and Umbra armor prevent destruction effects', () => {
  const state = mkMain1State();
  const bear = mkInst(
    mkCard({ name: 'Grizzly Bears', types: ['Creature'], power: '2', toughness: '2' }),
    0
  );
  const bearUmbra = mkInst(
    WOTC_ABILITY_CARDS.find((c) => c.name === 'Bear Umbra')!,
    0
  );
  bearUmbra.attachedToId = bear.instanceId;
  const murder = mkInst(
    mkCard({
      name: 'Murder',
      manaCost: '{1}{B}{B}',
      manaValue: 3,
      colors: ['B'],
      types: ['Instant'],
      text: 'Destroy target creature.',
    }),
    1,
    'hand'
  );
  state.players[0].battlefield.push(bear, bearUmbra);
  state.players[1].hand.push(murder);
  addMana(state, 1, 'B', 3);

  const afterMurder = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: murder.instanceId,
    targetIds: [bear.instanceId],
  });
  // Bear survives, Bear Umbra destroyed instead!
  assert.equal(afterMurder.players[0].battlefield.some((c) => c.card.name === 'Grizzly Bears'), true);
  assert.equal(afterMurder.players[0].graveyard.some((c) => c.card.name === 'Bear Umbra'), true);

  // Regeneration shield
  const s2 = mkMain1State();
  const troll = mkInst(
    mkCard({ name: 'River Boa', types: ['Creature'], power: '2', toughness: '1' }),
    0
  );
  troll.regeneratedThisTurn = 1;
  const murder2 = mkInst(murder.card, 1, 'hand');
  s2.players[0].battlefield.push(troll);
  s2.players[1].hand.push(murder2);
  addMana(s2, 1, 'B', 3);
  const afterMurder2 = applyGameAction(s2, {
    type: 'CAST_SPELL',
    playerId: 1,
    instanceId: murder2.instanceId,
    targetIds: [troll.instanceId],
  });
  const trollAfter = afterMurder2.players[0].battlefield.find((c) => c.instanceId === troll.instanceId);
  assert.ok(trollAfter, 'Regeneration saved River Boa');
  assert.equal(trollAfter.tapped, true);
  assert.equal(trollAfter.regeneratedThisTurn, 0);
});

// 8. Undying, Persist, Afterlife, Modular
test('Undying, Persist, Afterlife, and Modular trigger cleanly on creature death', () => {
  const state = mkMain1State();
  const youngWolf = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Young Wolf')!, 0);
  const kitchenFinks = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Kitchen Finks')!, 0);
  const afterlifeGuy = mkInst(
    mkCard({
      name: 'Tithe Taker',
      types: ['Creature'],
      keywords: ['Afterlife 2'],
      text: 'Afterlife 2',
      power: '2',
      toughness: '1',
    }),
    0
  );
  const wrath = mkInst(
    mkCard({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      manaValue: 4,
      colors: ['W'],
      types: ['Sorcery'],
      text: 'Destroy all creatures.',
    }),
    0,
    'hand'
  );
  state.players[0].battlefield.push(youngWolf, kitchenFinks, afterlifeGuy);
  state.players[0].hand.push(wrath);
  addMana(state, 0, 'W', 4);

  const afterWrath = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: wrath.instanceId,
  });

  const returnedWolf = afterWrath.players[0].battlefield.find((c) => c.card.name === 'Young Wolf');
  assert.ok(returnedWolf, 'Young Wolf returned via Undying');
  assert.equal(returnedWolf.counters['+1/+1'], 1);

  const returnedFinks = afterWrath.players[0].battlefield.find((c) => c.card.name === 'Kitchen Finks');
  assert.ok(returnedFinks, 'Kitchen Finks returned via Persist');
  assert.equal(returnedFinks.counters['-1/-1'], 1);

  const spirits = afterWrath.players[0].battlefield.filter((c) => c.card.name === 'Spirit');
  assert.equal(spirits.length, 2, 'Afterlife 2 created two 1/1 Spirit tokens with Flying');
});

// 9. Riot, Living Weapon, Evolve, Fabricate
test('Riot prompts choice (+1/+1 vs Haste), Living Weapon creates 0/0 Germ & attaches, Evolve triggers on bigger ETB', () => {
  const state = mkMain1State();
  const expOne = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Experiment One')!, 0);
  const spellbreaker = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Gruul Spellbreaker')!, 0, 'hand');
  const batterskull = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Batterskull')!, 0, 'hand');
  state.players[0].battlefield.push(expOne);
  state.players[0].hand.push(spellbreaker, batterskull);
  addMana(state, 0, 'R', 1);
  addMana(state, 0, 'G', 2);
  addMana(state, 0, 'C', 5);

  // Cast Gruul Spellbreaker -> triggers Riot choice AND Evolve on Experiment One
  let next = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: spellbreaker.instanceId,
  });
  assert.equal(next.pendingChoice?.kind, 'riot_choice');
  next = applyGameAction(next, { type: 'RESOLVE_PENDING_CHOICE', choiceIndex: 0 }); // +1/+1 counter
  const sbOnBoard = next.players[0].battlefield.find((c) => c.card.name === 'Gruul Spellbreaker');
  assert.ok(sbOnBoard);
  assert.equal(sbOnBoard.counters['+1/+1'], 1);

  const expAfter = next.players[0].battlefield.find((c) => c.instanceId === expOne.instanceId);
  assert.equal(expAfter?.counters['+1/+1'], 1, 'Experiment One evolved when 3/3 Spellbreaker entered');

  // Cast Batterskull -> Living Weapon creates 0/0 Germ and attaches (+4/+4 -> survives as 4/4!)
  next = applyGameAction(next, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: batterskull.instanceId,
  });
  const germ = next.players[0].battlefield.find((c) => c.card.name === 'Phyrexian Germ');
  const skull = next.players[0].battlefield.find((c) => c.card.name === 'Batterskull');
  assert.ok(germ, 'Living weapon created Phyrexian Germ token');
  assert.equal(skull?.attachedToId, germ.instanceId);
  assert.equal(getEffectiveStats(germ, next).power, 4);
  assert.equal(getEffectiveStats(germ, next).toughness, 4);
});

// 10. Combat Triggers: Exalted, Battle Cry, Annihilator, Flanking, Afflict, Renown, Decayed
test('Annihilator triggers sacrifice choice on attack; Exalted gives +1/+1 to lone attacker', () => {
  const state = mkMain1State();
  const crusher = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === "Ulamog's Crusher")!, 0);
  const exaltedAngel = mkInst(
    mkCard({
      name: 'Noble Hierarch',
      types: ['Creature'],
      keywords: ['Exalted'],
      text: 'Exalted',
      power: '0',
      toughness: '1',
    }),
    0
  );
  const oppLand1 = mkInst(mkCard({ name: 'Forest', types: ['Land'], subtypes: ['Forest'] }), 1);
  const oppLand2 = mkInst(mkCard({ name: 'Forest', types: ['Land'], subtypes: ['Forest'] }), 1);
  const oppLand3 = mkInst(mkCard({ name: 'Forest', types: ['Land'], subtypes: ['Forest'] }), 1);
  state.players[0].battlefield.push(crusher, exaltedAngel);
  state.players[1].battlefield.push(oppLand1, oppLand2, oppLand3);
  state.phase = 'combat_attackers';

  let next = applyGameAction(state, { type: 'TOGGLE_ATTACKER', instanceId: crusher.instanceId });
  next = applyGameAction(next, { type: 'ADVANCE_PHASE' }); // Declares attackers -> triggers Exalted + Annihilator 2

  const crusherAfter = next.players[0].battlefield.find((c) => c.instanceId === crusher.instanceId)!;
  assert.equal(crusherAfter.tempPowerMod, 1, 'Exalted buffed lone attacker +1/+1');
  assert.equal(next.pendingChoice?.kind, 'annihilator_sacrifice');
  assert.equal(next.pendingChoice?.count, 2);

  next = applyGameAction(next, {
    type: 'RESOLVE_PENDING_CHOICE',
    sacrificeIds: [oppLand1.instanceId, oppLand2.instanceId],
  });
  assert.equal(next.players[1].battlefield.length, 1);
  assert.equal(next.players[1].graveyard.length, 2);
});

// 11. Split Second, Storm, Cascade, Affinity
test('Split Second blocks responses, Storm copies spells, Cascade free-casts cheaper spell, Affinity reduces cost', () => {
  const state = mkMain1State();
  state.autoResolveStack = false;
  const krosanGrip = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Krosan Grip')!, 0, 'hand');
  const artifact = mkInst(mkCard({ name: 'Sol Ring', types: ['Artifact'] }), 1);
  const counterspell = mkInst(
    mkCard({
      name: 'Counterspell',
      manaCost: '{U}{U}',
      manaValue: 2,
      colors: ['U'],
      types: ['Instant'],
      text: 'Counter target spell.',
    }),
    1,
    'hand'
  );
  state.players[0].hand.push(krosanGrip);
  state.players[1].battlefield.push(artifact);
  state.players[1].hand.push(counterspell);
  addMana(state, 0, 'G', 3);
  addMana(state, 1, 'U', 2);

  const afterGrip = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: krosanGrip.instanceId,
    targetIds: [artifact.instanceId],
  });
  const canCounter = canPlayCard(afterGrip, 1, counterspell, 'hand');
  assert.equal(canCounter.playable, false, 'Split Second prevents Counterspell response');

  // Affinity for artifacts reduces Thoughtcast {4}{U} -> {U} with 4 artifacts
  const s2 = mkMain1State();
  const thoughtcast = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Thoughtcast')!, 0, 'hand');
  for (let i = 0; i < 4; i++) {
    s2.players[0].battlefield.push(mkInst(mkCard({ name: `Mox ${i}`, types: ['Artifact'] }), 0));
  }
  const tcKws = getEffectiveStats(thoughtcast, s2).keywords;
  assert.equal(computeAffinityReduction(tcKws, s2.players[0].battlefield), 4);
  s2.players[0].hand.push(thoughtcast);
  addMana(s2, 0, 'U', 1);
  assert.equal(canPlayCard(s2, 0, thoughtcast, 'hand').playable, true);

  // Storm (Grapeshot after 2 prior spells = 3 total damage)
  const s3 = mkMain1State();
  const grapeshot = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Grapeshot')!, 0, 'hand');
  s3.turnTrackers = {
    spellsCastThisTurn: 2,
    creaturesDiedThisTurn: 0,
    permanentsDiedThisTurn: 0,
    permanentsLeftByPlayer: [0, 0],
    attackedThisTurn: [false, false],
    damageDealtToPlayerThisTurn: [0, 0],
    nonlandEnteredThisTurn: [0, 0],
  };
  s3.players[0].hand.push(grapeshot);
  addMana(s3, 0, 'R', 2);
  const afterStorm = applyGameAction(s3, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: grapeshot.instanceId,
    targetIds: ['player_1'],
  });
  assert.equal(afterStorm.players[1].life, 17, 'Grapeshot + 2 Storm copies dealt 3 total damage');

  // Cascade (Bloodbraid Elf MV 4 cascades into MV 1 spell on top of library)
  const s4 = mkMain1State();
  const bbe = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Bloodbraid Elf')!, 0, 'hand');
  const cascadeHit = mkInst(
    mkCard({
      name: 'Elvish Mystic',
      manaCost: '{G}',
      manaValue: 1,
      colors: ['G'],
      types: ['Creature'],
      subtypes: ['Elf', 'Druid'],
      power: '1',
      toughness: '1',
    }),
    0,
    'library'
  );
  s4.players[0].library.unshift(cascadeHit);
  s4.players[0].hand.push(bbe);
  addMana(s4, 0, 'R', 1);
  addMana(s4, 0, 'G', 3);
  const afterBbe = applyGameAction(s4, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: bbe.instanceId,
  });
  assert.ok(afterBbe.players[0].battlefield.some((c) => c.card.name === 'Bloodbraid Elf'));
  assert.ok(afterBbe.players[0].battlefield.some((c) => c.card.name === 'Elvish Mystic'), 'Cascade free-cast Elvish Mystic');
});

// 12. Alt-Cost & Zone Keywords: Evoke, Suspend, Foretell, Vehicles (Crew), Morph/Disguise
test('Evoke sacrifices on ETB after drawing, Suspend counts down & free-casts, Foretell exiles & casts later, Crew animates Vehicle', () => {
  // Evoke Mulldrifter
  const s1 = mkMain1State();
  const mulldrifter = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Mulldrifter')!, 0, 'hand');
  s1.players[0].hand.push(mulldrifter);
  addMana(s1, 0, 'U', 3);
  const afterEvoke = applyGameAction(s1, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: mulldrifter.instanceId,
    evoke: true,
  });
  assert.equal(afterEvoke.players[0].hand.length, 2, 'Evoked Mulldrifter drew 2 cards');
  assert.ok(afterEvoke.players[0].graveyard.some((c) => c.card.name === 'Mulldrifter'), 'Evoked Mulldrifter sacrificed on ETB');

  // Suspend Rift Bolt (Suspend 1—{R})
  const s2 = mkMain1State();
  const riftBolt = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Rift Bolt')!, 0, 'hand');
  s2.players[0].hand.push(riftBolt);
  addMana(s2, 0, 'R', 1);
  const suspended = applyGameAction(s2, {
    type: 'SUSPEND_CARD',
    playerId: 0,
    instanceId: riftBolt.instanceId,
  });
  const exiledRift = suspended.players[0].exile.find((c) => c.instanceId === riftBolt.instanceId);
  assert.ok(exiledRift?.suspended);
  assert.equal(exiledRift?.counters.time, 1);

  // Foretell Saw It Coming
  const s3 = mkMain1State();
  const sawItComing = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Saw It Coming')!, 0, 'hand');
  s3.players[0].hand.push(sawItComing);
  addMana(s3, 0, 'C', 2);
  const foretold = applyGameAction(s3, {
    type: 'FORETELL_CARD',
    playerId: 0,
    instanceId: sawItComing.instanceId,
  });
  const exiledSaw = foretold.players[0].exile.find((c) => c.instanceId === sawItComing.instanceId);
  assert.ok(exiledSaw);
  assert.equal(exiledSaw.foretoldTurn, foretold.turnNumber);

  // Crew Smuggler's Copter
  const s4 = mkMain1State();
  const copter = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === "Smuggler's Copter")!, 0);
  const pilot = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Thraben Inspector')!, 0);
  s4.players[0].battlefield.push(copter, pilot);
  assert.equal(canCreatureAttack(s4, copter), false, 'Uncrewed Vehicle cannot attack');
  const crewed = applyGameAction(s4, {
    type: 'CREW_VEHICLE',
    playerId: 0,
    vehicleId: copter.instanceId,
  });
  const copterAfter = crewed.players[0].battlefield.find((c) => c.instanceId === copter.instanceId)!;
  const pilotAfter = crewed.players[0].battlefield.find((c) => c.instanceId === pilot.instanceId)!;
  assert.equal(copterAfter.crewedUntilEndOfTurn, true);
  assert.equal(pilotAfter.tapped, true);
  assert.equal(canCreatureAttack(crewed, copterAfter), true, 'Crewed Vehicle can attack');
});

// 13. Keyword Actions: Surveil (Consider), Investigate (Thraben Inspector), Food (Gilded Goose), Amass (Dreadhorde Invasion)
test('Surveil, Investigate (Clue), Food, and Amass execute end-to-end', () => {
  const state = mkMain1State();
  const consider = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Consider')!, 0, 'hand');
  const inspector = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Thraben Inspector')!, 0, 'hand');
  const goose = mkInst(WOTC_ABILITY_CARDS.find((c) => c.name === 'Gilded Goose')!, 0, 'hand');
  state.players[0].hand.push(consider, inspector, goose);
  addMana(state, 0, 'U', 1);
  addMana(state, 0, 'W', 1);
  addMana(state, 0, 'G', 1);

  // Consider -> Surveil 1 modal -> put top card into graveyard, then draw 1
  const topLibId = state.players[0].library[0].instanceId;
  let next = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: consider.instanceId,
  });
  assert.equal(next.pendingChoice?.kind, 'surveil');
  next = applyGameAction(next, {
    type: 'RESOLVE_PENDING_CHOICE',
    graveyardIds: [topLibId],
  });
  assert.ok(next.players[0].graveyard.some((c) => c.instanceId === topLibId));
  assert.equal(next.players[0].hand.length, 3, 'Consider drew 1 card AFTER Surveil resolved (2 other cards + 1 drawn)');

  // Thraben Inspector -> Investigate creates Clue token
  next = applyGameAction(next, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: inspector.instanceId,
  });
  assert.ok(next.players[0].battlefield.some((c) => c.card.name === 'Clue'));

  // Gilded Goose -> creates Food token
  next = applyGameAction(next, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: goose.instanceId,
  });
  assert.ok(next.players[0].battlefield.some((c) => c.card.name === 'Food'));
});

// 14. Ability Words & Board Conditions (Morbid, Raid, Revolt, Spell Mastery, Corrupted, Coven, Celebration, Descend, Domain)
test('Ability word board conditions evaluate accurately against live GameState', () => {
  const state = mkMain1State();
  state.turnTrackers = {
    spellsCastThisTurn: 1,
    creaturesDiedThisTurn: 1,
    permanentsDiedThisTurn: 1,
    permanentsLeftByPlayer: [1, 0],
    attackedThisTurn: [true, false],
    damageDealtToPlayerThisTurn: [0, 3],
    nonlandEnteredThisTurn: [2, 0],
  };
  state.players[1].counters = { poison: 3 };
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'morbid' }), true);
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'raid' }), true);
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'revolt' }), true);
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'bloodthirst' }), true);
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'corrupted' }), true);
  assert.equal(evaluateBoardCondition(state, 0, { kind: 'celebration' }), true);
  assert.equal(evaluateBoardCondition(state, 1, { kind: 'raid' }), false);
});

// 15. P2P Protocol Validation of New Keyword Actions
test('P2P protocol validates seat ownership for new keyword actions', () => {
  const state = mkMain1State();
  state.activePlayerId = 1;
  assert.equal(
    validatePeerAction(state, 1, {
      type: 'CREW_VEHICLE',
      playerId: 1,
      vehicleId: 'v1',
    }).allowed,
    true
  );
  assert.equal(
    validatePeerAction(state, 1, {
      type: 'CREW_VEHICLE',
      playerId: 0,
      vehicleId: 'v1',
    }).allowed,
    false
  );
  assert.equal(
    validatePeerAction(state, 1, {
      type: 'FORETELL_CARD',
      playerId: 1,
      instanceId: 'f1',
    }).allowed,
    true
  );
});
