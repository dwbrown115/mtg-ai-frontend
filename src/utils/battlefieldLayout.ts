export type ViewportHeightTier = 'cramped' | 'compact' | 'standard' | 'spacious';
export type ViewportWidthTier = 'mobile' | 'tablet' | 'desktop' | 'ultrawide';
export type ViewportAspectClass =
  | 'portrait'
  | 'square'
  | 'landscape'
  | 'ultrawide';
export type CardDensity = 'mini' | 'compact' | 'standard';
export type BattlefieldFocus = 'opponent' | 'center' | 'player';

export interface ViewportMetrics {
  width: number;
  height: number;
  aspectRatio: number;
  heightTier: ViewportHeightTier;
  widthTier: ViewportWidthTier;
  aspectClass: ViewportAspectClass;
  cardDensity: CardDensity;
  handCardDensity: CardDensity;
  recommendCollapsedHand: boolean;
  useCompactChrome: boolean;
  defaultBoardZoom: number;
}

export const BOARD_ZOOM_MIN = 0.6;
export const BOARD_ZOOM_MAX = 1.35;
export const BOARD_ZOOM_STEP = 0.1;

export function clampBoardZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  const clamped = Math.min(BOARD_ZOOM_MAX, Math.max(BOARD_ZOOM_MIN, zoom));
  return Math.round(clamped * 100) / 100;
}

export function stepBoardZoom(currentZoom: number, direction: 1 | -1): number {
  return clampBoardZoom(currentZoom + direction * BOARD_ZOOM_STEP);
}

/**
 * Classifies any browser viewport dimensions into responsive tiers for the
 * tabletop playfield, card density, and collapsible hand defaults.
 */
export function classifyViewport(
  rawWidth: number,
  rawHeight: number
): ViewportMetrics {
  const width = Math.max(320, Math.round(rawWidth || 1440));
  const height = Math.max(320, Math.round(rawHeight || 900));
  const aspectRatio = Math.round((width / height) * 100) / 100;

  let heightTier: ViewportHeightTier;
  if (height <= 560) {
    heightTier = 'cramped';
  } else if (height <= 780) {
    heightTier = 'compact';
  } else if (height <= 960) {
    heightTier = 'standard';
  } else {
    heightTier = 'spacious';
  }

  let widthTier: ViewportWidthTier;
  if (width < 640) {
    widthTier = 'mobile';
  } else if (width < 1024) {
    widthTier = 'tablet';
  } else if (width < 1680) {
    widthTier = 'desktop';
  } else {
    widthTier = 'ultrawide';
  }

  let aspectClass: ViewportAspectClass;
  if (aspectRatio < 0.85) {
    aspectClass = 'portrait';
  } else if (aspectRatio <= 1.25) {
    aspectClass = 'square';
  } else if (aspectRatio <= 1.95) {
    aspectClass = 'landscape';
  } else {
    aspectClass = 'ultrawide';
  }

  const cardDensity: CardDensity =
    heightTier === 'cramped' || widthTier === 'mobile'
      ? 'mini'
      : heightTier === 'compact'
      ? 'compact'
      : 'standard';

  const handCardDensity: CardDensity =
    heightTier === 'cramped'
      ? 'mini'
      : heightTier === 'compact' || widthTier === 'mobile'
      ? 'compact'
      : 'standard';

  const recommendCollapsedHand = heightTier === 'cramped';
  const useCompactChrome = heightTier === 'cramped' || heightTier === 'compact';

  const defaultBoardZoom =
    heightTier === 'cramped'
      ? 0.85
      : heightTier === 'compact'
      ? 0.95
      : 1;

  return {
    width,
    height,
    aspectRatio,
    heightTier,
    widthTier,
    aspectClass,
    cardDensity,
    handCardDensity,
    recommendCollapsedHand,
    useCompactChrome,
    defaultBoardZoom,
  };
}

/**
 * Computes the target vertical scroll offset when jumping to the opponent's
 * side, the balanced clash center, or the player's side of the battlefield.
 */
export function computeFocusScrollTop(
  focus: BattlefieldFocus,
  scrollHeight: number,
  clientHeight: number
): number {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll === 0) return 0;
  if (focus === 'opponent') return 0;
  if (focus === 'player') return maxScroll;
  return Math.round(maxScroll / 2);
}

/**
 * Determines which battlefield focus region is currently closest to the
 * viewport's vertical scroll position.
 */
export function detectActiveFocus(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number
): BattlefieldFocus {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll <= 24) return 'center';
  const ratio = scrollTop / maxScroll;
  if (ratio <= 0.28) return 'opponent';
  if (ratio >= 0.72) return 'player';
  return 'center';
}

/**
 * Clamps drag-to-pan scroll coordinates to valid scroll bounds so the user can
 * smoothly pan across the entire playfield without losing the table off-screen.
 */
export function computeDragPanScroll(params: {
  startScrollLeft: number;
  startScrollTop: number;
  deltaX: number;
  deltaY: number;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}): { scrollLeft: number; scrollTop: number } {
  const maxLeft = Math.max(0, params.scrollWidth - params.clientWidth);
  const maxTop = Math.max(0, params.scrollHeight - params.clientHeight);
  const nextLeft = Math.min(
    maxLeft,
    Math.max(0, params.startScrollLeft - params.deltaX)
  );
  const nextTop = Math.min(
    maxTop,
    Math.max(0, params.startScrollTop - params.deltaY)
  );
  return {
    scrollLeft: Math.round(nextLeft),
    scrollTop: Math.round(nextTop),
  };
}
