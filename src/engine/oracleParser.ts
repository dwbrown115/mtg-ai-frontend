import keywordsJson from '../../jsonFiles/Keywords.json';
import { parseBoardCondition } from './conditions';
import {
  IKORIA_CRYSTALLINE_GIANT_COUNTERS,
  normalizeCounterType,
} from './counters';
import {
  LibraryCardFilter,
  LibraryPickDestination,
  LookTopRestDestination,
  parseLookTopBlock,
  parseSearchLibraryBlock,
  splitOracleSentences,
} from './libraryOps';
import { FIVE_COLORS } from './mana';
import {
  ActivationCost,
  AtomicCard,
  DynamicStatSource,
  EffectAtom,
  HandExileFilter,
  ManaColor,
  ModalConfig,
  ParsedAbility,
  QuantityExpr,
  SpellMode,
  TargetCriteria,
  TargetRequirement,
  TriggerEvent,
} from './types';

const OFFICIAL_KEYWORD_ABILITIES = new Set(
  keywordsJson.data.keywordAbilities.map((k) => k.toLowerCase())
);

const WORD_TO_NUMBER: Record<string, number> = {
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
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};

const ROMAN_TO_CHAPTER: Record<string, number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
};

function parseCountWord(raw: string | undefined, fallback = 1): number {
  if (!raw) return fallback;
  const cleaned = raw.trim().toLowerCase();
  if (/^\d+$/.test(cleaned)) return parseInt(cleaned, 10);
  return WORD_TO_NUMBER[cleaned] ?? fallback;
}

function parseQuantityExpr(raw: string | undefined, fallback = 1): QuantityExpr {
  if (!raw) return fallback;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'x') return 'X';
  if (cleaned === 'half x') return 'HALF_X_DOWN';
  if (cleaned.includes('its power')) return 'TARGET_POWER';
  if (cleaned.includes('its mana value')) return 'TARGET_MANA_VALUE';
  return parseCountWord(cleaned, fallback);
}

function parseColorWord(word: string): ManaColor[] {
  const lower = word.toLowerCase();
  const colors: ManaColor[] = [];
  if (lower.includes('white')) colors.push('W');
  if (lower.includes('blue')) colors.push('U');
  if (lower.includes('black')) colors.push('B');
  if (lower.includes('red')) colors.push('R');
  if (lower.includes('green')) colors.push('G');
  return colors;
}

function normalizeOracleLines(card: AtomicCard): string[] {
  const rawText = card.text ?? '';
  if (!rawText.trim()) return [];

  const unwrappedLandMana = rawText.replace(
    /\(\{T\}:\s*Add\s+([^)]+)\)/gi,
    '{T}: Add $1'
  );

  const withoutReminder = unwrappedLandMana.replace(/\([^)]*\)/g, '');

  let normalized = withoutReminder;
  if (card.name) {
    const faceNames = card.name
      .split(' // ')
      .map((s) => s.trim())
      .filter(Boolean);
    const GENERIC_LEGENDARY_FIRST_WORDS = new Set([
      'the', 'king', 'lord', 'lady', 'high', 'dark', 'iron', 'soul', 'bone',
      'fire', 'star', 'wild', 'void', 'mind', 'hand', 'wing', 'gold', 'blue',
      'red', 'black', 'white', 'green', 'ancient', 'grand', 'great', 'elder',
      'master', 'avatar', 'spirit', 'shadow', 'dragon', 'knight', 'wizard',
      'angel', 'demon', 'giant', 'tower', 'sword', 'crown', 'heart', 'voice',
      'blade', 'bident', 'hammer', 'mirror', 'chalice', 'amulet', 'shrine',
      'temple', 'throne', 'palace', 'castle', 'garden', 'forest', 'island',
      'plains', 'mountain', 'swamp', 'tusk', 'captain', 'commander', 'general',
    ]);
    for (const faceName of faceNames) {
      const escapedFull = faceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      normalized = normalized.replace(new RegExp(escapedFull, 'gi'), '~');
      if (faceName.includes(',')) {
        const shortName = faceName.split(',')[0].trim();
        if (shortName.length >= 3) {
          const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          normalized = normalized.replace(new RegExp(`\\b${escapedShort}\\b`, 'gi'), '~');
        }
      } else if (/\s+the\s+/i.test(faceName)) {
        const shortName = faceName.split(/\s+the\s+/i)[0].trim();
        if (shortName.length >= 4) {
          const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          normalized = normalized.replace(new RegExp(`\\b${escapedShort}\\b`, 'gi'), '~');
        }
      } else if (/\bLegendary\b/i.test(card.type ?? '')) {
        const firstWord = faceName.split(/\s+/)[0]?.trim() ?? '';
        if (
          firstWord.length >= 4 &&
          /^[A-Z][a-z]+$/.test(firstWord) &&
          !GENERIC_LEGENDARY_FIRST_WORDS.has(firstWord.toLowerCase())
        ) {
          const escapedFirst = firstWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          normalized = normalized.replace(new RegExp(`\\b${escapedFirst}\\b`, 'g'), '~');
        }
      }
    }
  }

  // Normalize WotC 2024 Foundations Oracle self-reference phrasing ("this creature", "this artifact",
  // "this enchantment", "this land", "this Equipment", "this permanent", "this planeswalker", "this spell")
  // while preserving quoted token/granted ability text (e.g., 'with "Sacrifice this creature: Add {C}."').
  normalized = normalized.replace(
    /"[^"]*"|\bthis\s+(?:creature|artifact|enchantment|land|permanent|planeswalker|equipment|aura|vehicle|saga|spell|token)\b/gi,
    (match) => (match.startsWith('"') ? match : '~')
  );

  return normalized
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * Parses rich compositional MTG target clauses across eras (e.g., "target nonblack creature",
 * "target creature card from your graveyard", "target player or planeswalker", 2-target Fight).
 */
export function parseModalHeader(headerText: string, modeCount: number): ModalConfig {
  const lower = headerText.toLowerCase();
  const safeModeCount = Math.max(1, modeCount);
  const allowRepeatModes = /you\s+may\s+choose\s+the\s+same\s+mode\s+more\s+than\s+once/i.test(lower);
  const opponentChooses = /\ban?\s+opponent\s+chooses?\b/i.test(lower);

  if (/chooses?\s+one\s+or\s+more\b/i.test(lower)) {
    return {
      minModes: 1,
      maxModes: safeModeCount,
      allowRepeatModes,
      opponentChooses,
      headerText: opponentChooses ? 'An opponent chooses one or more' : 'Choose one or more',
    };
  }
  if (/chooses?\s+one\s+or\s+both\b/i.test(lower)) {
    return {
      minModes: 1,
      maxModes: Math.min(2, safeModeCount),
      allowRepeatModes,
      opponentChooses,
      headerText: opponentChooses ? 'An opponent chooses one or both' : 'Choose one or both',
    };
  }
  if (/chooses?\s+up\s+to\s+x\b/i.test(lower)) {
    return {
      minModes: 0,
      maxModes: safeModeCount,
      countIsX: true,
      upToX: true,
      allowRepeatModes,
      opponentChooses,
      headerText: opponentChooses ? 'An opponent chooses up to X' : 'Choose up to X',
    };
  }
  if (/chooses?\s+x\b/i.test(lower)) {
    return {
      minModes: 0,
      maxModes: safeModeCount,
      countIsX: true,
      allowRepeatModes,
      opponentChooses,
      headerText: opponentChooses ? 'An opponent chooses X' : 'Choose X',
    };
  }
  const upToMatch = lower.match(/chooses?\s+up\s+to\s+(one|two|three|four|five|\d+)\b/i);
  if (upToMatch) {
    const n = parseCountWord(upToMatch[1], 1);
    const maxModes = allowRepeatModes ? n : Math.min(n, safeModeCount);
    return {
      minModes: 0,
      maxModes,
      allowRepeatModes,
      opponentChooses,
      headerText: `${opponentChooses ? 'An opponent chooses' : 'Choose'} up to ${upToMatch[1]}`,
    };
  }
  const exactMatch = lower.match(/chooses?\s+(one|two|three|four|five|\d+)\b/i);
  if (exactMatch) {
    const n = parseCountWord(exactMatch[1], 1);
    const bounded = allowRepeatModes ? n : Math.min(n, safeModeCount);
    return {
      minModes: bounded,
      maxModes: bounded,
      allowRepeatModes,
      opponentChooses,
      headerText: `${opponentChooses ? 'An opponent chooses' : 'Choose'} ${exactMatch[1]}${
        allowRepeatModes ? ' (repeats allowed)' : ''
      }`,
    };
  }
  return {
    minModes: 1,
    maxModes: 1,
    allowRepeatModes,
    opponentChooses,
    headerText: 'Choose one',
  };
}

export function inferTargetRequirements(text: string): TargetRequirement[] {
  const lower = text.toLowerCase();
  if (!lower.includes('target')) return [];

  const optional = lower.includes('you may');

  // 1. Two-target Fight / Bite ("Target creature you control fights/deals damage ... to target creature you don't control")
  if (
    /target creature you control (?:fights|deals damage equal to its power to) target creature (?:you don't control|an opponent controls)/i.test(
      lower
    )
  ) {
    return [
      {
        criteria: {
          zone: 'battlefield',
          cardTypes: ['Creature'],
          controller: 'self',
        },
        label: 'Select your creature (1 of 2)',
      },
      {
        criteria: {
          zone: 'battlefield',
          cardTypes: ['Creature'],
          controller: 'opponent',
        },
        label: "Select opponent's creature (2 of 2)",
      },
    ];
  }

  // 2. Graveyard recursion / reanimation / exile targets (singular or plural "from graveyards", optional "up to X/N")
  const gyTargetMatch = lower.match(
    /(?:up\s+to\s+(x|\d+|one|two|three|four|five)\s+)?target\s+[^.,;]*cards?[^.,;]*\b(?:from|in)\s+(?:your\s+|an\s+opponent's\s+|a\s+|any\s+)?graveyards?/i
  );
  if (gyTargetMatch) {
    const ownOnly = /\b(?:from|in)\s+your\s+graveyard\b/i.test(lower);
    const oppOnly = /\b(?:from|in)\s+an\s+opponent's\s+graveyard\b/i.test(lower);
    const cardTypes: string[] = [];
    if (lower.includes('creature card')) cardTypes.push('Creature');
    else if (lower.includes('artifact card')) cardTypes.push('Artifact');
    else if (lower.includes('instant or sorcery card')) {
      cardTypes.push('Instant', 'Sorcery');
    }
    const mvMatch = lower.match(/mana value (\d+|x) or less/i);
    const upToRaw = gyTargetMatch[1]?.toLowerCase();
    const maxTargets: number | 'X' | undefined = upToRaw
      ? upToRaw === 'x'
        ? 'X'
        : parseCountWord(upToRaw, 1)
      : undefined;
    const isUpTo = Boolean(upToRaw);
    return [
      {
        criteria: {
          zone: 'graveyard',
          cardTypes: cardTypes.length > 0 ? cardTypes : undefined,
          controller: ownOnly ? 'self' : oppOnly ? 'opponent' : 'any',
          ...(mvMatch
            ? mvMatch[1].toLowerCase() === 'x'
              ? { maxManaValueIsX: true }
              : { maxManaValue: parseInt(mvMatch[1], 10) }
            : {}),
        },
        optional: optional || isUpTo,
        ...(isUpTo ? { minTargets: 0, maxTargets } : {}),
        label: isUpTo
          ? `Select up to ${upToRaw === 'x' ? 'X' : upToRaw} target card(s) from ${
              ownOnly ? 'your graveyard' : oppOnly ? "opponent's graveyard" : 'graveyards'
            }`
          : ownOnly
          ? 'Select target card from your graveyard'
          : oppOnly
          ? "Select target card from opponent's graveyard"
          : 'Select target card from any graveyard',
      },
    ];
  }

  // 3. Stack spell counter target
  if (lower.includes('target spell') || /target .*spell/i.test(lower)) {
    return [
      {
        criteria: { zone: 'stack' },
        optional,
        label: 'Select target spell on the stack',
      },
    ];
  }

  // 4. Any target (Creature, Planeswalker, or Player)
  if (lower.includes('any target')) {
    return [
      {
        criteria: {
          zone: 'battlefield',
          includePlayers: true,
          cardTypes: ['Creature', 'Planeswalker'],
        },
        optional,
        label: 'Select any target (creature, planeswalker, or player)',
      },
    ];
  }

  // 5. Target player or planeswalker (e.g., Boros Charm)
  if (lower.includes('target player or planeswalker')) {
    return [
      {
        criteria: {
          zone: 'battlefield',
          includePlayers: true,
          cardTypes: ['Planeswalker'],
        },
        optional,
        label: 'Select target player or planeswalker',
      },
    ];
  }

  // 6. Target player / target opponent (avoid false-negative when clause creates creature tokens like Kozilek's Command)
  if (
    (lower.includes('target player') || lower.includes('target opponent')) &&
    !/\btarget\s+(?:(?:another|non[a-z-]+|attacking|blocking|tapped|untapped|other)\s+)*creature\b/i.test(
      lower
    )
  ) {
    return [
      {
        criteria: {
          zone: 'battlefield',
          includePlayers: true,
          cardTypes: [],
          controller: lower.includes('target opponent') ? 'opponent' : 'any',
        },
        optional,
        label: lower.includes('target opponent')
          ? 'Select target opponent'
          : 'Select target player',
      },
    ];
  }

  // 7. Compositional permanent criteria on battlefield (scoped to the target noun clause so follow-up token clauses like Beast Within don't pollute target type)
  const targetClauseMatch = lower.match(
    /(?:another\s+)?target\s+[^.,;]+?(?=\s+(?:deals|fights|gets|gains|loses|discards|mills|cant|can't|to\s+its|onto\s+the|under\s+your|into\s+|if\b|unless\b|and\s+(?:put|remove|tap|untap|draw|scry|destroy|exile|deal))|[.,;]|$)/i
  );
  const targetClause = targetClauseMatch ? targetClauseMatch[0] : lower;

  const criteria: TargetCriteria = { zone: 'battlefield' };
  const excludeColors: ManaColor[] = [];
  const excludeTypes: string[] = [];
  const excludeSubtypes: string[] = [];

  if (/\banother\s+target\b/i.test(targetClause)) {
    criteria.anotherOnly = true;
  }

  if (targetClause.includes('nonblack')) excludeColors.push('B');
  if (targetClause.includes('nonwhite')) excludeColors.push('W');
  if (targetClause.includes('nonblue')) excludeColors.push('U');
  if (targetClause.includes('nonred')) excludeColors.push('R');
  if (targetClause.includes('nongreen')) excludeColors.push('G');
  if (excludeColors.length > 0) criteria.excludeColors = excludeColors;

  if (targetClause.includes('nonartifact')) excludeTypes.push('Artifact');
  if (targetClause.includes('nonland')) excludeTypes.push('Land');
  if (excludeTypes.length > 0) criteria.excludeTypes = excludeTypes;

  // Subtype exclusions like "non-Human" (Ikoria Mentors, etc.)
  const nonSubtypeMatches = text.matchAll(/\bnon-([A-Z][a-z]+)\b/g);
  for (const m of nonSubtypeMatches) {
    if (m[1]) excludeSubtypes.push(m[1]);
  }
  if (excludeSubtypes.length > 0) criteria.excludeSubtypes = excludeSubtypes;

  if (targetClause.includes('you control')) criteria.controller = 'self';
  else if (
    targetClause.includes("you don't control") ||
    targetClause.includes('an opponent controls')
  ) {
    criteria.controller = 'opponent';
  }

  if (targetClause.includes('attacking or blocking creature')) {
    criteria.mustBeAttackingOrBlocking = true;
  } else if (targetClause.includes('attacking creature')) {
    criteria.mustBeAttacking = true;
  } else if (targetClause.includes('blocking creature')) {
    criteria.mustBeBlocking = true;
  }
  if (targetClause.includes('tapped creature')) criteria.mustBeTapped = true;

  // CR 122 counter-conditional target filters (e.g. Heartless Act)
  if (/with\s+no\s+counters?\s+on\s+it/i.test(targetClause)) {
    criteria.mustHaveNoCounters = true;
  } else if (/with\s+(?:a\s+|one\s+or\s+more\s+)?counters?\s+on\s+it/i.test(targetClause)) {
    criteria.mustHaveCounters = true;
  }

  const withKwMatch = targetClause.match(
    /with\s+(flying|first strike|double strike|deathtouch|hexproof|indestructible|lifelink|menace|reach|trample|vigilance|haste|defender)\b/i
  );
  if (withKwMatch) {
    const rawKw = withKwMatch[1].trim().toLowerCase();
    criteria.mustHaveKeyword = rawKw.charAt(0).toUpperCase() + rawKw.slice(1);
  }

  const mvMatch = targetClause.match(/mana value (\d+|x) or less/i);
  if (mvMatch) {
    if (mvMatch[1].toLowerCase() === 'x') {
      criteria.maxManaValueIsX = true;
    } else {
      criteria.maxManaValue = parseInt(mvMatch[1], 10);
    }
  }

  const maxPowMatch = targetClause.match(/power (\d+) or less/i);
  if (maxPowMatch) criteria.maxPower = parseInt(maxPowMatch[1], 10);

  const minPowMatch = targetClause.match(/power (\d+) or greater/i);
  if (minPowMatch) criteria.minPower = parseInt(minPowMatch[1], 10);

  if (targetClause.includes('artifact or enchantment')) {
    criteria.cardTypes = ['Artifact', 'Enchantment'];
  } else if (targetClause.includes('artifact or creature')) {
    criteria.cardTypes = ['Artifact', 'Creature'];
  } else if (targetClause.includes('creature or planeswalker')) {
    criteria.cardTypes = ['Creature', 'Planeswalker'];
  } else if (targetClause.includes('creature')) {
    criteria.cardTypes = ['Creature'];
  } else if (targetClause.includes('artifact')) {
    criteria.cardTypes = ['Artifact'];
  } else if (targetClause.includes('enchantment')) {
    criteria.cardTypes = ['Enchantment'];
  } else if (targetClause.includes('planeswalker')) {
    criteria.cardTypes = ['Planeswalker'];
  } else if (/\bland\b/.test(targetClause) && !targetClause.includes('nonland')) {
    criteria.cardTypes = ['Land'];
  }
  // If "target permanent" or "target nonland permanent", cardTypes remains undefined (all permanents minus excludeTypes!)

  const upToPermMatch = lower.match(
    /\bup\s+to\s+(x|\d+|one|two|three|four|five)\s+target\b/i
  );
  const upToPermRaw = upToPermMatch?.[1]?.toLowerCase();
  const maxTargets: number | 'X' | undefined = upToPermRaw
    ? upToPermRaw === 'x'
      ? 'X'
      : parseCountWord(upToPermRaw, 1)
    : undefined;

  return [
    {
      criteria,
      optional: optional || Boolean(upToPermRaw),
      ...(upToPermRaw ? { minTargets: 0, maxTargets } : {}),
      label: `Select ${
        text.match(/(?:up\s+to\s+(?:x|\d+|one|two|three|four|five)\s+|another\s+)?target\s+[a-z\s']+?(?=[.,]|$|\s+to\b|\s+if\b)/i)?.[0] ??
        'target permanent'
      }`,
    },
  ];
}

function normalizeSingularSubtype(word: string): string {
  const clean = word.trim();
  if (/^elves$/i.test(clean)) return 'Elf';
  if (/^dwarves$/i.test(clean)) return 'Dwarf';
  if (/^wolves$/i.test(clean)) return 'Wolf';
  if (/s$/i.test(clean) && !/ss$/i.test(clean)) {
    return clean.slice(0, -1);
  }
  return clean;
}

export function parseEffectClauses(effectText: string): EffectAtom[] {
  const effects: EffectAtom[] = [];

  // Pre-detect Kicker replacement clause ("deals 2 damage to any target. If this spell was kicked, it deals 4 damage instead")
  const kickerDamageMatch = effectText.match(
    /deals\s+(\d+|X)\s+damage\s+to\s+([^.]+)\.\s*If\s+(?:this spell|~)\s+was\s+kicked,\s+it\s+deals\s+(\d+|X)\s+damage\s+instead/i
  );
  if (kickerDamageMatch) {
    const baseAmt = parseQuantityExpr(kickerDamageMatch[1], 1);
    const dest = kickerDamageMatch[2].toLowerCase();
    const kickedAmt = parseQuantityExpr(kickerDamageMatch[3], 1);
    effects.push({
      type: 'DEAL_DAMAGE',
      amount: baseAmt,
      kickedAmount: kickedAmt,
      scope: dest.includes('each opponent') ? 'each_opponent' : 'target',
    });
    return effects;
  }

  const cleanedText = effectText.replace(/\.\s*Round (?:down|up) each time\.?/gi, '').trim();

  // Pre-detect Saga / permanent quoted ability grants BEFORE library/token matchers can hijack the inner text
  // (e.g. Urza's Saga I & II: `~ gains "{2}, {T}: Create a 0/0 colorless Construct artifact creature token..."`)
  const wholeGrantQuotedMatch = cleanedText.match(
    /^~\s+gains?\s+"([^"]+)"(?:\s+until\s+end\s+of\s+turn)?\.?$/i
  );
  if (wholeGrantQuotedMatch) {
    effects.push({
      type: 'MODIFY_CHARACTERISTICS',
      kind: 'grant_ability',
      value: wholeGrantQuotedMatch[1].trim(),
      scope: 'self',
    });
    return effects;
  }

  // Pre-detect NEO transforming Sagas & exile-and-return-transformed clauses
  if (
    /^exile\s+~,\s+then\s+return\s+it\s+to\s+the\s+battlefield\s+transformed(?:\s+under\s+(?:your|its\s+owner's)\s+control)?\.?$/i.test(
      cleanedText
    )
  ) {
    effects.push({ type: 'TRANSFORM_SELF' });
    return effects;
  }

  // Pre-detect multi-sentence "Look at / Reveal the top N cards of your library..." blocks
  // (e.g., Ancient Stirrings, Malevolent Rumble, Impulse, Anticipate, Stock Up, Collected Company)
  const lookTopParsed = parseLookTopBlock(cleanedText);
  if (lookTopParsed) {
    effects.push(lookTopParsed.effect);
    if (lookTopParsed.remainingText.trim().length > 0) {
      effects.push(...parseEffectClauses(lookTopParsed.remainingText));
    }
    return effects;
  }

  // Pre-detect multi-sentence "Search your library for ..." blocks (Reveal-type vs Non-Reveal-type)
  // (e.g., Demonic Tutor, Diabolic Tutor, Vampiric Tutor, Eladamri's Call, Sylvan Scrying, Worldly Tutor)
  const searchLibParsed = parseSearchLibraryBlock(cleanedText);
  if (searchLibParsed) {
    effects.push(searchLibParsed.effect);
    if (searchLibParsed.remainingText.trim().length > 0) {
      effects.push(...parseEffectClauses(searchLibParsed.remainingText));
    }
    return effects;
  }

  // Pre-detect Hand Reveal + Targeted Discard ("Target opponent/player reveals their hand. You choose a <filter> card from it. That player discards that card.")
  const handDiscardBlock = cleanedText.match(
    /^target\s+(opponent|player)\s+reveals\s+their\s+hand\.\s+you\s+choose\s+an?\s+([^.]+?)\s+card\s+from\s+it\.\s+that\s+player\s+discards\s+that\s+card\.?(?:\s*(.*))?$/i
  );
  if (handDiscardBlock) {
    const scope = handDiscardBlock[1].toLowerCase() === 'opponent' ? 'opponent' : 'target_player';
    const desc = handDiscardBlock[2].toLowerCase();
    const excludeTypes: string[] = [];
    if (desc.includes('nonland')) excludeTypes.push('Land');
    if (desc.includes('noncreature')) excludeTypes.push('Creature');
    effects.push({
      type: 'REVEAL_HAND_AND_DISCARD',
      scope,
      excludeTypes: excludeTypes.length > 0 ? excludeTypes : undefined,
    });
    if (handDiscardBlock[3]?.trim()) {
      effects.push(...parseEffectClauses(handDiscardBlock[3].trim()));
    }
    return effects;
  }

  const rawSentences = splitOracleSentences(cleanedText);
  const fragments = rawSentences
    .flatMap((sentence) =>
      sentence.includes('"') ||
      /^exile\s+~,\s+then\s+return\s+it\s+to\s+the\s+battlefield\s+transformed/i.test(sentence.trim())
        ? [sentence]
        : sentence.split(
            /\s+and\s+(?=put\b|remove\b|tap\b|untap\b|proliferate\b|you\b|each opponent\b|draws?\b|loses?\s+(?:\d+|x|half|one|two|three|four|five|life|that)\b|gains?\s+(?:\d+|x|one|two|three|four|five|life|that|control)\b|discards?\b|returns?\b|exiles?\b|mills?\b|sacrifices?\b|create\b|scry\b|it deals\b|~ deals\b)|,?\s+then\s+(?!shuffle)/i
          )
    )
    .map((s) => s.replace(/\.$/, '').trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/^(?:then\s+)?(?:that\s+player\s+)?shuffles?(?:\s+(?:your|their)\s+library)?$/i.test(s) &&
        !/^round\s+(?:up|down)\s+each\s+time$/i.test(s)
    );

  for (const frag of fragments) {
    const lower = frag.toLowerCase();

    // 0a. Strip ability-word prefix, leading "Then ", reflexive trigger "When you do, ", and trailing quote from granted abilities
    const rawStripped = frag
      .replace(/^[A-Za-z][A-Za-z'\s-]{1,24}\s+—\s+/, '')
      .replace(/^(?:then|when\s+you\s+do,?)\s+/i, '')
      .trim();
    const quoteCount = (rawStripped.match(/"/g) ?? []).length;
    const strippedFrag =
      quoteCount % 2 === 1
        ? rawStripped.replace(/^"|"$/g, '').trim()
        : rawStripped;
    const sLower = strippedFrag.toLowerCase();
    if (!strippedFrag || strippedFrag === '//') continue;

    // 0a1. Quoted ability grants (e.g. Urza's Saga I & II) MUST run before token/mana/search matchers!
    const earlyGrantQuotedMatch = strippedFrag.match(
      /^~\s+gains?\s+"([^"]+)"(?:\s+until\s+end\s+of\s+turn)?\.?$/i
    );
    if (earlyGrantQuotedMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_ability',
        value: earlyGrantQuotedMatch[1].trim(),
        scope: 'self',
      });
      continue;
    }
    if (
      /^exile\s+~,\s+then\s+return\s+it\s+to\s+the\s+battlefield\s+transformed(?:\s+under\s+(?:your|its\s+owner's)\s+control)?$/i.test(
        sLower
      )
    ) {
      effects.push({ type: 'TRANSFORM_SELF' });
      continue;
    }

    // 0a2. Spell-modifier conditionals: "If {G} was spent to cast ~, ...", "If ~ was bargained, ...", "If X is 5 or more, ..."
    const castCondMatch = strippedFrag.match(
      /^if\s+(?:\{[^}]+\}(?:\{[^}]+\})*\s+was\s+spent\s+to\s+cast\s+(?:~|it)|~\s+was\s+bargained),\s*(.+)$/i
    );
    if (castCondMatch) {
      const inner = parseEffectClauses(castCondMatch[1]);
      if (inner.length > 0) {
        effects.push(...inner);
        continue;
      }
    }
    if (/^if\s+x\s+is\s+\d+\s+or\s+more,\s+~\s+can't\s+be\s+countered/i.test(sLower)) {
      continue;
    }
    if (/^if\s+~\s+was\s+kicked,\s+that\s+creature\s+can't\s+be\s+regenerated/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'DEAL_DAMAGE') {
        prev.cantRegenerate = true;
        if (sLower.includes('exile it instead')) prev.exileIfDies = true;
      }
      continue;
    }

    // 0b. Leading boardstate conditional clause:
    //     "If you control a Forest, draw a card" / "Unless you control an artifact, ..."
    const leadingIfMatch = strippedFrag.match(/^if\s+([^,]+),\s*(.+)$/i);
    if (leadingIfMatch && !/was\s+kicked/i.test(leadingIfMatch[1])) {
      const cond = parseBoardCondition(leadingIfMatch[1]);
      if (cond) {
        const inner = parseEffectClauses(leadingIfMatch[2]);
        if (inner.length > 0) {
          effects.push({
            type: 'CONDITIONAL',
            condition: cond,
            effects: inner,
          });
          continue;
        }
      }
    }

    const leadingUnlessMatch = strippedFrag.match(/^unless\s+([^,]+),\s*(.+)$/i);
    if (leadingUnlessMatch) {
      const cond = parseBoardCondition(leadingUnlessMatch[1]);
      if (cond) {
        const inner = parseEffectClauses(leadingUnlessMatch[2]);
        if (inner.length > 0) {
          effects.push({
            type: 'CONDITIONAL',
            condition: cond,
            negate: true,
            effects: inner,
          });
          continue;
        }
      }
    }

    // 0c. Modifiers that attach to the immediately preceding atom (mana restriction, counter-exile, damage cant-regen/exile, copy new targets, "It's still a land", "The same is true for...")
    if (/^spend\s+this\s+mana\s+only\s+/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'ADD_MANA') {
        prev.manaRestriction = strippedFrag;
      }
      continue;
    }
    if (
      /^if\s+(?:a|one\s+or\s+more)\s+cards?\s+(?:is|are)\s+exiled\s+with\s+(?:~|this\s+[a-z]+),\s+(?:instead\s+add|add)\s+/i.test(
        sLower
      ) &&
      /\binstead\b/i.test(sLower)
    ) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'ADD_MANA') {
        const afterAdd = strippedFrag.replace(/^.+?\badd\s+/i, '');
        if (/\bor\b/i.test(afterAdd)) {
          const parts = afterAdd.split(/,\s*or\s+|\s+or\s+|,\s*/i);
          const replOpts: ManaColor[][] = [];
          for (const p of parts) {
            const syms = Array.from(p.matchAll(/\{([WUBRGC])\}/gi)).map(
              (m) => m[1].toUpperCase() as ManaColor
            );
            if (syms.length > 0) replOpts.push(syms);
          }
          if (replOpts.length > 0) prev.ifExiledWithSelf = replOpts;
        } else {
          const syms = Array.from(afterAdd.matchAll(/\{([WUBRGC])\}/gi)).map(
            (m) => m[1].toUpperCase() as ManaColor
          );
          if (syms.length > 0) prev.ifExiledWithSelf = [syms];
        }
      }
      continue;
    }
    if (/^if\s+that\s+spell\s+is\s+countered\s+this\s+way,\s+exile\s+it/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'COUNTER_TARGET_SPELL') {
        prev.exileInstead = true;
      }
      continue;
    }
    if (/^(?:a\s+creature|creatures)\s+dealt\s+damage\s+this\s+way\s+can't\s+be\s+regenerated/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'DEAL_DAMAGE') {
        prev.cantRegenerate = true;
      }
      continue;
    }
    if (/^if\s+it's\s+a\s+creature,\s+it\s+can't\s+be\s+regenerated\s+this\s+turn,\s+and\s+if\s+it\s+would\s+die\s+this\s+turn,\s+exile\s+it\s+instead/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'DEAL_DAMAGE') {
        prev.cantRegenerate = true;
        prev.exileIfDies = true;
      }
      continue;
    }
    if (/^if\s+a\s+creature\s+dealt\s+damage\s+this\s+way\s+would\s+die\s+this\s+turn,\s+exile\s+it\s+instead/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'DEAL_DAMAGE') {
        prev.exileIfDies = true;
      }
      continue;
    }
    if (/^it's\s+still\s+a\s+land$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'ANIMATE_PERMANENT') {
        prev.stillLand = true;
      }
      continue;
    }
    if (/^you\s+may\s+choose\s+new\s+targets\s+for\s+the\s+copy/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'COPY_SPELL') {
        prev.chooseNewTargets = true;
      }
      continue;
    }
    if (/^the\s+same\s+is\s+true\s+for\s+/i.test(sLower)) {
      // Continuation of keyword-sharing trigger (e.g. Concerted Effort)
      continue;
    }
    if (/^this\s+ability\s+(?:triggers|costs)\s+/i.test(sLower)) {
      continue;
    }
    if (/^activate\s+(?:no\s+more\s+than|only)\s+/i.test(sLower) || /^you\s+can't\s+activate\s+this\s+ability\s+/i.test(sLower)) {
      continue;
    }

    if (/^any\s+player\s+may\s+activate\s+this\s+ability/i.test(sLower)) {
      continue;
    }
    if (/^choose\s+target\s+opponent\s+who\s+has\s+more\s+life\s+than\s+you/i.test(sLower)) {
      continue;
    }
    if (/^choose\s+(?:up\s+to\s+one\s+other\s+target\s+creature|a\s+player)$/i.test(sLower)) {
      continue;
    }

    // 0d. Delayed triggers (end step, end of combat, upkeep, next main phase)
    if (
      /^(?:if\s+this\s+ability\s+has\s+been\s+activated\s+[^,]+,\s+)?sacrifice\s+(?:~|it|that\s+\w+|them)\s+at\s+(?:the\s+beginning\s+of\s+the\s+next\s+end\s+step|end\s+of\s+combat)/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: sLower.includes('end of combat') ? 'end_of_combat' : 'next_end_step',
        action: 'sacrifice',
        scope: sLower.includes('~') ? 'self' : 'last_created',
      });
      continue;
    }
    if (
      /^(?:destroy\s+(?:it|that\s+creature)\s+at\s+(?:the\s+beginning\s+of\s+the\s+next\s+end\s+step|end\s+of\s+combat)|at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step,\s+destroy\s+(?:it|that\s+creature)(?:\s+if\s+[^.]+)?)$/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: sLower.includes('end of combat') ? 'end_of_combat' : 'next_end_step',
        action: 'destroy',
        scope: 'target',
      });
      continue;
    }
    if (/^exile\s+(?:it|that\s+\w+|the\s+\w+|them)\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step/i.test(sLower)) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_end_step',
        action: 'exile',
        scope: 'last_created',
      });
      continue;
    }
    if (
      /^(?:put\s+that\s+card\s+into\s+your\s+hand\s+at\s+the\s+beginning\s+of\s+your\s+next\s+end\s+step|at\s+the\s+beginning\s+of\s+the\s+end\s+step\s+of\s+that\s+player's\s+next\s+turn,\s+that\s+player\s+returns\s+those\s+cards\s+to\s+their\s+hand)/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_end_step',
        action: 'return_to_hand',
        scope: 'last_created',
      });
      continue;
    }
    const pactUpkeepMatch = strippedFrag.match(
      /^at\s+the\s+beginning\s+of\s+your\s+next\s+upkeep,\s+pay\s+(\{[^}]+\}(?:\{[^}]+\})*)/i
    );
    if (pactUpkeepMatch) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_upkeep',
        action: 'pay_or_lose',
        manaCost: pactUpkeepMatch[1],
      });
      continue;
    }
    if (/^if\s+you\s+don't,\s+you\s+lose\s+the\s+game$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'DELAYED_TRIGGER' && prev.action === 'pay_or_lose') {
        continue;
      }
      effects.push({ type: 'WIN_OR_LOSE_GAME', outcome: 'lose', scope: 'controller' });
      continue;
    }
    if (/^at\s+the\s+beginning\s+of\s+that\s+turn's\s+end\s+step,\s+you\s+lose\s+the\s+game$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'EXTRA_TURN') {
        prev.loseAtEndStep = true;
      } else {
        effects.push({ type: 'WIN_OR_LOSE_GAME', outcome: 'lose', scope: 'controller' });
      }
      continue;
    }

    // 0e. Extra turns, extra combat phases, end the turn, win/lose game, Monarch, Exchange life totals
    const extraTurnMatch = strippedFrag.match(
      /^(?:(target\s+player)\s+)?takes?\s+(?:an|one|(two|three|\d+))\s+extra\s+turns?\s+after\s+this\s+one/i
    );
    if (extraTurnMatch || /^after\s+that\s+turn,\s+that\s+player\s+takes\s+an\s+extra\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'EXTRA_TURN',
        count: extraTurnMatch && extraTurnMatch[2] ? parseCountWord(extraTurnMatch[2], 1) : 1,
        scope:
          (extraTurnMatch && extraTurnMatch[1]) || sLower.includes('that player')
            ? 'target_player'
            : 'controller',
      });
      continue;
    }
    if (/^you\s+control\s+target\s+player\s+during\s+that\s+player's\s+next\s+turn$/i.test(sLower)) {
      effects.push({ type: 'CONTROL_TARGET_PLAYER_TURN' });
      continue;
    }
    if (/^tap\s+all\s+lands\s+target\s+player\s+controls\s+and\s+that\s+player\s+loses\s+all\s+unspent\s+mana$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'target_player_lands' });
      effects.push({ type: 'LOSE_UNSPENT_MANA', scope: 'target_player' });
      continue;
    }
    if (/^target\s+player\s+activates\s+a\s+mana\s+ability\s+of\s+each\s+land\s+they\s+control$/i.test(sLower)) {
      effects.push({ type: 'DRAIN_ALL_LANDS' });
      continue;
    }
    if (/^(?:then\s+)?that\s+player\s+loses\s+all\s+unspent\s+mana$/i.test(sLower) || /^you\s+add\s+the\s+mana\s+lost\s+this\s+way$/i.test(sLower)) {
      effects.push({ type: 'LOSE_UNSPENT_MANA', scope: 'target_player' });
      continue;
    }
    if (/additional\s+combat\s+phase/i.test(sLower)) {
      effects.push({
        type: 'EXTRA_COMBAT_PHASE',
        untapAttackers: /\buntap\s+all\s+attacking\s+creatures\b/i.test(sLower),
        extraMainAfter: /\badditional\s+main\s+phase\b/i.test(sLower),
      });
      continue;
    }
    if (/^(?:if\s+it's\s+your\s+turn,\s+)?end\s+the\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'END_TURN',
        onlyOnOwnTurn: sLower.includes("your turn"),
      });
      continue;
    }
    if (/^end\s+the\s+combat\s+phase$/i.test(sLower)) {
      effects.push({ type: 'END_COMBAT' });
      continue;
    }
    if (/^your\s+opponents\s+can't\s+cast\s+spells\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'CANT_CAST_SPELLS_THIS_TURN', scope: 'opponents' });
      continue;
    }
    if (/^spells\s+you\s+control\s+can't\s+be\s+countered(?:\s+by\s+[a-z\s]+\s+spells)?\s+this\s+turn(?:,\s+and\s+creatures\s+you\s+control\s+can't\s+be\s+the\s+targets\s+of\s+[a-z\s]+\s+spells\s+this\s+turn)?$/i.test(sLower)) {
      effects.push({ type: 'CANT_BE_COUNTERED_THIS_TURN' });
      if (sLower.includes("can't be the targets")) {
        effects.push({ type: 'PUMP_PT', power: 0, toughness: 0, keywords: ['Hexproof'], scope: 'own_creatures' });
      }
      continue;
    }
    if (/^you\s+may\s+cast\s+spells\s+this\s+turn\s+as\s+though\s+they\s+had\s+flash$/i.test(sLower)) {
      effects.push({ type: 'GRANT_FLASH_THIS_TURN' });
      continue;
    }
    const skipTurnsMatch = sLower.match(/^(?:you\s+)?skip\s+your\s+next\s+(one|two|three|four|\d+)\s+turns?$/i);
    if (skipTurnsMatch) {
      effects.push({ type: 'SKIP_TURNS', count: parseCountWord(skipTurnsMatch[1], 1) });
      continue;
    }
    if (/^transform\s+~(?:\s+at\s+the\s+beginning\s+of\s+the\s+next\s+upkeep)?$/i.test(sLower)) {
      effects.push({ type: 'TRANSFORM_SELF' });
      continue;
    }
    if (/^learn$/i.test(sLower)) {
      effects.push({ type: 'LEARN' });
      continue;
    }
    if (/^if\s+it's\s+suspected,\s+it's\s+no\s+longer\s+suspected$/i.test(sLower)) {
      effects.push({ type: 'CLEAR_SUSPECTED' });
      continue;
    }
    if (/^(?:you\s+may\s+)?unattach\s+an\s+equipment\s+from\s+a\s+creature\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNATTACH_EQUIPMENT' });
      continue;
    }
    const empowerMatch = sLower.match(/^empower\s+[a-z]+\s+(\d+)$/i);
    if (empowerMatch) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: '+1/+1',
        count: parseInt(empowerMatch[1], 10),
        scope: 'self',
      });
      continue;
    }
    if (/^(that\s+player|target\s+player|target\s+opponent|your\s+opponents|each\s+player)\s+can't\s+gain\s+life(?:\s+(?:this\s+turn|for\s+the\s+rest\s+of\s+the\s+game))?$/i.test(sLower)) {
      effects.push({
        type: 'CANT_GAIN_LIFE',
        scope: sLower.startsWith('each player')
          ? 'each_player'
          : sLower.startsWith('that player') || sLower.startsWith('target player')
          ? 'target_player'
          : 'opponent',
        restOfGame: sLower.includes('rest of the game'),
      });
      continue;
    }
    if (/^you\s+can't\s+lose\s+the\s+game\s+this\s+turn/i.test(sLower)) {
      effects.push({ type: 'CANT_LOSE_GAME_THIS_TURN' });
      continue;
    }
    if (/^until\s+end\s+of\s+turn,\s+damage\s+that\s+would\s+reduce\s+your\s+life\s+total\s+to\s+less\s+than\s+1\s+reduces\s+it\s+to\s+1\s+instead$/i.test(sLower)) {
      effects.push({ type: 'CANT_LOSE_GAME_THIS_TURN' });
      continue;
    }
    if (/^until\s+your\s+next\s+turn,\s+whenever\s+a\s+creature\s+deals\s+combat\s+damage\s+to\s+~,\s+destroy\s+that\s+creature$/i.test(sLower)) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_upkeep',
        action: 'destroy',
        scope: 'target',
      });
      continue;
    }
    if (/^each\s+player's\s+life\s+total\s+becomes\s+the\s+highest\s+life\s+total\s+among\s+all\s+players$/i.test(sLower)) {
      effects.push({
        type: 'SET_LIFE_TOTAL',
        amount: 'HIGHEST_PLAYER_LIFE',
        scope: 'each_player',
      });
      continue;
    }
    const setLifeMatch = sLower.match(
      /^(that\s+player's|target\s+player's|target\s+opponent's|your|each\s+player's)\s+life\s+total\s+becomes\s+(\d+)$/i
    );
    if (setLifeMatch) {
      const who = setLifeMatch[1];
      effects.push({
        type: 'SET_LIFE_TOTAL',
        amount: parseInt(setLifeMatch[2], 10),
        scope: who.includes('your')
          ? 'controller'
          : who.includes('each')
          ? 'each_player'
          : who.includes('target player')
          ? 'target_player'
          : 'opponent',
      });
      continue;
    }
    const winCounterMatch = strippedFrag.match(
      /^if\s+~\s+has\s+(\w+)\s+or\s+more\s+([a-z]+)\s+counters?\s+on\s+it,\s+you\s+win\s+the\s+game$/i
    );
    if (winCounterMatch) {
      effects.push({
        type: 'WIN_OR_LOSE_GAME',
        outcome: 'win',
        scope: 'controller',
        requireCounter: {
          counterType: normalizeCounterType(winCounterMatch[2]),
          minCount: parseCountWord(winCounterMatch[1], 10),
        },
      });
      continue;
    }
    if (/^you've\s+cast\s+another\s+spell\s+named\s+~\s+this\s+game,\s+you\s+win\s+the\s+game$/i.test(sLower)) {
      effects.push({
        type: 'WIN_OR_LOSE_GAME',
        outcome: 'win',
        scope: 'controller',
        requirePreviouslyCast: true,
      });
      continue;
    }
    if (/^if\s+~\s+was\s+cast\s+from\s+your\s+hand$/i.test(sLower)) {
      // Condition prefix on Approach of the Second Sun (handled by requirePreviouslyCast)
      continue;
    }
    if (/^you\s+win\s+the\s+game$/i.test(sLower)) {
      effects.push({ type: 'WIN_OR_LOSE_GAME', outcome: 'win', scope: 'controller' });
      continue;
    }
    if (/^the\s+game\s+is\s+a\s+draw$/i.test(sLower)) {
      effects.push({ type: 'WIN_OR_LOSE_GAME', outcome: 'draw', scope: 'controller' });
      continue;
    }
    if (/^(?:you|target\s+player)\s+loses?\s+the\s+game$/i.test(sLower)) {
      effects.push({
        type: 'WIN_OR_LOSE_GAME',
        outcome: 'lose',
        scope: sLower.startsWith('target') ? 'target_player' : 'controller',
      });
      continue;
    }
    if (/\bbecomes?\s+the\s+monarch$/i.test(sLower)) {
      effects.push({
        type: 'SET_MONARCH',
        scope: sLower.includes('opponent') ? 'opponent' : 'controller',
      });
      continue;
    }
    if (/^(?:if\s+[^,]+,\s+)?exchange\s+life\s+totals\s+with\s+(?:target\s+opponent|that\s+player)$/i.test(sLower)) {
      effects.push({ type: 'EXCHANGE_LIFE_TOTALS' });
      continue;
    }
    if (/^exchange\s+target\s+opponent's\s+life\s+total\s+with\s+~'s\s+toughness$/i.test(sLower)) {
      effects.push({ type: 'EXCHANGE_LIFE_TOTALS', withSelfToughness: true });
      continue;
    }
    // Planeswalker emblems: "You get an emblem with \"...\""
    const emblemMatch = strippedFrag.match(/^you\s+get\s+an\s+emblem\s+with\s+"([^"]+)"$/i);
    if (emblemMatch) {
      const embText = emblemMatch[1].trim();
      effects.push({
        type: 'CREATE_EMBLEM',
        text: embText,
        grantsIndestructible: /\bindestructible\b/i.test(embText),
        swampBonusMana: /swamps\s+you\s+control\s+have\s+'\{T\}:\s*Add\s+\{B\}/i.test(embText),
      });
      continue;
    }
    // Delayed end-step / upkeep / next-main-phase return, mana, or draw
    if (/^at\s+the\s+beginning\s+of\s+your\s+next\s+main\s+phase,\s+add\s+an\s+amount\s+of\s+\{C\}/i.test(sLower)) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_main_phase',
        action: 'add_colorless_mana',
        scope: 'self',
      });
      continue;
    }
    if (/^its\s+controller\s+may\s+draw\s+up\s+to\s+(one|two|three|\d+)\s+cards?\s+at\s+the\s+beginning\s+of\s+the\s+next\s+turn's\s+upkeep$/i.test(sLower)) {
      const dm = sLower.match(/up\s+to\s+(one|two|three|\d+)/i);
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_upkeep',
        action: 'draw_cards',
        count: parseCountWord(dm?.[1], 2),
        scope: 'opponent',
      });
      continue;
    }
    if (/^(?:its\s+controller\s+sacrifices\s+it|sacrifice\s+the\s+token|exile\s+all\s+tokens\s+created\s+with\s+(?:it|~))\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step$/i.test(sLower)) {
      effects.push({
        type: 'DELAYED_TRIGGER',
        when: 'next_end_step',
        action: sLower.startsWith('exile') ? 'exile' : 'sacrifice',
        scope: sLower.includes('token') ? 'last_created' : 'target',
      });
      continue;
    }
    if (
      /^(?:at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step,\s+)?return\s+(?:~|it|those\s+cards)\s+to\s+the\s+battlefield\s+(?:tapped\s+)?under\s+(?:their\s+owner's|its\s+owner's|your)\s+control(?:\s+with\s+an\s+additional\s+\+1\/\+1\s+counter\s+on\s+it)?(?:\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step)?$/i.test(
        sLower
      )
    ) {
      if (sLower.includes('next end step')) {
        effects.push({
          type: 'DELAYED_TRIGGER',
          when: 'next_end_step',
          action: 'return_from_exile',
          tapped: sLower.includes('tapped'),
          withPlusOneCounter: sLower.includes('+1/+1 counter'),
          scope: sLower.includes('return ~') ? 'self' : 'target',
        });
      } else {
        effects.push({
          type: 'PLAY_OR_RETURN_EXILED',
          action: 'return_battlefield',
          fromZone: 'exile',
        });
      }
      continue;
    }

    // 0f. Sacrifice unless pay ("sacrifice ~ unless you pay {B}", "sacrifice ~ unless you pay 2 life", "sacrifice it unless you return a non-Lair / untapped Forest land you control to its owner's hand")
    const sacUnlessPayMatch = strippedFrag.match(
      /^sacrifice\s+(?:~|it)\s+unless\s+you\s+pay\s+(?:(\{[^}]+\}(?:\{[^}]+\})*)|(\d+)\s+life)$/i
    );
    if (sacUnlessPayMatch) {
      effects.push({
        type: 'SACRIFICE_UNLESS_PAY',
        manaCost: sacUnlessPayMatch[1],
        payLife: sacUnlessPayMatch[2] ? parseInt(sacUnlessPayMatch[2], 10) : undefined,
      });
      continue;
    }
    const sacUnlessReturnLandMatch = strippedFrag.match(
      /^sacrifice\s+(?:~|it)\s+unless\s+you\s+return\s+an?\s+(?:untapped\s+)?(?:non-([A-Z][a-z]+)\s+land|([A-Z][a-z]+))\s+you\s+control\s+to\s+its\s+owner's\s+hand$/i
    );
    if (sacUnlessReturnLandMatch) {
      effects.push({
        type: 'SACRIFICE_UNLESS_PAY',
        returnNonSubtype: sacUnlessReturnLandMatch[1],
        returnLandSubtype: sacUnlessReturnLandMatch[2],
      });
      continue;
    }

    // 0g. Optional pay cost ("you may pay {3}", "you may pay {4} and 2 life", "that player may pay {2}", "you may pay {X}, where X is...", "you may pay {2}{R} any number of times")
    const optPayMatch = strippedFrag.match(
      /^(?:if\s+[^,]+,\s+)?(you|that\s+player|target\s+opponent)\s+may\s+pay\s+(\{[^}]+\}(?:\{[^}]+\})*)(?:\s+and\s+(\d+)\s+life)?(?:\s+any\s+number\s+of\s+times)?(?:,\s+where\s+.+)?$/i
    );
    if (optPayMatch) {
      effects.push({
        type: 'OPTIONAL_PAY_COST',
        who: optPayMatch[1].toLowerCase() === 'you' ? 'controller' : 'opponent',
        manaCost: optPayMatch[2],
        payLife: optPayMatch[3] ? parseInt(optPayMatch[3], 10) : undefined,
      });
      continue;
    }

    // 0h. "If you do, <effect>" / "If you lose the flip, <effect>" / "If they lose the flip, <effect>" / "If it comes up tails, <effect>"
    const ifDoMatch = strippedFrag.match(
      /^(?:if\s+you\s+do|if\s+you\s+lose\s+the\s+flip|if\s+they\s+lose\s+the\s+flip|if\s+it\s+comes\s+up\s+(?:heads|tails)),\s+(.+)$/i
    );
    if (ifDoMatch) {
      const inner = parseEffectClauses(ifDoMatch[1]);
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'OPTIONAL_PAY_COST') {
        prev.ifPaid = [...(prev.ifPaid ?? []), ...inner];
        continue;
      }
      if (prev && prev.type === 'FLIP_COIN') {
        if (/lose|tails/i.test(strippedFrag)) {
          prev.onLose = [...(prev.onLose ?? []), ...inner];
        } else {
          prev.onWin = [...(prev.onWin ?? []), ...inner];
        }
        continue;
      }
      if (inner.length > 0) {
        effects.push(...inner);
        continue;
      }
    }

    // 0i. Flip a coin / Roll a die / Clash / Self-copy
    if (/^(?:(?:that\s+player|you\s+and\s+target\s+opponent\s+each)\s+)?flips?\s+a\s+coin/i.test(sLower)) {
      effects.push({
        type: 'FLIP_COIN',
        repeatCount: sLower.includes('that many times') ? 'LAST_AMOUNT' : 1,
      });
      continue;
    }
    if (/^(?:if\s+you\s+lose\s+a\s+flip,\s+~\s+has\s+no\s+effect|repeat\s+this\s+process\s+until\s+)/i.test(sLower)) {
      continue;
    }
    if (/^if\s+(?:~\s+was\s+cast\s+from\s+a\s+graveyard|the\s+player\s+does),\s+(?:you|they)\s+may\s+copy\s+~/i.test(sLower)) {
      effects.push({ type: 'COPY_SPELL', scope: 'self', chooseNewTargets: true });
      continue;
    }
    const rollDieMatch = strippedFrag.match(/^(?:you\s+)?rolls?\s+a\s+d(\d+)$/i);
    if (rollDieMatch) {
      effects.push({ type: 'ROLL_DIE', sides: parseInt(rollDieMatch[1], 10) });
      continue;
    }
    if (/^clash\s+with\s+an\s+opponent$/i.test(sLower)) {
      effects.push({ type: 'CLASH' });
      continue;
    }

    // 0i2. Reveal / Peek opponent's hand & follow-up card selection/discard
    if (
      /^(?:target\s+(opponent|player)\s+reveals\s+their\s+hand|look\s+at\s+(?:target\s+(opponent|player)'s\s+hand|a\s+card\s+at\s+random\s+in\s+target\s+(opponent|player)'s\s+hand))$/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: sLower.includes('opponent') ? 'opponent' : 'target_player',
        viewOnly: true,
      });
      continue;
    }
    if (/^look\s+at\s+target\s+(opponent|player)'s\s+hand\s+and\s+choose\s+(one|two|three|\d+)\s+cards?\s+from\s+it$/i.test(sLower)) {
      effects.push({
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: sLower.includes('opponent') ? 'opponent' : 'target_player',
        viewOnly: true,
      });
      continue;
    }
    if (/^put\s+them\s+on\s+top\s+of\s+that\s+player's\s+library\s+in\s+any\s+order$/i.test(sLower)) {
      effects.push({
        type: 'PUT_HAND_ON_TOP_LIBRARY',
        count: 2,
        scope: 'opponent',
      });
      continue;
    }
    if (/^you\s+choose\s+an?\s+(?:[^.]+?\s+)?card(?:\s+from\s+it)?(?:\s+with\s+[^.]+)?(?:\s+from\s+it)?$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'REVEAL_HAND_AND_DISCARD') {
        prev.viewOnly = false;
        if (sLower.includes('nonland')) prev.excludeTypes = [...(prev.excludeTypes ?? []), 'Land'];
        if (sLower.includes('noncreature')) prev.excludeTypes = [...(prev.excludeTypes ?? []), 'Creature'];
        continue;
      }
      effects.push({
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: 'opponent',
        excludeTypes: sLower.includes('nonland') ? ['Land'] : undefined,
      });
      continue;
    }
    if (/^that\s+player\s+discards\s+that\s+card$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'REVEAL_HAND_AND_DISCARD') {
        prev.viewOnly = false;
        continue;
      }
      effects.push({ type: 'DISCARD', count: 1, scope: 'opponent' });
      continue;
    }
    if (/^discards?\s+an?\s+(creature|artifact|enchantment|land|instant|sorcery|nonland)\s+card\s+at\s+random$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'REVEAL_HAND_AND_DISCARD') {
        prev.viewOnly = false;
        prev.randomDiscard = true;
        continue;
      }
      effects.push({ type: 'DISCARD', count: 1, scope: 'opponent', random: true });
      continue;
    }

    // 0j. Choose option ("Choose a creature type", "Choose a color", "Choose a number", "Choose up to one creature", "choose a land of each basic land type", "choose a land card name")
    if (/^(?:each\s+player\s+)?chooses?\s+a\s+creature\s+type$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'creature_type' });
      continue;
    }
    if (/^choose\s+a\s+color$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'color' });
      continue;
    }
    if (/^choose\s+a\s+number$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'number' });
      continue;
    }
    if (/^choose\s+a(?:n?\s+[a-z]+)?\s+card\s+name$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'card_name' });
      continue;
    }
    if (
      /^(?:for\s+each\s+player,\s+|an\s+opponent\s+|that\s+player\s+|you\s+and\s+target\s+opponent\s+each\s+secretly\s+)?chooses?\s+(?:up\s+to\s+)?(?:one|two|three|a|x|\d+)?\s*(?:target\s+)?(?:[a-z]+\s+)?(?:creatures?|artifact\s+or\s+enchantment|cards?)(?:\s+(?:you|they|that\s+player)\s+controls?|\s+in\s+(?:your|that\s+player's)\s+(?:hand|graveyard)|\s+cards?\s+in\s+(?:your|that\s+player's)\s+graveyard)?$/i.test(
        sLower
      ) ||
      /^choose\s+(?:up\s+to\s+)?(?:one|two|three)\s+target\s+creature\s+cards?\s+in\s+(?:your|that\s+player's)\s+graveyard$/i.test(sLower)
    ) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'creature' });
      continue;
    }
    if (/^choose\s+a\s+land\s+of\s+each\s+basic\s+land\s+type$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'basic_land_types' });
      continue;
    }
    if (/^an\s+opponent\s+chooses\s+one\s+of\s+them$/i.test(sLower)) {
      effects.push({ type: 'CHOOSE_OPTION', choiceKind: 'creature' });
      continue;
    }

    // 1. Mana production:
    // - "Add three mana of any one color" / "Add one mana of any color"
    // - "Add X mana of any one color..." / "Add X mana in any combination of colors"
    // - "Add one mana of any type that land produced" / "Add one mana of the chosen color"
    // - "Add an amount of mana of that color equal to your devotion to that color"
    // - "Add ~'s last noted type and amount of mana"
    // - "Add {G} for each Elf you control"
    // - "Add {B}{B}{B}" / "Add {R} or {W}"
    if (
      /^(?:add\s+|its\s+controller\s+adds\s+an\s+additional\s+|for\s+each\s+color\s+among\s+permanents\s+you\s+control,\s+add\s+|if\s+~\s+has\s+a\s+luck\s+counter\s+on\s+it,\s+instead\s+add\s+)/i.test(
        strippedFrag
      )
    ) {
      const anyColorMatch = sLower.match(
        /adds?\s+(?:an\s+additional\s+)?(one|two|three|four|five|x|\d+)\s+mana\s+(?:of\s+any\s+(?:one\s+)?(?:color|type(?:\s+that\s+land\s+produced)?|of\s+the\s+exiled\s+card's\s+colors)|of\s+(?:the\s+chosen|that)\s+color|in\s+any\s+combination\s+of\s+colors)/i
      );
      if (anyColorMatch) {
        const rawCnt = anyColorMatch[1].toLowerCase();
        const isX = rawCnt === 'x';
        const count = isX ? 1 : parseCountWord(rawCnt, 1);
        effects.push({
          type: 'ADD_MANA',
          options: FIVE_COLORS.map((c) => Array(count).fill(c) as ManaColor[]),
          ...(isX ? { dynamicCount: 'X' } : {}),
          anyOneColor:
            sLower.includes('any one color') ||
            sLower.includes('chosen color') ||
            sLower.includes('that color'),
          anyColorCombo: sLower.includes('any combination'),
        });
        continue;
      }

      if (/add\s+an\s+amount\s+of\s+mana\s+of\s+that\s+color\s+equal\s+to\s+your\s+devotion/i.test(sLower)) {
        effects.push({
          type: 'ADD_MANA',
          options: FIVE_COLORS.map((c) => [c]),
          dynamicCount: 'DEVOTION',
          anyOneColor: true,
        });
        continue;
      }

      if (/add\s+~'s\s+last\s+noted\s+type\s+and\s+amount\s+of\s+mana/i.test(sLower)) {
        effects.push({
          type: 'ADD_MANA',
          options: FIVE_COLORS.map((c) => [c]),
          dynamicCount: 'LAST_AMOUNT',
          anyOneColor: true,
        });
        continue;
      }

      const scaleSubtypeMatch = strippedFrag.match(
        /add\s+\{([WUBRGC])\}\s+for\s+each\s+([A-Za-z]+)\s+you\s+control/i
      );
      if (scaleSubtypeMatch) {
        const col = scaleSubtypeMatch[1].toUpperCase() as ManaColor;
        const subtype = normalizeSingularSubtype(scaleSubtypeMatch[2]);
        effects.push({
          type: 'ADD_MANA',
          options: [[col]],
          scaleBySubtype: subtype,
        });
        continue;
      }

      if (sLower.includes(' or ')) {
        const parts = strippedFrag
          .replace(/^add\s+/i, '')
          .split(/,\s*or\s+|\s+or\s+|,\s*/i);
        const options: ManaColor[][] = [];
        for (const p of parts) {
          const syms = Array.from(p.matchAll(/\{([WUBRGC])\}/gi)).map(
            (m) => m[1].toUpperCase() as ManaColor
          );
          if (syms.length > 0) options.push(syms);
        }
        if (options.length > 0) {
          effects.push({ type: 'ADD_MANA', options });
          continue;
        }
      } else {
        const syms = Array.from(strippedFrag.matchAll(/\{([WUBRGC])\}/gi)).map(
          (m) => m[1].toUpperCase() as ManaColor
        );
        if (syms.length > 0) {
          effects.push({ type: 'ADD_MANA', options: [syms] });
          continue;
        }
      }
    }

    // 2. Fight / Bite (including "you may have it fight up to one target creature you don't control", "Target Beast creature you control fights target creature an opponent controls")
    if (
      /target\s+(?:[a-z-]+\s+)?creature\s+you\s+control\s+fights\s+(?:up\s+to\s+one\s+)?target\s+creature/i.test(sLower) ||
      /(?:you\s+may\s+have\s+)?(?:it|~)\s+fights?\s+(?:up\s+to\s+one\s+)?target\s+creature/i.test(sLower)
    ) {
      effects.push({ type: 'FIGHT_TARGETS', oneWayBite: false });
      continue;
    }
    if (
      /target creature you control deals damage equal to its power to target creature/i.test(
        sLower
      )
    ) {
      effects.push({ type: 'FIGHT_TARGETS', oneWayBite: true });
      continue;
    }

    // 3. Graveyard Reanimation / Recursion:
    // - "Return/Put (X) target ... card(s) from your/a/that player's graveyard onto/to the battlefield / to your hand"
    // - "Return this card from your graveyard to the battlefield tapped / to your hand"
    // - "Put this card from your graveyard on top of your library"
    // - "return that card / the other / the chosen cards to the battlefield (tapped) / to your hand"
    // - "return a card from your graveyard to your hand for each card discarded this way"
    // - "each player chooses a creature type and returns any number of cards of that type from their graveyard to their hand"
    if (/^put\s+(?:this\s+card|~)\s+from\s+your\s+graveyard\s+on\s+top\s+of\s+your\s+library/i.test(sLower)) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'top_of_library',
        returnSelf: true,
      });
      continue;
    }
    const returnSelfBoardMatch = sLower.match(
      /^return\s+(?:this\s+card|~|it)(?:\s+from\s+your\s+graveyard)?\s+to\s+the\s+battlefield(?:\s+tapped)?(?:\s+under\s+(?:your|its\s+owner's)\s+control)?(?:\s+with\s+(a|an|one|two|three|four|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+it)?$/i
    );
    if (returnSelfBoardMatch) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'battlefield',
        returnSelf: true,
        entersTapped: sLower.includes('tapped'),
        withCounter: returnSelfBoardMatch[1]
          ? {
              counterType: normalizeCounterType(returnSelfBoardMatch[2]),
              count: parseCountWord(returnSelfBoardMatch[1], 1),
            }
          : undefined,
      });
      continue;
    }
    if (/^return\s+(?:this\s+card|~)\s+from\s+your\s+graveyard\s+to\s+your\s+hand/i.test(sLower)) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'hand',
        returnSelf: true,
      });
      continue;
    }
    if (/^return\s+all\s+artifact\s+and\s+enchantment\s+cards\s+from\s+all\s+graveyards\s+to\s+the\s+battlefield/i.test(sLower)) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'battlefield',
        allGraveyards: true,
        cardTypes: ['Artifact', 'Enchantment'],
      });
      continue;
    }
    if (
      !/\bcounters?\b/i.test(sLower) &&
      (/(?:return|put)s?\s+(?:(?:up\s+to\s+)?(?:one|two|three|four|five|x|\d+)\s+)?(?:target\s+)?.*cards?.*(?:from|in)\s+(?:your|a|their|that\s+player's|an\s+opponent's)\s+graveyard/i.test(
        sLower
      ) ||
      /^return\s+from\s+your\s+graveyard\s+to\s+the\s+battlefield\s+any\s+number\s+of\s+target\s+creature\s+cards/i.test(sLower) ||
      /^return\s+to\s+your\s+hand\s+target\s+.*card\s+in\s+your\s+graveyard/i.test(sLower) ||
      /^return\s+all\s+([A-Z][a-z]+)\s+creature\s+cards\s+from\s+your\s+graveyard\s+to\s+the\s+battlefield/i.test(
        sLower
      ) ||
      /^for\s+each\s+color,\s+return\s+up\s+to\s+one\s+target\s+card\s+of\s+that\s+color\s+from\s+your\s+graveyard/i.test(
        sLower
      ) ||
      /^return\s+a\s+card\s+from\s+your\s+graveyard\s+to\s+your\s+hand\s+for\s+each\s+card\s+discarded/i.test(
        sLower
      ) ||
      /returns?\s+any\s+number\s+of\s+cards\s+of\s+that\s+type\s+from\s+their\s+graveyard\s+to\s+their\s+hand/i.test(
        sLower
      ) ||
      /^(?:if\s+you\s+gained\s+\d+\s+or\s+more\s+life\s+this\s+turn,\s+)?return\s+(?:that\s+card|the\s+other|the\s+chosen\s+cards?|the\s+top\s+creature\s+card\s+of\s+your\s+graveyard|a\s+creature\s+card\s+put\s+into\s+a\s+graveyard\s+this\s+way)\s+to\s+(?:the\s+battlefield|your\s+hand|its\s+owner's\s+hand)(?:\s+instead)?/i.test(
        sLower
      ) ||
      /^put\s+those\s+cards\s+onto\s+the\s+battlefield\s+under\s+your\s+control$/i.test(sLower) ||
      /if\s+it\s+had\s+no\s+counters\s+on\s+it,\s+return\s+it\s+to\s+the\s+battlefield/i.test(
        sLower
      ))
    ) {
      const toBoard = sLower.includes('battlefield');
      const cntM = sLower.match(/(?:up\s+to\s+|returns?\s+)(one|two|three|four|five|x|\d+)/i);
      const subAllM = strippedFrag.match(/return\s+all\s+([A-Z][a-z]+)\s+creature\s+cards/i);
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: toBoard ? 'battlefield' : 'hand',
        count: subAllM
          ? 99
          : /\breturn\s+x\s+target\b|any\s+number\s+of\s+target/i.test(sLower)
          ? 'X'
          : sLower.includes('for each card discarded')
          ? 'LAST_DISCARDED'
          : sLower.includes('chosen cards') || sLower.includes('those cards')
          ? 2
          : cntM
          ? parseQuantityExpr(cntM[1], 1)
          : 1,
        entersTapped: sLower.includes('tapped'),
        fromOpponent:
          sLower.includes("that player's graveyard") ||
          sLower.includes("opponent's graveyard"),
        allGraveyards: sLower.includes('those cards onto the battlefield'),
        subtypeFilter: subAllM ? normalizeSingularSubtype(subAllM[1]) : undefined,
        eachColor: sLower.startsWith('for each color'),
      });
      continue;
    }

    // 4. Return ~ to its owner's hand (e.g. Rancor)
    if (/return\s+~\s+to\s+its\s+owner's\s+hand/i.test(sLower)) {
      effects.push({ type: 'RETURN_SELF_TO_HAND' });
      continue;
    }

    // 5. Counter spell or ability (including Stifle, Bind, Desertion)
    if (
      /counter\s+target\s+.*(?:spell|ability)/i.test(sLower) ||
      /^counter\s+(?:it|that\s+spell(?:\s+or\s+ability)?)(?:\s+unless\s+(?:that\s+player|its\s+controller)\s+pays\s+(\{[^}]+\}))?/i.test(
        sLower
      )
    ) {
      const unlessMatch = strippedFrag.match(/unless\s+(?:that\s+player|its\s+controller)\s+pays\s+(\{[^}]+\}(?:\{[^}]+\})*)/i);
      effects.push({
        type: 'COUNTER_TARGET_SPELL',
        unlessPayCost: unlessMatch?.[1],
        targetSelfTrigger: !sLower.includes('target'),
        canCounterAbilities: sLower.includes('ability'),
      });
      continue;
    }
    if (/^if\s+an\s+artifact\s+or\s+creature\s+spell\s+is\s+countered\s+this\s+way,\s+put\s+that\s+card\s+onto\s+the\s+battlefield/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'COUNTER_TARGET_SPELL') {
        prev.stealIfPermanent = true;
      }
      continue;
    }

    // 5a. Copy spell or ability / Redirect targets ("copy that spell", "copy that ability", "copy target activated or triggered ability you control", "copy that spell twice")
    if (/^(?:when\s+you\s+next\s+cast\s+[^,]+,\s+|if\s+~\s+was\s+cast\s+from\s+a\s+graveyard,\s+)?(?:you\s+may\s+)?copy\s+(?:that|target)\s+(?:.*(?:spell|ability)|ability)(?:\s+twice\s+instead)?/i.test(sLower)) {
      effects.push({
        type: 'COPY_SPELL',
        scope: 'target',
        copyCount: sLower.includes('twice') ? 2 : 1,
      });
      continue;
    }
    if (
      /^you\s+may\s+choose\s+new\s+targets\s+for\s+target\s+(?:instant\s+or\s+sorcery\s+)?spell(?:\s+or\s+ability)?$/i.test(sLower) ||
      /^change\s+the\s+target\s+of\s+target\s+spell/i.test(sLower)
    ) {
      effects.push({ type: 'CHANGE_TARGETS' });
      continue;
    }
    if (/^the\s+new\s+target\s+must\s+be\s+/i.test(sLower) || /^you\s+may\s+choose\s+new\s+targets\s+for\s+the\s+copies$/i.test(sLower)) {
      continue;
    }
    if (/^each\s+copy\s+targets\s+a\s+different\s+one\s+of\s+those\s+creatures$/i.test(sLower)) {
      continue;
    }

    // 5b. "It/They/That creature can't be regenerated" modifier for prior DESTROY atom
    if (/^(?:it|they|that\s+creature)\s+can't\s+be\s+regenerated$/i.test(lower)) {
      const prev = effects[effects.length - 1];
      if (
        prev &&
        (prev.type === 'DESTROY_TARGET' ||
          prev.type === 'DESTROY_ALL_CREATURES' ||
          prev.type === 'DESTROY_ALL')
      ) {
        prev.cantRegenerate = true;
      }
      continue;
    }

    // 6. Destroy all/each <filter> ("Destroy all creatures", "Destroy all artifacts and enchantments", "Destroy all non-Dinosaur creatures", "Destroy each artifact, creature, and enchantment with mana value X or less", "if you cast it from your hand, destroy all other creatures")
    const destroyAllMatch = frag.match(/(?:^|,\s*)destroy\s+(?:all|each)\s+(.+)$/i);
    if (destroyAllMatch) {
      const desc = destroyAllMatch[1].trim();
      const descLower = desc.toLowerCase();
      if (descLower === 'creatures') {
        effects.push({ type: 'DESTROY_ALL_CREATURES' });
        continue;
      }
      const cardTypes: string[] = [];
      const excludeColors: ManaColor[] = [];
      const excludeTypes: string[] = [];
      const excludeSubtypes: string[] = [];

      if (/\bnonwhite\b/i.test(descLower)) excludeColors.push('W');
      if (/\bnonblue\b/i.test(descLower)) excludeColors.push('U');
      if (/\bnonblack\b/i.test(descLower)) excludeColors.push('B');
      if (/\bnonred\b/i.test(descLower)) excludeColors.push('R');
      if (/\bnongreen\b/i.test(descLower)) excludeColors.push('G');
      if (/\bnonland\b/i.test(descLower)) excludeTypes.push('Land');
      if (/\bnonartifact\b/i.test(descLower)) excludeTypes.push('Artifact');
      for (const m of desc.matchAll(/\bnon-([A-Z][a-z]+)\b/g)) {
        if (m[1]) excludeSubtypes.push(m[1]);
      }
      if (/\bcreatures?\b/i.test(descLower)) cardTypes.push('Creature');
      if (/\bartifacts?\b/i.test(descLower) && !descLower.includes('nonartifact')) {
        cardTypes.push('Artifact');
      }
      if (/\benchantments?\b/i.test(descLower)) cardTypes.push('Enchantment');
      if (/\blands?\b/i.test(descLower) && !descLower.includes('nonland')) {
        cardTypes.push('Land');
      }
      if (/\bplaneswalkers?\b/i.test(descLower)) cardTypes.push('Planeswalker');

      effects.push({
        type: 'DESTROY_ALL',
        cardTypes: cardTypes.length > 0 ? cardTypes : undefined,
        excludeColors: excludeColors.length > 0 ? excludeColors : undefined,
        excludeTypes: excludeTypes.length > 0 ? excludeTypes : undefined,
        excludeSubtypes: excludeSubtypes.length > 0 ? excludeSubtypes : undefined,
      });
      continue;
    }

    // 7. Destroy / Exile / Bounce / Attach / Control
    if (/^(?:you\s+may\s+)?destroy\s+~$/i.test(sLower)) {
      effects.push({ type: 'DESTROY_TARGET', targetSelf: true });
      continue;
    }
    if (
      /(?:you may )?destroy\s+(?:(?:up\s+to\s+)?(?:one|two|three|four|five|six|seven|x|\d+)\s+)?target\b/i.test(sLower) ||
      /^(?:you may )?destroy\s+(?:that\s+[a-z]+(?:\s+(?:if\s+[^.]+|at\s+end\s+of\s+combat))?|those\s+\w+|it|the\s+rest)$/i.test(sLower)
    ) {
      effects.push({ type: 'DESTROY_TARGET' });
      continue;
    }
    if (/^(?:(?:if\s+(?:this\s+card\s+is\s+in\s+your\s+graveyard|it\s+entered\s+from\s+your\s+graveyard[^,]*),\s+))?(?:you\s+may\s+)?exile\s+(?:~|this\s+card|it)$/i.test(sLower)) {
      effects.push({ type: 'EXILE_SELF' });
      continue;
    }
    if (/^exile\s+[a-z\s~]+\s+and\s+target\s+permanent$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'self_and_target',
      });
      continue;
    }
    if (/^exile\s+a\s+land\s+you\s+control$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'own_land',
        count: 1,
      });
      continue;
    }
    if (/^each\s+player\s+exiles\s+all\s+creature\s+cards\s+from\s+their\s+graveyard$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'graveyard',
        scope: 'all_graveyard_creatures',
        all: true,
      });
      continue;
    }
    const exileWithTimeMatch = sLower.match(
      /^exile\s+~\s+with\s+(one|two|three|four|five|six|seven|\d+)\s+time\s+counters?\s+on\s+it$/i
    );
    if (exileWithTimeMatch) {
      const cnt = parseCountWord(exileWithTimeMatch[1], 3);
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'self',
        withTimeCounters: cnt,
      });
      continue;
    }
    if (
      /^(?:if\s+you\s+cast\s+~\s+during\s+your\s+main\s+phase,\s+)?(?:you\s+may\s+)?exile\s+(?:up\s+to\s+(?:that\s+many|one|two|three|four|x|\d+)\s+(?:other\s+)?|another\s+|two\s+|three\s+)?target\b/i.test(sLower) ||
      /^(?:you\s+may\s+)?exile\s+(?:that\s+(?:creature|artifact|enchantment|land|permanent|card)|enchanted\s+creature|one\s+face\s+down|it)$/i.test(sLower)
    ) {
      effects.push({ type: 'EXILE_TARGET' });
      continue;
    }
    if (
      /(?:if\s+you\s+cast\s+it\s+from\s+your\s+hand,\s+)?exile\s+all\s+attacking\s+creatures$/i.test(sLower)
    ) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'all_attacking',
        all: true,
      });
      continue;
    }
    if (/^exile\s+(?:each|all)\s+creatures?\s+you\s+control$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'own_creatures',
        all: true,
      });
      continue;
    }
    const exileAllTokensMatch = strippedFrag.match(
      /^exile\s+all\s+(?:([A-Z][a-z]+)\s+)?tokens(?:\s+(?:with\s+the\s+same\s+name\s+as\s+that\s+creature|created\s+with\s+~))?$/i
    );
    if (exileAllTokensMatch) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'all_tokens',
        subtypeFilter: exileAllTokensMatch[1]
          ? normalizeSingularSubtype(exileAllTokensMatch[1])
          : undefined,
        all: true,
      });
      continue;
    }
    if (/^exile\s+all\s+artifacts,\s+creatures,\s+and\s+lands\s+from\s+the\s+battlefield/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'all_permanents_and_zones',
        all: true,
      });
      continue;
    }
    if (/^exile\s+all\s+(artifacts|creatures|enchantments|graveyards)$/i.test(sLower)) {
      const what = sLower.match(/^exile\s+all\s+(artifacts|creatures|enchantments|graveyards)$/i)![1];
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: what === 'graveyards' ? 'graveyard' : 'battlefield',
        scope:
          what === 'graveyards'
            ? 'all_graveyards'
            : what === 'artifacts'
            ? 'all_artifacts'
            : what === 'creatures'
            ? 'all_creatures'
            : 'all_enchantments',
        all: true,
      });
      continue;
    }
    if (/^exile\s+(?:the\s+rest|them|it)$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'SEARCH_LIBRARY') {
        if (sLower.includes('the rest')) prev.exileRest = true;
        else prev.exileFound = true;
        continue;
      }
      effects.push({ type: 'EXILE_TARGET' });
      continue;
    }
    const eachExileHandMatch = sLower.match(
      /^each\s+player\s+exiles\s+(a|an|one|two|three|four|five|\d+)\s+cards?\s+from\s+their\s+hand$/i
    );
    if (eachExileHandMatch) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'hand',
        scope: 'each_player',
        count: parseCountWord(eachExileHandMatch[1], 1),
      });
      continue;
    }
    if (
      /(?:exile\s+all\s+cards\s+from\s+target\s+(?:opponent|player)'s\s+hand|target\s+(?:opponent|player)\s+exiles\s+all\s+cards\s+from\s+their\s+hand)/i.test(sLower)
    ) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'hand',
        scope: sLower.includes('opponent') ? 'opponent' : 'target_player',
        all: true,
        faceDown: sLower.includes('face down'),
      });
      continue;
    }
    if (/^each\s+player\s+exiles\s+x\s+permanents\s+they\s+control/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'hand',
        scope: 'each_player',
        count: 'SELF_COUNTERS',
      });
      continue;
    }
    if (/^exile\s+all\s+cards\s+from\s+all\s+opponents'\s+hands\s+and\s+graveyards$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'hand',
        scope: 'all_opponents_hands_and_graveyards',
        all: true,
      });
      continue;
    }
    if (/^exile\s+any\s+number\s+of\s+other\s+nonland\s+permanents\s+you\s+control\s+until\s+~\s+leaves\s+the\s+battlefield$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'own_other_nonlands',
        all: true,
      });
      continue;
    }
    if (/^(?:then\s+if\s+you\s+cast\s+it\s+from\s+your\s+hand,\s+)?exile\s+cards\s+from\s+the\s+top\s+of\s+your\s+library\s+(?:equal\s+to\s+the\s+damage\s+prevented\s+this\s+way|until\s+you\s+exile\s+a\s+nonland\s+card)$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'library_top',
        scope: sLower.includes('until you exile a nonland') ? 'until_nonland' : 'self',
        count: sLower.includes('until you exile a nonland') ? 1 : 'LAST_AMOUNT',
      });
      continue;
    }
    if (/^(?:any\s+player\s+may\s+)?exile\s+(one|two|three|four|five|\d+)\s+cards?\s+from\s+their\s+graveyard$/i.test(sLower)) {
      const m = sLower.match(/exile\s+(one|two|three|four|five|\d+)/i);
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'graveyard',
        scope: 'each_player',
        count: parseCountWord(m?.[1], 3),
      });
      continue;
    }
    const handExileMatch = sLower.match(
      /(?:(?:you|target\s+player|target\s+opponent|each\s+player|each\s+opponent)\s+)?(?:may\s+)?exiles?\s+(.+?)\s+from\s+(your|their|that\s+player's)\s+hand(?:\s+face\s+down)?/i
    );
    if (handExileMatch) {
      const objPhrase = handExileMatch[1].trim();
      const ownerPhrase = handExileMatch[2].toLowerCase();
      const isAll = /^all\b/i.test(objPhrase);
      const isUpTo = /^up\s+to\s+/i.test(objPhrase);
      const isOptional = /\bmay\s+exile\b/i.test(sLower) || isUpTo;
      let count: QuantityExpr = 1;
      if (!isAll) {
        const upToM = objPhrase.match(/^up\s+to\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+|x)\b/i);
        if (upToM) {
          count = upToM[1].toLowerCase() === 'x' ? 'X' : parseCountWord(upToM[1], 1);
        } else if (/^(?:a|an)\b/i.test(objPhrase)) {
          count = 1;
        } else {
          count = inferDynamicQuantity(objPhrase, 1);
        }
      }
      const handFilter = parseHandExileFilter(objPhrase);
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'hand',
        scope: ownerPhrase === 'your' ? 'self' : 'target_player',
        all: isAll,
        count,
        faceDown: /\bface\s+down\b/i.test(sLower),
        optional: isOptional,
        ...(handFilter ? { handFilter } : {}),
      });
      continue;
    }
    if (
      /(?:target\s+player\s+exiles|target\s+opponent\s+may\s+exile|exile)\s+(?:all\s+(?:land\s+)?cards?|the\s+(?:bottom|top)\s+card|a\s+card|that\s+card)\s+(?:from|of)\s+(?:their|your|target\s+player's)\s+graveyard/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'graveyard',
        scope: sLower.includes('target player')
          ? 'target_player'
          : sLower.includes('opponent')
          ? 'opponent'
          : 'self',
        cardType: sLower.includes('land card') ? 'Land' : undefined,
        all: sLower.includes('all '),
        count: 1,
      });
      continue;
    }
    const exileTopMatch = sLower.match(
      /^(?:target\s+(opponent|player)\s+exiles|each\s+opponent(?:\s+who\s+[^.]+?)?\s+exiles|exile)\s+the\s+top\s+(?:(x|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?cards?\s+of\s+(each\s+player's|target\s+(?:opponent|player)'s|your|that\s+player's|their)\s+library/i
    );
    if (exileTopMatch) {
      const libOwner = (exileTopMatch[3] ?? '').toLowerCase();
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'library_top',
        scope:
          libOwner.includes('each player')
            ? 'each_player'
            : exileTopMatch[1] || sLower.includes('each opponent') || libOwner.includes('opponent') || libOwner.includes("that player's") || libOwner.includes('their')
            ? 'opponent'
            : libOwner.includes('target player')
            ? 'target_player'
            : 'self',
        count: exileTopMatch[2] ? parseQuantityExpr(exileTopMatch[2], 1) : 1,
        faceDown: sLower.includes('face down'),
      });
      continue;
    }
    if (
      /return\s+(?:each\s+card\s+exiled\s+with\s+~|a\s+card\s+exiled\s+with\s+~|the\s+exiled\s+cards?)\s+to\s+(?:the\s+battlefield|their\s+owner's\s+hand|its\s+owner's\s+hand)/i.test(
        sLower
      ) ||
      /^(?:puts?\s+all\s+cards\s+they\s+exiled\s+this\s+way\s+onto\s+the\s+battlefield|put\s+a\s+creature\s+card(?:\s+with\s+mana\s+value\s+x)?\s+exiled\s+with\s+~\s+onto\s+the\s+battlefield\s+under\s+your\s+control|turn\s+the\s+exiled\s+card\s+face\s+up|if\s+it's\s+a\s+creature\s+card,\s+put\s+it\s+onto\s+the\s+battlefield)/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'PLAY_OR_RETURN_EXILED',
        action: sLower.includes('hand') ? 'return_hand' : 'return_battlefield',
        fromZone: 'exile',
      });
      continue;
    }
    if (
      /you\s+may\s+(?:look\s+at\s+and\s+)?(?:play|cast)\s+(?:the\s+exiled\s+card|that\s+card|those\s+cards|it|the\s+copy|an\s+instant\s+or\s+sorcery\s+spell\s+from\s+among\s+them|instant\s+and\s+sorcery\s+spells\s+from\s+the\s+top\s+of\s+your\s+graveyard|any\s+number\s+of\s+(?:spells|the\s+copies)[^.]*)(?:\s+without\s+paying\s+(?:its|their)\s+mana\s+costs?|\s+for\s+as\s+long\s+as\s+(?:it|they)\s+remains?\s+exiled)?/i.test(
        sLower
      ) ||
      /^cast\s+any\s+number\s+of\s+(?:[a-z]+\s+)?instant\s+and\/or\s+sorcery\s+cards\s+from\s+your\s+graveyard\s+without\s+paying\s+their\s+mana\s+costs$/i.test(
        sLower
      ) ||
      /^if\s+it's\s+a\s+permanent\s+card,\s+you\s+may\s+put\s+it\s+onto\s+the\s+battlefield/i.test(
        sLower
      ) ||
      /^you\s+may\s+put\s+any\s+number\s+of\s+(?:creature\s+and\/or\s+land\s+cards\s+from\s+among\s+them|land\s+cards\s+that\s+player\s+owns\s+from\s+exile)\s+onto\s+the\s+battlefield/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'PLAY_OR_RETURN_EXILED',
        action: sLower.includes('onto the battlefield') ? 'return_battlefield' : 'cast_free',
        fromZone:
          sLower.includes('graveyard') ||
          (sLower.includes('from among them') && !sLower.includes('creature and/or land'))
            ? 'graveyard'
            : 'exile',
      });
      continue;
    }
    if (/^you\s+may\s+spend\s+mana\s+as\s+though\s+it\s+were\s+mana\s+of\s+any\s+color/i.test(sLower)) {
      continue;
    }
    if (/^you\s+may\s+copy\s+the\s+exiled\s+card$/i.test(sLower)) {
      effects.push({ type: 'COPY_SPELL', scope: 'self' });
      continue;
    }
    if (/^put\s+target\s+face-up\s+exiled\s+card\s+into\s+its\s+owner's\s+graveyard$/i.test(sLower)) {
      effects.push({
        type: 'PLAY_OR_RETURN_EXILED',
        action: 'to_graveyard',
        fromZone: 'exile',
      });
      continue;
    }
    if (/^~\s+and\s+that\s+creature\s+phase\s+out$/i.test(sLower)) {
      effects.push({
        type: 'PHASE_OUT_TARGET',
        scope: 'self_and_target',
      });
      continue;
    }
    if (/^(target\s+creature|~)\s+phases\s+out(?:\s+until\s+~\s+leaves\s+the\s+battlefield)?$/i.test(sLower)) {
      effects.push({
        type: 'PHASE_OUT_TARGET',
        untilSourceLeaves: sLower.includes('leaves the battlefield'),
        scope: sLower.startsWith('~') ? 'self' : 'target',
      });
      continue;
    }
    const bounceAllColorMatch = sLower.match(
      /^return\s+all\s+(white|blue|black|red|green)\s+permanents\s+to\s+their\s+owners'\s+hands$/i
    );
    if (bounceAllColorMatch) {
      effects.push({
        type: 'BOUNCE_TARGET',
        allPermanents: true,
        colorFilter: parseColorWord(bounceAllColorMatch[1])[0],
      });
      continue;
    }
    if (/^return\s+all\s+(nonland\s+)?permanents\s+to\s+their\s+owners'\s+hands$/i.test(sLower)) {
      effects.push({
        type: 'BOUNCE_TARGET',
        allPermanents: true,
        nonlandOnly: sLower.includes('nonland'),
      });
      continue;
    }
    if (/^return\s+all\s+attacking\s+creatures\s+to\s+their\s+owner(?:'s|s')\s+hands?$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', allAttacking: true });
      continue;
    }
    if (/^return\s+all\s+other\s+creatures\s+to\s+their\s+owners'\s+hands$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', allOtherCreatures: true });
      continue;
    }
    if (/^return\s+all\s+creatures\s+of\s+that\s+color\s+to\s+their\s+owners'\s+hands$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', allCreatures: true, colorOfChoice: true });
      continue;
    }
    const bounceAllCreaturesMatch = strippedFrag.match(
      /^return\s+all\s+creatures\s+to\s+their\s+owners'\s+hands(?:\s+except\s+for\s+(.+))?$/i
    );
    if (bounceAllCreaturesMatch) {
      const excl = bounceAllCreaturesMatch[1]
        ? bounceAllCreaturesMatch[1]
            .split(/,|\band\b/i)
            .map((w) => normalizeSingularSubtype(w.trim()))
            .filter(Boolean)
        : undefined;
      effects.push({
        type: 'BOUNCE_TARGET',
        allCreatures: true,
        excludeSubtypes: excl,
      });
      continue;
    }
    if (/^return\s+all\s+artifacts\s+target\s+player\s+owns\s+to\s+their\s+hand$/i.test(sLower)) {
      effects.push({
        type: 'BOUNCE_TARGET',
        allArtifactsOfTargetPlayer: true,
      });
      continue;
    }
    if (/^return\s+(?:enchanted|equipped)\s+creature\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', attachedHost: true, count: 1 });
      continue;
    }
    if (/^return\s+this\s+card\s+to\s+your\s+hand$/i.test(sLower)) {
      effects.push({ type: 'RETURN_SELF_TO_HAND' });
      continue;
    }
    if (/^return\s+~\s+and\s+target\s+creature(?:\s+you\s+control)?\s+to\s+their\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', selfAndTarget: true, count: 1 });
      continue;
    }
    if (
      /return\s+(?:(?:any\s+number\s+of|up\s+to\s+(?:that\s+many|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+)?target\s+.*\s+to\s+(?:its|their)\s+(?:owner's|owners')\s+hands?/i.test(
        sLower
      )
    ) {
      const cntM = sLower.match(/return\s+(?:up\s+to\s+)?(that\s+many|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+target/i);
      effects.push({
        type: 'BOUNCE_TARGET',
        count: cntM
          ? cntM[1] === 'that many'
            ? 'LAST_AMOUNT'
            : parseQuantityExpr(cntM[1], 1)
          : 1,
      });
      continue;
    }
    if (/^return\s+(?:~|it)\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', targetSelf: true, count: 1 });
      continue;
    }
    if (/^that\s+player\s+returns\s+a\s+creature\s+they\s+control\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', ownCreatureOfPlayer: true, count: 1 });
      continue;
    }
    if (/^that\s+player\s+returns\s+a\s+land\s+they\s+control\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', ownLandOfPlayer: true, count: 1 });
      continue;
    }
    if (/^that\s+player\s+returns\s+a\s+permanent\s+they\s+control\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', ownPermanentOfPlayer: true, count: 1 });
      continue;
    }
    if (/^(?:you\s+may\s+)?return\s+(?:another\s+|a\s+)?(land|creature|permanent)\s+you\s+control(?:\s+that\s+shares\s+a\s+permanent\s+type\s+with\s+it)?\s+to\s+its\s+owner's\s+hand$/i.test(sLower)) {
      const kind = sLower.includes('land') ? 'land' : sLower.includes('creature') ? 'creature' : 'permanent';
      effects.push({
        type: 'BOUNCE_TARGET',
        ...(kind === 'land'
          ? { ownLand: true }
          : kind === 'creature'
          ? { ownCreature: true }
          : { ownPermanent: true }),
        count: 1,
      });
      continue;
    }
    if (/^return\s+all\s+auras\s+attached\s+to\s+target\s+permanent/i.test(sLower)) {
      effects.push({ type: 'BOUNCE_TARGET', attachedAuras: true });
      continue;
    }
    if (
      /^(?:you\s+may\s+)?attach\s+(?:~|it|target\s+(?:equipment|aura)(?:\s+you\s+control)?)\s+to\s+(?:~|it|target\s+.+|another\s+permanent\s+it\s+can\s+enchant)$/i.test(sLower) ||
      /^(?:if\s+~\s+is\s+still\s+on\s+the\s+battlefield,\s+)?put\s+(?:it|that\s+aura\s+card)\s+onto\s+the\s+battlefield\s+attached\s+to\s+(?:target\s+creature|it)$/i.test(sLower)
    ) {
      effects.push({ type: 'ATTACH_TO_TARGET' });
      continue;
    }

    // 8. Fallback Search library & Sideboard Wishes (Burning Wish, Living Wish, Grinning Totem, Head Games, Doomsday, Ajani's Aid)
    const wishMatch = sLower.match(
      /^(?:you\s+may\s+)?reveal\s+an?\s+(sorcery|instant|creature|artifact|enchantment|land|nonland)?\s*card\s+you\s+own\s+from\s+outside\s+the\s+game/i
    );
    if (wishMatch) {
      const wt = wishMatch[1] as
        | 'sorcery'
        | 'instant'
        | 'creature'
        | 'artifact'
        | 'enchantment'
        | 'land'
        | 'nonland'
        | undefined;
      effects.push({
        type: 'SEARCH_LIBRARY',
        filter: wt
          ? wt === 'nonland'
            ? { kind: 'nonland', label: 'nonland card' }
            : {
                kind: wt,
                cardTypes: [wt.charAt(0).toUpperCase() + wt.slice(1)],
                label: `${wt} card`,
              }
          : { kind: 'any', label: 'card' },
        destination: 'hand',
        reveal: true,
        fromOutsideGame: true,
      });
      continue;
    }
    if (/search\s+(?:your|their)\s+(?:library(?:\s+and\/or\s+graveyard)?|graveyard\s+and\/or\s+library)\s+for/i.test(sLower)) {
      const normalizedSearch = strippedFrag
        .replace(/library\s+and\/or\s+graveyard/i, 'library')
        .replace(/graveyard\s+and\/or\s+library/i, 'library');
      const parsed = parseSearchLibraryBlock(normalizedSearch);
      if (parsed) {
        effects.push({
          ...parsed.effect,
          ...(sLower.includes('and/or') ? { alsoGraveyard: true } : {}),
        });
        continue;
      }
      if (/for\s+a\s+card\s+named/i.test(sLower)) {
        effects.push({
          type: 'SEARCH_LIBRARY',
          filter: { kind: 'any', label: 'named card' },
          destination: 'hand',
          reveal: true,
          alsoGraveyard: sLower.includes('graveyard'),
        });
        continue;
      }
    }
    if (/^(?:put\s+it\s+into\s+your\s+hand|the\s+player\s+puts\s+those\s+cards\s+into\s+their\s+hand|if\s+you\s+search\s+your\s+library\s+this\s+way,\s+shuffle|(?:then\s+)?each\s+player\s+who\s+searched\s+their\s+library\s+this\s+way\s+shuffles)$/i.test(sLower)) {
      if (sLower.includes('shuffles')) {
        effects.push({ type: 'SHUFFLE_LIBRARY', scope: 'each_player' });
      }
      continue;
    }
    const multiSearchMatch = sLower.match(
      /^(?:for\s+each\s+player,\s+)?search\s+(?:(your)\s+library\s+and\s+graveyard|(target\s+player's|target\s+opponent's|that\s+player's)\s+(?:graveyard,\s+hand,\s+and\s+)?library)\s+for\s+(?:up\s+to\s+)?(that\s+many|a|an|one|two|three|four|five|x|\d+)\s+(?:nonland\s+)?cards?/i
    );
    if (multiSearchMatch) {
      const cnt = multiSearchMatch[3] === 'that many' ? 1 : parseCountWord(multiSearchMatch[3], 1);
      effects.push({
        type: 'SEARCH_LIBRARY',
        filter: sLower.includes('nonland')
          ? { kind: 'nonland', label: 'nonland card' }
          : { kind: 'any', label: 'card' },
        destination: 'hand',
        exileFound: Boolean(multiSearchMatch[2]?.includes('opponent')),
        reveal: false,
        count: cnt,
        alsoGraveyard: sLower.includes('graveyard'),
        targetPlayer: Boolean(multiSearchMatch[2]),
        eachPlayer: sLower.includes('for each player'),
      });
      continue;
    }

    // 8b. Gain control of target creature/permanent OR exchange control OR all <Subtype>s
    if (
      /gains?\s+control\s+of\s+(?:target|it|all\s+equipment|each\s+land|~)/i.test(sLower) ||
      /^(?:you\s+and\s+target\s+player\s+)?exchange\s+control\s+of\s+/i.test(sLower)
    ) {
      effects.push({
        type: 'GAIN_CONTROL_TARGET',
        untilEndOfTurn: sLower.includes('until end of turn'),
        scope: 'target',
        recipient: sLower.startsWith('target player') ? 'target_player' : 'controller',
        exchange: sLower.includes('exchange control'),
      });
      continue;
    }
    const gainAllSubMatch = strippedFrag.match(/^gain\s+control\s+of\s+all\s+([A-Z][a-z]+s)$/i);
    if (gainAllSubMatch) {
      effects.push({
        type: 'GAIN_CONTROL_TARGET',
        untilEndOfTurn: false,
        scope: 'all_subtype',
        subtype: normalizeSingularSubtype(gainAllSubMatch[1]),
      });
      continue;
    }

    // 9. Create creature tokens (including dynamic count equal to ~'s power / colors among permanents / die result, X/X, tapped, quoted abilities, no-P/T Spirit)
    const dynamicCountTokenMatch = strippedFrag.match(
      /creates?\s+a\s+number\s+of\s+(\d+)\/(\d+)\s+([a-z\s]+?)\s+creature\s+tokens?(?:\s+with\s+([a-z,\s]+?))?\s+equal\s+to\s+(~'s\s+power|the\s+number\s+of\s+colors\s+among\s+permanents\s+you\s+control|the\s+result)/i
    );
    if (dynamicCountTokenMatch) {
      const descriptorWords = dynamicCountTokenMatch[3].trim().split(/\s+/);
      const colors: ManaColor[] = [];
      const subtypes: string[] = [];
      for (const w of descriptorWords) {
        const c = parseColorWord(w);
        if (c.length > 0) colors.push(...c);
        else if (w.toLowerCase() !== 'colorless' && w.toLowerCase() !== 'and') {
          subtypes.push(w.charAt(0).toUpperCase() + w.slice(1));
        }
      }
      const kws = dynamicCountTokenMatch[4]
        ? dynamicCountTokenMatch[4]
            .split(/,|and/i)
            .map((k) => k.trim())
            .filter(Boolean)
            .map((k) => k.charAt(0).toUpperCase() + k.slice(1).toLowerCase())
        : [];
      const eqExpr = dynamicCountTokenMatch[5].toLowerCase();
      effects.push({
        type: 'CREATE_TOKEN',
        count: eqExpr.includes('colors among')
          ? 'COLORS_AMONG_OWN_PERMANENTS'
          : eqExpr.includes('result')
          ? 'LAST_AMOUNT'
          : 'SELF_POWER',
        name: subtypes.length > 0 ? `${subtypes.join(' ')} Token` : 'Creature Token',
        power: parseInt(dynamicCountTokenMatch[1], 10),
        toughness: parseInt(dynamicCountTokenMatch[2], 10),
        colors,
        subtypes,
        types: ['Creature'],
        keywords: kws,
      });
      continue;
    }
    const xxTokenMatch = strippedFrag.match(
      /creates?\s+an?\s+x\/x\s+(?:([a-z\s]+?)\s+)?(?:artifact\s+)?creature\s+token(?:\s+of\s+the\s+chosen\s+color\s+and\s+type)?(?:,\s+where\s+x\s+is\s+(.+))?/i
    );
    if (xxTokenMatch) {
      const descWords = (xxTokenMatch[1] ?? '').trim().split(/\s+/).filter(Boolean);
      const colors: ManaColor[] = [];
      const subtypes: string[] = [];
      for (const w of descWords) {
        const c = parseColorWord(w);
        if (c.length > 0) colors.push(...c);
        else if (w.toLowerCase() !== 'colorless' && w.toLowerCase() !== 'and') {
          subtypes.push(w.charAt(0).toUpperCase() + w.slice(1));
        }
      }
      const whereClause = (xxTokenMatch[2] ?? '').toLowerCase();
      const ptExpr: QuantityExpr = whereClause.includes('counter')
        ? 'SELF_COUNTERS'
        : whereClause.includes('destroyed')
        ? 'LAST_AMOUNT'
        : 'X';
      effects.push({
        type: 'CREATE_TOKEN',
        count: 1,
        name: subtypes.length > 0 ? `${subtypes.join(' ')} Token` : 'Creature Token',
        power: ptExpr,
        toughness: ptExpr,
        colors,
        subtypes,
        types: sLower.includes('artifact creature') ? ['Artifact', 'Creature'] : ['Creature'],
        keywords: [],
      });
      continue;
    }
    const tokenMatch = strippedFrag.match(
      /(its controller\s+|target player\s+|target opponent\s+)?creates?\s+(that\s+many|a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+(tapped\s+)?(\d+)\/(\d+)\s+([a-z\s]+?)\s+(?:artifact\s+)?creature\s+tokens?(?:\s+with\s+(?:"([^"]+)"|'([^']+)'|([a-z,\s]+)))?/i
    );
    if (tokenMatch) {
      const rawCreator = (tokenMatch[1] ?? '').toLowerCase();
      const recipient: 'controller' | 'target_controller' | 'target_player' =
        rawCreator.includes('its controller')
          ? 'target_controller'
          : rawCreator.includes('target')
          ? 'target_player'
          : 'controller';
      const rawTokenCnt = tokenMatch[2].toLowerCase();
      const count: QuantityExpr =
        rawTokenCnt === 'that many' ? 'LAST_AMOUNT' : parseQuantityExpr(rawTokenCnt, 1);
      const entersTapped = Boolean(tokenMatch[3]);
      const power = parseInt(tokenMatch[4], 10);
      const toughness = parseInt(tokenMatch[5], 10);
      const descriptorWords = tokenMatch[6].trim().split(/\s+/);
      const colors: ManaColor[] = [];
      const subtypes: string[] = [];
      for (const w of descriptorWords) {
        const c = parseColorWord(w);
        if (c.length > 0) {
          colors.push(...c);
        } else if (w.toLowerCase() !== 'colorless' && w.toLowerCase() !== 'and') {
          subtypes.push(w.charAt(0).toUpperCase() + w.slice(1));
        }
      }
      const rawQuotedText = (tokenMatch[7] || tokenMatch[8])?.trim();
      const quotedAbilityText = rawQuotedText
        ? rawQuotedText.replace(/~/g, 'This token')
        : undefined;
      const kwRaw = tokenMatch[9]
        ? tokenMatch[9]
            .split(/,|and/i)
            .map((k) => k.trim())
            .filter(Boolean)
        : [];
      const name =
        subtypes.length > 0 ? `${subtypes.join(' ')} Token` : 'Creature Token';
      effects.push({
        type: 'CREATE_TOKEN',
        count,
        name,
        power,
        toughness,
        colors,
        subtypes,
        types: sLower.includes('artifact creature') ? ['Artifact', 'Creature'] : ['Creature'],
        keywords: kwRaw.map((k) => k.charAt(0).toUpperCase() + k.slice(1)),
        recipient,
        ...(entersTapped ? { entersTapped: true } : {}),
        ...(quotedAbilityText ? { text: quotedAbilityText } : {}),
      });
      continue;
    }
    const variablePtTokenMatch = strippedFrag.match(
      /creates?\s+(a|an|one|two|three|\d+)\s+(white|blue|black|red|green)\s+([A-Z][a-z]+)\s+creature\s+tokens?$/i
    );
    if (variablePtTokenMatch) {
      effects.push({
        type: 'CREATE_TOKEN',
        count: parseCountWord(variablePtTokenMatch[1], 1),
        name: `${variablePtTokenMatch[3]} Token`,
        power: 'TARGET_POWER',
        toughness: 'TARGET_TOUGHNESS',
        colors: parseColorWord(variablePtTokenMatch[2]),
        subtypes: [variablePtTokenMatch[3]],
        types: ['Creature'],
        keywords: [],
      });
      continue;
    }
    if (/^its\s+power\s+is\s+equal\s+to\s+that\s+creature's\s+power/i.test(sLower)) {
      continue;
    }
    if (/^if\s+(?:~'s\s+emerge\s+cost\s+was\s+paid|that\s+creature\s+is\s+legendary),\s+instead\s+create\s+/i.test(sLower)) {
      continue;
    }

    // 9b. Token copies ("create a token that's a copy of ...", "create two tokens that are copies of ...")
    const tokenCopyMatch = strippedFrag.match(
      /creates?\s+(a|an|one|two|three|four|x|\d+)\s+tokens?\s+that(?:'s|\s+is|\s+are)\s+(?:a\s+)?cop(?:y|ies)\s+of\s+(.+)/i
    );
    if (tokenCopyMatch) {
      effects.push({
        type: 'CREATE_TOKEN_COPY',
        count: parseQuantityExpr(tokenCopyMatch[1], 1),
        scope: sLower.includes('target') ? 'target' : 'self',
        grantHaste: /\bhaste\b/i.test(sLower),
      });
      continue;
    }

    if (/creates?\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+(tapped\s+)?(treasure|gold)\s+tokens?/i.test(sLower)) {
      const m = sLower.match(/creates?\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+(tapped\s+)?(treasure|gold)\s+tokens?/i);
      const count = parseQuantityExpr(m?.[1], 1);
      const isGold = m?.[3]?.toLowerCase() === 'gold';
      effects.push({
        type: 'CREATE_TOKEN',
        count,
        name: isGold ? 'Gold' : 'Treasure',
        power: 0,
        toughness: 0,
        colors: [],
        subtypes: [isGold ? 'Gold' : 'Treasure'],
        types: ['Artifact'],
        keywords: [],
        entersTapped: Boolean(m?.[2]),
        text: isGold
          ? 'Sacrifice Gold: Add one mana of any color.'
          : '{T}, Sacrifice Treasure: Add one mana of any color.',
      });
      continue;
    }
    const utilityArtifactTokenMatch = strippedFrag.match(
      /creates?\s+(a|an|one|two|three|four|five|\d+)\s+(tapped\s+)?(mutagen|junk|powerstone|shard|role)\s+tokens?/i
    );
    if (utilityArtifactTokenMatch) {
      const tokName =
        utilityArtifactTokenMatch[3].charAt(0).toUpperCase() +
        utilityArtifactTokenMatch[3].slice(1).toLowerCase();
      effects.push({
        type: 'CREATE_TOKEN',
        count: parseCountWord(utilityArtifactTokenMatch[1], 1),
        name: tokName,
        power: 0,
        toughness: 0,
        colors: [],
        subtypes: [tokName],
        types: ['Artifact'],
        keywords: [],
        entersTapped: Boolean(utilityArtifactTokenMatch[2]),
      });
      continue;
    }
    if (/^each\s+opponent\s+attacking\s+that\s+player\s+does\s+the\s+same$/i.test(sLower)) {
      continue;
    }

    // 10. Deal damage (numeric, X, X plus N, divided, power/toughness-based, Swamps-based, counter-based, "that much", "equal to ... mana value / cards in exile / hand / tapped")
    if (/deals?\s+damage\s+(?:to\s+[^.]+\s+)?equal\s+to\s+the\s+number\s+of\s+swamps\s+you\s+control/i.test(sLower)) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'OWN_SWAMPS',
        scope: 'target',
      });
      continue;
    }
    if (/deals?\s+damage\s+(?:to\s+(?:that|target|the)\s+player\s+)?equal\s+to\s+the\s+number\s+of\s+cards\s+in\s+(?:their|that\s+player's)\s+hand/i.test(sLower)) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'OPPONENT_HAND_SIZE',
        scope: 'target',
      });
      continue;
    }
    if (/deals?\s+damage\s+(?:to\s+(?:the|that)\s+player\s+)?equal\s+to\s+the\s+number\s+of\s+creatures\s+tapped\s+this\s+way/i.test(sLower)) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'LAST_AMOUNT',
        scope: 'target',
      });
      continue;
    }
    if (
      /deals?\s+damage\s+(?:to\s+[^.]+\s+)?equal\s+to\s+(?:(?:its|~'s|that\s+(?:card's|creature's)|the\s+(?:tapped|sacrificed)\s+creature's)\s+(?:power|toughness)|the\s+power\s+of\s+the\s+card\s+returned\s+this\s+way|the\s+total\s+power\s+of\s+the\s+sacrificed\s+creatures|the\s+number\s+of\s+[a-z]+\s+counters?\s+on\s+it|the\s+number\s+of\s+cards\s+of\s+that\s+color\s+revealed)/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: sLower.includes('counters on it')
          ? 'SELF_COUNTERS'
          : sLower.includes('sacrificed') || sLower.includes('returned this way') || sLower.includes('revealed')
          ? 'LAST_AMOUNT'
          : sLower.includes('toughness')
          ? 'TARGET_TOUGHNESS'
          : sLower.includes("~'s power")
          ? 'SELF_POWER'
          : sLower.includes('tapped') || sLower.includes("that card's") || sLower.includes("that creature's")
          ? 'TARGET_POWER'
          : 'SELF_POWER',
        scope: sLower.includes('to each creature')
          ? 'each_creature'
          : sLower.includes('to each player')
          ? 'each_opponent'
          : 'target',
      });
      continue;
    }
    if (/deals?\s+damage\s+to\s+target\s+player\s+equal\s+to\s+the\s+number\s+of\s+cards\s+that\s+player\s+owns\s+in\s+exile/i.test(sLower)) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'OPPONENT_EXILE_COUNT',
        scope: 'target',
      });
      continue;
    }
    const dmgEqualMvMatch = strippedFrag.match(
      /deals?\s+damage\s+(?:to\s+([^.]+?)\s+)?equal\s+to\s+(?:the\s+sacrificed\s+\w+'s|that\s+\w+'s)\s+mana\s+value(?:\s+to\s+(.+))?/i
    );
    if (dmgEqualMvMatch) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'TARGET_MANA_VALUE',
        scope: 'target',
      });
      continue;
    }
    const dmgXPlusMatch = strippedFrag.match(
      /deals?\s+x\s+plus\s+(\d+)\s+damage\s+to\s+(.+)/i
    );
    if (dmgXPlusMatch) {
      const dest = dmgXPlusMatch[2].toLowerCase();
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: { xPlus: parseInt(dmgXPlusMatch[1], 10) },
        scope: dest.includes('you') ? 'controller' : 'target',
      });
      continue;
    }
    const dmgThatMuchMatch = strippedFrag.match(
      /deals?\s+that\s+much\s+damage\s+to\s+(.+)/i
    );
    if (dmgThatMuchMatch) {
      const dest = dmgThatMuchMatch[1].toLowerCase();
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: 'LAST_AMOUNT',
        scope: dest.includes('each creature that player controls')
          ? 'each_creature_defending'
          : dest.includes('each creature')
          ? 'each_creature'
          : dest.includes('each opponent')
          ? 'each_opponent'
          : 'target',
      });
      continue;
    }
    const dmgDividedMatch = strippedFrag.match(
      /deals?\s+(x|\d+)\s+damage\s+divided\s+(?:as\s+you\s+choose|evenly)/i
    );
    if (dmgDividedMatch) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: parseQuantityExpr(dmgDividedMatch[1], 1),
        scope: 'target',
        divided: true,
      });
      continue;
    }
    const dmgInsteadMatch = strippedFrag.match(
      /deals?\s+(x|\d+)\s+damage\s+instead(?:\s+if\s+(.+))?/i
    );
    if (dmgInsteadMatch) {
      effects.push({
        type: 'DEAL_DAMAGE',
        amount: parseQuantityExpr(dmgInsteadMatch[1], 1),
        scope: 'target',
      });
      continue;
    }
    const dmgMatch = strippedFrag.match(/deals?\s+(x|\d+)\s+damage\s+to\s+(.+)/i);
    if (dmgMatch) {
      const amount = parseQuantityExpr(dmgMatch[1], 1);
      const dest = dmgMatch[2].toLowerCase();
      if (dest.includes('each opponent')) {
        effects.push({ type: 'DEAL_DAMAGE', amount, scope: 'each_opponent' });
      } else if (dest.includes('each creature')) {
        effects.push({ type: 'DEAL_DAMAGE', amount, scope: 'each_creature' });
      } else if (dest.includes('you')) {
        effects.push({ type: 'DEAL_DAMAGE', amount, scope: 'controller' });
      } else {
        effects.push({ type: 'DEAL_DAMAGE', amount, scope: 'target' });
      }
      continue;
    }

    // 11. Draw cards (supports a..twenty, up to N, X, half X, "that many cards", "minus one", "equal to ...")
    if (/if\s+you\s+have\s+fewer\s+than\s+seven\s+cards\s+in\s+hand,\s+draw\s+cards\s+equal\s+to\s+the\s+difference/i.test(sLower)) {
      effects.push({ type: 'DRAW_CARDS', count: 'DRAW_TO_SEVEN' });
      continue;
    }
    if (/^if\s+target\s+opponent\s+has\s+more\s+cards\s+in\s+hand\s+than\s+you,\s+draw\s+cards\s+equal\s+to\s+the\s+difference$/i.test(sLower)) {
      effects.push({ type: 'DRAW_CARDS', count: 'OPPONENT_HAND_DIFF' });
      continue;
    }
    if (/^(?:you\s+)?draw\s+cards\s+equal\s+to\s+the\s+(?:number\s+of\s+cards\s+in\s+your\s+hand|sacrificed\s+creature's\s+power|number\s+of\s+opponents\s+you\s+have|greatest\s+mana\s+value\s+among\s+(?:artifacts|permanents)\s+you\s+control|greatest\s+power\s+among\s+creatures\s+you\s+control|greatest\s+toughness\s+among\s+creatures\s+you\s+control|number\s+of\s+cards\s+named\s+~\s+in\s+all\s+graveyards)$/i.test(sLower)) {
      const countExpr: QuantityExpr = sLower.includes('cards in your hand')
        ? 'OWN_HAND_SIZE'
        : sLower.includes('opponents')
        ? 1
        : sLower.includes('greatest mana value among permanents')
        ? 'GREATEST_OWN_PERMANENT_MV'
        : sLower.includes('greatest mana value')
        ? 'GREATEST_ARTIFACT_MV'
        : sLower.includes('greatest power')
        ? 'GREATEST_OWN_CREATURE_POWER'
        : sLower.includes('greatest toughness')
        ? 'GREATEST_CREATURE_TOUGHNESS'
        : sLower.includes('all graveyards')
        ? 'SAME_NAME_IN_GRAVEYARDS'
        : 'LAST_AMOUNT';
      effects.push({ type: 'DRAW_CARDS', count: countExpr });
      continue;
    }
    const drawAdditionalMatch = sLower.match(
      /^(?:(that\s+player)\s+(?:may\s+)?|you\s+may\s+)?draws?\s+(an|one|two|three|\d+)\s+additional\s+cards?$/i
    );
    if (drawAdditionalMatch) {
      effects.push({
        type: 'DRAW_CARDS',
        count: parseCountWord(drawAdditionalMatch[2], 1),
        scope: drawAdditionalMatch[1] ? 'target_player' : 'controller',
      });
      continue;
    }
    if (/^(?:you\s+may\s+)?draws?\s+(?:that\s+many\s+cards\s+minus\s+one|that\s+many\s+cards|cards\s+equal\s+to\s+the\s+greatest\s+number\s+of\s+cards\s+a\s+player\s+discarded)/i.test(sLower)) {
      effects.push({
        type: 'DRAW_CARDS',
        count: sLower.includes('minus one') ? 'LAST_AMOUNT_MINUS_ONE' : 'LAST_DISCARDED',
        scope: sLower.includes('greatest') || sLower.includes('minus one') ? 'each_player' : 'controller',
      });
      continue;
    }
    const drawMatch = strippedFrag.match(
      /draws?\s+(?:up\s+to\s+)?(half x|x|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twenty|\d+)\s+cards?/i
    );
    const compoundGainLifeMatch = strippedFrag.match(
      /(its controller|target player|each player|that player|you)?\s*gains?\s+(half x|x|\d+)\s+life/i
    );
    if (drawMatch) {
      if (compoundGainLifeMatch) {
        const who = (compoundGainLifeMatch[1] ?? '').toLowerCase();
        effects.push({
          type: 'GAIN_LIFE',
          amount: parseQuantityExpr(compoundGainLifeMatch[2], 1),
          recipient: who.includes('its controller')
            ? 'target_controller'
            : who.includes('target player')
            ? 'target_player'
            : who.includes('each player')
            ? 'each_player'
            : 'controller',
        });
      }
      const drawTargetsPlayer =
        sLower.startsWith('that player') ||
        sLower.startsWith('target player') ||
        sLower.startsWith('target opponent') ||
        (/^draws\s+/i.test(sLower) && /^target\s+(?:player|opponent)\b/i.test(cleanedText));
      effects.push(
        drawTargetsPlayer
          ? {
              type: 'DRAW_CARDS',
              count: parseQuantityExpr(drawMatch[1], 1),
              scope: 'target_player',
            }
          : sLower.includes('each player')
          ? {
              type: 'DRAW_CARDS',
              count: parseQuantityExpr(drawMatch[1], 1),
              scope: 'each_player',
            }
          : {
              type: 'DRAW_CARDS',
              count: parseQuantityExpr(drawMatch[1], 1),
            }
      );
      continue;
    }

    // 12. Gain life ("you gain 3 life", "target player gains 7 life", "you gain X plus N life", "you may gain life equal to ...")
    const gainXPlusMatch = sLower.match(/^you\s+gain\s+x\s+plus\s+(\d+)\s+life$/i);
    if (gainXPlusMatch) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: { xPlus: parseInt(gainXPlusMatch[1], 10) },
        recipient: 'controller',
      });
      continue;
    }
    if (/^you\s+(?:may\s+)?gain\s+life\s+equal\s+to\s+the\s+greatest\s+power\s+among\s+creatures\s+you\s+control$/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: 'GREATEST_OWN_CREATURE_POWER',
        recipient: 'controller',
      });
      continue;
    }
    if (/^you\s+(?:may\s+)?gain\s+life\s+equal\s+to\s+the\s+number\s+of\s+[a-z]+\s+counters?\s+on\s+~$/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: 'SELF_COUNTERS',
        recipient: 'controller',
      });
      continue;
    }
    if (/(?:its controller|you)\s+gains?\s+life\s+equal\s+to\s+(?:its|that\s+\w+'s)\s+(power|toughness)/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: sLower.includes('toughness') ? 'TARGET_TOUGHNESS' : 'TARGET_POWER',
        recipient: sLower.includes('its controller') ? 'target_controller' : 'controller',
      });
      continue;
    }
    if (/you\s+gain\s+life\s+equal\s+to\s+~'s\s+power/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: 'SELF_POWER',
        recipient: 'controller',
      });
      continue;
    }
    if (/you\s+gain\s+life\s+equal\s+to\s+the\s+number\s+of\s+creatures\s+you\s+control/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: { countControlledType: 'Creature' },
        recipient: 'controller',
      });
      continue;
    }
    if (/gains?\s+life\s+equal\s+to\s+(?:its\s+mana\s+value|the\s+(?:damage\s+(?:prevented|dealt)|life\s+lost\s+this\s+way))/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: sLower.includes('mana value') ? 'TARGET_MANA_VALUE' : 'LAST_AMOUNT',
        recipient: sLower.includes('controller of each') ? 'each_player' : 'controller',
      });
      continue;
    }
    if (/(?:its\s+controller|you)\s+(?:may\s+)?gains?\s+that\s+much\s+life/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: 'LAST_AMOUNT',
        recipient: sLower.includes('its controller') ? 'target_controller' : 'controller',
      });
      continue;
    }
    if (compoundGainLifeMatch) {
      const who = (compoundGainLifeMatch[1] ?? '').toLowerCase();
      effects.push({
        type: 'GAIN_LIFE',
        amount: parseQuantityExpr(compoundGainLifeMatch[2], 1),
        recipient: who.includes('its controller')
          ? 'target_controller'
          : who.includes('target player')
          ? 'target_player'
          : who.includes('each player')
          ? 'each_player'
          : 'controller',
      });
      continue;
    }

    // 13. Lose life ("you lose life equal to its mana value", "you lose life equal to that creature's toughness", "you lose that much life", "you lose half your life", etc.)
    if (/you\s+lose\s+(?:life|~)\s+equal\s+to\s+(?:its|that\s+(?:permanent|card|creature)'s)\s+(mana\s+value|toughness|power)/i.test(sLower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: sLower.includes('toughness')
          ? 'TARGET_TOUGHNESS'
          : sLower.includes('power')
          ? 'TARGET_POWER'
          : 'TARGET_MANA_VALUE',
        scope: 'controller',
      });
      continue;
    }
    if (/^(?:you|that\s+player|target\s+opponent|that\s+source's\s+controller)\s+loses?\s+that\s+much\s+life(?:\s+unless\s+they\s+sacrifice\s+that\s+many\s+permanents(?:\s+of\s+their\s+choice)?)?$/i.test(sLower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: 'LAST_AMOUNT',
        scope: sLower.startsWith('you') ? 'controller' : 'each_opponent',
      });
      continue;
    }
    if (/^you\s+lose\s+half\s+your\s+life/i.test(sLower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: 'HALF_SELF_LIFE_UP',
        scope: 'controller',
      });
      continue;
    }
    if (/(?:they|that\s+player|target\s+opponent)\s+loses?\s+half\s+their\s+life/i.test(sLower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: 'HALF_OPPONENT_LIFE_UP',
        scope: 'each_opponent',
      });
      continue;
    }
    if (/^each\s+player\s+loses\s+a\s+third\s+of\s+their\s+life/i.test(sLower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: 'THIRD_LIFE_UP',
        scope: 'each_player',
      });
      continue;
    }
    const loseLifeMatch = strippedFrag.match(
      /(each opponent(?:\s+who\s+[^.,]+?)?|each player|target player|target opponent|that player|you)?\s*loses?\s+(x|\d+)\s+life/i
    );
    if (loseLifeMatch) {
      const who = (loseLifeMatch[1] ?? '').toLowerCase();
      const amount = parseQuantityExpr(loseLifeMatch[2], 1);
      effects.push({
        type: 'LOSE_LIFE',
        amount,
        scope: who.includes('each opponent') || who.includes('that player')
          ? 'each_opponent'
          : who.includes('each player')
          ? 'each_player'
          : who.includes('target')
          ? 'target_player'
          : !who && sLower.startsWith('loses ')
          ? 'each_opponent'
          : 'controller',
      });
      continue;
    }

    // 14. Scry, Mill, Discard (including "Each player discards their hand / all the cards in their hand", "discards a third of the cards in their hand", "Discard up to two cards", "mills twenty cards", "mills that many cards")
    if (/^sacrifice\s+~\s+and\s+target\s+opponent\s+discards\s+their\s+hand$/i.test(sLower)) {
      effects.push({ type: 'SACRIFICE_PERMANENT', scope: 'self', count: 1 });
      effects.push({ type: 'DISCARD', count: 'ALL_HAND', scope: 'opponent' });
      continue;
    }
    if (
      /^(?:each\s+player\s+discards\s+(?:their\s+hand|all\s+the\s+cards\s+in\s+their\s+hand)|(?:you\s+may\s+)?discard\s+(?:your\s+hand|all\s+the\s+cards\s+in\s+your\s+hand|the\s+rest)|discards\s+all\s+cards\s+with\s+that\s+name|target\s+opponent\s+discards\s+their\s+hand)$/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'DISCARD',
        count: sLower.includes('with that name') ? 1 : 'ALL_HAND',
        scope: sLower.startsWith('each player')
          ? 'each_player'
          : sLower.includes('opponent') || sLower.includes('with that name')
          ? 'opponent'
          : 'controller',
      });
      continue;
    }
    if (/^(?:each\s+player\s+)?discards?\s+a\s+third\s+of\s+the\s+cards\s+in\s+their\s+hand$/i.test(sLower)) {
      effects.push({
        type: 'DISCARD',
        count: 'THIRD_HAND_UP',
        scope: 'each_player',
      });
      continue;
    }
    const millHalfMatch = strippedFrag.match(
      /(target\s+player|target\s+opponent|each\s+opponent|you)\s+mills?\s+half\s+(?:their|your)\s+library/i
    );
    if (millHalfMatch) {
      const who = millHalfMatch[1].toLowerCase();
      effects.push({
        type: 'MILL',
        count: 'HALF_LIBRARY_UP',
        scope: who.includes('opponent')
          ? 'opponent'
          : who.includes('target')
          ? 'target_player'
          : 'controller',
      });
      continue;
    }
    if (/(?:that\s+player|target\s+player|target\s+opponent|you)\s+mills?\s+that\s+many\s+cards/i.test(sLower)) {
      effects.push({
        type: 'MILL',
        count: 'LAST_AMOUNT',
        scope: sLower.includes('you') ? 'controller' : 'opponent',
      });
      continue;
    }
    const millWordMatch = strippedFrag.match(
      /(target\s+opponent|target\s+player|each\s+opponent|you)?\s*mills?\s+(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|x|\d+)\s+cards?/i
    );
    if (millWordMatch) {
      const who = (millWordMatch[1] ?? '').toLowerCase();
      effects.push({
        type: 'MILL',
        count: parseQuantityExpr(millWordMatch[2], 1),
        scope: who.includes('opponent')
          ? 'opponent'
          : who.includes('target')
          ? 'target_player'
          : 'controller',
      });
      continue;
    }

    // 14. Scry / Surveil / Mill / Discard (including "Target player scries X", "scry X", "at random", "that player discards")
    const scryMatch = strippedFrag.match(
      /(target\s+player|target\s+opponent|that\s+player|you)?\s*scr(?:y|ies)\s+(one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\b/i
    );
    if (scryMatch) {
      const scryWho = (scryMatch[1] ?? '').toLowerCase();
      const scryCnt = parseQuantityExpr(scryMatch[2], 1);
      effects.push({
        type: 'SCRY',
        count: scryCnt,
        ...(scryWho.includes('target') || scryWho.includes('that player')
          ? { scope: 'target_player' as const }
          : {}),
      });
      continue;
    }

    const surveilMatch = frag.match(/surveil\s+(\d+)/i);
    if (surveilMatch) {
      effects.push({ type: 'SURVEIL', count: parseInt(surveilMatch[1], 10) });
      continue;
    }

    // 14b. Official WotC Keyword Actions (CR 701): Investigate, Food, Blood, Map, Explore, Connive, Amass,
    // Discover, Populate, Bolster, Support, Adapt, Monstrosity, Regenerate, Goad, Detain, Suspect,
    // Manifest, Cloak, Manifest dread, Incubate, Time travel, Exert, Sacrifice, Double
    if (/\binvestigate\b/i.test(lower) || /create\s+(?:a|an|one|two|three|\d+)\s+clue\s+tokens?/i.test(lower)) {
      const m = lower.match(/(?:create\s+(a|an|one|two|three|\d+)\s+clue|investigate\s+(twice|two|three|\d+))/i);
      const count = m?.[1]
        ? parseCountWord(m[1], 1)
        : m?.[2] === 'twice'
        ? 2
        : parseCountWord(m?.[2], 1);
      effects.push({ type: 'INVESTIGATE', count });
      continue;
    }
    if (/create\s+(a|an|one|two|three|four|\d+)\s+food\s+tokens?/i.test(lower)) {
      const m = lower.match(/create\s+(a|an|one|two|three|four|\d+)\s+food\s+tokens?/i);
      effects.push({ type: 'CREATE_FOOD', count: parseCountWord(m?.[1], 1) });
      continue;
    }
    if (/create\s+(a|an|one|two|three|four|\d+)\s+blood\s+tokens?/i.test(lower)) {
      const m = lower.match(/create\s+(a|an|one|two|three|four|\d+)\s+blood\s+tokens?/i);
      effects.push({ type: 'CREATE_BLOOD', count: parseCountWord(m?.[1], 1) });
      continue;
    }
    if (/create\s+(a|an|one|two|three|four|\d+)\s+map\s+tokens?/i.test(lower)) {
      const m = lower.match(/create\s+(a|an|one|two|three|four|\d+)\s+map\s+tokens?/i);
      effects.push({ type: 'CREATE_MAP', count: parseCountWord(m?.[1], 1) });
      continue;
    }
    if (/\bexplores?\b/i.test(lower)) {
      effects.push({
        type: 'EXPLORE',
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/\bconnives?\b/i.test(lower)) {
      const cm = lower.match(/connives?\s+(\d+)/i);
      effects.push({
        type: 'CONNIVE',
        count: cm ? parseInt(cm[1], 10) : 1,
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    const amassMatch = frag.match(/\bamass\s+(?:([a-z]+)\s+)?(\d+)/i);
    if (amassMatch) {
      const rawSub = amassMatch[1] ? normalizeSingularSubtype(amassMatch[1]) : 'Zombie';
      const subtype = rawSub.charAt(0).toUpperCase() + rawSub.slice(1).toLowerCase();
      effects.push({
        type: 'AMASS',
        subtype,
        count: parseInt(amassMatch[2], 10),
      });
      continue;
    }
    const discoverMatch = frag.match(/\bdiscover\s+(\d+)/i);
    if (discoverMatch) {
      effects.push({
        type: 'DISCOVER',
        value: parseInt(discoverMatch[1], 10),
      });
      continue;
    }
    if (/^populate$/i.test(lower) || /\bpopulate\b/i.test(lower)) {
      effects.push({ type: 'POPULATE' });
      continue;
    }
    const bolsterMatch = frag.match(/\bbolster\s+(\d+)/i);
    if (bolsterMatch) {
      effects.push({ type: 'BOLSTER', count: parseInt(bolsterMatch[1], 10) });
      continue;
    }
    const supportMatch = frag.match(/\bsupport\s+(\d+)/i);
    if (supportMatch) {
      effects.push({ type: 'SUPPORT', count: parseInt(supportMatch[1], 10) });
      continue;
    }
    const adaptMatch = frag.match(/\badapt\s+(\d+)/i);
    if (adaptMatch) {
      effects.push({ type: 'ADAPT', count: parseInt(adaptMatch[1], 10) });
      continue;
    }
    const monstrosityMatch = frag.match(/\bmonstrosity\s+(\d+)/i);
    if (monstrosityMatch) {
      effects.push({ type: 'MONSTROSITY', count: parseInt(monstrosityMatch[1], 10) });
      continue;
    }
    if (/^regenerate\s+/i.test(lower)) {
      effects.push({
        type: 'REGENERATE',
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/\bgoad\s+target/i.test(lower)) {
      effects.push({ type: 'GOAD_TARGET' });
      continue;
    }
    if (/\bdetain\s+(?:up\s+to\s+(?:one|two|three|\d+)\s+)?target/i.test(lower)) {
      effects.push({ type: 'DETAIN_TARGET' });
      continue;
    }
    if (/\bsuspect\s+(?:target|~|it|this)/i.test(lower)) {
      effects.push({
        type: 'SUSPECT_TARGET',
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/\bmanifest\s+dread\b/i.test(lower)) {
      effects.push({ type: 'MANIFEST_DREAD' });
      continue;
    }
    if (/\bmanifest\s+the\s+top/i.test(lower)) {
      const mm = lower.match(/top\s+(two|three|\d+)\s+cards/i);
      effects.push({ type: 'MANIFEST', count: parseCountWord(mm?.[1], 1) });
      continue;
    }
    if (/\bcloak\s+the\s+top/i.test(lower)) {
      const cm = lower.match(/top\s+(two|three|\d+)\s+cards/i);
      effects.push({ type: 'CLOAK', count: parseCountWord(cm?.[1], 1) });
      continue;
    }
    const incubateMatch = frag.match(/\bincubate\s+(\d+)/i);
    if (incubateMatch) {
      effects.push({ type: 'INCUBATE', count: parseInt(incubateMatch[1], 10) });
      continue;
    }
    if (/\btime\s+travel\b/i.test(lower)) {
      effects.push({ type: 'TIME_TRAVEL', count: 1 });
      continue;
    }
    const endureMatch = strippedFrag.match(/\bendures?\s+(x|\d+)/i);
    if (endureMatch) {
      effects.push({
        type: 'ENDURE',
        count: sLower.includes('counters on ~') ? 'SELF_COUNTERS' : parseQuantityExpr(endureMatch[1], 1),
        scope: sLower.startsWith('it ') ? 'target' : 'self',
      });
      continue;
    }
    const earthbendMatch = strippedFrag.match(/\bearthbend\s+(x|\d+)/i);
    if (earthbendMatch) {
      effects.push({
        type: 'EARTHBEND',
        count: parseQuantityExpr(earthbendMatch[1], 1),
      });
      continue;
    }
    const blightMatch = strippedFrag.match(/\bblight\s+(x|\d+)/i);
    if (blightMatch) {
      effects.push({
        type: 'BLIGHT',
        count: parseQuantityExpr(blightMatch[1], 1),
      });
      continue;
    }
    if (/\byou\s+may\s+exert\s+(?:~|it|this)/i.test(lower)) {
      effects.push({ type: 'EXERT_SELF' });
      continue;
    }
    // Prevent / redirect damage ("Prevent all combat damage...", "Prevent the next N damage...", "If ~ was kicked, prevent the next 4 damage...", "The next time a source... prevent/dealt to ~ instead", "The next 1 damage... is dealt to target creature...")
    if (/^prevent\s+all\s+(combat\s+)?damage\b/i.test(sLower)) {
      effects.push({
        type: 'PREVENT_DAMAGE',
        combatOnly: /\bcombat\s+damage\b/i.test(sLower),
        scope: sLower.includes('target') || sLower.includes('that creature') ? 'target' : 'all',
      });
      continue;
    }
    const kickedPreventMatch = strippedFrag.match(
      /^if\s+~\s+was\s+kicked,\s+prevent\s+the\s+next\s+(x|\d+)\s+damage/i
    );
    if (kickedPreventMatch) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'PREVENT_DAMAGE') {
        prev.kickedAmount = parseQuantityExpr(kickedPreventMatch[1], 4);
      } else {
        effects.push({
          type: 'PREVENT_DAMAGE',
          kickedAmount: parseQuantityExpr(kickedPreventMatch[1], 4),
          scope: 'target',
        });
      }
      continue;
    }
    const preventNextMatch = strippedFrag.match(/^prevent\s+the\s+next\s+(x|\d+)\s+damage\b/i);
    if (preventNextMatch) {
      effects.push({
        type: 'PREVENT_DAMAGE',
        amount: parseQuantityExpr(preventNextMatch[1], 1),
        combatOnly: /\bcombat\s+damage\b/i.test(sLower),
        scope: sLower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^the\s+next\s+(?:time\s+an?\s+(?:(?:white|blue|black|red|green|colorless)\s+)?source|(?:x|\d+)\s+damage)\s+.*would\s+(?:deal|be\s+dealt)\b/i.test(sLower)) {
      const amtM = sLower.match(/^the\s+next\s+(x|\d+)\s+damage/i);
      effects.push({
        type: 'PREVENT_DAMAGE',
        amount: amtM ? parseQuantityExpr(amtM[1], 1) : undefined,
        scope: sLower.includes('dealt to ~') || sLower.includes('damage to you') ? 'self' : 'all',
        redirectTo: /dealt\s+to\s+(?:any\s+)?target/i.test(sLower)
          ? 'target'
          : sLower.includes('dealt to ~ instead')
          ? 'self'
          : undefined,
      });
      continue;
    }

    // Sacrifice self, conditional counter / no-creature sacrifice, All Is Dust, Global Ruin, Balance
    if (/^(?:you\s+may\s+)?sacrifice\s+(?:~|it)$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'self',
        count: 1,
      });
      continue;
    }
    if (/^if\s+(?:there\s+are\s+(?:no|(?:one|two|three|four|five|\d+)\s+or\s+more)\s+[a-z]+\s+counters?\s+on\s+~|no\s+creatures\s+are\s+on\s+the\s+battlefield|it\s+has\s+(?:three|four|\d+)\s+or\s+more\s+[+-]\d+\/[+-]\d+\s+counters?\s+on\s+it),\s+sacrifice\s+(?:~|it)$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'self',
        count: 1,
      });
      continue;
    }
    if (/^each\s+player\s+sacrifices\s+all\s+permanents\s+they\s+control\s+that\s+are\s+one\s+or\s+more\s+colors$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'each_player_colored_permanents',
      });
      continue;
    }
    if (/^sacrifices\s+all\s+creatures\s+they\s+control$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'each_player_all_creatures',
        cardType: 'Creature',
      });
      continue;
    }
    if (/^each\s+player\s+sacrifices\s+the\s+creature\s+they\s+control\s+with\s+the\s+greatest\s+mana\s+value/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'each_player_greatest_mv',
        cardType: 'Creature',
      });
      continue;
    }
    if (/^each\s+player(?:\s+who\s+controls\s+[^,]+)?\s+chooses\s+(?:(?:a\s+number\s+of|five)\s+lands\s+they\s+control|from\s+the\s+lands\s+they\s+control\s+a\s+land\s+of\s+each\s+basic\s+land\s+type)/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'each_player_balance',
        cardType: 'Land',
      });
      continue;
    }
    if (/^(?:sacrifices\s+the\s+rest|if\s+two\s+or\s+more\s+(?:creatures|permanents)\s+a\s+player\s+controls\s+are\s+tied\s+for\s+greatest|players\s+discard\s+cards|sacrifice\s+creatures\s+the\s+same\s+way)/i.test(sLower)) {
      continue;
    }
    if (/^sacrifice\s+that\s+many\s+permanents$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'controller',
        count: 'LAST_AMOUNT',
      });
      continue;
    }
    if (/^their\s+controllers\s+sacrifice\s+them$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'all_matching',
        count: 1,
      });
      continue;
    }
    const sacAllSubMatch = strippedFrag.match(/^sacrifice\s+all\s+([A-Z][a-z]+s)\s+you\s+control$/i);
    if (sacAllSubMatch) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'controller',
        subtype: normalizeSingularSubtype(sacAllSubMatch[1]),
        count: 99,
      });
      continue;
    }
    if (/^(?:those\s+choices\s+are\s+revealed,\s+and\s+)?(?:that|the)\s+player\s+sacrifices\s+(?:those\s+creatures|that\s+creature|it)$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'opponent',
        cardType: sLower.includes('creature') ? 'Creature' : undefined,
        count: 1,
      });
      continue;
    }
    if (/^if\s+that\s+land\s+was\s+legendary,\s+its\s+controller\s+sacrifices\s+another\s+land\s+of\s+their\s+choice$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'opponent',
        cardType: 'Land',
        count: 1,
      });
      continue;
    }
    if (/^sacrifice\s+~\s+unless\s+you\s+remove\s+a\s+counter\s+from\s+a\s+permanent\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'REMOVE_COUNTER', count: 1, scope: 'self' });
      continue;
    }
    if (/^sacrifice\s+(?:it|~)\s+unless\s+\{[WUBRGC]\}\s+was\s+spent\s+to\s+cast\s+it$/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_UNLESS_PAY',
        manaCost: '{W}',
      });
      continue;
    }
    if (/^sacrifice\s+any\s+number\s+of\s+/i.test(sLower)) {
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: 'controller',
        count: 1,
      });
      continue;
    }

    const sacMatch = strippedFrag.match(
      /(each opponent|each player|target opponent|target player|that player|you)?\s*(?:may\s+)?sacrifices?\s+(a|an|one|two|three|four|five|\d+)\s+([a-zA-Z]+)(?:\s+(creature|artifact|enchantment|land|planeswalker|permanent))?s?/i
    );
    if (sacMatch) {
      const who = (sacMatch[1] ?? '').toLowerCase();
      const knownTypes = new Set([
        'creature',
        'artifact',
        'enchantment',
        'land',
        'planeswalker',
        'permanent',
      ]);
      const word3 = sacMatch[3].toLowerCase().replace(/s$/, '');
      const word4 = sacMatch[4]?.toLowerCase();
      let cardType: string | undefined;
      let subtype: string | undefined;
      if (knownTypes.has(word3)) {
        cardType =
          word3 === 'permanent'
            ? undefined
            : word3.charAt(0).toUpperCase() + word3.slice(1);
      } else {
        subtype = normalizeSingularSubtype(sacMatch[3]);
        if (word4 && word4 !== 'permanent') {
          cardType = word4.charAt(0).toUpperCase() + word4.slice(1);
        }
      }
      effects.push({
        type: 'SACRIFICE_PERMANENT',
        scope: who.includes('each player')
          ? 'all_matching'
          : who.includes('target')
          ? 'target_player'
          : who.includes('opponent') || who.includes('that player')
          ? 'opponent'
          : 'controller',
        cardType,
        subtype,
        count: parseCountWord(sacMatch[2], 1),
      });
      continue;
    }
    if (/double\s+(your|target\s+player's|its\s+controller's)\s+life\s+total/i.test(lower)) {
      effects.push({
        type: 'DOUBLE_STAT',
        what: 'life',
        scope: lower.includes('target player')
          ? 'target_player'
          : lower.includes('its controller')
          ? 'target_controller'
          : 'controller',
      });
      continue;
    }
    if (/double\s+the\s+number\s+of\s+(?:\+1\/\+1|each\s+kind\s+of)\s+counters?\s+on/i.test(lower)) {
      effects.push({
        type: 'DOUBLE_STAT',
        what: 'plus_counters',
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/double\s+(?:target creature's|~'s|its)\s+power/i.test(lower)) {
      effects.push({
        type: 'DOUBLE_STAT',
        what: 'power',
        scope: lower.includes('target') ? 'target' : 'self',
      });
      continue;
    }

    if (/^target\s+player\s+mills\s+cards\s+equal\s+to\s+the\s+sacrificed\s+creature's\s+power$/i.test(sLower)) {
      effects.push({
        type: 'MILL',
        count: 'LAST_AMOUNT',
        scope: 'target_player',
      });
      continue;
    }
    const millMatch = frag.match(
      /(target opponent|target player|each opponent|you)?\s*mills?\s+(a|one|two|three|four|five|\d+)\s+cards?/i
    );
    if (millMatch) {
      const who = (millMatch[1] ?? '').toLowerCase();
      effects.push({
        type: 'MILL',
        count: parseCountWord(millMatch[2], 1),
        scope: who.includes('target player')
          ? 'target_player'
          : who.includes('opponent')
          ? 'opponent'
          : 'controller',
      });
      continue;
    }

    const discardMatch = frag.match(
      /(target player|target opponent|that player|each opponent|each player|you)?\s*discards?\s+(?:up\s+to\s+)?(x|a|an|one|two|three|four|five|\d+)\s+cards?(?:\s+at\s+random)?/i
    );
    if (discardMatch) {
      const who = (discardMatch[1] ?? '').toLowerCase();
      const random = lower.includes('at random');
      effects.push({
        type: 'DISCARD',
        count: parseQuantityExpr(discardMatch[2], 1),
        scope: who.includes('each player')
          ? 'each_player'
          : who.includes('target')
          ? 'target_player'
          : who.includes('opponent') || who.includes('that player')
          ? 'opponent'
          : 'controller',
        random,
        upTo: lower.includes('up to '),
      });
      continue;
    }

    // 15. Pump P/T or Grant Keywords until end of turn
    // Special: Protection from chosen color / everything, Saga "~ gains \"...\"", Supernatural Stamina
    if (/^target\s+creature(?:\s+you\s+control)?\s+gains?\s+protection\s+from\s+the\s+color\s+of\s+your\s+choice/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_protection_color',
        scope: 'target',
      });
      continue;
    }
    if (/you\s+gain\s+protection\s+from\s+everything/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_protection_everything',
        scope: 'controller',
      });
      continue;
    }
    const sagaGainQuotedMatch = strippedFrag.match(/^~\s+gains?\s+"([^"]+)"$/i);
    if (sagaGainQuotedMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_ability',
        value: sagaGainQuotedMatch[1],
        scope: 'self',
      });
      continue;
    }
    const grantKwAndCantBlockMatch = strippedFrag.match(
      /^(creatures\s+you\s+control|target\s+creature(?:\s+you\s+control)?(?:\s+with\s+power\s+\d+\s+or\s+less)?)\s+gains?\s+([a-z,\s]+?)\s+until\s+end\s+of\s+turn\s+and\s+can't\s+be\s+blocked(?:\s+by\s+[a-z\s]+)?\s+this\s+turn$/i
    );
    if (grantKwAndCantBlockMatch) {
      const isOwnCreatures = grantKwAndCantBlockMatch[1].toLowerCase().startsWith('creatures');
      const kws = grantKwAndCantBlockMatch[2]
        .split(/,|\band\b/i)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      effects.push({
        type: 'PUMP_PT',
        power: 0,
        toughness: 0,
        keywords: kws,
        scope: isOwnCreatures ? 'own_creatures' : 'target',
      });
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_be_blocked',
        scope: isOwnCreatures ? 'own_creatures' : 'target',
      });
      continue;
    }
    const grantKwAndQuotedMatch = strippedFrag.match(
      /^target\s+creature\s+gains?\s+([a-z,\s]+?)\s+and\s+"([^"]+)"\s+until\s+end\s+of\s+turn$/i
    );
    if (grantKwAndQuotedMatch) {
      const kws = grantKwAndQuotedMatch[1]
        .split(/,|\band\b/i)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      effects.push({ type: 'PUMP_PT', power: 0, toughness: 0, keywords: kws, scope: 'target' });
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_ability',
        value: grantKwAndQuotedMatch[2],
        scope: 'target',
      });
      continue;
    }
    // Choice of counter or keyword grant ("Put a +1/+1 counter on target creature or that creature gains banding, first strike, or trample")
    const counterOrKwMatch = strippedFrag.match(
      /^put\s+an?\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counter\s+on\s+target\s+creature\s+or\s+that\s+creature\s+gains\s+([a-z,\s]+)$/i
    );
    if (counterOrKwMatch) {
      const kws = counterOrKwMatch[2]
        .split(/,|\bor\b|\band\b/i)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      effects.push({
        type: 'ADD_COUNTER',
        counterType: normalizeCounterType(counterOrKwMatch[1]),
        count: 1,
        scope: 'target',
      });
      effects.push({
        type: 'PUMP_PT',
        power: 0,
        toughness: 0,
        keywords: kws,
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+[a-z-]+\s+(?:you\s+control\s+)?gains?\s+protection\s+from\s+the\s+color\s+of\s+your\s+choice/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_protection_color',
        scope: 'target',
      });
      continue;
    }
    const grantKwOnlyMatch = strippedFrag.match(
      /(?:you\s+may\s+have\s+)?(all\s+creatures|permanents\s+you\s+control|creature\s+tokens\s+you\s+control|creatures\s+you\s+control|each\s+other\s+attacking\s+creature|each\s+attacking\s+(?:non-[a-z-]+\s+)?creature|attacking\s+creatures|blocking\s+creatures|those\s+creatures|(?:enchanted|equipped)\s+creature|up\s+to\s+x\s+target\s+creatures?|another\s+target\s+[a-z-]+\s+you\s+control|target\s+(?:[a-z-]+\s+)*creature(?:\s+(?:you\s+control(?:\s+with\s+(?:toughness|power)\s+[^g]+)?|with\s+(?:power|toughness)\s+\d+\s+or\s+(?:greater|less)))?|target\s+[A-Z][a-z]+(?:\s+you\s+control)?|that\s+[a-z]+|they|~|it)\s+(?:also\s+)?gains?\s+([a-z,\s]+?)(?:\s+until\s+end\s+of\s+(?:turn|combat)(?:,\s+where\s+.+)?)?$/i
    );
    if (
      grantKwOnlyMatch &&
      !/\bgets?\s+[+-]/i.test(sLower) &&
      !/^put\s+a\s+[^.]*\bcounter/i.test(sLower) &&
      (sLower.includes('until end of turn') ||
        sLower.includes('until end of combat') ||
        /\bgains?\s+(?:haste|flying|trample|fear|first strike|double strike|vigilance|lifelink|deathtouch|menace|hexproof|indestructible|reach|shroud|banding)\b/i.test(
          sLower
        ))
    ) {
      const subj = grantKwOnlyMatch[1].toLowerCase();
      const kws = grantKwOnlyMatch[2]
        .split(/,|\band\b/i)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      const targetsEarlierCreature = effects.some(
        (e) =>
          e.type === 'GAIN_CONTROL_TARGET' ||
          e.type === 'UNTAP_TARGET' ||
          e.type === 'TAP_TARGET' ||
          (e.type === 'PUMP_PT' && e.scope === 'target')
      );
      effects.push({
        type: 'PUMP_PT',
        power: 0,
        toughness: 0,
        keywords: kws,
        scope: subj === 'all creatures'
          ? 'all_creatures'
          : subj === 'blocking creatures'
          ? 'blocking_creatures'
          : subj === 'creature tokens you control'
          ? 'own_creature_tokens'
          : subj.includes('permanents you control')
          ? 'own_permanents'
          : subj.includes('each other attacking')
          ? 'other_attacking_creatures'
          : subj.includes('attacking')
          ? 'attacking_creatures'
          : subj.includes('creatures you control') || subj === 'they' || subj === 'those creatures'
          ? 'own_creatures'
          : subj.includes('target') ||
            subj.startsWith('that ') ||
            subj.startsWith('enchanted') ||
            subj.startsWith('equipped') ||
            (subj === 'it' && targetsEarlierCreature)
          ? 'target'
          : 'self',
      });
      continue;
    }

    // Dynamic +X/+0, +X/-X, +X/+X or -X/-X, or -X/-0 pump (including Berserk, Hemosymbic Mite, Tribal Unity, Kessig Wolf Run, All-Seeing Arbiter)
    const dynamicPumpMatch = strippedFrag.match(
      /(?:non-[a-z]+\s+creature,\s+)?(all\s+creatures|creatures\s+of\s+the\s+creature\s+type\s+of\s+your\s+choice|~|it|(?:another\s+)?target\s+creature(?:\s+you\s+control|\s+an\s+opponent\s+controls)?|that\s+creature|creatures\s+you\s+control)\s+(?:gains?\s+([a-z,\s]+?)\s+and\s+)?gets?\s+([+-](?:x|\d+))\/([+-](?:x|\d+))(?:\s+or\s+[+-]x\/[+-]x)?(?:\s+and\s+gains?\s+([a-z,\s]+?))?\s+until\s+(?:end\s+of\s+(?:turn|combat)|your\s+next\s+turn)(?:,\s+where\s+x\s+is\s+(.+))?/i
    );
    if (dynamicPumpMatch && /x/i.test(dynamicPumpMatch[3] + dynamicPumpMatch[4])) {
      const subj = dynamicPumpMatch[1].toLowerCase();
      const rawKwStr = dynamicPumpMatch[2] || dynamicPumpMatch[5];
      const gainedKw = rawKwStr
        ? rawKwStr
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      const whereClause = (dynamicPumpMatch[6] ?? '').toLowerCase();
      const xExpr: QuantityExpr = whereClause.includes('different mana values')
        ? 'DIFFERENT_GY_MVS'
        : whereClause.includes('swamp')
        ? 'OWN_SWAMPS'
        : whereClause.includes("half the creature's power")
        ? 'HALF_TARGET_POWER_DOWN'
        : whereClause.includes("~'s power")
        ? 'SELF_POWER'
        : whereClause.includes('its power')
        ? 'TARGET_POWER'
        : 'X';
      const parsePtPart = (raw: string): QuantityExpr =>
        /^-x$/i.test(raw) ? 'NEG_X' : /x/i.test(raw) ? xExpr : parseInt(raw, 10);
      effects.push({
        type: 'PUMP_PT',
        power: parsePtPart(dynamicPumpMatch[3]),
        toughness: parsePtPart(dynamicPumpMatch[4]),
        keywords: gainedKw,
        scope: subj === 'all creatures' || subj.includes('creature type of your choice')
          ? 'all_creatures'
          : subj.includes('target') || subj.includes('that creature')
          ? 'target'
          : subj.includes('creatures you control')
          ? 'own_creatures'
          : 'self',
      });
      continue;
    }

    // Prefix "Until end of turn, ~ / target creature / each other creature you control gets +N/+M ..." (e.g. Dragonsoul Knight, Supernatural Stamina, Arm the Cathars, Akroma)
    if (/^until\s+end\s+of\s+turn,\s+each\s+other\s+creature\s+you\s+control\s+gets\s+\+1\/\+1\s+if\s+it\s+has\s+flying/i.test(sLower)) {
      effects.push({
        type: 'PUMP_PT',
        power: 1,
        toughness: 1,
        scope: 'other_own_creatures',
      });
      continue;
    }
    if (/^until\s+end\s+of\s+turn,\s+~\s+gets\s+\+1\/\+1\s+for\s+each\s+basic\s+land\s+type\s+among\s+lands\s+you\s+control$/i.test(sLower)) {
      effects.push({
        type: 'PUMP_PT',
        power: 'BASIC_LAND_TYPES',
        toughness: 'BASIC_LAND_TYPES',
        scope: 'self',
      });
      continue;
    }
    const prefixPumpMatch = strippedFrag.match(
      /^until\s+end\s+of\s+turn,\s+(~|it|target\s+(?:[a-z-]+\s+)*creature(?:\s+you\s+control|\s+an\s+opponent\s+controls)?)\s+(?:[^,]+,\s+)?gets?\s+([+-]\d+)\/([+-]\d+)(?:,?\s+and\s+gains?\s+(?:"([^"]+)"|([a-z,\s]+?)))?(?:,\s+up\s+to\s+one\s+other\s+target\s+creature\s+gets\s+.+)?$/i
    );
    if (prefixPumpMatch) {
      const subj = prefixPumpMatch[1].toLowerCase();
      const gainedKws = prefixPumpMatch[5]
        ? prefixPumpMatch[5]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      effects.push({
        type: 'PUMP_PT',
        power: parseInt(prefixPumpMatch[2], 10),
        toughness: parseInt(prefixPumpMatch[3], 10),
        keywords: gainedKws,
        scope: subj.includes('target') ? 'target' : 'self',
      });
      if (prefixPumpMatch[4]) {
        effects.push({
          type: 'MODIFY_CHARACTERISTICS',
          kind: 'grant_ability',
          value: prefixPumpMatch[4],
          scope: subj.includes('target') ? 'target' : 'self',
        });
      }
      continue;
    }

    const pumpMatch = strippedFrag.match(
      /(?:(?:you\s+may\s+have|when\s+you\s+do,|[A-Za-z]+\s+—)\s+)?(all\s+creatures|creatures\s+defending\s+player\s+controls|each\s+other\s+attacking\s+creature|each\s+other\s+creature\s+you\s+control|(?:up\s+to\s+\w+|two|three|four)\s+target\s+creatures?(?:\s+each)?|(?:another\s+)?target\s+(?:[a-z-]+\s+)*(?:creature|wall)(?:\s+(?:you\s+control|an\s+opponent\s+controls|you\s+don't\s+control))?(?:\s+without\s+[a-z\s]+)?|target\s+[A-Z][a-z]+(?:\s+you\s+control)?|the\s+creature\s+you\s+control|that\s+creature|(?:enchanted|equipped)\s+creature|creatures\s+you\s+control|[a-z-]+\s+creatures(?:\s+you\s+control)?|[a-z-]+s\s+you\s+control|this\s+creature|~|it)\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+gains?\s+([a-z,\s]+?))?\s+(?:until\s+end\s+of\s+(?:turn|combat)|until\s+your\s+next\s+turn|for\s+as\s+long\s+as\s+[^.]+)(?:\s+(?:instead|before\s+it\s+fights)(?:\s+if\s+[^.]+)?)?/i
    );
    if (pumpMatch) {
      const subjRaw = pumpMatch[1].trim();
      const subj = subjRaw.toLowerCase();
      const power = parseInt(pumpMatch[2], 10);
      const toughness = parseInt(pumpMatch[3], 10);
      const gainedKw = pumpMatch[4]
        ? pumpMatch[4]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;

      let subtypeFilter: string | undefined;
      if (
        (subj.endsWith(' you control') || subj.endsWith(' creatures')) &&
        !subj.startsWith('all ') &&
        !subj.startsWith('each ') &&
        !subj.startsWith('creatures') &&
        !subj.startsWith('permanents') &&
        !subj.startsWith('target') &&
        !subj.startsWith('that ') &&
        !subj.startsWith('the ') &&
        !subj.startsWith('two') &&
        !subj.startsWith('three') &&
        !subj.startsWith('up to')
      ) {
        const subWord = subjRaw.split(/\s+/)[0];
        subtypeFilter = normalizeSingularSubtype(subWord);
      }

      effects.push({
        type: 'PUMP_PT',
        power,
        toughness,
        keywords: gainedKw,
        subtypeFilter,
        scope: subj === 'all creatures'
          ? 'all_creatures'
          : subj === 'each other attacking creature'
          ? 'other_attacking_creatures'
          : subj === 'each other creature you control'
          ? 'other_own_creatures'
          : subj.includes('defending player controls')
          ? 'opponent_creatures'
          : subj.includes('target') || subj === 'that creature' || subj === 'the creature you control'
          ? 'target'
          : subj.includes('you control') || subj.endsWith(' creatures')
          ? 'own_creatures'
          : 'self',
      });
      continue;
    }

    // 16a. Ikoria special counter mechanics:
    // - Crystalline Giant random distinct counter selection
    const randomCounterMatch = frag.match(
      /choose\s+a\s+kind\s+of\s+counter\s+at\s+random.*from\s+among\s+(.+)/i
    );
    if (randomCounterMatch) {
      const parsedList = randomCounterMatch[1]
        .replace(/\band\b/gi, ',')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => normalizeCounterType(s));
      effects.push({
        type: 'ADD_RANDOM_COUNTER_FROM_LIST',
        counterTypes:
          parsedList.length > 0 ? parsedList : [...IKORIA_CRYSTALLINE_GIANT_COUNTERS],
        scope: 'self',
      });
      continue;
    }
    if (/^put\s+a\s+counter\s+of\s+that\s+kind\s+on\s+~$/i.test(lower)) {
      // Already handled by ADD_RANDOM_COUNTER_FROM_LIST above
      continue;
    }

    // - The Ozolith: store departing creature's counters / move all counters onto target creature
    if (/if\s+it\s+had\s+counters\s+on\s+it,\s+put\s+those\s+counters\s+on\s+~/i.test(lower)) {
      effects.push({ type: 'OZOLITH_STORE_DEPARTING_COUNTERS' });
      continue;
    }
    if (/move\s+all\s+counters\s+from\s+~\s+onto\s+target\s+creature/i.test(lower)) {
      effects.push({
        type: 'MOVE_ALL_COUNTERS',
        fromScope: 'self',
        toScope: 'target',
      });
      continue;
    }

    // - Luminous Broodmoth: return dying non-flying creature with a flying counter
    if (
      /return\s+it\s+to\s+the\s+battlefield\s+under\s+its\s+owner's\s+control\s+with\s+a\s+flying\s+counter\s+on\s+it/i.test(
        lower
      )
    ) {
      effects.push({ type: 'BROODMOTH_RETURN_WITH_FLYING' });
      continue;
    }

    // 16b. Proliferate (CR 701.27) and single-target proliferate (Skyship Plunderer)
    if (/^proliferate$/i.test(lower)) {
      effects.push({ type: 'PROLIFERATE' });
      continue;
    }
    if (/^for\s+each\s+kind\s+of\s+counter\s+on\s+target\s+permanent\s+or\s+player,\s+give\s+that\s+permanent\s+or\s+player\s+another\s+counter\s+of\s+that\s+kind$/i.test(sLower)) {
      effects.push({ type: 'PROLIFERATE_TARGET' });
      continue;
    }

    // 16c. Remove counters (e.g. Heartless Act, Greater Gargadon, Aether Snap, Coalition Relic, Anthroplasm)
    const removeAllCountersMatch = frag.match(
      /remove\s+all(?:\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?))?\s+counters?\s+from\s+(all\s+permanents|target\s+[^.,;]+|this\s+card|~|it)/i
    );
    if (removeAllCountersMatch) {
      const rawType = removeAllCountersMatch[1]?.trim();
      const subj = removeAllCountersMatch[2].toLowerCase();
      effects.push({
        type: 'REMOVE_COUNTER',
        counterType: rawType ? normalizeCounterType(rawType) : undefined,
        count: 99,
        allCounters: true,
        scope: subj.includes('all permanents')
          ? 'all_permanents'
          : subj.includes('target')
          ? 'target'
          : 'self',
      });
      continue;
    }
    const removeCounterMatch = frag.match(
      /remove\s+(up\s+to\s+)?(a|an|one|two|three|four|five|x|\d+)(?:\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?))?\s+counters?\s+from\s+(target\s+[^.,;]+|this\s+card|~|it)/i
    );
    if (removeCounterMatch) {
      const upTo = Boolean(removeCounterMatch[1]);
      const count = parseQuantityExpr(removeCounterMatch[2], 1);
      const rawType = removeCounterMatch[3]?.trim();
      const subj = removeCounterMatch[4].toLowerCase();
      effects.push({
        type: 'REMOVE_COUNTER',
        counterType: rawType ? normalizeCounterType(rawType) : undefined,
        count,
        upTo,
        scope: subj.includes('target') ? 'target' : 'self',
      });
      continue;
    }

    // 16d. Put TWO kinds of counters in one clause ("Put a +1/+1 counter and a lifelink counter on target creature")
    const dualCounterMatch = frag.match(
      /put\s+(a|an|one|two|three|four|five|x|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+and\s+(a|an|one|two|three|four|five|x|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+(enchanted creature|equipped creature|target\s+[^.,;]+|each creature you control(?:\s+with\s+[a-z\s]+)?|~|it)/i
    );
    if (dualCounterMatch) {
      const count1 = parseQuantityExpr(dualCounterMatch[1], 1);
      const type1 = normalizeCounterType(dualCounterMatch[2]);
      const count2 = parseQuantityExpr(dualCounterMatch[3], 1);
      const type2 = normalizeCounterType(dualCounterMatch[4]);
      const subj = dualCounterMatch[5].toLowerCase();
      const scope = resolveCounterScope(subj, effects);
      const kwFilterMatch = subj.match(/each creature you control with ([a-z\s]+)/i);
      const keywordFilter = kwFilterMatch
        ? kwFilterMatch[1].trim().charAt(0).toUpperCase() +
          kwFilterMatch[1].trim().slice(1).toLowerCase()
        : undefined;
      effects.push({
        type: 'ADD_COUNTER',
        counterType: type1,
        count: count1,
        scope,
        keywordFilter,
      });
      effects.push({
        type: 'ADD_COUNTER',
        counterType: type2,
        count: count2,
        scope,
        keywordFilter,
      });
      continue;
    }

    // 16e. Move counters (Forgotten Ancient, Afiya Grove) & Put ANY CR 122 counter (including up to X, that many, opponent creatures, exiled card, subtype)
    const moveCounterMatch = strippedFrag.match(
      /^(?:you\s+may\s+)?move\s+(a|an|any\s+number\s+of|one|two|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+from\s+~\s+onto\s+(target\s+creature|other\s+creatures)/i
    );
    if (moveCounterMatch) {
      effects.push({
        type: 'MOVE_COUNTERS',
        counterType: normalizeCounterType(moveCounterMatch[2]),
        count: moveCounterMatch[1].toLowerCase().includes('any')
          ? 'SELF_COUNTERS'
          : parseCountWord(moveCounterMatch[1], 1),
        fromScope: 'self',
        toScope: moveCounterMatch[3].toLowerCase().includes('other')
          ? 'other_creatures'
          : 'target',
      });
      continue;
    }
    if (/^if\s+it\s+doesn't\s+have\s+suspend,\s+it\s+gains\s+suspend$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'ADD_COUNTER') {
        prev.grantSuspend = true;
      }
      continue;
    }
    if (/^this\s+ability\s+can't\s+cause\s+the\s+total\s+number\s+of\s+/i.test(sLower)) {
      continue;
    }
    if (/^if\s+you\s+spend\s+this\s+mana\s+to\s+cast\s+your\s+commander,\s+it\s+enters\s+with\s+.*?\+1\/\+1\s+counters?/i.test(sLower)) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: '+1/+1',
        count: 1,
        scope: 'target',
      });
      continue;
    }
    if (/(?:you\s+may\s+)?distribute\s+a\s+number\s+of\s+\+1\/\+1\s+counters\s+equal\s+to\s+the\s+number\s+of\s+\+1\/\+1\s+counters\s+on\s+~/i.test(sLower)) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: '+1/+1',
        count: 'SELF_COUNTERS',
        scope: 'own_creatures',
      });
      continue;
    }
    const distCounterMatch = strippedFrag.match(
      /^(?:you\s+may\s+)?distribute\s+(a|an|one|two|three|four|five|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+among\s+/i
    );
    if (distCounterMatch) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: normalizeCounterType(distCounterMatch[2]),
        count: parseCountWord(distCounterMatch[1], 1),
        scope: 'target',
      });
      continue;
    }
    const oppPutCounterMatch = strippedFrag.match(
      /^target\s+opponent\s+puts\s+(a|an|one|two|three|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+a\s+creature\s+they\s+control$/i
    );
    if (oppPutCounterMatch) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: normalizeCounterType(oppPutCounterMatch[2]),
        count: parseCountWord(oppPutCounterMatch[1], 1),
        scope: 'opponent_creatures',
      });
      continue;
    }
    const counterMatch = frag.match(
      /(?:you\s+may\s+)?put\s+(?:up\s+to\s+)?(that\s+many|a|an|one|two|three|four|five|x|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+(?:(?:each\s+of\s+)?up\s+to\s+(?:one|two|three|\d+)\s+(?:other\s+)?|another\s+)?(enchanted creature|equipped creature|each\s+permanent\s+you\s+control\s+that's\s+a\s+creature\s+or\s+vehicle|each\s+creature\s+your\s+opponents\s+control|the\s+exiled\s+card|target\s+[^.,;]+|that\s+creature|a\s+creature\s+you\s+control|each\s+(?:white|blue|black|red|green)\s+creature\s+that\s+entered\s+this\s+turn|each\s+(?:other\s+(?:[a-z]+\s+)?|white\s+|blue\s+|black\s+|red\s+|green\s+|[a-z]+\s+)?creature\s+you\s+control(?:\s+with\s+[a-z\s]+)?|each\s+creature|~|it)/i
    );
    if (counterMatch) {
      const rawCnt = counterMatch[1].toLowerCase();
      const count: QuantityExpr =
        rawCnt === 'that many' ? 'LAST_AMOUNT' : parseQuantityExpr(rawCnt, 1);
      const counterType = normalizeCounterType(counterMatch[2]);
      const subjRaw = counterMatch[3];
      const subj = subjRaw.toLowerCase();
      const scope = subj.includes('creature or vehicle')
        ? 'own_creatures_or_vehicles'
        : subj === 'each creature'
        ? 'all_creatures'
        : subj.startsWith('each other ')
        ? 'other_own_creatures'
        : subj === 'a creature you control'
        ? 'own_creatures'
        : subj.includes('opponents control')
        ? 'opponent_creatures'
        : subj.includes('exiled card')
        ? 'exiled_card'
        : subj === 'that creature'
        ? 'target'
        : subj.includes('that entered this turn')
        ? 'own_creatures'
        : resolveCounterScope(subj, effects);
      const kwFilterMatch = subj.match(/each creature you control with ([a-z\s]+)/i);
      const keywordFilter = kwFilterMatch
        ? kwFilterMatch[1].trim().charAt(0).toUpperCase() +
          kwFilterMatch[1].trim().slice(1).toLowerCase()
        : undefined;
      const colMatch = subj.match(/each\s+(white|blue|black|red|green)\s+creature/i);
      const colorFilter = colMatch ? parseColorWord(colMatch[1])[0] : undefined;
      const subMatch = !colorFilter
        ? subjRaw.match(/^each\s+(?:other\s+)?([A-Za-z]+)\s+creature\s+you\s+control/i)
        : null;
      const subtypeFilter =
        subMatch && subMatch[1].toLowerCase() !== 'other'
          ? normalizeSingularSubtype(subMatch[1])
          : undefined;
      effects.push({
        type: 'ADD_COUNTER',
        counterType,
        count,
        scope,
        keywordFilter,
        colorFilter,
        subtypeFilter,
      });
      continue;
    }

    // 16f. Player counters ("target opponent / defending player gets a poison counter", "you get {E}{E}", "you get two energy counters")
    const playerCounterMatch = frag.match(
      /(each opponent|target opponent|defending player|target player|you)\s+gets?\s+(a|an|one|two|three|four|five|x|\d+)\s+(poison|energy|experience|rad|ticket)\s+counters?/i
    );
    if (playerCounterMatch) {
      const who = playerCounterMatch[1].toLowerCase();
      const count = parseQuantityExpr(playerCounterMatch[2], 1);
      const counterType = normalizeCounterType(playerCounterMatch[3]);
      effects.push({
        type: 'ADD_COUNTER',
        counterType,
        count,
        scope: who === 'you' ? 'player_self' : 'player_opponent',
      });
      continue;
    }
    const energySymbolsMatch = frag.match(/^you\s+get\s+((?:\{E\})+)$/i);
    if (energySymbolsMatch) {
      const count = (energySymbolsMatch[1].match(/\{E\}/gi) ?? []).length;
      if (count > 0) {
        effects.push({
          type: 'ADD_COUNTER',
          counterType: 'energy',
          count,
          scope: 'player_self',
        });
        continue;
      }
    }

    // 17. Tap / Untap / Freeze / Combat Restrictions / Goad
    if (/^(?:you\s+may\s+)?tap\s+or\s+untap\s+target\b/i.test(sLower)) {
      effects.push({ type: 'TAP_OR_UNTAP_TARGET' });
      continue;
    }
    if (/^(?:you\s+may\s+)?tap\s+(?:enchanted|equipped)\s+creature$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'attached_host' });
      continue;
    }
    const tapNonColorMatch = strippedFrag.match(
      /^tap\s+all\s+non(white|blue|black|red|green)\s+creatures$/i
    );
    if (tapNonColorMatch) {
      effects.push({
        type: 'TAP_PERMANENTS',
        scope: 'all_creatures_exclude_color',
        excludeColor: parseColorWord(tapNonColorMatch[1])[0],
      });
      continue;
    }
    if (/^tap\s+all\s+lands\s+target\s+(?:player|opponent)\s+controls$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'target_player_lands' });
      continue;
    }
    if (/^tap\s+all\s+(?:untapped\s+)?creatures\s+(?:target\s+(?:player|opponent)|that\s+player)\s+controls(?:\s+that\s+didn't\s+attack\s+this\s+turn)?$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'target_player_creatures' });
      continue;
    }
    if (/^tap\s+all\s+creatures\s+your\s+opponents\s+control$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'opponent_creatures' });
      continue;
    }
    if (/^tap\s+all\s+untapped\s+creatures$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'all_untapped_creatures' });
      continue;
    }
    if (/^tap\s+all\s+other\s+creatures$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'all_other_creatures' });
      continue;
    }
    if (/^tap\s+all\s+artifacts$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'all_artifacts' });
      continue;
    }
    if (/^tap\s+any\s+number\s+of\s+untapped\s+creatures\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'own_creatures', anyNumber: true });
      continue;
    }
    const tapOwnCountMatch = strippedFrag.match(
      /^(?:you\s+may\s+)?tap\s+(x|\d+|one|two|three|four|five)\s+untapped\s+creatures?\s+you\s+control$/i
    );
    if (tapOwnCountMatch) {
      effects.push({
        type: 'TAP_PERMANENTS',
        scope: 'own_creatures',
        count: parseQuantityExpr(tapOwnCountMatch[1], 1),
      });
      continue;
    }
    const tapAllSubMatch = strippedFrag.match(
      /^tap\s+all\s+untapped\s+([A-Z][a-z]+)\s+creatures\s+you\s+control$/i
    );
    if (tapAllSubMatch) {
      effects.push({
        type: 'TAP_PERMANENTS',
        scope: 'own_subtype',
        subtype: normalizeSingularSubtype(tapAllSubMatch[1]),
        anyNumber: true,
      });
      continue;
    }
    const tapXSubMatch = strippedFrag.match(
      /^(?:you\s+may\s+)?tap\s+(x|\d+)\s+untapped\s+([A-Z][a-z]+s?)\s+you\s+control$/i
    );
    if (tapXSubMatch) {
      effects.push({
        type: 'TAP_PERMANENTS',
        scope: 'own_subtype',
        count: parseQuantityExpr(tapXSubMatch[1], 1),
        subtype: normalizeSingularSubtype(tapXSubMatch[2]),
      });
      continue;
    }
    const tapXTargetsMatch = strippedFrag.match(/^tap\s+(x|\d+|one|two|three|four)\s+target\s+creatures?$/i);
    if (tapXTargetsMatch) {
      effects.push({
        type: 'TAP_PERMANENTS',
        scope: 'target_creatures',
        count: parseQuantityExpr(tapXTargetsMatch[1], 1),
      });
      continue;
    }
    if (/^(?:you\s+may\s+)?tap\s+(?:up\s+to\s+\w+\s+|another\s+)?(?:target|that|it)/i.test(sLower)) {
      effects.push({ type: 'TAP_TARGET' });
      continue;
    }
    if (/^(?:simultaneously\s+)?untap\s+all\s+tapped\s+creatures$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'all_tapped_creatures' });
      continue;
    }
    if (/^target\s+player\s+untaps\s+all\s+basic\s+lands\s+they\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'target_player_basic_lands' });
      continue;
    }
    if (/^(?:you\s+)?untap\s+all\s+nonland\s+permanents\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'own_nonland_permanents' });
      continue;
    }
    if (/^(?:you\s+)?untap\s+all\s+lands\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'own_lands' });
      continue;
    }
    const untapUpToLandsMatch = strippedFrag.match(
      /^untap\s+up\s+to\s+(one|two|three|four|five|six|seven|\d+)\s+lands$/i
    );
    if (untapUpToLandsMatch) {
      effects.push({
        type: 'UNTAP_PERMANENTS',
        scope: 'up_to_lands',
        count: parseCountWord(untapUpToLandsMatch[1], 2),
      });
      continue;
    }
    if (/^(?:then\s+)?(?:if\s+[^,]+,\s+)?(?:you\s+may\s+)?untap\s+(?:up\s+to\s+\w+\s+|another\s+)?(?:target|that|enchanted\s+creature|equipped\s+creature)\b/i.test(sLower)) {
      effects.push({ type: 'UNTAP_TARGET' });
      continue;
    }
    if (/^untap\s+them$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'attacking' });
      continue;
    }
    if (/^(?:if\s+[^,]+,\s+)?(?:you\s+may\s+)?untap\s+(?:~|it)(?:\s+instead)?$/i.test(sLower)) {
      const targetsEarlier = effects.some(
        (e) =>
          e.type === 'GAIN_CONTROL_TARGET' ||
          (e.type === 'PUMP_PT' && e.scope === 'target')
      );
      if (sLower.includes(' it') && targetsEarlier) {
        effects.push({ type: 'UNTAP_TARGET' });
      } else {
        effects.push({ type: 'UNTAP_PERMANENTS', scope: 'self' });
      }
      continue;
    }
    if (/^untap\s+all\s+creatures\s+that\s+attacked\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'attacked_this_turn' });
      continue;
    }
    if (/^untap\s+all\s+attacking\s+creatures$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'attacking' });
      continue;
    }
    if (/^untap\s+each\s+other\s+creature\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'other_own_creatures' });
      continue;
    }
    if (/^untap\s+(?:all|each)\s+(?:attacking\s+)?creatures?\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'own_creatures' });
      continue;
    }
    const untapAllSubMatch = strippedFrag.match(/^untap\s+all\s+([A-Z][a-z]+s?)(?:\s+you\s+control)?$/i);
    if (untapAllSubMatch) {
      effects.push({
        type: 'UNTAP_PERMANENTS',
        scope: 'all_subtype',
        subtype: normalizeSingularSubtype(untapAllSubMatch[1]),
      });
      continue;
    }
    if (/^~\s+doesn't\s+untap\s+during\s+your\s+next\s+untap\s+step$/i.test(sLower)) {
      effects.push({ type: 'FREEZE_PERMANENT', scope: 'self' });
      continue;
    }
    if (/^creatures\s+and\s+lands\s+target\s+opponent\s+controls\s+don't\s+untap\s+during\s+their\s+next\s+untap\s+step$/i.test(sLower)) {
      effects.push({ type: 'FREEZE_PERMANENT', scope: 'opponent_creatures_and_lands' });
      continue;
    }
    if (/^attacking\s+creatures\s+don't\s+untap\s+during\s+their\s+controllers'?\s+next\s+untap\s+steps?$/i.test(sLower)) {
      effects.push({ type: 'FREEZE_PERMANENT', scope: 'all_attacking' });
      continue;
    }
    if (/^(?:those\s+creatures|creatures\s+target\s+(?:player|opponent)\s+controls)\s+don't\s+untap\s+during\s+(?:that\s+player's|their)\s+next\s+untap\s+step$/i.test(sLower)) {
      effects.push({ type: 'FREEZE_PERMANENT', scope: 'target_player_creatures' });
      continue;
    }
    if (
      /^(?:(target|that)\s+(?:creature|permanent)|those\s+creatures|it)\s+(?:doesn't|don't)\s+untap\s+during\s+(?:its\s+controller's|their\s+controllers')\s+(?:next\s+)?untap\s+steps?(?:\s+for\s+as\s+long\s+as\s+~\s+remains\s+tapped)?$/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'FREEZE_PERMANENT',
        scope: sLower.startsWith('target') || sLower.startsWith('it') || sLower.startsWith('that permanent') || sLower.startsWith('those')
          ? 'target'
          : 'blocked_or_blocking',
      });
      continue;
    }
    if (/^(?:if\s+a\s+player\s+does,\s+)?(?:creatures|attacking\s+creatures|target\s+creature|~|it)\s+assigns?\s+no\s+combat\s+damage\s+this\s+(?:turn|combat)$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'assign_no_combat_damage',
        scope: sLower.includes('attacking')
          ? 'all_attacking'
          : sLower.startsWith('creatures')
          ? 'all_creatures'
          : sLower.includes('target')
          ? 'target'
          : 'self',
      });
      continue;
    }
    if (/^goad\s+all\s+creatures\s+you\s+don't\s+control$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'goad',
        scope: 'opponent_creatures',
      });
      continue;
    }
    if (/^remove\s+(?:all\s+attacking\s+creatures|target\s+blocking\s+creature|it)\s+from\s+combat$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'remove_from_combat',
        scope: sLower.includes('all attacking')
          ? 'all_attacking'
          : sLower.includes('target')
          ? 'target'
          : 'self',
      });
      continue;
    }
    if (/^(?:until\s+your\s+next\s+turn,\s+)?(?:creatures|they)\s+can't\s+attack\s+you(?:\s+or\s+planeswalkers\s+you\s+control)?/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_attack_you',
        scope: 'opponent_creatures',
      });
      continue;
    }
    if (/^each\s+(?:of\s+those\s+creatures|creature\s+dealt\s+damage\s+this\s+way)\s+attacks\s+(?:that\s+combat|this\s+turn)\s+if\s+able$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'must_attack',
        scope: 'opponent_creatures',
      });
      continue;
    }
    if (/^target\s+creature(?:\s+an\s+opponent\s+controls)?\s+attacks\s+you\s+this\s+turn\s+if\s+able$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'must_attack',
        scope: 'target',
      });
      continue;
    }
    if (/^(?:you\s+may\s+have\s+)?target\s+creature\s+blocks?(?:\s+~)?\s+this\s+turn\s+if\s+able$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'must_block',
        scope: 'target',
      });
      continue;
    }
    if (/^all\s+creatures\s+able\s+to\s+block\s+target\s+creature\s+this\s+turn\s+do\s+so$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'must_be_blocked_by_all',
        scope: 'target',
      });
      continue;
    }
    if (/^(?:~|target\s+creature)\s+must\s+be\s+blocked\s+(?:each\s+combat\s+)?this\s+turn\s+if\s+able$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'must_be_blocked',
        scope: sLower.startsWith('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^(?:target\s+creature|~|it)\s+can't\s+attack\s+or\s+block\s+this\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_attack_or_block',
        scope: sLower.startsWith('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^(target\s+creature|~|it)\s+can't\s+attack\s+this\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_attack',
        scope: sLower.startsWith('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^(?:(?:up\s+to\s+\w+\s+)?target\s+creatures?|~|it)\s+can't\s+block(?:\s+~)?\s+this\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_block',
        scope: sLower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^(?:creatures\s+you\s+control|target\s+creature)\s+with\s+defender\s+can\s+attack\s+this\s+turn\s+as\s+though\s+(?:they|it)\s+didn't\s+have\s+defender$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'defender_can_attack',
        scope: sLower.startsWith('target') ? 'target' : 'own_creatures',
      });
      continue;
    }
    if (/^target\s+creature\s+can\s+block\s+any\s+number\s+of\s+creatures\s+this\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'block_any_number',
        scope: 'target',
      });
      continue;
    }
    if (
      /^(?:creatures|(?:up\s+to\s+\w+\s+|another\s+)?target\s+creatures?(?:\s+you\s+control|\s+with\s+power\s+\d+\s+or\s+less)?|~|it)\s+can't\s+be\s+blocked\s+this\s+turn(?:\s+except\s+by\s+[a-z\s]+)?$/i.test(
        sLower
      )
    ) {
      effects.push({
        type: 'SET_COMBAT_RESTRICTION',
        restriction: 'cant_be_blocked',
        scope: sLower.startsWith('creatures')
          ? 'all_creatures'
          : sLower.includes('target')
          ? 'target'
          : 'self',
      });
      continue;
    }

    // 18. Animate permanent / Switch P/T / Set Base P/T / Modify characteristics / Flip
    if (/^switch\s+(~'s|target\s+creature's)\s+power\s+and\s+toughness\s+until\s+end\s+of\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'SWITCH_PT',
        scope: sLower.includes('target') ? 'target' : 'self',
      });
      continue;
    }
    const animateOwnArtifactsMatch = strippedFrag.match(
      /^artifacts\s+you\s+control\s+become\s+artifact\s+creatures\s+with\s+base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)\s+until\s+end\s+of\s+turn$/i
    );
    if (animateOwnArtifactsMatch) {
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power: parseInt(animateOwnArtifactsMatch[1], 10),
        toughness: parseInt(animateOwnArtifactsMatch[2], 10),
        scope: 'own_artifacts',
      });
      continue;
    }
    const animateLandsMatch = strippedFrag.match(
      /^(?:until\s+end\s+of\s+turn,\s+)?all\s+lands(\s+you\s+control)?\s+become\s+(\d+)\/(\d+)\s+(?:[a-z\s]*?)creatures?(?:\s+that\s+are\s+still\s+lands)?(?:\s+until\s+end\s+of\s+turn)?$/i
    );
    if (animateLandsMatch) {
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power: parseInt(animateLandsMatch[2], 10),
        toughness: parseInt(animateLandsMatch[3], 10),
        stillLand: true,
        scope: animateLandsMatch[1] ? 'own_lands' : 'all_lands',
      });
      continue;
    }
    if (/^they're\s+still\s+lands$/i.test(sLower)) {
      continue;
    }
    if (/^target\s+noncreature\s+artifact\s+becomes\s+an\s+artifact\s+creature\s+with\s+power\s+and\s+toughness\s+each\s+equal\s+to\s+its\s+mana\s+value\s+until\s+end\s+of\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power: 'TARGET_MANA_VALUE',
        toughness: 'TARGET_MANA_VALUE',
        scope: 'target',
      });
      continue;
    }
    const mythRealizedMatch = strippedFrag.match(
      /^until\s+end\s+of\s+turn,\s+~\s+becomes\s+an?\s+([a-z\s]+?)\s+creature\s+in\s+addition\s+to\s+its\s+other\s+types\s+and\s+has\s+base\s+power\s+and\s+toughness\s+each\s+equal\s+to\s+the\s+number\s+of\s+[a-z]+\s+counters\s+on\s+it$/i
    );
    if (mythRealizedMatch) {
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power: 'SELF_COUNTERS',
        toughness: 'SELF_COUNTERS',
        subtypes: mythRealizedMatch[1].trim().split(/\s+/).filter(Boolean),
        scope: 'self',
      });
      continue;
    }
    const animateMatch = strippedFrag.match(
      /^(?:until\s+end\s+of\s+turn,\s+)?(?:you\s+may\s+have\s+)?(~|that\s+land)\s+becomes?\s+an?\s+(?:(x|\d+)\/(x|\d+)\s+)?([a-z-\s]*?)(?:artifact\s+)?creature(?:\s+with\s+(?:"[^"]+"|([a-z,\s]+?)))?(?:\s+(?:that's\s+still\s+a\s+land|in\s+addition\s+to\s+its\s+other\s+types|and\s+loses\s+[a-z\s]+))?(?:\s+until\s+end\s+of\s+turn)?(?:\s+where\s+x\s+is\s+the\s+number\s+of\s+[a-z]+\s+counters\s+on\s+it)?$/i
    );
    if (animateMatch && (animateMatch[2] || sLower.includes('artifact creature'))) {
      const isSelfCounters = /where\s+x\s+is\s+the\s+number\s+of\s+[a-z]+\s+counters\s+on\s+it/i.test(sLower);
      const power: QuantityExpr = isSelfCounters
        ? 'SELF_COUNTERS'
        : animateMatch[2]
        ? parseQuantityExpr(animateMatch[2], 0)
        : 0;
      const toughness: QuantityExpr = isSelfCounters
        ? 'SELF_COUNTERS'
        : animateMatch[3]
        ? parseQuantityExpr(animateMatch[3], 0)
        : 0;
      const descWords = (animateMatch[4] ?? '').trim().split(/\s+/).filter(Boolean);
      const colors: ManaColor[] = [];
      const subtypes: string[] = [];
      for (const w of descWords) {
        const c = parseColorWord(w);
        if (c.length > 0) colors.push(...c);
        else if (w.toLowerCase() !== 'and') subtypes.push(w.charAt(0).toUpperCase() + w.slice(1));
      }
      const withTail = (animateMatch[5] ?? '').toLowerCase();
      const allCreatureTypes = withTail.includes('all creature types');
      const kws = !allCreatureTypes && animateMatch[5]
        ? animateMatch[5]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power,
        toughness,
        colors: colors.length > 0 ? colors : undefined,
        subtypes: subtypes.length > 0 ? subtypes : undefined,
        allCreatureTypes,
        keywords: kws,
        stillLand: sLower.includes('still a land'),
      });
      continue;
    }
    const basePtMatch = strippedFrag.match(
      /^(?:until\s+end\s+of\s+turn,\s+)?(creatures\s+you\s+control|each\s+[a-z]+\s+creature\s+you\s+control|creatures\s+target\s+player\s+controls|each\s+unblocked\s+creature|(?:target|that)\s+creature(?:\s+other\s+than\s+~)?|~)\s+(?:loses?\s+all\s+abilities\s+and\s+)?(?:has|have|becomes?\s+a\s+[a-z\s]+\s+with)\s+base\s+power\s+and\s+toughness\s+(x|\d+)\/(x|\d+)(?:\s+until\s+end\s+of\s+turn)?(?:\s+and\s+(?:gains?\s+([a-z,\s]+?)(?:\s+until\s+end\s+of\s+turn)?|becomes\s+an?\s+[a-z]+\s+in\s+addition\s+to\s+its\s+other\s+creature\s+types))?$/i
    );
    if (basePtMatch) {
      const subj = basePtMatch[1].toLowerCase();
      const gained = (basePtMatch[4] ?? '').trim();
      const allCreatureTypes = gained.toLowerCase().includes('all creature types');
      const kws = !allCreatureTypes && gained
        ? gained
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      effects.push({
        type: 'SET_BASE_PT',
        power: parseQuantityExpr(basePtMatch[2], 1),
        toughness: parseQuantityExpr(basePtMatch[3], 1),
        scope: subj.includes('target player controls')
          ? 'opponent_creatures'
          : subj.includes('unblocked')
          ? 'unblocked_creatures'
          : subj.includes('creatures you control') || subj.includes('creature you control')
          ? 'own_creatures'
          : subj.includes('target') || subj.includes('that creature')
          ? 'target'
          : 'self',
        allCreatureTypes,
        loseAllAbilities: sLower.includes('lose all abilities'),
        keywords: kws,
      });
      continue;
    }
    const landBecomesMatch = strippedFrag.match(
      /^target\s+land(?:\s+an\s+opponent\s+controls|\s+you\s+don't\s+control)?\s+becomes\s+(?:an?\s+(plains|island|swamp|mountain|forest)|the\s+basic\s+land\s+type\s+of\s+your\s+choice)(?:\s+until\s+end\s+of\s+turn)?$/i
    );
    if (landBecomesMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'set_land_type',
        value: landBecomesMatch[1]
          ? landBecomesMatch[1].charAt(0).toUpperCase() +
            landBecomesMatch[1].slice(1).toLowerCase()
          : 'Island',
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+permanent\s+becomes\s+an\s+artifact\s+in\s+addition\s+to\s+its\s+other\s+types/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'add_type',
        value: 'Artifact',
        scope: 'target',
      });
      continue;
    }
    if (/^(?:(?:that\s+creature|it)(?:'s|\s+is)\s+a\s+(?:black\s+)?|they're\s+)([a-z]+)\s+in\s+addition\s+to\s+(?:its|their)\s+other\s+(?:colors\s+and\s+)?types/i.test(sLower)) {
      const m = strippedFrag.match(/(?:a\s+(?:black\s+)?|they're\s+)([A-Z][a-z]+)\s+in\s+addition/i);
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'add_subtype',
        value: m ? normalizeSingularSubtype(m[1]) : 'Zombie',
        scope: 'target',
      });
      continue;
    }
    const loseKwMatch = strippedFrag.match(
      /^(target\s+creature|~|it)\s+loses\s+([a-z,\s]+?)\s+until\s+end\s+of\s+turn$/i
    );
    if (loseKwMatch && !sLower.includes('all creature types') && !sLower.includes('all abilities')) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'remove_keyword',
        value: loseKwMatch[2].trim(),
        scope: loseKwMatch[1].toLowerCase().includes('target') ? 'target' : 'self',
      });
      continue;
    }
    if (/^change\s+the\s+text\s+of\s+target\s+(?:spell\s+or\s+permanent|permanent)\s+by\s+replacing\s+all\s+instances\s+of\s+/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'change_text',
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+permanent\s+becomes\s+the\s+color\s+or\s+colors\s+of\s+your\s+choice/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'set_color',
        value: 'blue',
        scope: 'target',
      });
      continue;
    }
    const becomesColorMatch = strippedFrag.match(
      /^(?:one\s+or\s+more\s+)?target\s+(?:creatures?|permanent)\s+becomes?\s+(white|blue|black|red|green)(?:\s+in\s+addition\s+to\s+(?:its|their)\s+other\s+colors)?\s+until\s+end\s+of\s+turn$/i
    );
    if (becomesColorMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'set_color',
        value: becomesColorMatch[1].toLowerCase(),
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+creature\s+loses\s+all\s+creature\s+types\s+until\s+end\s+of\s+turn$/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'lose_creature_types',
        scope: 'target',
      });
      continue;
    }
    if (/^(?:this\s+permanent|~)\s+becomes\s+the\s+creature\s+type\s+of\s+your\s+choice/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'add_subtype',
        scope: 'self',
      });
      continue;
    }
    if (/^if\s+~\s+is\s+a\s+warrior,\s+it\s+becomes\s+a\s+human\s+spirit\s+warrior\s+with\s+trample\s+and\s+lifelink$/i.test(sLower)) {
      effects.push({
        type: 'PUMP_PT',
        power: 0,
        toughness: 0,
        keywords: ['Trample', 'Lifelink'],
        scope: 'self',
      });
      continue;
    }
    if (/^target\s+snow\s+land\s+is\s+no\s+longer\s+snow$/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'remove_snow',
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+nonsnow\s+(?:basic\s+)?land\s+becomes\s+snow$/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'set_snow',
        scope: 'target',
      });
      continue;
    }
    if (/^target\s+creature\s+becomes\s+an\s+enchantment\s+and\s+loses\s+all\s+abilities/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'become_enchantment_lose_abilities',
        scope: 'target',
      });
      continue;
    }
    if (/become\s+copies\s+of\s+that\s+card\s+until\s+end\s+of\s+turn/i.test(sLower)) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'copy_revealed_creature',
        scope: 'own_creatures',
      });
      continue;
    }
    if (/^(?:if\s+(?:no\s+cards\s+are\s+in\s+that\s+graveyard|there\s+are\s+(?:two|three|\d+)\s+or\s+more\s+[a-z]+\s+counters?\s+on\s+~),\s+)?(?:you\s+may\s+)?flip\s+(?:~|it)$/i.test(sLower)) {
      effects.push({
        type: 'FLIP_PERMANENT',
        requireEmptyTargetGraveyard: sLower.includes('no cards are in that graveyard'),
      });
      continue;
    }

    // 19. Hand <-> Battlefield / Library Positioning / Piles / Vote / Command Zone / Reveal-Top / Shuffle
    if (/^put\s+your\s+commander\s+into\s+your\s+hand\s+from\s+the\s+command\s+zone$/i.test(sLower)) {
      effects.push({ type: 'COMMAND_ZONE_TO_HAND' });
      continue;
    }
    if (/^(?:if\s+that\s+creature\s+is\s+(?:white|blue|black|red|green),\s+)?(?:you\s+may\s+)?put\s+(?:~|target\s+(?:attacking\s+or\s+blocking\s+|attacking\s+|blocking\s+|tapped\s+|untapped\s+|nonland\s+)?(?:creature|permanent)|it)\s+on\s+(top|the\s+bottom)\s+of\s+its\s+owner's\s+library(?:\s+instead)?$/i.test(sLower)) {
      effects.push({
        type: 'PUT_ON_LIBRARY',
        position: sLower.includes('bottom') ? 'bottom' : 'top',
        scope: sLower.includes('target') || sLower.includes('that creature') ? 'target' : 'self',
      });
      continue;
    }
    if (/^put\s+target\s+(?:nonland\s+)?permanent\s+into\s+its\s+owner's\s+library\s+just\s+beneath\s+the\s+top\s+x\s+cards/i.test(sLower)) {
      effects.push({
        type: 'PUT_ON_LIBRARY',
        position: 'nth_from_top',
        nth: 2,
        scope: 'target',
      });
      continue;
    }
    if (/^(?:that\s+creature's|its)\s+controller\s+reveals\s+cards\s+from\s+the\s+top\s+of\s+their\s+library\s+until\s+they\s+reveal\s+a\s+creature\s+card$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'PUT_ON_LIBRARY') {
        prev.revealUntilCreature = true;
      } else {
        effects.push({ type: 'REVEAL_UNTIL_CREATURE', scope: 'target_controller' });
      }
      continue;
    }
    if (/^the\s+player\s+puts\s+that\s+card\s+onto\s+the\s+battlefield/i.test(sLower)) {
      continue;
    }
    if (/^otherwise,\s+put\s+~\s+into\s+its\s+owner's\s+library\s+seventh\s+from\s+the\s+top$/i.test(sLower)) {
      effects.push({
        type: 'PUT_ON_LIBRARY',
        position: 'nth_from_top',
        nth: 7,
        scope: 'self',
      });
      continue;
    }
    if (/^put\s+the\s+(?:chosen\s+cards|rest)\s+(?:on\s+top|on\s+the\s+bottom|into\s+your\s+hand)/i.test(sLower)) {
      continue;
    }
    if (/^put\s+one\s+into\s+your\s+hand\s+and\s+the\s+other\s+into\s+your\s+graveyard$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'SEARCH_LIBRARY') {
        prev.splitToHandAndGraveyard = true;
      }
      continue;
    }
    if (/^(?:an\s+opponent\s+separates\s+those\s+cards|separate\s+all\s+creatures\s+target\s+player\s+controls|separate\s+all\s+creature\s+cards\s+in\s+your\s+graveyard)\s+into\s+two\s+piles$/i.test(sLower)) {
      effects.push({
        type: 'SEPARATE_INTO_PILES',
        sourceZone: sLower.includes('graveyard')
          ? 'graveyard'
          : sLower.includes('creatures')
          ? 'battlefield'
          : 'library_top',
        restDestination: sLower.includes('graveyard')
          ? 'exile'
          : sLower.includes('creatures')
          ? 'destroy'
          : 'graveyard',
      });
      continue;
    }
    if (/^choose\s+a\s+card\s+at\s+random\s+in\s+your\s+graveyard$/i.test(sLower)) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'hand',
        count: 1,
      });
      continue;
    }
    if (/^put\s+one\s+pile\s+into\s+your\s+hand\s+and\s+the\s+other\s+(?:into\s+your\s+graveyard|on\s+the\s+bottom\s+of\s+your\s+library)/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'SEPARATE_INTO_PILES') {
        prev.restDestination = sLower.includes('bottom') ? 'bottom_of_library' : 'graveyard';
      }
      continue;
    }
    if (/^starting\s+with\s+you,\s+each\s+player\s+(?:votes\s+for\s+a\s+nonland\s+permanent|may\s+pay\s+any\s+amount\s+of\s+mana)/i.test(sLower)) {
      effects.push({
        type: 'VOTE_OR_JOIN_FORCES',
        kind: sLower.includes('votes') ? 'vote_exile' : 'join_forces_draw',
      });
      continue;
    }
    if (/^exile\s+each\s+permanent\s+with\s+the\s+most\s+votes/i.test(sLower)) {
      continue;
    }
    if (/^if\s+it's\s+a\s+land\s+card,\s+put\s+it\s+onto\s+the\s+battlefield$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'REVEAL_TOP_AND_DRAW') {
        effects[effects.length - 1] = { type: 'REVEAL_TOP_LAND_OR_HAND' };
        continue;
      }
      effects.push({ type: 'REVEAL_TOP_LAND_OR_HAND' });
      continue;
    }
    if (/^if\s+it's\s+a\s+(?:permanent|creature)\s+card,\s+(?:they\s+)?(?:may\s+)?put\s+(?:it|that\s+card)\s+(?:onto\s+the\s+battlefield|into\s+your\s+hand)$/i.test(sLower)) {
      effects.push({
        type: 'PLAY_OR_RETURN_EXILED',
        action: sLower.includes('hand') ? 'return_hand' : 'return_battlefield',
        fromZone: 'exile',
      });
      continue;
    }
    if (/^otherwise,\s+put\s+(?:that\s+card|it)\s+into\s+your\s+hand$/i.test(sLower)) {
      continue;
    }
    if (/^you\s+may\s+cast\s+a\s+(?:noncreature\s+)?spell(?:\s+with\s+mana\s+value\s+\d+\s+or\s+less)?\s+from\s+your\s+hand\s+without\s+paying\s+its\s+mana\s+cost$/i.test(sLower)) {
      effects.push({
        type: 'PUT_FROM_HAND_TO_BATTLEFIELD',
        castFree: true,
        maxCount: 1,
      });
      continue;
    }
    const handToBoardMatch = strippedFrag.match(
      /^(?:if\s+that\s+player\s+controls\s+more\s+lands\s+than\s+you,\s+)?(?:you\s+may\s+)?put\s+(?:(any\s+number\s+of)|up\s+to\s+(one|two|three|four|\d+)|a|an)\s+(?:(multicolored)\s+)?(?:([A-Z][a-z]+(?:,\s+[A-Z][a-z]+)*(?:,?\s+or\s+[A-Z][a-z]+)?)\s+)?(creature|permanent|artifact|enchantment|land)\s+cards?(?:\s+with\s+mana\s+value\s+.+?)?\s+from\s+your\s+hand\s+onto\s+the\s+battlefield(?:\s+(tapped)(?:\s+and\s+attacking(?:\s+that\s+opponent)?)?)?$/i
    );
    if (handToBoardMatch) {
      const rawSub = handToBoardMatch[4]?.trim();
      effects.push({
        type: 'PUT_FROM_HAND_TO_BATTLEFIELD',
        anyNumber: Boolean(handToBoardMatch[1]),
        maxCount: handToBoardMatch[2] ? parseCountWord(handToBoardMatch[2], 1) : undefined,
        multicoloredOnly: Boolean(handToBoardMatch[3]),
        subtype: rawSub && !rawSub.includes(',') && !/\bor\b/i.test(rawSub)
          ? normalizeSingularSubtype(rawSub)
          : undefined,
        cardType:
          handToBoardMatch[5].toLowerCase() === 'permanent'
            ? undefined
            : handToBoardMatch[5].charAt(0).toUpperCase() +
              handToBoardMatch[5].slice(1).toLowerCase(),
        entersTapped: Boolean(handToBoardMatch[6]),
      });
      continue;
    }
    const handOnTopMatch = strippedFrag.match(
      /^(?:(target\s+opponent)\s+)?puts?\s+(a|one|two|three|\d+|the\s+cards|any\s+number\s+of)\s+(?:cards?\s+)?(?:from\s+(?:your|their)\s+hand|in\s+your\s+hand)\s+on\s+(top|the\s+bottom)\s+of\s+(?:your|their)\s+library/i
    );
    if (handOnTopMatch) {
      const qtyStr = handOnTopMatch[2].toLowerCase();
      const isAll = qtyStr.includes('the cards') || qtyStr.includes('any number');
      effects.push({
        type: 'PUT_HAND_ON_TOP_LIBRARY',
        count: isAll ? 99 : parseCountWord(handOnTopMatch[2], 1),
        toBottom: handOnTopMatch[3].toLowerCase().includes('bottom'),
        allHand: isAll,
        scope: handOnTopMatch[1] ? 'opponent' : 'controller',
      });
      continue;
    }
    if (/^(?:that\s+player|target\s+(?:player|opponent))\s+reveals\s+their\s+hand$/i.test(sLower)) {
      effects.push({
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: 'target_player',
        viewOnly: true,
      });
      continue;
    }
    if (/^(?:if\s+a\s+permanent\s+left\s+the\s+battlefield\s+under\s+your\s+control\s+this\s+turn,\s+)?(?:reveals?\s+the\s+top\s+card\s+of\s+(?:your|their)\s+library|reveal\s+the\s+top\s+card)$/i.test(sLower)) {
      effects.push({ type: 'REVEAL_TOP_AND_DRAW' });
      continue;
    }
    if (/^reveal\s+cards\s+from\s+the\s+top\s+of\s+your\s+library\s+until\s+you\s+reveal\s+/i.test(sLower)) {
      effects.push({ type: 'REVEAL_UNTIL_CREATURE', scope: 'controller' });
      continue;
    }
    if (/^target\s+player\s+looks\s+at\s+the\s+top\s+(two|three|four|five|\d+)\s+cards\s+of\s+their\s+library,\s+puts\s+one\s+of\s+them\s+back\s+on\s+top\s+of\s+their\s+library$/i.test(sLower)) {
      const m = sLower.match(/top\s+(two|three|four|five|\d+)/i);
      effects.push({
        type: 'LOOK_TOP_LIBRARY',
        count: parseCountWord(m?.[1], 3),
        revealAll: false,
        pickCount: 1,
        pickOptional: false,
        pickFilter: { kind: 'any', label: 'any card' },
        pickDestination: 'top_of_library',
        revealPicked: false,
        restDestination: 'exile',
        targetOpponentLibrary: true,
      });
      continue;
    }
    if (/^exiles\s+the\s+rest$/i.test(sLower)) {
      continue;
    }
    if (/^look\s+at\s+the\s+top\s+card\s+of\s+your\s+library$/i.test(sLower)) {
      effects.push({
        type: 'LOOK_TOP_LIBRARY',
        count: 1,
        revealAll: false,
        pickCount: 0,
        pickOptional: true,
        pickFilter: { kind: 'any', label: 'any card' },
        pickDestination: 'hand',
        revealPicked: false,
        restDestination: 'top_of_library',
      });
      continue;
    }
    if (/^(?:if\s+that\s+card\s+is\s+a\s+creature\s+card\s+of\s+the\s+chosen\s+type,\s+)?put\s+(?:that\s+card|it)\s+into\s+your\s+hand(?:\s+and\s+the\s+rest\s+on\s+the\s+bottom\s+of\s+your\s+library(?:\s+in\s+a\s+random\s+order)?)?$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && (prev.type === 'REVEAL_TOP_AND_DRAW' || prev.type === 'REVEAL_UNTIL_CREATURE')) {
        continue;
      }
      effects.push({ type: 'DRAW_CARDS', count: 1 });
      continue;
    }
    if (/^you\s+may\s+put\s+a\s+land\s+card\s+from\s+among\s+them\s+into\s+your\s+hand$/i.test(sLower)) {
      effects.push({ type: 'RETURN_FROM_GRAVEYARD', destination: 'hand', count: 1, cardTypes: ['Land'] });
      continue;
    }
    if (/^otherwise,\s+put\s+it\s+into\s+your\s+graveyard$/i.test(sLower)) {
      continue;
    }
    if (/^you\s+may\s+repeat\s+this\s+process\s+any\s+number\s+of\s+times$/i.test(sLower)) {
      const prev = effects.find((e) => e.type === 'REVEAL_TOP_AND_DRAW');
      if (prev && prev.type === 'REVEAL_TOP_AND_DRAW') {
        prev.repeatable = true;
      }
      continue;
    }
    if (/^(?:otherwise,\s+)?you\s+may\s+put\s+(?:that\s+card|it)\s+on\s+the\s+bottom\s+of\s+your\s+library$/i.test(sLower)) {
      effects.push({ type: 'SCRY', count: 1 });
      continue;
    }
    if (/^until\s+end\s+of\s+turn,\s+for\s+as\s+long\s+as\s+that\s+card\s+remains\s+on\s+top\s+of\s+your\s+library/i.test(sLower)) {
      const prev = effects.find((e) => e.type === 'REVEAL_TOP_AND_DRAW');
      if (prev && prev.type === 'REVEAL_TOP_AND_DRAW') {
        prev.allowFreeCast = true;
      }
      continue;
    }
    const lookOppTopMatch = strippedFrag.match(
      /^look\s+at\s+the\s+top\s+(?:(two|three|four|five|\d+)\s+cards|card)\s+of\s+target\s+(?:player|opponent)'s\s+library$/i
    );
    if (lookOppTopMatch) {
      effects.push({
        type: 'LOOK_TOP_LIBRARY',
        count: lookOppTopMatch[1] ? parseCountWord(lookOppTopMatch[1], 3) : 1,
        revealAll: false,
        pickCount: 0,
        pickOptional: true,
        pickFilter: { kind: 'any', label: 'any card' },
        pickDestination: 'hand',
        revealPicked: false,
        restDestination: 'top_of_library',
        targetOpponentLibrary: true,
      });
      continue;
    }
    if (/^put\s+them\s+back\s+in\s+any\s+order$/i.test(sLower)) {
      // Handled by LOOK_TOP_LIBRARY restDestination: 'top_of_library'
      continue;
    }
    if (/^put\s+one\s+of\s+them\s+into\s+their\s+graveyard$/i.test(sLower)) {
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'LOOK_TOP_LIBRARY') {
        prev.pickCount = 1;
        prev.pickDestination = 'graveyard';
        continue;
      }
      effects.push({ type: 'MILL', count: 1, scope: 'opponent' });
      continue;
    }
    if (/^reveal\s+that\s+many\s+cards\s+from\s+the\s+top\s+of\s+your\s+library$/i.test(sLower)) {
      effects.push({
        type: 'LOOK_TOP_LIBRARY',
        count: 'LAST_AMOUNT',
        revealAll: true,
        pickCount: 1,
        pickOptional: true,
        pickFilter: { kind: 'creature', cardTypes: ['Creature'], label: 'a creature card' },
        pickDestination: 'battlefield',
        revealPicked: false,
        restDestination: 'bottom_of_library',
      });
      continue;
    }
    if (/^put\s+any\s+number\s+of\s+([A-Z][a-z]+)\s+creature\s+cards\s+from\s+among\s+them\s+onto\s+the\s+battlefield/i.test(sLower)) {
      const subM = strippedFrag.match(/any\s+number\s+of\s+([A-Z][a-z]+)\s+creature\s+cards/i);
      const prev = effects[effects.length - 1];
      if (prev && prev.type === 'LOOK_TOP_LIBRARY' && subM) {
        prev.pickFilter = {
          kind: 'subtype',
          cardTypes: ['Creature'],
          subtypes: [subM[1]],
          label: `${subM[1]} creature cards`,
        };
        prev.pickCount = 99;
        continue;
      }
    }
    if (/^each\s+player\s+shuffles\s+their\s+hand\s+and\s+graveyard\s+into\s+their\s+library$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: 'each_player',
        includeHandAndGraveyard: true,
      });
      continue;
    }
    if (/^(?:each\s+player\s+shuffles|shuffle)\s+the\s+cards\s+from\s+(?:their|your)\s+hand\s+into\s+(?:their|your)\s+library$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: sLower.startsWith('each player') ? 'each_player' : 'controller',
        includeHand: true,
      });
      continue;
    }
    if (/^target\s+player\s+shuffles\s+their\s+graveyard\s+into\s+their\s+library$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: 'target_player',
        includeGraveyard: true,
      });
      continue;
    }
    if (/^(?:the\s+owner\s+of\s+target\s+(?:permanent|creature)|its\s+owner)\s+shuffles\s+it\s+into\s+their\s+library$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: 'target_player',
        shuffleTarget: true,
      });
      continue;
    }
    if (/^shuffle\s+(?:it|~)\s+into\s+its\s+owner's\s+library$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: 'controller',
        shuffleSelf: true,
      });
      continue;
    }
    if (/^(?:you\s+may\s+have\s+that\s+player\s+shuffle|shuffle\s+your\s+library|(?:then\s+)?each\s+player\s+who\s+searched\s+their\s+library\s+this\s+way\s+shuffles)$/i.test(sLower)) {
      effects.push({
        type: 'SHUFFLE_LIBRARY',
        scope: sLower.includes('each player')
          ? 'each_player'
          : sLower.includes('that player')
          ? 'opponent'
          : 'controller',
      });
      continue;
    }

    // Round 9: High-leverage general MTG effect clauses across all eras (1993–2026)
    // A. Combat restrictions, blocking, defender-can-attack, regeneration prevention, suspected clear
    if (/^target\s+unblocked\s+attacking\s+creature\s+becomes\s+blocked$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'becomes_blocked', scope: 'target' });
      continue;
    }
    if (/^(?:that\s+creature|up\s+to\s+one\s+target\s+creature|target\s+(?:[a-z-]+\s+)*creature)\s+blocks\s+(?:(?:~|it)\s+)?this\s+(?:turn|combat)\s+if\s+able$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'must_block', scope: 'target' });
      continue;
    }
    if (/^target\s+(?:[a-z-]+\s+)*creature\s+can't\s+block\s+~\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'cant_block', scope: 'target' });
      continue;
    }
    if (/^creatures\s+your\s+opponents\s+control\s+attack\s+this\s+turn\s+if\s+able$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'must_attack', scope: 'opponent_creatures' });
      continue;
    }
    if (/^(?:~|it)\s+can\s+attack\s+this\s+turn\s+as\s+though\s+it\s+didn't\s+have\s+defender$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'defender_can_attack', scope: 'self' });
      continue;
    }
    if (/^target\s+player\s+can't\s+cast\s+spells\s+this\s+turn,\s+and\s+creatures\s+that\s+player\s+controls\s+can't\s+attack\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'CANT_CAST_SPELLS_THIS_TURN', scope: 'opponents' });
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'cant_attack', scope: 'opponent_creatures' });
      continue;
    }
    if (/^each\s+of\s+those\s+creatures\s+can't\s+attack\s+you(?:\s+or\s+planeswalkers\s+you\s+control)?/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'cant_attack_you', scope: 'opponent_creatures' });
      continue;
    }
    if (/^target\s+creature\s+can't\s+be\s+regenerated\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'SET_COMBAT_RESTRICTION', restriction: 'cant_regenerate', scope: 'target' });
      continue;
    }
    if (/^all\s+suspected\s+creatures\s+are\s+no\s+longer\s+suspected$/i.test(sLower)) {
      effects.push({ type: 'CLEAR_SUSPECTED', all: true });
      continue;
    }

    // B. Generalized Counters (tribal, enchanted, all-other, each-player, suspended self, distribute X, move all counters)
    const addCounterExtMatch = strippedFrag.match(
      /^(?:if\s+this\s+card\s+is\s+suspended,\s+that\s+player\s+may\s+)?(?:put|distribute)\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+(?:on|among)\s+(each\s+[A-Z][a-z]+\s+you\s+control|each\s+other\s+creature|enchanted\s+creature|equipped\s+creature|this\s+card|any\s+number\s+of\s+target\s+creatures?|~)$/i
    );
    if (addCounterExtMatch) {
      const cntMap: Record<string, number> = {
        a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
        six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
      };
      const rawCnt = addCounterExtMatch[1].toLowerCase();
      const count: QuantityExpr = rawCnt === 'x' ? 'X' : cntMap[rawCnt] ?? (parseInt(rawCnt, 10) || 1);
      const cType = normalizeCounterType(addCounterExtMatch[2]);
      const tgtRaw = addCounterExtMatch[3];
      const tgtLow = tgtRaw.toLowerCase();
      const tribalSubM = tgtRaw.match(/^each\s+([A-Z][a-z]+)\s+you\s+control$/);
      effects.push({
        type: 'ADD_COUNTER',
        counterType: cType,
        count,
        subtypeFilter: tribalSubM ? normalizeSingularSubtype(tribalSubM[1]) : undefined,
        scope: tribalSubM
          ? 'own_creatures'
          : tgtLow === 'each other creature'
          ? 'all_other_creatures'
          : tgtLow === 'enchanted creature' || tgtLow === 'equipped creature'
          ? 'attached_host'
          : tgtLow.includes('target')
          ? 'target'
          : 'self',
      });
      continue;
    }
    const eachPlayerCounterMatch = strippedFrag.match(
      /^each\s+player\s+puts\s+an?\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counter\s+on\s+a\s+creature\s+they\s+control$/i
    );
    if (eachPlayerCounterMatch) {
      effects.push({
        type: 'ADD_COUNTER',
        counterType: normalizeCounterType(eachPlayerCounterMatch[1]),
        count: 1,
        scope: 'each_player_creature',
      });
      continue;
    }
    if (/^move\s+all\s+counters\s+from\s+target\s+creature\s+onto\s+another\s+target\s+creature$/i.test(sLower)) {
      effects.push({ type: 'MOVE_ALL_COUNTERS', fromScope: 'target', toScope: 'target' });
      continue;
    }

    // C. Generalized Token follow-ups, scaling tokens, and kicked token overrides
    if (/^(?:it\s+has|they\s+have)\s+(?:[a-z,\s]+?\s+and\s+)?"([^"]+)"$/i.test(strippedFrag)) {
      const prevTok = [...effects].reverse().find((e) => e.type === 'CREATE_TOKEN');
      if (prevTok && prevTok.type === 'CREATE_TOKEN') {
        const kwPart = strippedFrag.match(/^(?:it\s+has|they\s+have)\s+([a-z,\s]+?),?\s+and\s+"/i);
        if (kwPart) {
          const extraKws = kwPart[1]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
          prevTok.keywords = Array.from(new Set([...prevTok.keywords, ...extraKws]));
        }
        const quotedM = strippedFrag.match(/"([^"]+)"/);
        if (quotedM) {
          prevTok.text = prevTok.text ? `${prevTok.text}; ${quotedM[1]}` : quotedM[1];
          if (/sacrifice\s+this\s+token/i.test(quotedM[1]) && /end\s+step/i.test(quotedM[1])) {
            effects.push({ type: 'DELAYED_TRIGGER', when: 'next_end_step', action: 'sacrifice', scope: 'last_created' });
          }
        }
        continue;
      }
      effects.push({ type: 'MODIFY_CHARACTERISTICS', kind: 'grant_ability', value: strippedFrag, scope: 'target' });
      continue;
    }
    const forEachCreateTokMatch = strippedFrag.match(
      /^for\s+each\s+attacking\s+(?:non-[a-z-]+\s+)?creature,\s+create\s+an?\s+(tapped\s+and\s+attacking\s+|tapped\s+)?(\d+)\/(\d+)\s+([a-z\s]+?)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+creature\s+token(?:\s+with\s+([a-z,\s]+))?$/i
    );
    if (forEachCreateTokMatch) {
      const colors = parseColorWord(forEachCreateTokMatch[4]);
      const subtypes = forEachCreateTokMatch[5].trim().split(/\s+/);
      const kws = forEachCreateTokMatch[6]
        ? forEachCreateTokMatch[6]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : [];
      const tapStr = (forEachCreateTokMatch[1] ?? '').toLowerCase();
      effects.push({
        type: 'CREATE_TOKEN',
        count: 'ATTACKING_CREATURES',
        name: `${subtypes.join(' ')} Token`,
        power: parseInt(forEachCreateTokMatch[2], 10),
        toughness: parseInt(forEachCreateTokMatch[3], 10),
        colors,
        subtypes,
        types: ['Creature'],
        keywords: kws,
        entersTapped: tapStr.includes('tapped'),
        entersAttacking: tapStr.includes('attacking'),
      });
      continue;
    }
    const kickedTokMatch = strippedFrag.match(
      /^if\s+~\s+was\s+kicked,\s+create\s+(six|seven|eight|nine|ten|eleven|twelve|\d+)\s+of\s+those\s+tokens\s+instead$/i
    );
    if (kickedTokMatch) {
      const numMap: Record<string, number> = {
        six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
      };
      const n = numMap[kickedTokMatch[1].toLowerCase()] ?? (parseInt(kickedTokMatch[1], 10) || 6);
      const prevTok = [...effects].reverse().find((e) => e.type === 'CREATE_TOKEN');
      if (prevTok && prevTok.type === 'CREATE_TOKEN') {
        effects.push({ ...prevTok, count: n });
        continue;
      }
    }

    // D. Generalized Bounce, Exile, Untap, Tap, Sacrifice, Destroy, Transform, Reanimate, Delayed Triggers
    if (/^return\s+(?:this\s+card|it|that\s+creature)\s+to\s+its\s+owner's\s+hand(?:\s+at\s+(?:the\s+beginning\s+of\s+the\s+next\s+end\s+step|end\s+of\s+combat))?$/i.test(sLower)) {
      if (sLower.includes('end step') || sLower.includes('end of combat')) {
        effects.push({
          type: 'DELAYED_TRIGGER',
          when: sLower.includes('end of combat') ? 'end_of_combat' : 'next_end_step',
          action: 'return_to_hand',
          scope: sLower.includes('that creature') ? 'target' : 'self',
        });
      } else {
        effects.push({
          type: 'BOUNCE_TARGET',
          targetSelf: sLower.includes('this card') || sLower.startsWith('return it '),
        });
      }
      continue;
    }
    if (/^exile\s+(?:x|any\s+number\s+of)\s+target\s+creatures?(?:\s+you\s+control)?$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'target_creatures',
        count: sLower.includes('x ') ? 'X' : 99,
      });
      continue;
    }
    if (/^(?:you\s+may\s+)?exile\s+a\s+creature\s+card\s+from\s+a\s+graveyard$/i.test(sLower)) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'graveyard',
        scope: 'any_graveyard',
        cardType: 'Creature',
        count: 1,
      });
      continue;
    }
    const exileAllSubMatch = strippedFrag.match(/^exile\s+all\s+([A-Z][a-z]+s)$/i);
    if (exileAllSubMatch) {
      effects.push({
        type: 'EXILE_CARDS',
        fromZone: 'battlefield',
        scope: 'all_subtype',
        subtypeFilter: normalizeSingularSubtype(exileAllSubMatch[1]),
      });
      continue;
    }
    if (/^exile\s+all\s+other\s+cards\s+revealed\s+this\s+way$/i.test(sLower)) {
      effects.push({ type: 'EXILE_CARDS', fromZone: 'library_top', scope: 'self', count: 6 });
      continue;
    }
    if (/^untap\s+(?:two|three|four|\d+)\s+target\s+lands$/i.test(sLower)) {
      const m = sLower.match(/untap\s+(two|three|four|\d+)/i);
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'target_lands', count: parseCountWord(m?.[1], 2) });
      continue;
    }
    if (/^untap\s+those\s+(?:creatures|permanents)$/i.test(sLower)) {
      effects.push({
        type: 'UNTAP_PERMANENTS',
        scope: sLower.includes('creatures') ? 'own_creatures' : 'target_permanents',
      });
      continue;
    }
    if (/^that\s+player\s+chooses\s+a\s+permanent\s+for\s+each\s+card\s+in\s+their\s+graveyard$/i.test(sLower)) {
      effects.push({ type: 'UNTAP_PERMANENTS', scope: 'target_permanents', count: 'LAST_AMOUNT' });
      continue;
    }
    if (/^(?:you\s+may\s+)?tap\s+(two|three|four|\d+)\s+target\s+permanents$/i.test(sLower)) {
      const m = sLower.match(/tap\s+(two|three|four|\d+)/i);
      effects.push({ type: 'TAP_PERMANENTS', scope: 'target_permanents', count: parseCountWord(m?.[1], 2) });
      continue;
    }
    if (/^if\s+you\s+don't,\s+tap\s+~$/i.test(sLower)) {
      effects.push({ type: 'TAP_PERMANENTS', scope: 'self', count: 1 });
      continue;
    }
    if (/^(?:if\s+(?:you\s+can't|you\s+didn't\s+attack\s+with\s+a\s+creature\s+this\s+turn|three\s+or\s+more\s+cards\s+have\s+been\s+exiled\s+with\s+~),\s+)?sacrifice\s+(?:~|it)(?:\s+unless\s+you\s+pay\s+.+)?$/i.test(sLower)) {
      effects.push({ type: 'SACRIFICE_PERMANENT', scope: 'self', count: 1 });
      continue;
    }
    if (/^(?:if\s+a\s+player\s+does\s+either,\s+)?destroy\s+~$/i.test(sLower)) {
      effects.push({ type: 'DESTROY_TARGET', targetSelf: true });
      continue;
    }
    if (/^destroy\s+any\s+of\s+them\s+that\s+are\s+([A-Z][a-z]+s)$/i.test(strippedFrag)) {
      effects.push({ type: 'DESTROY_TARGET' });
      continue;
    }
    if (/^(?:return\s+(?:her|him|it|~)\s+to\s+the\s+battlefield\s+transformed\s+under\s+(?:her|him|his|its)\s+owner's\s+control|you\s+may\s+transform\s+~)$/i.test(sLower)) {
      effects.push({ type: 'TRANSFORM_SELF' });
      continue;
    }
    if (/^when\s+(?:target\s+creature(?:\s+other\s+than\s+~)?|the\s+creature)\s+dies\s+this\s+turn,\s+(?:return\s+that\s+card\s+to\s+the\s+battlefield\s+under\s+your\s+control|exile\s+the\s+creature)$/i.test(sLower)) {
      if (sLower.includes('exile')) {
        effects.push({ type: 'DELAYED_TRIGGER', when: 'next_end_step', action: 'exile', scope: 'target' });
      } else {
        effects.push({ type: 'RETURN_FROM_GRAVEYARD', destination: 'battlefield', count: 1 });
      }
      continue;
    }
    if (/^(?:if\s+that\s+card's\s+mana\s+value\s+[^,]+,\s+return\s+it\s+to\s+the\s+battlefield|you\s+may\s+return\s+those\s+cards\s+to\s+the\s+battlefield\s+under\s+their\s+owners'\s+control|choose\s+a\s+creature\s+card\s+in\s+an\s+opponent's\s+graveyard)$/i.test(sLower)) {
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: 'battlefield',
        count: 1,
        fromOpponent: sLower.includes("opponent's"),
      });
      continue;
    }
    if (/^(?:you\s+may\s+put\s+it\s+onto\s+the\s+battlefield|put\s+both\s+cards\s+onto\s+the\s+battlefield\s+under\s+your\s+control(?:,\s+then\s+shuffle)?|put\s+that\s+card\s+onto\s+the\s+battlefield\s+and\s+the\s+rest\s+on\s+the\s+bottom\s+of\s+your\s+library(?:\s+in\s+any\s+order)?)$/i.test(sLower)) {
      effects.push({ type: 'PLAY_OR_RETURN_EXILED', action: 'return_battlefield' });
      if (sLower.includes('shuffle')) {
        effects.push({ type: 'SHUFFLE_LIBRARY', scope: 'controller' });
      }
      continue;
    }

    // E. Library, Graveyard Shuffle, Extra Land, Reveal, Put-on-Top, Discard
    if (/^shuffle\s+(?:all|any\s+number\s+of\s+target)\s+(?:[a-z]+\s+)?cards?\s+from\s+your\s+graveyard\s+into\s+your\s+library$/i.test(sLower)) {
      effects.push({ type: 'SHUFFLE_LIBRARY', scope: 'controller', includeGraveyard: true });
      continue;
    }
    if (/^you\s+may\s+play\s+an\s+additional\s+land\s+this\s+turn$/i.test(sLower)) {
      effects.push({ type: 'EXTRA_LAND_PLAY', count: 1 });
      continue;
    }
    if (/^target\s+player\s+searches\s+their\s+library\s+for\s+a\s+basic\s+land\s+card,\s+puts\s+it\s+onto\s+the\s+battlefield\s+tapped,\s+then\s+shuffles$/i.test(sLower)) {
      effects.push({
        type: 'SEARCH_LIBRARY',
        filter: 'basic_land',
        destination: 'battlefield',
        entersTapped: true,
        targetPlayer: true,
        reveal: true,
      });
      continue;
    }
    if (/^put\s+one\s+of\s+those\s+cards\s+into\s+your\s+hand\s+and\s+the\s+rest\s+on\s+the\s+bottom\s+of\s+your\s+library(?:\s+in\s+a\s+random\s+order)?$/i.test(sLower)) {
      effects.push({
        type: 'LOOK_TOP_LIBRARY',
        count: 3,
        revealAll: false,
        pickCount: 1,
        pickOptional: false,
        pickFilter: { kind: 'any', label: 'any card' },
        pickDestination: 'hand',
        revealPicked: false,
        restDestination: 'bottom_of_library',
      });
      continue;
    }
    if (/^(?:target\s+opponent\s+may\s+choose\s+to\s+put\s+those\s+cards\s+into\s+your\s+hand|if\s+they\s+don't,\s+put\s+those\s+cards\s+into\s+your\s+graveyard)$/i.test(sLower)) {
      if (sLower.includes('hand')) {
        effects.push({ type: 'DRAW_CARDS', count: 3 });
      }
      continue;
    }
    if (/^you\s+may\s+reveal\s+the\s+top\s+card\s+of\s+your\s+library$/i.test(sLower)) {
      effects.push({ type: 'REVEAL_TOP_AND_DRAW' });
      continue;
    }
    if (/^(?:target\s+(?:player|opponent)\s+reveals\s+(?:a\s+card\s+at\s+random|a\s+number\s+of\s+cards)\s+from\s+their\s+hand(?:\s+equal\s+to\s+[^.]+)?|each\s+player\s+may\s+reveal\s+any\s+number\s+of\s+[a-z\s]+\s+cards\s+from\s+their\s+hand|reveal\s+any\s+number\s+of\s+[a-z\s]+\s+cards\s+in\s+your\s+hand)$/i.test(sLower)) {
      effects.push({
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: sLower.includes('target') ? 'target_player' : 'opponent',
        viewOnly: true,
      });
      continue;
    }
    if (/^each\s+player\s+puts\s+a\s+card\s+from\s+their\s+hand\s+on\s+top\s+of\s+their\s+library$/i.test(sLower)) {
      effects.push({ type: 'PUT_HAND_ON_TOP_LIBRARY', count: 1, scope: 'each_player' });
      continue;
    }
    if (/^(?:the\s+player\s+discards\s+that\s+card|if\s+that\s+card\s+has\s+the\s+chosen\s+name,\s+that\s+player\s+discards\s+it|discard\s+that\s+many\s+cards|you\s+choose\s+one\s+of\s+them)$/i.test(sLower)) {
      effects.push({
        type: 'DISCARD',
        count: sLower.includes('that many') ? 'LAST_AMOUNT' : 1,
        scope: sLower.includes('that player') || sLower.includes('the player') ? 'opponent' : 'controller',
      });
      continue;
    }
    if (/^that\s+player\s+draws\s+an\s+additional\s+card\s+for\s+each\s+[a-z]+\s+counter\s+on\s+~$/i.test(sLower)) {
      effects.push({ type: 'DRAW_CARDS', count: 'SELF_COUNTERS', scope: 'target_player' });
      continue;
    }

    // F. Dynamic Life Loss/Gain, Dynamic Damage, Damage Prevention/Unpreventable
    if (/^target\s+opponent\s+loses\s+life\s+equal\s+to\s+~'s\s+power$/i.test(sLower)) {
      effects.push({ type: 'LOSE_LIFE', amount: 'SELF_POWER', scope: 'target_player' });
      continue;
    }
    if (/^you\s+lose\s+all\s+but\s+1\s+life$/i.test(sLower)) {
      effects.push({ type: 'LOSE_LIFE', amount: 'ALL_BUT_ONE_LIFE', scope: 'controller' });
      continue;
    }
    if (/^you\s+gain\s+life\s+equal\s+to\s+the\s+(?:sacrificed\s+creature's\s+toughness|life\s+you\s+lost\s+when\s+it\s+entered)$/i.test(sLower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: sLower.includes('toughness') ? 'SACRIFICED_TOUGHNESS' : 'LAST_AMOUNT',
        recipient: 'controller',
      });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+each\s+player\s+equal\s+to\s+half\s+that\s+player's\s+life\s+total,\s+rounded\s+down$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'HALF_EACH_PLAYER_LIFE_DOWN', scope: 'each_opponent' });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+each\s+player\s+equal\s+to\s+twice\s+the\s+number\s+of\s+nonbasic\s+lands\s+that\s+player\s+controls$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'TARGET_PLAYER_NONBASIC_LANDS_X2', scope: 'each_opponent' });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+any\s+target\s+equal\s+to\s+the\s+number\s+of\s+permanents\s+you\s+control\s+of\s+the\s+chosen\s+type$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'OWN_CHOSEN_TYPE', scope: 'target' });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+that\s+player\s+equal\s+to\s+the\s+number\s+of\s+artifacts\s+they\s+control$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'TARGET_PLAYER_ARTIFACTS', scope: 'each_opponent' });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+target\s+creature\s+equal\s+to\s+the\s+number\s+of\s+mountains\s+you\s+control$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'OWN_MOUNTAINS', scope: 'target' });
      continue;
    }
    if (/^~\s+deals\s+damage\s+to\s+the\s+player\s+equal\s+to\s+the\s+number\s+of\s+cards\s+they\s+drew\s+this\s+way$/i.test(sLower)) {
      effects.push({ type: 'DEAL_DAMAGE', amount: 'SELF_COUNTERS', scope: 'each_opponent' });
      continue;
    }
    if (/^(?:if\s+~\s+would\s+deal\s+damage\s+to\s+a\s+creature,\s+that\s+damage\s+can't\s+be\s+prevented|damage\s+that\s+would\s+be\s+dealt\s+to\s+that\s+creature\s+this\s+turn\s+can't\s+be\s+prevented)/i.test(sLower)) {
      effects.push({ type: 'DAMAGE_CANT_BE_PREVENTED' });
      continue;
    }
    if (/^(?:the\s+next\s+time\s+(?:target\s+creature\s+would\s+deal\s+damage|damage\s+would\s+be\s+dealt\s+to\s+~(?:\s+and\/or\s+you)?)\s+this\s+turn,\s+(?:prevent\s+that\s+damage|that\s+damage\s+is\s+dealt\s+to\s+any\s+target\s+instead)|prevent\s+x\s+of\s+that\s+damage)/i.test(sLower)) {
      effects.push({
        type: 'PREVENT_DAMAGE',
        scope: sLower.includes('target creature') ? 'target' : 'self',
        redirectTo: sLower.includes('any target instead') ? 'target' : undefined,
      });
      continue;
    }

    // G. Control, Exchange, Animate, Set Base P/T, Copy, Color/Type Change, Attach, Cast-from-Zone, Redirect, Ring, Venture, Mana Bonus, Roll Die, Repeat X, Optional Pay
    if (/^each\s+player\s+gains\s+control\s+of\s+all\s+creatures\s+they\s+own$/i.test(sLower)) {
      effects.push({ type: 'GAIN_CONTROL_TARGET', untilEndOfTurn: false, scope: 'all_owners' });
      continue;
    }
    if (/^(?:choose\s+(?:any\s+number|the\s+same\s+number)\s+of\s+creatures\s+(?:another\s+)?target\s+player\s+controls|those\s+players\s+exchange\s+control\s+of\s+those\s+creatures)$/i.test(sLower)) {
      if (sLower.includes('exchange control')) {
        effects.push({ type: 'GAIN_CONTROL_TARGET', untilEndOfTurn: false, exchange: true });
      }
      continue;
    }
    const animateTargetPlayerLandsMatch = strippedFrag.match(
      /^all\s+lands\s+target\s+player\s+controls\s+become\s+(\d+)\/(\d+)\s+creatures\s+until\s+end\s+of\s+turn$/i
    );
    if (animateTargetPlayerLandsMatch) {
      effects.push({
        type: 'ANIMATE_PERMANENT',
        power: parseInt(animateTargetPlayerLandsMatch[1], 10),
        toughness: parseInt(animateTargetPlayerLandsMatch[2], 10),
        stillLand: true,
        scope: 'target_player_lands',
      });
      continue;
    }
    const basePowerMatch = strippedFrag.match(
      /^target\s+creature(?:\s+with\s+[a-z]+)?\s+has\s+base\s+power\s+(\d+)\s+until\s+end\s+of\s+turn$/i
    );
    if (basePowerMatch) {
      effects.push({
        type: 'SET_BASE_PT',
        power: parseInt(basePowerMatch[1], 10),
        scope: 'target',
      });
      continue;
    }
    if (/^~'s\s+base\s+toughness\s+becomes\s+equal\s+to\s+1\s+plus\s+the\s+number\s+of\s+creature\s+cards\s+in\s+your\s+graveyard$/i.test(sLower)) {
      effects.push({
        type: 'SET_BASE_PT',
        toughness: 'OWN_GY_CREATURES_PLUS_ONE',
        scope: 'self',
      });
      continue;
    }
    if (/^~\s+becomes\s+a\s+copy\s+of\s+target\s+([a-z]+)(?:,\s+except\s+.+)?$/i.test(sLower)) {
      const m = sLower.match(/copy\s+of\s+target\s+([a-z]+)/i);
      effects.push({ type: 'BECOME_COPY', targetType: m?.[1] });
      continue;
    }
    if (/^any\s+number\s+of\s+target\s+creatures\s+become\s+the\s+color\s+of\s+your\s+choice\s+until\s+end\s+of\s+turn$/i.test(sLower)) {
      effects.push({ type: 'MODIFY_CHARACTERISTICS', kind: 'set_color', scope: 'target' });
      continue;
    }
    const blackAndSubMatch = strippedFrag.match(
      /^that\s+creature\s+is\s+(white|blue|black|red|green)\s+and\s+is\s+an?\s+([A-Z][a-z]+)\s+in\s+addition\s+to\s+its\s+other\s+creature\s+types$/i
    );
    if (blackAndSubMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'add_subtype',
        value: blackAndSubMatch[2],
        scope: 'target',
      });
      continue;
    }
    if (/^you\s+may\s+attach\s+(?:to\s+it\s+any\s+number\s+of\s+auras\s+on\s+the\s+battlefield|that\s+equipment\s+to\s+target\s+creature\s+you\s+control)$/i.test(sLower)) {
      effects.push({
        type: 'ATTACH_PERMANENT',
        kind: sLower.includes('aura') ? 'aura' : 'equipment',
      });
      continue;
    }
    if (/^(?:you\s+may\s+cast\s+(?:target\s+instant\s+or\s+sorcery\s+card\s+from\s+your\s+graveyard|red\s+spells\s+from\s+among\s+them)\s+this\s+turn|if\s+that\s+spell\s+would\s+be\s+put\s+into\s+your\s+graveyard,\s+exile\s+it\s+instead)$/i.test(sLower)) {
      effects.push({
        type: 'ALLOW_CAST_FROM_ZONE',
        zone: sLower.includes('graveyard') ? 'graveyard' : 'exile',
        colorFilter: sLower.includes('red ') ? 'R' : undefined,
        exileInstead: sLower.includes('exile it instead'),
      });
      continue;
    }
    if (/^you\s+may\s+choose\s+new\s+targets\s+for\s+it$/i.test(sLower)) {
      effects.push({ type: 'CHANGE_TARGETS' });
      continue;
    }
    if (/^if\s+no\s+mana\s+was\s+spent\s+to\s+cast\s+it,\s+counter\s+that\s+spell$/i.test(sLower)) {
      effects.push({ type: 'COUNTER_TARGET_SPELL' });
      continue;
    }
    if (/^the\s+ring\s+tempts\s+you$/i.test(sLower)) {
      effects.push({ type: 'THE_RING_TEMPTS_YOU' });
      continue;
    }
    if (/^(?:that\s+player\s+takes\s+(?:the\s+initiative|~)|venture\s+into\s+(?:the\s+dungeon|undercity|~))$/i.test(sLower)) {
      effects.push({
        type: 'VENTURE_INTO_DUNGEON',
        takeInitiative: sLower.includes('takes'),
      });
      continue;
    }
    if (/^until\s+end\s+of\s+turn,\s+whenever\s+a\s+player\s+taps\s+an?\s+(plains|island|swamp|mountain|forest)\s+for\s+mana,\s+that\s+player\s+adds\s+an\s+additional\s+\{([WUBRG])\}$/i.test(sLower)) {
      const m = strippedFrag.match(/an?\s+(plains|island|swamp|mountain|forest).*\{([WUBRG])\}/i);
      effects.push({
        type: 'BONUS_MANA_ON_TAP_LAND',
        landSubtype: m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() : 'Island',
        color: (m?.[2]?.toUpperCase() as ManaColor) ?? 'U',
      });
      continue;
    }
    if (/^its\s+controller\s+adds\s+one\s+mana\s+of\s+any\s+type\s+that\s+land\s+produced$/i.test(sLower)) {
      effects.push({ type: 'ADD_MANA', options: [['W'], ['U'], ['B'], ['R'], ['G']], anyOneColor: true });
      continue;
    }
    if (/^until\s+end\s+of\s+(?:combat|turn),\s+you\s+don't\s+lose\s+this\s+mana\s+as\s+steps(?:\s+and\s+phases)?\s+end$/i.test(sLower)) {
      effects.push({ type: 'PRESERVE_MANA_THIS_TURN' });
      continue;
    }
    if (/^roll\s+a\s+d(\d+)(?:\s+and\s+subtract\s+the\s+number\s+of\s+cards\s+in\s+your\s+hand)?$/i.test(sLower)) {
      const m = sLower.match(/d(\d+)/i);
      effects.push({ type: 'ROLL_DIE', sides: parseInt(m?.[1] ?? '20', 10) });
      continue;
    }
    if (/^if\s+the\s+result\s+is\s+0\s+or\s+less,\s+discard\s+your\s+hand$/i.test(sLower)) {
      effects.push({ type: 'DISCARD', count: 'ALL_HAND', scope: 'controller' });
      continue;
    }
    if (/^repeat\s+the\s+following\s+process\s+x\s+times$/i.test(sLower)) {
      effects.push({ type: 'REPEAT_X_TIMES' });
      continue;
    }
    if (/^(?:you\s+may\s+pay\s+x\s+life(?:,\s+where\s+.+)?|you\s+may\s+pay\s+\{[^}]+\}\s+for\s+each\s+[^.]+|(?:for\s+each\s+[^,]+,\s+)?(?:its\s+controller|that\s+player)\s+may\s+pay\s+(?:\{[^}]+\}|any\s+amount\s+of\s+mana))$/i.test(sLower)) {
      const manaM = strippedFrag.match(/(\{[^}]+\})/);
      effects.push({
        type: 'OPTIONAL_PAY_COST',
        manaCost: manaM?.[1],
        payLife: sLower.includes('pay x life') ? 1 : undefined,
        who: sLower.includes('you may pay') ? 'controller' : 'opponent',
      });
      continue;
    }
    if (/^(?:x\s+is\s+the\s+number\s+of\s+.+\s+as\s+you\s+cast\s+~|you\s+get\s+\{tk\}|you\s+may\s+put\s+a\s+sticker\s+on\s+.+)$/i.test(sLower)) {
      if (sLower.includes('{tk}')) {
        effects.push({ type: 'ADD_COUNTER', counterType: 'ticket', count: 1, scope: 'player_self' });
      }
      continue;
    }

    // Modifier/meta follow-up clauses attached to prior atoms
    if (/^creatures\s+destroyed\s+this\s+way\s+can't\s+be\s+regenerated$/i.test(sLower)) {
      for (let i = effects.length - 1; i >= 0; i--) {
        const prev = effects[i];
        if (prev.type === 'DESTROY_ALL' || prev.type === 'DESTROY_TARGET') {
          prev.cantRegenerate = true;
          break;
        }
      }
      continue;
    }
    const untilEotGainQuotedMatch = strippedFrag.match(/^until\s+end\s+of\s+turn,\s+~\s+gains\s+"([^"]+)"$/i);
    if (untilEotGainQuotedMatch) {
      effects.push({
        type: 'MODIFY_CHARACTERISTICS',
        kind: 'grant_ability',
        value: untilEotGainQuotedMatch[1],
        scope: 'self',
      });
      continue;
    }
    if (
      /^(?:you\s+choose\s+a\s+card\s+from\s+it|exile\s+the\s+pile\s+of\s+an\s+opponent's\s+choice|target\s+opponent\s+chooses\s+(?:two|one|three)\s+of\s+those\s+cards|put\s+the\s+chosen\s+cards\s+into\s+your\s+graveyard\s+and\s+the\s+rest\s+into\s+your\s+hand|if\s+it's\s+a\s+creature\s+card\s+of\s+the\s+chosen\s+type,\s+you\s+may\s+reveal\s+it|otherwise,\s+reveal\s+the\s+aura\s+card|if\s+a\s+spell\s+cast\s+this\s+way\s+would\s+be\s+put\s+into\s+a\s+graveyard,\s+exile\s+it\s+instead|if\s+they\s+do,\s+spells\s+they\s+cast\s+this\s+turn\s+cost\s+\{[^}]+\}\s+more\s+to\s+cast|each\s+opponent)$/i.test(
        sLower
      )
    ) {
      if (sLower === 'you choose a card from it') {
        const prev = effects[effects.length - 1];
        if (prev && prev.type === 'REVEAL_HAND_AND_DISCARD') {
          prev.viewOnly = false;
        }
      }
      continue;
    }

    // Skip non-effect timing/spend/flash-alt-cost restrictions ("Do this only once each turn", "Activate only once each turn", "Spend only black and/or red mana on X", "You may cast ~ as though it had flash if you pay {2} more to cast it")
    if (
      /^(?:do\s+this|activate)\s+only\s+/i.test(sLower) ||
      /^spend\s+only\s+[a-z/\s]+\s+mana\s+on\s+x$/i.test(sLower) ||
      /^you\s+may\s+cast\s+~\s+as\s+though\s+it\s+had\s+flash\s+if\s+you\s+pay\s+/i.test(sLower)
    ) {
      continue;
    }

    const compositional = parseCompositionalMtgClause(strippedFrag, sLower, effects);
    if (compositional !== null) {
      effects.push(...compositional);
      continue;
    }

    effects.push({ type: 'MANUAL_NOTE', text: frag });
  }

  return effects;
}

function inferDynamicQuantity(text: string, fallback: QuantityExpr = 1): QuantityExpr {
  const lower = text.toLowerCase();
  if (/equal\s+to\s+the\s+number\s+of\s+creatures\s+(?:you|they)\s+control/i.test(lower)) return 'OWN_CREATURES';
  if (/equal\s+to\s+the\s+number\s+of\s+vampires\s+you\s+control/i.test(lower)) return 'OWN_VAMPIRES';
  if (/equal\s+to\s+the\s+number\s+of\s+islands\s+(?:an\s+opponent|target\s+opponent)\s+controls/i.test(lower)) return 'OPP_ISLANDS';
  if (/half\s+(?:your|their)\s+starting\s+life\s+total/i.test(lower)) return 'HALF_STARTING_LIFE_UP';
  if (/damage\s+(?:dealt\s+to\s+you|you(?:'ve|\s+have)\s+(?:been\s+dealt|taken))\s+this\s+turn/i.test(lower)) return 'DAMAGE_TAKEN_THIS_TURN';
  if (/equal\s+to\s+(?:~'s|this\s+creature's|its)\s+power/i.test(lower)) return 'SELF_POWER';
  if (/equal\s+to\s+(?:~'s|this\s+creature's|its)\s+toughness/i.test(lower)) return 'TARGET_TOUGHNESS';
  if (/equal\s+to\s+that\s+creature's\s+power/i.test(lower)) return 'TARGET_POWER';
  if (/equal\s+to\s+its\s+mana\s+value/i.test(lower)) return 'TARGET_MANA_VALUE';
  if (/equal\s+to\s+the\s+number\s+of\s+cards\s+in\s+your\s+hand/i.test(lower)) return 'OWN_HAND_SIZE';
  if (/equal\s+to\s+the\s+number\s+of\s+cards\s+in\s+your\s+graveyard/i.test(lower)) return 'OWN_GY_CREATURES_PLUS_ONE';
  if (/equal\s+to\s+the\s+number\s+of\s+lands\s+you\s+control/i.test(lower)) return { countControlledType: 'Land' };
  if (/equal\s+to\s+the\s+number\s+of\s+artifacts\s+you\s+control/i.test(lower)) return { countControlledType: 'Artifact' };
  if (/equal\s+to\s+the\s+number\s+of\s+enchantments\s+you\s+control/i.test(lower)) return { countControlledType: 'Enchantment' };
  if (/equal\s+to\s+the\s+number\s+of\s+attacking\s+creatures/i.test(lower)) return 'ATTACKING_CREATURES';
  if (/equal\s+to\s+the\s+number\s+of\s+(?:[a-z+-/]+\s+)?counters\s+on\s+~/i.test(lower)) return 'SELF_COUNTERS';
  if (/for\s+each\s+(?:[a-z+-/]+\s+)?counter\s+on\s+~/i.test(lower)) return 'SELF_COUNTERS';
  if (/for\s+each\s+creature\s+you\s+control/i.test(lower)) return 'OWN_CREATURES';
  if (/for\s+each\s+vampire\s+you\s+control/i.test(lower)) return 'OWN_VAMPIRES';
  if (/for\s+each\s+island\s+(?:an\s+opponent|target\s+opponent)\s+controls/i.test(lower)) return 'OPP_ISLANDS';
  if (/for\s+each\s+land\s+you\s+control/i.test(lower)) return { countControlledType: 'Land' };
  if (/for\s+each\s+card\s+in\s+your\s+hand/i.test(lower)) return 'OWN_HAND_SIZE';
  if (/\bthat\s+(?:many|much)\b/i.test(lower)) return 'LAST_AMOUNT';
  // Strip filter/qualifier numbers (e.g. "with mana value 7 or greater", "power 4 or less", "+2/+2", "1/1")
  // so thresholds and P/T values are never misread as effect/card counts.
  const cleanedForCount = lower
    .replace(
      /\b(?:with\s+)?(?:mana\s+value|converted\s+mana\s+cost|power|toughness)\s+(?:of\s+)?(?:\d+|x|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+or\s+(?:greater|more|less|fewer))?/gi,
      ' '
    )
    .replace(/[+-]?\d+\/[+-]?\d+/g, ' ');
  const numM = cleanedForCount.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|x)\b/);
  if (numM) {
    if (numM[1] === 'x') return 'X';
    return parseQuantityExpr(numM[1], typeof fallback === 'number' ? fallback : 1);
  }
  return fallback;
}

function parseHandExileFilter(objPhrase: string): HandExileFilter | undefined {
  const lower = objPhrase.toLowerCase();
  const filter: HandExileFilter = {};
  const parts: string[] = [];

  if (/\bcolorless\b/.test(lower)) {
    filter.colorless = true;
    parts.push('colorless');
  }

  const colorMap: Array<[RegExp, ManaColor, string]> = [
    [/\bwhite\b/, 'W', 'white'],
    [/\bblue\b/, 'U', 'blue'],
    [/\bblack\b/, 'B', 'black'],
    [/\bred\b/, 'R', 'red'],
    [/\bgreen\b/, 'G', 'green'],
  ];
  const matchedColors: ManaColor[] = [];
  const colorLabels: string[] = [];
  for (const [re, code, name] of colorMap) {
    if (re.test(lower)) {
      matchedColors.push(code);
      colorLabels.push(name);
    }
  }
  if (matchedColors.length > 0 && !filter.colorless) {
    filter.colors = matchedColors;
    parts.push(colorLabels.join(' or '));
  }

  const excludeTypes: string[] = [];
  const excludeMap: Array<[RegExp, string, string]> = [
    [/\bnonartifact\b/, 'Artifact', 'nonartifact'],
    [/\bnonland\b/, 'Land', 'nonland'],
    [/\bnoncreature\b/, 'Creature', 'noncreature'],
    [/\bnonenchantment\b/, 'Enchantment', 'nonenchantment'],
  ];
  for (const [re, t, lbl] of excludeMap) {
    if (re.test(lower)) {
      excludeTypes.push(t);
      parts.push(lbl);
    }
  }
  if (excludeTypes.length > 0) filter.excludeTypes = excludeTypes;

  const includeTypes: string[] = [];
  const typeMap: Array<[RegExp, string]> = [
    [/\bcreature\b/, 'Creature'],
    [/\binstant\b/, 'Instant'],
    [/\bsorcery\b/, 'Sorcery'],
    [/\bartifact\b/, 'Artifact'],
    [/\benchantment\b/, 'Enchantment'],
    [/\bland\b/, 'Land'],
    [/\bplaneswalker\b/, 'Planeswalker'],
  ];
  for (const [re, t] of typeMap) {
    if (re.test(lower)) includeTypes.push(t);
  }
  if (includeTypes.length > 0) {
    filter.cardTypes = includeTypes;
    parts.push(includeTypes.map((t) => t.toLowerCase()).join(' or '));
  }

  const mvGte = lower.match(/(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+(?:greater|more)/);
  if (mvGte) filter.minManaValue = parseInt(mvGte[1], 10);
  const mvLte = lower.match(/(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+(?:less|fewer)/);
  if (mvLte) filter.maxManaValue = parseInt(mvLte[1], 10);
  const mvExact =
    !mvGte && !mvLte
      ? lower.match(/(?:mana\s+value|converted\s+mana\s+cost)\s+(?:of\s+)?(\d+)/)
      : null;
  if (mvExact) {
    const val = parseInt(mvExact[1], 10);
    filter.minManaValue = val;
    filter.maxManaValue = val;
  }

  const hasConstraint =
    filter.colorless ||
    (filter.colors && filter.colors.length > 0) ||
    (filter.cardTypes && filter.cardTypes.length > 0) ||
    (filter.excludeTypes && filter.excludeTypes.length > 0) ||
    filter.minManaValue !== undefined ||
    filter.maxManaValue !== undefined;

  if (!hasConstraint) return undefined;

  let label = parts.length > 0 ? `${parts.join(' ')} card` : 'card';
  if (
    filter.minManaValue !== undefined &&
    filter.maxManaValue !== undefined &&
    filter.minManaValue === filter.maxManaValue
  ) {
    label += ` with mana value ${filter.minManaValue}`;
  } else {
    if (filter.minManaValue !== undefined) {
      label += ` with mana value ${filter.minManaValue} or greater`;
    }
    if (filter.maxManaValue !== undefined) {
      label += ` with mana value ${filter.maxManaValue} or less`;
    }
  }
  filter.label = label;
  return filter;
}

function extractKeywordsFromText(raw: string): string[] {
  const lower = raw.toLowerCase();
  const found: string[] = [];
  const multiWordKws = [
    'first strike',
    'double strike',
    'shadow',
    'fear',
    'intimidate',
    'horsemanship',
    'landwalk',
    'islandwalk',
    'swampwalk',
    'forestwalk',
    'mountainwalk',
    'plainswalk',
    'flanking',
    'banding',
    'sunburst',
    'prowess',
    'infect',
    'wither',
    'toxic',
    'battle cry',
    'exalted',
    'undying',
    'persist',
    'flying',
    'trample',
    'haste',
    'vigilance',
    'lifelink',
    'deathtouch',
    'menace',
    'reach',
    'hexproof',
    'indestructible',
    'shroud',
    'defender',
    'flash',
    'skulk',
    'ward',
    'riot',
    'afflict',
    'ingest',
    'phasing',
    'myriad',
    'melee',
    'cascade',
    'convoke',
    'delve',
    'storm',
    'rebound',
    'split second',
  ];
  for (const kw of multiWordKws) {
    if (new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'i').test(lower)) {
      const cap = kw
        .split(' ')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      if (!found.includes(cap)) found.push(cap);
    }
  }
  return found;
}

/**
 * General-purpose compositional MTG clause grammar fallback.
 * Runs ONLY after all exact matchers in parseEffectClauses fail, mapping
 * unseen phrasings/modifiers of standard MTG rules actions into executable EffectAtoms.
 */
function parseCompositionalMtgClause(
  frag: string,
  sLower: string,
  priorEffects: EffectAtom[]
): EffectAtom[] | null {
  const cleaned = frag.trim().replace(/\.$/, '');
  if (!cleaned) return [];

  // 0. Pure timing / mana-spend / meta-rider sentences (no standalone game action)
  if (
    /^(?:activate|cast\s+~|play\s+~|do\s+this)\s+only\b/i.test(sLower) ||
    /^only\s+.+\s+may\s+activate\s+this\s+ability\b/i.test(sLower) ||
    /^(?:mana\s+of\s+any\s+(?:type|color)|you\s+may\s+spend\s+mana\s+as\s+though|spend\s+this\s+mana\s+only)/i.test(sLower) ||
    /^(?:this\s+change\s+in\s+ownership\s+is\s+permanent|this\s+effect\s+lasts\s+indefinitely|the\s+creature\s+is\s+still\s+a\s+land|it's\s+still\s+a\s+land|they're\s+still\s+lands|if\s+it's\s+a\s+land,\s+it's\s+still\s+a\s+land)/i.test(sLower) ||
    /^(?:the\s+(?:flashback|escape|encore|unearth|cycling|madness)\s+cost\s+is\s+equal\s+to|then\s+look\s+at\s+the\s+exiled\s+cards|if\s+it\s+shares\s+a\s+creature\s+type\s+with\s+~,\s+you\s+may\s+reveal\s+it|remove\s+this\s+card\s+from\s+your\s+deck\s+before\s+playing)/i.test(sLower) ||
    /^(?:you\s+may\s+choose\s+not\s+to\s+untap|for\s+as\s+long\s+as\s+~\s+remains\s+tapped|only\s+one\s+creature\s+can|each\s+player\s+who\s+does\s+so|if\s+no\s+[^,]+\s+is\s+chosen)/i.test(sLower) ||
    /^choose\s+(?:one|two|three)\s*(?:or\s+(?:more|both))?\s*—?$/i.test(sLower)
  ) {
    return [];
  }

  // 1. Delayed triggers ("At the beginning of the next end step, ...", "At end of combat, ...", "When ~ / the creature leaves the battlefield ...")
  const delayedWhenMatch = sLower.match(
    /\b(?:at\s+the\s+beginning\s+of\s+(?:the|your|each|that\s+player's)\s+next?\s+(end\s+step|upkeep|main\s+phase)|at\s+end\s+of\s+combat|when\s+(?:~|it|that\s+creature|the\s+creature|the\s+targeted\s+creature)\s+leaves\s+the\s+battlefield(?:\s+this\s+turn)?)\b/i
  );
  if (delayedWhenMatch) {
    const rawWhen = (delayedWhenMatch[1] ?? '').toLowerCase();
    const when: 'next_end_step' | 'next_upkeep' | 'next_main_phase' | 'end_of_combat' =
      rawWhen.includes('upkeep')
        ? 'next_upkeep'
        : rawWhen.includes('main')
        ? 'next_main_phase'
        : /at\s+end\s+of\s+combat/i.test(sLower)
        ? 'end_of_combat'
        : 'next_end_step';
    const scope: 'self' | 'target' | 'last_created' | 'opponent' =
      /\bsacrifice\s+~|\bexile\s+~|\bdestroy\s+~|\breturn\s+~/i.test(sLower)
        ? 'self'
        : /\bopponent/i.test(sLower)
        ? 'opponent'
        : priorEffects.some((e) => e.type === 'CREATE_TOKEN' || e.type === 'CREATE_TOKEN_COPY')
        ? 'last_created'
        : 'target';
    if (/\bsacrifice\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'sacrifice', scope }];
    }
    if (/\bdestroy\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'destroy', scope }];
    }
    if (/\bexile\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'exile', scope }];
    }
    if (/\breturn\b.*\bhand\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'return_to_hand', scope }];
    }
    if (/\breturn\b.*\bbattlefield\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'return_from_exile', scope }];
    }
    if (/\bdraw\b/i.test(sLower)) {
      return [{ type: 'DELAYED_TRIGGER', when, action: 'draw_cards', count: 1, scope }];
    }
  }

  // 2. Create Token (any phrasing, P/T, hyphenated subtypes, artifact/enchantment creature, tapped/attacking)
  if (/\bcreates?\b.*\btokens?\b/i.test(sLower)) {
    if (/\btoken\s+that's\s+a\s+copy\s+of\b/i.test(sLower)) {
      return [
        {
          type: 'CREATE_TOKEN_COPY',
          count: inferDynamicQuantity(sLower, 1),
          scope: /\bcopy\s+of\s+~\b/i.test(sLower) ? 'self' : 'target',
          grantHaste: /\bhaste\b/i.test(sLower),
          sacrificeAtEndStep: /\bsacrifice\b.*\bend\s+step\b/i.test(sLower),
        },
      ];
    }
    if (/\btreasure\s+tokens?\b/i.test(sLower)) {
      const cnt = inferDynamicQuantity(sLower, 1);
      return [
        {
          type: 'CREATE_TOKEN',
          count: cnt,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          subtypes: ['Treasure'],
          types: ['Artifact'],
          keywords: [],
          text: '{T}, Sacrifice this artifact: Add one mana of any color.',
          entersTapped: /\btapped\b/i.test(sLower),
        },
      ];
    }
    if (/\bclue\s+tokens?\b/i.test(sLower)) {
      return [{ type: 'INVESTIGATE', count: typeof inferDynamicQuantity(sLower, 1) === 'number' ? (inferDynamicQuantity(sLower, 1) as number) : 1 }];
    }
    if (/\bfood\s+tokens?\b/i.test(sLower)) {
      return [{ type: 'CREATE_FOOD', count: typeof inferDynamicQuantity(sLower, 1) === 'number' ? (inferDynamicQuantity(sLower, 1) as number) : 1 }];
    }
    if (/\bblood\s+tokens?\b/i.test(sLower)) {
      return [{ type: 'CREATE_BLOOD', count: typeof inferDynamicQuantity(sLower, 1) === 'number' ? (inferDynamicQuantity(sLower, 1) as number) : 1 }];
    }
    const ptM = cleaned.match(/(\d+|X|\*)\/(\d+|X|\*)/);
    const power: number | QuantityExpr = ptM ? (ptM[1] === 'X' || ptM[1] === '*' ? 'X' : parseInt(ptM[1], 10)) : 1;
    const toughness: number | QuantityExpr = ptM ? (ptM[2] === 'X' || ptM[2] === '*' ? 'X' : parseInt(ptM[2], 10)) : 1;
    const colors = parseColorWord(sLower);
    const types: string[] = [];
    if (/\bartifact\b/i.test(sLower)) types.push('Artifact');
    if (/\benchantment\b/i.test(sLower)) types.push('Enchantment');
    if (/\bcreature\b/i.test(sLower) || ptM) types.push('Creature');
    if (types.length === 0) types.push('Artifact');
    // Extract capitalized subtype words between create... and token
    const subChunkMatch = cleaned.match(/creates?\s+(.+?)\s+tokens?/i);
    const subChunk = subChunkMatch ? subChunkMatch[1] : cleaned;
    const subtypes: string[] = [];
    const STOP_CAPS = new Set([
      'A', 'An', 'X', 'Create', 'Creates', 'That', 'Tapped', 'Attacking', 'Colorless',
      'White', 'Blue', 'Black', 'Red', 'Green', 'Artifact', 'Enchantment', 'Creature', 'Legendary',
    ]);
    for (const m of subChunk.matchAll(/\b([A-Z][a-z]+(?:-[A-Z][a-z]+)?)\b/g)) {
      if (!STOP_CAPS.has(m[1]) && !subtypes.includes(m[1])) {
        subtypes.push(m[1]);
      }
    }
    const name = subtypes.length > 0 ? subtypes.join(' ') : 'Token';
    const countMatch = sLower.match(/creates?\s+(x|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+|that\s+many)\b/i);
    const count: QuantityExpr = countMatch
      ? countMatch[1] === 'that many'
        ? 'LAST_AMOUNT'
        : parseQuantityExpr(countMatch[1], 1)
      : inferDynamicQuantity(sLower, 1);
    const keywords = extractKeywordsFromText(sLower);
    const recipient = /\b(?:its\s+controller|that\s+player|target\s+opponent|an\s+opponent)\s+creates?\b/i.test(sLower)
      ? ('target_controller' as const)
      : ('controller' as const);
    return [
      {
        type: 'CREATE_TOKEN',
        count,
        name,
        power,
        toughness,
        colors,
        subtypes,
        types,
        keywords,
        recipient,
        entersTapped: /\btapped\b/i.test(sLower),
        entersAttacking: /\battacking\b/i.test(sLower),
      },
    ];
  }

  // 3. Pump P/T (+X/+Y, -X/-Y, +N/+M) & Grant Keywords
  const ptPumpMatch = sLower.match(/([+-](?:\d+|x))\/([+-](?:\d+|x))/i);
  if (ptPumpMatch && /\bgets?\b/i.test(sLower)) {
    const parseDelta = (tok: string): QuantityExpr => {
      if (tok === '+x' || tok === 'x') return 'X';
      if (tok === '-x') return 'NEG_X';
      return parseInt(tok, 10);
    };
    const power = parseDelta(ptPumpMatch[1].toLowerCase());
    const toughness = parseDelta(ptPumpMatch[2].toLowerCase());
    const kws = extractKeywordsFromText(sLower);
    let scope:
      | 'target'
      | 'self'
      | 'own_creatures'
      | 'other_own_creatures'
      | 'own_creature_tokens'
      | 'attacking_creatures'
      | 'blocking_creatures'
      | 'all_creatures'
      | 'opponent_creatures' = 'target';
    if (/\btarget\b/i.test(sLower)) scope = 'target';
    else if (/^(?:until\s+[^,]+,\s+)?(?:~|it|this\s+creature)\b/i.test(sLower)) scope = 'self';
    else if (/\battacking\s+creatures?\b/i.test(sLower)) scope = 'attacking_creatures';
    else if (/\bblocking\s+creatures?\b/i.test(sLower)) scope = 'blocking_creatures';
    else if (/\bcreature\s+tokens?\s+you\s+control\b/i.test(sLower)) scope = 'own_creature_tokens';
    else if (/\bother\s+(?:[a-z]+\s+)?creatures?\s+you\s+control\b/i.test(sLower)) scope = 'other_own_creatures';
    else if (/\bcreatures?\s+you\s+control\b|\beach\s+creature\s+you\s+control\b/i.test(sLower)) scope = 'own_creatures';
    else if (/\bcreatures?\s+(?:you\s+don't\s+control|your\s+opponents?\s+control|target\s+(?:player|opponent)\s+controls?)\b/i.test(sLower)) scope = 'opponent_creatures';
    else if (/\ball\s+creatures\b|\beach\s+creature\b/i.test(sLower)) scope = 'all_creatures';
    else if (/\b(?:that|those)\s+creatures?\b/i.test(sLower)) scope = 'target';
    else scope = 'self';

    return [
      {
        type: 'PUMP_PT',
        power,
        toughness,
        ...(kws.length > 0 ? { keywords: kws } : {}),
        ...(sLower.includes('remains tapped') ? { untilUntapped: true } : {}),
        scope,
      },
    ];
  }

  // 4. Counters (Double, Move, Remove, Put/Distribute/Get counters)
  if (/\bcounters?\b/i.test(sLower)) {
    if (/\bdouble\s+the\s+number\s+of\b/i.test(sLower)) {
      return [
        {
          type: 'DOUBLE_STAT',
          what: 'plus_counters',
          scope: /\btarget\b/i.test(sLower) ? 'target' : 'self',
        },
      ];
    }
    if (/\bmove\b/i.test(sLower)) {
      const fromScope = /\bfrom\s+(?:~|it|this\s+)/i.test(sLower) ? 'self' : 'target';
      if (/\ball\b/i.test(sLower)) {
        return [{ type: 'MOVE_ALL_COUNTERS', fromScope, toScope: 'target' }];
      }
      const ctM = sLower.match(/([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?/i);
      const ct = ctM ? normalizeCounterType(ctM[1]) : '+1/+1';
      return [
        {
          type: 'MOVE_COUNTERS',
          counterType: ct,
          count: inferDynamicQuantity(sLower, 1),
          fromScope,
          toScope: /\bother\s+creature|\banother\s+creature/i.test(sLower) ? 'other_creatures' : 'target',
        },
      ];
    }
    if (/\bremoves?\b/i.test(sLower)) {
      const ctM = sLower.match(/([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?/i);
      const rawCt = ctM?.[1]?.toLowerCase();
      const counterType =
        rawCt && !['all', 'a', 'an', 'any', 'one', 'two', 'three', 'those', 'the', 'x'].includes(rawCt)
          ? normalizeCounterType(rawCt)
          : undefined;
      return [
        {
          type: 'REMOVE_COUNTER',
          ...(counterType ? { counterType } : {}),
          count: inferDynamicQuantity(sLower, 1),
          allCounters: /\ball\b/i.test(sLower),
          upTo: /\bup\s+to\b/i.test(sLower),
          scope: /\bfrom\s+(?:~|it|this\s+)/i.test(sLower)
            ? 'self'
            : /\ball\s+permanents\b/i.test(sLower)
            ? 'all_permanents'
            : 'target',
        },
      ];
    }
    if (/\b(?:puts?|distributes?|gets?|gains?|enters\s+with)\b/i.test(sLower)) {
      const ctM = sLower.match(/([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?/i);
      const rawCt = ctM?.[1] ?? '+1/+1';
      const counterType = normalizeCounterType(rawCt);
      let scope:
        | 'target'
        | 'self'
        | 'own_creatures'
        | 'opponent_creatures'
        | 'attached_host'
        | 'exiled_card'
        | 'player_opponent'
        | 'player_self'
        | 'all_creatures' = 'target';
      if (/\b(?:you\s+get|you\s+gain)\b/i.test(sLower) || /\bon\s+you\b/i.test(sLower)) scope = 'player_self';
      else if (/\b(?:opponent|target\s+player|each\s+player)\s+gets?\b/i.test(sLower)) scope = 'player_opponent';
      else if (/\bon\s+(?:~|this\s+(?:creature|artifact|enchantment|land|permanent))\b/i.test(sLower)) scope = 'self';
      else if (/\bon\s+(?:enchanted|equipped)\s+/i.test(sLower)) scope = 'attached_host';
      else if (/\bon\s+(?:the\s+)?exiled\s+card\b/i.test(sLower)) scope = 'exiled_card';
      else if (/\bon\s+each\s+(?:of\s+those|creature\s+you\s+control|[a-z]+\s+you\s+control)\b/i.test(sLower)) scope = 'own_creatures';
      else if (/\bon\s+each\s+creature\b|\bon\s+all\s+creatures\b/i.test(sLower)) scope = 'all_creatures';
      else if (/\btarget\b/i.test(sLower)) scope = 'target';
      else if (/\bon\s+it\b/i.test(sLower)) scope = resolveCounterScope('it', priorEffects) as typeof scope;
      return [
        {
          type: 'ADD_COUNTER',
          counterType,
          count: inferDynamicQuantity(sLower, 1),
          scope,
        },
      ];
    }
  }

  // 5. Destroy & Exile
  if (/\bdestroys?\b/i.test(sLower) && !/\bcan't\s+be\s+destroyed\b/i.test(sLower)) {
    const cantRegenerate = /\bcan't\s+be\s+regenerated\b/i.test(sLower);
    if (/\bdestroys?\s+(?:all|each|every|both)\b/i.test(sLower)) {
      const cardTypes: string[] = [];
      if (/\bcreatures?\b/i.test(sLower)) cardTypes.push('Creature');
      if (/\bartifacts?\b/i.test(sLower)) cardTypes.push('Artifact');
      if (/\benchantments?\b/i.test(sLower)) cardTypes.push('Enchantment');
      if (/\blands?\b/i.test(sLower)) cardTypes.push('Land');
      if (/\bplaneswalkers?\b/i.test(sLower)) cardTypes.push('Planeswalker');
      return [
        {
          type: 'DESTROY_ALL',
          ...(cardTypes.length > 0 ? { cardTypes } : {}),
          cantRegenerate,
        },
      ];
    }
    return [
      {
        type: 'DESTROY_TARGET',
        cantRegenerate,
        targetSelf: /\bdestroy\s+~\b/i.test(sLower),
      },
    ];
  }

  if (/\bexiles?\b/i.test(sLower) && !/\bexiled\s+(?:card|with|this\s+way)\b/i.test(sLower.replace(/^[^,]+,\s*/, ''))) {
    if (/\bgraveyard/i.test(sLower)) {
      const scope = /\ball\s+graveyards\b/i.test(sLower)
        ? 'all_graveyards'
        : /\byour\s+graveyard\b/i.test(sLower)
        ? 'self'
        : /\bopponent/i.test(sLower)
        ? 'opponent'
        : 'any_graveyard';
      return [
        {
          type: 'EXILE_CARDS',
          fromZone: 'graveyard',
          scope,
          all: /\ball\b/i.test(sLower),
          count: inferDynamicQuantity(sLower, 1),
        },
      ];
    }
    if (/\b(?:from\s+your\s+hand|from\s+their\s+hand|your\s+hand|their\s+hand)\b/i.test(sLower)) {
      const objM = sLower.match(/exiles?\s+(.+?)\s+from\s+(?:your|their|that\s+player's)\s+hand/i);
      const objPhrase = objM ? objM[1].trim() : sLower;
      const handFilter = objM ? parseHandExileFilter(objPhrase) : undefined;
      const isAll = /\ball\b/i.test(objPhrase) || /\bexiles?\s+(?:your|their)\s+hand\b/i.test(sLower);
      return [
        {
          type: 'EXILE_CARDS',
          fromZone: 'hand',
          scope: /\byour\s+hand\b/i.test(sLower) ? 'self' : 'opponent',
          all: isAll,
          count: isAll ? 1 : inferDynamicQuantity(objPhrase, 1),
          faceDown: /\bface\s+down\b/i.test(sLower),
          optional: /\bmay\s+exile\b/i.test(sLower) || /\bup\s+to\b/i.test(objPhrase),
          ...(handFilter ? { handFilter } : {}),
        },
      ];
    }
    if (/\btop\b.*\blibrary\b/i.test(sLower)) {
      return [
        {
          type: 'EXILE_CARDS',
          fromZone: 'library_top',
          scope: /\bopponent|target\s+player/i.test(sLower) ? 'target_player' : 'self',
          count: inferDynamicQuantity(sLower, 1),
          faceDown: /\bface\s+down\b/i.test(sLower),
        },
      ];
    }
    if (/^(?:you\s+may\s+)?exile\s+~(?:\s|$)/i.test(sLower)) {
      return [{ type: 'EXILE_SELF' }];
    }
    if (/\bexiles?\s+(?:all|each|any\s+number\s+of|up\s+to\s+any)\b/i.test(sLower)) {
      return [
        {
          type: 'EXILE_CARDS',
          fromZone: 'battlefield',
          scope: /\bcreatures?\b/i.test(sLower) ? 'all_creatures' : 'target_creatures',
          all: /\ball\b|\beach\b/i.test(sLower),
          returnAtEndStep: /\breturn\b.*\bend\s+step\b/i.test(sLower),
        },
      ];
    }
    return [{ type: 'EXILE_TARGET' }];
  }

  // 6. Bounce & Reanimate / Put onto Battlefield / Return from Exile
  if (/\breturns?\b.*\b(?:owner(?:'s|s')|your|their|its\s+controller's)\s+hands?\b/i.test(sLower)) {
    if (/\bgraveyard/i.test(sLower)) {
      return [
        {
          type: 'RETURN_FROM_GRAVEYARD',
          destination: 'hand',
          count: inferDynamicQuantity(sLower, 1),
          returnSelf: /\breturn\s+~\b/i.test(sLower),
          fromOpponent: /\bopponent/i.test(sLower),
        },
      ];
    }
    if (/\breturn\s+~\b/i.test(sLower) && !/\band\b/i.test(sLower)) {
      return [{ type: 'RETURN_SELF_TO_HAND' }];
    }
    return [
      {
        type: 'BOUNCE_TARGET',
        count: inferDynamicQuantity(sLower, 1),
        allCreatures: /\ball\s+(?:other\s+)?creatures\b/i.test(sLower),
        allPermanents: /\ball\s+(?:nonland\s+)?permanents\b/i.test(sLower),
        nonlandOnly: /\bnonland\b/i.test(sLower),
        ownCreature: /\bcreature\s+you\s+control\b/i.test(sLower),
        ownLand: /\bland\s+you\s+control\b/i.test(sLower),
        ownPermanent: /\bpermanent\s+you\s+control\b/i.test(sLower),
      },
    ];
  }

  if (/\b(?:returns?|puts?)\b.*\b(?:to|onto)\s+the\s+battlefield\b/i.test(sLower)) {
    if (/\bexile|exiled\b/i.test(sLower)) {
      return [{ type: 'PLAY_OR_RETURN_EXILED', action: 'return_battlefield', fromZone: 'exile' }];
    }
    if (/\bhand\b/i.test(sLower)) {
      const cardType = /\bland/i.test(sLower)
        ? 'Land'
        : /\bcreature/i.test(sLower)
        ? 'Creature'
        : /\bartifact/i.test(sLower)
        ? 'Artifact'
        : /\benchantment/i.test(sLower)
        ? 'Enchantment'
        : undefined;
      return [
        {
          type: 'PUT_FROM_HAND_TO_BATTLEFIELD',
          ...(cardType ? { cardType } : {}),
          anyNumber: /\bany\s+number\b|\ball\b/i.test(sLower),
          entersTapped: /\btapped\b/i.test(sLower),
        },
      ];
    }
    if (/\bgraveyard|enchanted\s+creature\s+card|creature\s+card\b/i.test(sLower)) {
      const cardTypes: string[] = [];
      if (/\bcreature/i.test(sLower)) cardTypes.push('Creature');
      if (/\bland/i.test(sLower)) cardTypes.push('Land');
      if (/\bartifact/i.test(sLower)) cardTypes.push('Artifact');
      if (/\benchantment/i.test(sLower)) cardTypes.push('Enchantment');
      return [
        {
          type: 'RETURN_FROM_GRAVEYARD',
          destination: 'battlefield',
          count: inferDynamicQuantity(sLower, 1),
          entersTapped: /\btapped\b/i.test(sLower),
          grantHaste: /\bhaste\b/i.test(sLower),
          returnSelf: /\breturn\s+~\b/i.test(sLower),
          fromOpponent: /\bopponent/i.test(sLower),
          allGraveyards: /\ball\s+graveyards\b|\ba\s+graveyard\b|\bany\s+graveyard\b/i.test(sLower),
          ...(cardTypes.length > 0 ? { cardTypes } : {}),
        },
      ];
    }
    return [{ type: 'PUT_FROM_HAND_TO_BATTLEFIELD', entersTapped: /\btapped\b/i.test(sLower) }];
  }

  // 7. Prevent Damage, Damage, Set Life, Exchange Life, Gain/Lose Life
  if (/\bdamage\s+can't\s+be\s+prevented\b/i.test(sLower)) {
    return [{ type: 'DAMAGE_CANT_BE_PREVENTED' }];
  }
  if (/\bdamage\s+that\s+would\s+be\s+dealt\b.*\bis\s+dealt\s+to\s+~\s+instead\b/i.test(sLower)) {
    return [{ type: 'PREVENT_DAMAGE', combatOnly: /\bcombat\s+damage\b/i.test(sLower), scope: 'self', redirectTo: 'self' }];
  }
  if (/\bprevents?\b.*\bdamage\b/i.test(sLower)) {
    const combatOnly = /\bcombat\s+damage\b/i.test(sLower);
    const amount = /\ball\b/i.test(sLower) ? undefined : inferDynamicQuantity(sLower, 1);
    return [
      {
        type: 'PREVENT_DAMAGE',
        ...(amount !== undefined ? { amount } : {}),
        combatOnly,
        scope: /\btarget\b/i.test(sLower) ? 'target' : /\bto\s+~|\bto\s+you\b/i.test(sLower) ? 'self' : 'all',
        gainLifeEqual: /\bgain\s+(?:that\s+much|life)\b/i.test(sLower),
      },
    ];
  }
  if (/\bdeals?\b.*\bdamage\b/i.test(sLower)) {
    const amount = inferDynamicQuantity(sLower, 1);
    const scope = /\beach\s+opponent\b/i.test(sLower)
      ? 'each_opponent'
      : /\beach\s+(?:other\s+)?creature\b/i.test(sLower)
      ? 'each_creature'
      : /\bto\s+you\b/i.test(sLower) && !/\btarget\b/i.test(sLower)
      ? 'controller'
      : 'target';
    return [
      {
        type: 'DEAL_DAMAGE',
        amount,
        scope,
        exileIfDies: /\bexile\s+it\s+instead\b/i.test(sLower),
        cantRegenerate: /\bcan't\s+be\s+regenerated\b/i.test(sLower),
        divided: /\bdivided\b/i.test(sLower),
      },
    ];
  }
  if (/\blife\s+total\s+becomes\b/i.test(sLower)) {
    const amount = inferDynamicQuantity(sLower, 10);
    const scope = /\beach\s+player\b/i.test(sLower)
      ? 'each_player'
      : /\btarget\s+(?:player|opponent)\b/i.test(sLower)
      ? 'target_player'
      : /\bopponent\b/i.test(sLower)
      ? 'opponent'
      : 'controller';
    return [{ type: 'SET_LIFE_TOTAL', amount, scope }];
  }
  if (/\bexchange\s+life\s+totals\b/i.test(sLower)) {
    return [{ type: 'EXCHANGE_LIFE_TOTALS' }];
  }
  if (/\bcan't\s+gain\s+life\b/i.test(sLower)) {
    return [
      {
        type: 'CANT_GAIN_LIFE',
        scope: /\beach\s+player|players\b/i.test(sLower)
          ? 'each_player'
          : /\btarget\b/i.test(sLower)
          ? 'target_player'
          : 'opponent',
        restOfGame: /\brest\s+of\s+the\s+game\b/i.test(sLower),
      },
    ];
  }
  if (/\bgains?\b.*\blife\b/i.test(sLower) && !/\bloses?\b.*\blife\b/i.test(sLower)) {
    const recipient = /\beach\s+player\b/i.test(sLower)
      ? 'each_player'
      : /\btarget\s+player\b/i.test(sLower)
      ? 'target_player'
      : /\bits\s+controller\b/i.test(sLower)
      ? 'target_controller'
      : 'controller';
    return [{ type: 'GAIN_LIFE', amount: inferDynamicQuantity(sLower, 1), recipient }];
  }
  if (/\bloses?\b.*\blife\b/i.test(sLower)) {
    const scope = /\beach\s+opponent\b/i.test(sLower)
      ? 'each_opponent'
      : /\beach\s+player\b/i.test(sLower)
      ? 'each_player'
      : /\btarget\s+(?:player|opponent)\b/i.test(sLower)
      ? 'target_player'
      : 'controller';
    return [{ type: 'LOSE_LIFE', amount: inferDynamicQuantity(sLower, 1), scope }];
  }

  // 8. Search Library / Outside Game, Shuffle, Look/Reveal Top, Put on Library, Draw, Discard, Mill
  if (/\bsearch\b.*\blibrary\b/i.test(sLower) || /\bfrom\s+outside\s+the\s+game\b/i.test(sLower)) {
    const fromOutsideGame = /\bfrom\s+outside\s+the\s+game\b/i.test(sLower);
    const destination: LibraryPickDestination = /\bbattlefield\b/i.test(sLower)
      ? 'battlefield'
      : /\btop\s+of\s+(?:your|their)\s+library\b/i.test(sLower)
      ? 'top_of_library'
      : /\bgraveyard\b/i.test(sLower)
      ? 'graveyard'
      : 'hand';
    const cardTypes: string[] = [];
    if (/\bcreature\b/i.test(sLower)) cardTypes.push('Creature');
    if (/\bland\b/i.test(sLower)) cardTypes.push('Land');
    if (/\bartifact\b/i.test(sLower)) cardTypes.push('Artifact');
    if (/\benchantment\b/i.test(sLower)) cardTypes.push('Enchantment');
    if (/\binstant\b/i.test(sLower)) cardTypes.push('Instant');
    if (/\bsorcery\b/i.test(sLower)) cardTypes.push('Sorcery');
    const basicOnly = /\bbasic\b/i.test(sLower);
    const filter: LibraryCardFilter = {
      kind: cardTypes.length > 0 ? 'custom_types' : basicOnly ? 'basic_land' : 'any',
      ...(cardTypes.length > 0 ? { cardTypes } : {}),
      ...(basicOnly ? { basicOnly: true } : {}),
      label: cardTypes.length > 0 ? cardTypes.join(' or ') : basicOnly ? 'basic land' : 'card',
    };
    return [
      {
        type: 'SEARCH_LIBRARY',
        filter,
        destination,
        exileFound: /\bexile\b/i.test(sLower),
        entersTapped: /\btapped\b/i.test(sLower),
        reveal: /\breveal\b/i.test(sLower),
        fromOutsideGame,
        targetPlayer: /\btarget\s+(?:player|opponent)'s\s+library\b/i.test(sLower),
        eachPlayer: /\beach\s+player\b/i.test(sLower),
        count: typeof inferDynamicQuantity(sLower, 1) === 'number' ? (inferDynamicQuantity(sLower, 1) as number) : 1,
      },
    ];
  }
  if (/\bshuffles?\b/i.test(sLower)) {
    return [
      {
        type: 'SHUFFLE_LIBRARY',
        scope: /\beach\s+player\b/i.test(sLower)
          ? 'each_player'
          : /\btarget\s+(?:player|opponent)|the\s+player\b/i.test(sLower)
          ? 'target_player'
          : /\bopponent\b/i.test(sLower)
          ? 'opponent'
          : 'controller',
        shuffleSelf: /\bshuffle\s+~\b/i.test(sLower),
        shuffleTarget: /\bshuffle\s+(?:target|that|it|them)\b/i.test(sLower),
        includeHand: /\bhand\b/i.test(sLower),
        includeGraveyard: /\bgraveyard\b/i.test(sLower),
      },
    ];
  }
  if (/\b(?:look\s+at|looks?\s+at|reveals?)\b.*\btop\b.*\blibrary\b/i.test(sLower) || /\breveals?\s+the\s+top\s+card\b/i.test(sLower)) {
    const count = inferDynamicQuantity(sLower, 1);
    const pickDestination: LibraryPickDestination = /\bhand\b/i.test(sLower)
      ? 'hand'
      : /\bbattlefield\b/i.test(sLower)
      ? 'battlefield'
      : /\bgraveyard\b/i.test(sLower)
      ? 'graveyard'
      : 'top_of_library';
    const restDestination: LookTopRestDestination = /\bgraveyard\b/i.test(sLower)
      ? 'graveyard'
      : /\bexile\b/i.test(sLower)
      ? 'exile'
      : /\bbottom\b/i.test(sLower)
      ? 'bottom_of_library'
      : 'top_of_library';
    return [
      {
        type: 'LOOK_TOP_LIBRARY',
        count,
        revealAll: /\breveal/i.test(sLower),
        pickCount: 1,
        pickOptional: /\bmay\b/i.test(sLower),
        pickFilter: { kind: 'any', label: 'card' },
        pickDestination,
        revealPicked: /\breveal/i.test(sLower),
        restDestination,
        targetOpponentLibrary: /\b(?:opponent|target\s+player)'s\s+library\b/i.test(sLower),
      },
    ];
  }
  if (/\b(?:reveals?|looks?\s+at)\b.*\bhand\b/i.test(sLower)) {
    return [
      {
        type: 'REVEAL_HAND_AND_DISCARD',
        scope: /\btarget\b/i.test(sLower) ? 'target_player' : 'opponent',
        viewOnly: !/\bdiscard|exile\b/i.test(sLower),
        exileInstead: /\bexile\b/i.test(sLower),
        randomDiscard: /\bat\s+random\b/i.test(sLower),
      },
    ];
  }
  if (/\bputs?\b.*\bon\s+(?:the\s+)?(?:top|bottom)\s+of\b.*\blibrary\b/i.test(sLower)) {
    const toBottom = /\bbottom\b/i.test(sLower);
    if (/\bfrom\s+(?:your|their)\s+hand\b|\bcards?\s+from\s+your\s+hand\b/i.test(sLower)) {
      const cnt = inferDynamicQuantity(sLower, 1);
      return [
        {
          type: 'PUT_HAND_ON_TOP_LIBRARY',
          count: typeof cnt === 'number' ? cnt : 1,
          toBottom,
          allHand: /\ball\b|\bhand\s+on\b/i.test(sLower),
          scope: /\bopponent|target\s+player\b/i.test(sLower) ? 'opponent' : 'controller',
        },
      ];
    }
    return [
      {
        type: 'PUT_ON_LIBRARY',
        position: toBottom ? 'bottom' : 'top',
        scope: /\bput\s+~\b/i.test(sLower) ? 'self' : 'target',
      },
    ];
  }
  if (/\bdraws?\b.*\bcards?\b/i.test(sLower)) {
    const scope = /\beach\s+player\b/i.test(sLower)
      ? 'each_player'
      : /\btarget\s+(?:player|opponent)|that\s+player\b/i.test(sLower)
      ? 'target_player'
      : 'controller';
    return [{ type: 'DRAW_CARDS', count: inferDynamicQuantity(sLower, 1), scope }];
  }
  if (/\bdiscards?\b/i.test(sLower)) {
    const scope = /\beach\s+player\b/i.test(sLower)
      ? 'each_player'
      : /\btarget\s+(?:player|opponent)|that\s+player\b/i.test(sLower)
      ? 'target_player'
      : /\bopponent\b/i.test(sLower)
      ? 'opponent'
      : 'controller';
    const count: QuantityExpr = /\b(?:your|their)\s+hand\b/i.test(sLower)
      ? 'OWN_HAND_SIZE'
      : inferDynamicQuantity(sLower, 1);
    return [
      {
        type: 'DISCARD',
        count,
        scope,
        random: /\bat\s+random\b/i.test(sLower),
        upTo: /\bup\s+to\b/i.test(sLower),
      },
    ];
  }
  if (/\bmills?\b/i.test(sLower) || /\bputs?\s+the\s+top\b.*\binto\s+(?:your|their|its\s+owner's)\s+graveyard\b/i.test(sLower)) {
    const scope = /\btarget\s+(?:player|opponent)|that\s+player\b/i.test(sLower)
      ? 'target_player'
      : /\bopponent\b/i.test(sLower)
      ? 'opponent'
      : 'controller';
    return [{ type: 'MILL', count: inferDynamicQuantity(sLower, 1), scope }];
  }

  // 9. Keyword Actions (Scry, Surveil, Proliferate, Populate, Explore, Connive, Amass, Discover, Manifest, Cloak, Incubate, Learn, Venture, Ring)
  if (/\bscry\s+(\d+)/i.test(sLower)) {
    return [{ type: 'SCRY', count: parseInt(sLower.match(/\bscry\s+(\d+)/i)![1], 10) }];
  }
  if (/\bsurveil\s+(\d+)/i.test(sLower)) {
    return [{ type: 'SURVEIL', count: parseInt(sLower.match(/\bsurveil\s+(\d+)/i)![1], 10) }];
  }
  if (/\bproliferate\b/i.test(sLower)) return [{ type: 'PROLIFERATE' }];
  if (/\bpopulate\b/i.test(sLower)) return [{ type: 'POPULATE' }];
  if (/\binvestigate\b/i.test(sLower)) return [{ type: 'INVESTIGATE', count: 1 }];
  if (/\bexplores?\b/i.test(sLower)) return [{ type: 'EXPLORE', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  if (/\bconnives?\b/i.test(sLower)) return [{ type: 'CONNIVE', count: 1, scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  if (/\bmanifest\s+dread\b/i.test(sLower)) return [{ type: 'MANIFEST_DREAD' }];
  if (/\bmanifest\b/i.test(sLower)) return [{ type: 'MANIFEST', count: 1 }];
  if (/\bcloak\b/i.test(sLower)) return [{ type: 'CLOAK', count: 1 }];
  if (/\blearn\b/i.test(sLower)) return [{ type: 'LEARN' }];
  if (/\bventure\s+into\s+the\s+dungeon\b/i.test(sLower)) return [{ type: 'VENTURE_INTO_DUNGEON' }];
  if (/\bthe\s+ring\s+tempts\s+you\b/i.test(sLower)) return [{ type: 'THE_RING_TEMPTS_YOU' }];
  if (/\bairbend\b/i.test(sLower)) return [{ type: 'EXILE_TARGET' }];

  // 10. Tap, Untap, Freeze
  if (/\b(?:doesn't|don't|won't)\s+untap\s+during\b/i.test(sLower)) {
    const scope = /\ball\s+attacking\b/i.test(sLower)
      ? 'all_attacking'
      : /\btarget\s+player/i.test(sLower)
      ? 'target_player_creatures'
      : /\b(?:~|this\s+)/i.test(sLower) && !/\btarget|that|it\b/i.test(sLower)
      ? 'self'
      : 'target';
    return [{ type: 'FREEZE_PERMANENT', scope }];
  }
  if (/\btap\s+or\s+untap\b/i.test(sLower)) {
    return [{ type: 'TAP_OR_UNTAP_TARGET' }];
  }
  if (/\buntaps?\b/i.test(sLower)) {
    if (/\buntap\s+~\b/i.test(sLower) && !/\ball|target|each\b/i.test(sLower)) {
      return [{ type: 'UNTAP_PERMANENTS', scope: 'self' }];
    }
    if (/\b(?:all|each)\s+(?:tapped\s+)?creatures?\s+you\s+control\b/i.test(sLower)) {
      return [{ type: 'UNTAP_PERMANENTS', scope: 'own_creatures' }];
    }
    if (/\blands?\b/i.test(sLower)) {
      return [
        {
          type: 'UNTAP_PERMANENTS',
          scope: /\btarget\b/i.test(sLower) ? 'target_lands' : 'own_lands',
          count: inferDynamicQuantity(sLower, 1),
        },
      ];
    }
    return [{ type: 'UNTAP_PERMANENTS', scope: 'target_permanent', count: inferDynamicQuantity(sLower, 1) }];
  }
  if (/\btaps?\b/i.test(sLower) && !/\b(?:tapped|untapped)\s+(?:creature|land|permanent|artifact)\b/i.test(sLower.replace(/\btap\b/, ''))) {
    const anyNumber = /\bany\s+number\b/i.test(sLower);
    const scope = /\bcreature[s]?\s+you\s+control\b/i.test(sLower)
      ? 'own_creatures'
      : /\bopponent/i.test(sLower)
      ? 'opponent_creatures'
      : /\bartifacts?\b/i.test(sLower)
      ? 'all_artifacts'
      : /\btarget\b/i.test(sLower)
      ? 'target_creatures'
      : 'self';
    return [{ type: 'TAP_PERMANENTS', scope, anyNumber, count: inferDynamicQuantity(sLower, 1) }];
  }

  // 11. Sacrifice & Optional Pay
  if (/\bsacrifices?\b/i.test(sLower)) {
    if (/\bunless\b.*\bpays?\b/i.test(sLower)) {
      const manaM = frag.match(/(\{[^}]+\}(?:\{[^}]+\})*)/);
      return [{ type: 'SACRIFICE_UNLESS_PAY', ...(manaM ? { manaCost: manaM[1] } : {}) }];
    }
    const scope = /\bsacrifice\s+~\b/i.test(sLower)
      ? 'self'
      : /\btarget\s+(?:player|opponent)|that\s+player\b/i.test(sLower)
      ? 'target_player'
      : /\bopponent\b/i.test(sLower)
      ? 'opponent'
      : 'controller';
    const cardType = /\bcreature/i.test(sLower)
      ? 'Creature'
      : /\bland/i.test(sLower)
      ? 'Land'
      : /\bartifact/i.test(sLower)
      ? 'Artifact'
      : /\benchantment/i.test(sLower)
      ? 'Enchantment'
      : undefined;
    return [
      {
        type: 'SACRIFICE_PERMANENT',
        scope,
        ...(cardType ? { cardType } : {}),
        count: inferDynamicQuantity(sLower, 1),
      },
    ];
  }
  if (/\bmay\s+pay\b/i.test(sLower)) {
    const manaM = frag.match(/(\{[^}]+\}(?:\{[^}]+\})*)/);
    const lifeM = sLower.match(/pay\s+(\d+)\s+life/i);
    return [
      {
        type: 'OPTIONAL_PAY_COST',
        ...(manaM ? { manaCost: manaM[1] } : {}),
        ...(lifeM ? { payLife: parseInt(lifeM[1], 10) } : {}),
        who: /\b(?:opponent|that\s+player|target\s+player|any\s+player)\b/i.test(sLower) ? 'opponent' : 'controller',
      },
    ];
  }

  // 12. Combat Restrictions, Phase Out, Transform, Face Down, Regenerate, Turns, Combat Phases
  if (/\bbecome(?:s)?\s+unblocked\b/i.test(sLower)) {
    return [{ type: 'SET_COMBAT_RESTRICTION', restriction: 'become_unblocked', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bremove\b.*\bfrom\s+combat\b/i.test(sLower)) {
    return [{ type: 'SET_COMBAT_RESTRICTION', restriction: 'remove_from_combat', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bcan't\s+(?:attack\s+or\s+block|attack|block|be\s+blocked|be\s+regenerated)\b/i.test(sLower)) {
    const restriction = /\bcan't\s+attack\s+or\s+block\b/i.test(sLower)
      ? 'cant_attack_or_block'
      : /\bcan't\s+be\s+blocked\b/i.test(sLower)
      ? 'cant_be_blocked'
      : /\bcan't\s+be\s+regenerated\b/i.test(sLower)
      ? 'cant_regenerate'
      : /\bcan't\s+attack\b/i.test(sLower)
      ? 'cant_attack'
      : 'cant_block';
    const scope = /\btarget\b/i.test(sLower)
      ? 'target'
      : /\bcreatures?\s+you\s+control\b/i.test(sLower)
      ? 'own_creatures'
      : /\bopponent/i.test(sLower)
      ? 'opponent_creatures'
      : /\ball\s+creatures|creatures\s+with\b/i.test(sLower)
      ? 'all_creatures'
      : 'self';
    return [{ type: 'SET_COMBAT_RESTRICTION', restriction, scope }];
  }
  if (/\b(?:must\s+(?:attack|block|be\s+blocked)|attacks?\s+(?:this\s+turn|each\s+combat|~)\s+if\s+able|blocks?\s+(?:this\s+turn|each\s+combat)\s+if\s+able|can\s+block\s+an\s+additional|can\s+block\s+any\s+number)\b/i.test(sLower)) {
    const restriction = /\bcan\s+block\s+an\s+additional|\bcan\s+block\s+any\s+number\b/i.test(sLower)
      ? 'block_any_number'
      : /\bmust\s+be\s+blocked\b/i.test(sLower)
      ? 'must_be_blocked'
      : /\bblock/i.test(sLower)
      ? 'must_block'
      : 'must_attack';
    const scope = /\btarget\s+creature\b/i.test(sLower) ? 'target' : /\bopponent|that\s+player\b/i.test(sLower) ? 'opponent_creatures' : 'self';
    return [{ type: 'SET_COMBAT_RESTRICTION', restriction, scope }];
  }
  if (/\b(?:assigns?|deals?)\s+no\s+combat\s+damage\b/i.test(sLower)) {
    return [{ type: 'SET_COMBAT_RESTRICTION', restriction: 'assign_no_combat_damage', scope: 'all_creatures' }];
  }
  if (/\bphases?\s+out\b/i.test(sLower)) {
    return [{ type: 'PHASE_OUT_TARGET', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\btransform(?:s|ed)?\b/i.test(sLower)) {
    return [{ type: 'TRANSFORM_SELF' }];
  }
  if (/\bturn\b.*\bface\s+down\b/i.test(sLower)) {
    return [{ type: 'TURN_FACE_DOWN', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bregenerate\b/i.test(sLower)) {
    return [{ type: 'REGENERATE', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bextra\s+turn\b/i.test(sLower)) {
    return [{ type: 'EXTRA_TURN', count: 1, scope: /\btarget\s+player\b/i.test(sLower) ? 'target_player' : 'controller' }];
  }
  if (/\b(?:additional|extra)\s+combat\s+phase\b/i.test(sLower)) {
    return [{ type: 'EXTRA_COMBAT_PHASE', untapAttackers: /\buntap\b/i.test(sLower) }];
  }
  if (/\bskip\s+(?:your|their)\s+next\b/i.test(sLower)) {
    return [{ type: 'SKIP_TURNS', count: 1 }];
  }
  if (/\bend\s+the\s+turn\b/i.test(sLower)) return [{ type: 'END_TURN' }];
  if (/\bend\s+combat\b/i.test(sLower)) return [{ type: 'END_COMBAT' }];

  // 13. Animate, Base P/T, Copy, Color/Type/Ability Modification, Attach, Gain Control, Switch P/T, Double Power
  if (/\bbecomes?\s+a\s+copy\s+of\b/i.test(sLower)) {
    return [{ type: 'BECOME_COPY' }];
  }
  if (/\bbase\s+power\s+and\s+toughness\b/i.test(sLower)) {
    const ptM = sLower.match(/(\d+|x)\/(\d+|x)/i);
    return [
      {
        type: 'SET_BASE_PT',
        power: ptM ? parseQuantityExpr(ptM[1], 1) : 1,
        toughness: ptM ? parseQuantityExpr(ptM[2], 1) : 1,
        scope: /\btarget\b/i.test(sLower) ? 'target' : /\bcreatures?\s+you\s+control\b/i.test(sLower) ? 'own_creatures' : 'self',
        loseAllAbilities: /\bloses?\s+all\s+abilities\b/i.test(sLower),
      },
    ];
  }
  if (/\bswitch\b.*\bpower\s+and\s+toughness\b/i.test(sLower)) {
    return [{ type: 'SWITCH_PT', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bdouble\b.*\bpower\b/i.test(sLower)) {
    return [{ type: 'DOUBLE_STAT', what: 'power', scope: /\btarget\b/i.test(sLower) ? 'target' : 'self' }];
  }
  if (/\bdouble\b.*\blife\b/i.test(sLower)) {
    return [{ type: 'DOUBLE_STAT', what: 'life', scope: /\btarget\b/i.test(sLower) ? 'target_player' : 'controller' }];
  }
  if (/\bbecomes?\s+(?:an?\s+)?(?:(?:\d+|x)\/(?:\d+|x)\b.*\bcreatures?|\S+(?:\s+\S+){0,5}\s+creature\b)/i.test(sLower)) {
    const ptM = sLower.match(/(\d+|x)\/(\d+|x)/i);
    const kws = extractKeywordsFromText(sLower);
    return [
      {
        type: 'ANIMATE_PERMANENT',
        power: ptM ? parseQuantityExpr(ptM[1], 2) : 2,
        toughness: ptM ? parseQuantityExpr(ptM[2], 2) : 2,
        ...(kws.length > 0 ? { keywords: kws } : {}),
        stillLand: /\bstill\s+a\s+land\b/i.test(sLower),
        scope: /\btarget\b/i.test(sLower) ? 'target' : /\blands\b/i.test(sLower) ? 'own_lands' : 'self',
      },
    ];
  }
  if (/\battach\b/i.test(sLower)) {
    if (/\baura\b/i.test(sLower)) return [{ type: 'ATTACH_PERMANENT', kind: 'aura' }];
    if (/\bequipment\b/i.test(sLower)) return [{ type: 'ATTACH_PERMANENT', kind: 'equipment' }];
    return [{ type: 'ATTACH_TO_TARGET' }];
  }
  if (/\bunattach\b/i.test(sLower)) {
    return [{ type: 'UNATTACH_EQUIPMENT' }];
  }
  if (/\bgains?\s+control\s+of\b|\bexchange\s+(?:control|ownership)\b/i.test(sLower)) {
    return [
      {
        type: 'GAIN_CONTROL_TARGET',
        untilEndOfTurn: /\buntil\s+end\s+of\s+turn\b/i.test(sLower),
        exchange: /\bexchange\b/i.test(sLower),
      },
    ];
  }
  if (/\bprotection\s+from\b/i.test(sLower)) {
    const colors = parseColorWord(sLower);
    return [
      {
        type: 'MODIFY_CHARACTERISTICS',
        kind: /\beverything\b/i.test(sLower) ? 'grant_protection_everything' : 'grant_protection_color',
        value: colors[0] ?? 'W',
        scope: /\btarget\b/i.test(sLower) ? 'target' : 'self',
      },
    ];
  }
  if (/\b(?:gains?|each\s+have|have)\b/i.test(sLower) && extractKeywordsFromText(sLower).length > 0) {
    const kws = extractKeywordsFromText(sLower);
    const scope = /\btarget\b/i.test(sLower)
      ? 'target'
      : /\bcreatures?\s+you\s+control\b|\bthey\b/i.test(sLower)
      ? 'own_creatures'
      : 'self';
    return [{ type: 'PUMP_PT', power: 0, toughness: 0, keywords: kws, scope }];
  }
  if (/\b(?:gains?\s+(?:that\s+ability|flashback)|becomes?\s+(?:the\s+basic\s+land\s+type|a\s+plains|an\s+island|a\s+swamp|a\s+mountain|a\s+forest|an?\s+(?:enchantment|artifact|land)|an?\s+[a-z]+\s+in\s+addition|the\s+color\s+of\s+your\s+choice|the\s+chosen\s+color|that\s+color|that\s+type|white|blue|black|red|green|colorless)|changes?\s+the\s+text|loses?\s+all\s+abilities|loses?\s+flying|is\s+an?\s+[a-z]+\s+in\s+addition)\b/i.test(sLower)) {
    const kind = /\bloses?\s+all\s+abilities\b/i.test(sLower)
      ? 'become_enchantment_lose_abilities'
      : /\bgains?\s+(?:that\s+ability|flashback)\b/i.test(sLower)
      ? 'grant_ability'
      : /\bchanges?\s+the\s+text\b/i.test(sLower)
      ? 'change_text'
      : /\bloses?\s+flying\b/i.test(sLower)
      ? 'remove_keyword'
      : /\bland\s+type|plains|island|swamp|mountain|forest\b/i.test(sLower)
      ? 'set_land_type'
      : /\bcolor|white|blue|black|red|green|colorless\b/i.test(sLower)
      ? 'set_color'
      : /\benchantment|artifact|land\b/i.test(sLower)
      ? 'add_type'
      : 'add_subtype';
    return [
      {
        type: 'MODIFY_CHARACTERISTICS',
        kind,
        scope: /\btarget\b/i.test(sLower) ? 'target' : 'self',
      },
    ];
  }

  // 14. Counter/Copy Spell, Cast-From-Zone, Mana, Extra Land, Coin/Die, Choose, Win/Lose, Monarch, Emblem, Misc Rules Actions
  if (/\bcounters?\s+(?:target|that|it|up\s+to)\b/i.test(sLower)) {
    const manaM = frag.match(/unless\s+(?:its|that\s+player)\s+pays?\s+(\{[^}]+\}(?:\{[^}]+\})*)/i);
    return [
      {
        type: 'COUNTER_TARGET_SPELL',
        exileInstead: /\bexile\b/i.test(sLower),
        ...(manaM ? { unlessPayCost: manaM[1] } : {}),
        canCounterAbilities: /\bability\b/i.test(sLower),
      },
    ];
  }
  if (/\bcop(?:y|ies)\s+(?:target|that|it)\b/i.test(sLower)) {
    return [{ type: 'COPY_SPELL', scope: 'target', chooseNewTargets: /\bnew\s+targets\b/i.test(sLower) }];
  }
  if (/\b(?:change\s+(?:the|that|its|a)\s+(?:spell's\s+)?targets?|choose\s+new\s+targets)\b/i.test(sLower)) {
    return [{ type: 'CHANGE_TARGETS' }];
  }
  if (/\bmay\s+(?:play|cast)\b/i.test(sLower)) {
    return [
      {
        type: 'ALLOW_CAST_FROM_ZONE',
        zone: /\bgraveyard\b/i.test(sLower) ? 'graveyard' : 'exile',
        exileInstead: /\bexile\b/i.test(sLower),
      },
    ];
  }
  if (/\badds?\s+(?:\{|(?:an?|one|two|three|x|that\s+much|an\s+amount\s+of)\s+mana)/i.test(sLower)) {
    const syms = [...frag.matchAll(/\{([WUBRGC])\}/g)].map((m) => m[1] as ManaColor);
    const anyOneColor = /\bany\s+(?:one\s+)?(?:color|type)\b/i.test(sLower);
    return [
      {
        type: 'ADD_MANA',
        options: syms.length > 0 ? [syms] : [['C']],
        ...(anyOneColor ? { anyOneColor: true } : {}),
        dynamicCount: inferDynamicQuantity(sLower, 1),
      },
    ];
  }
  if (/\badditional\s+land\b/i.test(sLower)) {
    return [{ type: 'EXTRA_LAND_PLAY', count: 1 }];
  }
  if (/\bflips?\s+a\s+coin\b/i.test(sLower)) {
    return [{ type: 'FLIP_COIN' }];
  }
  if (/\brolls?\s+a\s+d(\d+)\b/i.test(sLower)) {
    return [{ type: 'ROLL_DIE', sides: parseInt(sLower.match(/\bd(\d+)\b/i)![1], 10) }];
  }
  if (/\bwins?\s+the\s+game\b/i.test(sLower)) {
    return [{ type: 'WIN_OR_LOSE_GAME', outcome: 'win', scope: 'controller' }];
  }
  if (/\bloses?\s+the\s+game\b/i.test(sLower)) {
    return [{ type: 'WIN_OR_LOSE_GAME', outcome: 'lose', scope: /\btarget\b/i.test(sLower) ? 'target_player' : 'controller' }];
  }
  if (/\bbecomes?\s+the\s+monarch\b/i.test(sLower)) {
    return [{ type: 'SET_MONARCH', scope: 'controller' }];
  }
  if (/\bemblem\b/i.test(sLower)) {
    return [{ type: 'CREATE_EMBLEM', text: cleaned }];
  }
  if (/\bfights?\b/i.test(sLower)) {
    return [{ type: 'FIGHT_TARGETS', oneWayBite: false }];
  }
  if (/\bcan't\s+cast\s+spells\b/i.test(sLower)) {
    return [{ type: 'CANT_CAST_SPELLS_THIS_TURN', scope: /\bplayers\b/i.test(sLower) ? 'all' : 'opponents' }];
  }
  if (/\bcan't\s+lose\s+the\s+game\b/i.test(sLower)) {
    return [{ type: 'CANT_LOSE_GAME_THIS_TURN' }];
  }
  if (/\bcan't\s+be\s+countered\b/i.test(sLower)) {
    return [{ type: 'CANT_BE_COUNTERED_THIS_TURN' }];
  }
  if (/\bas\s+though\s+(?:it|they)\s+had\s+flash\b|\bhas\s+flash\s+as\s+long\s+as\b/i.test(sLower)) {
    return [{ type: 'GRANT_FLASH_THIS_TURN' }];
  }
  if (/\bdon't\s+lose\s+this\s+mana\b/i.test(sLower)) {
    return [{ type: 'PRESERVE_MANA_THIS_TURN' }];
  }
  if (/\brepeat\s+this\s+process\b/i.test(sLower)) {
    return [{ type: 'REPEAT_X_TIMES' }];
  }
  if (/\bchooses?\b/i.test(sLower)) {
    const choiceKind = /\bcolor\b/i.test(sLower)
      ? 'color'
      : /\bcreature\s+type\b/i.test(sLower)
      ? 'creature_type'
      : /\bnumber\b/i.test(sLower)
      ? 'number'
      : /\bbasic\s+land\s+type\b/i.test(sLower)
      ? 'basic_land_types'
      : /\bcard\s+name\b/i.test(sLower)
      ? 'card_name'
      : 'creature';
    return [{ type: 'CHOOSE_OPTION', choiceKind }];
  }
  if (/\bputs?\b.*\binto\s+(?:your|their|that\s+player's|its\s+owner's)\s+hand\b/i.test(sLower)) {
    return [{ type: 'DRAW_CARDS', count: inferDynamicQuantity(sLower, 1), scope: 'controller' }];
  }
  if (/\bputs?\b.*\binto\s+(?:your|their|that\s+player's|its\s+owner's|a)\s+graveyard\b/i.test(sLower)) {
    return [{ type: 'MILL', count: inferDynamicQuantity(sLower, 1), scope: /\bopponent|target\s+player|that\s+player\b/i.test(sLower) ? 'target_player' : 'controller' }];
  }
  if (/\bseparate\b.*\bpiles?\b/i.test(sLower)) {
    return [{ type: 'SEPARATE_INTO_PILES', sourceZone: 'library_top', count: 3, restDestination: 'graveyard' }];
  }
  if (/\b(?:gains?|has)\s+"[^"]+"/i.test(cleaned)) {
    const qM = cleaned.match(/"([^"]+)"/);
    if (qM) {
      return [
        {
          type: 'MODIFY_CHARACTERISTICS',
          kind: 'grant_ability',
          value: qM[1],
          scope: /\btarget\b/i.test(sLower) ? 'target' : 'self',
        },
      ];
    }
  }

  return null;
}

function resolveCounterScope(
  subj: string,
  priorEffects: EffectAtom[]
):
  | 'target'
  | 'self'
  | 'own_creatures'
  | 'attached_host'
  | 'last_created_token' {
  if (subj.includes('enchanted creature') || subj.includes('equipped creature')) {
    return 'attached_host';
  }
  if (subj.includes('target')) return 'target';
  if (subj.includes('each creature')) return 'own_creatures';
  if (subj === 'it') {
    const lastEff = priorEffects[priorEffects.length - 1];
    if (lastEff?.type === 'CREATE_TOKEN') return 'last_created_token';
    const referencesTarget = priorEffects.some(
      (e) =>
        e.type === 'RETURN_FROM_GRAVEYARD' ||
        e.type === 'TAP_TARGET' ||
        e.type === 'UNTAP_TARGET' ||
        e.type === 'GAIN_CONTROL_TARGET' ||
        (e.type === 'PUMP_PT' && e.scope === 'target') ||
        (e.type === 'ADD_COUNTER' && e.scope === 'target')
    );
    if (referencesTarget) return 'target';
  }
  return 'self';
}

function parseCostPart(costText: string): ActivationCost {
  const cost: ActivationCost = {};
  const normalizedLoyalty = costText.trim().replace(/\u2212/g, '-');

  if (/^[+-]\d+$|^0$/.test(normalizedLoyalty)) {
    cost.loyaltyDelta = parseInt(normalizedLoyalty, 10);
    cost.sorcerySpeedOnly = true;
    return cost;
  }

  const parts = costText.split(',').map((p) => p.trim());
  const manaTokens: string[] = [];

  for (const part of parts) {
    if (part === '{T}' || /^tap$/i.test(part)) {
      cost.tapSelf = true;
    } else if (/^sacrifice\b/i.test(part)) {
      cost.sacrificeSelf = true;
    } else if (/^pay\s+(\d+)\s+life$/i.test(part)) {
      const m = part.match(/^pay\s+(\d+)\s+life$/i);
      if (m) cost.payLife = parseInt(m[1], 10);
    } else if (/^discard a card$/i.test(part)) {
      cost.discardCard = true;
    } else if (/^remove\s+/i.test(part)) {
      const rm = part.match(
        /^remove\s+(a|an|one|two|three|four|five|\d+)(?:\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?))?\s+counters?\s+from\s+~$/i
      );
      if (rm) {
        cost.removeCounter = {
          count: parseCountWord(rm[1], 1),
          counterType: rm[2] ? normalizeCounterType(rm[2]) : undefined,
        };
      }
    } else if (/^\{[^}]+\}/.test(part)) {
      manaTokens.push(part);
    }
  }

  if (manaTokens.length > 0) {
    cost.manaCost = manaTokens.join('');
  }

  return cost;
}

function parseTriggerHeader(
  line: string
): { trigger: TriggerEvent; effectBody: string } | null {
  const stripped = line
    .replace(/^(?:\{TK\})+\s*—\s*/i, '')
    .replace(/^[A-Za-z0-9'\s-]+\s+—\s+/, '');
  const selfRef = '(?:~|this\\s+(?:land|creature|artifact|enchantment|permanent|planeswalker|equipment|card))';

  const patterns: Array<{ regex: RegExp; trigger: TriggerEvent }> = [
    {
      regex: /^at\s+end\s+of\s+combat,\s*(.+)$/i,
      trigger: 'ON_END_STEP',
    },
    {
      regex: /^when\s+you\s+cast\s+(?:this\s+spell|~),\s*(.+)$/i,
      trigger: 'ON_CAST_SELF',
    },
    {
      regex: new RegExp(
        `^(?:when|whenever)\\s+${selfRef}\\s+enters(?:\\s+the\\s+battlefield)?(?:\\s+or\\s+leaves\\s+the\\s+battlefield)?,\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_ETB',
    },
    {
      regex: new RegExp(`^when\\s+you\\s+cycle\\s+${selfRef},\\s*(.+)$`, 'i'),
      trigger: 'ON_CYCLE_SELF',
    },
    {
      regex:
        /^whenever\s+a\s+creature\s+you\s+control\s+without\s+flying\s+dies,\s*(.+)$/i,
      trigger: 'ON_OWN_NONFLYING_CREATURE_DIES',
    },
    {
      regex:
        /^whenever\s+a\s+creature\s+you\s+control\s+leaves\s+the\s+battlefield,\s*(.+)$/i,
      trigger: 'ON_OWN_CREATURE_LEAVES_WITH_COUNTERS',
    },
    {
      regex: new RegExp(`^(?:when|whenever)\\s+${selfRef}\\s+leaves\\s+the\\s+battlefield,\\s*(.+)$`, 'i'),
      trigger: 'ON_LEAVE_BATTLEFIELD',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+combat\s+on\s+your\s+turn,\s*(.+)$/i,
      trigger: 'ON_BEGIN_COMBAT',
    },
    {
      regex: new RegExp(
        `^when\\s+${selfRef}\\s+is\\s+put\\s+into\\s+a\\s+graveyard\\s+from\\s+the\\s+battlefield,\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_LEAVE_TO_GRAVEYARD',
    },
    {
      regex:
        /^whenever\s+(?:(?:~|this\s+creature)\s+or\s+)?another\s+(?:nontoken\s+)?(?:[a-z]+\s+)?creature(?:\s+you\s+control)?\s+dies,\s*(.+)$/i,
      trigger: 'ON_ANY_CREATURE_DIES',
    },
    {
      regex: new RegExp(`^(?:when|whenever)\\s+${selfRef}\\s+dies,\\s*(.+)$`, 'i'),
      trigger: 'ON_DIES',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+attacks(?:\\s+or\\s+blocks)?,\\s*(.+)$`, 'i'),
      trigger: 'ON_ATTACK',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+becomes\\s+blocked\\s+by\\s+[^,]+,\\s*(.+)$`, 'i'),
      trigger: 'ON_BECOMES_BLOCKED_BY_CREATURE',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+becomes\\s+blocked,\\s*(.+)$`, 'i'),
      trigger: 'ON_BECOMES_BLOCKED',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+is\\s+dealt\\s+damage,\\s*(.+)$`, 'i'),
      trigger: 'ON_DEALT_DAMAGE',
    },
    {
      regex: new RegExp(
        `^whenever\\s+${selfRef}\\s+becomes\\s+the\\s+target\\s+of\\s+a\\s+spell(?:\\s+or\\s+ability)?\\s+you\\s+control(?:\\s+for\\s+the\\s+first\\s+time\\s+each\\s+turn)?,\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_TARGETED_BY_OWN_SPELL',
    },
    {
      regex: new RegExp(
        `^whenever\\s+${selfRef}\\s+becomes\\s+the\\s+target\\s+of\\s+a\\s+spell(?:\\s+or\\s+ability)?\\s+an\\s+opponent\\s+controls,\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_TARGETED_BY_OPPONENT',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+becomes\\s+tapped,\\s*(.+)$`, 'i'),
      trigger: 'ON_BECOMES_TAPPED',
    },
    {
      regex: /^whenever\s+you\s+tap\s+a\s+land\s+for\s+mana,\s*(.+)$/i,
      trigger: 'ON_TAP_LAND_FOR_MANA',
    },
    {
      regex: /^whenever\s+(?:equipped|enchanted)\s+creature\s+deals\s+(?:combat\s+)?damage\s+to\s+(?:a\s+player|an\s+opponent),\s*(.+)$/i,
      trigger: 'ON_EQUIPPED_COMBAT_DAMAGE',
    },
    {
      regex: new RegExp(
        `^whenever\\s+(?:${selfRef}(?:\\s+or\\s+an\\s+enchanted\\s+creature\\s+you\\s+control)?)\\s+deals\\s+(?:combat\\s+)?damage\\s+to\\s+(?:a\\s+player|an\\s+opponent),\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_COMBAT_DAMAGE_PLAYER',
    },
    {
      regex: /^whenever\s+you\s+cast\s+(?:or\s+copy\s+)?an?\s+instant\s+or\s+sorcery\s+spell,\s*(.+)$/i,
      trigger: 'ON_CAST_INSTANT_SORCERY',
    },
    {
      regex: /^whenever\s+you\s+cast\s+a\s+noncreature\s+spell,\s*(.+)$/i,
      trigger: 'ON_CAST_NONCREATURE',
    },
    {
      regex: /^whenever\s+you\s+cast\s+a\s+spell,\s*(.+)$/i,
      trigger: 'ON_CAST_ANY_SPELL',
    },
    {
      regex: /^whenever\s+an\s+opponent\s+casts\s+[^,]*spell,\s*(.+)$/i,
      trigger: 'ON_OPPONENT_CAST_SPELL',
    },
    {
      regex:
        /^whenever\s+a\s+land\s+(?:you\s+control\s+)?enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?,\s*(.+)$/i,
      trigger: 'ON_LANDFALL',
    },
    {
      regex:
        /^whenever\s+(?:~\s+or\s+another\s+enchantment|an\s+enchantment)\s+(?:you\s+control\s+)?enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?,\s*(.+)$/i,
      trigger: 'ON_ENCHANTMENT_ETB',
    },
    {
      regex:
        /^whenever\s+(?:~\s+or\s+)?another\s+creature\s+(?:you\s+control\s+)?enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?,\s*(.+)$/i,
      trigger: 'ON_OTHER_CREATURE_ETB',
    },
    {
      regex: /^whenever\s+you\s+gain\s+life,\s*(.+)$/i,
      trigger: 'ON_GAIN_LIFE',
    },
    {
      regex: /^whenever\s+you\s+draw\s+a\s+card,\s*(.+)$/i,
      trigger: 'ON_DRAW_CARD',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+your\s+upkeep,\s*(.+)$/i,
      trigger: 'ON_UPKEEP',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+each\s+(?:player's\s+)?upkeep,\s*(.+)$/i,
      trigger: 'ON_EACH_UPKEEP',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+your\s+end\s+step,\s*(.+)$/i,
      trigger: 'ON_END_STEP',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+each\s+(?:player's\s+)?end\s+step,\s*(.+)$/i,
      trigger: 'ON_EACH_END_STEP',
    },
    // Multi-type cast/enter/die triggers with serial commas ("Whenever a player casts an artifact, instant, or sorcery spell, ...")
    {
      regex: /^whenever\s+(?:a\s+player|you|an\s+opponent)\s+casts\s+[^.]+\s+spell,\s*(.+)$/i,
      trigger: 'ON_CAST_ANY_SPELL',
    },
    // General fallback for any genuine MTG triggered ability ("When/Whenever/At the beginning of ..., <effect>")
    // Prevents non-ETB triggers from ever misclassifying as ON_ETB!
    {
      regex: /^(?:when|whenever|at\s+the\s+beginning\s+of)\s+[^,]+,\s*(.+)$/i,
      trigger: 'ON_CUSTOM_TRIGGER',
    },
  ];

  for (const p of patterns) {
    const m = stripped.match(p.regex);
    if (m) {
      return { trigger: p.trigger, effectBody: m[1].trim() };
    }
  }
  return null;
}

function parseCharacteristicPt(line: string): DynamicStatSource | null {
  const m = line.match(
    /power and toughness are each equal to the number of ([a-z\s]+?) (?:you control|in your graveyard)/i
  );
  if (!m) return null;
  const what = m[1].trim().toLowerCase();
  if (what.includes('swamp')) return 'Swamp';
  if (what.includes('plains')) return 'Plains';
  if (what.includes('island')) return 'Island';
  if (what.includes('mountain')) return 'Mountain';
  if (what.includes('forest')) return 'Forest';
  if (what.includes('land')) return 'lands';
  if (what.includes('creature')) return 'creatures';
  if (what.includes('instant') || what.includes('sorcery')) return 'graveyard_spells';
  if (what.includes('card')) return 'graveyard_cards';
  return null;
}

/**
 * Compiles any MTGJSON `AtomicCard` across Magic's history into modular `ParsedAbility[]`.
 */
export function parseCardOracle(card: AtomicCard): ParsedAbility[] {
  const allLines = normalizeOracleLines(card);
  let abilityCounter = 1;
  const nextId = () => `ab_${abilityCounter++}`;

  // Split multi-face cards (Split, Adventure, MDFC, Battle, Room, Transform) on '//'
  // so each face compiles using its own face card types (e.g., Equipment // Sorcery Adventure).
  if (allLines.some((l) => l.trim() === '//')) {
    const faceLineGroups: string[][] = [[]];
    for (const l of allLines) {
      if (l.trim() === '//') {
        faceLineGroups.push([]);
      } else {
        faceLineGroups[faceLineGroups.length - 1].push(l);
      }
    }
    const typeSegments = (card.type ?? '').split('//').map((s) => s.trim());
    const KNOWN_CARD_TYPES = [
      'Instant',
      'Sorcery',
      'Creature',
      'Artifact',
      'Enchantment',
      'Land',
      'Planeswalker',
      'Battle',
    ];
    const merged: ParsedAbility[] = [];
    for (let i = 0; i < faceLineGroups.length; i++) {
      const faceLines = faceLineGroups[i];
      if (faceLines.length === 0) continue;
      const seg = typeSegments[i] ?? typeSegments[0] ?? '';
      let segTypes = KNOWN_CARD_TYPES.filter((t) =>
        new RegExp(`\\b${t}\\b`, 'i').test(seg.split('—')[0] ?? seg)
      );
      if (
        i > 0 &&
        !typeSegments[i] &&
        faceLines.some(
          (l) =>
            /^as\s+~\s+enters,\s+you\s+may\s+pay\s+\d+\s+life\./i.test(l) ||
            /^~\s+enters(?:\s+the\s+battlefield)?\s+tapped/i.test(l) ||
            /^\{T\}:\s*Add\s+/i.test(l)
        )
      ) {
        segTypes = ['Land'];
      }
      const faceSubtypesRaw = seg.includes('—') ? seg.split('—')[1].trim().split(/\s+/).filter(Boolean) : card.subtypes;
      const faceCard: AtomicCard = {
        ...card,
        types: segTypes.length > 0 ? segTypes : card.types,
        subtypes: faceSubtypesRaw,
        // Only carry top-level card.keywords once on the first face to avoid duplicates
        keywords: i === 0 ? card.keywords : [],
      };
      merged.push(...parseSingleFaceOracle(faceCard, faceLines, nextId));
    }
    return merged;
  }

  return parseSingleFaceOracle(card, allLines, nextId);
}

function parseSingleFaceOracle(
  card: AtomicCard,
  lines: string[],
  nextId: () => string
): ParsedAbility[] {
  const abilities: ParsedAbility[] = [];
  const isInstantOrSorcery =
    card.types.includes('Instant') || card.types.includes('Sorcery');

  const collectedKeywords = new Set<string>(
    (card.keywords ?? []).map(
      (k) => k.charAt(0).toUpperCase() + k.slice(1).toLowerCase()
    )
  );

  // Extract universal alt/additional cost & special keyword lines first
  // (Kicker, Flashback, Cycling, Typecycling, Evoke, Dash, Blitz, Unearth, Escape, Jump-start,
  //  Buyback, Madness, Foretell, Plot, Suspend, Morph, Megamorph, Disguise, Crew, Saddle, Outlast)
  const remainingLines: string[] = [];
  for (const line of lines) {
    const kickerMatch = line.match(/^(?:multi)?kicker(?:\s+[—-]|\s+)(\{[^}]+\}(?:\{[^}]+\})*.*)$/i);
    if (kickerMatch) {
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_kicker',
        rawText: line,
        altCost: kickerMatch[1].match(/^(?:\{[^}]+\})+/)?.[0] ?? kickerMatch[1],
        effects: [],
      });
      continue;
    }

    const flashbackMatch = line.match(/^flashback(?:\s*[—-]\s*|\s+)(\{[^}]+\}(?:\{[^}]+\})*)(?:,\s*.+)?\.?$/i);
    if (flashbackMatch) {
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_flashback',
        rawText: line,
        altCost: flashbackMatch[1],
        effects: [],
      });
      continue;
    }

    const recoverMatch = line.match(/^recover(?:\s*[—-]\s*|\s+)(.+)$/i);
    if (recoverMatch) {
      collectedKeywords.add('Recover');
      abilities.push({
        id: nextId(),
        kind: 'static_rule',
        rawText: line,
        effects: [],
      });
      continue;
    }

    // Class enchantment level headers ("{2}{G}: Level 2", "Level 2")
    if (/^(?:\{[^}]+\}(?:\{[^}]+\})*:\s*)?level\s+\d+$/i.test(line)) {
      abilities.push({
        id: nextId(),
        kind: 'static_rule',
        rawText: line,
        effects: [],
      });
      continue;
    }

    const evokeMatch = line.match(/^evoke\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (evokeMatch) {
      collectedKeywords.add('Evoke');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_evoke',
        rawText: line,
        altCost: evokeMatch[1],
        effects: [],
      });
      continue;
    }

    const dashMatch = line.match(/^dash\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (dashMatch) {
      collectedKeywords.add('Dash');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_dash',
        rawText: line,
        altCost: dashMatch[1],
        effects: [],
      });
      continue;
    }

    const blitzMatch = line.match(/^blitz\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (blitzMatch) {
      collectedKeywords.add('Blitz');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_blitz',
        rawText: line,
        altCost: blitzMatch[1],
        effects: [],
      });
      continue;
    }

    const unearthMatch = line.match(/^unearth\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (unearthMatch) {
      collectedKeywords.add('Unearth');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_unearth',
        rawText: line,
        altCost: unearthMatch[1],
        effects: [],
      });
      continue;
    }

    const escapeMatch = line.match(
      /^escape\s*[—-]\s*(\{[^}]+\}(?:\{[^}]+\})*),\s*exile\s+(one|two|three|four|five|six|\d+)\s+other\s+cards?\s+from\s+your\s+graveyard\.?$/i
    );
    if (escapeMatch) {
      collectedKeywords.add('Escape');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_escape',
        rawText: line,
        altCost: escapeMatch[1],
        altParam: parseCountWord(escapeMatch[2], 3),
        effects: [],
      });
      continue;
    }

    if (/^jump-start$/i.test(line)) {
      collectedKeywords.add('Jump-start');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_jump_start',
        rawText: line,
        effects: [],
      });
      continue;
    }

    const buybackMatch = line.match(/^buyback\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (buybackMatch) {
      collectedKeywords.add('Buyback');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_buyback',
        rawText: line,
        altCost: buybackMatch[1],
        effects: [],
      });
      continue;
    }

    const madnessMatch = line.match(/^madness\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (madnessMatch) {
      collectedKeywords.add('Madness');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_madness',
        rawText: line,
        altCost: madnessMatch[1],
        effects: [],
      });
      continue;
    }

    const foretellMatch = line.match(/^foretell\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (foretellMatch) {
      collectedKeywords.add('Foretell');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_foretell',
        rawText: line,
        altCost: foretellMatch[1],
        effects: [],
      });
      continue;
    }

    const plotMatch = line.match(/^plot\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (plotMatch) {
      collectedKeywords.add('Plot');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_plot',
        rawText: line,
        altCost: plotMatch[1],
        effects: [],
      });
      continue;
    }

    const suspendMatch = line.match(
      /^suspend\s+(\d+)\s*[—-]\s*(\{[^}]+\}(?:\{[^}]+\})*)$/i
    );
    if (suspendMatch) {
      collectedKeywords.add('Suspend');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_suspend',
        rawText: line,
        altParam: parseInt(suspendMatch[1], 10),
        altCost: suspendMatch[2],
        effects: [],
      });
      continue;
    }

    const morphMatch = line.match(/^(?:mega)?morph\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (morphMatch) {
      collectedKeywords.add(line.toLowerCase().startsWith('mega') ? 'Megamorph' : 'Morph');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_morph',
        rawText: line,
        altCost: morphMatch[1],
        effects: [],
      });
      continue;
    }

    const disguiseMatch = line.match(/^disguise\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (disguiseMatch) {
      collectedKeywords.add('Disguise');
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_disguise',
        rawText: line,
        altCost: disguiseMatch[1],
        effects: [],
      });
      continue;
    }

    const typecyclingMatch = line.match(
      /^(basic land|plains|island|swamp|mountain|forest|land|wizard|sliver)cycling\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i
    );
    if (typecyclingMatch) {
      const rawType = typecyclingMatch[1].toLowerCase();
      abilities.push({
        id: nextId(),
        kind: 'hand_typecycling',
        rawText: line,
        altCost: typecyclingMatch[2],
        typecyclingFilter: rawType,
        effects: [],
      });
      continue;
    }

    const cyclingMatch = line.match(/^cycling\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (cyclingMatch) {
      abilities.push({
        id: nextId(),
        kind: 'hand_cycling',
        rawText: line,
        altCost: cyclingMatch[1],
        effects: [{ type: 'DRAW_CARDS', count: 1 }],
      });
      continue;
    }

    const crewMatch = line.match(/^crew\s+(\d+)$/i);
    if (crewMatch) {
      collectedKeywords.add(`Crew ${crewMatch[1]}`);
      abilities.push({
        id: nextId(),
        kind: 'activated_crew',
        rawText: line,
        altParam: parseInt(crewMatch[1], 10),
        effects: [],
      });
      continue;
    }

    const saddleMatch = line.match(/^saddle\s+(\d+)$/i);
    if (saddleMatch) {
      collectedKeywords.add(`Saddle ${saddleMatch[1]}`);
      abilities.push({
        id: nextId(),
        kind: 'activated_saddle',
        rawText: line,
        altParam: parseInt(saddleMatch[1], 10),
        effects: [],
      });
      continue;
    }

    const outlastMatch = line.match(/^outlast\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (outlastMatch) {
      collectedKeywords.add('Outlast');
      abilities.push({
        id: nextId(),
        kind: 'activated_outlast',
        rawText: line,
        cost: {
          manaCost: outlastMatch[1],
          tapSelf: true,
          sorcerySpeedOnly: true,
        },
        effects: [{ type: 'ADD_COUNTER', counterType: '+1/+1', count: 1, scope: 'self' }],
      });
      continue;
    }

    // Additional parameterized WotC cost keywords (Miracle, Overload, Cleave, Ninjutsu, Spectacle, Prowl, Entwine, Surge, Bestow, Disturb, Embalm, Eternalize, Encore, Scavenge, Transmute, Emerge, Squad, Offspring, Echo, Cumulative upkeep, Level up, Reconfigure)
    const extraCostKwMatch = line.match(
      /^(miracle|overload|cleave|ninjutsu|spectacle|prowl|entwine|surge|bestow|disturb|embalm|eternalize|encore|scavenge|transmute|emerge|squad|offspring|echo|cumulative\s+upkeep|level\s+up|reconfigure)\s+(?:\{[^}]+\}|—).+$/i
    );
    if (extraCostKwMatch) {
      const kwName =
        extraCostKwMatch[1].charAt(0).toUpperCase() +
        extraCostKwMatch[1].slice(1).toLowerCase();
      collectedKeywords.add(kwName);
      abilities.push({
        id: nextId(),
        kind: 'static_rule',
        rawText: line,
        effects: [],
      });
      continue;
    }

    remainingLines.push(line);
  }

  // Instant / Sorcery compilation (including Modal "Choose one —", "Choose two —", "Choose one or more —", "Choose up to two —", "Choose X —", "Choose three. You may choose the same mode more than once.", "An opponent chooses one —")
  if (isInstantOrSorcery) {
    const modalHeaderIdx = remainingLines.findIndex((l) =>
      /^(?:an\s+opponent\s+)?chooses?\s+(?:up\s+to\s+)?(?:one(?:\s+or\s+(?:more|both))?|two|three|four|five|x|\d+)(?:\s*—|\.)/i.test(
        l
      )
    );
    const isModal =
      modalHeaderIdx >= 0 && remainingLines.some((l) => l.startsWith('•'));
    if (isModal) {
      const modes: SpellMode[] = [];
      const headerParts: string[] = [];
      for (let i = 0; i < remainingLines.length; i++) {
        const l = remainingLines[i];
        if (l.startsWith('•')) {
          const modeText = l.replace(/^•\s*/, '').trim();
          modes.push({
            label: modeText.replace(/~/g, card.name),
            targets: inferTargetRequirements(modeText),
            effects: parseEffectClauses(modeText),
          });
        } else if (i >= modalHeaderIdx) {
          headerParts.push(l);
        }
      }
      const modalConfig = parseModalHeader(headerParts.join(' '), modes.length);
      abilities.push({
        id: nextId(),
        kind: 'spell_effect',
        rawText: remainingLines.join('\n'),
        modes,
        modalConfig,
        effects: [],
      });
      return abilities;
    }

    const spellEffectLines: string[] = [];
    for (const line of remainingLines) {
      const cleanedLine = line.replace(/\.$/, '').trim();
      const lLower = cleanedLine.toLowerCase();
      if (
        OFFICIAL_KEYWORD_ABILITIES.has(lLower) ||
        /^affinity\s+for\s+/i.test(lLower) ||
        /^protection\s+from\s+/i.test(lLower) ||
        /^replicate\s+\{/i.test(lLower) ||
        /^(?:prowl|overload|cleave|spectacle|surge|plot|foretell|madness|miracle|buyback|entwine|awaken|freerunning)\s+\{/i.test(lLower) ||
        /^dredge\s+\d+$/i.test(lLower)
      ) {
        collectedKeywords.add(
          cleanedLine.charAt(0).toUpperCase() + cleanedLine.slice(1)
        );
      } else if (
        /^~\s+can't\s+be\s+countered$/i.test(lLower) ||
        /^~\s+has\s+flash\s+as\s+long\s+as\b/i.test(lLower) ||
        /^a\s+deck\s+can\s+have\s+any\s+number\s+of\s+cards\s+named\s+~/i.test(lLower) ||
        /^as\s+an\s+additional\s+cost\s+to\s+cast\s+~/i.test(lLower) ||
        /^(?:if\s+[^,]+,\s+)?you\s+may\s+(?:pay|discard|exile|return)\s+.+\s+rather\s+than\s+pay\s+~'s\s+mana\s+cost/i.test(lLower) ||
        /^if\s+you\s+control\s+a\s+commander,\s+you\s+may\s+cast\s+~\s+without\s+paying\s+its\s+mana\s+cost/i.test(lLower) ||
        /^if\s+[^,]+,\s+you\s+may\s+pay\s+\{[^}]+\}\s+rather\s+than\s+pay\s+~'s\s+mana\s+cost/i.test(lLower) ||
        /^strive\s+—/i.test(lLower) ||
        /^cast\s+~\s+only\s+(?:during|before|after)\s+/i.test(lLower) ||
        /^splice\s+onto\s+[a-z]+\s+\{/i.test(lLower) ||
        /^(?:this\s+spell|~)\s+costs\s+/i.test(lLower)
      ) {
        abilities.push({
          id: nextId(),
          kind: 'static_rule',
          rawText: line,
          effects: [],
        });
      } else if (/^when\s+you\s+cycle\s+(?:this\s+card|~),\s*(.+)$/i.test(cleanedLine)) {
        const cycM = cleanedLine.match(/^when\s+you\s+cycle\s+(?:this\s+card|~),\s*(.+)$/i)!;
        const cycBody = cycM[1].trim();
        abilities.push({
          id: nextId(),
          kind: 'triggered',
          trigger: 'ON_CYCLE_SELF',
          rawText: line,
          targets: inferTargetRequirements(cycBody),
          effects: parseEffectClauses(cycBody),
        });
      } else if (line.includes(':') && /^\{/.test(line.trim())) {
        // Activated ability on an Instant/Sorcery in graveyard (e.g. Hammer of Bogardan)
        const cIdx = line.indexOf(':');
        const costRaw = line.slice(0, cIdx).trim();
        const effRaw = line.slice(cIdx + 1).trim();
        abilities.push({
          id: nextId(),
          kind: 'activated',
          rawText: line,
          cost: parseCostPart(costRaw),
          targets: inferTargetRequirements(effRaw),
          effects: parseEffectClauses(effRaw),
        });
      } else {
        spellEffectLines.push(line);
      }
    }
    if (collectedKeywords.size > 0) {
      abilities.push({
        id: nextId(),
        kind: 'static_keyword',
        rawText: Array.from(collectedKeywords).join(', '),
        keywords: Array.from(collectedKeywords),
        effects: [],
      });
    }
    if (spellEffectLines.length > 0) {
      const joined = spellEffectLines.join('. ');
      const effects = parseEffectClauses(joined);
      abilities.push({
        id: nextId(),
        kind: 'spell_effect',
        rawText: joined,
        targets: inferTargetRequirements(joined),
        effects,
      });
    }
    return abilities;
  }

  // Permanent cards (Lands, Creatures, Artifacts, Equipment, Enchantments, Auras, Sagas, Planeswalkers)
  for (let li = 0; li < remainingLines.length; li++) {
    const line = remainingLines[li];
    const effLine = !card.subtypes?.includes('Saga')
      ? line.replace(/^[A-Za-z][A-Za-z0-9\s-]{1,22}\s+—\s+/, '')
      : line;
    // 1. Aura Enchant target requirement ("Enchant creature", "Enchant artifact", "Enchant permanent", "Enchant creature you control", etc.)
    const enchantMatch = effLine.match(/^enchant\s+(.+?)\.?$/i);
    if (enchantMatch) {
      const targetDesc = enchantMatch[1].trim().toLowerCase();
      const auraCriteria: TargetCriteria = { zone: 'battlefield' };
      if (targetDesc.includes('you control')) auraCriteria.controller = 'self';
      else if (
        targetDesc.includes("you don't control") ||
        targetDesc.includes('an opponent controls')
      ) {
        auraCriteria.controller = 'opponent';
      }
      if (targetDesc.includes('nonland')) auraCriteria.excludeTypes = ['Land'];

      if (targetDesc.includes('artifact or enchantment')) {
        auraCriteria.cardTypes = ['Artifact', 'Enchantment'];
      } else if (targetDesc.includes('artifact or creature')) {
        auraCriteria.cardTypes = ['Artifact', 'Creature'];
      } else if (targetDesc.includes('creature or planeswalker')) {
        auraCriteria.cardTypes = ['Creature', 'Planeswalker'];
      } else if (targetDesc.includes('creature')) {
        auraCriteria.cardTypes = ['Creature'];
      } else if (targetDesc.includes('artifact')) {
        auraCriteria.cardTypes = ['Artifact'];
      } else if (targetDesc.includes('enchantment')) {
        auraCriteria.cardTypes = ['Enchantment'];
      } else if (targetDesc.includes('planeswalker')) {
        auraCriteria.cardTypes = ['Planeswalker'];
      } else if (/\bland\b/.test(targetDesc) && !targetDesc.includes('nonland')) {
        auraCriteria.cardTypes = ['Land'];
      }

      abilities.push({
        id: nextId(),
        kind: 'spell_effect',
        rawText: line,
        targets: [
          {
            criteria: auraCriteria,
            label: `Select target ${enchantMatch[1].trim()} to enchant`,
          },
        ],
        effects: [{ type: 'ATTACH_TO_TARGET' }],
      });
      continue;
    }

    // 2. Equip <cost> ("Equip {1}", "Equip {3}")
    const equipMatch = effLine.match(/^equip\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (equipMatch) {
      abilities.push({
        id: nextId(),
        kind: 'activated',
        rawText: line,
        cost: { manaCost: equipMatch[1], sorcerySpeedOnly: true },
        targets: [
          {
            criteria: {
              zone: 'battlefield',
              cardTypes: ['Creature'],
              controller: 'self',
            },
            label: 'Select creature you control to equip',
          },
        ],
        effects: [{ type: 'ATTACH_TO_TARGET' }],
      });
      continue;
    }

    // 3. Static Equipped / Enchanted creature modifier:
    // - "Equipped creature gets +3/+0 and has trample and lifelink."
    // - "Enchanted creature can't attack or block."
    // - "Enchanted land has \"At the beginning of your upkeep, ...\""
    // - "As long as ..., ~ has \"When ~ enters, ...\""
    if (/^you\s+control\s+enchanted\s+creature\.?$/i.test(effLine)) {
      abilities.push({
        id: nextId(),
        kind: 'static_attachment',
        rawText: line,
        attachmentEffect: {
          power: 0,
          toughness: 0,
          keywords: [],
          controlsEnchantedCreature: true,
        },
        effects: [],
      });
      continue;
    }

    if (/^(?:equipped|enchanted)\s+creature\s+can't\s+attack\s+or\s+block\.?$/i.test(effLine)) {
      abilities.push({
        id: nextId(),
        kind: 'static_attachment',
        rawText: line,
        attachmentEffect: {
          power: 0,
          toughness: 0,
          keywords: [],
          cantAttackOrBlock: true,
        },
        effects: [],
      });
      continue;
    }

    const grantedQuotedOnlyMatch = effLine.match(
      /^(?:(?:equipped|enchanted)\s+(?:creature|land|permanent)|commander\s+creatures\s+you\s+own|(?:other\s+)?creatures\s+you\s+control|as\s+long\s+as\s+[^,]+,\s+(?:~|it))\s+(?:has|have)\s+"([^"]+)"\.?$/i
    );
    if (grantedQuotedOnlyMatch) {
      const grantedText = grantedQuotedOnlyMatch[1].trim();
      if (/^(?:equipped|enchanted)/i.test(effLine)) {
        abilities.push({
          id: nextId(),
          kind: 'static_attachment',
          rawText: line,
          attachmentEffect: {
            power: 0,
            toughness: 0,
            keywords: [],
            grantedAbilityText: grantedText,
          },
          effects: [],
        });
      }
      if (grantedText.includes(':') && !/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(grantedText)) {
        const cIdx = grantedText.indexOf(':');
        const gCost = parseCostPart(grantedText.slice(0, cIdx).trim());
        const gEffRaw = grantedText.slice(cIdx + 1).trim();
        abilities.push({
          id: nextId(),
          kind: 'activated',
          rawText: grantedText,
          cost: gCost,
          targets: inferTargetRequirements(gEffRaw),
          effects: parseEffectClauses(gEffRaw),
        });
      } else {
        const gTrig = parseTriggerHeader(grantedText);
        if (gTrig) {
          abilities.push({
            id: nextId(),
            kind: 'triggered',
            trigger: gTrig.trigger,
            rawText: grantedText,
            targets: inferTargetRequirements(gTrig.effectBody),
            effects: parseEffectClauses(gTrig.effectBody),
          });
        }
      }
      continue;
    }

    const attachBuffMatch = effLine.match(
      /^(?:(during\s+your\s+turn|as\s+long\s+as\s+[^,]+),\s+)?(?:(?:equipped|enchanted)\s+creature|it)\s+gets\s+([+-]\d+)\/([+-]\d+)(?:\s+for\s+each\s+([^.,]+))?(?:\s+as\s+long\s+as\s+[^.]+(?:\.\s*otherwise,\s+it\s+can't\s+attack\s+or\s+block)?)?(?:(?:,\s+has|\s+and\s+has)\s+(.+?)|(\s+and\s+attacks\s+each\s+combat\s+if\s+able)|(?:,\s+can't\s+block,\s+and\s+is\s+an?\s+[A-Z][a-z]+)|(?:\s+and\s+(?:is\s+(?:white|blue|black|red|green|colorless)|is\s+every\s+creature\s+type|is\s+an?\s+[A-Z][a-z]+(?:\s+in\s+addition\s+to\s+its\s+other\s+types)?|can't\s+attack(?:\s+or\s+block)?|can't\s+block|can't\s+be\s+blocked(?:\s+except\s+by\s+[^.]+)?|doesn't\s+untap\s+[^.]+)))?\.?$/i
    );
    if (
      attachBuffMatch &&
      (/^(?:during\s+your\s+turn,\s+)?(?:equipped|enchanted)\s+creature/i.test(effLine) ||
        /^as\s+long\s+as\s+(?:equipped|enchanted)\s+creature/i.test(effLine))
    ) {
      const prefix = (attachBuffMatch[1] ?? '').toLowerCase();
      const onlyDuringOwnTurn = prefix === 'during your turn';
      const condText = prefix.startsWith('as long as ') ? prefix.slice(11).trim() : '';
      const condition = condText ? parseBoardCondition(condText) : null;
      const power = parseInt(attachBuffMatch[2], 10);
      const toughness = parseInt(attachBuffMatch[3], 10);
      const scaleRaw = (attachBuffMatch[4] ?? '').toLowerCase();
      let scaleBy: DynamicStatSource | 'colors_controlled' | undefined;
      if (scaleRaw.includes('color among permanents')) scaleBy = 'colors_controlled';
      else if (scaleRaw.includes('land')) scaleBy = 'lands';
      else if (scaleRaw.includes('creature')) scaleBy = 'creatures';
      const rawTail = attachBuffMatch[5]?.trim() ?? '';
      const attacksEachCombat = Boolean(attachBuffMatch[6]);
      const quotedMatch = rawTail.match(/"([^"]+)"/);
      const grantedAbilityText = quotedMatch?.[1];
      const kwSource = rawTail
        .replace(/"[^"]+"/g, '')
        .replace(/,?\s+and\s+is\s+.+$/i, '')
        .trim();
      const kws = kwSource
        ? kwSource
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .filter(
              (s) =>
                OFFICIAL_KEYWORD_ABILITIES.has(s.toLowerCase()) ||
                /^protection\s+from\s+/i.test(s)
            )
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : [];
      abilities.push({
        id: nextId(),
        kind: 'static_attachment',
        rawText: line,
        attachmentEffect: {
          power,
          toughness,
          keywords: kws,
          onlyDuringOwnTurn,
          ...(attacksEachCombat ? { attacksEachCombat: true } : {}),
          ...(condition ? { condition } : {}),
          ...(scaleBy ? { scaleBy } : {}),
          ...(grantedAbilityText ? { grantedAbilityText } : {}),
        },
        effects: [],
      });
      // If equipment/aura grants a quoted activated or triggered ability (e.g. Heartseeker, Snake Umbra, Avarice Amulet), also parse it!
      if (grantedAbilityText) {
        if (grantedAbilityText.includes(':') && !/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(grantedAbilityText)) {
          const cIdx = grantedAbilityText.indexOf(':');
          const gCost = parseCostPart(grantedAbilityText.slice(0, cIdx).trim());
          const gEffRaw = grantedAbilityText.slice(cIdx + 1).trim();
          abilities.push({
            id: nextId(),
            kind: 'activated',
            rawText: grantedAbilityText,
            cost: gCost,
            targets: inferTargetRequirements(gEffRaw),
            effects: parseEffectClauses(gEffRaw),
          });
        } else {
          const gTrig = parseTriggerHeader(grantedAbilityText);
          if (gTrig) {
            abilities.push({
              id: nextId(),
              kind: 'triggered',
              trigger: gTrig.trigger,
              rawText: grantedAbilityText,
              targets: inferTargetRequirements(gTrig.effectBody),
              effects: parseEffectClauses(gTrig.effectBody),
            });
          }
        }
      }
      continue;
    }

    // 4. Saga Chapters ("I, II — Create...", "III — Knights you control...")
    const sagaMatch = line.match(/^([IVX,\s]+)\s*—\s*(.+)$/);
    if (sagaMatch && card.subtypes?.includes('Saga')) {
      const chapters = sagaMatch[1]
        .split(',')
        .map((r) => ROMAN_TO_CHAPTER[r.trim()])
        .filter((n): n is number => Boolean(n));
      if (chapters.length > 0) {
        const body = sagaMatch[2].trim();
        abilities.push({
          id: nextId(),
          kind: 'triggered',
          trigger: 'ON_SAGA_CHAPTER',
          sagaChapters: chapters,
          rawText: line,
          targets: inferTargetRequirements(body),
          effects: parseEffectClauses(body),
        });
        continue;
      }
    }

    // 5. Characteristic-defining */* stats ("~'s power and toughness are each equal to...")
    const charPt = parseCharacteristicPt(line);
    if (charPt) {
      abilities.push({
        id: nextId(),
        kind: 'characteristic_pt',
        rawText: line,
        dynamicPtSource: charPt,
        effects: [],
      });
      continue;
    }

    // 6a. Combined enters tapped WITH counters ("~ enters tapped with two charge counters on it." — Vivid lands, etc.)
    const entersTappedWithCountersMatch = line.match(
      /^~\s+enters(?:\s+the\s+battlefield)?\s+tapped\s+with\s+(x|a|an|one|two|three|four|five|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+it\.?$/i
    );
    if (entersTappedWithCountersMatch) {
      const count = parseQuantityExpr(entersTappedWithCountersMatch[1], 1);
      abilities.push({
        id: nextId(),
        kind: 'enters_tapped',
        rawText: line,
        effects: [],
      });
      abilities.push({
        id: nextId(),
        kind: 'enters_with_counters',
        rawText: line,
        effects: [
          {
            type: 'ADD_COUNTER',
            counterType: normalizeCounterType(entersTappedWithCountersMatch[2]),
            count,
            scope: 'self',
          },
        ],
      });
      continue;
    }

    // 6b. Enters with counters (P/T, keyword, shield, stun, charge, lore, divinity, multikicker, Adamant, Apocalypse Hydra, Aeve, Bloodspore Thrinax, Dearly Departed, Centaur Vinecrasher, Myojin, Canker Abomination)
    const entersCountersMatch = effLine.match(
      /^(?:as\s+~\s+enters,\s+choose\s+[^.]+\.\s+)?(?:as\s+long\s+as\s+~\s+is\s+in\s+your\s+graveyard,\s+each\s+[A-Z][a-z]+\s+creature\s+you\s+control|if\s+[^,]+,\s+(?:it|~)|~|each\s+other\s+creature\s+you\s+control)\s+enters(?:\s+the\s+battlefield)?\s+with\s+(?:an\s+additional\s+|a\s+number\s+of\s+(?:additional\s+)?)?(x|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)?\s*([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+it(?:,?\s+(?:if\s+[^.]+|equal\s+to\s+[^.]+|for\s+each\s+[^.]+|where\s+x\s+is\s+[^.]+|and\s+(?:with|as)\s+[^.]+))?(?:\.\s*.+)?\.?$/i
    );
    if (entersCountersMatch) {
      const onlyIfKicked = /was\s+kicked/i.test(effLine);
      const count: QuantityExpr = /where\s+x\s+is\s+the\s+number\s+of\s+\+1\/\+1\s+counters\s+on\s+~/i.test(effLine)
        ? 'SELF_COUNTERS'
        : /equal\s+to\s+(?:~'s|this\s+creature's)\s+power/i.test(effLine)
        ? 'SELF_POWER'
        : /equal\s+to\s+the\s+number\s+of\s+land\s+cards\s+in\s+all\s+graveyards/i.test(effLine)
        ? 'ALL_GY_LANDS'
        : entersCountersMatch[1]
        ? parseQuantityExpr(entersCountersMatch[1], 1)
        : 1;
      abilities.push({
        id: nextId(),
        kind: 'enters_with_counters',
        rawText: line,
        effects: [
          {
            type: 'ADD_COUNTER',
            counterType: normalizeCounterType(entersCountersMatch[2]),
            count,
            onlyIfKicked,
            scope: /^each\s+other\s+creature|^as\s+long\s+as\s+~/i.test(effLine) ? 'own_creatures' : 'self',
          },
        ],
      });
      continue;
    }

    // 7a. Shocklands ("As ~ enters, you may pay 2 life. If you don't, it enters tapped.")
    const shocklandMatch = line.match(
      /^as\s+~\s+enters(?:\s+the\s+battlefield)?,\s*you\s+may\s+pay\s+(\d+)\s+life\.\s*if\s+you\s+don't,\s*(?:~|it)\s+enters(?:\s+the\s+battlefield)?\s+tapped\.?$/i
    );
    if (shocklandMatch) {
      abilities.push({
        id: nextId(),
        kind: 'enters_tapped',
        rawText: line,
        entersTappedPayLife: parseInt(shocklandMatch[1], 10),
        effects: [],
      });
      continue;
    }

    // 7b. Reveal lands ("As ~ enters, you may reveal ... from your hand. If you don't / ~ enters tapped unless ...")
    const revealTappedMatch = line.match(
      /^as\s+~\s+enters(?:\s+the\s+battlefield)?,\s*you\s+may\s+reveal\s+(.+?)\s+from\s+your\s+hand\.\s*(?:if\s+you\s+don't,\s*(?:~|it)\s+enters(?:\s+the\s+battlefield)?\s+tapped|(?:~|it)\s+enters(?:\s+the\s+battlefield)?\s+tapped\s+unless\s+[^.]+)\.?$/i
    );
    if (revealTappedMatch) {
      const revealCond = parseBoardCondition(
        `you reveal ${revealTappedMatch[1]} from your hand`
      );
      abilities.push({
        id: nextId(),
        kind: 'enters_tapped',
        rawText: line,
        ...(revealCond ? { entersTappedUnless: revealCond } : {}),
        effects: [],
      });
      continue;
    }

    // 7c. Enters tapped (single, prefix-if like AFR manlands "If you control two or more other lands, ~ enters tapped.", or leading sentence of multi-sentence line like Thriving Grove)
    const prefixIfEntersTapped = line.match(
      /^if\s+([^,]+),\s+~\s+enters(?:\s+the\s+battlefield)?\s+tapped\.?$/i
    );
    if (prefixIfEntersTapped) {
      const cond = parseBoardCondition(prefixIfEntersTapped[1]);
      abilities.push({
        id: nextId(),
        kind: 'enters_tapped',
        rawText: line,
        ...(cond ? { entersTappedIf: cond } : {}),
        effects: [],
      });
      continue;
    }
    const entersTappedMatch = line.match(
      /^~\s+enters(?:\s+the\s+battlefield)?\s+tapped(?:\s+(unless|if)\s+([^.]+?))?(?:\.\s*(.*))?\.?$/i
    );
    if (entersTappedMatch) {
      const qualifier = entersTappedMatch[1]?.toLowerCase();
      const condText = entersTappedMatch[2]?.trim();
      const parsedCond = condText ? parseBoardCondition(condText) : null;
      abilities.push({
        id: nextId(),
        kind: 'enters_tapped',
        rawText: line,
        ...(qualifier === 'unless' && parsedCond
          ? { entersTappedUnless: parsedCond }
          : {}),
        ...(qualifier === 'if' && parsedCond
          ? { entersTappedIf: parsedCond }
          : {}),
        effects: [],
      });
      continue;
    }

    // 8a. Global Tribal / Lord / Keyword / Chosen-Type / Coat-of-Arms Anthems:
    // - "All [Sliver ]creatures get +X/+Y [and have ...]"
    // - "Other Goblins get +1/+1 and have mountainwalk." / "Other Zombie creatures get +1/+1."
    // - "Saproling creatures and other Treefolk creatures get +1/+1."
    // - "Creatures [you control] of the chosen (type|color) get +X/+Y [for each charge counter on ~]."
    // - "Creatures with flying get +2/+0."
    // - "Each creature gets +1/+1 for each other creature on the battlefield that shares at least one creature type with it."
    const colorAnthemMatch = line.match(
      /^(white|blue|black|red|green)\s+creatures\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+([a-z,\s]+))?\.?$/i
    );
    if (colorAnthemMatch) {
      const colorFilter = parseColorWord(colorAnthemMatch[1])[0];
      const kwList = colorAnthemMatch[4]
        ? colorAnthemMatch[4]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(colorAnthemMatch[2], 10),
          toughness: parseInt(colorAnthemMatch[3], 10),
          otherOnly: false,
          globalAll: true,
          colorFilter,
          keywords: kwList,
        },
        effects: [],
      });
      continue;
    }

    const globalAnthemMatch = line.match(
      /^(all|other)\s+([a-z]+)(?:\s+creatures)?\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+([a-z,\s]+))?\.?$/i
    );
    if (globalAnthemMatch) {
      const otherOnly = globalAnthemMatch[1].toLowerCase() === 'other';
      const rawGroup = globalAnthemMatch[2].toLowerCase();
      const subtype =
        rawGroup === 'creatures' ? undefined : normalizeSingularSubtype(globalAnthemMatch[2]);
      const kwList = globalAnthemMatch[5]
        ? globalAnthemMatch[5]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(globalAnthemMatch[3], 10),
          toughness: parseInt(globalAnthemMatch[4], 10),
          otherOnly,
          globalAll: true,
          subtype,
          keywords: kwList,
        },
        effects: [],
      });
      continue;
    }

    const dualTribalAnthemMatch = line.match(
      /^([A-Z][a-z]+)(?:\s+creatures)?(?:\s+(you\s+control))?\s+and\s+other\s+([A-Z][a-z]+)(?:\s+creatures)?(?:\s+you\s+control)?\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+([a-z,\s]+))?\.?$/i
    );
    if (dualTribalAnthemMatch) {
      const isOwnOnly = Boolean(dualTribalAnthemMatch[2]) || /\byou\s+control\b/i.test(line);
      const kwList = dualTribalAnthemMatch[6]
        ? dualTribalAnthemMatch[6]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(dualTribalAnthemMatch[4], 10),
          toughness: parseInt(dualTribalAnthemMatch[5], 10),
          otherOnly: true,
          globalAll: !isOwnOnly,
          subtype: normalizeSingularSubtype(dualTribalAnthemMatch[1]),
          extraSubtypes: [normalizeSingularSubtype(dualTribalAnthemMatch[3])],
          keywords: kwList,
        },
        effects: [],
      });
      continue;
    }

    const chosenAnthemMatch = line.match(
      /^creatures\s+(you\s+control\s+)?of\s+the\s+chosen\s+(type|color)\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+for\s+each\s+([a-z]+)\s+counter\s+on\s+~)?\.?$/i
    );
    if (chosenAnthemMatch) {
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(chosenAnthemMatch[3], 10),
          toughness: parseInt(chosenAnthemMatch[4], 10),
          otherOnly: false,
          globalAll: !chosenAnthemMatch[1],
          chosenType: chosenAnthemMatch[2].toLowerCase() === 'type',
          chosenColor: chosenAnthemMatch[2].toLowerCase() === 'color',
          scaleBySelfCounters: chosenAnthemMatch[5]
            ? normalizeCounterType(chosenAnthemMatch[5])
            : undefined,
        },
        effects: [],
      });
      continue;
    }

    const kwGroupAnthemMatch = line.match(
      /^creatures\s+with\s+([a-z\s]+?)\s+get\s+([+-]\d+)\/([+-]\d+)\.?$/i
    );
    if (kwGroupAnthemMatch) {
      const kw = kwGroupAnthemMatch[1].trim();
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(kwGroupAnthemMatch[2], 10),
          toughness: parseInt(kwGroupAnthemMatch[3], 10),
          otherOnly: false,
          globalAll: true,
          requiredKeyword: kw.charAt(0).toUpperCase() + kw.slice(1).toLowerCase(),
        },
        effects: [],
      });
      continue;
    }

    if (/^each\s+creature\s+gets\s+\+1\/\+1\s+for\s+each\s+other\s+creature\s+on\s+the\s+battlefield\s+that\s+shares/i.test(line)) {
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: 1,
          toughness: 1,
          otherOnly: false,
          globalAll: true,
          scaleBySharedTypes: true,
        },
        effects: [],
      });
      continue;
    }

    const eachCreatureThatAnthem = line.match(
      /^each\s+creature\s+that's\s+[^,]+(?:,\s+[^,]+)*\s+gets\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+has\s+([a-z,\s]+))?\.?$/i
    );
    if (eachCreatureThatAnthem) {
      const kwList = eachCreatureThatAnthem[3]
        ? eachCreatureThatAnthem[3]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(eachCreatureThatAnthem[1], 10),
          toughness: parseInt(eachCreatureThatAnthem[2], 10),
          otherOnly: false,
          globalAll: true,
          keywords: kwList,
        },
        effects: [],
      });
      continue;
    }

    // 8b. Keyword-only Anthem ("All Slivers have shroud.", "Treefolk you control have vigilance.", "Other Dragon creatures you control have haste.")
    const kwOnlyAnthemMatch = line.match(
      /^(all|other)?\s*([a-z]+)(?:\s+creatures)?(?:\s+(you\s+control))?\s+have\s+([a-z,\s]+)\.?$/i
    );
    if (
      kwOnlyAnthemMatch &&
      (kwOnlyAnthemMatch[1]?.toLowerCase() === 'all' || Boolean(kwOnlyAnthemMatch[3]))
    ) {
      const isGlobal = kwOnlyAnthemMatch[1]?.toLowerCase() === 'all' && !kwOnlyAnthemMatch[3];
      const otherOnly = kwOnlyAnthemMatch[1]?.toLowerCase() === 'other';
      const rawGroup = kwOnlyAnthemMatch[2].toLowerCase();
      const subtype =
        rawGroup === 'creatures' || rawGroup === 'permanents'
          ? undefined
          : normalizeSingularSubtype(kwOnlyAnthemMatch[2]);
      const kwList = kwOnlyAnthemMatch[4]
        .split(/,|\band\b/i)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      if (kwList.length > 0 && kwList.every((k) => OFFICIAL_KEYWORD_ABILITIES.has(k.toLowerCase()))) {
        abilities.push({
          id: nextId(),
          kind: 'static_anthem',
          rawText: line,
          anthem: {
            power: 0,
            toughness: 0,
            otherOnly,
            globalAll: isGlobal,
            subtype,
            keywords: kwList,
          },
          effects: [],
        });
        continue;
      }
    }

    // 8c. Static Lord / Anthem: "(As long as <cond>, )(Other) [Elf | Creature tokens | Eldrazi Spawn ]creatures [you control] [with ... / named ... / that ... / but ...] get +X/+Y [as long as ... / for each ...] [and have ...]"
    const anthemMatch = effLine.match(
      /^(?:as\s+long\s+as\s+([^,]+),\s+)?(other\s+)?(?:(?:([a-z]+(?:\s+[a-z]+)?)\s+)?(?:creatures(?:\s+tokens?)?|creature\s+tokens?|each\s+creature)|([A-Z][a-z]+s))(?:\s+(you\s+control))?(?:\s+(?:with|that's|that|but|named)\s+[^,]+?)?\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+(?:as\s+long\s+as|for\s+each)\s+([^.]+))?(?:\s+and\s+(?:have\s+([a-z,\s]+)|.+))?\.?$/i
    );
    if (anthemMatch && (anthemMatch[5] || /\b(?:named|share|nonartifact|other\s+creatures)\b/i.test(effLine))) {
      const condText = anthemMatch[1]?.trim() || (/\bas\s+long\s+as\b/i.test(effLine) ? anthemMatch[8]?.trim() : undefined);
      const condition = condText ? parseBoardCondition(condText) : null;
      const otherOnly = Boolean(anthemMatch[2]);
      const isGlobal = !anthemMatch[5];
      const rawSub = anthemMatch[3] || anthemMatch[4];
      const subtype = rawSub && !['each', 'nonartifact', 'creature'].includes(rawSub.toLowerCase())
        ? normalizeSingularSubtype(rawSub.split(/\s+/).pop() ?? rawSub)
        : undefined;
      const power = parseInt(anthemMatch[6], 10);
      const toughness = parseInt(anthemMatch[7], 10);
      const kwList = anthemMatch[9]
        ? anthemMatch[9]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power,
          toughness,
          otherOnly,
          ...(isGlobal ? { globalAll: true } : {}),
          subtype,
          keywords: kwList,
          ...(condition ? { condition } : {}),
        },
        effects: [],
      });
      continue;
    }

    // 8d. Conditional / Dynamic Self-Buff:
    // - "~ gets +3/+3 as long as ..."
    // - "As long as you control a Dragon, ~ gets +1/+1 and has flying and trample."
    // - "As long as ~ is equipped, it gets +1/+1 and has first strike."
    // - "Threshold — As long as there are seven or more cards in your graveyard, ~ gets +1/+1, is black, and has \"...\""
    // - "Lieutenant — As long as you control your commander, ~ gets +2/+2 and creatures you control have vigilance."
    const prefixSelfCondBuffMatch = effLine.match(
      /^as\s+long\s+as\s+([^,]+),\s+(?:~|it)\s+gets\s+([+-]\d+)\/([+-]\d+)(?:,\s+is\s+[a-z]+)?(?:(?:,\s+|\s+and\s+|,\s+and\s+)(?:has\s+"([^"]+)"|has\s+([a-z,\s]+?)(?:,?\s+and\s+has\s+"([^"]+)")?|creatures\s+you\s+control\s+have\s+([a-z,\s]+)))?\.?$/i
    );
    if (prefixSelfCondBuffMatch) {
      const condition = parseBoardCondition(prefixSelfCondBuffMatch[1]);
      const rawKws = prefixSelfCondBuffMatch[5] || prefixSelfCondBuffMatch[7];
      const kwList = rawKws
        ? rawKws
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power: parseInt(prefixSelfCondBuffMatch[2], 10),
          toughness: parseInt(prefixSelfCondBuffMatch[3], 10),
          otherOnly: false,
          selfOnly: true,
          keywords: kwList,
          ...(condition ? { condition } : {}),
        },
        effects: [],
      });
      const quotedAbility = prefixSelfCondBuffMatch[4] || prefixSelfCondBuffMatch[6];
      if (quotedAbility) {
        if (quotedAbility.includes(':') && !/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(quotedAbility)) {
          const cIdx = quotedAbility.indexOf(':');
          const gCost = parseCostPart(quotedAbility.slice(0, cIdx).trim());
          const gEffRaw = quotedAbility.slice(cIdx + 1).trim();
          abilities.push({
            id: nextId(),
            kind: 'activated',
            rawText: quotedAbility,
            cost: gCost,
            targets: inferTargetRequirements(gEffRaw),
            effects: parseEffectClauses(gEffRaw),
          });
        } else {
          const gTrig = parseTriggerHeader(quotedAbility);
          if (gTrig) {
            abilities.push({
              id: nextId(),
              kind: 'triggered',
              trigger: gTrig.trigger,
              rawText: quotedAbility,
              targets: inferTargetRequirements(gTrig.effectBody),
              effects: parseEffectClauses(gTrig.effectBody),
            });
          }
        }
      }
      continue;
    }

    const selfCondBuffMatch = effLine.match(
      /^~\s+gets\s+([+-]\d+)\/([+-]\d+)\s+(?:as\s+long\s+as|for\s+each)\s+(.+?)\.?$/i
    );
    if (selfCondBuffMatch) {
      const power = parseInt(selfCondBuffMatch[1], 10);
      const toughness = parseInt(selfCondBuffMatch[2], 10);
      const isScaling = /\bfor\s+each\b/i.test(effLine);
      let condition: ReturnType<typeof parseBoardCondition> = null;
      let scaleBy: DynamicStatSource | undefined;
      if (isScaling) {
        const what = selfCondBuffMatch[3].toLowerCase();
        if (what.includes('land') && what.includes('graveyard')) scaleBy = 'graveyard_cards';
        else if (what.includes('instant') || what.includes('sorcery')) scaleBy = 'graveyard_spells';
        else if (what.includes('card') && what.includes('graveyard')) scaleBy = 'graveyard_cards';
        else if (what.includes('swamp')) scaleBy = 'Swamp';
        else if (what.includes('plains')) scaleBy = 'Plains';
        else if (what.includes('island')) scaleBy = 'Island';
        else if (what.includes('mountain')) scaleBy = 'Mountain';
        else if (what.includes('forest')) scaleBy = 'Forest';
        else if (what.includes('land')) scaleBy = 'lands';
        else if (what.includes('artifact')) scaleBy = 'artifacts';
        else if (what.includes('enchantment')) scaleBy = 'enchantments';
        else if (what.includes('creature')) scaleBy = 'creatures';
      } else {
        condition = parseBoardCondition(selfCondBuffMatch[3]);
      }
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: {
          power,
          toughness,
          otherOnly: false,
          selfOnly: true,
          ...(condition ? { condition } : {}),
          ...(scaleBy ? { scaleBy } : {}),
        },
        effects: [],
      });
      continue;
    }

    // 9. Triggered ability (with CR 603.4 intervening-if & multi-line modal bullet support)
    const trig = parseTriggerHeader(line);
    if (trig) {
      let body = trig.effectBody;
      let condition: ReturnType<typeof parseBoardCondition> = null;
      const interveningIf = body.match(/^if\s+([^,]+),\s*(.+)$/i);
      if (interveningIf && !/was\s+kicked/i.test(interveningIf[1])) {
        const parsedIf = parseBoardCondition(interveningIf[1]);
        if (parsedIf) {
          condition = parsedIf;
          body = interveningIf[2].trim();
        }
      }
      if (
        /^(?:an\s+opponent\s+)?chooses?\s+(?:up\s+to\s+)?(?:one(?:\s+or\s+(?:more|both))?|two|three|four|five|x|\d+)(?:\s*—|\.)?/i.test(
          body
        ) &&
        remainingLines[li + 1]?.startsWith('•')
      ) {
        const modes: SpellMode[] = [];
        const rawParts = [line];
        while (li + 1 < remainingLines.length && remainingLines[li + 1].startsWith('•')) {
          li++;
          const bulletLine = remainingLines[li];
          rawParts.push(bulletLine);
          const modeText = bulletLine.slice(1).trim();
          modes.push({
            label: modeText,
            targets: inferTargetRequirements(modeText),
            effects: parseEffectClauses(modeText),
          });
        }
        abilities.push({
          id: nextId(),
          kind: 'triggered',
          trigger: trig.trigger,
          rawText: rawParts.join('\n'),
          ...(condition ? { condition } : {}),
          modes,
          modalConfig: parseModalHeader(body, modes.length),
          effects: [],
        });
        continue;
      }
      const effects = parseEffectClauses(body);
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: trig.trigger,
        rawText: line,
        ...(condition ? { condition } : {}),
        targets: inferTargetRequirements(body),
        effects,
      });
      continue;
    }

    // 9b. Exert-on-attack reflexive trigger ("You may exert ~ as it attacks. When you do, ...")
    const exertAttackMatch = line.match(
      /^you\s+may\s+exert\s+~\s+as\s+it\s+attacks\.(?:\s+when\s+you\s+do,\s+(.+))?$/i
    );
    if (exertAttackMatch) {
      const bonusBody = exertAttackMatch[1]?.trim() ?? '';
      const effects: EffectAtom[] = [
        { type: 'EXERT_SELF' },
        ...(bonusBody ? parseEffectClauses(bonusBody) : []),
      ];
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: 'ON_ATTACK',
        rawText: line,
        targets: bonusBody ? inferTargetRequirements(bonusBody) : [],
        effects,
      });
      continue;
    }

    // 10. Activated or Mana or Loyalty ability ("<Cost>: <Effect>", including multi-line modal bullets)
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      const costRaw = line
        .slice(0, colonIdx)
        .replace(/^[A-Za-z][A-Za-z0-9'\s-]{0,24}\s+—\s+/, '')
        .trim();
      let effectRaw = line.slice(colonIdx + 1).trim();
      const cost = parseCostPart(costRaw);

      if (/\bactivate\s+only\s+as\s+a\s+sorcery\.?/i.test(effectRaw)) {
        cost.sorcerySpeedOnly = true;
        effectRaw = effectRaw
          .replace(/\bactivate\s+only\s+as\s+a\s+sorcery\.?/gi, '')
          .trim();
      }
      const activateOnlyIfMatch = effectRaw.match(
        /\bactivate\s+only\s+if\s+([^.]+)\.?/i
      );
      if (activateOnlyIfMatch) {
        const actCond = parseBoardCondition(activateOnlyIfMatch[1]);
        if (actCond) {
          cost.activationCondition = actCond;
        }
        effectRaw = effectRaw.replace(activateOnlyIfMatch[0], '').trim();
      }

      if (
        /^(?:an\s+opponent\s+)?chooses?\s+(?:up\s+to\s+)?(?:one(?:\s+or\s+(?:more|both))?|two|three|four|five|x|\d+)(?:\s*—|\.)?/i.test(
          effectRaw
        ) &&
        remainingLines[li + 1]?.startsWith('•')
      ) {
        const modes: SpellMode[] = [];
        const rawParts = [line];
        while (li + 1 < remainingLines.length && remainingLines[li + 1].startsWith('•')) {
          li++;
          const bulletLine = remainingLines[li];
          rawParts.push(bulletLine);
          const modeText = bulletLine.slice(1).trim();
          modes.push({
            label: modeText,
            targets: inferTargetRequirements(modeText),
            effects: parseEffectClauses(modeText),
          });
        }
        abilities.push({
          id: nextId(),
          kind: 'activated',
          rawText: rawParts.join('\n'),
          cost,
          modes,
          modalConfig: parseModalHeader(effectRaw, modes.length),
          effects: [],
        });
        continue;
      }

      const costPutCounterMatch = costRaw.match(
        /\bput\s+(a|an|one|two|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+~$/i
      );
      const effects = [
        ...(costPutCounterMatch
          ? [
              {
                type: 'ADD_COUNTER' as const,
                counterType: normalizeCounterType(costPutCounterMatch[2]),
                count: parseCountWord(costPutCounterMatch[1], 1),
                scope: 'self' as const,
              },
            ]
          : []),
        ...parseEffectClauses(effectRaw),
      ];
      const targets = inferTargetRequirements(effectRaw);
      const isManaAbility =
        effects.length > 0 &&
        effects.every((e) => e.type === 'ADD_MANA') &&
        targets.length === 0 &&
        cost.loyaltyDelta === undefined &&
        !cost.activationCondition;

      abilities.push({
        id: nextId(),
        kind: isManaAbility ? 'mana' : 'activated',
        rawText: line,
        cost,
        targets,
        effects,
      });
      continue;
    }

    // 11. Comma-separated static & parameterized keywords line
    // (Handles Ward {2}, Ward—Pay 3 life, Protection from black and from red, Hexproof from blue,
    //  Affinity for artifacts, Annihilator 2, Bushido 2, Toxic 1, Afterlife 2, Vanishing 3, etc.)
    const parts = line
      .replace(/\.$/, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const isRecognizedKeywordToken = (rawToken: string): boolean => {
      const pLower = rawToken.toLowerCase();
      if (OFFICIAL_KEYWORD_ABILITIES.has(pLower)) return true;
      if (
        /^ward(?:\s+\{[^}]+\}|\s*[—-]\s*.+)$/i.test(rawToken) ||
        /^hexproof\s+from\s+/i.test(pLower) ||
        /^protection\s+from\s+/i.test(pLower) ||
        /^affinity\s+for\s+/i.test(pLower) ||
        /^(annihilator|bushido|rampage|afflict|toxic|poisonous|frenzy|absorb|afterlife|modular|bloodthirst|fabricate|backup|renown|vanishing|fading|crew|saddle|devour|tribute|dredge)\s+\d+$/i.test(
          pLower
        )
      ) {
        return true;
      }
      return false;
    };

    const allKeywords =
      parts.length > 0 && parts.every((p) => isRecognizedKeywordToken(p));

    if (allKeywords) {
      for (const p of parts) {
        // Preserve mana braces case like {2} or {W} inside Ward {2}
        const normalizedKw =
          p.includes('{') || p.includes('—')
            ? p.charAt(0).toUpperCase() + p.slice(1)
            : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
        collectedKeywords.add(normalizedKw);
      }
      continue;
    }

    // 11b. Damage-prevention-into-counter / draw-into-counter replacement (Phyrexian Hydra, Nine Lives, Pursuit of Knowledge)
    const preventToCounterMatch = line.match(
      /^if\s+(?:a\s+source\s+would\s+deal\s+damage\s+to\s+you|damage\s+would\s+be\s+dealt\s+to\s+~),\s+prevent\s+that\s+damage(?:\.\s+|\s+and\s+)put\s+an?\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counter\s+on\s+~/i
    );
    if (preventToCounterMatch) {
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: 'ON_DEALT_DAMAGE',
        rawText: line,
        effects: [
          { type: 'PREVENT_DAMAGE', scope: 'self' },
          {
            type: 'ADD_COUNTER',
            counterType: normalizeCounterType(preventToCounterMatch[1]),
            count: 1,
            scope: 'self',
          },
        ],
      });
      continue;
    }
    const drawToCounterMatch = line.match(
      /^if\s+you\s+would\s+draw\s+a\s+card,\s+you\s+may\s+put\s+an?\s+([a-z]+)\s+counter\s+on\s+~\s+instead/i
    );
    if (drawToCounterMatch) {
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: 'ON_DRAW_CARD',
        rawText: line,
        effects: [
          {
            type: 'ADD_COUNTER',
            counterType: normalizeCounterType(drawToCounterMatch[1]),
            count: 1,
            scope: 'self',
          },
        ],
      });
      continue;
    }

    // 11c. d20/d6 Roll table result lines ("1—14 | ...", "20 | ...") & Attraction Visit triggers ("Visit — ...")
    const rollTableMatch = line.match(/^\d+(?:\s*[—–-]\s*\d+|\+)?\s*\|\s*(.+)$/);
    if (rollTableMatch) {
      const rollBody = rollTableMatch[1].trim();
      const hasTokenCopy = /create\s+.*token.*copy\s+of/i.test(rollBody);
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: 'ON_CUSTOM_TRIGGER',
        rawText: line,
        effects: hasTokenCopy
          ? [{ type: 'CREATE_TOKEN_COPY', count: 1, scope: 'target', grantHaste: true }]
          : parseEffectClauses(rollBody),
      });
      continue;
    }
    const visitMatch = line.match(/^visit\s+—\s+(.+)$/i);
    if (visitMatch) {
      const visitBody = visitMatch[1].trim();
      abilities.push({
        id: nextId(),
        kind: 'triggered',
        trigger: 'ON_CUSTOM_TRIGGER',
        rawText: line,
        targets: inferTargetRequirements(visitBody),
        effects: parseEffectClauses(visitBody),
      });
      continue;
    }

    // 12. Continuous static rules & restrictions (NEVER misclassify as ON_ETB!)
    abilities.push({
      id: nextId(),
      kind: 'static_rule',
      rawText: line,
      effects: [],
    });
  }

  // Intrinsic basic land mana generation
  if (card.types.includes('Land') && !abilities.some((a) => a.kind === 'mana')) {
    const landSubtypeMap: Record<string, ManaColor> = {
      Plains: 'W',
      Island: 'U',
      Swamp: 'B',
      Mountain: 'R',
      Forest: 'G',
    };
    const subtypeColors: ManaColor[][] = [];
    for (const st of card.subtypes ?? []) {
      const c = landSubtypeMap[st];
      if (c) subtypeColors.push([c]);
    }
    if (subtypeColors.length > 0) {
      const formattedSyms = subtypeColors.map((c) => `{${c[0]}}`);
      const manaListText =
        formattedSyms.length === 1
          ? formattedSyms[0]
          : formattedSyms.length === 2
          ? `${formattedSyms[0]} or ${formattedSyms[1]}`
          : `${formattedSyms.slice(0, -1).join(', ')}, or ${formattedSyms[formattedSyms.length - 1]}`;
      abilities.push({
        id: nextId(),
        kind: 'mana',
        rawText: `{T}: Add ${manaListText}.`,
        cost: { tapSelf: true },
        effects: [{ type: 'ADD_MANA', options: subtypeColors }],
      });
    }
  }

  // Synthesize Prowess trigger automatically if Prowess keyword is present
  if (Array.from(collectedKeywords).some((k) => k.toLowerCase() === 'prowess')) {
    abilities.push({
      id: nextId(),
      kind: 'triggered',
      trigger: 'ON_CAST_NONCREATURE',
      rawText: 'Prowess (Whenever you cast a noncreature spell, ~ gets +1/+1 until end of turn.)',
      effects: [{ type: 'PUMP_PT', power: 1, toughness: 1, scope: 'self' }],
    });
  }

  if (collectedKeywords.size > 0) {
    abilities.unshift({
      id: nextId(),
      kind: 'static_keyword',
      rawText: Array.from(collectedKeywords).join(', '),
      keywords: Array.from(collectedKeywords),
      effects: [],
    });
  }

  return abilities;
}
