import keywordsJson from '../../jsonFiles/Keywords.json';
import { parseBoardCondition } from './conditions';
import {
  IKORIA_CRYSTALLINE_GIANT_COUNTERS,
  normalizeCounterType,
} from './counters';
import {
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
  ManaColor,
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
    const escapedFull = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    normalized = normalized.replace(new RegExp(escapedFull, 'gi'), '~');
    if (card.name.includes(',')) {
      const shortName = card.name.split(',')[0].trim();
      if (shortName.length >= 3) {
        const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        normalized = normalized.replace(new RegExp(escapedShort, 'gi'), '~');
      }
    }
  }

  return normalized
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * Parses rich compositional MTG target clauses across eras (e.g., "target nonblack creature",
 * "target creature card from your graveyard", "target player or planeswalker", 2-target Fight).
 */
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

  // 2. Graveyard recursion / reanimation targets
  if (/target .*card.*from (?:your|a) graveyard/i.test(lower)) {
    const ownOnly = lower.includes('from your graveyard');
    const cardTypes: string[] = [];
    if (lower.includes('creature card')) cardTypes.push('Creature');
    else if (lower.includes('artifact card')) cardTypes.push('Artifact');
    else if (lower.includes('instant or sorcery card')) {
      cardTypes.push('Instant', 'Sorcery');
    }
    const mvMatch = lower.match(/mana value (\d+) or less/i);
    return [
      {
        criteria: {
          zone: 'graveyard',
          cardTypes: cardTypes.length > 0 ? cardTypes : undefined,
          controller: ownOnly ? 'self' : 'any',
          maxManaValue: mvMatch ? parseInt(mvMatch[1], 10) : undefined,
        },
        optional,
        label: ownOnly
          ? 'Select target card from your graveyard'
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

  // 6. Target player / target opponent
  if (
    (lower.includes('target player') || lower.includes('target opponent')) &&
    !lower.includes('creature')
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

  const mvMatch = targetClause.match(/mana value (\d+) or less/i);
  if (mvMatch) criteria.maxManaValue = parseInt(mvMatch[1], 10);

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

  return [
    {
      criteria,
      optional,
      label: `Select ${
        text.match(/(?:another\s+)?target\s+[a-z\s']+?(?=[.,]|$|\s+to\b|\s+if\b)/i)?.[0] ??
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

  const cleanedText = effectText.replace(/\.\s*Round down each time\.?/gi, '');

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

  const rawSentences = splitOracleSentences(cleanedText);
  const fragments = rawSentences
    .flatMap((sentence) =>
      sentence.includes('"')
        ? [sentence]
        : sentence.split(
            /\s+and\s+(?=put\b|remove\b|tap\b|untap\b|proliferate\b|you\b|each opponent\b|draw\b|create\b|scry\b|it deals\b|~ deals\b)|,?\s+then\s+(?!shuffle)/i
          )
    )
    .map((s) => s.replace(/\.$/, '').trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/^(?:then\s+)?shuffle(?:\s+(?:your|their)\s+library)?$/i.test(s)
    );

  for (const frag of fragments) {
    const lower = frag.toLowerCase();

    // 0. Leading boardstate conditional clause:
    //    "If you control a Forest, draw a card" / "Unless you control an artifact, ..."
    const leadingIfMatch = frag.match(/^if\s+([^,]+),\s*(.+)$/i);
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

    const leadingUnlessMatch = frag.match(/^unless\s+([^,]+),\s*(.+)$/i);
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

    // 1. Mana production:
    // - "Add three mana of any one color" / "Add one mana of any color"
    // - "Add {G} for each Elf you control"
    // - "Add {B}{B}{B}" / "Add {R} or {W}"
    if (/^add\s+/i.test(frag)) {
      const anyColorMatch = lower.match(
        /add\s+(one|two|three|four|five|\d+)\s+mana\s+of\s+any\s+(?:one\s+)?color/i
      );
      if (anyColorMatch) {
        const count = parseCountWord(anyColorMatch[1], 1);
        effects.push({
          type: 'ADD_MANA',
          options: FIVE_COLORS.map((c) => Array(count).fill(c) as ManaColor[]),
        });
        continue;
      }

      const scaleSubtypeMatch = frag.match(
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

      if (lower.includes(' or ')) {
        const parts = frag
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
        const syms = Array.from(frag.matchAll(/\{([WUBRGC])\}/gi)).map(
          (m) => m[1].toUpperCase() as ManaColor
        );
        if (syms.length > 0) {
          effects.push({ type: 'ADD_MANA', options: [syms] });
          continue;
        }
      }
    }

    // 2. Fight / Bite
    if (/target creature you control fights target creature/i.test(lower)) {
      effects.push({ type: 'FIGHT_TARGETS', oneWayBite: false });
      continue;
    }
    if (
      /target creature you control deals damage equal to its power to target creature/i.test(
        lower
      )
    ) {
      effects.push({ type: 'FIGHT_TARGETS', oneWayBite: true });
      continue;
    }

    // 3. Graveyard Reanimation / Recursion ("Return/Put target ... card from your/a graveyard onto/to the battlefield / to your hand")
    if (
      /(?:return|put)\s+target\s+.*card.*from\s+(?:your|a)\s+graveyard/i.test(
        lower
      )
    ) {
      const toBoard = lower.includes('battlefield');
      effects.push({
        type: 'RETURN_FROM_GRAVEYARD',
        destination: toBoard ? 'battlefield' : 'hand',
      });
      continue;
    }

    // 4. Return ~ to its owner's hand (e.g. Rancor)
    if (/return\s+~\s+to\s+its\s+owner's\s+hand/i.test(lower)) {
      effects.push({ type: 'RETURN_SELF_TO_HAND' });
      continue;
    }

    // 5. Counter target spell
    if (/counter target .*spell/i.test(lower)) {
      effects.push({ type: 'COUNTER_TARGET_SPELL' });
      continue;
    }

    // 6. Destroy all creatures
    if (/destroy all creatures/i.test(lower)) {
      effects.push({ type: 'DESTROY_ALL_CREATURES' });
      continue;
    }

    // 7. Destroy / Exile / Bounce target
    if (/(?:you may )?destroy target/i.test(lower)) {
      effects.push({ type: 'DESTROY_TARGET' });
      continue;
    }
    if (/(?:you may )?exile target/i.test(lower)) {
      effects.push({ type: 'EXILE_TARGET' });
      continue;
    }
    if (/return target .* to its owner's hand/i.test(lower)) {
      effects.push({ type: 'BOUNCE_TARGET' });
      continue;
    }

    // 8. Fallback Search library (in case inside a conditional clause)
    if (/search (?:your|their) library for/i.test(lower)) {
      const parsed = parseSearchLibraryBlock(frag);
      if (parsed) {
        effects.push(parsed.effect);
        continue;
      }
    }

    // 8b. Gain control of target creature/permanent (e.g. Act of Treason)
    if (/gain control of target/i.test(lower)) {
      effects.push({
        type: 'GAIN_CONTROL_TARGET',
        untilEndOfTurn: lower.includes('until end of turn'),
      });
      continue;
    }

    // 9. Create creature tokens (including "Its controller creates..." and quoted abilities like Eldrazi Spawn)
    const tokenMatch = frag.match(
      /(its controller\s+)?creates?\s+(a|an|one|two|three|four|five|x|\d+)\s+(\d+)\/(\d+)\s+([a-z\s]+?)\s+creature\s+tokens?(?:\s+with\s+(?:"([^"]+)"|([a-z,\s]+)))?/i
    );
    if (tokenMatch) {
      const recipient = tokenMatch[1] ? 'target_controller' : 'controller';
      const count = parseQuantityExpr(tokenMatch[2], 1);
      const power = parseInt(tokenMatch[3], 10);
      const toughness = parseInt(tokenMatch[4], 10);
      const descriptorWords = tokenMatch[5].trim().split(/\s+/);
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
      const quotedAbilityText = tokenMatch[6]?.trim();
      const kwRaw = tokenMatch[7]
        ? tokenMatch[7]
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
        types: ['Creature'],
        keywords: kwRaw.map((k) => k.charAt(0).toUpperCase() + k.slice(1)),
        recipient,
        ...(quotedAbilityText ? { text: quotedAbilityText } : {}),
      });
      continue;
    }

    if (/create (a|an|one|two|three|\d+) treasure tokens?/i.test(lower)) {
      const m = lower.match(/create (a|an|one|two|three|\d+) treasure tokens?/i);
      const count = parseCountWord(m?.[1], 1);
      effects.push({
        type: 'CREATE_TOKEN',
        count,
        name: 'Treasure',
        power: 0,
        toughness: 0,
        colors: [],
        subtypes: ['Treasure'],
        types: ['Artifact'],
        keywords: [],
        text: '{T}, Sacrifice Treasure: Add one mana of any color.',
      });
      continue;
    }

    // 10. Deal damage (supports numeric or X!)
    const dmgMatch = frag.match(/deals?\s+(x|\d+)\s+damage\s+to\s+(.+)/i);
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

    // 11. Draw cards (supports a/two/X/half X)
    const drawMatch = frag.match(
      /draws?\s+(half x|x|a|an|one|two|three|four|five|\d+)\s+cards?/i
    );
    if (drawMatch) {
      effects.push({
        type: 'DRAW_CARDS',
        count: parseQuantityExpr(drawMatch[1], 1),
      });
      continue;
    }

    // 12. Gain life ("you gain 3 life", "you gain X life", "you gain half X life", "Its controller gains life equal to its power")
    if (/its controller gains life equal to its power/i.test(lower)) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: 'TARGET_POWER',
        recipient: 'target_controller',
      });
      continue;
    }
    const gainLifeMatch = frag.match(
      /(its controller|you)?\s*gains?\s+(half x|x|\d+)\s+life/i
    );
    if (gainLifeMatch) {
      effects.push({
        type: 'GAIN_LIFE',
        amount: parseQuantityExpr(gainLifeMatch[2], 1),
        recipient: gainLifeMatch[1]?.toLowerCase().includes('its controller')
          ? 'target_controller'
          : 'controller',
      });
      continue;
    }

    // 13. Lose life ("you lose life equal to its mana value", "each opponent loses 1 life", "you lose 2 life")
    if (/you lose life equal to its mana value/i.test(lower)) {
      effects.push({
        type: 'LOSE_LIFE',
        amount: 'TARGET_MANA_VALUE',
        scope: 'controller',
      });
      continue;
    }
    const loseLifeMatch = frag.match(
      /(each opponent|target player|target opponent|you)\s+loses?\s+(x|\d+)\s+life/i
    );
    if (loseLifeMatch) {
      const who = loseLifeMatch[1].toLowerCase();
      const amount = parseQuantityExpr(loseLifeMatch[2], 1);
      effects.push({
        type: 'LOSE_LIFE',
        amount,
        scope:
          who.includes('opponent') && who.includes('each')
            ? 'each_opponent'
            : who.includes('target')
            ? 'target_player'
            : 'controller',
      });
      continue;
    }

    // 14. Scry / Mill / Discard (including "at random" and "that player discards")
    const scryMatch = frag.match(/scry\s+(\d+)/i);
    if (scryMatch) {
      effects.push({ type: 'SCRY', count: parseInt(scryMatch[1], 10) });
      continue;
    }

    const millMatch = frag.match(
      /(target opponent|each opponent|you)?\s*mills?\s+(a|one|two|three|four|\d+)\s+cards?/i
    );
    if (millMatch) {
      const who = (millMatch[1] ?? '').toLowerCase();
      effects.push({
        type: 'MILL',
        count: parseCountWord(millMatch[2], 1),
        scope: who.includes('opponent') ? 'opponent' : 'controller',
      });
      continue;
    }

    const discardMatch = frag.match(
      /(target player|target opponent|that player|each opponent|you)?\s*discards?\s+(a|an|one|two|three|\d+)\s+cards?(?:\s+at\s+random)?/i
    );
    if (discardMatch) {
      const who = (discardMatch[1] ?? '').toLowerCase();
      const random = lower.includes('at random');
      effects.push({
        type: 'DISCARD',
        count: parseCountWord(discardMatch[2], 1),
        scope: who.includes('target')
          ? 'target_player'
          : who.includes('opponent') || who.includes('that player')
          ? 'opponent'
          : 'controller',
        random,
      });
      continue;
    }

    // 15. Pump P/T or Grant Keywords until end of turn:
    // - "Target creature gets +3/+3 until end of turn"
    // - "Knights you control get +2/+1 until end of turn"
    // - "Permanents you control gain indestructible until end of turn"
    // - "Target creature gains double strike until end of turn"
    const grantKwOnlyMatch = frag.match(
      /(permanents you control|creatures you control|target creature|that creature|~|it)\s+gains?\s+([a-z\s]+?)\s+until end of turn/i
    );
    if (grantKwOnlyMatch) {
      const subj = grantKwOnlyMatch[1].toLowerCase();
      const kw =
        grantKwOnlyMatch[2].trim().charAt(0).toUpperCase() +
        grantKwOnlyMatch[2].trim().slice(1).toLowerCase();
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
        keywords: [kw],
        scope: subj.includes('permanents you control')
          ? 'own_permanents'
          : subj.includes('creatures you control')
          ? 'own_creatures'
          : subj.includes('target') ||
            subj.includes('that creature') ||
            (subj === 'it' && targetsEarlierCreature)
          ? 'target'
          : 'self',
      });
      continue;
    }

    const pumpMatch = frag.match(
      /(target creature|creatures you control|[a-z]+s you control|~|it)\s+gets?\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+gains?\s+([a-z\s]+?))?\s+until end of turn/i
    );
    if (pumpMatch) {
      const subjRaw = pumpMatch[1].trim();
      const subj = subjRaw.toLowerCase();
      const power = parseInt(pumpMatch[2], 10);
      const toughness = parseInt(pumpMatch[3], 10);
      const gainedKw = pumpMatch[4]
        ? [
            pumpMatch[4].trim().charAt(0).toUpperCase() +
              pumpMatch[4].trim().slice(1).toLowerCase(),
          ]
        : undefined;

      let subtypeFilter: string | undefined;
      if (
        subj.endsWith(' you control') &&
        !subj.startsWith('creatures') &&
        !subj.startsWith('permanents')
      ) {
        const subPlural = subjRaw.split(/\s+/)[0];
        subtypeFilter = normalizeSingularSubtype(subPlural);
      }

      effects.push({
        type: 'PUMP_PT',
        power,
        toughness,
        keywords: gainedKw,
        subtypeFilter,
        scope: subj.includes('target')
          ? 'target'
          : subj.includes('you control')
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

    // 16b. Proliferate (CR 701.27)
    if (/^proliferate$/i.test(lower)) {
      effects.push({ type: 'PROLIFERATE' });
      continue;
    }

    // 16c. Remove counters (e.g. Heartless Act: "Remove up to three counters from target creature.")
    const removeCounterMatch = frag.match(
      /remove\s+(up\s+to\s+)?(a|an|one|two|three|four|five|x|\d+)(?:\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?))?\s+counters?\s+from\s+(target\s+[^.,;]+|~|it)/i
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

    // 16e. Put ANY CR 122 counter (P/T, keyword, shield, stun, finality, lore, charge, named)
    const counterMatch = frag.match(
      /put\s+(a|an|one|two|three|four|five|x|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+(enchanted creature|equipped creature|target\s+[^.,;]+|each creature you control(?:\s+with\s+[a-z\s]+)?|~|it)/i
    );
    if (counterMatch) {
      const count = parseQuantityExpr(counterMatch[1], 1);
      const counterType = normalizeCounterType(counterMatch[2]);
      const subj = counterMatch[3].toLowerCase();
      const scope = resolveCounterScope(subj, effects);
      const kwFilterMatch = subj.match(/each creature you control with ([a-z\s]+)/i);
      const keywordFilter = kwFilterMatch
        ? kwFilterMatch[1].trim().charAt(0).toUpperCase() +
          kwFilterMatch[1].trim().slice(1).toLowerCase()
        : undefined;
      effects.push({
        type: 'ADD_COUNTER',
        counterType,
        count,
        scope,
        keywordFilter,
      });
      continue;
    }

    // 16f. Player counters ("target opponent gets a poison counter", "you get {E}{E}", "you get two energy counters")
    const playerCounterMatch = frag.match(
      /(each opponent|target opponent|target player|you)\s+gets?\s+(a|an|one|two|three|four|five|x|\d+)\s+(poison|energy|experience|rad|ticket)\s+counters?/i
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

    // 17. Tap / Untap target (including "Untap that creature")
    if (/^tap (?:target|that)/i.test(lower)) {
      effects.push({ type: 'TAP_TARGET' });
      continue;
    }
    if (/^untap (?:target|that)/i.test(lower)) {
      effects.push({ type: 'UNTAP_TARGET' });
      continue;
    }

    effects.push({ type: 'MANUAL_NOTE', text: frag });
  }

  return effects;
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
  const stripped = line.replace(/^[A-Za-z'\s]+\s+—\s+/, '');
  const selfRef = '(?:~|this\\s+(?:land|creature|artifact|enchantment|permanent|planeswalker|card))';

  const patterns: Array<{ regex: RegExp; trigger: TriggerEvent }> = [
    {
      regex: /^when\s+you\s+cast\s+(?:this\s+spell|~),\s*(.+)$/i,
      trigger: 'ON_CAST_SELF',
    },
    {
      regex: new RegExp(`^(?:when|whenever)\\s+${selfRef}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*(.+)$`, 'i'),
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
        /^whenever\s+(?:(?:~|this\s+creature)\s+or\s+)?another\s+creature\s+dies,\s*(.+)$/i,
      trigger: 'ON_ANY_CREATURE_DIES',
    },
    {
      regex: new RegExp(`^(?:when|whenever)\\s+${selfRef}\\s+dies,\\s*(.+)$`, 'i'),
      trigger: 'ON_DIES',
    },
    {
      regex: new RegExp(`^whenever\\s+${selfRef}\\s+attacks,\\s*(.+)$`, 'i'),
      trigger: 'ON_ATTACK',
    },
    {
      regex: new RegExp(
        `^whenever\\s+${selfRef}\\s+deals\\s+(?:combat\\s+)?damage\\s+to\\s+(?:a\\s+player|an\\s+opponent),\\s*(.+)$`,
        'i'
      ),
      trigger: 'ON_COMBAT_DAMAGE_PLAYER',
    },
    {
      regex: /^whenever\s+you\s+cast\s+a\s+noncreature\s+spell,\s*(.+)$/i,
      trigger: 'ON_CAST_NONCREATURE',
    },
    {
      regex:
        /^whenever\s+a\s+land\s+enters(?:\s+the\s+battlefield)?\s+under\s+your\s+control,\s*(.+)$/i,
      trigger: 'ON_LANDFALL',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+your\s+upkeep,\s*(.+)$/i,
      trigger: 'ON_UPKEEP',
    },
    {
      regex: /^at\s+the\s+beginning\s+of\s+your\s+end\s+step,\s*(.+)$/i,
      trigger: 'ON_END_STEP',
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
  const abilities: ParsedAbility[] = [];
  const lines = normalizeOracleLines(card);
  const isInstantOrSorcery =
    card.types.includes('Instant') || card.types.includes('Sorcery');

  let abilityCounter = 1;
  const nextId = () => `ab_${abilityCounter++}`;

  const collectedKeywords = new Set<string>(
    (card.keywords ?? []).map(
      (k) => k.charAt(0).toUpperCase() + k.slice(1).toLowerCase()
    )
  );

  // Extract universal alt/additional cost lines first (Kicker, Flashback, Cycling)
  const remainingLines: string[] = [];
  for (const line of lines) {
    const kickerMatch = line.match(/^kicker\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
    if (kickerMatch) {
      abilities.push({
        id: nextId(),
        kind: 'alt_cost_kicker',
        rawText: line,
        altCost: kickerMatch[1],
        effects: [],
      });
      continue;
    }

    const flashbackMatch = line.match(/^flashback\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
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

    remainingLines.push(line);
  }

  // Instant / Sorcery compilation (including Modal "Choose one —" bullets!)
  if (isInstantOrSorcery) {
    const isModal = remainingLines.some((l) => /^choose\s+(?:one|two)\s*—/i.test(l));
    if (isModal) {
      const modes: SpellMode[] = [];
      for (const l of remainingLines) {
        if (l.startsWith('•')) {
          const modeText = l.replace(/^•\s*/, '').trim();
          modes.push({
            label: modeText.replace(/~/g, card.name),
            targets: inferTargetRequirements(modeText),
            effects: parseEffectClauses(modeText),
          });
        }
      }
      abilities.push({
        id: nextId(),
        kind: 'spell_effect',
        rawText: remainingLines.join('\n'),
        modes,
        effects: [],
      });
      return abilities;
    }

    const spellEffectLines: string[] = [];
    for (const line of remainingLines) {
      if (OFFICIAL_KEYWORD_ABILITIES.has(line.toLowerCase())) {
        collectedKeywords.add(
          line.charAt(0).toUpperCase() + line.slice(1).toLowerCase()
        );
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
  for (const line of remainingLines) {
    // 1. Aura Enchant target requirement ("Enchant creature", "Enchant artifact", "Enchant permanent", "Enchant creature you control", etc.)
    const enchantMatch = line.match(/^enchant\s+(.+?)\.?$/i);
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
    const equipMatch = line.match(/^equip\s+(\{[^}]+\}(?:\{[^}]+\})*)$/i);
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
    if (/^you\s+control\s+enchanted\s+creature\.?$/i.test(line)) {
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

    if (/^(?:equipped|enchanted)\s+creature\s+can't\s+attack\s+or\s+block\.?$/i.test(line)) {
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

    const attachBuffMatch = line.match(
      /^(?:equipped|enchanted)\s+creature\s+gets\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+has\s+([a-z,\s]+?))?\.?$/i
    );
    if (attachBuffMatch) {
      const power = parseInt(attachBuffMatch[1], 10);
      const toughness = parseInt(attachBuffMatch[2], 10);
      const kws = attachBuffMatch[3]
        ? attachBuffMatch[3]
            .split(/,|\band\b/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : [];
      abilities.push({
        id: nextId(),
        kind: 'static_attachment',
        rawText: line,
        attachmentEffect: { power, toughness, keywords: kws },
        effects: [],
      });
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

    // 6. Enters with counters (P/T, keyword, shield, stun, charge, lore, named counters)
    const entersCountersMatch = line.match(
      /^(?:if\s+(?:~|this\s+(?:creature|permanent|artifact|enchantment|land))\s+was\s+kicked,\s+(?:it|~|this\s+(?:creature|permanent|artifact|enchantment|land))|~|this\s+(?:creature|permanent|artifact|enchantment|land))\s+enters(?:\s+the\s+battlefield)?\s+with\s+(x|a|an|one|two|three|four|five|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+[a-z]+)?)\s+counters?\s+on\s+it\.?$/i
    );
    if (entersCountersMatch) {
      const onlyIfKicked = /^if\s+/i.test(line);
      const count = parseQuantityExpr(entersCountersMatch[1], 1);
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
            scope: 'self',
          },
        ],
      });
      continue;
    }

    // 7. Enters tapped (unconditional, checklands, fastlands, slowlands, tangolands, reveal lands, modern "This land enters tapped unless...")
    const revealTappedMatch = line.match(
      /^as\s+(?:~|this\s+land)\s+enters(?:\s+the\s+battlefield)?,\s*you\s+may\s+reveal\s+(.+?)\s+from\s+your\s+hand\.\s*if\s+you\s+don't,\s*(?:~|this\s+land|it)\s+enters(?:\s+the\s+battlefield)?\s+tapped\.?$/i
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

    const entersTappedMatch = line.match(
      /^(?:~|this\s+(?:land|creature|artifact|enchantment|permanent|planeswalker|card))\s+enters(?:\s+the\s+battlefield)?\s+tapped(?:\s+(unless|if)\s+(.+?))?\.?$/i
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

    // 8. Static Lord / Anthem: "(Other) [Elf ]creatures you control get +X/+Y"
    const anthemMatch = line.match(
      /^(other\s+)?(?:([a-z]+)\s+)?creatures\s+you\s+control\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+([a-z,\s]+))?\.?$/i
    );
    if (anthemMatch) {
      const otherOnly = Boolean(anthemMatch[1]);
      const subtype = anthemMatch[2]
        ? anthemMatch[2].charAt(0).toUpperCase() + anthemMatch[2].slice(1)
        : undefined;
      const power = parseInt(anthemMatch[3], 10);
      const toughness = parseInt(anthemMatch[4], 10);
      const kwList = anthemMatch[5]
        ? anthemMatch[5]
            .split(/,|and/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
        : undefined;
      abilities.push({
        id: nextId(),
        kind: 'static_anthem',
        rawText: line,
        anthem: { power, toughness, otherOnly, subtype, keywords: kwList },
        effects: [],
      });
      continue;
    }

    // 9. Triggered ability (with CR 603.4 intervening-if support)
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

    // 10. Activated or Mana or Loyalty ability ("<Cost>: <Effect>")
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

      const effects = parseEffectClauses(effectRaw);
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

    // 11. Comma-separated static keywords line
    const parts = line
      .replace(/\.$/, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const allKeywords =
      parts.length > 0 &&
      parts.every((p) => {
        const pLower = p.toLowerCase();
        if (OFFICIAL_KEYWORD_ABILITIES.has(pLower)) return true;
        if (/^ward\b/i.test(pLower) || /^hexproof from\b/i.test(pLower)) return true;
        return false;
      });

    if (allKeywords) {
      for (const p of parts) {
        const normalizedKw = p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
        collectedKeywords.add(normalizedKw);
      }
      continue;
    }

    // 12. Recognized continuous static rules enforced by the rules engine
    if (
      /opponents? can cast spells only any time they could cast a sorcery/i.test(line) ||
      /can't be blocked by creatures with power \d+ or less/i.test(line)
    ) {
      abilities.push({
        id: nextId(),
        kind: 'static_keyword',
        rawText: line,
        keywords: [],
        effects: [],
      });
      continue;
    }

    abilities.push({
      id: nextId(),
      kind: 'triggered',
      trigger: 'ON_ETB',
      rawText: line,
      effects: parseEffectClauses(line),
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
