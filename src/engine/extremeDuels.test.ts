import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGameAction,
  canActivatePermanentAbility,
  canCreatureBlockAttacker,
  canPlayCard,
  createInitialGameState,
  playerHasInstantSpeedPlay,
} from './gameEngine';
import { computeNextBotAction } from './botAi';
import { findCardByName, parseDecklistText, PREBUILT_DECKS } from './decks';
import { computeMaxAffordableX, planManaPayment } from './mana';
import { AtomicCard, GameState } from './types';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function buildDeck(entries: [string, number][]): AtomicCard[] {
  const out: AtomicCard[] = [];
  for (const [name, qty] of entries) {
    const card = findCardByName(name);
    assert.ok(card, `Card "${name}" must exist in card database`);
    for (let i = 0; i < qty; i++) {
      out.push(card);
    }
  }
  return out;
}

function assertStateInvariants(state: GameState, context: string): void {
  const seenIds = new Set<string>();
  const boardIds = new Set<string>();

  for (const p of state.players) {
    assert.ok(
      Number.isFinite(p.life) && !Number.isNaN(p.life),
      `${context}: player ${p.id} has non-finite life ${p.life}`
    );
    for (const [col, amt] of Object.entries(p.manaPool)) {
      assert.ok(
        Number.isFinite(amt) && amt >= 0,
        `${context}: player ${p.id} invalid manaPool.${col}=${amt}`
      );
    }

    for (const perm of p.battlefield) {
      assert.ok(
        !seenIds.has(perm.instanceId),
        `${context}: duplicate instanceId ${perm.instanceId} on battlefield`
      );
      seenIds.add(perm.instanceId);
      boardIds.add(perm.instanceId);
      assert.equal(
        perm.zone,
        'battlefield',
        `${context}: ${perm.card.name} on battlefield had zone=${perm.zone}`
      );
      assert.equal(
        perm.controllerId,
        p.id,
        `${context}: ${perm.card.name} on P${p.id} board had controllerId=${perm.controllerId}`
      );
    }

    for (const zoneName of ['hand', 'graveyard', 'exile', 'library'] as const) {
      for (const c of p[zoneName]) {
        assert.ok(
          !seenIds.has(c.instanceId),
          `${context}: duplicate instanceId ${c.instanceId} in ${zoneName}`
        );
        seenIds.add(c.instanceId);
        assert.equal(
          c.zone,
          zoneName,
          `${context}: ${c.card.name} in ${zoneName} had zone=${c.zone}`
        );
        assert.ok(
          !c.isToken,
          `${context}: token ${c.card.name} leaked into ${zoneName} (CR 704.5d)`
        );
      }
    }
  }

  for (const stk of state.stack) {
    if (stk.kind === 'spell' && stk.spellInstance) {
      assert.ok(
        !seenIds.has(stk.spellInstance.instanceId),
        `${context}: duplicate spell instanceId ${stk.spellInstance.instanceId} on stack`
      );
      seenIds.add(stk.spellInstance.instanceId);
    }
  }

  if (state.stack.length === 0) {
    for (const p of state.players) {
      for (const perm of p.battlefield) {
        if (perm.attachedToId) {
          assert.ok(
            boardIds.has(perm.attachedToId),
            `${context}: ${perm.card.name} has dangling attachedToId=${perm.attachedToId}`
          );
        }
      }
    }
  }

  if (state.winnerId !== null) {
    assert.notEqual(
      state.pendingChoice?.kind,
      'mulligan_bottom',
      `${context}: ended game should never have an open mulligan_bottom pendingChoice`
    );
  }
}

interface DuelSummary {
  winnerId: 0 | 1 | null;
  winReason: string | null;
  turns: number;
  actions: number;
  spellsCast: [number, number];
  damageDealt: [number, number];
  finalLife: [number, number];
  state: GameState;
}

function simulateAiVsAiDuel(
  label: string,
  deck0: AtomicCard[],
  deck1: AtomicCard[],
  options?: { seed?: number; maxActions?: number; maxTurns?: number }
): DuelSummary {
  const rng = makeSeededRng(options?.seed ?? 1337);
  const maxActions = options?.maxActions ?? 1500;
  const maxTurns = options?.maxTurns ?? 60;

  let state = createInitialGameState(deck0, deck1, {
    mode: 'vs_ai',
    startingPlayerId: 0,
    skipMulligan: false,
    autoResolveStack: true,
    rng,
  });
  // Make both players AI-controlled for automated stress testing
  state.players[0].isAi = true;
  state.players[1].isAi = true;
  assertStateInvariants(state, `${label} [init]`);

  let actions = 0;
  let consecutiveNulls = 0;

  while (
    state.winnerId === null &&
    actions < maxActions &&
    state.turnNumber <= maxTurns
  ) {
    // Handle any pending choice if ever produced
    if (state.pendingChoice) {
      const choice = state.pendingChoice;
      if (choice.kind === 'mulligan_bottom') {
        state = applyGameAction(state, {
          type: 'RESOLVE_PENDING_CHOICE',
          bottomIds: choice.cardIds.slice(0, choice.count),
        });
      } else if (choice.kind === 'discard') {
        state = applyGameAction(state, {
          type: 'RESOLVE_PENDING_CHOICE',
          discardIds: choice.cardIds.slice(0, choice.count),
        });
      } else if (choice.kind === 'search_library') {
        state = applyGameAction(state, {
          type: 'RESOLVE_PENDING_CHOICE',
          selectedCardId: choice.cardIds[0] ?? null,
        });
      } else {
        state = applyGameAction(state, {
          type: 'RESOLVE_PENDING_CHOICE',
          topIds: choice.cardIds,
          bottomIds: [],
          graveyardIds: [],
        });
      }
      actions++;
      assertStateInvariants(state, `${label} [choice #${actions}]`);
      continue;
    }

    // Decide which AI acts next
    let actorId: 0 | 1;
    if (state.phase === 'mulligan') {
      actorId = !state.players[0].hasKeptHand ? 0 : 1;
    } else if (state.stack.length > 0) {
      const top = state.stack[state.stack.length - 1];
      const responder: 0 | 1 = top.controllerId === 0 ? 1 : 0;
      const respAct = computeNextBotAction(state, responder);
      if (respAct && respAct.type !== 'RESOLVE_TOP_STACK') {
        state = applyGameAction(state, respAct);
        actions++;
        consecutiveNulls = 0;
        assertStateInvariants(state, `${label} [stack-resp #${actions}]`);
        continue;
      }
      actorId = top.controllerId;
    } else if (state.phase === 'combat_blockers') {
      actorId = state.activePlayerId === 0 ? 1 : 0;
    } else {
      actorId = state.activePlayerId;
    }

    let action = computeNextBotAction(state, actorId);
    if (!action) {
      const otherId: 0 | 1 = actorId === 0 ? 1 : 0;
      action = computeNextBotAction(state, otherId);
    }
    if (!action) {
      consecutiveNulls++;
      assert.ok(
        consecutiveNulls < 5,
        `${label}: AI deadlock at turn ${state.turnNumber}, phase=${state.phase}, stack=${state.stack.length}`
      );
      state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
    } else {
      consecutiveNulls = 0;
      state = applyGameAction(state, action);
    }

    actions++;
    assertStateInvariants(state, `${label} [act #${actions} ${action?.type ?? 'FALLBACK'}]`);
  }

  return {
    winnerId: state.winnerId,
    winReason: state.winReason,
    turns: state.turnNumber,
    actions,
    spellsCast: [...state.stats.spellsCast] as [number, number],
    damageDealt: [...state.stats.damageDealt] as [number, number],
    finalLife: [state.players[0].life, state.players[1].life],
    state,
  };
}

test('Extreme Simulated Duels: 10 adversarial & degenerate deck archetypes run without crashes, deadlocks, or invariant violations', () => {
  // 1. 60x Evolving Wilds (0 basic lands) vs 60x Plains
  const wildsDeck = buildDeck([['Evolving Wilds', 60]]);
  const plainsDeck = buildDeck([['Plains', 60]]);
  const r1 = simulateAiVsAiDuel('60x Evolving Wilds vs 60x Plains', wildsDeck, plainsDeck, {
    seed: 101,
    maxTurns: 120,
    maxActions: 2500,
  });
  assert.notEqual(r1.winnerId, null, '60x Evolving Wilds vs 60x Plains should finish cleanly by deckout');

  // 2. 0-Land Lotus / Sol Ring / Dark Ritual / Fireball Storm Mirror
  const zeroLandStorm = buildDeck([
    ['Black Lotus', 16],
    ['Sol Ring', 8],
    ['Dark Ritual', 8],
    ['Fireball', 10],
    ['Lightning Bolt', 10],
    ['Hymn to Tourach', 8],
  ]);
  const r2 = simulateAiVsAiDuel('0-Land Lotus Storm Mirror', zeroLandStorm, zeroLandStorm, {
    seed: 202,
    maxTurns: 50,
    maxActions: 2000,
  });
  assert.ok(
    r2.spellsCast[0] + r2.spellsCast[1] >= 10,
    `0-Land Storm should actively crack Black Lotus and cast spells (cast=${r2.spellsCast.join(',')})`
  );
  assert.ok(
    r2.damageDealt[0] + r2.damageDealt[1] > 0 || r2.winnerId !== null,
    '0-Land Storm should actually deal burn damage or win via Lotus mana'
  );

  // 3. 100% Instants & Counterspell War
  const allInstants = buildDeck([
    ['Island', 10],
    ['Mountain', 10],
    ['Plains', 4],
    ['Counterspell', 12],
    ['Lightning Bolt', 12],
    ['Unsummon', 6],
    ['Boros Charm', 6],
  ]);
  const r3 = simulateAiVsAiDuel('100% Instants Counter War', allInstants, allInstants, {
    seed: 303,
    maxTurns: 60,
  });
  assert.ok(r3.spellsCast[0] + r3.spellsCast[1] > 0);

  // 4. Token Flood + Blood Artist + Day of Judgment Board Wipe Chaos
  const aristocratsWipe = buildDeck([
    ['Plains', 12],
    ['Swamp', 12],
    ['Blood Artist', 8],
    ['History of Benalia', 8],
    ['Raise the Alarm', 8],
    ['Day of Judgment', 6],
    ['Glorious Anthem', 6],
  ]);
  const r4 = simulateAiVsAiDuel('Token Flood + Blood Artist + Wrath', aristocratsWipe, aristocratsWipe, {
    seed: 404,
    maxTurns: 50,
  });
  assert.ok(r4.spellsCast[0] + r4.spellsCast[1] > 0);

  // 5. Theft, Auras, Equipment & Bounce Chaos
  const chaosDeck = buildDeck([
    ['Island', 8],
    ['Forest', 8],
    ['Mountain', 8],
    ['Control Magic', 6],
    ['Act of Treason', 6],
    ['Rancor', 6],
    ['Pacifism', 4],
    ['Loxodon Warhammer', 4],
    ['Unsummon', 4],
    ['Savannah Lions', 6],
  ]);
  const r5 = simulateAiVsAiDuel('Theft / Aura / Equip / Bounce Chaos', chaosDeck, chaosDeck, {
    seed: 505,
    maxTurns: 50,
  });
  assert.ok(r5.spellsCast[0] + r5.spellsCast[1] > 0);

  // 6. Reanimator Suicide vs Burn Aggro
  const reanimator = buildDeck([
    ['Swamp', 22],
    ['Dark Ritual', 8],
    ['Reanimate', 8],
    ['Doom Whisperer', 6],
    ['Hymn to Tourach', 6],
    ['Murder', 5],
    ['Vampire Cutthroat', 5],
  ]);
  const burn = buildDeck([
    ['Mountain', 20],
    ['Lightning Bolt', 12],
    ['Burst Lightning', 10],
    ['Firebolt', 10],
    ['Fireball', 8],
  ]);
  const r6 = simulateAiVsAiDuel('Reanimator vs Burn', reanimator, burn, {
    seed: 606,
    maxTurns: 50,
  });
  assert.notEqual(r6.winnerId, null, 'Reanimator vs Burn should reach a decisive victory');

  // 7. 180-Card Mega-Deck Mirror (all 6 prebuilt decks fused)
  const megaDeck = PREBUILT_DECKS.flatMap((d) => parseDecklistText(d.decklistText).cards).slice(0, 180);
  const r7 = simulateAiVsAiDuel('180-Card Mega-Deck Mirror', megaDeck, megaDeck, {
    seed: 707,
    maxTurns: 30,
    maxActions: 1500,
  });
  assert.ok(r7.actions > 20);

  // 8. Legendary & Planeswalker Overload (Teferi + Chandra + Questing Beast + Sol Ring)
  const superFriends = buildDeck([
    ['Plains', 6],
    ['Island', 6],
    ['Mountain', 6],
    ['Forest', 6],
    ['Sol Ring', 6],
    ['Arcane Signet', 6],
    ['Teferi, Time Raveler', 8],
    ['Chandra, Torch of Defiance', 8],
    ['Questing Beast', 8],
  ]);
  const r8 = simulateAiVsAiDuel('Legendary & Planeswalker Overload', superFriends, superFriends, {
    seed: 808,
    maxTurns: 40,
  });
  assert.ok(r8.spellsCast[0] + r8.spellsCast[1] > 0);

  // 9. Fight / Modal / Kicker / Cycling / Flashback Zoo
  const mechanicsZoo = buildDeck([
    ['Forest', 8],
    ['Mountain', 8],
    ['Swamp', 6],
    ['Forgotten Cave', 4],
    ['Prey Upon', 6],
    ['Abrade', 6],
    ['Beast Within', 6],
    ['Gifted Aetherborn', 8],
    ['Thrashing Brontodon', 8],
  ]);
  const r9 = simulateAiVsAiDuel('Fight / Modal / Cycling Zoo', mechanicsZoo, mechanicsZoo, {
    seed: 909,
    maxTurns: 50,
  });
  assert.ok(r9.spellsCast[0] + r9.spellsCast[1] > 0);

  // 10. All Prebuilt Decks Cross-Matchups (including Ikoria Behemoths)
  for (let i = 0; i < PREBUILT_DECKS.length; i += 2) {
    const opp = PREBUILT_DECKS[(i + 1) % PREBUILT_DECKS.length];
    const dA = parseDecklistText(PREBUILT_DECKS[i].decklistText).cards;
    const dB = parseDecklistText(opp.decklistText).cards;
    const res = simulateAiVsAiDuel(
      `Prebuilt ${PREBUILT_DECKS[i].name} vs ${opp.name}`,
      dA,
      dB,
      { seed: 1000 + i, maxTurns: 40, maxActions: 1500 }
    );
    assert.ok(res.actions > 10);
  }
});

test('Regression CR 603.10a: Simultaneous mass-death (Day of Judgment + 4 Blood Artists + 20 creatures) triggers all 96 drains', () => {
  const plains = findCardByName('Plains')!;
  const bloodArtist = findCardByName('Blood Artist')!;
  const lions = findCardByName('Savannah Lions')!;
  const dayOfJudgment = findCardByName('Day of Judgment')!;

  let state = createInitialGameState(Array(20).fill(plains), Array(20).fill(plains), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });

  for (let i = 0; i < 4; i++) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: plains,
      toZone: 'battlefield',
    });
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: bloodArtist,
      toZone: 'battlefield',
    });
  }
  for (let i = 0; i < 10; i++) {
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: lions,
      toZone: 'battlefield',
    });
    state = applyGameAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: lions,
      toZone: 'battlefield',
    });
  }

  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: dayOfJudgment,
    toZone: 'hand',
  });
  const wrath = state.players[0].hand.find((c) => c.card.name === 'Day of Judgment')!;
  state = applyGameAction(state, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: wrath.instanceId,
  });

  // 24 creatures died simultaneously while 4 Blood Artists were on the battlefield:
  // Every Blood Artist sees all 24 deaths -> 4 * 24 = 96 triggers!
  // Opponent loses 96 life (20 -> -76) and P0 wins immediately once SBA sees P1 <= 0 life!
  assert.equal(state.winnerId, 0, 'Player 0 should win from simultaneous Blood Artist death triggers');
  assert.ok(
    state.players[1].life <= 0,
    `Opponent life should be <= 0 after 96 Blood Artist triggers, got ${state.players[1].life}`
  );
  assert.equal(
    state.players[0].life + state.players[1].life,
    40,
    'Blood Artist drain conserves total life between players'
  );
  // Specifically verify with manual stack that all 96 triggers were actually queued!
  let sManual = createInitialGameState(Array(20).fill(plains), Array(20).fill(plains), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  for (let i = 0; i < 4; i++) {
    sManual = applyGameAction(sManual, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: plains,
      toZone: 'battlefield',
    });
    sManual = applyGameAction(sManual, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: bloodArtist,
      toZone: 'battlefield',
    });
  }
  for (let i = 0; i < 10; i++) {
    sManual = applyGameAction(sManual, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 0,
      card: lions,
      toZone: 'battlefield',
    });
    sManual = applyGameAction(sManual, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 1,
      card: lions,
      toZone: 'battlefield',
    });
  }
  sManual = applyGameAction(sManual, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: dayOfJudgment,
    toZone: 'hand',
  });
  const wrathManual = sManual.players[0].hand.find(
    (c) => c.card.name === 'Day of Judgment'
  )!;
  sManual = applyGameAction(sManual, {
    type: 'CAST_SPELL',
    playerId: 0,
    instanceId: wrathManual.instanceId,
  });
  sManual = applyGameAction(sManual, { type: 'RESOLVE_TOP_STACK' });
  assert.equal(
    sManual.stack.length,
    96,
    `Exactly 96 Blood Artist triggers (4 x 24) must be stacked on simultaneous board wipe, got ${sManual.stack.length}`
  );
});

test('Regression CR 603.10a: Simultaneous lethal combat deaths trigger Blood Artist for every dying creature', () => {
  const swamp = findCardByName('Swamp')!;
  const bloodArtist = findCardByName('Blood Artist')!; // 0/1
  const lions = findCardByName('Savannah Lions')!; // 2/1

  let state = createInitialGameState(Array(20).fill(swamp), Array(20).fill(swamp), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: lions,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 0,
    card: lions,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: bloodArtist,
    toZone: 'battlefield',
  });
  state = applyGameAction(state, {
    type: 'SANDBOX_SPAWN_CARD',
    playerId: 1,
    card: lions,
    toZone: 'battlefield',
  });
  for (const p of state.players[0].battlefield) p.summoningSick = false;

  const [a1, a2] = state.players[0].battlefield;
  const p1Artist = state.players[1].battlefield.find((c) => c.card.name === 'Blood Artist')!;
  const p1Lion = state.players[1].battlefield.find((c) => c.card.name === 'Savannah Lions')!;

  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // combat_attackers
  state = applyGameAction(state, { type: 'TOGGLE_ATTACKER', instanceId: a1.instanceId });
  state = applyGameAction(state, { type: 'TOGGLE_ATTACKER', instanceId: a2.instanceId });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // combat_blockers
  // Blood Artist blocks a1 (Artist dies), P1 Lions blocks a2 (both Lions die) -> 3 simultaneous deaths!
  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: p1Artist.instanceId,
    attackerId: a1.instanceId,
  });
  state = applyGameAction(state, {
    type: 'ASSIGN_BLOCKER',
    blockerId: p1Lion.instanceId,
    attackerId: a2.instanceId,
  });
  state = applyGameAction(state, { type: 'ADVANCE_PHASE' }); // combat_damage

  // P1's Blood Artist died simultaneously with a2 and p1Lion -> all 3 deaths trigger P1's Blood Artist!
  assert.equal(state.players[0].life, 17, 'P0 loses 3 life from 3 simultaneous combat deaths');
  assert.equal(state.players[1].life, 23, 'P1 gains 3 life from 3 simultaneous combat deaths');
});

test('Regression CR 103.4: Micro-decks (0, 1, 3, 6 cards) survive Mulligan without premature deckout or stuck pendingChoice', () => {
  const plains = findCardByName('Plains')!;
  for (const size of [0, 1, 3, 6]) {
    const deck = Array(size).fill(plains);
    let state = createInitialGameState(deck, Array(20).fill(plains), {
      startingPlayerId: 0,
      skipMulligan: false,
    });
    assert.equal(state.winnerId, null, `Size ${size}: no winner at init`);
    assert.equal(state.players[0].hand.length, size);

    // Take London Mulligan #1
    state = applyGameAction(state, { type: 'MULLIGAN', playerId: 0 });
    assert.equal(
      state.winnerId,
      null,
      `Size ${size}: taking a mulligan with < 7 cards must NOT trigger deckout loss`
    );
    assert.equal(state.players[0].hand.length, size);

    // Free mulligan also must not deck out
    state = applyGameAction(state, { type: 'SANDBOX_MULLIGAN_FREE', playerId: 0 });
    assert.equal(state.winnerId, null, `Size ${size}: free mulligan must not deckout`);

    // Both players keep hand
    state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
    state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
    if (state.pendingChoice?.kind === 'mulligan_bottom') {
      state = applyGameAction(state, {
        type: 'RESOLVE_PENDING_CHOICE',
        bottomIds: state.pendingChoice.cardIds.slice(0, state.pendingChoice.count),
      });
    }
    assert.equal(state.pendingChoice, null, `Size ${size}: no stuck pendingChoice after keep`);
    assert.equal(state.phase, 'main1', `Size ${size}: enters Turn 1 Main 1 cleanly`);

    // Also verify full AI-vs-AI micro-deck duel completes cleanly without invariant errors
    const sim = simulateAiVsAiDuel(`Micro-deck size=${size}`, deck, Array(20).fill(plains), {
      seed: 50 + size,
      maxTurns: 25,
    });
    assert.notEqual(sim.winnerId, null, `Micro-deck size=${size} should finish cleanly`);
  }
});

test('Regression CR 608.2b: Rancor fizzled or countered on stack stays in graveyard and does NOT return to hand', () => {
  const forest = findCardByName('Forest')!;
  const island = findCardByName('Island')!;
  const lions = findCardByName('Savannah Lions')!;
  const rancor = findCardByName('Rancor')!;
  const unsummon = findCardByName('Unsummon')!;
  const counterspell = findCardByName('Counterspell')!;

  // Case A: Rancor fizzles when target is bounced in response
  let s1 = createInitialGameState(Array(20).fill(forest), Array(20).fill(island), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: forest, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: lions, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: rancor, toZone: 'hand' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: unsummon, toZone: 'hand' });

  const lionId = s1.players[0].battlefield.find((c) => c.card.name === 'Savannah Lions')!.instanceId;
  const rancorId = s1.players[0].hand.find((c) => c.card.name === 'Rancor')!.instanceId;
  const unsummonId = s1.players[1].hand.find((c) => c.card.name === 'Unsummon')!.instanceId;

  s1 = applyGameAction(s1, { type: 'CAST_SPELL', playerId: 0, instanceId: rancorId, targetIds: [lionId] });
  s1 = applyGameAction(s1, { type: 'CAST_SPELL', playerId: 1, instanceId: unsummonId, targetIds: [lionId] });
  s1 = applyGameAction(s1, { type: 'RESOLVE_ALL_STACK' });

  assert.ok(s1.players[0].graveyard.some((c) => c.card.name === 'Rancor'), 'Fizzled Rancor stays in graveyard');
  assert.ok(!s1.players[0].hand.some((c) => c.card.name === 'Rancor'), 'Fizzled Rancor must NOT return to hand');

  // Case B: Rancor countered by Counterspell stays in graveyard
  let s2 = createInitialGameState(Array(20).fill(forest), Array(20).fill(island), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: forest, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: lions, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: rancor, toZone: 'hand' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: counterspell, toZone: 'hand' });

  const lionId2 = s2.players[0].battlefield.find((c) => c.card.name === 'Savannah Lions')!.instanceId;
  const rancorId2 = s2.players[0].hand.find((c) => c.card.name === 'Rancor')!.instanceId;
  const csId = s2.players[1].hand.find((c) => c.card.name === 'Counterspell')!.instanceId;

  s2 = applyGameAction(s2, { type: 'CAST_SPELL', playerId: 0, instanceId: rancorId2, targetIds: [lionId2] });
  const rancorStackId = s2.stack[0].stackId;
  s2 = applyGameAction(s2, { type: 'CAST_SPELL', playerId: 1, instanceId: csId, targetIds: [rancorStackId] });
  s2 = applyGameAction(s2, { type: 'RESOLVE_ALL_STACK' });

  assert.ok(s2.players[0].graveyard.some((c) => c.card.name === 'Rancor'), 'Countered Rancor stays in graveyard');
  assert.ok(!s2.players[0].hand.some((c) => c.card.name === 'Rancor'), 'Countered Rancor must NOT return to hand');
});

test('Regression: Teferi, Time Raveler static lock restricts opponent instants to sorcery speed', () => {
  const mountain = findCardByName('Mountain')!;
  const teferi = findCardByName('Teferi, Time Raveler')!;
  const bolt = findCardByName('Lightning Bolt')!;
  const divination = findCardByName('Divination')!;
  const island = findCardByName('Island')!;

  let state = createInitialGameState(Array(20).fill(island), Array(20).fill(mountain), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: teferi, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: mountain, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: bolt, toZone: 'hand' });

  const p1Bolt = state.players[1].hand.find((c) => c.card.name === 'Lightning Bolt')!;
  // On Player 0's turn, Player 1 CANNOT cast Lightning Bolt while Player 0 controls Teferi
  const chkOppTurn = canPlayCard(state, 1, p1Bolt, 'hand');
  assert.equal(chkOppTurn.playable, false, 'Teferi must prevent opponent from casting Instant on P0 turn');
  assert.equal(
    playerHasInstantSpeedPlay(state, 1),
    false,
    'playerHasInstantSpeedPlay should be false for locked opponent spells'
  );

  // Advance to Player 1's Main 1 -> Player 1 CAN cast Lightning Bolt on empty stack!
  while (!(state.activePlayerId === 1 && state.phase === 'main1')) {
    state = applyGameAction(state, { type: 'ADVANCE_PHASE' });
  }
  const p1BoltMain = state.players[1].hand.find((c) => c.card.name === 'Lightning Bolt')!;
  assert.equal(
    canPlayCard(state, 1, p1BoltMain, 'hand').playable,
    true,
    'Opponent CAN cast Instant on their own Main phase with empty stack'
  );

  // Put a spell on stack on P1's turn -> P1 CANNOT cast second Instant in response while Teferi is out!
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: divination, toZone: 'hand' });
  const divInst = state.players[1].hand.find((c) => c.card.name === 'Divination')!;
  state = applyGameAction(state, { type: 'CAST_SPELL', playerId: 1, instanceId: divInst.instanceId });
  assert.equal(state.stack.length, 1);
  assert.equal(
    canPlayCard(state, 1, p1BoltMain, 'hand').playable,
    false,
    'Teferi must prevent opponent from casting Instant while stack is non-empty'
  );
});

test('Regression: Questing Beast evasion blocks creatures with power 2 or less from blocking', () => {
  const forest = findCardByName('Forest')!;
  const qb = findCardByName('Questing Beast')!;
  const lions = findCardByName('Savannah Lions')!; // 2/1
  const hawk = findCardByName("Healer's Hawk")!; // 1/1
  const brontodon = findCardByName('Thrashing Brontodon')!; // 3/4

  let state = createInitialGameState(Array(20).fill(forest), Array(20).fill(forest), {
    startingPlayerId: 0,
    skipMulligan: true,
  });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: qb, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: lions, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: hawk, toZone: 'battlefield' });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: brontodon, toZone: 'battlefield' });

  const qbInst = state.players[0].battlefield[0];
  const lionInst = state.players[1].battlefield.find((c) => c.card.name === 'Savannah Lions')!;
  const hawkInst = state.players[1].battlefield.find((c) => c.card.name === "Healer's Hawk")!;
  const brontoInst = state.players[1].battlefield.find((c) => c.card.name === 'Thrashing Brontodon')!;

  assert.equal(canCreatureBlockAttacker(state, lionInst, qbInst), false, '2/1 Lions cannot block Questing Beast');
  assert.equal(canCreatureBlockAttacker(state, hawkInst, qbInst), false, '1/1 Hawk cannot block Questing Beast');
  assert.equal(canCreatureBlockAttacker(state, brontoInst, qbInst), true, '3/4 Brontodon CAN block Questing Beast');
});

test('Regression CR 119.4: Doom Whisperer exact-life payment succeeds at 2 life (triggers SBA loss) and fails at 1 life', () => {
  const swamp = findCardByName('Swamp')!;
  const dw = findCardByName('Doom Whisperer')!;

  let state = createInitialGameState(Array(20).fill(swamp), Array(20).fill(swamp), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });
  state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: dw, toZone: 'battlefield' });
  const dwInst = state.players[0].battlefield[0];
  const surveilAb = dwInst.parsedAbilities.find((a) => a.kind === 'activated')!;

  // At 1 life: paying 2 life is ILLEGAL
  state.players[0].life = 1;
  assert.equal(
    canActivatePermanentAbility(state, 0, dwInst, surveilAb).activatable,
    false,
    'Cannot pay 2 life while at 1 life'
  );

  // At 2 life: paying 2 life IS legal (CR 119.4), reduces life to 0, and triggers SBA loss!
  state.players[0].life = 2;
  assert.equal(
    canActivatePermanentAbility(state, 0, dwInst, surveilAb).activatable,
    true,
    'Paying exact remaining life (2 at 2 life) is legal under CR 119.4'
  );
  state = applyGameAction(state, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: dwInst.instanceId,
    abilityId: surveilAb.id,
  });
  assert.equal(state.players[0].life, 0);
  assert.equal(state.winnerId, 1, 'Player paying exact remaining life loses immediately via SBA');
});

test('Regression: Black Lotus smart default color & Bot AI cracks Lotus for Fireball with 0 lands', () => {
  const lotus = findCardByName('Black Lotus')!;
  const fireball = findCardByName('Fireball')!;

  // 1. Human activates Black Lotus without explicit manaChoiceIndex while holding Fireball -> gets {R}{R}{R}
  let s1 = createInitialGameState(Array(20).fill(lotus), Array(20).fill(lotus), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });
  s1.players[0].hand = [];
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: lotus, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: fireball, toZone: 'hand' });
  const lotusPerm = s1.players[0].battlefield[0];
  const lotusAb = lotusPerm.parsedAbilities.find((a) => a.kind === 'mana')!;
  s1 = applyGameAction(s1, {
    type: 'ACTIVATE_ABILITY',
    playerId: 0,
    instanceId: lotusPerm.instanceId,
    abilityId: lotusAb.id,
  });
  assert.equal(s1.players[0].manaPool.R, 3, 'Smart default should add {R}{R}{R} when holding Fireball');

  // 2. Bot AI with 0 lands, Black Lotus on board, and Fireball in hand cracks Lotus for Red and casts Fireball X=2
  let s2 = createInitialGameState(Array(20).fill(lotus), Array(20).fill(lotus), {
    mode: 'vs_ai',
    startingPlayerId: 1,
    skipMulligan: true,
    autoResolveStack: true,
  });
  s2.players[1].hand = [];
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: lotus, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: fireball, toZone: 'hand' });

  const act1 = computeNextBotAction(s2, 1);
  assert.equal(act1?.type, 'ACTIVATE_ABILITY', 'Bot should crack Black Lotus to enable Fireball');
  s2 = applyGameAction(s2, act1!);
  assert.equal(s2.players[1].manaPool.R, 3);

  const act2 = computeNextBotAction(s2, 1);
  assert.equal(act2?.type, 'CAST_SPELL', 'Bot should immediately cast Fireball with Lotus mana');
  s2 = applyGameAction(s2, act2!);
  assert.equal(s2.players[0].life, 18, 'Fireball X=2 dealt 2 damage to opponent');
});

test('Regression: Prey Upon Fight with Deathtouch + Lifelink and 1-target fizzle (CR 701.12b)', () => {
  const forest = findCardByName('Forest')!;
  const island = findCardByName('Island')!;
  const aetherborn = findCardByName('Gifted Aetherborn')!; // 2/3 Deathtouch Lifelink
  const dreadmaw = findCardByName('Colossal Dreadmaw')!; // 6/6
  const prey = findCardByName('Prey Upon')!;
  const unsummon = findCardByName('Unsummon')!;

  // Part A: Deathtouch + Lifelink both work in Fight
  let s1 = createInitialGameState(Array(20).fill(forest), Array(20).fill(forest), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: true,
  });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: forest, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: aetherborn, toZone: 'battlefield' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: prey, toZone: 'hand' });
  s1 = applyGameAction(s1, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: dreadmaw, toZone: 'battlefield' });

  const aeId = s1.players[0].battlefield.find((c) => c.card.name === 'Gifted Aetherborn')!.instanceId;
  const dmId = s1.players[1].battlefield.find((c) => c.card.name === 'Colossal Dreadmaw')!.instanceId;
  const preyId = s1.players[0].hand.find((c) => c.card.name === 'Prey Upon')!.instanceId;
  s1 = applyGameAction(s1, { type: 'CAST_SPELL', playerId: 0, instanceId: preyId, targetIds: [aeId, dmId] });
  assert.equal(s1.players[0].life, 22, 'Lifelink gains 2 life during Fight');
  assert.ok(s1.players[1].graveyard.some((c) => c.card.name === 'Colossal Dreadmaw'), 'Deathtouch kills 6/6 Dreadmaw');
  assert.ok(s1.players[0].graveyard.some((c) => c.card.name === 'Gifted Aetherborn'), '6 damage kills 2/3 Aetherborn');

  // Part B: If one fighting creature is bounced in response, NO creature deals damage (CR 701.12b)
  let s2 = createInitialGameState(Array(20).fill(forest), Array(20).fill(island), {
    startingPlayerId: 0,
    skipMulligan: true,
    autoResolveStack: false,
  });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: forest, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: aetherborn, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: prey, toZone: 'hand' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: dreadmaw, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: island, toZone: 'battlefield' });
  s2 = applyGameAction(s2, { type: 'SANDBOX_SPAWN_CARD', playerId: 1, card: unsummon, toZone: 'hand' });

  const aeId2 = s2.players[0].battlefield.find((c) => c.card.name === 'Gifted Aetherborn')!.instanceId;
  const dmId2 = s2.players[1].battlefield.find((c) => c.card.name === 'Colossal Dreadmaw')!.instanceId;
  const preyId2 = s2.players[0].hand.find((c) => c.card.name === 'Prey Upon')!.instanceId;
  const unsId2 = s2.players[1].hand.find((c) => c.card.name === 'Unsummon')!.instanceId;

  s2 = applyGameAction(s2, { type: 'CAST_SPELL', playerId: 0, instanceId: preyId2, targetIds: [aeId2, dmId2] });
  s2 = applyGameAction(s2, { type: 'CAST_SPELL', playerId: 1, instanceId: unsId2, targetIds: [aeId2] });
  s2 = applyGameAction(s2, { type: 'RESOLVE_ALL_STACK' });

  const survivingDm = s2.players[1].battlefield.find((c) => c.card.name === 'Colossal Dreadmaw');
  assert.ok(survivingDm, 'Dreadmaw survives when opponent fighter was bounced');
  assert.equal(survivingDm.damageMarked, 0, 'No damage dealt when one fighting creature left battlefield');
  assert.equal(s2.players[0].life, 20, 'No lifelink gained when fight did not happen');
});

test('Stress Benchmark: Auto-Tapper resolves 30 rainbow/dual mana sources for X=20 Sphinx Revelation without exponential blowup', () => {
  const foundry = findCardByName('Sacred Foundry')!;
  const signet = findCardByName('Arcane Signet')!;
  const birds = findCardByName('Birds of Paradise')!;

  let state = createInitialGameState(Array(20).fill(foundry), Array(20).fill(foundry), {
    startingPlayerId: 0,
    skipMulligan: true,
  });

  for (let i = 0; i < 10; i++) {
    state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: foundry, toZone: 'battlefield' });
    state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: signet, toZone: 'battlefield' });
    state = applyGameAction(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 0, card: birds, toZone: 'battlefield' });
  }
  for (const p of state.players[0].battlefield) {
    p.tapped = false;
    p.summoningSick = false;
  }

  const startMs = Date.now();
  const maxX = computeMaxAffordableX('{X}{W}{U}{U}', state.players[0]);
  const plan = planManaPayment('{X}{W}{U}{U}', state.players[0], undefined, 20);
  const elapsedMs = Date.now() - startMs;

  assert.equal(maxX, 27, '30 sources minus {W}{U}{U} should allow X=27');
  assert.equal(plan.playable, true);
  assert.equal(plan.tappedSourceIds.length, 23);
  assert.ok(elapsedMs < 250, `Auto-tapper took ${elapsedMs}ms, expected < 250ms`);
});
