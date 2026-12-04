import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  countDecklistBreakdown,
  countDecklistCards,
  formatDecklistSections,
  parseDecklistRawEntries,
  swapDecklistCard,
} from './deckPresets';
import { findCardByName, parseDecklistText } from './decks';
import {
  applyGameAction,
  createInitialGameState,
  findCardAnywhere,
} from './gameEngine';
import {
  deleteSavedDeck,
  loadActiveDeckPrefs,
  loadPersistedCustomCards,
  loadSavedDecks,
  saveActiveDeckPrefs,
  saveOrUpdateDeck,
  STORAGE_KEYS,
  StorageLike,
  upsertPersistedCustomCards,
} from './localDeckStorage';
import { AtomicCard } from './types';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const MODERN_BROODSCALE_DECKLIST = `Deck
4 Basking Broodscale
3 Emrakul, the Promised End
3 Glaring Fleshraker
1 Haywire Mite
4 Sowing Mycospawn
2 Delighted Halfling
1 Springleaf Drum
1 Vexing Bauble
3 Blade of the Bloodchief
1 Soul-Guide Lantern
1 Shadowspear
2 Dismember
4 Kozilek's Command
4 Ancient Stirrings
4 Malevolent Rumble
4 Urza's Saga
4 Eldrazi Temple
1 Gemstone Caverns
4 Grove of the Burnwillows
1 Shifting Woodland
5 Forest
1 The Mycosynth Gardens
2 Boseiju, Who Endures

Sideboard
2 Thought-Knot Seer
2 Nature's Claim
1 Grafdigger's Cage
1 Pithing Needle
1 Sire of Seven Deaths
1 Vexing Bauble
2 Thief of Existence
1 Cavern of Souls
1 Trinisphere
2 Six
1 Warping Wail`;

describe('Decklist & Sideboard Parsing', () => {
  it('separates the 60-card Mainboard and 15-card Sideboard cleanly on the Modern Broodscale list', () => {
    const raw = parseDecklistRawEntries(MODERN_BROODSCALE_DECKLIST);
    const breakdown = countDecklistBreakdown(MODERN_BROODSCALE_DECKLIST);

    assert.equal(breakdown.main, 60);
    assert.equal(breakdown.sideboard, 15);
    assert.equal(countDecklistCards(MODERN_BROODSCALE_DECKLIST), 60);
    assert.equal(raw.main.length, 23);
    assert.equal(raw.sideboard.length, 11);

    // Ensure sideboard cards do not leak into mainboard
    assert.ok(!raw.main.some((e) => e.name === 'Thought-Knot Seer'));
    assert.ok(!raw.main.some((e) => e.name === 'Warping Wail'));
    assert.ok(raw.sideboard.some((e) => e.name === 'Thought-Knot Seer' && e.count === 2));
    assert.ok(raw.sideboard.some((e) => e.name === 'Warping Wail' && e.count === 1));

    // Built-in Forest (5), Ancient Stirrings (4), Malevolent Rumble (4), and Glaring Fleshraker (3) resolve natively in mainboard
    const parsed = parseDecklistText(MODERN_BROODSCALE_DECKLIST);
    assert.equal(parsed.cards.length, 16);
    assert.equal(parsed.mainboard.length, 16);
    assert.equal(parsed.sideboard.length, 0);
    assert.ok(
      parsed.cards.every((c) =>
        ['Forest', 'Ancient Stirrings', 'Malevolent Rumble', 'Glaring Fleshraker'].includes(c.name)
      )
    );

    // Vexing Bauble appears in both Mainboard and Sideboard
    assert.ok(parsed.mainMissingNames.includes('Vexing Bauble'));
    assert.ok(parsed.sideboardMissingNames.includes('Vexing Bauble'));
    assert.equal(
      parsed.missingNames.filter((n) => n === 'Vexing Bauble').length,
      1,
      'Combined missingNames should be deduplicated'
    );
    assert.equal(parsed.mainMissingNames.length, 19);
    assert.equal(parsed.sideboardMissingNames.length, 11);
    assert.equal(parsed.missingNames.length, 29);
  });

  it('supports Arena set codes, foil markers, SB: prefixes, Companion, Maybeboard ignore, and inline format', () => {
    const mixedList = `// Tournament list
Mainboard
4 Lightning Strike (DMU) 137 *F*
20 Mountain (FDN) 279
SB: 2 Abrade (LCI) 131

Companion
1 Plains

Maybeboard
4 Island`;

    const breakdown = countDecklistBreakdown(mixedList);
    assert.equal(breakdown.main, 24);
    assert.equal(breakdown.sideboard, 3);

    const parsed = parseDecklistText(mixedList);
    assert.equal(parsed.mainboard.length, 24);
    assert.equal(parsed.sideboard.length, 3);
    assert.ok(!parsed.mainboard.some((c) => c.name === 'Island'));
    assert.ok(!parsed.sideboard.some((c) => c.name === 'Island'));

    // Legacy single-line inline format stays backward compatible
    const inline = parseDecklistText('30 Plains 30 Mountain');
    assert.equal(inline.mainboard.length, 60);
    assert.equal(inline.sideboard.length, 0);
  });

  it('swaps individual copies cleanly between Mainboard and Sideboard without losing totals', () => {
    // Move 1 Vexing Bauble from Sideboard (1) -> Mainboard (1 => 2)
    const afterIn = swapDecklistCard(
      MODERN_BROODSCALE_DECKLIST,
      'Vexing Bauble',
      'to_mainboard',
      1
    );
    const countsAfterIn = countDecklistBreakdown(afterIn);
    assert.equal(countsAfterIn.main, 61);
    assert.equal(countsAfterIn.sideboard, 14);

    const rawAfterIn = parseDecklistRawEntries(afterIn);
    assert.equal(
      rawAfterIn.main.find((e) => e.name === 'Vexing Bauble')?.count,
      2
    );
    assert.equal(
      rawAfterIn.sideboard.find((e) => e.name === 'Vexing Bauble'),
      undefined
    );

    // Move 1 Forest from Mainboard (5 => 4) -> Sideboard (0 => 1)
    const afterOut = swapDecklistCard(afterIn, 'Forest', 'to_sideboard', 1);
    const countsAfterOut = countDecklistBreakdown(afterOut);
    assert.equal(countsAfterOut.main, 60);
    assert.equal(countsAfterOut.sideboard, 15);

    const rawAfterOut = parseDecklistRawEntries(afterOut);
    assert.equal(rawAfterOut.main.find((e) => e.name === 'Forest')?.count, 4);
    assert.equal(rawAfterOut.sideboard.find((e) => e.name === 'Forest')?.count, 1);

    const formatted = formatDecklistSections(rawAfterOut.main, rawAfterOut.sideboard);
    assert.ok(formatted.startsWith('Deck\n'));
    assert.ok(formatted.includes('\nSideboard\n'));
  });
});

describe('Browser Local Deck & Card Storage', () => {
  it('saves, updates, deduplicates by name, lists newest-first, and deletes named decks', () => {
    const store = createMemoryStorage();
    assert.deepEqual(loadSavedDecks(store), []);

    const r1 = saveOrUpdateDeck(
      { name: 'Modern Broodscale', decklistText: MODERN_BROODSCALE_DECKLIST },
      store
    );
    assert.equal(r1.decks.length, 1);
    assert.equal(r1.saved.name, 'Modern Broodscale');

    // Saving another deck under the same name (case-insensitive) updates in place
    const r2 = saveOrUpdateDeck(
      { name: 'modern broodscale', decklistText: 'Deck\n60 Forest\n\nSideboard\n15 Mountain' },
      store
    );
    assert.equal(r2.decks.length, 1);
    assert.equal(r2.saved.id, r1.saved.id);
    assert.equal(countDecklistBreakdown(r2.saved.decklistText).sideboard, 15);

    const r3 = saveOrUpdateDeck(
      { name: 'Burn + SB', decklistText: 'Deck\n20 Mountain\n\nSideboard\n4 Plains' },
      store
    );
    assert.equal(r3.decks.length, 2);

    const reloaded = loadSavedDecks(store);
    assert.equal(reloaded.length, 2);

    const afterDelete = deleteSavedDeck(r1.saved.id, store);
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0].id, r3.saved.id);
  });

  it('persists custom cards with deduplication, active deck preferences, and survives corrupt JSON', () => {
    const store = createMemoryStorage();

    const customA: AtomicCard = {
      name: 'Basking Broodscale',
      manaCost: '{1}{G}',
      manaValue: 2,
      colors: ['G'],
      colorIdentity: ['G'],
      type: 'Creature — Eldrazi Lizard',
      types: ['Creature'],
      subtypes: ['Eldrazi', 'Lizard'],
      power: '2',
      toughness: '2',
      text: 'Devoid',
    };
    const customB: AtomicCard = {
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
      text: 'When Thought-Knot Seer enters, target opponent reveals their hand.',
    };

    upsertPersistedCustomCards([customA], store);
    upsertPersistedCustomCards([customA, customB], store);
    const loadedCards = loadPersistedCustomCards(store);
    assert.equal(loadedCards.length, 2);
    assert.ok(loadedCards.some((c) => c.name === 'Basking Broodscale'));
    assert.ok(loadedCards.some((c) => c.name === 'Thought-Knot Seer'));

    saveActiveDeckPrefs(
      { selectedDeck0Id: 'saved_123', customDeck0Text: 'Deck\n20 Forest' },
      store
    );
    saveActiveDeckPrefs({ selectedDeck1Id: 'simic_horizon' }, store);
    const prefs = loadActiveDeckPrefs(store);
    assert.equal(prefs.selectedDeck0Id, 'saved_123');
    assert.equal(prefs.selectedDeck1Id, 'simic_horizon');
    assert.equal(prefs.customDeck0Text, 'Deck\n20 Forest');

    // Corrupt JSON should never throw
    store.setItem(STORAGE_KEYS.SAVED_DECKS, '{broken-json');
    store.setItem(STORAGE_KEYS.CUSTOM_CARDS, 'not-an-array');
    store.setItem(STORAGE_KEYS.ACTIVE_DECK_PREFS, 'null');
    assert.deepEqual(loadSavedDecks(store), []);
    assert.deepEqual(loadPersistedCustomCards(store), []);
    assert.deepEqual(loadActiveDeckPrefs(store), {});
  });
});

describe('In-Match Sideboard Zone Engine Integration', () => {
  it('initializes sideboard separately from library/hand and supports moving cards between zones', () => {
    const mountain = findCardByName('Mountain');
    const forest = findCardByName('Forest');
    const island = findCardByName('Island');
    assert.ok(mountain && forest && island);

    const main0 = Array.from({ length: 20 }, () => mountain);
    const sb0 = [forest, forest, island];
    const main1 = Array.from({ length: 20 }, () => forest);
    const sb1 = [mountain];

    let state = createInitialGameState(main0, main1, {
      sideboard0: sb0,
      sideboard1: sb1,
      skipMulligan: true,
      startingPlayerId: 0,
    });

    // Mainboard total (hand + library) must equal 20, NOT 23
    assert.equal(
      state.players[0].hand.length + state.players[0].library.length,
      20
    );
    assert.equal(state.players[0].sideboard.length, 3);
    assert.equal(state.players[1].sideboard.length, 1);
    assert.ok(state.players[0].sideboard.every((c) => c.zone === 'sideboard'));

    // Move a sideboard card to hand (e.g. Wish effect or tabletop sandbox)
    const wishTarget = state.players[0].sideboard[0];
    state = applyGameAction(state, {
      type: 'SANDBOX_MOVE_CARD',
      instanceId: wishTarget.instanceId,
      toZone: 'hand',
    });

    assert.equal(state.players[0].sideboard.length, 2);
    assert.equal(state.players[0].hand.length, 8);
    const foundInHand = findCardAnywhere(state, wishTarget.instanceId);
    assert.equal(foundInHand?.zone, 'hand');
    assert.equal(foundInHand?.card.zone, 'hand');

    // Move it back into sideboard cleanly
    state = applyGameAction(state, {
      type: 'SANDBOX_MOVE_CARD',
      instanceId: wishTarget.instanceId,
      toZone: 'sideboard',
    });
    assert.equal(state.players[0].sideboard.length, 3);
    assert.equal(state.players[0].hand.length, 7);
    assert.equal(
      findCardAnywhere(state, wishTarget.instanceId)?.zone,
      'sideboard'
    );
  });
});
