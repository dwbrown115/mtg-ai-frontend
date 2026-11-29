import {
  countDecklistBreakdown,
  parseDecklistRawEntries,
  swapDecklistCard,
} from './deckPresets';
import { MatchFormat } from './types';

export interface MatchSeriesState {
  format: MatchFormat;
  gameNumber: number;
  wins: [number, number];
  gameWinners: Array<0 | 1>;
  lastGameLoserId: 0 | 1 | null;
  nextStartingPlayerId: 0 | 1;
  matchWinnerId: 0 | 1 | null;
  inSideboarding: boolean;
  /** Original registered Game 1 decklists (Main + Sideboard) for Restore G1 & post-match reset. */
  originalDecklists: [string, string];
  /** Current working decklists (Main + Sideboard) used for the upcoming game. */
  activeDecklists: [string, string];
  /** Per-seat sideboard confirmation flags (used for P2P & 2P inter-game readiness). */
  sideboardReady: [boolean, boolean];
}

export interface SideboardDeltaEntry {
  name: string;
  count: number;
}

export interface SideboardDiffSummary {
  broughtIn: SideboardDeltaEntry[];
  takenOut: SideboardDeltaEntry[];
  mainCount: number;
  sideboardCount: number;
  originalMainCount: number;
  originalSideboardCount: number;
  hasChanges: boolean;
}

export function winsRequiredForFormat(format: MatchFormat): number {
  return format === 'bo3' ? 2 : 1;
}

export function createMatchSeries(
  format: MatchFormat,
  deck0Text: string,
  deck1Text: string,
  startingPlayerId: 0 | 1 = 0
): MatchSeriesState {
  return {
    format,
    gameNumber: 1,
    wins: [0, 0],
    gameWinners: [],
    lastGameLoserId: null,
    nextStartingPlayerId: startingPlayerId,
    matchWinnerId: null,
    inSideboarding: false,
    originalDecklists: [deck0Text, deck1Text],
    activeDecklists: [deck0Text, deck1Text],
    sideboardReady: [false, false],
  };
}

/**
 * Records the winner of the current game, updates Bo3 score, determines if the match
 * is over or entering inter-game sideboarding, and assigns play/draw choice to the loser.
 */
export function recordGameResult(
  series: MatchSeriesState,
  winnerId: 0 | 1
): MatchSeriesState {
  // Prevent double-counting the same game
  if (series.gameWinners.length >= series.gameNumber) {
    return series;
  }

  const wins: [number, number] = [series.wins[0], series.wins[1]];
  wins[winnerId] += 1;

  const needed = winsRequiredForFormat(series.format);
  const matchWinnerId: 0 | 1 | null =
    wins[0] >= needed ? 0 : wins[1] >= needed ? 1 : null;
  const loserId: 0 | 1 = winnerId === 0 ? 1 : 0;

  return {
    ...series,
    wins,
    gameWinners: [...series.gameWinners, winnerId],
    lastGameLoserId: loserId,
    // Official MTG rule: loser of the previous game chooses play or draw (defaulting to Play)
    nextStartingPlayerId: loserId,
    matchWinnerId,
    inSideboarding: series.format === 'bo3' && matchWinnerId === null,
    sideboardReady: [false, false],
  };
}

/**
 * Moves 1 copy of `cardName` between Mainboard and Sideboard for `seat` inside the active Bo3 match.
 */
export function applySideboardSwapInSeries(
  series: MatchSeriesState,
  seat: 0 | 1,
  cardName: string,
  direction: 'to_sideboard' | 'to_mainboard'
): MatchSeriesState {
  const nextActive: [string, string] = [
    series.activeDecklists[0],
    series.activeDecklists[1],
  ];
  nextActive[seat] = swapDecklistCard(nextActive[seat], cardName, direction);

  const nextReady: [boolean, boolean] = [
    series.sideboardReady[0],
    series.sideboardReady[1],
  ];
  nextReady[seat] = false;

  return {
    ...series,
    activeDecklists: nextActive,
    sideboardReady: nextReady,
  };
}

/**
 * Replaces a seat's active decklist (e.g. when receiving a peer's sideboarded list in P2P).
 */
export function setSeatDecklistInSeries(
  series: MatchSeriesState,
  seat: 0 | 1,
  decklistText: string
): MatchSeriesState {
  const nextActive: [string, string] = [
    series.activeDecklists[0],
    series.activeDecklists[1],
  ];
  nextActive[seat] = decklistText;
  return {
    ...series,
    activeDecklists: nextActive,
  };
}

/**
 * Reverts a seat's active decklist back to their original Game 1 registered 60+15 configuration.
 */
export function restoreGame1Decklist(
  series: MatchSeriesState,
  seat: 0 | 1
): MatchSeriesState {
  const nextActive: [string, string] = [
    series.activeDecklists[0],
    series.activeDecklists[1],
  ];
  nextActive[seat] = series.originalDecklists[seat];

  const nextReady: [boolean, boolean] = [
    series.sideboardReady[0],
    series.sideboardReady[1],
  ];
  nextReady[seat] = false;

  return {
    ...series,
    activeDecklists: nextActive,
    sideboardReady: nextReady,
  };
}

export function setNextStarterInSeries(
  series: MatchSeriesState,
  startingPlayerId: 0 | 1
): MatchSeriesState {
  return {
    ...series,
    nextStartingPlayerId: startingPlayerId,
  };
}

export function markSeatSideboardReady(
  series: MatchSeriesState,
  seat: 0 | 1,
  ready = true
): MatchSeriesState {
  const nextReady: [boolean, boolean] = [
    series.sideboardReady[0],
    series.sideboardReady[1],
  ];
  nextReady[seat] = ready;
  return {
    ...series,
    sideboardReady: nextReady,
  };
}

/**
 * Transitions from inter-game sideboarding into the next game (Game 2 or Game 3).
 */
export function advanceToNextGame(
  series: MatchSeriesState,
  overrideStartingPlayerId?: 0 | 1
): MatchSeriesState {
  return {
    ...series,
    gameNumber: series.gameNumber + 1,
    nextStartingPlayerId:
      overrideStartingPlayerId ?? series.nextStartingPlayerId,
    inSideboarding: false,
    sideboardReady: [false, false],
  };
}

/**
 * Computes the exact cards brought in from sideboard vs taken out of mainboard compared to Game 1.
 */
export function computeSideboardDiff(
  originalText: string,
  currentText: string
): SideboardDiffSummary {
  const orig = parseDecklistRawEntries(originalText);
  const curr = parseDecklistRawEntries(currentText);

  const origMainMap = new Map<string, { name: string; count: number }>();
  for (const e of orig.main) {
    const key = e.name.toLowerCase();
    const prev = origMainMap.get(key);
    origMainMap.set(key, {
      name: prev?.name ?? e.name,
      count: (prev?.count ?? 0) + e.count,
    });
  }

  const currMainMap = new Map<string, { name: string; count: number }>();
  for (const e of curr.main) {
    const key = e.name.toLowerCase();
    const prev = currMainMap.get(key);
    currMainMap.set(key, {
      name: prev?.name ?? e.name,
      count: (prev?.count ?? 0) + e.count,
    });
  }

  const allKeys = new Set([...origMainMap.keys(), ...currMainMap.keys()]);
  const broughtIn: SideboardDeltaEntry[] = [];
  const takenOut: SideboardDeltaEntry[] = [];

  for (const key of allKeys) {
    const origEntry = origMainMap.get(key);
    const currEntry = currMainMap.get(key);
    const delta = (currEntry?.count ?? 0) - (origEntry?.count ?? 0);
    if (delta > 0) {
      broughtIn.push({ name: currEntry!.name, count: delta });
    } else if (delta < 0) {
      takenOut.push({ name: origEntry!.name, count: -delta });
    }
  }

  const origCounts = countDecklistBreakdown(originalText);
  const currCounts = countDecklistBreakdown(currentText);

  return {
    broughtIn,
    takenOut,
    mainCount: currCounts.main,
    sideboardCount: currCounts.sideboard,
    originalMainCount: origCounts.main,
    originalSideboardCount: origCounts.sideboard,
    hasChanges: broughtIn.length > 0 || takenOut.length > 0,
  };
}

/**
 * Validates a post-sideboard decklist against standard minimum deck size rules
 * (MTR 3.16: main deck may exceed original size, e.g. 61 cards, as long as it meets minimum).
 */
export function validateSideboardedDeck(
  originalText: string,
  currentText: string
): { valid: boolean; warning: string | null } {
  const origCounts = countDecklistBreakdown(originalText);
  const currCounts = countDecklistBreakdown(currentText);
  const minMain = Math.min(origCounts.main, 60);

  if (currCounts.main === 0) {
    return { valid: false, warning: 'Main deck cannot be empty.' };
  }
  if (currCounts.main < minMain) {
    return {
      valid: false,
      warning: `Main deck has ${currCounts.main} cards — needs at least ${minMain} cards (add ${minMain - currCounts.main} back from Sideboard).`,
    };
  }
  if (currCounts.main !== origCounts.main) {
    return {
      valid: true,
      warning: `Main deck is ${currCounts.main} cards (${currCounts.main > origCounts.main ? '+' : ''}${currCounts.main - origCounts.main} vs Game 1). Legal per MTR 3.16.`,
    };
  }
  return { valid: true, warning: null };
}
