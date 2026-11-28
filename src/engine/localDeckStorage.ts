import { AtomicCard } from './types';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SavedDeck {
  id: string;
  name: string;
  decklistText: string;
  updatedAt: number;
}

export interface ActiveDeckPrefs {
  selectedDeck0Id?: string;
  selectedDeck1Id?: string;
  customDeck0Text?: string;
  customDeck1Text?: string;
}

export const STORAGE_KEYS = {
  SAVED_DECKS: 'aetherforge.v1.savedDecks',
  CUSTOM_CARDS: 'aetherforge.v1.customCards',
  ACTIVE_DECK_PREFS: 'aetherforge.v1.deckPrefs',
} as const;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function safeReadJson<T>(storage: StorageLike | null, key: string, fallback: T): T {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(storage: StorageLike | null, key: string, value: unknown): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isValidSavedDeck(value: unknown): value is SavedDeck {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.decklistText === 'string' &&
    typeof obj.updatedAt === 'number'
  );
}

function isValidAtomicCard(value: unknown): value is AtomicCard {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.type === 'string' &&
    Array.isArray(obj.types)
  );
}

export function loadSavedDecks(storage?: StorageLike | null): SavedDeck[] {
  const store = resolveStorage(storage);
  const parsed = safeReadJson<unknown>(store, STORAGE_KEYS.SAVED_DECKS, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isValidSavedDeck)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function persistSavedDecks(
  decks: SavedDeck[],
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  return safeWriteJson(store, STORAGE_KEYS.SAVED_DECKS, decks);
}

export function saveOrUpdateDeck(
  input: { id?: string; name: string; decklistText: string },
  storage?: StorageLike | null
): { saved: SavedDeck; decks: SavedDeck[] } {
  const existing = loadSavedDecks(storage);
  const trimmedName = input.name.trim() || 'Untitled Imported Deck';
  const now = Date.now();

  const existingById = input.id
    ? existing.find((d) => d.id === input.id)
    : undefined;
  const existingByName = !existingById
    ? existing.find(
        (d) => d.name.trim().toLowerCase() === trimmedName.toLowerCase()
      )
    : undefined;
  const target = existingById ?? existingByName;

  const saved: SavedDeck = {
    id:
      target?.id ??
      `saved_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmedName,
    decklistText: input.decklistText,
    updatedAt: now,
  };

  const nextDecks = [
    saved,
    ...existing.filter((d) => d.id !== saved.id),
  ];
  persistSavedDecks(nextDecks, storage);
  return { saved, decks: nextDecks };
}

export function deleteSavedDeck(
  id: string,
  storage?: StorageLike | null
): SavedDeck[] {
  const next = loadSavedDecks(storage).filter((d) => d.id !== id);
  persistSavedDecks(next, storage);
  return next;
}

export function loadPersistedCustomCards(
  storage?: StorageLike | null
): AtomicCard[] {
  const store = resolveStorage(storage);
  const parsed = safeReadJson<unknown>(store, STORAGE_KEYS.CUSTOM_CARDS, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isValidAtomicCard);
}

export function persistCustomCards(
  cards: AtomicCard[],
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  const byName = new Map<string, AtomicCard>();
  for (const card of cards) {
    if (isValidAtomicCard(card)) {
      byName.set(card.name.trim().toLowerCase(), card);
    }
  }
  return safeWriteJson(
    store,
    STORAGE_KEYS.CUSTOM_CARDS,
    Array.from(byName.values())
  );
}

export function upsertPersistedCustomCards(
  cardsToAdd: AtomicCard[],
  storage?: StorageLike | null
): AtomicCard[] {
  if (cardsToAdd.length === 0) return loadPersistedCustomCards(storage);
  const existing = loadPersistedCustomCards(storage);
  const byName = new Map<string, AtomicCard>();
  for (const c of existing) {
    byName.set(c.name.trim().toLowerCase(), c);
  }
  for (const c of cardsToAdd) {
    if (isValidAtomicCard(c)) {
      byName.set(c.name.trim().toLowerCase(), c);
    }
  }
  const merged = Array.from(byName.values());
  persistCustomCards(merged, storage);
  return merged;
}

export function loadActiveDeckPrefs(
  storage?: StorageLike | null
): ActiveDeckPrefs {
  const store = resolveStorage(storage);
  const parsed = safeReadJson<unknown>(store, STORAGE_KEYS.ACTIVE_DECK_PREFS, {});
  if (!parsed || typeof parsed !== 'object') return {};
  const obj = parsed as Record<string, unknown>;
  const prefs: ActiveDeckPrefs = {};
  if (typeof obj.selectedDeck0Id === 'string') {
    prefs.selectedDeck0Id = obj.selectedDeck0Id;
  }
  if (typeof obj.selectedDeck1Id === 'string') {
    prefs.selectedDeck1Id = obj.selectedDeck1Id;
  }
  if (typeof obj.customDeck0Text === 'string') {
    prefs.customDeck0Text = obj.customDeck0Text;
  }
  if (typeof obj.customDeck1Text === 'string') {
    prefs.customDeck1Text = obj.customDeck1Text;
  }
  return prefs;
}

export function saveActiveDeckPrefs(
  patch: Partial<ActiveDeckPrefs>,
  storage?: StorageLike | null
): ActiveDeckPrefs {
  const current = loadActiveDeckPrefs(storage);
  const next: ActiveDeckPrefs = { ...current, ...patch };
  const store = resolveStorage(storage);
  safeWriteJson(store, STORAGE_KEYS.ACTIVE_DECK_PREFS, next);
  return next;
}
