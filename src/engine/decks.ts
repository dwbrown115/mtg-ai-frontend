import StandardAtomic from '../../jsonFiles/StandardAtomic.json';
import {
  countDecklistBreakdown,
  countDecklistCards,
  formatDecklistSections,
  parseDecklistRawEntries,
  PREBUILT_DECKS,
  PrebuiltDeck,
  swapDecklistCard,
} from './deckPresets';
import { IKORIA_CARDS } from './ikoriaCards';
import { LIBRARY_OPS_CARDS } from './libraryCards';
import {
  loadPersistedCustomCards,
  upsertPersistedCustomCards,
} from './localDeckStorage';
import { AtomicCard } from './types';
import { WOTC_ABILITY_CARDS } from './wotcAbilityCards';

export type { PrebuiltDeck };
export {
  PREBUILT_DECKS,
  countDecklistBreakdown,
  countDecklistCards,
  formatDecklistSections,
  parseDecklistRawEntries,
  swapDecklistCard,
};

const rawAtomicData = (
  StandardAtomic as unknown as { data: Record<string, AtomicCard[]> }
).data;

const runtimeCardRegistry = new Map<string, AtomicCard>();

for (const [cardName, printings] of Object.entries(rawAtomicData)) {
  if (Array.isArray(printings) && printings.length > 0) {
    runtimeCardRegistry.set(cardName.toLowerCase(), printings[0]);
  }
}

// Register Ikoria: Lair of Behemoths & CR 122 counter showcase cards
for (const ikoCard of IKORIA_CARDS) {
  runtimeCardRegistry.set(ikoCard.name.trim().toLowerCase(), ikoCard);
}

// Register iconic Look-at-Top / Reveal-Top / Reveal & Non-Reveal Search cards
for (const libCard of LIBRARY_OPS_CARDS) {
  const key = libCard.name.trim().toLowerCase();
  if (!runtimeCardRegistry.has(key)) {
    runtimeCardRegistry.set(key, libCard);
  }
}

// Register audited WotC ability showcase cards
for (const wotcCard of WOTC_ABILITY_CARDS) {
  const key = wotcCard.name.trim().toLowerCase();
  if (!runtimeCardRegistry.has(key)) {
    runtimeCardRegistry.set(key, wotcCard);
  }
}

// Hydrate any user-created or Scryfall-imported cards stored in localStorage
for (const savedCard of loadPersistedCustomCards()) {
  runtimeCardRegistry.set(savedCard.name.trim().toLowerCase(), savedCard);
}

export function getAllRegisteredCards(): AtomicCard[] {
  return Array.from(runtimeCardRegistry.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export function registerCustomCard(
  card: AtomicCard,
  options?: { persist?: boolean }
): void {
  runtimeCardRegistry.set(card.name.trim().toLowerCase(), card);
  if (options?.persist !== false) {
    upsertPersistedCustomCards([card]);
  }
}

export function findCardByName(name: string): AtomicCard | null {
  const key = name.trim().toLowerCase();
  const direct = runtimeCardRegistry.get(key);
  if (direct) return direct;

  // Partial front-face match (for split/DFC names like "Card A // Card B")
  for (const [k, card] of runtimeCardRegistry.entries()) {
    if (k.split(' // ')[0] === key) return card;
  }
  return null;
}

export function searchCards(query: string): AtomicCard[] {
  const q = query.trim().toLowerCase();
  const all = getAllRegisteredCards();
  if (!q) return all;
  return all.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.type.toLowerCase().includes(q) ||
      (c.text ?? '').toLowerCase().includes(q)
  );
}

export interface ScryfallCardPayload {
  name: string;
  mana_cost?: string;
  cmc?: number;
  colors?: string[];
  color_identity?: string[];
  type_line: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  keywords?: string[];
  set?: string;
  image_uris?: { art_crop?: string; normal?: string };
  card_faces?: Array<{
    name: string;
    mana_cost?: string;
    type_line?: string;
    oracle_text?: string;
    power?: string;
    toughness?: string;
    loyalty?: string;
    colors?: string[];
    image_uris?: { art_crop?: string };
  }>;
}

export function scryfallPayloadToAtomicCard(scry: ScryfallCardPayload): AtomicCard {
  const face = scry.card_faces?.[0];
  const typeLine = scry.type_line || face?.type_line || 'Artifact';
  const primaryFaceType = typeLine.split(' // ')[0].trim();
  const [leftTypes, rightSubtypes] = primaryFaceType
    .split('—')
    .map((s) => s.trim());
  const supertypes: string[] = [];
  const types: string[] = [];
  for (const word of leftTypes.split(/\s+/)) {
    if (['Basic', 'Legendary', 'Snow', 'World'].includes(word)) {
      supertypes.push(word);
    } else if (word) {
      types.push(word);
    }
  }
  const subtypes = rightSubtypes
    ? rightSubtypes.split(/\s+/).filter(Boolean)
    : [];

  return {
    name: scry.name,
    manaCost: scry.mana_cost ?? face?.mana_cost,
    manaValue: scry.cmc ?? 0,
    colors: scry.colors ?? face?.colors ?? [],
    colorIdentity: scry.color_identity ?? [],
    type: primaryFaceType,
    supertypes,
    types,
    subtypes,
    keywords: scry.keywords ?? [],
    text: scry.oracle_text ?? face?.oracle_text ?? '',
    power: scry.power ?? face?.power,
    toughness: scry.toughness ?? face?.toughness,
    loyalty: scry.loyalty ?? face?.loyalty,
    printings: scry.set ? [scry.set.toUpperCase()] : ['SCRY'],
    imageUrl: scry.image_uris?.art_crop ?? face?.image_uris?.art_crop,
  };
}

/**
 * Fetches a card live from Scryfall API if online and converts it into MTGJSON `AtomicCard` format,
 * persisting it to local storage so it remains available across page reloads.
 */
export async function fetchCardFromScryfall(
  cardNameOrQuery: string
): Promise<AtomicCard | null> {
  try {
    const url = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(
      cardNameOrQuery.trim()
    )}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const scry = (await res.json()) as ScryfallCardPayload;
    const atomic = scryfallPayloadToAtomicCard(scry);
    registerCustomCard(atomic, { persist: true });
    return atomic;
  } catch {
    return null;
  }
}

/**
 * Batch-fetches missing card names from Scryfall's `/cards/collection` endpoint (up to 75 per call),
 * registers them into the runtime card database, and persists them to localStorage.
 */
export async function fetchMissingCardsFromScryfall(
  names: string[]
): Promise<{ imported: AtomicCard[]; failed: string[] }> {
  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key) || findCardByName(trimmed)) continue;
    seen.add(key);
    uniqueNames.push(trimmed);
  }
  if (uniqueNames.length === 0) return { imported: [], failed: [] };

  const imported: AtomicCard[] = [];
  const notFoundFromBatch: string[] = [];

  // Scryfall `/cards/collection` accepts up to 75 identifiers per POST
  for (let i = 0; i < uniqueNames.length; i += 75) {
    const chunk = uniqueNames.slice(i, i + 75);
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifiers: chunk.map((name) => ({ name })),
        }),
      });
      if (!res.ok) {
        notFoundFromBatch.push(...chunk);
        continue;
      }
      const payload = (await res.json()) as {
        data?: ScryfallCardPayload[];
        not_found?: Array<{ name?: string }>;
      };
      for (const scry of payload.data ?? []) {
        const atomic = scryfallPayloadToAtomicCard(scry);
        runtimeCardRegistry.set(atomic.name.trim().toLowerCase(), atomic);
        imported.push(atomic);
      }
      for (const nf of payload.not_found ?? []) {
        if (nf.name) notFoundFromBatch.push(nf.name);
      }
    } catch {
      notFoundFromBatch.push(...chunk);
    }
  }

  // Fuzzy fallback for any cards whose spelling/DFC front-face didn't match exact collection lookup
  const failed: string[] = [];
  for (const name of notFoundFromBatch) {
    if (findCardByName(name)) continue;
    const card = await fetchCardFromScryfall(name);
    if (card) {
      imported.push(card);
    } else {
      failed.push(name);
    }
  }

  if (imported.length > 0) {
    upsertPersistedCustomCards(imported);
  }

  return { imported, failed };
}

export interface ParsedDeckEntry {
  name: string;
  count: number;
  card: AtomicCard | null;
}

export interface DeckParseResult {
  /** Mainboard cards (alias of `mainboard` for backward compatibility). */
  cards: AtomicCard[];
  mainboard: AtomicCard[];
  sideboard: AtomicCard[];
  mainEntries: ParsedDeckEntry[];
  sideboardEntries: ParsedDeckEntry[];
  /** Deduplicated unrecognized card names across both mainboard and sideboard. */
  missingNames: string[];
  mainMissingNames: string[];
  sideboardMissingNames: string[];
}

/**
 * Parses MTG Arena, MTGO, Moxfield, and inline single-line decklists into separate
 * `mainboard` (`cards`) and `sideboard` pools while tracking missing card names per section.
 */
export function parseDecklistText(deckText: string): DeckParseResult {
  const sections = parseDecklistRawEntries(deckText);

  const mainboard: AtomicCard[] = [];
  const sideboard: AtomicCard[] = [];
  const mainEntries: ParsedDeckEntry[] = [];
  const sideboardEntries: ParsedDeckEntry[] = [];
  const mainMissingSet = new Set<string>();
  const sbMissingSet = new Set<string>();
  const allMissingSet = new Set<string>();

  const consolidateSection = (
    rawList: Array<{ count: number; name: string }>,
    targetCards: AtomicCard[],
    targetEntries: ParsedDeckEntry[],
    sectionMissing: Set<string>
  ) => {
    const entryIndexByKey = new Map<string, number>();
    for (const raw of rawList) {
      const found = findCardByName(raw.name);
      const displayName = found ? found.name : raw.name;
      const key = displayName.toLowerCase();

      if (found) {
        for (let i = 0; i < raw.count; i++) targetCards.push(found);
      } else {
        sectionMissing.add(raw.name);
        allMissingSet.add(raw.name);
      }

      const existingIdx = entryIndexByKey.get(key);
      if (existingIdx !== undefined) {
        targetEntries[existingIdx] = {
          ...targetEntries[existingIdx],
          count: targetEntries[existingIdx].count + raw.count,
        };
      } else {
        entryIndexByKey.set(key, targetEntries.length);
        targetEntries.push({
          name: displayName,
          count: raw.count,
          card: found,
        });
      }
    }
  };

  consolidateSection(sections.main, mainboard, mainEntries, mainMissingSet);
  consolidateSection(sections.sideboard, sideboard, sideboardEntries, sbMissingSet);

  return {
    cards: mainboard,
    mainboard,
    sideboard,
    mainEntries,
    sideboardEntries,
    missingNames: Array.from(allMissingSet),
    mainMissingNames: Array.from(mainMissingSet),
    sideboardMissingNames: Array.from(sbMissingSet),
  };
}
