import { cardHasSubtype, getEffectiveColors } from './abilities';
import {
  extractKeywordsFromCounters,
  getCounterCount,
  sumPtCounterModifiers,
} from './counters';
import {
  BoardCondition,
  BoardPermanentFilter,
  CardInstance,
  GameState,
  ManaColor,
} from './types';

const NUMBER_WORDS: Record<string, number> = {
  no: 0,
  zero: 0,
  a: 1,
  an: 1,
  one: 1,
  another: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
  thirty: 30,
  forty: 40,
};

const CARD_TYPES_MAP: Record<string, string> = {
  land: 'Land',
  lands: 'Land',
  creature: 'Creature',
  creatures: 'Creature',
  artifact: 'Artifact',
  artifacts: 'Artifact',
  enchantment: 'Enchantment',
  enchantments: 'Enchantment',
  planeswalker: 'Planeswalker',
  planeswalkers: 'Planeswalker',
  battle: 'Battle',
  battles: 'Battle',
  instant: 'Instant',
  instants: 'Instant',
  sorcery: 'Sorcery',
  sorceries: 'Sorcery',
  kindred: 'Kindred',
  tribal: 'Kindred',
  permanent: 'Permanent',
  permanents: 'Permanent',
  card: 'Card',
  cards: 'Card',
};

const SUPERTYPES_MAP: Record<string, string> = {
  basic: 'Basic',
  legendary: 'Legendary',
  snow: 'Snow',
};

const COLOR_WORDS_MAP: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: 'C',
};

const KNOWN_KEYWORDS = new Set([
  'flying',
  'first strike',
  'double strike',
  'deathtouch',
  'haste',
  'hexproof',
  'indestructible',
  'lifelink',
  'menace',
  'reach',
  'trample',
  'vigilance',
  'defender',
  'flash',
  'shroud',
  'prowess',
  'ward',
]);

function parseNumberToken(token: string, fallback = 1): number {
  const cleaned = token.trim().toLowerCase();
  if (cleaned in NUMBER_WORDS) return NUMBER_WORDS[cleaned];
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : fallback;
}

function singularizeSubtype(word: string): string {
  const lower = word.trim().toLowerCase();
  if (!lower) return '';
  if (lower === 'plains') return 'Plains';
  if (lower === 'elves') return 'Elf';
  if (lower === 'wolves') return 'Wolf';
  if (lower === 'dwarves') return 'Dwarf';
  if (lower === 'allies') return 'Ally';
  if (lower === 'faeries') return 'Faerie';
  if (lower === 'zombies') return 'Zombie';
  if (lower === 'vampires') return 'Vampire';
  if (lower === 'eldrazi') return 'Eldrazi';
  if (lower === 'locus' || lower === 'loci') return 'Locus';
  const base =
    lower.endsWith('ies') && lower.length > 4
      ? `${lower.slice(0, -3)}y`
      : lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 3
      ? lower.slice(0, -1)
      : lower;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * Parses a noun phrase describing a permanent or card, e.g.:
 * - "a Forest"
 * - "two or more basic lands"
 * - "two or fewer other lands"
 * - "a legendary creature"
 * - "a creature with power 4 or greater"
 * - "a tapped creature"
 * - "an artifact"
 * - "a green creature"
 */
function parsePermanentPhrase(rawPhrase: string): {
  filter: BoardPermanentFilter;
  count: number;
  comparator: 'gte' | 'lte' | 'eq';
} | null {
  let phrase = rawPhrase
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+cards?\s*$/i, '')
    .trim();
  if (!phrase) return null;

  const filter: BoardPermanentFilter = {};
  let count = 1;
  let comparator: 'gte' | 'lte' | 'eq' = 'gte';

  // Extract trailing "with ..." modifiers first
  const withPowerMatch = phrase.match(
    /\s+with\s+power\s+(\d+)\s+or\s+(greater|more|less|fewer)/i
  );
  if (withPowerMatch) {
    const val = parseInt(withPowerMatch[1], 10);
    if (/greater|more/i.test(withPowerMatch[2])) {
      filter.minPower = val;
    } else {
      filter.maxPower = val;
    }
    phrase = phrase.replace(withPowerMatch[0], '').trim();
  }

  const withCounterMatch = phrase.match(
    /\s+with\s+(?:a|an|one\s+or\s+more)?\s*(?:[+-]\d+\/[+-]\d+\s+|[a-z]+\s+)?counters?\s+on\s+(?:it|them)/i
  );
  if (withCounterMatch) {
    filter.mustHaveCounters = true;
    phrase = phrase.replace(withCounterMatch[0], '').trim();
  }

  const withKeywordMatch = phrase.match(/\s+with\s+([a-z]+(?:\s+[a-z]+)?)$/i);
  if (withKeywordMatch && KNOWN_KEYWORDS.has(withKeywordMatch[1].toLowerCase())) {
    const kw = withKeywordMatch[1].toLowerCase();
    filter.keyword = kw
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    phrase = phrase.replace(withKeywordMatch[0], '').trim();
  }

  // Leading quantifier phrases
  const countCompMatch = phrase.match(
    /^(no|zero|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+or\s+(more|fewer|less)\s+(.+)$/i
  );
  if (countCompMatch) {
    count = parseNumberToken(countCompMatch[1], 1);
    comparator = /fewer|less/i.test(countCompMatch[2]) ? 'lte' : 'gte';
    phrase = countCompMatch[3].trim();
  } else {
    const atLeastMatch = phrase.match(
      /^(?:at\s+least|at\s+most|exactly)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+)$/i
    );
    if (atLeastMatch) {
      count = parseNumberToken(atLeastMatch[1], 1);
      comparator = /^at\s+most/i.test(phrase)
        ? 'lte'
        : /^exactly/i.test(phrase)
        ? 'eq'
        : 'gte';
      phrase = atLeastMatch[2].trim();
    } else {
      const simpleQuantMatch = phrase.match(
        /^(no|any|a|an|another|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+)$/i
      );
      if (simpleQuantMatch) {
        const q = simpleQuantMatch[1].toLowerCase();
        if (q === 'no') {
          count = 0;
          comparator = 'eq';
        } else if (q === 'another') {
          count = 1;
          comparator = 'gte';
          filter.excludeSelf = true;
        } else if (q === 'any') {
          count = 1;
          comparator = 'gte';
        } else {
          count = parseNumberToken(q, 1);
          comparator = 'gte';
        }
        phrase = simpleQuantMatch[2].trim();
      }
    }
  }

  // Parse remaining descriptor tokens
  const tokens = phrase.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  for (const rawTok of tokens) {
    const tok = rawTok.toLowerCase();
    if (tok === 'other') {
      filter.excludeSelf = true;
      continue;
    }
    if (tok === 'tapped') {
      filter.mustBeTapped = true;
      continue;
    }
    if (tok === 'untapped') {
      filter.mustBeUntapped = true;
      continue;
    }
    if (tok === 'nonland') {
      filter.excludeNonland = true;
      continue;
    }
    if (tok in SUPERTYPES_MAP) {
      filter.supertype = SUPERTYPES_MAP[tok];
      continue;
    }
    if (tok in COLOR_WORDS_MAP) {
      filter.color = COLOR_WORDS_MAP[tok];
      continue;
    }
    if (tok in CARD_TYPES_MAP) {
      const mapped = CARD_TYPES_MAP[tok];
      if (mapped !== 'Permanent' && mapped !== 'Card') {
        filter.cardType = mapped;
      }
      continue;
    }
    // Otherwise treat as a subtype (Forest, Plains, Elf, Eldrazi, Gate, Desert, etc.)
    if (/^[a-z'-]+$/i.test(rawTok)) {
      filter.subtype = singularizeSubtype(rawTok);
    }
  }

  return { filter, count, comparator };
}

/**
 * Splits "a Forest or a Plains" or "a Plains, an Island, or a Swamp" into individual noun phrases,
 * without accidentally splitting "two or more basic lands" or "power 4 or greater".
 */
function splitDisjunctiveNouns(nounList: string): string[] {
  // Temporarily shield "or more", "or fewer", "or less", "or greater"
  const shielded = nounList
    .replace(/\bor\s+(more|fewer|less|greater)\b/gi, '__OR_$1__');
  const parts = shielded
    .split(/,\s*or\s+|\s+or\s+|,\s*/i)
    .map((p) => p.replace(/__OR_(more|fewer|less|greater)__/gi, 'or $1').trim())
    .filter(Boolean);
  return parts;
}

/**
 * Parses an MTG Oracle boardstate condition clause into a structured BoardCondition AST.
 *
 * Examples supported:
 * - "you control a Forest"
 * - "you control a Forest or a Plains"
 * - "you control two or more other lands" (Slowlands)
 * - "you control two or fewer other lands" (Fastlands)
 * - "you control two or more basic lands" (Battle / Tango lands)
 * - "you control no other lands"
 * - "you reveal a Forest or Plains card from your hand" (Reveal / Showlands)
 * - "there are four or more card types among cards in your graveyard" (Delirium)
 * - "there are seven or more cards in your graveyard" (Threshold)
 * - "you have 30 or more life" / "you have no cards in hand"
 * - "you control a creature with power 4 or greater" (Ferocious)
 * - "you control three or more artifacts" (Metalcraft)
 * - "an opponent controls more lands than you"
 * - "you have two or more opponents" (Battlebond lands)
 */
export function parseBoardCondition(rawClause: string): BoardCondition | null {
  const clause = rawClause
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clause) return null;

  // 1. Compound AND of full clauses: "you control a Forest and you control a Plains"
  if (/\s+and\s+(?:you|an?\s+opponent|there\s+are)\b/i.test(clause)) {
    const parts = clause.split(/\s+and\s+(?=(?:you|an?\s+opponent|there\s+are)\b)/i);
    if (parts.length > 1) {
      const parsed = parts.map((p) => parseBoardCondition(p));
      if (parsed.every((c): c is BoardCondition => c !== null)) {
        return { kind: 'and', conditions: parsed };
      }
    }
  }

  // 2. Compound OR of full clauses: "you control a Forest or you control a Plains"
  if (/\s+or\s+(?:you|an?\s+opponent|there\s+are)\b/i.test(clause)) {
    const parts = clause.split(/\s+or\s+(?=(?:you|an?\s+opponent|there\s+are)\b)/i);
    if (parts.length > 1) {
      const parsed = parts.map((p) => parseBoardCondition(p));
      if (parsed.every((c): c is BoardCondition => c !== null)) {
        return { kind: 'or', conditions: parsed };
      }
    }
  }

  // 3. Battlebond / Commander opponent count: "you have two or more opponents"
  const oppCountMatch = clause.match(
    /^you\s+have\s+(two|three|four|\d+)\s+or\s+more\s+opponents$/i
  );
  if (oppCountMatch) {
    return {
      kind: 'opponent_count_gte',
      count: parseNumberToken(oppCountMatch[1], 2),
    };
  }

  // 3b. Ability-word turn & state conditions (Morbid, Raid, Revolt, Bloodthirst, Corrupted, Spell mastery, Coven, Celebration, Descend, Domain)
  if (/^a\s+creature\s+died\s+this\s+turn$/i.test(clause)) {
    return { kind: 'morbid' };
  }
  if (/^you\s+attacked(?:\s+with\s+a\s+creature)?\s+this\s+turn$/i.test(clause)) {
    return { kind: 'raid' };
  }
  if (/^a\s+permanent\s+you\s+controlled\s+left\s+the\s+battlefield\s+this\s+turn$/i.test(clause)) {
    return { kind: 'revolt' };
  }
  if (/^an?\s+opponent\s+(?:was\s+dealt\s+damage|lost\s+life)\s+this\s+turn$/i.test(clause)) {
    return { kind: 'bloodthirst' };
  }
  if (/^an\s+opponent\s+has\s+three\s+or\s+more\s+poison\s+counters$/i.test(clause)) {
    return { kind: 'corrupted' };
  }
  if (
    /^there\s+are\s+two\s+or\s+more\s+instant\s+and\/or\s+sorcery\s+cards\s+in\s+your\s+graveyard$/i.test(
      clause
    )
  ) {
    return { kind: 'spell_mastery' };
  }
  if (
    /^you\s+control\s+three\s+or\s+more\s+creatures\s+with\s+different\s+powers$/i.test(
      clause
    )
  ) {
    return { kind: 'coven' };
  }
  if (
    /^two\s+or\s+more\s+nonland\s+permanents\s+entered(?:\s+the\s+battlefield)?\s+under\s+your\s+control\s+this\s+turn$/i.test(
      clause
    )
  ) {
    return { kind: 'celebration' };
  }
  const descendMatch = clause.match(
    /^there\s+are\s+(four|eight|\d+)\s+or\s+more\s+permanent\s+cards\s+in\s+your\s+graveyard$/i
  );
  if (descendMatch) {
    return {
      kind: 'descend',
      count: parseNumberToken(descendMatch[1], 4),
    };
  }
  const domainMatch = clause.match(
    /^there\s+are\s+(two|three|four|five|\d+)\s+or\s+more\s+basic\s+land\s+types\s+among\s+lands\s+you\s+control$/i
  );
  if (domainMatch) {
    return {
      kind: 'domain_gte',
      count: parseNumberToken(domainMatch[1], 2),
    };
  }

  // 4. Opponent controls more lands than you
  if (/^an?\s+opponent\s+controls\s+more\s+lands\s+than\s+you$/i.test(clause)) {
    return { kind: 'opponent_more_lands' };
  }

  // 5. Reveal a card from hand (Showlands / Reveal lands):
  // "you reveal a Forest or Plains card from your hand"
  const revealMatch = clause.match(
    /^you\s+reveal\s+(.+?)\s+from\s+your\s+hand$/i
  );
  if (revealMatch) {
    const nounParts = splitDisjunctiveNouns(revealMatch[1]);
    const subConds: BoardCondition[] = [];
    for (const part of nounParts) {
      const parsed = parsePermanentPhrase(part);
      if (parsed) {
        subConds.push({
          kind: 'hand_contains',
          filter: parsed.filter,
          excludeSelf: true,
        });
      }
    }
    if (subConds.length === 1) return subConds[0];
    if (subConds.length > 1) return { kind: 'or', conditions: subConds };
  }

  // 6. Delirium: "there are four or more card types among cards in your graveyard"
  const gyTypesMatch = clause.match(
    /^there\s+are\s+(one|two|three|four|five|six|\d+)\s+or\s+(more|fewer|less)\s+card\s+types\s+among\s+cards\s+in\s+(your|an?\s+opponent's)\s+graveyard$/i
  );
  if (gyTypesMatch) {
    return {
      kind: 'graveyard_card_types',
      controller: /opponent/i.test(gyTypesMatch[3]) ? 'opponent' : 'self',
      comparator: /fewer|less/i.test(gyTypesMatch[2]) ? 'lte' : 'gte',
      count: parseNumberToken(gyTypesMatch[1], 4),
    };
  }

  // 7. Threshold / Graveyard count: "there are seven or more [instant and sorcery] cards in your graveyard"
  const gyCountMatch = clause.match(
    /^there\s+are\s+(no|zero|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s*(?:or\s+(more|fewer|less)\s+)?(?:([a-z]+)\s+)?cards?\s+in\s+(your|an?\s+opponent's)\s+graveyard$/i
  );
  if (gyCountMatch) {
    const num = parseNumberToken(gyCountMatch[1], 1);
    const comp = gyCountMatch[2]
      ? /fewer|less/i.test(gyCountMatch[2])
        ? 'lte'
        : 'gte'
      : num === 0
      ? 'eq'
      : 'gte';
    const rawType = gyCountMatch[3]?.toLowerCase();
    const cardType =
      rawType && rawType in CARD_TYPES_MAP && CARD_TYPES_MAP[rawType] !== 'Card'
        ? CARD_TYPES_MAP[rawType]
        : undefined;
    return {
      kind: 'graveyard_count',
      controller: /opponent/i.test(gyCountMatch[4]) ? 'opponent' : 'self',
      cardType,
      comparator: comp,
      count: num,
    };
  }

  // 8. Life total comparison: "you have 30 or more life" / "an opponent has 10 or less life"
  const lifeMatch = clause.match(
    /^(you|an?\s+opponent)\s+(?:have|has)\s+(\d+|ten|twenty|thirty|forty)\s+or\s+(more|less|fewer)\s+life$/i
  );
  if (lifeMatch) {
    return {
      kind: 'life_compare',
      controller: /opponent/i.test(lifeMatch[1]) ? 'opponent' : 'self',
      comparator: /less|fewer/i.test(lifeMatch[3]) ? 'lte' : 'gte',
      amount: parseNumberToken(lifeMatch[2], 20),
    };
  }

  // 9. Hand size comparison: "you have no cards in hand" / "you have two or fewer cards in hand"
  const handCountMatch = clause.match(
    /^(you|an?\s+opponent)\s+(?:have|has)\s+(no|zero|one|two|three|four|five|six|seven|\d+)\s*(?:or\s+(more|fewer|less)\s+)?cards?\s+in\s+(?:your|their)?\s*hand$/i
  );
  if (handCountMatch) {
    const num = parseNumberToken(handCountMatch[2], 0);
    const comp = handCountMatch[3]
      ? /fewer|less/i.test(handCountMatch[3])
        ? 'lte'
        : 'gte'
      : num === 0
      ? 'eq'
      : 'gte';
    return {
      kind: 'hand_count',
      controller: /opponent/i.test(handCountMatch[1]) ? 'opponent' : 'self',
      comparator: comp,
      count: num,
    };
  }

  // 10. Negative control: "you don't control a Forest" / "you don't control any other lands"
  const dontControlMatch = clause.match(
    /^(you|an?\s+opponent)\s+(?:don't|do\s+not|doesn't|does\s+not)\s+control\s+(.+)$/i
  );
  if (dontControlMatch) {
    const positiveClause = `${
      /opponent/i.test(dontControlMatch[1]) ? 'an opponent controls' : 'you control'
    } ${dontControlMatch[2]}`;
    const inner = parseBoardCondition(positiveClause);
    if (inner) return { kind: 'not', condition: inner };
  }

  // 11. Control clause: "you control a Forest", "you control a Forest or a Plains",
  // "you control two or more basic lands", "you control two or fewer other lands"
  const controlMatch = clause.match(
    /^(you|an?\s+opponent)\s+controls?\s+(.+)$/i
  );
  if (controlMatch) {
    const controller: 'self' | 'opponent' = /opponent/i.test(controlMatch[1])
      ? 'opponent'
      : 'self';
    const targetPhrase = controlMatch[2].trim();
    const nounParts = splitDisjunctiveNouns(targetPhrase);
    const subConds: BoardCondition[] = [];

    for (const part of nounParts) {
      const parsed = parsePermanentPhrase(part);
      if (parsed) {
        subConds.push({
          kind: 'control_count',
          controller,
          filter: parsed.filter,
          comparator: parsed.comparator,
          count: parsed.count,
        });
      }
    }

    if (subConds.length === 1) return subConds[0];
    if (subConds.length > 1) return { kind: 'or', conditions: subConds };
  }

  // 12. Self tapped ("~ is tapped", "this creature is tapped", "it is tapped") and self no counters ("it had no counters on it")
  if (/^(?:~|this\s+[a-z]+|it)\s+is\s+tapped$/i.test(clause)) {
    return { kind: 'self_tapped' };
  }
  if (/^(?:~|this\s+[a-z]+|it)\s+(?:has|had)\s+no\s+counters\s+on\s+it$/i.test(clause)) {
    return { kind: 'self_no_counters' };
  }

  return null;
}

function estimatePower(inst: CardInstance): number {
  const base = parseInt(inst.card.power ?? '0', 10);
  const safeBase = Number.isFinite(base) ? base : 0;
  const counterDelta = sumPtCounterModifiers(inst.counters).power;
  return safeBase + counterDelta + (inst.tempPowerMod ?? 0);
}

function matchesPermanentFilter(
  inst: CardInstance,
  filter: BoardPermanentFilter,
  sourceInstanceId?: string,
  getPowerFn?: (c: CardInstance) => number
): boolean {
  if (filter.excludeSelf && sourceInstanceId && inst.instanceId === sourceInstanceId) {
    return false;
  }
  if (filter.excludeNonland && inst.card.types.includes('Land')) {
    return false;
  }
  if (filter.mustBeTapped && !inst.tapped) return false;
  if (filter.mustBeUntapped && inst.tapped) return false;
  if (filter.mustHaveCounters) {
    const hasAny = Object.values(inst.counters ?? {}).some((n) => n > 0);
    if (!hasAny) return false;
  }
  if (filter.supertype) {
    const wantSup = filter.supertype.toLowerCase();
    const hasSup =
      (inst.card.supertypes ?? []).some((s) => s.toLowerCase() === wantSup) ||
      inst.card.type.toLowerCase().includes(wantSup);
    if (!hasSup) return false;
  }
  if (filter.cardType) {
    const wantType = filter.cardType.toLowerCase();
    const hasType = inst.card.types.some((t) => t.toLowerCase() === wantType);
    if (!hasType) return false;
  }
  if (filter.subtype) {
    if (!cardHasSubtype(inst.card, filter.subtype, inst.tempKeywords)) {
      return false;
    }
  }
  if (filter.color) {
    const effColors = getEffectiveColors(inst.card, inst.tempKeywords);
    if (filter.color === 'C') {
      if (effColors.length > 0) return false;
    } else if (!effColors.includes(filter.color)) {
      return false;
    }
  }
  if (filter.keyword) {
    const wantKw = filter.keyword.toLowerCase();
    const allKws = new Set<string>([
      ...(inst.card.keywords ?? []).map((k) => k.toLowerCase()),
      ...(inst.tempKeywords ?? []).map((k) => k.toLowerCase()),
      ...extractKeywordsFromCounters(inst.counters).map((k) => k.toLowerCase()),
    ]);
    for (const ab of inst.parsedAbilities) {
      if (ab.kind === 'static_keyword') {
        for (const k of ab.keywords ?? []) allKws.add(k.toLowerCase());
      }
    }
    if (!allKws.has(wantKw)) return false;
  }
  if (filter.minPower !== undefined || filter.maxPower !== undefined) {
    const pwr = getPowerFn ? getPowerFn(inst) : estimatePower(inst);
    if (filter.minPower !== undefined && pwr < filter.minPower) return false;
    if (filter.maxPower !== undefined && pwr > filter.maxPower) return false;
  }
  return true;
}

function compareCount(
  actual: number,
  comparator: 'gte' | 'lte' | 'eq',
  target: number
): boolean {
  if (comparator === 'gte') return actual >= target;
  if (comparator === 'lte') return actual <= target;
  return actual === target;
}

/**
 * Evaluates a parsed BoardCondition live against the current GameState.
 */
export function evaluateBoardCondition(
  state: GameState,
  controllerId: 0 | 1,
  condition: BoardCondition,
  sourceInstanceId?: string,
  getPowerFn?: (c: CardInstance) => number
): boolean {
  const self = state.players[controllerId];
  const opponentId: 0 | 1 = controllerId === 0 ? 1 : 0;
  const opp = state.players[opponentId];

  switch (condition.kind) {
    case 'or':
      return condition.conditions.some((c) =>
        evaluateBoardCondition(state, controllerId, c, sourceInstanceId, getPowerFn)
      );
    case 'and':
      return condition.conditions.every((c) =>
        evaluateBoardCondition(state, controllerId, c, sourceInstanceId, getPowerFn)
      );
    case 'not':
      return !evaluateBoardCondition(
        state,
        controllerId,
        condition.condition,
        sourceInstanceId,
        getPowerFn
      );
    case 'control_count': {
      const pool =
        condition.controller === 'self'
          ? self.battlefield
          : condition.controller === 'opponent'
          ? opp.battlefield
          : [...self.battlefield, ...opp.battlefield];
      const matches = pool.filter((p) =>
        matchesPermanentFilter(p, condition.filter, sourceInstanceId, getPowerFn)
      ).length;
      return compareCount(matches, condition.comparator, condition.count);
    }
    case 'hand_contains': {
      return self.hand.some((c) =>
        matchesPermanentFilter(
          c,
          { ...condition.filter, excludeSelf: condition.excludeSelf },
          sourceInstanceId,
          getPowerFn
        )
      );
    }
    case 'hand_count': {
      const targetPlayer = condition.controller === 'self' ? self : opp;
      return compareCount(
        targetPlayer.hand.length,
        condition.comparator,
        condition.count
      );
    }
    case 'graveyard_count': {
      const targetPlayer = condition.controller === 'self' ? self : opp;
      const matches = condition.cardType
        ? targetPlayer.graveyard.filter((c) =>
            c.card.types.some(
              (t) => t.toLowerCase() === condition.cardType!.toLowerCase()
            )
          ).length
        : targetPlayer.graveyard.length;
      return compareCount(matches, condition.comparator, condition.count);
    }
    case 'graveyard_card_types': {
      const targetPlayer = condition.controller === 'self' ? self : opp;
      const distinctTypes = new Set<string>();
      for (const c of targetPlayer.graveyard) {
        for (const t of c.card.types) {
          distinctTypes.add(t.toLowerCase());
        }
      }
      return compareCount(distinctTypes.size, condition.comparator, condition.count);
    }
    case 'life_compare': {
      const targetPlayer = condition.controller === 'self' ? self : opp;
      return compareCount(
        targetPlayer.life,
        condition.comparator,
        condition.amount
      );
    }
    case 'opponent_more_lands': {
      const selfLands = self.battlefield.filter((p) =>
        p.card.types.includes('Land')
      ).length;
      const oppLands = opp.battlefield.filter((p) =>
        p.card.types.includes('Land')
      ).length;
      return oppLands > selfLands;
    }
    case 'opponent_count_gte': {
      // Standard 1v1 engine always has exactly 1 opponent
      return 1 >= condition.count;
    }
    case 'morbid':
      return (state.turnTrackers?.creaturesDiedThisTurn ?? 0) > 0;
    case 'raid':
      return Boolean(state.turnTrackers?.attackedThisTurn[controllerId]);
    case 'revolt':
      return (state.turnTrackers?.permanentsLeftByPlayer[controllerId] ?? 0) > 0;
    case 'bloodthirst':
      return (state.turnTrackers?.damageDealtToPlayerThisTurn[opponentId] ?? 0) > 0;
    case 'corrupted':
      return getCounterCount(opp.counters, 'poison') >= 3;
    case 'spell_mastery': {
      const instSorc = self.graveyard.filter(
        (c) =>
          c.card.types.includes('Instant') || c.card.types.includes('Sorcery')
      ).length;
      return instSorc >= 2;
    }
    case 'coven': {
      const powers = new Set<number>();
      for (const perm of self.battlefield) {
        if (perm.phasedOut || !perm.card.types.includes('Creature')) continue;
        powers.add(getPowerFn ? getPowerFn(perm) : estimatePower(perm));
      }
      return powers.size >= 3;
    }
    case 'celebration':
      return (state.turnTrackers?.nonlandEnteredThisTurn[controllerId] ?? 0) >= 2;
    case 'descend': {
      const permTypes = new Set([
        'Creature',
        'Artifact',
        'Enchantment',
        'Planeswalker',
        'Land',
        'Battle',
      ]);
      const count = self.graveyard.filter((c) =>
        c.card.types.some((t) => permTypes.has(t))
      ).length;
      return count >= condition.count;
    }
    case 'domain_gte': {
      const basics = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
      const found = new Set<string>();
      for (const perm of self.battlefield) {
        if (perm.phasedOut || !perm.card.types.includes('Land')) continue;
        for (const b of basics) {
          if (cardHasSubtype(perm.card, b)) found.add(b);
        }
      }
      return found.size >= condition.count;
    }
    case 'self_tapped': {
      if (!sourceInstanceId) return false;
      const perm = [...self.battlefield, ...opp.battlefield].find(
        (p) => p.instanceId === sourceInstanceId
      );
      return Boolean(perm?.tapped);
    }
    case 'self_no_counters': {
      if (!sourceInstanceId) return true;
      const perm = [
        ...self.battlefield,
        ...opp.battlefield,
        ...self.graveyard,
        ...opp.graveyard,
      ].find((p) => p.instanceId === sourceInstanceId);
      if (!perm) return true;
      return Object.values(perm.counters ?? {}).every((n) => n <= 0);
    }
    default:
      return false;
  }
}

/**
 * Evaluates all `enters_tapped` replacement effects on a permanent against the current boardstate
 * right as it enters the battlefield (CR 614.1c).
 */
export function doesPermanentEnterTapped(
  state: GameState,
  perm: CardInstance,
  getPowerFn?: (c: CardInstance) => number
): boolean {
  for (const ab of perm.parsedAbilities) {
    if (ab.kind !== 'enters_tapped') continue;

    if (ab.entersTappedUnless) {
      const satisfied = evaluateBoardCondition(
        state,
        perm.controllerId,
        ab.entersTappedUnless,
        perm.instanceId,
        getPowerFn
      );
      if (!satisfied) return true;
      continue;
    }

    if (ab.entersTappedIf) {
      const triggered = evaluateBoardCondition(
        state,
        perm.controllerId,
        ab.entersTappedIf,
        perm.instanceId,
        getPowerFn
      );
      if (triggered) return true;
      continue;
    }

    // Unconditional enters tapped (e.g. Indatha Triome, Guildgates)
    return true;
  }

  return false;
}
