import { cardHasSubtype, getEffectiveColors } from './abilities';
import { AtomicCard, QuantityExpr } from './types';

export type LibraryFilterKind =
  | 'any'
  | 'colorless'
  | 'permanent'
  | 'nonland'
  | 'nonland_permanent'
  | 'land'
  | 'basic_land'
  | 'nonbasic_land'
  | 'creature'
  | 'artifact'
  | 'enchantment'
  | 'planeswalker'
  | 'instant'
  | 'sorcery'
  | 'artifact_or_enchantment'
  | 'instant_or_sorcery'
  | 'creature_or_land'
  | 'creature_or_planeswalker'
  | 'creature_or_artifact'
  | 'creature_or_enchantment'
  | 'custom_types'
  | 'subtype';

export interface LibraryCardFilter {
  kind: LibraryFilterKind;
  cardTypes?: string[];
  subtypes?: string[];
  basicOnly?: boolean;
  maxManaValue?: number;
  exactManaCosts?: string[];
  label: string;
}

export type LegacySearchFilter =
  | 'basic_land'
  | 'creature'
  | 'artifact_or_enchantment'
  | 'any';

export type LookTopRestDestination =
  | 'bottom_of_library'
  | 'graveyard'
  | 'top_of_library'
  | 'exile';

export type LibraryPickDestination = 'battlefield' | 'hand' | 'top_of_library' | 'graveyard';

export interface ParsedLookTopEffect {
  type: 'LOOK_TOP_LIBRARY';
  count: QuantityExpr;
  revealAll: boolean;
  pickCount: number;
  pickOptional: boolean;
  pickFilter: LibraryCardFilter;
  pickDestination: LibraryPickDestination;
  entersTapped?: boolean;
  revealPicked: boolean;
  restDestination: LookTopRestDestination;
}

export interface ParsedSearchLibraryEffect {
  type: 'SEARCH_LIBRARY';
  filter: LibraryCardFilter;
  destination: LibraryPickDestination;
  entersTapped?: boolean;
  reveal: boolean;
  optionalFailToFind: boolean;
}

const BASIC_LAND_NAMES = new Set([
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
  'Wastes',
]);

const PERMANENT_TYPES = new Set([
  'Creature',
  'Artifact',
  'Enchantment',
  'Land',
  'Planeswalker',
  'Battle',
]);

const COUNT_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseSmallCount(raw: string | undefined, fallback = 1): number {
  if (!raw) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10);
  if (COUNT_WORDS[trimmed] !== undefined) return COUNT_WORDS[trimmed];
  return fallback;
}

function parseTopQuantity(raw: string): QuantityExpr {
  const cleaned = raw.trim();
  if (/^x$/i.test(cleaned)) {
    return 'X';
  }
  return parseSmallCount(cleaned, 3);
}

export function normalizeLibraryFilter(
  filter: LibraryCardFilter | LegacySearchFilter
): LibraryCardFilter {
  if (typeof filter !== 'string') return filter;
  switch (filter) {
    case 'basic_land':
      return { kind: 'basic_land', label: 'basic land card' };
    case 'creature':
      return { kind: 'creature', label: 'creature card' };
    case 'artifact_or_enchantment':
      return {
        kind: 'artifact_or_enchantment',
        label: 'artifact or enchantment card',
      };
    case 'any':
    default:
      return { kind: 'any', label: 'card' };
  }
}

export function isBasicLandCard(card: AtomicCard): boolean {
  return (
    card.types.includes('Land') &&
    (Boolean(card.supertypes?.includes('Basic')) ||
      Boolean(card.type?.toLowerCase().includes('basic')) ||
      BASIC_LAND_NAMES.has(card.name))
  );
}

export function matchesLibraryFilter(
  card: AtomicCard,
  rawFilter: LibraryCardFilter | LegacySearchFilter
): boolean {
  const filter = normalizeLibraryFilter(rawFilter);

  if (
    filter.maxManaValue !== undefined &&
    (card.manaValue ?? 0) > filter.maxManaValue
  ) {
    return false;
  }

  if (filter.exactManaCosts && filter.exactManaCosts.length > 0) {
    const cardCost = (card.manaCost ?? '').trim().toUpperCase();
    if (!filter.exactManaCosts.includes(cardCost)) {
      return false;
    }
  }

  if (filter.basicOnly && !isBasicLandCard(card)) {
    return false;
  }

  switch (filter.kind) {
    case 'any':
      return true;
    case 'colorless':
      // Per CR 105.2c / 202.2 / 702.114 (Devoid), cards with no effective colors are colorless.
      return getEffectiveColors(card).length === 0;
    case 'permanent':
      return card.types.some((t) => PERMANENT_TYPES.has(t));
    case 'nonland':
      return !card.types.includes('Land');
    case 'nonland_permanent':
      return (
        !card.types.includes('Land') &&
        card.types.some((t) => PERMANENT_TYPES.has(t))
      );
    case 'land':
      return card.types.includes('Land');
    case 'basic_land':
      return isBasicLandCard(card);
    case 'nonbasic_land':
      return card.types.includes('Land') && !isBasicLandCard(card);
    case 'creature':
      return card.types.includes('Creature');
    case 'artifact':
      return card.types.includes('Artifact');
    case 'enchantment':
      return card.types.includes('Enchantment');
    case 'planeswalker':
      return card.types.includes('Planeswalker');
    case 'instant':
      return card.types.includes('Instant');
    case 'sorcery':
      return card.types.includes('Sorcery');
    case 'artifact_or_enchantment':
      return (
        card.types.includes('Artifact') || card.types.includes('Enchantment')
      );
    case 'instant_or_sorcery':
      return card.types.includes('Instant') || card.types.includes('Sorcery');
    case 'creature_or_land':
      return card.types.includes('Creature') || card.types.includes('Land');
    case 'creature_or_planeswalker':
      return (
        card.types.includes('Creature') || card.types.includes('Planeswalker')
      );
    case 'creature_or_artifact':
      return card.types.includes('Creature') || card.types.includes('Artifact');
    case 'creature_or_enchantment':
      return (
        card.types.includes('Creature') || card.types.includes('Enchantment')
      );
    case 'custom_types':
      return Boolean(
        filter.cardTypes?.some((t) => card.types.includes(t))
      );
    case 'subtype':
      return Boolean(
        filter.subtypes?.some(
          (sub) =>
            cardHasSubtype(card, sub) ||
            card.name.toLowerCase() === sub.toLowerCase()
        )
      );
    default:
      return true;
  }
}

const KNOWN_CARD_TYPES: Array<[RegExp, string]> = [
  [/\bcreatures?\b/i, 'Creature'],
  [/\bartifacts?\b/i, 'Artifact'],
  [/\benchantments?\b/i, 'Enchantment'],
  [/\bplaneswalkers?\b/i, 'Planeswalker'],
  [/\binstants?\b/i, 'Instant'],
  [/\bsorcer(?:y|ies)\b/i, 'Sorcery'],
  [/\blands?\b/i, 'Land'],
  [/\bbattles?\b/i, 'Battle'],
];

const KNOWN_SUBTYPES = [
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
  'Desert',
  'Gate',
  'Locus',
  'Sphere',
  'Urza',
  'Aura',
  'Equipment',
  'Vehicle',
  'Saga',
  'Elf',
  'Goblin',
  'Zombie',
  'Vampire',
  'Dragon',
  'Angel',
  'Demon',
  'Eldrazi',
  'Wizard',
  'Warrior',
  'Soldier',
  'Knight',
  'Merfolk',
  'Human',
  'Beast',
  'Elemental',
  'Spirit',
  'Sliver',
  'Dinosaur',
  'Cat',
  'Mutant',
];

function formatFilterSuffix(maxMv?: number, exactManaCosts?: string[]): string {
  const parts: string[] = [];
  if (maxMv !== undefined) parts.push(`MV ≤ ${maxMv}`);
  if (exactManaCosts && exactManaCosts.length > 0) {
    parts.push(`mana cost ${exactManaCosts.join(' or ')}`);
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

export function parseLibraryFilterPhrase(phrase: string): LibraryCardFilter {
  const clean = phrase
    .replace(/^(?:up\s+to\s+)?(?:a|an|one|two|three|four|five|any\s+number\s+of|\d+)\s+/i, '')
    .replace(/\s+cards?$/i, '')
    .trim();
  const lower = clean.toLowerCase();

  let maxManaValue: number | undefined;
  const mvMatch = lower.match(
    /(?:with\s+)?(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+less/i
  );
  if (mvMatch) {
    maxManaValue = parseInt(mvMatch[1], 10);
  } else {
    const exactMvMatch = lower.match(
      /(?:with\s+)?(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\b/i
    );
    if (exactMvMatch) {
      maxManaValue = parseInt(exactMvMatch[1], 10);
    }
  }

  let exactManaCosts: string[] | undefined;
  const exactCostMatch = clean.match(
    /\bwith\s+mana\s+cost\s+(\{[^}]+\}(?:\{[^}]+\})*(?:\s+or\s+\{[^}]+\}(?:\{[^}]+\})*)*)/i
  );
  if (exactCostMatch) {
    exactManaCosts = exactCostMatch[1]
      .split(/\s+or\s+/i)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
  }

  const core = lower
    .replace(/\s+with\s+(?:mana\s+value|converted\s+mana\s+cost|mana\s+cost).*$/i, '')
    .replace(/\s+cards?$/i, '')
    .trim();
  const mvSuffix = formatFilterSuffix(maxManaValue, exactManaCosts);
  const costFields = {
    ...(maxManaValue !== undefined ? { maxManaValue } : {}),
    ...(exactManaCosts && exactManaCosts.length > 0 ? { exactManaCosts } : {}),
  };

  if (!core || core === 'card' || core === 'cards' || core === 'of them') {
    return { kind: 'any', ...costFields, label: `card${mvSuffix}` };
  }

  if (/\bcolorless\b/.test(core)) {
    return {
      kind: 'colorless',
      maxManaValue,
      label: `colorless card${mvSuffix}`,
    };
  }

  if (/\bnonland\s+permanent\b/.test(core)) {
    return {
      kind: 'nonland_permanent',
      maxManaValue,
      label: `nonland permanent card${mvSuffix}`,
    };
  }

  if (/\bpermanent\b/.test(core)) {
    return {
      kind: 'permanent',
      maxManaValue,
      label: `permanent card${mvSuffix}`,
    };
  }

  if (/\bnonbasic\s+land\b/.test(core)) {
    return {
      kind: 'nonbasic_land',
      maxManaValue,
      label: `nonbasic land card${mvSuffix}`,
    };
  }

  // Subtypes (e.g. "Forest", "Plains or Island", "basic Forest", "Aura or Equipment", "Eldrazi")
  const matchedSubtypes = KNOWN_SUBTYPES.filter((sub) =>
    new RegExp(`\\b${sub}s?\\b`, 'i').test(core)
  );
  if (matchedSubtypes.length > 0 && !/\bnon-/.test(core)) {
    const basicOnly = /\bbasic\b/.test(core);
    const labelBase = `${basicOnly ? 'basic ' : ''}${matchedSubtypes.join(' or ')} card${mvSuffix}`;
    return {
      kind: 'subtype',
      subtypes: matchedSubtypes,
      basicOnly,
      maxManaValue,
      label: labelBase,
    };
  }

  if (/\bbasic\s+land\b/.test(core)) {
    return {
      kind: 'basic_land',
      maxManaValue,
      label: `basic land card${mvSuffix}`,
    };
  }

  if (/\bnonland\b/.test(core)) {
    return {
      kind: 'nonland',
      maxManaValue,
      label: `nonland card${mvSuffix}`,
    };
  }

  // Multiple card types (e.g. "creature, land, or planeswalker" / "instant or sorcery")
  const matchedTypes = KNOWN_CARD_TYPES.filter(([re]) => re.test(core)).map(
    ([, t]) => t
  );
  if (matchedTypes.length === 1) {
    const t = matchedTypes[0];
    const kindMap: Record<string, LibraryFilterKind> = {
      Creature: 'creature',
      Artifact: 'artifact',
      Enchantment: 'enchantment',
      Planeswalker: 'planeswalker',
      Instant: 'instant',
      Sorcery: 'sorcery',
      Land: 'land',
    };
    const k = kindMap[t] ?? 'custom_types';
    return {
      kind: k,
      cardTypes: k === 'custom_types' ? [t] : undefined,
      ...costFields,
      label: `${t.toLowerCase()} card${mvSuffix}`,
    };
  }
  if (matchedTypes.length === 2) {
    const set = new Set(matchedTypes);
    if (set.has('Artifact') && set.has('Enchantment')) {
      return {
        kind: 'artifact_or_enchantment',
        maxManaValue,
        label: `artifact or enchantment card${mvSuffix}`,
      };
    }
    if (set.has('Instant') && set.has('Sorcery')) {
      return {
        kind: 'instant_or_sorcery',
        maxManaValue,
        label: `instant or sorcery card${mvSuffix}`,
      };
    }
    if (set.has('Creature') && set.has('Land')) {
      return {
        kind: 'creature_or_land',
        maxManaValue,
        label: `creature or land card${mvSuffix}`,
      };
    }
    if (set.has('Creature') && set.has('Planeswalker')) {
      return {
        kind: 'creature_or_planeswalker',
        maxManaValue,
        label: `creature or planeswalker card${mvSuffix}`,
      };
    }
    if (set.has('Creature') && set.has('Artifact')) {
      return {
        kind: 'creature_or_artifact',
        maxManaValue,
        label: `creature or artifact card${mvSuffix}`,
      };
    }
    if (set.has('Creature') && set.has('Enchantment')) {
      return {
        kind: 'creature_or_enchantment',
        maxManaValue,
        label: `creature or enchantment card${mvSuffix}`,
      };
    }
  }
  if (matchedTypes.length >= 2) {
    return {
      kind: 'custom_types',
      cardTypes: matchedTypes,
      maxManaValue,
      label: `${matchedTypes.map((t) => t.toLowerCase()).join(' / ')} card${mvSuffix}`,
    };
  }

  return { kind: 'any', maxManaValue, label: `card${mvSuffix}` };
}

/**
 * Splits Oracle text into sentences while respecting quoted text
 * (e.g. `with "Sacrifice this creature: Add {C}."`).
 */
export function splitOracleSentences(text: string): string[] {
  const sentences: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (
      !inQuotes &&
      ch === '.' &&
      (i === text.length - 1 || /\s/.test(text[i + 1]))
    ) {
      const trimmed = current.trim();
      if (trimmed.length > 0) sentences.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) sentences.push(tail);
  return sentences;
}

/**
 * Parses multi-sentence "Look at the top N cards of your library..." or
 * "Reveal the top N cards of your library..." blocks before generic sentence splitting.
 * Preserves any trailing unrelated sentences (e.g. Malevolent Rumble's Eldrazi Spawn token).
 */
export function parseLookTopBlock(
  effectText: string
): { effect: ParsedLookTopEffect; remainingText: string } | null {
  const sentences = splitOracleSentences(effectText);
  if (sentences.length === 0) return null;

  const startIdx = sentences.findIndex((s) =>
    /^(?:you\s+may\s+)?(?:look\s+at|reveal)\s+the\s+top\s+(?:x|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+cards?\s+of\s+your\s+library\b/i.test(
      s.trim()
    )
  );
  if (startIdx < 0) return null;

  const firstSentence = sentences[startIdx].trim();
  const leadMatch = firstSentence.match(
    /^(?:you\s+may\s+)?(look\s+at|reveal)\s+the\s+top\s+(x|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+cards?\s+of\s+your\s+library(?:\s*,?\s*(.*))?$/i
  );
  if (!leadMatch) return null;

  const revealAll = leadMatch[1].toLowerCase() === 'reveal';
  const count = parseTopQuantity(leadMatch[2]);

  // Consume follow-up sentences that belong to this top-of-library procedure.
  let endIdx = startIdx;
  const blockSentences: string[] = [firstSentence];

  for (let i = startIdx + 1; i < sentences.length; i++) {
    const s = sentences[i].trim();
    const low = s.toLowerCase();
    const isPickSentence =
      /(?:from\s+among\s+them|revealed\s+this\s+way|of\s+them\s+into\s+your\s+hand|of\s+them\s+onto\s+the\s+battlefield|put\s+them\s+back)/i.test(
        low
      );
    const isRestSentence =
      /^(?:then\s+)?put\s+the\s+rest\b/i.test(low) ||
      /^(?:then\s+)?put\s+all\s+other\s+cards\b/i.test(low) ||
      /^(?:then\s+)?put\s+them\s+back\b/i.test(low) ||
      /^you\s+may\s+shuffle\b/i.test(low);

    if (isPickSentence || isRestSentence) {
      blockSentences.push(s);
      endIdx = i;
    } else {
      break;
    }
  }

  const combined = blockSentences.join('. ');
  const combinedLower = combined.toLowerCase();

  // Special case: pure rearrange on top ("Look at the top three cards of your library, then put them back in any order")
  if (
    /put\s+them\s+back\s+(?:on\s+top\s+of\s+your\s+library\s+)?in\s+any\s+order/i.test(
      combinedLower
    ) &&
    !/into\s+your\s+hand|onto\s+the\s+battlefield/i.test(combinedLower)
  ) {
    const remaining = [
      ...sentences.slice(0, startIdx),
      ...sentences.slice(endIdx + 1),
    ].join('. ');
    return {
      effect: {
        type: 'LOOK_TOP_LIBRARY',
        count,
        revealAll,
        pickCount: 0,
        pickOptional: true,
        pickFilter: { kind: 'any', label: 'card' },
        pickDestination: 'top_of_library',
        revealPicked: revealAll,
        restDestination: 'top_of_library',
      },
      remainingText: remaining,
    };
  }

  let pickCount = 1;
  let pickOptional = false;
  let pickFilter: LibraryCardFilter = { kind: 'any', label: 'card' };
  let pickDestination: LibraryPickDestination = 'hand';
  let entersTapped = false;
  let explicitRevealPick = false;

  // Match pattern A: "You may reveal a/an <filter> card from among them and put it into your hand / onto the battlefield"
  const revealAndPutMatch = combined.match(
    /(you\s+may\s+)?reveal\s+((?:up\s+to\s+)?(?:a|an|one|two|three|four|\d+)\s+[^.]+?)\s+from\s+among\s+them\s+and\s+put\s+(?:it|them)\s+(into\s+your\s+hand|onto\s+the\s+battlefield(?:\s+tapped)?|on\s+top\s+of\s+your\s+library)/i
  );

  // Match pattern B: "You may put a/an <filter> card from among them into your hand / onto the battlefield"
  const putFilterMatch = combined.match(
    /(you\s+may\s+)?put\s+((?:up\s+to\s+)?(?:all|any\s+number\s+of|a|an|one|two|three|four|\d+)\s+[^.]+?)\s+(?:from\s+among\s+them|revealed\s+this\s+way)\s+(into\s+your\s+hand|onto\s+the\s+battlefield(?:\s+tapped)?|on\s+top\s+of\s+your\s+library)/i
  );

  // Match pattern C: "Put one/two of them into your hand" (Impulse / Anticipate / Stock Up)
  const putAnyMatch = combined.match(
    /(you\s+may\s+)?put\s+(up\s+to\s+)?(one|two|three|four|\d+)\s+of\s+them\s+(into\s+your\s+hand|onto\s+the\s+battlefield(?:\s+tapped)?|on\s+top\s+of\s+your\s+library)/i
  );

  const destToType = (destRaw: string): { dest: LibraryPickDestination; tapped: boolean } => {
    const d = destRaw.toLowerCase();
    if (d.includes('battlefield')) {
      return { dest: 'battlefield', tapped: d.includes('tapped') };
    }
    if (d.includes('top of your library')) {
      return { dest: 'top_of_library', tapped: false };
    }
    return { dest: 'hand', tapped: false };
  };

  if (revealAndPutMatch) {
    explicitRevealPick = true;
    pickOptional = Boolean(revealAndPutMatch[1]) || /up\s+to/i.test(revealAndPutMatch[2]);
    const countPart = revealAndPutMatch[2].match(
      /^(?:up\s+to\s+)?(a|an|one|two|three|four|\d+)\b/i
    );
    pickCount = parseSmallCount(countPart?.[1], 1);
    pickFilter = parseLibraryFilterPhrase(revealAndPutMatch[2]);
    const destInfo = destToType(revealAndPutMatch[3]);
    pickDestination = destInfo.dest;
    entersTapped = destInfo.tapped;
  } else if (putFilterMatch) {
    const rawPhrase = putFilterMatch[2];
    const isAll = /^(?:all|any\s+number\s+of)\b/i.test(rawPhrase);
    pickOptional =
      Boolean(putFilterMatch[1]) || /up\s+to|any\s+number/i.test(rawPhrase) || !isAll;
    if (isAll) {
      pickCount = 99;
      pickOptional = true;
    } else {
      const countPart = rawPhrase.match(
        /^(?:up\s+to\s+)?(a|an|one|two|three|four|\d+)\b/i
      );
      pickCount = parseSmallCount(countPart?.[1], 1);
    }
    pickFilter = parseLibraryFilterPhrase(
      rawPhrase.replace(/^(?:all|any\s+number\s+of)\s+/i, '')
    );
    const destInfo = destToType(putFilterMatch[3]);
    pickDestination = destInfo.dest;
    entersTapped = destInfo.tapped;
    // Filtered picks from hidden look-at-top reveal the picked card (or all cards are already revealed).
    explicitRevealPick = revealAll || pickFilter.kind !== 'any' || pickDestination === 'battlefield';
  } else if (putAnyMatch) {
    pickOptional = Boolean(putAnyMatch[1]) || Boolean(putAnyMatch[2]);
    pickCount = parseSmallCount(putAnyMatch[3], 1);
    pickFilter = { kind: 'any', label: 'card' };
    const destInfo = destToType(putAnyMatch[4]);
    pickDestination = destInfo.dest;
    entersTapped = destInfo.tapped;
    explicitRevealPick = revealAll || pickDestination === 'battlefield';
  } else {
    // Fallback pure peek (e.g. "Look at the top 3 cards of your library")
    pickCount = 0;
    pickOptional = true;
  }

  let restDestination: LookTopRestDestination = 'bottom_of_library';
  if (
    /put\s+(?:the\s+rest|all\s+other\s+cards|them)\s+into\s+your\s+graveyard/i.test(
      combinedLower
    )
  ) {
    restDestination = 'graveyard';
  } else if (
    /exile\s+(?:the\s+rest|all\s+other\s+cards)/i.test(combinedLower) ||
    /put\s+(?:the\s+rest|all\s+other\s+cards)\s+into\s+exile/i.test(combinedLower)
  ) {
    restDestination = 'exile';
  } else if (
    /put\s+(?:the\s+rest|them)\s+(?:back\s+)?on\s+top\s+of\s+your\s+library/i.test(
      combinedLower
    )
  ) {
    restDestination = 'top_of_library';
  } else if (pickCount === 0 && !/bottom/i.test(combinedLower)) {
    restDestination = 'top_of_library';
  }

  // If the filter is restricted, allow failing to find / taking 0 even if "you may" wasn't phrased.
  if (pickFilter.kind !== 'any') {
    pickOptional = true;
  }

  const revealPicked = revealAll || explicitRevealPick;

  const remaining = [
    ...sentences.slice(0, startIdx),
    ...sentences.slice(endIdx + 1),
  ].join('. ');

  return {
    effect: {
      type: 'LOOK_TOP_LIBRARY',
      count,
      revealAll,
      pickCount,
      pickOptional,
      pickFilter,
      pickDestination,
      entersTapped,
      revealPicked,
      restDestination,
    },
    remainingText: remaining,
  };
}

/**
 * Parses single- or multi-sentence "Search your library for ..." blocks,
 * cleanly distinguishing reveal-type searches (e.g. Eladamri's Call, Worldly Tutor,
 * Sylvan Scrying, Sowing Mycospawn) from non-reveal searches (e.g. Demonic Tutor,
 * Diabolic Tutor, Vampiric Tutor).
 */
export function parseSearchLibraryBlock(
  effectText: string
): { effect: ParsedSearchLibraryEffect; remainingText: string } | null {
  const sentences = splitOracleSentences(effectText);
  if (sentences.length === 0) return null;

  const startIdx = sentences.findIndex((s) =>
    /\bsearch\s+(?:your|their)\s+library\s+for\b/i.test(s)
  );
  if (startIdx < 0) return null;

  let endIdx = startIdx;
  const blockSentences: string[] = [sentences[startIdx]];

  // Consume follow-up sentences that specify reveal/destination/shuffle for the searched card
  for (let i = startIdx + 1; i < sentences.length; i++) {
    const low = sentences[i].trim().toLowerCase();
    const isFollowUp =
      /^(?:reveal\s+(?:it|that\s+card|those\s+cards)|put\s+(?:it|that\s+card|them)\s+(?:into\s+your\s+hand|onto\s+the\s+battlefield|on\s+top\s+of\s+your\s+library)|then\s+shuffle|shuffle(?:\s+(?:your|their)\s+library)?(?:\s*,?\s*then\s+put\s+(?:it|that\s+card)\s+on\s+top)?)/i.test(
        low
      );
    if (isFollowUp) {
      blockSentences.push(sentences[i].trim());
      endIdx = i;
    } else {
      break;
    }
  }

  const combined = blockSentences.join('. ');
  const combinedLower = combined.toLowerCase();

  // Extract the filter phrase right after "search your library for"
  const forMatch = combined.match(
    /search\s+(?:your|their)\s+library\s+for\s+([^,.;]+?)(?:,|\.|and\s+(?:put|reveal)|then\s+shuffle|$)/i
  );
  const rawFilterPhrase = forMatch?.[1]?.trim() ?? 'a card';
  const filter = parseLibraryFilterPhrase(rawFilterPhrase);

  let destination: LibraryPickDestination = 'hand';
  let entersTapped = false;
  if (/onto\s+the\s+battlefield/i.test(combinedLower)) {
    destination = 'battlefield';
    entersTapped = /\btapped\b/i.test(combinedLower);
  } else if (
    /(?:on\s+top\s+of\s+(?:your|their)\s+library|put\s+(?:it|that\s+card|the\s+card)\s+on\s+top\b)/i.test(
      combinedLower
    )
  ) {
    destination = 'top_of_library';
  } else {
    destination = 'hand';
  }

  const explicitNoReveal = /without\s+revealing\s+it/i.test(combinedLower);
  const explicitReveal = /\breveal\s+(?:it|that\s+card|those\s+cards)\b/i.test(
    combinedLower
  );

  // Per CR 701.19b:
  // - Putting onto the battlefield face-up is always public (reveal = true).
  // - Searching with a characteristic restriction ("basic land", "creature", "colorless", etc.)
  //   requires revealing the card unless Oracle explicitly says "without revealing it".
  // - Unrestricted "Search your library for a card" (Demonic Tutor, Diabolic Tutor, Vampiric Tutor)
  //   does NOT reveal unless Oracle explicitly says "reveal it".
  const reveal = explicitNoReveal
    ? false
    : explicitReveal || destination === 'battlefield' || filter.kind !== 'any';

  const optionalFailToFind = filter.kind !== 'any';

  const remaining = [
    ...sentences.slice(0, startIdx),
    ...sentences.slice(endIdx + 1),
  ].join('. ');

  return {
    effect: {
      type: 'SEARCH_LIBRARY',
      filter,
      destination,
      entersTapped,
      reveal,
      optionalFailToFind,
    },
    remainingText: remaining,
  };
}
