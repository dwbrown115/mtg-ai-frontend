import {
  CardInstance,
  EffectAtom,
  ManaColor,
  ManaPool,
  ParsedManaCost,
  PlayerState,
} from './types';

export const MANA_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];
export const FIVE_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

export function emptyManaPool(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function totalManaInPool(pool: ManaPool): number {
  return pool.W + pool.U + pool.B + pool.R + pool.G + pool.C;
}

export function combineManaCosts(
  costA: string | undefined,
  costB: string | undefined
): string {
  return `${costA ?? ''}${costB ?? ''}`;
}

export function parseManaCost(
  manaCost?: string,
  xValue = 0
): ParsedManaCost {
  const colors: Record<ManaColor, number> = emptyManaPool();
  const hybrids: Array<[ManaColor, ManaColor]> = [];
  const symbols: string[] = [];
  let generic = 0;
  let xCount = 0;

  if (!manaCost) {
    return { generic: 0, colors, hybrids, xCount: 0, cmc: 0, symbols };
  }

  const regex = /\{([^}]+)\}/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(manaCost)) !== null) {
    const raw = match[1].trim().toUpperCase();
    symbols.push(raw);

    if (/^\d+$/.test(raw)) {
      generic += parseInt(raw, 10);
    } else if (raw === 'X') {
      xCount += 1;
      generic += Math.max(0, xValue);
    } else if (MANA_COLORS.includes(raw as ManaColor)) {
      colors[raw as ManaColor] += 1;
    } else if (raw.includes('/')) {
      const parts = raw.split('/');
      if (
        parts.length === 2 &&
        MANA_COLORS.includes(parts[0] as ManaColor) &&
        MANA_COLORS.includes(parts[1] as ManaColor)
      ) {
        hybrids.push([parts[0] as ManaColor, parts[1] as ManaColor]);
      } else if (parts[1] === 'P' && MANA_COLORS.includes(parts[0] as ManaColor)) {
        colors[parts[0] as ManaColor] += 1;
      } else {
        generic += 1;
      }
    }
  }

  const coloredSum = Object.values(colors).reduce((a, b) => a + b, 0);
  const cmc = generic + coloredSum + hybrids.length;

  return { generic, colors, hybrids, xCount, cmc, symbols };
}

export interface ManaSourceOption {
  instanceId: string;
  abilityId: string;
  sacrificeSelf?: boolean;
  options: ManaColor[][];
}

export function getEffectiveAddManaOptions(
  addMana: Extract<EffectAtom, { type: 'ADD_MANA' }>,
  sourceInstanceId: string,
  exileZones: CardInstance[][]
): ManaColor[][] {
  if (addMana.ifExiledWithSelf && addMana.ifExiledWithSelf.length > 0) {
    const hasLinkedExile = exileZones.some((zone) =>
      zone.some((c) => c.exiledByInstanceId === sourceInstanceId)
    );
    if (hasLinkedExile) {
      return addMana.ifExiledWithSelf;
    }
  }
  return addMana.options;
}

export function getAvailableManaSources(player: PlayerState): ManaSourceOption[] {
  const sources: ManaSourceOption[] = [];

  for (const perm of player.battlefield) {
    if (perm.tapped || perm.phasedOut) continue;
    const isCreature =
      perm.card.types.includes('Creature') ||
      Boolean(perm.isFaceDown) ||
      Boolean(perm.crewedUntilEndOfTurn);
    const hasHaste =
      perm.tempKeywords.some((k) => k.toLowerCase() === 'haste') ||
      perm.parsedAbilities.some(
        (a) =>
          a.kind === 'static_keyword' &&
          a.keywords?.some((k) => k.toLowerCase() === 'haste')
      );
    if (isCreature && perm.summoningSick && !hasHaste) continue;

    for (const ab of perm.parsedAbilities) {
      if (ab.kind === 'mana' && ab.cost?.tapSelf && !ab.cost.manaCost && !ab.cost.sacrificeSelf) {
        const addManaEffect = ab.effects.find((e) => e.type === 'ADD_MANA');
        if (addManaEffect && addManaEffect.type === 'ADD_MANA') {
          let scaledOptions = getEffectiveAddManaOptions(
            addManaEffect,
            perm.instanceId,
            [player.exile]
          );
          if (addManaEffect.scaleBySubtype) {
            const subLower = addManaEffect.scaleBySubtype.toLowerCase();
            const count = player.battlefield.filter((p) =>
              p.card.subtypes?.some((s) => s.toLowerCase() === subLower)
            ).length;
            if (count <= 0) continue;
            scaledOptions = scaledOptions.map((opt) => {
              const expanded: ManaColor[] = [];
              for (let i = 0; i < count; i++) expanded.push(...opt);
              return expanded;
            });
          }
          sources.push({
            instanceId: perm.instanceId,
            abilityId: ab.id,
            options: scaledOptions,
          });
          break;
        }
      }
    }
  }

  // Sort single-option lands before multi-option lands, and lands before creatures
  sources.sort((a, b) => {
    const permA = player.battlefield.find((p) => p.instanceId === a.instanceId);
    const permB = player.battlefield.find((p) => p.instanceId === b.instanceId);
    const isCreatureA = permA?.card.types.includes('Creature') ? 1 : 0;
    const isCreatureB = permB?.card.types.includes('Creature') ? 1 : 0;
    if (isCreatureA !== isCreatureB) return isCreatureA - isCreatureB;
    return a.options.length - b.options.length;
  });

  return sources;
}

export interface PaymentPlan {
  playable: boolean;
  tappedSourceIds: string[];
  remainingPool: ManaPool;
}

/**
 * Arena-style Smart Auto-Tapper supporting {X} costs, hybrid symbols, multi-mana rocks, and subtype scaling.
 */
export function planManaPayment(
  manaCostString: string | undefined,
  player: PlayerState,
  excludeInstanceId?: string,
  xValue = 0
): PaymentPlan {
  const cost = parseManaCost(manaCostString, xValue);
  const pool: ManaPool = { ...player.manaPool };
  const sources = getAvailableManaSources(player).filter(
    (s) => s.instanceId !== excludeInstanceId
  );

  const neededColors: ManaColor[] = [];
  for (const c of MANA_COLORS) {
    for (let i = 0; i < cost.colors[c]; i++) {
      neededColors.push(c);
    }
  }

  const unsatisfiedColors: ManaColor[] = [];
  for (const reqColor of neededColors) {
    if (pool[reqColor] > 0) {
      pool[reqColor] -= 1;
    } else {
      unsatisfiedColors.push(reqColor);
    }
  }

  const unsatisfiedHybrids: Array<[ManaColor, ManaColor]> = [];
  for (const [c1, c2] of cost.hybrids) {
    if (pool[c1] > 0) {
      pool[c1] -= 1;
    } else if (pool[c2] > 0) {
      pool[c2] -= 1;
    } else {
      unsatisfiedHybrids.push([c1, c2]);
    }
  }

  const usedIndices = new Set<number>();
  const extraGeneratedPool: ManaPool = emptyManaPool();

  function assignColored(reqIdx: number): boolean {
    if (reqIdx >= unsatisfiedColors.length) {
      return assignHybrids(0);
    }
    const targetColor = unsatisfiedColors[reqIdx];

    if (extraGeneratedPool[targetColor] > 0) {
      extraGeneratedPool[targetColor] -= 1;
      if (assignColored(reqIdx + 1)) return true;
      extraGeneratedPool[targetColor] += 1;
    }

    for (let i = 0; i < sources.length; i++) {
      if (usedIndices.has(i)) continue;
      const src = sources[i];
      for (const opt of src.options) {
        if (opt.includes(targetColor)) {
          usedIndices.add(i);
          let consumedOne = false;
          for (const produced of opt) {
            if (!consumedOne && produced === targetColor) {
              consumedOne = true;
            } else {
              extraGeneratedPool[produced] += 1;
            }
          }
          if (assignColored(reqIdx + 1)) return true;
          consumedOne = false;
          for (const produced of opt) {
            if (!consumedOne && produced === targetColor) {
              consumedOne = true;
            } else {
              extraGeneratedPool[produced] -= 1;
            }
          }
          usedIndices.delete(i);
          break;
        }
      }
    }
    return false;
  }

  function assignHybrids(hybIdx: number): boolean {
    if (hybIdx >= unsatisfiedHybrids.length) {
      return checkGeneric();
    }
    const [c1, c2] = unsatisfiedHybrids[hybIdx];
    for (const candidate of [c1, c2]) {
      if (extraGeneratedPool[candidate] > 0) {
        extraGeneratedPool[candidate] -= 1;
        if (assignHybrids(hybIdx + 1)) return true;
        extraGeneratedPool[candidate] += 1;
      }
    }

    for (let i = 0; i < sources.length; i++) {
      if (usedIndices.has(i)) continue;
      const src = sources[i];
      for (const opt of src.options) {
        const matchColor = opt.find((c) => c === c1 || c === c2);
        if (matchColor) {
          usedIndices.add(i);
          let consumedOne = false;
          for (const produced of opt) {
            if (!consumedOne && produced === matchColor) {
              consumedOne = true;
            } else {
              extraGeneratedPool[produced] += 1;
            }
          }
          if (assignHybrids(hybIdx + 1)) return true;
          consumedOne = false;
          for (const produced of opt) {
            if (!consumedOne && produced === matchColor) {
              consumedOne = true;
            } else {
              extraGeneratedPool[produced] -= 1;
            }
          }
          usedIndices.delete(i);
          break;
        }
      }
    }
    return false;
  }

  const finalTapOrder: number[] = [];
  let finalPoolSnapshot: ManaPool = emptyManaPool();

  function checkGeneric(): boolean {
    const workingPool: ManaPool = {
      W: pool.W + extraGeneratedPool.W,
      U: pool.U + extraGeneratedPool.U,
      B: pool.B + extraGeneratedPool.B,
      R: pool.R + extraGeneratedPool.R,
      G: pool.G + extraGeneratedPool.G,
      C: pool.C + extraGeneratedPool.C,
    };

    let genericRemaining = cost.generic;

    const spendOrder: ManaColor[] = ['C', 'W', 'U', 'B', 'R', 'G'];
    for (const c of spendOrder) {
      const take = Math.min(workingPool[c], genericRemaining);
      workingPool[c] -= take;
      genericRemaining -= take;
    }

    const extraTapped: number[] = [];
    for (let i = 0; i < sources.length && genericRemaining > 0; i++) {
      if (usedIndices.has(i)) continue;
      const src = sources[i];
      const bestOpt = src.options[0];
      if (!bestOpt || bestOpt.length === 0) continue;
      extraTapped.push(i);
      for (const produced of bestOpt) {
        if (genericRemaining > 0) {
          genericRemaining -= 1;
        } else {
          workingPool[produced] += 1;
        }
      }
    }

    if (genericRemaining > 0) {
      return false;
    }

    finalTapOrder.length = 0;
    usedIndices.forEach((idx) => finalTapOrder.push(idx));
    extraTapped.forEach((idx) => finalTapOrder.push(idx));
    finalPoolSnapshot = workingPool;
    return true;
  }

  const ok = assignColored(0);
  if (!ok) {
    return {
      playable: false,
      tappedSourceIds: [],
      remainingPool: player.manaPool,
    };
  }

  return {
    playable: true,
    tappedSourceIds: finalTapOrder.map((idx) => sources[idx].instanceId),
    remainingPool: finalPoolSnapshot,
  };
}

export function computeMaxAffordableX(
  manaCostString: string | undefined,
  player: PlayerState,
  excludeInstanceId?: string
): number {
  const parsed = parseManaCost(manaCostString, 0);
  if (parsed.xCount === 0) return 0;

  // Dynamic upper bound from floating mana pool + max mana from all available sources (no artificial 25 cap)
  const poolTotal =
    player.manaPool.W +
    player.manaPool.U +
    player.manaPool.B +
    player.manaPool.R +
    player.manaPool.G +
    player.manaPool.C;
  const sources = getAvailableManaSources(player).filter(
    (s) => !excludeInstanceId || s.instanceId !== excludeInstanceId
  );
  const sourcesTotal = sources.reduce(
    (sum, s) => sum + Math.max(0, ...s.options.map((opt) => opt.length)),
    0
  );
  const maxPossible = Math.floor((poolTotal + sourcesTotal) / parsed.xCount);
  if (maxPossible <= 0) return 0;

  let lo = 0;
  let hi = maxPossible;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (planManaPayment(manaCostString, player, excludeInstanceId, mid).playable) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

export function canCastOrActivateCost(
  manaCost: string | undefined,
  player: PlayerState,
  sourcePerm?: CardInstance,
  xValue = 0
): boolean {
  return planManaPayment(manaCost, player, sourcePerm?.instanceId, xValue).playable;
}
