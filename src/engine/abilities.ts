import keywordsJson from '../../jsonFiles/Keywords.json';
import { AtomicCard, CardInstance, ManaColor } from './types';

export interface WardCost {
  kind: 'mana' | 'life' | 'discard';
  manaCost?: string;
  lifeAmount?: number;
  discardCount?: number;
  raw: string;
}

export interface ProtectionQuality {
  kind:
    | 'color'
    | 'type'
    | 'colorless'
    | 'multicolored'
    | 'monocolored'
    | 'everything'
    | 'odd_mv'
    | 'even_mv';
  color?: ManaColor;
  cardType?: string;
  raw: string;
}

export interface AffinityRule {
  target: 'artifacts' | 'lands' | 'creatures' | 'enchantments' | 'subtype';
  subtype?: string;
  raw: string;
}

export interface ParsedKeywordParams {
  ward?: WardCost;
  protections: ProtectionQuality[];
  hexproofFrom: ProtectionQuality[];
  affinities: AffinityRule[];
  numericParams: Record<string, number>;
}

const COLOR_WORD_TO_CODE: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

const BASIC_LANDWALK_TO_SUBTYPE: Record<string, string> = {
  plainswalk: 'Plains',
  islandwalk: 'Island',
  swampwalk: 'Swamp',
  mountainwalk: 'Mountain',
  forestwalk: 'Forest',
  desertwalk: 'Desert',
};

/**
 * Official WotC keyword coverage manifest audited directly against jsonFiles/Keywords.json.
 */
export const ENGINE_IMPLEMENTED_KEYWORD_ABILITIES: ReadonlySet<string> = new Set([
  // Evergreen & Classic Static / Evasion / Protection
  'flying',
  'reach',
  'first strike',
  'double strike',
  'deathtouch',
  'lifelink',
  'trample',
  'vigilance',
  'haste',
  'defender',
  'menace',
  'indestructible',
  'flash',
  'hexproof',
  'hexproof from',
  'shroud',
  'ward',
  'protection',
  'devoid',
  'changeling',
  // Evasion & Combat Rules
  'plainswalk',
  'islandwalk',
  'swampwalk',
  'mountainwalk',
  'forestwalk',
  'desertwalk',
  'landwalk',
  'nonbasic landwalk',
  'legendary landwalk',
  'fear',
  'intimidate',
  'shadow',
  'horsemanship',
  'skulk',
  'decayed',
  'wither',
  'infect',
  'toxic',
  'poisonous',
  'absorb',
  // Combat Triggers
  'exalted',
  'battle cry',
  'flanking',
  'bushido',
  'rampage',
  'afflict',
  'annihilator',
  'training',
  'mentor',
  'melee',
  'dethrone',
  'renown',
  'ingest',
  'frenzy',
  'prowess',
  // Death / ETB / Permanent Lifecycle
  'undying',
  'persist',
  'afterlife',
  'modular',
  'evolve',
  'riot',
  'bloodthirst',
  'fabricate',
  'living weapon',
  'for mirrodin!',
  'backup',
  'umbra armor',
  'vanishing',
  'fading',
  'phasing',
  'echo',
  'unleash',
  'tribute',
  'devour',
  'ravenous',
  'sunburst',
  'extort',
  // Attachment / Vehicle / Mount / Activated Keywords
  'equip',
  'enchant',
  'crew',
  'saddle',
  'outlast',
  'reconfigure',
  'living metal',
  'boast',
  'enlist',
  // Casting / Cost / Stack Keywords
  'kicker',
  'multikicker',
  'flashback',
  'cycling',
  'plainscycling',
  'islandcycling',
  'swampcycling',
  'mountaincycling',
  'forestcycling',
  'basic landcycling',
  'landcycling',
  'wizardcycling',
  'slivercycling',
  'typecycling',
  'cascade',
  'storm',
  'gravestorm',
  'split second',
  'convoke',
  'affinity',
  'delve',
  'improvise',
  'evoke',
  'dash',
  'blitz',
  'unearth',
  'escape',
  'jump-start',
  'buyback',
  'madness',
  'rebound',
  'suspend',
  'foretell',
  'plot',
  'morph',
  'megamorph',
  'disguise',
  'retrace',
  'miracle',
  'overload',
  'entwine',
  'awaken',
  'surge',
  'spectacle',
  'prowl',
  'bargain',
  'squad',
  'offspring',
  'casualty',
  'conspire',
  'replicate',
  'cleave',
  'spree',
  'gift',
  'impending',
  'prototype',
  'disturb',
  'embalm',
  'eternalize',
  'aftermath',
  'scavenge',
  'encore',
  'dredge',
  'transmute',
  'exploit',
  'emerge',
  'bestow',
  'myriad',
  'soulbond',
  'soulshift',
  'reinforce',
  'provoke',
  'level up',
  'graft',
  'amplify',
  'hideaway',
  'read ahead',
  'compleated',
  'daybound',
  'nightbound',
  'ascend',
]);

export const ENGINE_IMPLEMENTED_KEYWORD_ACTIONS: ReadonlySet<string> = new Set([
  'activate',
  'attach',
  'cast',
  'counter',
  'create',
  'destroy',
  'discard',
  'double',
  'exchange',
  'exile',
  'play',
  'regenerate',
  'reveal',
  'sacrifice',
  'shuffle',
  'tap',
  'untap',
  'scry',
  'surveil',
  'mill',
  'proliferate',
  'fight',
  'investigate',
  'food',
  'treasure',
  'explore',
  'connive',
  'amass',
  'discover',
  'populate',
  'bolster',
  'support',
  'adapt',
  'monstrosity',
  'goad',
  'detain',
  'suspect',
  'manifest',
  'cloak',
  'manifest dread',
  'incubate',
  'time travel',
  'exert',
  'plot',
  'transform',
  'convert',
  'fateseal',
  'seek',
  'forage',
  'collect evidence',
  'learn',
]);

export const ENGINE_IMPLEMENTED_ABILITY_WORDS: ReadonlySet<string> = new Set([
  'landfall',
  'constellation',
  'eerie',
  'delirium',
  'threshold',
  'metalcraft',
  'ferocious',
  'formidable',
  'hellbent',
  'morbid',
  'raid',
  'revolt',
  'spell mastery',
  'fateful hour',
  'domain',
  'undergrowth',
  'descend',
  'fathomless descent',
  'corrupted',
  'coven',
  'celebration',
  'alliance',
  'magecraft',
  'heroic',
  'valiant',
  'enrage',
  'inspired',
  'battalion',
  'pack tactics',
  'survival',
  'addendum',
  'adamant',
  'rally',
  'channel',
  'bloodrush',
]);

export interface KeywordAuditReport {
  totalWotcAbilities: number;
  implementedAbilities: number;
  totalWotcActions: number;
  implementedActions: number;
  totalWotcAbilityWords: number;
  implementedAbilityWords: number;
}

export function getWotcKeywordAuditReport(): KeywordAuditReport {
  const abilities = keywordsJson.data.keywordAbilities.map((k) => k.toLowerCase());
  const actions = keywordsJson.data.keywordActions.map((k) => k.toLowerCase());
  const words = keywordsJson.data.abilityWords.map((k) => k.toLowerCase());
  return {
    totalWotcAbilities: abilities.length,
    implementedAbilities: abilities.filter((k) =>
      ENGINE_IMPLEMENTED_KEYWORD_ABILITIES.has(k)
    ).length,
    totalWotcActions: actions.length,
    implementedActions: actions.filter((k) =>
      ENGINE_IMPLEMENTED_KEYWORD_ACTIONS.has(k)
    ).length,
    totalWotcAbilityWords: words.length,
    implementedAbilityWords: words.filter((k) =>
      ENGINE_IMPLEMENTED_ABILITY_WORDS.has(k)
    ).length,
  };
}

/**
 * CR 702.114 — Devoid makes a card colorless in all zones regardless of its mana cost.
 */
export function getEffectiveColors(
  card: AtomicCard,
  extraKeywords: string[] = []
): ManaColor[] {
  const allKws = [...(card.keywords ?? []), ...extraKeywords];
  if (allKws.some((k) => k.toLowerCase() === 'devoid')) {
    return [];
  }
  const colors = (card.colors ?? [])
    .map((c) => c.toUpperCase())
    .filter((c): c is ManaColor =>
      c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G'
    );
  if (colors.length > 0) return colors;

  // Fallback: infer from mana cost if colors array wasn't populated
  if (card.manaCost) {
    const inferred = new Set<ManaColor>();
    for (const m of card.manaCost.matchAll(/\{([^}]+)\}/g)) {
      const sym = m[1].toUpperCase();
      for (const ch of ['W', 'U', 'B', 'R', 'G'] as ManaColor[]) {
        if (sym.includes(ch)) inferred.add(ch);
      }
    }
    return Array.from(inferred);
  }
  return [];
}

/**
 * CR 702.73 — Changeling grants every creature subtype in all zones.
 */
export function cardHasSubtype(
  card: AtomicCard,
  subtype: string,
  extraKeywords: string[] = []
): boolean {
  const target = subtype.trim().toLowerCase();
  if (!target) return false;
  if (
    (card.subtypes ?? []).some((s) => s.toLowerCase() === target) ||
    card.type.toLowerCase().includes(target)
  ) {
    return true;
  }
  const allKws = [...(card.keywords ?? []), ...extraKeywords];
  if (allKws.some((k) => k.toLowerCase() === 'changeling')) {
    // Non-creature land/artifact subtypes aren't granted by Changeling
    const nonCreatureSubtypes = new Set([
      'plains',
      'island',
      'swamp',
      'mountain',
      'forest',
      'desert',
      'gate',
      'aura',
      'equipment',
      'saga',
      'vehicle',
      'treasure',
      'clue',
      'food',
      'blood',
      'map',
    ]);
    if (!nonCreatureSubtypes.has(target)) {
      return true;
    }
  }
  return false;
}

/**
 * Parses a Protection or Hexproof-from quality descriptor (e.g. "black", "red and from green", "instants", "everything").
 */
export function parseProtectionQualities(rawDesc: string): ProtectionQuality[] {
  const cleaned = rawDesc.replace(/\.$/, '').trim();
  const parts = cleaned
    .split(/\s+and\s+(?:from\s+)?|,\s*(?:from\s+)?/i)
    .map((p) => p.replace(/^from\s+/i, '').trim())
    .filter(Boolean);

  const out: ProtectionQuality[] = [];
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'everything' || lower === 'all colors') {
      if (lower === 'everything') {
        out.push({ kind: 'everything', raw: part });
      } else {
        for (const c of ['W', 'U', 'B', 'R', 'G'] as ManaColor[]) {
          out.push({ kind: 'color', color: c, raw: part });
        }
      }
      continue;
    }
    if (lower === 'colorless' || lower === 'colorless spells') {
      out.push({ kind: 'colorless', raw: part });
      continue;
    }
    if (lower === 'multicolored' || lower === 'multicolored spells') {
      out.push({ kind: 'multicolored', raw: part });
      continue;
    }
    if (lower === 'monocolored') {
      out.push({ kind: 'monocolored', raw: part });
      continue;
    }
    if (lower.includes('odd mana value')) {
      out.push({ kind: 'odd_mv', raw: part });
      continue;
    }
    if (lower.includes('even mana value')) {
      out.push({ kind: 'even_mv', raw: part });
      continue;
    }
    if (COLOR_WORD_TO_CODE[lower]) {
      out.push({ kind: 'color', color: COLOR_WORD_TO_CODE[lower], raw: part });
      continue;
    }
    const typeWords: Array<[RegExp, string]> = [
      [/^creatures?$/i, 'Creature'],
      [/^artifacts?$/i, 'Artifact'],
      [/^enchantments?$/i, 'Enchantment'],
      [/^instants?$/i, 'Instant'],
      [/^sorcer(?:y|ies)$/i, 'Sorcery'],
      [/^planeswalkers?$/i, 'Planeswalker'],
      [/^lands?$/i, 'Land'],
    ];
    for (const [re, ct] of typeWords) {
      if (re.test(lower)) {
        out.push({ kind: 'type', cardType: ct, raw: part });
        break;
      }
    }
  }
  return out;
}

export function sourceMatchesQuality(
  sourceCard: AtomicCard,
  quality: ProtectionQuality,
  sourceKeywords: string[] = []
): boolean {
  const colors = getEffectiveColors(sourceCard, sourceKeywords);
  switch (quality.kind) {
    case 'everything':
      return true;
    case 'color':
      return quality.color ? colors.includes(quality.color) : false;
    case 'colorless':
      return colors.length === 0;
    case 'multicolored':
      return colors.length >= 2;
    case 'monocolored':
      return colors.length === 1;
    case 'type':
      return quality.cardType
        ? sourceCard.types.includes(quality.cardType)
        : false;
    case 'odd_mv':
      return (sourceCard.manaValue ?? 0) % 2 === 1;
    case 'even_mv':
      return (sourceCard.manaValue ?? 0) % 2 === 0;
  }
}

/**
 * Parses Ward cost from a keyword string like "Ward {2}", "Ward—Pay 3 life", "Ward—Discard a card".
 */
export function parseWardKeyword(rawKeyword: string): WardCost | null {
  const trimmed = rawKeyword.replace(/\.$/, '').trim();
  const manaMatch = trimmed.match(/^ward\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
  if (manaMatch) {
    return { kind: 'mana', manaCost: manaMatch[1], raw: trimmed };
  }
  const lifeMatch = trimmed.match(/^ward\s*[—-]\s*pay\s+(\d+)\s+life$/i);
  if (lifeMatch) {
    return {
      kind: 'life',
      lifeAmount: parseInt(lifeMatch[1], 10),
      raw: trimmed,
    };
  }
  const discardMatch = trimmed.match(
    /^ward\s*[—-]\s*discard\s+(a|an|one|two|\d+)\s+cards?$/i
  );
  if (discardMatch) {
    const word = discardMatch[1].toLowerCase();
    const n =
      word === 'a' || word === 'an' || word === 'one'
        ? 1
        : word === 'two'
        ? 2
        : parseInt(word, 10) || 1;
    return { kind: 'discard', discardCount: n, raw: trimmed };
  }
  return null;
}

/**
 * Extracts all parameterized keywords (Ward, Protection, Hexproof from, Affinity, numeric keywords)
 * from a permanent's effective keyword list.
 */
export function extractParameterizedKeywords(
  keywords: string[]
): ParsedKeywordParams {
  const result: ParsedKeywordParams = {
    protections: [],
    hexproofFrom: [],
    affinities: [],
    numericParams: {},
  };

  for (const kw of keywords) {
    const trimmed = kw.replace(/\.$/, '').trim();
    const lower = trimmed.toLowerCase();

    // Ward
    if (lower.startsWith('ward')) {
      const ward = parseWardKeyword(trimmed);
      if (ward) result.ward = ward;
      continue;
    }

    // Protection from ...
    const protMatch = trimmed.match(/^protection\s+from\s+(.+)$/i);
    if (protMatch) {
      result.protections.push(...parseProtectionQualities(protMatch[1]));
      continue;
    }

    // Hexproof from ...
    const hexFromMatch = trimmed.match(/^hexproof\s+from\s+(.+)$/i);
    if (hexFromMatch) {
      result.hexproofFrom.push(...parseProtectionQualities(hexFromMatch[1]));
      continue;
    }

    // Affinity for ...
    const affMatch = trimmed.match(/^affinity\s+for\s+(.+)$/i);
    if (affMatch) {
      const targetRaw = affMatch[1].trim().toLowerCase();
      if (targetRaw.startsWith('artifact')) {
        result.affinities.push({ target: 'artifacts', raw: trimmed });
      } else if (targetRaw.startsWith('land')) {
        result.affinities.push({ target: 'lands', raw: trimmed });
      } else if (targetRaw.startsWith('creature')) {
        result.affinities.push({ target: 'creatures', raw: trimmed });
      } else if (targetRaw.startsWith('enchantment')) {
        result.affinities.push({ target: 'enchantments', raw: trimmed });
      } else {
        const singular = targetRaw.endsWith('s')
          ? targetRaw.slice(0, -1)
          : targetRaw;
        result.affinities.push({
          target: 'subtype',
          subtype: singular.charAt(0).toUpperCase() + singular.slice(1),
          raw: trimmed,
        });
      }
      continue;
    }

    // Numeric keywords: Annihilator N, Bushido N, Rampage N, Afflict N, Toxic N, Poisonous N,
    // Frenzy N, Absorb N, Afterlife N, Modular N, Bloodthirst N, Fabricate N, Backup N,
    // Renown N, Vanishing N, Fading N, Crew N, Saddle N, Devour N, Tribute N
    const numMatch = trimmed.match(
      /^(annihilator|bushido|rampage|afflict|toxic|poisonous|frenzy|absorb|afterlife|modular|bloodthirst|fabricate|backup|renown|vanishing|fading|crew|saddle|devour|tribute)\s+(\d+)$/i
    );
    if (numMatch) {
      const key = numMatch[1].toLowerCase();
      const val = parseInt(numMatch[2], 10);
      // Cumulative for additive keywords (Annihilator, Bushido, Afflict, Toxic, Afterlife, Absorb, etc.)
      result.numericParams[key] = (result.numericParams[key] ?? 0) + val;
    }
  }

  return result;
}

export function getNumericKeywordTotal(
  keywords: string[],
  keywordName: string
): number {
  const params = extractParameterizedKeywords(keywords);
  return params.numericParams[keywordName.toLowerCase()] ?? 0;
}

export function hasProtectionFromSource(
  targetKeywords: string[],
  sourceCard: AtomicCard,
  sourceKeywords: string[] = []
): boolean {
  const params = extractParameterizedKeywords(targetKeywords);
  return params.protections.some((q) =>
    sourceMatchesQuality(sourceCard, q, sourceKeywords)
  );
}

export function hasHexproofFromSource(
  targetKeywords: string[],
  sourceCard: AtomicCard,
  sourceKeywords: string[] = []
): boolean {
  const params = extractParameterizedKeywords(targetKeywords);
  return params.hexproofFrom.some((q) =>
    sourceMatchesQuality(sourceCard, q, sourceKeywords)
  );
}

export function getWardCostFromKeywords(keywords: string[]): WardCost | null {
  return extractParameterizedKeywords(keywords).ward ?? null;
}

/**
 * CR 702.41 — Computes total generic mana cost reduction from Affinity keywords.
 */
export function computeAffinityReduction(
  cardKeywords: string[],
  controllerBattlefield: CardInstance[]
): number {
  const params = extractParameterizedKeywords(cardKeywords);
  let reduction = 0;
  for (const aff of params.affinities) {
    const active = controllerBattlefield.filter((p) => !p.phasedOut);
    if (aff.target === 'artifacts') {
      reduction += active.filter((p) => p.card.types.includes('Artifact')).length;
    } else if (aff.target === 'lands') {
      reduction += active.filter((p) => p.card.types.includes('Land')).length;
    } else if (aff.target === 'creatures') {
      reduction += active.filter((p) => p.card.types.includes('Creature')).length;
    } else if (aff.target === 'enchantments') {
      reduction += active.filter((p) =>
        p.card.types.includes('Enchantment')
      ).length;
    } else if (aff.target === 'subtype' && aff.subtype) {
      reduction += active.filter((p) =>
        cardHasSubtype(p.card, aff.subtype!)
      ).length;
    }
  }
  return reduction;
}

/**
 * Comprehensive CR 509 blocking legality check covering ALL WotC evasion & blocking keywords:
 * Flying/Reach, Shadow, Horsemanship, Fear, Intimidate, Skulk, Landwalk (all forms),
 * Protection (B in DEBT), Decayed, Suspected, Detained.
 */
export function evaluateBlockEvasion(params: {
  attackerCard: AtomicCard;
  attackerKeywords: string[];
  attackerPower: number;
  blockerCard: AtomicCard;
  blockerKeywords: string[];
  blockerPower: number;
  blockerDetained?: boolean;
  blockerSuspected?: boolean;
  defenderBattlefield: CardInstance[];
}): { canBlock: boolean; reason?: string } {
  const atkLower = new Set(params.attackerKeywords.map((k) => k.toLowerCase()));
  const blkLower = new Set(params.blockerKeywords.map((k) => k.toLowerCase()));

  // Blocker inability keywords
  if (params.blockerDetained) {
    return { canBlock: false, reason: 'Detained creature cannot block' };
  }
  if (params.blockerSuspected) {
    return { canBlock: false, reason: 'Suspected creature cannot block' };
  }
  if (blkLower.has('decayed')) {
    return { canBlock: false, reason: 'Creature with Decayed cannot block' };
  }

  // Protection (B in DEBT): attacker with protection from blocker's color/type cannot be blocked by it
  if (
    hasProtectionFromSource(
      params.attackerKeywords,
      params.blockerCard,
      params.blockerKeywords
    )
  ) {
    return { canBlock: false, reason: 'Attacker has protection from blocker' };
  }

  // Flying / Reach (CR 702.9 / 702.17)
  if (atkLower.has('flying') && !blkLower.has('flying') && !blkLower.has('reach')) {
    return { canBlock: false, reason: 'Requires Flying or Reach' };
  }

  // Shadow (CR 702.28): creatures with shadow can only block/be blocked by creatures with shadow
  if (atkLower.has('shadow') && !blkLower.has('shadow')) {
    return { canBlock: false, reason: 'Requires Shadow to block' };
  }
  if (!atkLower.has('shadow') && blkLower.has('shadow')) {
    return {
      canBlock: false,
      reason: 'Creature with Shadow can only block creatures with Shadow',
    };
  }

  // Horsemanship (CR 702.31)
  if (atkLower.has('horsemanship') && !blkLower.has('horsemanship')) {
    return { canBlock: false, reason: 'Requires Horsemanship' };
  }

  // Fear (CR 702.36): artifact creatures and/or black creatures only
  if (atkLower.has('fear')) {
    const blkColors = getEffectiveColors(
      params.blockerCard,
      params.blockerKeywords
    );
    const isArtifact = params.blockerCard.types.includes('Artifact');
    if (!isArtifact && !blkColors.includes('B')) {
      return {
        canBlock: false,
        reason: 'Fear: only artifact or black creatures can block',
      };
    }
  }

  // Intimidate (CR 702.13): artifact creatures and/or creatures sharing a color
  if (atkLower.has('intimidate')) {
    const atkColors = getEffectiveColors(
      params.attackerCard,
      params.attackerKeywords
    );
    const blkColors = getEffectiveColors(
      params.blockerCard,
      params.blockerKeywords
    );
    const isArtifact = params.blockerCard.types.includes('Artifact');
    const sharesColor = atkColors.some((c) => blkColors.includes(c));
    if (!isArtifact && !sharesColor) {
      return {
        canBlock: false,
        reason: 'Intimidate: requires artifact or shared color',
      };
    }
  }

  // Skulk (CR 702.118): cannot be blocked by creatures with greater power
  if (atkLower.has('skulk') && params.blockerPower > params.attackerPower) {
    return {
      canBlock: false,
      reason: 'Skulk: cannot be blocked by creature with greater power',
    };
  }

  // Landwalk (CR 702.14): basic, nonbasic, legendary, desert
  const defenderLands = params.defenderBattlefield.filter(
    (p) => !p.phasedOut && p.card.types.includes('Land')
  );
  for (const [walkKw, landSubtype] of Object.entries(BASIC_LANDWALK_TO_SUBTYPE)) {
    if (
      atkLower.has(walkKw) &&
      defenderLands.some((l) => cardHasSubtype(l.card, landSubtype))
    ) {
      return {
        canBlock: false,
        reason: `Unblockable (${walkKw})`,
      };
    }
  }
  if (
    atkLower.has('nonbasic landwalk') &&
    defenderLands.some((l) => !(l.card.supertypes ?? []).includes('Basic'))
  ) {
    return { canBlock: false, reason: 'Unblockable (Nonbasic landwalk)' };
  }
  if (
    atkLower.has('legendary landwalk') &&
    defenderLands.some((l) => (l.card.supertypes ?? []).includes('Legendary'))
  ) {
    return { canBlock: false, reason: 'Unblockable (Legendary landwalk)' };
  }

  return { canBlock: true };
}
