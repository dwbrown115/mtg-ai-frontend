import React, { useState } from 'react';
import cardBackImg from '../assets/LdOBU1I.jpg';
import { getCounterBadgeMeta } from '../engine/counters';
import { findCardAnywhere, getEffectiveStats } from '../engine/gameEngine';
import { AtomicCard, CardInstance, GameState } from '../engine/types';
import { CardDensity } from '../utils/battlefieldLayout';
import { ManaCostRow, ManaSymbol, OracleTextView } from './ManaSymbol';

export interface PlaneswalkerAbilityRow {
  costLabel: string;
  delta: number;
  sign: 'plus' | 'zero' | 'minus';
  body: string;
}

export interface ParsedPlaneswalkerLayout {
  passives: string[];
  loyaltyAbilities: PlaneswalkerAbilityRow[];
}

export function parsePlaneswalkerAbilities(
  text?: string
): ParsedPlaneswalkerLayout {
  const passives: string[] = [];
  const loyaltyAbilities: PlaneswalkerAbilityRow[] = [];
  if (!text) return { passives, loyaltyAbilities };

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const m = line.match(/^([+-−]?\d+|0)\s*:\s*(.+)$/);
    if (m) {
      const normalizedCost = m[1].replace(/\u2212/g, '-');
      const delta = parseInt(normalizedCost, 10);
      const sign: 'plus' | 'zero' | 'minus' =
        delta > 0 ? 'plus' : delta < 0 ? 'minus' : 'zero';
      const costLabel =
        delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : '0';
      loyaltyAbilities.push({
        costLabel,
        delta,
        sign,
        body: m[2].trim(),
      });
    } else {
      passives.push(line);
    }
  }
  return { passives, loyaltyAbilities };
}

/**
 * Official MTG-style Planeswalker loyalty cost arrow/shield icon (+N upward, 0 flat, −N downward).
 */
export const LoyaltyCostShield: React.FC<{
  delta: number;
  size?: 'xs' | 'sm' | 'md';
}> = ({ delta, size = 'sm' }) => {
  const sign = delta > 0 ? 'plus' : delta < 0 ? 'minus' : 'zero';
  const label =
    delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : '0';

  const dims =
    size === 'xs'
      ? 'w-[24px] h-[15px] text-[8px]'
      : size === 'sm'
      ? 'w-[30px] h-[19px] text-[9.5px]'
      : 'w-[36px] h-[23px] text-[11px]';

  const fill =
    sign === 'plus'
      ? '#15251e'
      : sign === 'minus'
      ? '#2a1419'
      : '#1b2029';
  const stroke =
    sign === 'plus'
      ? '#d6ad56'
      : sign === 'minus'
      ? '#e27b7b'
      : '#94a3b8';
  const textColor =
    sign === 'plus'
      ? 'text-amber-200'
      : sign === 'minus'
      ? 'text-rose-200'
      : 'text-slate-100';

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 font-mono font-bold tabular-nums leading-none select-none ${dims} ${textColor}`}
      aria-label={`Loyalty ${label}`}
    >
      <svg
        viewBox="0 0 36 24"
        className="absolute inset-0 w-full h-full"
        aria-hidden="true"
      >
        {sign === 'plus' ? (
          <path
            d="M18 1.5L33 7.5V19.5C33 21 31.8 22.5 30 22.5H6C4.2 22.5 3 21 3 19.5V7.5L18 1.5Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="1.8"
          />
        ) : sign === 'minus' ? (
          <path
            d="M5 1.5H31C32.2 1.5 33 2.5 33 4V15.5L18 22.5L3 15.5V4C3 2.5 3.8 1.5 5 1.5Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="1.8"
          />
        ) : (
          <path
            d="M5 2.5H31C32.2 2.5 33 3.5 33 5V17.5C33 19.5 31.2 21.5 29 21.5H7C4.8 21.5 3 19.5 3 17.5V5C3 3.5 3.8 2.5 5 2.5Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="1.8"
          />
        )}
      </svg>
      <span className="relative z-10">{label}</span>
    </span>
  );
};

/**
 * Official MTG-style heraldic bottom-right Planeswalker loyalty shield emblem.
 */
export const LoyaltyTotalShield: React.FC<{
  value: number | string;
  size?: 'sm' | 'md';
}> = ({ value, size = 'sm' }) => {
  const dims =
    size === 'md'
      ? 'w-10 h-9 text-xs'
      : 'w-8 h-7 text-[10px] sm:w-9 sm:h-8 sm:text-xs';

  return (
    <span
      data-testid="planeswalker-loyalty-shield"
      aria-label={`Loyalty ${value}`}
      title={`Current Loyalty: ${value}`}
      className={`relative inline-flex items-center justify-center shrink-0 font-mono font-extrabold text-amber-100 tabular-nums select-none drop-shadow ${dims}`}
    >
      <svg
        viewBox="0 0 40 36"
        className="absolute inset-0 w-full h-full"
        aria-hidden="true"
      >
        <path
          d="M5 4.5C11 2 29 2 35 4.5L37 16C37 24.5 28.5 31 20 34C11.5 31 3 24.5 3 16L5 4.5Z"
          fill="#1b140d"
          stroke="#e0b557"
          strokeWidth="2.2"
        />
        <path
          d="M8.5 7.5C13 5.8 27 5.8 31.5 7.5L33 16C33 22.3 26.5 27.2 20 29.8C13.5 27.2 7 22.3 7 16L8.5 7.5Z"
          fill="none"
          stroke="#f5d98e"
          strokeOpacity="0.35"
          strokeWidth="1"
        />
      </svg>
      <span className="relative z-10">{value}</span>
    </span>
  );
};

interface FramePalette {
  outer: string;
  headerBg: string;
  artBg: string;
  accent: string;
}

function getCardFramePalette(card: AtomicCard): FramePalette {
  const colors = card.colors?.length ? card.colors : card.colorIdentity ?? [];

  if (colors.length > 1) {
    return {
      outer: 'border-[#c59f52] bg-[#1e1a14]',
      headerBg: 'bg-[#2b2418] border-[#c59f52]/40',
      artBg: 'from-[#42331b] via-[#251d13] to-[#17130d]',
      accent: '#e2b964',
    };
  }

  switch (colors[0]) {
    case 'W':
      return {
        outer: 'border-[#d6ceb2] bg-[#1e1d19]',
        headerBg: 'bg-[#2c2a22] border-[#d6ceb2]/35',
        artBg: 'from-[#464131] via-[#29261d] to-[#191814]',
        accent: '#f3ecd2',
      };
    case 'U':
      return {
        outer: 'border-[#5798c9] bg-[#131c27]',
        headerBg: 'bg-[#1a2838] border-[#5798c9]/35',
        artBg: 'from-[#1e3f5c] via-[#15283a] to-[#0f1a26]',
        accent: '#7cc2f5',
      };
    case 'B':
      return {
        outer: 'border-[#7c6d8a] bg-[#17141c]',
        headerBg: 'bg-[#231e2b] border-[#7c6d8a]/35',
        artBg: 'from-[#352a42] via-[#211a29] to-[#131018]',
        accent: '#b6a3c7',
      };
    case 'R':
      return {
        outer: 'border-[#cf6446] bg-[#211412]',
        headerBg: 'bg-[#311c19] border-[#cf6446]/35',
        artBg: 'from-[#54241b] via-[#311713] to-[#1c0f0d]',
        accent: '#f08365',
      };
    case 'G':
      return {
        outer: 'border-[#549c6c] bg-[#131e17]',
        headerBg: 'bg-[#1b2c21] border-[#549c6c]/35',
        artBg: 'from-[#1f472d] via-[#152e1e] to-[#0e1d14]',
        accent: '#7cd498',
      };
    default:
      if (card.types.includes('Land')) {
        return {
          outer: 'border-[#9c8468] bg-[#1c1815]',
          headerBg: 'bg-[#29231d] border-[#9c8468]/35',
          artBg: 'from-[#3d3226] via-[#261f18] to-[#171310]',
          accent: '#cbb191',
        };
      }
      return {
        outer: 'border-[#8fa0b5] bg-[#161b22]',
        headerBg: 'bg-[#202731] border-[#8fa0b5]/35',
        artBg: 'from-[#323d4d] via-[#1e2530] to-[#131820]',
        accent: '#b8c7d9',
      };
  }
}

function renderCardTypeEmblem(card: AtomicCard, accent: string, sizeClass: string) {
  if (card.types.includes('Planeswalker')) {
    return (
      <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-75`} style={{ color: accent }} aria-hidden="true">
        <path fill="currentColor" d="M24 3l4.5 13.5L42 21l-13.5 4.5L24 39l-4.5-13.5L6 21l13.5-4.5L24 3zm0 28l2.5 7.5L34 41l-7.5 2.5L24 46l-2.5-2.5L14 41l7.5-2.5L24 31z" />
      </svg>
    );
  }
  if (card.types.includes('Instant')) {
    return (
      <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-65`} style={{ color: accent }} aria-hidden="true">
        <path fill="currentColor" d="M27 4L10 26h11l-4 18 19-23H25l2-17z" />
      </svg>
    );
  }
  if (card.types.includes('Sorcery')) {
    return (
      <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-65`} style={{ color: accent }} aria-hidden="true">
        <path fill="currentColor" d="M24 5c7 6 12 13 12 21a12 12 0 1 1-24 0c0-5 2.5-10 6.5-14.5-.5 4 1.5 6.5 4.5 7-1-4.5-.5-9 1-13.5z" />
      </svg>
    );
  }
  if (card.types.includes('Land')) {
    return (
      <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-60`} style={{ color: accent }} aria-hidden="true">
        <path fill="currentColor" d="M6 38l12-20 8 12 6-9 10 17H6zm27-23a4 4 0 1 1 0-8 4 4 0 0 1 0 8z" />
      </svg>
    );
  }
  if (card.types.includes('Creature')) {
    return (
      <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-60`} style={{ color: accent }} aria-hidden="true">
        <path fill="currentColor" d="M24 5l15 6v12c0 10.5-6.4 18.8-15 21-8.6-2.2-15-10.5-15-21V11l15-6zm0 6.5L14 15.5v7.5c0 7.1 4.2 13 10 14.9 5.8-1.9 10-7.8 10-14.9v-7.5l-10-4z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" className={`${sizeClass} opacity-60`} style={{ color: accent }} aria-hidden="true">
      <path fill="currentColor" d="M24 4L39 14v20L24 44 9 34V14L24 4zm0 8a12 12 0 1 0 0 24 12 12 0 0 0 0-24z" />
    </svg>
  );
}

const ROMAN_CHAPTERS = ['', 'I', 'II', 'III', 'IV', 'V'];

function renderCounterBadgeList(
  counters: Record<string, number> | undefined,
  opts: { isPlaneswalker: boolean; isSaga: boolean; maxBadges: number }
) {
  if (!counters) return null;
  const entries = Object.entries(counters).filter(([k, v]) => {
    if (v <= 0) return false;
    // Loyalty is displayed in the dedicated heraldic Planeswalker shield
    if (opts.isPlaneswalker && k === 'loyalty') return false;
    return true;
  });
  if (entries.length === 0) return null;

  const visible = entries.slice(0, opts.maxBadges);
  const overflow = entries.slice(opts.maxBadges);

  return (
    <div
      data-testid="card-counter-badges"
      className="flex items-center gap-0.5 flex-wrap text-[8px] sm:text-[9px] font-mono min-w-0 overflow-hidden"
    >
      {visible.map(([rawType, count]) => {
        const meta = getCounterBadgeMeta(rawType, count);
        let text = meta.shortLabel;
        if (rawType === '+1/+1') text = `+${count}`;
        else if (rawType === '-1/-1') text = `-${count}`;
        else if (opts.isSaga && rawType === 'lore') {
          text = ROMAN_CHAPTERS[count] ?? `L${count}`;
        } else if (meta.category === 'shield') {
          text = count > 1 ? `SHD×${count}` : 'SHD';
        } else if (meta.category === 'stun') {
          text = count > 1 ? `STN×${count}` : 'STN';
        } else if (meta.category === 'finality') {
          text = 'FIN';
        } else if (meta.category === 'keyword') {
          text = count > 1 ? `${meta.shortLabel}×${count}` : meta.shortLabel;
        } else if (meta.category === 'pt') {
          text = count > 1 ? `${rawType}×${count}` : rawType;
        } else {
          text = `${meta.shortLabel}×${count}`;
        }
        return (
          <span
            key={rawType}
            title={`${meta.label} counter${count > 1 ? ` ×${count}` : ''}`}
            className={`px-1 py-0.5 rounded border leading-none font-bold tabular-nums whitespace-nowrap ${meta.colorClass}`}
          >
            {text}
          </span>
        );
      })}
      {overflow.length > 0 && (
        <span
          title={overflow
            .map(([k, v]) => getCounterBadgeMeta(k, v).tooltip)
            .join(' · ')}
          className="px-1 py-0.5 rounded border border-slate-600/80 bg-slate-900/95 text-slate-300 italic leading-none font-semibold tabular-nums"
        >
          …+{overflow.length}
        </span>
      )}
    </div>
  );
}

export const CardBackView: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className={`relative rounded-lg overflow-hidden border border-amber-900/60 shadow-md select-none shrink-0 ${
        compact ? 'w-10 h-14 sm:w-11 sm:h-16' : 'w-20 h-28 sm:w-24 sm:h-[136px]'
      } bg-[#2b1d12]`}
    >
      {!imgFailed ? (
        <img
          src={cardBackImg}
          alt="Magic card back"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center bg-[#2a1d13]">
          <div className="w-5 h-7 rounded-full border border-amber-500/50" />
        </div>
      )}
    </div>
  );
};

interface CardViewProps {
  card: AtomicCard;
  instance?: CardInstance;
  gameState?: GameState;
  variant?: 'hand' | 'battlefield' | 'land' | 'full';
  density?: CardDensity;
  playable?: boolean;
  isValidTarget?: boolean;
  isSelected?: boolean;
  isAttacking?: boolean;
  isBlocking?: boolean;
  combatBadgeText?: string;
  attachedCards?: CardInstance[];
  onInspectAttachment?: (att: CardInstance) => void;
  draggableCard?: boolean;
  isDropTarget?: boolean;
  onDragStartCard?: (e: React.DragEvent) => void;
  onDragEndCard?: (e: React.DragEvent) => void;
  onDragOverCard?: (e: React.DragEvent) => void;
  onDropOnCard?: (e: React.DragEvent) => void;
  onClick?: () => void;
  onInspect?: () => void;
}

export const CardView: React.FC<CardViewProps> = ({
  card,
  instance,
  gameState,
  variant = 'hand',
  density = 'standard',
  playable = false,
  isValidTarget = false,
  isSelected = false,
  isAttacking = false,
  isBlocking = false,
  combatBadgeText,
  attachedCards,
  onInspectAttachment,
  draggableCard = false,
  isDropTarget = false,
  onDragStartCard,
  onDragEndCard,
  onDragOverCard,
  onDropOnCard,
  onClick,
  onInspect,
}) => {
  const [artErr, setArtErr] = useState(false);
  const palette = getCardFramePalette(card);

  const stats =
    instance && gameState ? getEffectiveStats(instance, gameState) : null;

  const isFaceDown = Boolean(instance?.isFaceDown && variant === 'battlefield');
  const numericBaseP = isFaceDown
    ? 2
    : card.power && /^-?\d+$/.test(card.power)
    ? parseInt(card.power, 10)
    : 0;
  const numericBaseT = isFaceDown
    ? 2
    : card.toughness && /^-?\d+$/.test(card.toughness)
    ? parseInt(card.toughness, 10)
    : 0;
  const displayP = stats ? stats.power : numericBaseP;
  const displayT = stats
    ? stats.toughness - (instance?.damageMarked ?? 0)
    : numericBaseT;
  const ptText =
    !stats && !isFaceDown && (card.power === '*' || card.toughness === '*')
      ? `${card.power ?? '*'}/${card.toughness ?? '*'}`
      : `${displayP}/${displayT}`;

  const isCreature =
    card.types.includes('Creature') ||
    isFaceDown ||
    Boolean(instance?.crewedUntilEndOfTurn);
  const isPlaneswalker = !isFaceDown && card.types.includes('Planeswalker');
  const isSaga = !isFaceDown && Boolean(card.subtypes?.includes('Saga'));
  const tapped = instance?.tapped ?? false;
  const phasedOut = Boolean(instance?.phasedOut);
  const customNote = instance?.customNote;
  const pwLayout = isPlaneswalker
    ? parsePlaneswalkerAbilities(card.text)
    : null;
  const displayLoyalty = stats ? stats.loyalty : card.loyalty ?? '0';

  const attachedHostName =
    instance?.attachedToId && gameState
      ? findCardAnywhere(gameState, instance.attachedToId)?.card.card.name
      : undefined;

  // Compact Land tile (responsive mobile & desktop)
  if (variant === 'land') {
    const landCounters = renderCounterBadgeList(instance?.counters, {
      isPlaneswalker: false,
      isSaga,
      maxBadges: 2,
    });
    return (
      <div
        draggable={draggableCard}
        onDragStart={onDragStartCard}
        onDragEnd={onDragEndCard}
        onDragOver={onDragOverCard}
        onDrop={onDropOnCard}
        className={`group relative transition-transform duration-150 ${
          tapped ? 'rotate-[12deg] opacity-75 scale-95' : 'sm:hover:-translate-y-0.5'
        }`}
      >
        <button
          type="button"
          onClick={onClick}
          onContextMenu={(e) => {
            if (onInspect) {
              e.preventDefault();
              onInspect();
            }
          }}
          aria-label={`${card.name}${tapped ? ' (Tapped)' : ''}`}
          className={`${
            density === 'mini'
              ? 'w-[74px] h-[48px] p-1'
              : density === 'compact'
              ? 'w-[84px] h-[54px] p-1'
              : 'w-20 h-14 sm:w-24 sm:h-16 p-1 sm:p-1.5'
          } rounded-md border text-left flex flex-col justify-between shadow-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
            palette.outer
          } ${
            isValidTarget || isDropTarget
              ? 'ring-2 ring-rose-400 shadow-rose-500/25'
              : isSelected
              ? 'ring-2 ring-amber-400'
              : 'hover:border-amber-300/80'
          }`}
        >
          <div className="flex items-center justify-between gap-1 w-full pr-3 sm:pr-0">
            <span className="text-[10px] sm:text-[11px] font-semibold text-slate-100 truncate">
              {card.name}
            </span>
          </div>
          {landCounters && <div className="w-full">{landCounters}</div>}
          {instance && gameState && (() => {
            const linked = [
              ...gameState.players[0].exile,
              ...gameState.players[1].exile,
            ].filter((c) => c.exiledByInstanceId === instance.instanceId);
            if (linked.length === 0) return null;
            return (
              <div
                data-testid={`land-imprinted-badge-${instance.instanceId}`}
                title={`Exiled with ${card.name}: ${linked.map((c) => c.card.name).join(', ')}`}
                className="w-full px-1 py-0.2 rounded bg-cyan-950/90 border border-cyan-400/50 text-[8px] font-mono text-cyan-200 truncate"
              >
                EXILED: {linked[0].card.name}
              </div>
            );
          })()}
          <div className="flex items-center justify-between gap-1 text-[10px] text-slate-300 w-full">
            <span className="inline-flex items-center gap-0.5">
              {(card.colorIdentity && card.colorIdentity.length > 0
                ? card.colorIdentity
                : ['C']
              ).map((c) => (
                <ManaSymbol key={c} symbol={c} size="xs" />
              ))}
            </span>
            {customNote ? (
              <span className="font-mono text-[9px] text-amber-300 truncate max-w-[42px]">
                ✎{customNote}
              </span>
            ) : tapped ? (
              <span className="font-mono text-[9px] text-amber-300 shrink-0">
                TAP
              </span>
            ) : (
              <span className="text-[9px] text-slate-400 truncate">Ready</span>
            )}
          </div>
        </button>
        {onInspect && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onInspect();
            }}
            aria-label={`Inspect ${card.name}`}
            className="opacity-95 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 absolute top-1 right-1 w-4 h-4 rounded-full bg-slate-900/95 border border-slate-600 text-[9px] text-slate-200 flex items-center justify-center hover:border-amber-400 transition-opacity z-20"
          >
            i
          </button>
        )}
      </div>
    );
  }

  // Battlefield Permanent Compact Card (responsive on 390px mobile & 1440px desktop)
  if (variant === 'battlefield') {
    const resolvedCombatBadge =
      combatBadgeText ?? (isAttacking ? 'ATK' : isBlocking ? 'BLK' : null);
    const displayName = isFaceDown ? 'Face-Down (2/2)' : card.name;
    const counterBadges = renderCounterBadgeList(instance?.counters, {
      isPlaneswalker,
      isSaga,
      maxBadges: 4,
    });

    return (
      <div
        draggable={draggableCard}
        onDragStart={onDragStartCard}
        onDragEnd={onDragEndCard}
        onDragOver={onDragOverCard}
        onDrop={onDropOnCard}
        className={`group relative flex flex-col items-center transition-transform duration-150 ${
          tapped ? 'rotate-[10deg] opacity-80' : 'sm:hover:-translate-y-1'
        } ${phasedOut ? 'opacity-45' : ''}`}
      >
        {/* Visually Tucked Attached Auras & Equipment */}
        {attachedCards && attachedCards.length > 0 && (
          <div className="flex flex-col items-center w-full -mb-1 z-0">
            {attachedCards.map((att) => (
              <button
                key={att.instanceId}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectAttachment?.(att);
                }}
                aria-label={`Attached ${att.card.name}`}
                className="w-[92px] sm:w-[116px] px-1.5 py-0.5 rounded-t-md border border-amber-500/60 bg-[#261e13] hover:bg-[#342919] text-[9px] sm:text-[10px] font-medium text-amber-200 flex items-center justify-between gap-1 shadow"
              >
                <span className="truncate">⛓ {att.card.name}</span>
                <span className="text-[8px] text-amber-400 shrink-0">⋯</span>
              </button>
            ))}
          </div>
        )}

        <div className="relative z-10">
          <button
            type="button"
            onClick={onClick}
            onContextMenu={(e) => {
              if (onInspect) {
                e.preventDefault();
                onInspect();
              }
            }}
            data-card-type={isPlaneswalker ? 'planeswalker' : undefined}
            aria-label={`${displayName}${
              isCreature
                ? ` ${ptText}`
                : isPlaneswalker
                ? ` Loyalty ${displayLoyalty}`
                : ''
            }${tapped ? ' Tapped' : ''}${isAttacking ? ' Attacking' : ''}`}
            className={`${
              density === 'mini'
                ? 'w-[92px] h-[116px] p-1'
                : density === 'compact'
                ? 'w-[108px] h-[136px] p-1.5'
                : 'w-[104px] h-[136px] sm:w-[132px] sm:h-[166px] p-1 sm:p-1.5'
            } rounded-lg border-2 flex flex-col justify-between text-left shadow-lg transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              phasedOut ? 'border-dashed' : ''
            } ${
              isFaceDown
                ? 'border-amber-800/80 bg-[#1f160f]'
                : isPlaneswalker
                ? `${palette.outer} ring-1 ring-amber-400/30`
                : palette.outer
            } ${
              isValidTarget || isDropTarget
                ? 'ring-2 ring-rose-400 shadow-rose-500/30'
                : isAttacking
                ? 'ring-2 ring-amber-400 -translate-y-1'
                : isBlocking
                ? 'ring-2 ring-sky-400'
                : isSelected
                ? 'ring-2 ring-emerald-400'
                : 'hover:border-amber-300/80'
            }`}
          >
            {/* Header */}
            <div
              className={`flex items-center justify-between gap-1 px-1 sm:px-1.5 py-0.5 rounded border ${
                isFaceDown
                  ? 'bg-[#2c1f14] border-amber-700/40'
                  : isPlaneswalker
                  ? `${palette.headerBg} border-amber-400/45`
                  : palette.headerBg
              } w-full`}
            >
              <span className="text-[10px] sm:text-[11px] font-semibold text-slate-100 truncate">
                {displayName}
              </span>
              {!isFaceDown && (
                <span className="hidden sm:inline-flex shrink-0">
                  <ManaCostRow manaCost={card.manaCost} size="xs" />
                </span>
              )}
            </div>

            {/* Art / Emblem Window */}
            <div
              className={`relative w-full ${
                isPlaneswalker
                  ? density === 'mini'
                    ? 'h-5'
                    : 'h-6 sm:h-7'
                  : density === 'mini'
                  ? 'h-8'
                  : density === 'compact'
                  ? 'h-10'
                  : 'h-10 sm:h-14'
              } rounded overflow-hidden bg-gradient-to-br ${
                palette.artBg
              } border border-white/10 flex items-center justify-center my-0.5 shrink-0`}
            >
              {isFaceDown ? (
                <img
                  src={cardBackImg}
                  alt="Face-down card"
                  className="w-full h-full object-cover"
                />
              ) : card.imageUrl && !artErr ? (
                <img
                  src={card.imageUrl}
                  alt={card.name}
                  referrerPolicy="no-referrer"
                  onError={() => setArtErr(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                renderCardTypeEmblem(
                  card,
                  palette.accent,
                  isPlaneswalker ? 'w-5 h-5 sm:w-7 sm:h-7' : 'w-6 h-6 sm:w-8 sm:h-8'
                )
              )}

              <div className="absolute top-0.5 left-1 right-1 flex flex-wrap items-center gap-0.5 text-[8px] sm:text-[9px] font-mono">
                {instance?.isToken && (
                  <span className="px-1 bg-black/75 text-amber-200 rounded">
                    TOK
                  </span>
                )}
                {phasedOut && (
                  <span
                    title="Phased out (treated as though it does not exist until your next untap step)"
                    className="px-1 bg-indigo-950/95 border border-indigo-400/60 text-indigo-200 rounded"
                  >
                    PHASED
                  </span>
                )}
                {instance?.crewedUntilEndOfTurn && (
                  <span
                    data-testid="crewed-badge"
                    title="Crewed Vehicle (artifact creature until end of turn)"
                    className="px-1 bg-amber-950/95 border border-amber-400/60 text-amber-200 rounded"
                  >
                    CREWED
                  </span>
                )}
                {instance && gameState && (() => {
                  const linked = [
                    ...gameState.players[0].exile,
                    ...gameState.players[1].exile,
                  ].filter((c) => c.exiledByInstanceId === instance.instanceId);
                  if (linked.length === 0) return null;
                  return (
                    <span
                      data-testid={`perm-exiled-badge-${instance.instanceId}`}
                      title={`Exiled with ${card.name}: ${linked.map((c) => c.card.name).join(', ')}`}
                      className="px-1 bg-cyan-950/95 border border-cyan-400/60 text-cyan-200 rounded truncate max-w-[80px]"
                    >
                      EXILED ({linked.length})
                    </span>
                  );
                })()}
                {instance?.isSaddled && (
                  <span
                    title="Saddled Mount until end of turn"
                    className="px-1 bg-emerald-950/95 border border-emerald-400/60 text-emerald-200 rounded"
                  >
                    SADDLED
                  </span>
                )}
                {instance?.suspected && (
                  <span
                    title="Suspected (has Menace and can't block)"
                    className="px-1 bg-rose-950/95 border border-rose-400/60 text-rose-200 rounded"
                  >
                    SUSPECT
                  </span>
                )}
                {instance?.goadedUntilTurn !== undefined &&
                  gameState &&
                  gameState.turnNumber <= instance.goadedUntilTurn && (
                    <span
                      title="Goaded (must attack if able)"
                      className="px-1 bg-orange-950/95 border border-orange-400/60 text-orange-200 rounded"
                    >
                      GOADED
                    </span>
                  )}
                {instance?.detainedUntilTurn !== undefined &&
                  gameState &&
                  gameState.turnNumber <= instance.detainedUntilTurn && (
                    <span
                      title="Detained (can't attack, block, or activate abilities)"
                      className="px-1 bg-sky-950/95 border border-sky-400/60 text-sky-200 rounded"
                    >
                      DETAINED
                    </span>
                  )}
                {(instance?.regeneratedThisTurn ?? 0) > 0 && (
                  <span
                    title="Regeneration shield active this turn"
                    className="px-1 bg-teal-950/95 border border-teal-400/60 text-teal-200 rounded"
                  >
                    REGEN
                  </span>
                )}
                {instance?.isRenowned && (
                  <span
                    title="Renowned"
                    className="px-1 bg-yellow-950/95 border border-yellow-400/60 text-yellow-200 rounded"
                  >
                    RENOWN
                  </span>
                )}
                {instance?.isMonstrous && (
                  <span
                    title="Monstrous"
                    className="px-1 bg-fuchsia-950/95 border border-fuchsia-400/60 text-fuchsia-200 rounded"
                  >
                    MONSTROUS
                  </span>
                )}
                {isFaceDown &&
                  (instance?.faceDownKind === 'disguise' ||
                    instance?.faceDownKind === 'cloak') && (
                    <span
                      title="Face-down with Ward {2}"
                      className="px-1 bg-cyan-950/95 border border-cyan-400/60 text-cyan-200 rounded"
                    >
                      WARD {'{2}'}
                    </span>
                  )}
                {instance?.tempControlRevertTo !== undefined && (
                  <span
                    title="Temporary control until end of turn"
                    className="px-1 bg-rose-900/90 text-rose-100 rounded"
                  >
                    STOLEN
                  </span>
                )}
                {isCreature && instance?.summoningSick && (
                  <span
                    title="Summoning sickness"
                    className="px-1 bg-black/75 text-slate-300 rounded"
                  >
                    ZZZ
                  </span>
                )}
                {isPlaneswalker && instance?.loyaltyUsedThisTurn && (
                  <span
                    title="Loyalty ability already activated this turn"
                    className="px-1 bg-black/80 text-amber-300/90 rounded"
                  >
                    USED
                  </span>
                )}
              </div>
              {resolvedCombatBadge && (
                <div
                  className={`absolute bottom-0.5 right-1 max-w-[88px] sm:max-w-[112px] truncate px-1 rounded text-[8px] sm:text-[9px] font-mono font-bold ${
                    isAttacking
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-sky-400 text-slate-950'
                  }`}
                >
                  {resolvedCombatBadge}
                </div>
              )}
            </div>

            {/* Body: Authentic Planeswalker Loyalty Rows OR Standard Oracle Preview */}
            {isPlaneswalker && pwLayout ? (
              <div
                data-testid="planeswalker-battlefield-abilities"
                className="flex-1 w-full overflow-hidden rounded bg-black/35 border border-amber-500/20 divide-y divide-white/10"
              >
                {pwLayout.loyaltyAbilities.slice(0, 3).map((ab, idx) => (
                  <div
                    key={idx}
                    className={`flex items-center gap-1 px-1 py-[1.5px] ${
                      idx % 2 === 1 ? 'bg-white/[0.04]' : ''
                    }`}
                  >
                    <LoyaltyCostShield delta={ab.delta} size="xs" />
                    <span className="text-[8px] sm:text-[8.5px] text-slate-200 leading-tight truncate">
                      {ab.body}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 w-full overflow-hidden px-0.5 text-[9px] sm:text-[10px] text-slate-300 leading-tight">
                {customNote ? (
                  <div className="text-[9px] font-mono text-amber-300 truncate mb-0.5">
                    ✎ {customNote}
                  </div>
                ) : attachedHostName ? (
                  <div className="text-[9px] font-mono text-amber-300 truncate mb-0.5">
                    ⛓ {attachedHostName}
                  </div>
                ) : null}
                {isFaceDown ? (
                  <span className="text-slate-400">
                    Colorless 2/2 creature (Inspect to turn face-up)
                  </span>
                ) : (
                  <OracleTextView text={card.text} size="xs" />
                )}
              </div>
            )}

            {/* Bottom Bar: CR 122 Counters & Power/Toughness or Heraldic Loyalty Shield */}
            <div className="flex items-end justify-between w-full pt-0.5 gap-1">
              <div className="min-w-0 flex-1">{counterBadges}</div>
              {isCreature && (
                <div
                  className={`px-1 sm:px-1.5 py-0.5 rounded border font-mono text-[10px] sm:text-xs font-bold tabular-nums shrink-0 ${
                    (instance?.damageMarked ?? 0) > 0
                      ? 'bg-rose-950 border-rose-500/60 text-rose-200'
                      : displayP > numericBaseP || displayT > numericBaseT
                      ? 'bg-emerald-950 border-emerald-500/60 text-emerald-200'
                      : displayP < numericBaseP || displayT < numericBaseT
                      ? 'bg-purple-950 border-purple-500/60 text-purple-200'
                      : 'bg-slate-900 border-slate-600 text-slate-100'
                  }`}
                >
                  {ptText}
                </div>
              )}
              {isPlaneswalker && (
                <LoyaltyTotalShield value={displayLoyalty} size="sm" />
              )}
            </div>
          </button>

          {onInspect && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspect();
              }}
              aria-label={`Inspect or modify ${card.name}`}
              className="opacity-95 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 absolute top-7 right-1.5 w-5 h-5 rounded-full bg-slate-900/95 border border-slate-500 text-[10px] font-semibold text-slate-100 flex items-center justify-center hover:border-amber-400 hover:text-amber-300 shadow transition-opacity z-20"
            >
              ⋯
            </button>
          )}
        </div>
      </div>
    );
  }

  // Hand or Full Inspector Card
  const isFull = variant === 'full';
  const fullCounterBadges = isFull
    ? renderCounterBadgeList(instance?.counters, {
        isPlaneswalker,
        isSaga,
        maxBadges: 10,
      })
    : null;

  return (
    <div
      draggable={draggableCard && !isFull}
      onDragStart={onDragStartCard}
      onDragEnd={onDragEndCard}
      className={`group relative shrink-0 transition-transform duration-150 ${
        !isFull ? 'sm:hover:-translate-y-2 sm:hover:z-20' : ''
      } ${draggableCard && !isFull ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      <button
        type="button"
        onClick={onClick}
        onContextMenu={(e) => {
          if (onInspect) {
            e.preventDefault();
            onInspect();
          }
        }}
        data-card-type={isPlaneswalker ? 'planeswalker' : undefined}
        aria-label={`${card.name}${playable ? ' (Playable)' : ''}`}
        className={`${
          isFull
            ? 'w-60 sm:w-64 h-[356px] sm:h-[372px] p-2.5'
            : density === 'mini'
            ? 'w-[104px] h-[136px] p-1'
            : density === 'compact'
            ? 'w-[122px] h-[162px] p-1.5'
            : 'w-[112px] h-[158px] sm:w-[144px] sm:h-[196px] p-1 sm:p-1.5'
        } rounded-xl border-2 flex flex-col justify-between text-left shadow-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
          isPlaneswalker
            ? `${palette.outer} ring-1 ring-amber-400/35`
            : palette.outer
        } ${
          isValidTarget
            ? 'ring-2 ring-rose-400 shadow-rose-500/25'
            : playable
            ? 'ring-2 ring-cyan-400/90 shadow-cyan-500/20'
            : isSelected
            ? 'ring-2 ring-amber-400'
            : ''
        }`}
      >
        {/* Title & Mana Cost */}
        <div
          className={`flex items-center justify-between gap-1 px-1.5 sm:px-2 py-0.5 sm:py-1 rounded border ${
            isPlaneswalker
              ? `${palette.headerBg} border-amber-400/45`
              : palette.headerBg
          } w-full`}
        >
          <span
            className={`font-display font-semibold text-slate-100 truncate ${
              isFull ? 'text-sm' : 'text-[10px] sm:text-[11px]'
            }`}
          >
            {card.name}
          </span>
          <ManaCostRow manaCost={card.manaCost} size={isFull ? 'sm' : 'xs'} />
        </div>

        {/* Art Box */}
        <div
          className={`relative w-full ${
            isFull
              ? isPlaneswalker
                ? 'h-24 sm:h-28'
                : 'h-28 sm:h-32'
              : density === 'mini'
              ? 'h-7'
              : density === 'compact'
              ? 'h-9'
              : 'h-10 sm:h-12'
          } rounded overflow-hidden bg-gradient-to-br ${
            palette.artBg
          } border ${
            isPlaneswalker ? 'border-amber-400/25' : 'border-white/10'
          } flex items-center justify-center my-0.5 sm:my-1 shrink-0`}
        >
          {card.imageUrl && !artErr ? (
            <img
              src={card.imageUrl}
              alt={card.name}
              referrerPolicy="no-referrer"
              onError={() => setArtErr(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            renderCardTypeEmblem(
              card,
              palette.accent,
              isFull ? 'w-12 h-12 sm:w-14 sm:h-14' : 'w-6 h-6 sm:w-8 sm:h-8'
            )
          )}
        </div>

        {/* Type Line */}
        <div
          className={`flex items-center justify-between px-1 sm:px-1.5 py-0.5 rounded bg-black/40 border ${
            isPlaneswalker ? 'border-amber-400/30' : 'border-white/10'
          } w-full ${
            isFull ? 'text-xs' : 'text-[9px] sm:text-[10px]'
          } text-slate-200 font-medium`}
        >
          <span className="truncate">{card.type}</span>
          {card.printings?.[0] && (
            <span className="hidden sm:inline font-mono text-[9px] text-slate-400 ml-1 shrink-0">
              {card.printings[0]}
            </span>
          )}
        </div>

        {/* Oracle Text Box: Structured Planeswalker Loyalty Layout vs Standard Box */}
        {isPlaneswalker && pwLayout ? (
          <div
            data-testid="planeswalker-loyalty-box"
            className={`flex-1 w-full mt-0.5 sm:mt-1 rounded bg-black/35 border border-amber-400/25 overflow-y-auto divide-y divide-white/10 ${
              isFull ? 'text-[11px]' : 'text-[8.5px] sm:text-[9.5px]'
            } text-slate-100 leading-snug`}
          >
            {pwLayout.passives.length > 0 && (
              <div className="px-1.5 py-1 bg-black/25 text-slate-200">
                {pwLayout.passives.map((p, idx) => (
                  <div key={idx}>
                    <OracleTextView text={p} size="xs" />
                  </div>
                ))}
              </div>
            )}
            {pwLayout.loyaltyAbilities.map((ab, idx) => (
              <div
                key={idx}
                className={`flex ${
                  isFull ? 'items-start gap-1.5 px-1.5 py-1.5' : 'items-center gap-1 px-1 py-[2px]'
                } ${idx % 2 === 1 ? 'bg-white/[0.045]' : ''}`}
              >
                <div className={isFull ? 'pt-0.5 shrink-0' : 'shrink-0'}>
                  <LoyaltyCostShield
                    delta={ab.delta}
                    size={isFull ? 'sm' : 'xs'}
                  />
                </div>
                <div
                  className={`min-w-0 flex-1 ${
                    isFull ? '' : 'truncate text-[8px] sm:text-[8.5px] leading-tight'
                  }`}
                >
                  {isFull ? (
                    <OracleTextView text={ab.body} size="xs" />
                  ) : (
                    ab.body
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            className={`flex-1 w-full mt-0.5 sm:mt-1 px-1 sm:px-1.5 py-0.5 sm:py-1 rounded bg-black/30 border border-white/5 overflow-y-auto ${
              isFull ? 'text-xs' : 'text-[9px] sm:text-[10px]'
            } text-slate-200 leading-tight`}
          >
            {customNote && (
              <div className="text-[9px] font-mono text-amber-300 truncate mb-0.5">
                ✎ {customNote}
              </div>
            )}
            <OracleTextView text={card.text} size="xs" />
          </div>
        )}

        {/* Footer: Counters + P/T or Heraldic Planeswalker Loyalty Shield */}
        <div className="flex items-end justify-between w-full pt-0.5 sm:pt-1 min-h-[22px] gap-1">
          <div className="min-w-0 flex-1">{fullCounterBadges}</div>
          {card.types.includes('Creature') && (
            <span className="px-1.5 sm:px-2 py-0.5 rounded border border-slate-500 bg-slate-900 font-mono text-[10px] sm:text-xs font-bold text-slate-100 tabular-nums shrink-0">
              {ptText}
            </span>
          )}
          {card.types.includes('Planeswalker') && (
            <LoyaltyTotalShield
              value={displayLoyalty}
              size={isFull ? 'md' : 'sm'}
            />
          )}
        </div>
      </button>

      {onInspect && !isFull && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onInspect();
          }}
          aria-label={`Inspect ${card.name}`}
          className="opacity-95 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 absolute bottom-1.5 left-1.5 w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-slate-900/95 border border-slate-500 text-[11px] sm:text-xs font-mono font-semibold text-slate-100 flex items-center justify-center hover:border-amber-400 shadow transition-opacity z-30"
        >
          i
        </button>
      )}
    </div>
  );
};
