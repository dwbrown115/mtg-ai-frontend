export type CounterCategory =
  | 'pt'
  | 'keyword'
  | 'shield'
  | 'stun'
  | 'finality'
  | 'loyalty'
  | 'lore'
  | 'defense'
  | 'player'
  | 'named';

export interface CounterBadgeMeta {
  type: string;
  label: string;
  shortLabel: string;
  category: CounterCategory;
  tooltip: string;
  colorClass: string;
}

/**
 * Official MTG Comprehensive Rules 122.1b Keyword Counters
 * (introduced in Ikoria: Lair of Behemoths and expanded through subsequent sets).
 */
export const OFFICIAL_KEYWORD_COUNTERS: Record<
  string,
  { keyword: string; shortLabel: string }
> = {
  flying: { keyword: 'Flying', shortLabel: 'FLY' },
  'first strike': { keyword: 'First strike', shortLabel: 'FS' },
  'double strike': { keyword: 'Double strike', shortLabel: 'DS' },
  deathtouch: { keyword: 'Deathtouch', shortLabel: 'DT' },
  decayed: { keyword: 'Decayed', shortLabel: 'DEC' },
  defender: { keyword: 'Defender', shortLabel: 'DEF' },
  exalted: { keyword: 'Exalted', shortLabel: 'EXL' },
  flash: { keyword: 'Flash', shortLabel: 'FLS' },
  haste: { keyword: 'Haste', shortLabel: 'HST' },
  hexproof: { keyword: 'Hexproof', shortLabel: 'HEX' },
  indestructible: { keyword: 'Indestructible', shortLabel: 'IND' },
  lifelink: { keyword: 'Lifelink', shortLabel: 'LL' },
  menace: { keyword: 'Menace', shortLabel: 'MEN' },
  reach: { keyword: 'Reach', shortLabel: 'RCH' },
  shadow: { keyword: 'Shadow', shortLabel: 'SHD' },
  shroud: { keyword: 'Shroud', shortLabel: 'SHR' },
  skulk: { keyword: 'Skulk', shortLabel: 'SKL' },
  training: { keyword: 'Training', shortLabel: 'TRN' },
  trample: { keyword: 'Trample', shortLabel: 'TRM' },
  vigilance: { keyword: 'Vigilance', shortLabel: 'VIG' },
};

/**
 * The 10 iconic counters on Ikoria's Crystalline Giant.
 */
export const IKORIA_CRYSTALLINE_GIANT_COUNTERS = [
  'flying',
  'first strike',
  'deathtouch',
  'hexproof',
  'lifelink',
  'menace',
  'reach',
  'trample',
  'vigilance',
  '+1/+1',
] as const;

export const SANDBOX_COUNTER_PRESETS: Array<{ type: string; label: string }> = [
  { type: '+1/+1', label: '+1/+1' },
  { type: '-1/-1', label: '-1/-1' },
  { type: 'flying', label: 'Flying' },
  { type: 'first strike', label: 'First Strike' },
  { type: 'double strike', label: 'Double Strike' },
  { type: 'deathtouch', label: 'Deathtouch' },
  { type: 'hexproof', label: 'Hexproof' },
  { type: 'indestructible', label: 'Indestructible' },
  { type: 'lifelink', label: 'Lifelink' },
  { type: 'menace', label: 'Menace' },
  { type: 'reach', label: 'Reach' },
  { type: 'trample', label: 'Trample' },
  { type: 'vigilance', label: 'Vigilance' },
  { type: 'haste', label: 'Haste' },
  { type: 'shield', label: 'Shield' },
  { type: 'stun', label: 'Stun' },
  { type: 'finality', label: 'Finality' },
  { type: 'charge', label: 'Charge' },
  { type: 'loyalty', label: 'Loyalty' },
  { type: 'lore', label: 'Lore' },
];

const PT_COUNTER_REGEX = /^([+-]\d+)\/([+-]\d+)$/;

/**
 * Normalizes any MTG counter type string to its canonical engine key.
 * E.g. "First Strike" -> "first strike", "+1/+1" -> "+1/+1", "Shield" -> "shield".
 */
export function normalizeCounterType(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/−/g, '-')
    .replace(/\s+counters?$/i, '')
    .replace(/\s+/g, ' ');
  if (PT_COUNTER_REGEX.test(trimmed)) {
    return trimmed;
  }
  return trimmed.toLowerCase();
}

/**
 * Parses P/T modifying counters per CR 122.1a (+1/+1, -1/-1, +1/+0, +0/+1, -0/-1, -2/-2, etc.).
 */
export function parsePtCounterDelta(
  counterType: string
): { power: number; toughness: number } | null {
  const m = normalizeCounterType(counterType).match(PT_COUNTER_REGEX);
  if (!m) return null;
  const p = parseInt(m[1], 10);
  const t = parseInt(m[2], 10);
  return {
    power: p === 0 ? 0 : p,
    toughness: t === 0 ? 0 : t,
  };
}

/**
 * Returns the granted keyword ability for a CR 122.1b keyword counter, or null if not a keyword counter.
 */
export function counterToKeyword(counterType: string): string | null {
  const norm = normalizeCounterType(counterType);
  return OFFICIAL_KEYWORD_COUNTERS[norm]?.keyword ?? null;
}

export function isKeywordCounter(counterType: string): boolean {
  return counterToKeyword(counterType) !== null;
}

export function classifyCounter(counterType: string): CounterCategory {
  const norm = normalizeCounterType(counterType);
  if (PT_COUNTER_REGEX.test(norm)) return 'pt';
  if (OFFICIAL_KEYWORD_COUNTERS[norm]) return 'keyword';
  if (norm === 'shield') return 'shield';
  if (norm === 'stun') return 'stun';
  if (norm === 'finality') return 'finality';
  if (norm === 'loyalty') return 'loyalty';
  if (norm === 'lore') return 'lore';
  if (norm === 'defense') return 'defense';
  if (
    norm === 'poison' ||
    norm === 'energy' ||
    norm === 'experience' ||
    norm === 'rad' ||
    norm === 'ticket'
  ) {
    return 'player';
  }
  return 'named';
}

export function addCounterToRecord(
  counters: Record<string, number>,
  counterType: string,
  delta: number
): number {
  const key = normalizeCounterType(counterType);
  if (!key || delta === 0) return counters[key] ?? 0;
  const next = Math.max(0, (counters[key] ?? 0) + delta);
  if (next <= 0) {
    delete counters[key];
    return 0;
  }
  counters[key] = next;
  return next;
}

export function getCounterCount(
  counters: Record<string, number> | undefined,
  counterType: string
): number {
  if (!counters) return 0;
  const key = normalizeCounterType(counterType);
  return Math.max(0, counters[key] ?? 0);
}

export function getTotalCounterCount(
  counters: Record<string, number> | undefined
): number {
  if (!counters) return 0;
  let total = 0;
  for (const val of Object.values(counters)) {
    if (val > 0) total += val;
  }
  return total;
}

export function getDistinctCounterTypes(
  counters: Record<string, number> | undefined
): string[] {
  if (!counters) return [];
  return Object.entries(counters)
    .filter(([, count]) => count > 0)
    .map(([type]) => type);
}

export function hasAnyCounter(
  counters: Record<string, number> | undefined
): boolean {
  return getTotalCounterCount(counters) > 0;
}

/**
 * CR 701.27a — Proliferate: add one counter of each kind already present on the record.
 * Returns the list of counter kinds incremented.
 */
export function proliferateRecord(counters: Record<string, number>): string[] {
  const kinds = getDistinctCounterTypes(counters);
  for (const kind of kinds) {
    counters[kind] = (counters[kind] ?? 0) + 1;
  }
  return kinds;
}

/**
 * Removes up to `maxCount` counters from a record.
 * If `specificType` is omitted, prioritizes removing negative/utility counters or the first present counter.
 */
export function removeCountersFromRecord(
  counters: Record<string, number>,
  maxCount: number,
  specificType?: string
): Array<{ type: string; removed: number }> {
  if (maxCount <= 0) return [];
  const removedList: Array<{ type: string; removed: number }> = [];

  if (specificType) {
    const key = normalizeCounterType(specificType);
    const have = counters[key] ?? 0;
    const take = Math.min(have, maxCount);
    if (take > 0) {
      addCounterToRecord(counters, key, -take);
      removedList.push({ type: key, removed: take });
    }
    return removedList;
  }

  let remaining = maxCount;
  const entries = Object.entries(counters).filter(([, v]) => v > 0);
  for (const [key, have] of entries) {
    if (remaining <= 0) break;
    const take = Math.min(have, remaining);
    addCounterToRecord(counters, key, -take);
    removedList.push({ type: key, removed: take });
    remaining -= take;
  }
  return removedList;
}

/**
 * Computes net Power/Toughness modification from ALL CR 122.1a P/T counters on a permanent.
 */
export function sumPtCounterModifiers(
  counters: Record<string, number> | undefined
): { power: number; toughness: number } {
  if (!counters) return { power: 0, toughness: 0 };
  let power = 0;
  let toughness = 0;
  for (const [type, count] of Object.entries(counters)) {
    if (count <= 0) continue;
    const delta = parsePtCounterDelta(type);
    if (delta) {
      power += delta.power * count;
      toughness += delta.toughness * count;
    }
  }
  return { power, toughness };
}

/**
 * Extracts all granted MTG keywords from CR 122.1b keyword counters present on a permanent.
 */
export function extractKeywordsFromCounters(
  counters: Record<string, number> | undefined
): string[] {
  if (!counters) return [];
  const out: string[] = [];
  for (const [type, count] of Object.entries(counters)) {
    if (count <= 0) continue;
    const kw = counterToKeyword(type);
    if (kw) out.push(kw);
  }
  return out;
}

/**
 * Produces display metadata for rendering any CR 122 counter badge on cards & inspectors.
 */
export function getCounterBadgeMeta(
  counterType: string,
  count: number
): CounterBadgeMeta {
  const norm = normalizeCounterType(counterType);
  const category = classifyCounter(norm);

  if (category === 'pt') {
    const delta = parsePtCounterDelta(norm);
    const isNegative = delta ? delta.power < 0 || delta.toughness < 0 : false;
    const label = count > 1 ? `${count}× ${norm}` : norm;
    const shortLabel =
      norm === '+1/+1'
        ? `+${count}`
        : norm === '-1/-1'
        ? `-${count}`
        : count > 1
        ? `${count}×${norm}`
        : norm;
    return {
      type: norm,
      label,
      shortLabel,
      category,
      tooltip: `${count} ${norm} counter${count === 1 ? '' : 's'}`,
      colorClass: isNegative
        ? 'bg-rose-950/95 border-rose-500/80 text-rose-200'
        : 'bg-emerald-950/95 border-emerald-400/80 text-emerald-200',
    };
  }

  if (category === 'keyword') {
    const info = OFFICIAL_KEYWORD_COUNTERS[norm];
    const title = info.keyword;
    return {
      type: norm,
      label: count > 1 ? `${title} ×${count}` : title,
      shortLabel: count > 1 ? `${info.shortLabel}×${count}` : info.shortLabel,
      category,
      tooltip: `${title} counter${count > 1 ? ` (×${count})` : ''} — grants ${title}`,
      colorClass: 'bg-amber-950/95 border-amber-400/80 text-amber-200',
    };
  }

  if (category === 'shield') {
    return {
      type: norm,
      label: `Shield ×${count}`,
      shortLabel: count > 1 ? `🛡${count}` : '🛡',
      category,
      tooltip: `${count} Shield counter${count === 1 ? '' : 's'} — prevents next damage or destruction (CR 122.1c)`,
      colorClass: 'bg-cyan-950/95 border-cyan-400/85 text-cyan-200',
    };
  }

  if (category === 'stun') {
    return {
      type: norm,
      label: `Stun ×${count}`,
      shortLabel: count > 1 ? `❄${count}` : '❄',
      category,
      tooltip: `${count} Stun counter${count === 1 ? '' : 's'} — removed instead of untapping (CR 122.1d)`,
      colorClass: 'bg-sky-950/95 border-sky-400/85 text-sky-200',
    };
  }

  if (category === 'finality') {
    return {
      type: norm,
      label: `Finality ×${count}`,
      shortLabel: 'FIN',
      category,
      tooltip: `Finality counter — exiled instead of going to graveyard (CR 122.1h)`,
      colorClass: 'bg-fuchsia-950/95 border-fuchsia-400/85 text-fuchsia-200',
    };
  }

  if (category === 'lore') {
    const roman = ['', 'I', 'II', 'III', 'IV', 'V'][count] ?? String(count);
    return {
      type: norm,
      label: `Lore ${roman}`,
      shortLabel: roman,
      category,
      tooltip: `${count} Lore counter${count === 1 ? '' : 's'} (Saga chapter ${roman})`,
      colorClass: 'bg-amber-900/95 border-amber-300/80 text-amber-100',
    };
  }

  if (category === 'loyalty') {
    return {
      type: norm,
      label: `Loyalty ${count}`,
      shortLabel: `${count}`,
      category,
      tooltip: `${count} Loyalty counter${count === 1 ? '' : 's'}`,
      colorClass: 'bg-slate-900/95 border-amber-400/85 text-amber-200',
    };
  }

  const titled = norm
    .split(' ')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  const abbrev =
    norm === 'charge'
      ? `◆${count}`
      : `${titled.slice(0, 3).toUpperCase()}${count > 1 ? count : ''}`;
  return {
    type: norm,
    label: `${titled} ×${count}`,
    shortLabel: abbrev,
    category,
    tooltip: `${count} ${titled} counter${count === 1 ? '' : 's'}`,
    colorClass: 'bg-slate-900/95 border-slate-500/80 text-slate-200',
  };
}
