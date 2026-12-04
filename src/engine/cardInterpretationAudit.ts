import { ScryfallCardPayload, scryfallPayloadToAtomicCard } from './decks';
import {
  canPlayCard,
  createInitialGameState,
  getEffectiveStats,
} from './gameEngine';
import { parseCardOracle } from './oracleParser';
import { AtomicCard, CardInstance, EffectAtom, ParsedAbility } from './types';

export interface SampledMtgCard extends ScryfallCardPayload {
  year: number;
  released_at?: string;
  layout?: string;
}

export interface CardAuditIssue {
  category:
    | 'runtime_crash'
    | 'false_etb_fallthrough'
    | 'missed_mana'
    | 'missed_draw'
    | 'missed_damage'
    | 'missed_destroy'
    | 'missed_exile'
    | 'missed_counterspell'
    | 'missed_bounce'
    | 'missed_reanimate'
    | 'missed_token'
    | 'missed_life'
    | 'missed_counter_mod'
    | 'missed_library_op'
    | 'missed_discard_or_sac'
    | 'missed_pump_or_anthem'
    | 'missed_tap_untap'
    | 'missed_enters_tapped'
    | 'missed_enters_counters'
    | 'missed_trigger_event'
    | 'missed_keyword_param'
    | 'manual_note_clause';
  detail: string;
  sampleLine?: string;
}

export interface SingleCardAuditResult {
  name: string;
  year: number;
  type: string;
  oracleLinesCount: number;
  parsedAbilitiesCount: number;
  structuredAtomCount: number;
  manualNoteCount: number;
  issues: CardAuditIssue[];
  /** True when the card has zero semantic mismatches/crashes (manual notes on bespoke unique rules tracked separately). */
  semanticallySound: boolean;
  /** True when every single clause on the card compiled to structured executable rules with zero MANUAL_NOTE fallbacks. */
  fullyExecutable: boolean;
}

export interface CorpusAuditSummary {
  totalCards: number;
  yearsCovered: number;
  yearRange: [number, number];
  runtimeCrashes: number;
  semanticallySoundCards: number;
  fullyExecutableCards: number;
  cardsWithStructuredEffects: number;
  totalStructuredAtoms: number;
  totalManualNotes: number;
  issueCounts: Record<string, number>;
  issueSamples: Record<string, Array<{ name: string; year: number; detail: string; sampleLine?: string }>>;
  byEra: Record<
    string,
    {
      total: number;
      semanticallySound: number;
      fullyExecutable: number;
    }
  >;
}

function collectAllAtoms(abilities: ParsedAbility[]): EffectAtom[] {
  const out: EffectAtom[] = [];
  const walk = (atoms: EffectAtom[]) => {
    for (const a of atoms) {
      out.push(a);
      if (a.type === 'CONDITIONAL') {
        walk(a.effects);
      } else if (a.type === 'OPTIONAL_PAY_COST') {
        if (a.ifPaid) walk(a.ifPaid);
        if (a.ifNotPaid) walk(a.ifNotPaid);
      } else if (a.type === 'FLIP_COIN') {
        if (a.onWin) walk(a.onWin);
        if (a.onLose) walk(a.onLose);
      }
    }
  };
  for (const ab of abilities) {
    walk(ab.effects);
    if (ab.modes) {
      for (const m of ab.modes) walk(m.effects);
    }
  }
  return out;
}

function stripReminderText(text: string): string {
  const unwrappedMana = text.replace(/\(\{T\}:\s*Add\s+([^)]+)\)/gi, '{T}: Add $1');
  return unwrappedMana.replace(/\([^)]*\)/g, '').trim();
}

function getEraLabel(year: number): string {
  if (year <= 1999) return '1993-1999 (Classic)';
  if (year <= 2006) return '2000-2006 (Old/Modern Dawn)';
  if (year <= 2013) return '2007-2013 (NWO / Mythic)';
  if (year <= 2019) return '2014-2019 (Pioneer Era)';
  return '2020-2026 (Modern Fire / Play Boosters)';
}

function buildSmokeDeck(card: AtomicCard): AtomicCard[] {
  const filler: AtomicCard = {
    name: 'Forest',
    manaValue: 0,
    colors: [],
    colorIdentity: ['G'],
    type: 'Basic Land — Forest',
    supertypes: ['Basic'],
    types: ['Land'],
    subtypes: ['Forest'],
    text: '({T}: Add {G}.)',
  };
  return [card, ...Array.from({ length: 19 }, () => filler)];
}

/**
 * Runs a rigorous semantic & engine-execution audit on a single MTG card.
 */
export function auditSingleCard(raw: SampledMtgCard): SingleCardAuditResult {
  const issues: CardAuditIssue[] = [];
  let card: AtomicCard;
  let abilities: ParsedAbility[] = [];

  try {
    card = scryfallPayloadToAtomicCard(raw);
    abilities = parseCardOracle(card);

    // Engine smoke test: construct GameState, compute effective stats, and check playability
    const deck = buildSmokeDeck(card);
    const state = createInitialGameState(deck, deck, {
      mode: 'tabletop_2p',
      startingPlayerId: 0,
    });
    state.phase = 'main1';
    state.activePlayerId = 0;
    const inst: CardInstance = {
      instanceId: 'audit_inst_1',
      ownerId: 0,
      controllerId: 0,
      card,
      parsedAbilities: abilities,
      zone: 'battlefield',
      tapped: false,
      summoningSick: false,
      damageMarked: 0,
      deathtouchDamageReceived: false,
      tempPowerMod: 0,
      tempToughnessMod: 0,
      tempKeywords: [],
      counters: card.loyalty ? { loyalty: parseInt(card.loyalty, 10) || 3 } : {},
      loyaltyUsedThisTurn: false,
    };
    state.players[0].battlefield.push(inst);
    const stats = getEffectiveStats(inst, state);
    if (Number.isNaN(stats.power) || Number.isNaN(stats.toughness)) {
      issues.push({
        category: 'runtime_crash',
        detail: `getEffectiveStats returned NaN (${stats.power}/${stats.toughness})`,
      });
    }
    inst.zone = 'hand';
    state.players[0].battlefield.pop();
    state.players[0].hand.push(inst);
    canPlayCard(state, 0, inst, 'hand');
  } catch (err) {
    return {
      name: raw.name,
      year: raw.year,
      type: raw.type_line,
      oracleLinesCount: 0,
      parsedAbilitiesCount: 0,
      structuredAtomCount: 0,
      manualNoteCount: 0,
      issues: [
        {
          category: 'runtime_crash',
          detail: err instanceof Error ? err.message : String(err),
        },
      ],
      semanticallySound: false,
      fullyExecutable: false,
    };
  }

  const strippedText = stripReminderText(card.text ?? '');
  const oracleLines = strippedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lowerAll = strippedText.toLowerCase();

  const allAtoms = collectAllAtoms(abilities);
  const manualNotes = allAtoms.filter((a) => a.type === 'MANUAL_NOTE');
  const structuredAtoms = allAtoms.filter((a) => a.type !== 'MANUAL_NOTE');
  const atomTypes = new Set(structuredAtoms.map((a) => a.type));
  const abilityKinds = new Set(abilities.map((a) => a.kind));
  const allKeywords = new Set<string>(
    abilities
      .filter((a) => a.kind === 'static_keyword')
      .flatMap((a) => a.keywords ?? [])
      .map((k) => k.toLowerCase())
  );

  // 1. Check for FALSE ETB fallthrough: permanent lines that do NOT say "enters" must not be ON_ETB!
  for (const ab of abilities) {
    if (ab.kind === 'triggered' && ab.trigger === 'ON_ETB') {
      const rt = ab.rawText.toLowerCase();
      const looksLikeEtb =
        /\benters(?:\s+the\s+battlefield)?\b/.test(rt) ||
        /^when\s+/.test(rt) && /\benters\b/.test(rt);
      if (!looksLikeEtb) {
        issues.push({
          category: 'false_etb_fallthrough',
          detail: 'Non-ETB permanent text misclassified as ON_ETB trigger',
          sampleLine: ab.rawText,
        });
      }
    }
  }

  // 2. Mana abilities: "{T}: Add ..." or "Add {W/U/B/R/G/C}" or "Add one mana of any color"
  // Exclude quoted granted/token/emblem sub-abilities (e.g. Urza's Saga, Freyalise, Liliana emblem)
  const unquotedText = strippedText.replace(/"[^"]*"/g, '');
  if (
    /(?:^|\n)[^.\n]*:\s*add\s+(?:\{[WUBRGC]\}|(?:one|two|three|four|five|\d+)\s+mana\s+of\s+any)/i.test(
      unquotedText
    )
  ) {
    if (!atomTypes.has('ADD_MANA')) {
      issues.push({
        category: 'missed_mana',
        detail: 'Card has activated mana production text but no ADD_MANA effect',
        sampleLine: oracleLines.find((l) => /:\s*add\s+/i.test(l.replace(/"[^"]*"/g, ''))),
      });
    }
  }

  // 3. Draw cards (exclude replacement effects like "if you would draw", "can't draw", "instead of drawing")
  if (
    /(?:^|[.,;:\s])(?:you\s+)?draws?\s+(?:a|an|one|two|three|four|five|six|seven|x|\d+)\s+cards?\b/i.test(
      strippedText
    ) &&
    !/\bwould\s+draw\b|\bcan't\s+draw\b|\binstead\s+of\s+drawing\b|\bwhenever\s+[^,]*draws?\s+a\s+card\b/i.test(
      strippedText
    )
  ) {
    if (!atomTypes.has('DRAW_CARDS') && !abilityKinds.has('hand_cycling')) {
      issues.push({
        category: 'missed_draw',
        detail: 'Card instructs drawing card(s) but produced no DRAW_CARDS atom',
        sampleLine: oracleLines.find((l) => /draws?\s+/i.test(l)),
      });
    }
  }

  // 4. Direct damage ("deals N/X damage to ...") excluding combat damage triggers ("Whenever ~ deals combat damage...")
  const nonTriggerDmgLine = oracleLines.find(
    (l) =>
      /\bdeals?\s+(?:\d+|x)\s+damage\s+to\b/i.test(l) &&
      !/^whenever\s+[^,]*deals\s+(?:combat\s+)?damage/i.test(l) &&
      !/\bprevent\b|\binstead\b/i.test(l)
  );
  if (nonTriggerDmgLine) {
    if (!atomTypes.has('DEAL_DAMAGE') && !atomTypes.has('FIGHT_TARGETS')) {
      issues.push({
        category: 'missed_damage',
        detail: 'Card deals direct damage but produced no DEAL_DAMAGE atom',
        sampleLine: nonTriggerDmgLine,
      });
    }
  }

  // 5. Destroy target / all
  const destroyLine = oracleLines.find(
    (l) =>
      /\bdestroy\s+(?:target|all|each|up\s+to|it|that)\b/i.test(l) &&
      !/\bcan't\s+be\s+destroyed\b|\bwould\s+be\s+destroyed\b/i.test(l)
  );
  if (destroyLine) {
    const hasDelayedDestroy = structuredAtoms.some(
      (e) => e.type === 'DELAYED_TRIGGER' && e.action === 'destroy'
    );
    if (
      !atomTypes.has('DESTROY_TARGET') &&
      !atomTypes.has('DESTROY_ALL_CREATURES') &&
      !atomTypes.has('DESTROY_ALL') &&
      !hasDelayedDestroy
    ) {
      issues.push({
        category: 'missed_destroy',
        detail: 'Card destroys permanent(s) but produced no DESTROY atom',
        sampleLine: destroyLine,
      });
    }
  }

  // 6. Exile target (excluding cost "Exile ~ from your graveyard:" or Escape)
  const exileLine = oracleLines.find(
    (l) =>
      /\bexile\s+(?:target|up\s+to\s+(?:one|two|three|\d+)\s+target)\b/i.test(l) &&
      !/^exile\s+[^:]*:/i.test(l)
  );
  if (exileLine && !atomTypes.has('EXILE_TARGET')) {
    issues.push({
      category: 'missed_exile',
      detail: 'Card exiles target(s) but produced no EXILE_TARGET atom',
      sampleLine: exileLine,
    });
  }

  // 7. Counter target spell
  if (/\bcounter\s+target\s+(?:[a-z\s]+\s+)?spell\b/i.test(lowerAll)) {
    if (!atomTypes.has('COUNTER_TARGET_SPELL')) {
      issues.push({
        category: 'missed_counterspell',
        detail: 'Card counters target spell but produced no COUNTER_TARGET_SPELL atom',
        sampleLine: oracleLines.find((l) => /counter\s+target/i.test(l)),
      });
    }
  }

  // 8. Bounce target to hand
  if (/\breturn\s+target\s+[^.]+\s+to\s+(?:its|their)\s+owner's\s+hand\b/i.test(lowerAll)) {
    if (!atomTypes.has('BOUNCE_TARGET') && !atomTypes.has('RETURN_FROM_GRAVEYARD')) {
      issues.push({
        category: 'missed_bounce',
        detail: 'Card bounces target to hand but produced no BOUNCE_TARGET atom',
        sampleLine: oracleLines.find((l) => /owner's\s+hand/i.test(l)),
      });
    }
  }

  // 9. Graveyard recursion / reanimation
  if (
    /\b(?:return|put)\s+target\s+[^.]*card[^.]*from\s+(?:your|a|an\s+opponent's)\s+graveyard\b/i.test(
      lowerAll
    )
  ) {
    if (!atomTypes.has('RETURN_FROM_GRAVEYARD')) {
      issues.push({
        category: 'missed_reanimate',
        detail: 'Card returns card from graveyard but produced no RETURN_FROM_GRAVEYARD atom',
        sampleLine: oracleLines.find((l) => /from\s+(?:your|a|an\s+opponent's)\s+graveyard/i.test(l)),
      });
    }
  }

  // 10. Create token (exclude replacement effects like "If an effect would create...")
  const createTokenLine = oracleLines.find(
    (l) =>
      /\bcreates?\s+(?:a|an|one|two|three|four|five|x|\d+|that\s+many)\s+[^.]*\btokens?\b/i.test(
        l
      ) && !/\bwould\s+create\b|\binstead\b/i.test(l)
  );
  if (createTokenLine) {
    const hasTokenAtom =
      atomTypes.has('CREATE_TOKEN') ||
      atomTypes.has('CREATE_TOKEN_COPY') ||
      atomTypes.has('INVESTIGATE') ||
      atomTypes.has('CREATE_FOOD') ||
      atomTypes.has('CREATE_BLOOD') ||
      atomTypes.has('CREATE_MAP') ||
      atomTypes.has('AMASS') ||
      atomTypes.has('INCUBATE') ||
      atomTypes.has('POPULATE');
    if (!hasTokenAtom) {
      issues.push({
        category: 'missed_token',
        detail: 'Card creates token(s) but produced no token-creation atom',
        sampleLine: createTokenLine,
      });
    }
  }

  // 11. Life gain / loss
  const lifeGainLine = oracleLines.find(
    (l) =>
      /\bgains?\s+(?:\d+|x)\s+life\b/i.test(l) &&
      !/^whenever\s+you\s+gain\s+life/i.test(l) &&
      !/\bcan't\s+gain\s+life\b/i.test(l)
  );
  if (lifeGainLine && !atomTypes.has('GAIN_LIFE')) {
    issues.push({
      category: 'missed_life',
      detail: 'Card gains life but produced no GAIN_LIFE atom',
      sampleLine: lifeGainLine,
    });
  }
  const lifeLoseLine = oracleLines.find(
    (l) =>
      /\bloses?\s+(?:\d+|x)\s+life\b/i.test(l) &&
      !/^whenever\s+[^,]*loses?\s+life/i.test(l)
  );
  if (lifeLoseLine && !atomTypes.has('LOSE_LIFE')) {
    issues.push({
      category: 'missed_life',
      detail: 'Card causes life loss but produced no LOSE_LIFE atom',
      sampleLine: lifeLoseLine,
    });
  }

  // 12. Put counters on permanent
  const putCounterLine = oracleLines.find((l) => {
    const stripped = l.replace(/\bwith\s+"[^"]+"/gi, '');
    return /\bput\s+(?:a|an|one|two|three|four|five|x|\d+)\s+(?:[+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\b/i.test(
      stripped
    );
  });
  if (putCounterLine && !atomTypes.has('ADD_COUNTER')) {
    issues.push({
      category: 'missed_counter_mod',
      detail: 'Card puts counters on permanent(s) but produced no ADD_COUNTER atom',
      sampleLine: putCounterLine,
    });
  }

  // 13. Library ops: scry, surveil, mill, search library, look at top N
  if (/\bscry\s+(\d+|x)\b/i.test(lowerAll) && !atomTypes.has('SCRY')) {
    issues.push({
      category: 'missed_library_op',
      detail: 'Card has Scry but produced no SCRY atom',
      sampleLine: oracleLines.find((l) => /\bscry\b/i.test(l)),
    });
  }
  if (/\bsurveil\s+(\d+|x)\b/i.test(lowerAll) && !atomTypes.has('SURVEIL')) {
    issues.push({
      category: 'missed_library_op',
      detail: 'Card has Surveil but produced no SURVEIL atom',
      sampleLine: oracleLines.find((l) => /\bsurveil\b/i.test(l)),
    });
  }
  if (
    /\bsearch\s+your\s+library\s+for\b/i.test(lowerAll) &&
    !atomTypes.has('SEARCH_LIBRARY') &&
    !atomTypes.has('SEARCH_BASIC_LAND') &&
    !abilityKinds.has('hand_typecycling')
  ) {
    issues.push({
      category: 'missed_library_op',
      detail: 'Card searches library but produced no SEARCH_LIBRARY atom',
      sampleLine: oracleLines.find((l) => /search\s+your\s+library/i.test(l)),
    });
  }
  if (
    /\b(?:look\s+at|reveal)\s+the\s+top\s+(?:\d+|x|one|two|three|four|five|six|seven)\s+cards?\s+of\s+your\s+library\b/i.test(
      lowerAll
    ) &&
    !atomTypes.has('LOOK_TOP_LIBRARY') &&
    !atomTypes.has('SEPARATE_INTO_PILES')
  ) {
    issues.push({
      category: 'missed_library_op',
      detail: 'Card looks at/reveals top of library but produced no LOOK_TOP_LIBRARY atom',
      sampleLine: oracleLines.find((l) => /top\s+.*cards?\s+of\s+your\s+library/i.test(l)),
    });
  }

  // 14. Pump / Anthem / Attachment stats ("gets +N/+M" or "get +N/+M")
  const pumpLine = oracleLines.find(
    (l) => /\bgets?\s+[+-]\d+\/[+-]\d+\b/i.test(l.replace(/"[^"]*"/g, ''))
  );
  if (
    pumpLine &&
    !atomTypes.has('PUMP_PT') &&
    !abilityKinds.has('static_anthem') &&
    !abilityKinds.has('static_attachment')
  ) {
    issues.push({
      category: 'missed_pump_or_anthem',
      detail: 'Card modifies P/T (+/-) but produced no PUMP_PT, static_anthem, or static_attachment',
      sampleLine: pumpLine,
    });
  }

  // 15. Enters tapped
  const entersTappedLine = oracleLines.find(
    (l) =>
      /\benters(?:\s+the\s+battlefield)?\s+tapped\b/i.test(l) &&
      !/^whenever\s+/i.test(l) &&
      !/^[^.,]*\b(?:tokens?|creatures?)\s+enter/i.test(l) &&
      !/^put\s+|^return\s+|^create\s+|^search\s+/i.test(l)
  );
  if (entersTappedLine && !abilityKinds.has('enters_tapped')) {
    issues.push({
      category: 'missed_enters_tapped',
      detail: 'Card enters tapped but produced no enters_tapped ability',
      sampleLine: entersTappedLine,
    });
  }

  // 16. Enters with counters
  const entersCountersLine = oracleLines.find(
    (l) =>
      /\benters(?:\s+the\s+battlefield)?\s+with\s+(?:a|an|one|two|three|four|five|x|\d+)\s+[^.]*\bcounters?\b/i.test(
        l
      ) &&
      !/^put\s+|^return\s+|^\{[^}]+\}.*:/i.test(l)
  );
  if (entersCountersLine && !abilityKinds.has('enters_with_counters')) {
    issues.push({
      category: 'missed_enters_counters',
      detail: 'Card enters with counters but produced no enters_with_counters ability',
      sampleLine: entersCountersLine,
    });
  }

  // 17. Parameterized keyword loss (e.g. Ward {2}, Protection from X, Crew N, Equip {N})
  for (const line of oracleLines) {
    if (/^ward\s+(\{|—)/i.test(line)) {
      const hasWardParam = Array.from(allKeywords).some(
        (k) => k.startsWith('ward ') || k.startsWith('ward—') || k.startsWith('ward-')
      );
      if (!hasWardParam) {
        issues.push({
          category: 'missed_keyword_param',
          detail: 'Ward cost parameter not captured on static_keyword',
          sampleLine: line,
        });
      }
    }
    if (/^protection\s+from\s+/i.test(line)) {
      const hasProtParam = Array.from(allKeywords).some((k) =>
        k.startsWith('protection from ')
      );
      if (!hasProtParam) {
        issues.push({
          category: 'missed_keyword_param',
          detail: 'Protection quality parameter not captured on static_keyword',
          sampleLine: line,
        });
      }
    }
    if (/^equip\s+\{/i.test(line)) {
      const hasEquip = abilities.some(
        (a) =>
          a.kind === 'activated' &&
          a.effects.some((e) => e.type === 'ATTACH_TO_TARGET')
      );
      if (!hasEquip) {
        issues.push({
          category: 'missed_keyword_param',
          detail: 'Equip activated ability not compiled',
          sampleLine: line,
        });
      }
    }
  }

  // 18. Triggered abilities not recognized ("When/Whenever/At the beginning of...")
  const faceNames = card.name
    .split(' // ')
    .map((s) => s.trim())
    .filter(Boolean);
  const namePatterns: RegExp[] = [];
  for (const fn of faceNames) {
    const esc = fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    namePatterns.push(new RegExp(esc, 'gi'));
    const shortN = fn.includes(',')
      ? fn.split(',')[0].trim()
      : fn.includes(' the ')
      ? fn.split(' the ')[0].trim()
      : /\bLegendary\b/i.test(card.type ?? '')
      ? fn.split(/\s+/)[0]?.trim() ?? null
      : null;
    if (shortN && shortN.length >= 3) {
      const sEsc = shortN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      namePatterns.push(new RegExp(`\\b${sEsc}\\b`, 'gi'));
    }
  }

  for (const line of oracleLines) {
    const cleanTrig = line.replace(/^[A-Za-z'\s-]+\s+—\s+/, '');
    if (
      /^(?:when|whenever|at\s+the\s+beginning\s+of)\s+/i.test(cleanTrig) &&
      !card.types.includes('Instant') &&
      !card.types.includes('Sorcery')
    ) {
      let normTrig = cleanTrig;
      for (const pat of namePatterns) {
        normTrig = normTrig.replace(pat, '~');
      }
      normTrig = normTrig.replace(
        /\bthis\s+(?:creature|artifact|enchantment|land|planeswalker|permanent|equipment|aura|vehicle|saga|battle|spacecraft|spell)\b/gi,
        '~'
      );
      const prefix = normTrig.slice(0, 20).toLowerCase();
      const rawPrefix = cleanTrig.slice(0, 20).toLowerCase();
      const matchedTrig = abilities.some(
        (a) =>
          a.kind === 'triggered' &&
          (a.rawText.toLowerCase().includes(prefix) ||
            a.rawText.toLowerCase().includes(rawPrefix))
      );
      if (!matchedTrig) {
        issues.push({
          category: 'missed_trigger_event',
          detail: 'Triggered ability line was not compiled as a triggered ability',
          sampleLine: line,
        });
      }
    }
  }

  const semanticallySound = issues.length === 0;
  const fullyExecutable = semanticallySound && manualNotes.length === 0;

  return {
    name: card.name,
    year: raw.year,
    type: card.type,
    oracleLinesCount: oracleLines.length,
    parsedAbilitiesCount: abilities.length,
    structuredAtomCount: structuredAtoms.length,
    manualNoteCount: manualNotes.length,
    issues,
    semanticallySound,
    fullyExecutable,
  };
}

export function auditCardCorpus(cards: SampledMtgCard[]): {
  summary: CorpusAuditSummary;
  results: SingleCardAuditResult[];
} {
  const results = cards.map(auditSingleCard);
  const issueCounts: Record<string, number> = {};
  const issueSamples: Record<
    string,
    Array<{ name: string; year: number; detail: string; sampleLine?: string }>
  > = {};
  const byEra: CorpusAuditSummary['byEra'] = {};
  const years = new Set<number>();

  let runtimeCrashes = 0;
  let semanticallySoundCards = 0;
  let fullyExecutableCards = 0;
  let cardsWithStructuredEffects = 0;
  let totalStructuredAtoms = 0;
  let totalManualNotes = 0;

  for (const r of results) {
    years.add(r.year);
    const era = getEraLabel(r.year);
    if (!byEra[era]) {
      byEra[era] = { total: 0, semanticallySound: 0, fullyExecutable: 0 };
    }
    byEra[era].total++;

    if (r.semanticallySound) {
      semanticallySoundCards++;
      byEra[era].semanticallySound++;
    }
    if (r.fullyExecutable) {
      fullyExecutableCards++;
      byEra[era].fullyExecutable++;
    }
    if (r.structuredAtomCount > 0 || r.parsedAbilitiesCount > 0) {
      cardsWithStructuredEffects++;
    }
    totalStructuredAtoms += r.structuredAtomCount;
    totalManualNotes += r.manualNoteCount;

    for (const iss of r.issues) {
      if (iss.category === 'runtime_crash') runtimeCrashes++;
      issueCounts[iss.category] = (issueCounts[iss.category] ?? 0) + 1;
      if (!issueSamples[iss.category]) issueSamples[iss.category] = [];
      if (issueSamples[iss.category].length < 8) {
        issueSamples[iss.category].push({
          name: r.name,
          year: r.year,
          detail: iss.detail,
          sampleLine: iss.sampleLine,
        });
      }
    }
  }

  const yearArr = Array.from(years).sort((a, b) => a - b);
  return {
    summary: {
      totalCards: results.length,
      yearsCovered: yearArr.length,
      yearRange: [yearArr[0] ?? 1993, yearArr[yearArr.length - 1] ?? 2026],
      runtimeCrashes,
      semanticallySoundCards,
      fullyExecutableCards,
      cardsWithStructuredEffects,
      totalStructuredAtoms,
      totalManualNotes,
      issueCounts,
      issueSamples,
      byEra,
    },
    results,
  };
}
