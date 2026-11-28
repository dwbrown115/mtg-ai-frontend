export interface PrebuiltDeck {
  id: string;
  name: string;
  colors: string[];
  archetype: string;
  description: string;
  decklistText: string;
}

export interface RawDeckEntry {
  count: number;
  name: string;
}

export interface RawDeckSections {
  main: RawDeckEntry[];
  sideboard: RawDeckEntry[];
}

function cleanCardLine(line: string): RawDeckEntry | null {
  // Strip Arena set code suffix e.g. "4 Lightning Bolt (STA) 42" -> "4 Lightning Bolt"
  // Also strip optional foil/tag markers like *F*
  const cleaned = line
    .replace(/\s+\([A-Z0-9]{2,6}\)\s*[A-Za-z0-9-]*.*$/i, '')
    .replace(/\s+\*[A-Z]+\*\s*$/i, '')
    .trim();
  if (!cleaned) return null;
  const m = cleaned.match(/^(\d+)x?\s+(.+)$/i);
  const count = m ? Math.min(60, Math.max(1, parseInt(m[1], 10))) : 1;
  const name = (m ? m[2] : cleaned).trim();
  if (!name) return null;
  return { count, name };
}

/**
 * Parses Arena/MTGO/Moxfield/inline decklists into separate `main` and `sideboard` sections.
 * Recognizes `Deck`, `Main`, `Mainboard`, `Main Deck`, `Sideboard`, `SB`, `Companion`,
 * `Commander`, `Maybeboard` headers as well as `SB: <count> <name>` inline prefixes.
 */
export function parseDecklistRawEntries(deckText: string): RawDeckSections {
  const main: RawDeckEntry[] = [];
  const sideboard: RawDeckEntry[] = [];

  const rawLines = deckText.split(/\r?\n/).map((l) => l.trim());
  const nonEmptyLines = rawLines.filter((l) => l.length > 0 && !l.startsWith('//') && !l.startsWith('#'));

  // Detect legacy inline single-line format like "30 Plains 30 Mountain"
  if (
    nonEmptyLines.length === 1 &&
    !/^(deck|main|mainboard|main\s+deck|sideboard|sb|commander|companion|maybeboard):?$/i.test(
      nonEmptyLines[0]
    ) &&
    !/^sb:\s*/i.test(nonEmptyLines[0]) &&
    (nonEmptyLines[0].match(/\b\d+\s+[A-Za-z]/g)?.length ?? 0) > 1
  ) {
    const inlineRegex = /(\d+)\s+([A-Za-z',-\s]+?)(?=\s+\d+\s+[A-Za-z]|$)/g;
    let m: RegExpExecArray | null;
    while ((m = inlineRegex.exec(nonEmptyLines[0])) !== null) {
      const count = Math.min(60, Math.max(1, parseInt(m[1], 10)));
      const name = m[2].trim();
      if (name) main.push({ count, name });
    }
    return { main, sideboard };
  }

  let currentSection: 'main' | 'sideboard' | 'ignore' = 'main';

  for (const line of nonEmptyLines) {
    // Section header detection
    if (/^(deck|main|mainboard|main\s+deck|commander):?$/i.test(line)) {
      currentSection = 'main';
      continue;
    }
    if (/^(sideboard|sb|companion):?$/i.test(line)) {
      currentSection = 'sideboard';
      continue;
    }
    if (/^(maybeboard|considering|tokens?):?$/i.test(line)) {
      currentSection = 'ignore';
      continue;
    }
    if (currentSection === 'ignore') {
      continue;
    }

    // Inline "SB: 2 Thought-Knot Seer" prefix
    const sbPrefix = line.match(/^sb:\s*(.+)$/i);
    if (sbPrefix) {
      const entry = cleanCardLine(sbPrefix[1]);
      if (entry) sideboard.push(entry);
      continue;
    }

    const entry = cleanCardLine(line);
    if (!entry) continue;
    if (currentSection === 'sideboard') {
      sideboard.push(entry);
    } else {
      main.push(entry);
    }
  }

  return { main, sideboard };
}

export function countDecklistBreakdown(deckText: string): {
  main: number;
  sideboard: number;
} {
  const sections = parseDecklistRawEntries(deckText);
  return {
    main: sections.main.reduce((sum, e) => sum + e.count, 0),
    sideboard: sections.sideboard.reduce((sum, e) => sum + e.count, 0),
  };
}

export function countDecklistCards(deckText: string): number {
  return countDecklistBreakdown(deckText).main;
}

function consolidateRawEntries(entries: RawDeckEntry[]): RawDeckEntry[] {
  const out: RawDeckEntry[] = [];
  const indexByKey = new Map<string, number>();
  for (const e of entries) {
    if (e.count <= 0) continue;
    const key = e.name.trim().toLowerCase();
    const idx = indexByKey.get(key);
    if (idx !== undefined) {
      out[idx] = { ...out[idx], count: out[idx].count + e.count };
    } else {
      indexByKey.set(key, out.length);
      out.push({ count: e.count, name: e.name.trim() });
    }
  }
  return out;
}

export function formatDecklistSections(
  mainEntries: RawDeckEntry[],
  sideboardEntries: RawDeckEntry[]
): string {
  const main = consolidateRawEntries(mainEntries);
  const sb = consolidateRawEntries(sideboardEntries);
  const lines: string[] = [];
  if (sb.length > 0) {
    lines.push('Deck');
  }
  for (const e of main) {
    lines.push(`${e.count} ${e.name}`);
  }
  if (sb.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('Sideboard');
    for (const e of sb) {
      lines.push(`${e.count} ${e.name}`);
    }
  }
  return lines.join('\n');
}

export function swapDecklistCard(
  deckText: string,
  cardName: string,
  direction: 'to_sideboard' | 'to_mainboard',
  qty = 1
): string {
  const sections = parseDecklistRawEntries(deckText);
  const main = consolidateRawEntries(sections.main);
  const sb = consolidateRawEntries(sections.sideboard);
  const key = cardName.trim().toLowerCase();

  const source = direction === 'to_sideboard' ? main : sb;
  const target = direction === 'to_sideboard' ? sb : main;

  const srcIdx = source.findIndex((e) => e.name.trim().toLowerCase() === key);
  if (srcIdx < 0) return deckText;

  const moveCount = Math.min(Math.max(1, qty), source[srcIdx].count);
  const canonicalName = source[srcIdx].name;

  source[srcIdx] = { ...source[srcIdx], count: source[srcIdx].count - moveCount };
  const nextSource = source.filter((e) => e.count > 0);

  const dstIdx = target.findIndex((e) => e.name.trim().toLowerCase() === key);
  const nextTarget = [...target];
  if (dstIdx >= 0) {
    nextTarget[dstIdx] = {
      ...nextTarget[dstIdx],
      count: nextTarget[dstIdx].count + moveCount,
    };
  } else {
    nextTarget.push({ count: moveCount, name: canonicalName });
  }

  return direction === 'to_sideboard'
    ? formatDecklistSections(nextSource, nextTarget)
    : formatDecklistSections(nextTarget, nextSource);
}

export const PREBUILT_DECKS: PrebuiltDeck[] = [
  {
    id: 'boros_valor',
    name: 'Boros Valor',
    colors: ['R', 'W'],
    archetype: 'Aggro · Burn & Prowess',
    description:
      'Fast haste threats, prowess monks, token reinforcements, and direct burn.',
    decklistText: `4 Monastery Swiftspear
4 Healer's Hawk
4 Savannah Lions
4 Skyknight Vanguard
4 Viashino Pyromancer
3 Inspiring Overseer
2 Serra Angel
2 Chandra, Torch of Defiance
4 Lightning Bolt
4 Lightning Helix
3 Raise the Alarm
2 Swords to Plowshares
4 Sacred Foundry
2 Evolving Wilds
7 Mountain
7 Plains`,
  },
  {
    id: 'simic_horizon',
    name: 'Simic Horizon',
    colors: ['G', 'U'],
    archetype: 'Ramp · Tempo & Flyers',
    description:
      'Accelerate mana with Llanowar Elves and Growth Spiral into Hydroid Krasis and Dreadmaw.',
    decklistText: `4 Llanowar Elves
3 Spectral Sailor
4 Elvish Visionary
3 Cloudkin Seer
3 Thrashing Brontodon
2 Questing Beast
3 Hydroid Krasis
2 Air Elemental
2 Colossal Dreadmaw
4 Opt
4 Growth Spiral
3 Counterspell
3 Unsummon
4 Breeding Pool
2 Evolving Wilds
8 Forest
6 Island`,
  },
  {
    id: 'golgari_rotwood',
    name: 'Golgari Rotwood',
    colors: ['B', 'G'],
    archetype: 'Midrange · Deathtouch & Removal',
    description:
      'Grind out board advantage with deathtouch lifelinkers, ETB removal, and Doom Whisperer.',
    decklistText: `4 Llanowar Elves
3 Vampire Cutthroat
4 Gifted Aetherborn
3 Elvish Visionary
3 Phyrexian Rager
2 Reclamation Sage
3 Ravenous Chupacabra
2 Solemn Simulacrum
2 Questing Beast
2 Doom Whisperer
3 Murder
3 Putrefy
2 Sign in Blood
2 Giant Growth
4 Overgrown Tomb
2 Evolving Wilds
8 Swamp
8 Forest`,
  },
  {
    id: 'azorius_skies',
    name: 'Azorius Skies',
    colors: ['W', 'U'],
    archetype: 'Control · Skies & Blink Value',
    description:
      'Control the stack, draw cards with flying creatures, and close the game with Serra Angel and Teferi.',
    decklistText: `4 Healer's Hawk
3 Spectral Sailor
4 Spirited Companion
4 Cloudkin Seer
4 Inspiring Overseer
3 Serra Angel
2 Air Elemental
2 Teferi, Time Raveler
4 Swords to Plowshares
4 Counterspell
3 Opt
1 Divination
1 Control Magic
1 Day of Judgment
4 Hallowed Fountain
2 Evolving Wilds
7 Plains
7 Island`,
  },
  {
    id: 'time_spiral_classics',
    name: 'Time Spiral Classics',
    colors: ['B', 'R', 'W'],
    archetype: 'Historical · Rituals, Flashback & Reanimator',
    description:
      'Spanning Alpha to Innistrad: Black Lotus, Dark Ritual, Hymn to Tourach, Reanimate, Lingering Souls, Firebolt, and Fireball.',
    decklistText: `1 Black Lotus
4 Dark Ritual
4 Swords to Plowshares
3 Hymn to Tourach
3 Hypnotic Specter
2 Reanimate
2 Gravedigger
3 Lingering Souls
2 Firebolt
1 Act of Treason
2 Burst Lightning
1 Demonic Tutor
2 Doom Blade
2 Boros Charm
2 Fireball
3 Blood Artist
1 Nightmare
2 Forgotten Cave
4 Sacred Foundry
2 Evolving Wilds
6 Swamp
4 Mountain
4 Plains`,
  },
  {
    id: 'relics_and_sagas',
    name: 'Relics, Auras & Sagas',
    colors: ['G', 'W'],
    archetype: 'Historical · Equipment, Kicker, Fight & Sagas',
    description:
      'Mirrodin to Dominaria: Rancor, Bonesplitter, Loxodon Warhammer, History of Benalia, Elvish Archdruid, Untamed Kavu, and Prey Upon.',
    decklistText: `4 Birds of Paradise
4 Llanowar Elves
3 Elvish Archdruid
3 Elvish Visionary
3 Savannah Lions
3 Untamed Kavu
2 Serra Angel
2 Beanstalk Giant
2 Endless One
3 Rancor
2 Pacifism
2 Bonesplitter
2 Loxodon Warhammer
3 History of Benalia
2 Prey Upon
2 Beast Within
2 Evolving Wilds
8 Forest
8 Plains`,
  },
  {
    id: 'ikoria_behemoths',
    name: 'Ikoria Behemoths',
    colors: ['W', 'B', 'G'],
    archetype: 'Ikoria · Keyword Counters & The Ozolith',
    description:
      'Ikoria: Lair of Behemoths showcase with Crystalline Giant, Luminous Broodmoth, The Ozolith, Heartless Act, Vivien, and CR 122 keyword & shield counters.',
    decklistText: `Deck
4 Crystalline Giant
3 Luminous Broodmoth
3 The Ozolith
3 Hornbash Mentor
3 Duskfang Mentor
3 Splendor Mare
2 Titanoth Rex
1 Void Beckoner
2 Vivien, Monsters' Advocate
3 Heartless Act
2 Call of the Death-Dweller
2 Spontaneous Flight
2 Fully Grown
2 Unexpected Fangs
3 Boon of Safety
4 Indatha Triome
6 Plains
6 Swamp
6 Forest

Sideboard
1 Heartless Act
1 Call of the Death-Dweller
1 Luminous Broodmoth
1 Void Beckoner
1 Boon of Safety
1 Spontaneous Flight`,
  },
];
