import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import cardBackImg from '../assets/LdOBU1I.jpg';
import { CardInstance, GameState, PlayerState } from '../engine/types';
import {
  BattlefieldFocus,
  BOARD_ZOOM_MAX,
  BOARD_ZOOM_MIN,
  CardDensity,
  clampBoardZoom,
  computeDragPanScroll,
  computeFocusScrollTop,
  detectActiveFocus,
  stepBoardZoom,
} from '../utils/battlefieldLayout';
import { CardView } from './CardView';

export interface BattlefieldViewportProps {
  gameState: GameState;
  topPlayer: PlayerState;
  bottomPlayer: PlayerState;
  topLands: CardInstance[];
  topCreatures: CardInstance[];
  topSupport: CardInstance[];
  bottomLands: CardInstance[];
  bottomCreatures: CardInstance[];
  bottomSupport: CardInstance[];
  playableFlashbackCount: number;
  cardDensity: CardDensity;
  defaultZoom: number;
  validTargetSet: Set<string>;
  validBlockableAttackerSet: Set<string>;
  selectedBlockerId: string | null;
  attachmentsByHostId: Map<string, CardInstance[]>;
  draggedCard: {
    instance: CardInstance;
    fromZone: 'hand' | 'battlefield';
  } | null;
  targetingActive: boolean;
  hasOpponentValidTarget: boolean;
  isBlockingPerm: (instanceId: string) => boolean;
  getCombatBadgeText: (perm: CardInstance) => string | undefined;
  onCardClick: (perm: CardInstance) => void;
  onCardInspect: (perm: CardInstance) => void;
  onInspectAttachment: (att: CardInstance) => void;
  onDragStartBattlefieldCard: (perm: CardInstance) => void;
  onDragEndCard: () => void;
  onDropOnPermanent: (perm: CardInstance) => void;
  onDropHandCardOnPlayerField: (inst: CardInstance) => void;
  onOpenZoneModal: (
    playerId: 0 | 1,
    zone: 'library' | 'graveyard' | 'exile' | 'sideboard'
  ) => void;
  onDropCardToZone: (
    inst: CardInstance,
    zone: 'graveyard' | 'exile'
  ) => void;
}

export const BattlefieldViewport: React.FC<BattlefieldViewportProps> = ({
  gameState,
  topPlayer,
  bottomPlayer,
  topLands,
  topCreatures,
  topSupport,
  bottomLands,
  bottomCreatures,
  bottomSupport,
  playableFlashbackCount,
  cardDensity,
  defaultZoom,
  validTargetSet,
  validBlockableAttackerSet,
  selectedBlockerId,
  attachmentsByHostId,
  draggedCard,
  targetingActive,
  hasOpponentValidTarget,
  isBlockingPerm,
  getCombatBadgeText,
  onCardClick,
  onCardInspect,
  onInspectAttachment,
  onDragStartBattlefieldCard,
  onDragEndCard,
  onDropOnPermanent,
  onDropHandCardOnPlayerField,
  onOpenZoneModal,
  onDropCardToZone,
}) => {
  const scrollStageRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const [boardZoom, setBoardZoom] = useState<number>(() =>
    clampBoardZoom(defaultZoom)
  );
  const userAdjustedZoomRef = useRef(false);

  const [activeFocus, setActiveFocus] = useState<BattlefieldFocus>('center');
  const [isDraggingPan, setIsDraggingPan] = useState(false);
  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
  } | null>(null);

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [contentSize, setContentSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [scrollIndicators, setScrollIndicators] = useState<{
    opponentOffscreen: boolean;
    playerOffscreen: boolean;
    canScroll: boolean;
  }>({
    opponentOffscreen: false,
    playerOffscreen: false,
    canScroll: false,
  });

  useEffect(() => {
    if (!userAdjustedZoomRef.current) {
      setBoardZoom(clampBoardZoom(defaultZoom));
    }
  }, [defaultZoom]);

  const updateScrollState = useCallback(() => {
    const el = scrollStageRef.current;
    if (!el) return;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    setActiveFocus(
      detectActiveFocus(el.scrollTop, el.scrollHeight, el.clientHeight)
    );
    setScrollIndicators({
      opponentOffscreen: maxTop > 72 && el.scrollTop > 56,
      playerOffscreen: maxTop > 72 && maxTop - el.scrollTop > 56,
      canScroll:
        maxTop > 16 || Math.max(0, el.scrollWidth - el.clientWidth) > 16,
    });
  }, []);

  useLayoutEffect(() => {
    const stageEl = scrollStageRef.current;
    const innerEl = contentRef.current;
    if (!stageEl || !innerEl) return;

    const measure = () => {
      const nextStageW = stageEl.clientWidth;
      const nextStageH = stageEl.clientHeight;
      const nextContentW = innerEl.offsetWidth;
      const nextContentH = innerEl.offsetHeight;
      setStageSize((prev) =>
        prev.w === nextStageW && prev.h === nextStageH
          ? prev
          : { w: nextStageW, h: nextStageH }
      );
      setContentSize((prev) =>
        prev.w === nextContentW && prev.h === nextContentH
          ? prev
          : { w: nextContentW, h: nextContentH }
      );
      updateScrollState();
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stageEl);
    ro.observe(innerEl);
    return () => ro.disconnect();
  }, [
    boardZoom,
    topLands.length,
    topCreatures.length,
    topSupport.length,
    bottomLands.length,
    bottomCreatures.length,
    bottomSupport.length,
    cardDensity,
    updateScrollState,
  ]);

  useEffect(() => {
    const id = requestAnimationFrame(() => updateScrollState());
    return () => cancelAnimationFrame(id);
  }, [
    boardZoom,
    stageSize.w,
    stageSize.h,
    contentSize.w,
    contentSize.h,
    updateScrollState,
  ]);

  const focusBattlefield = useCallback(
    (focus: BattlefieldFocus, instant = false) => {
      const el = scrollStageRef.current;
      if (!el) return;
      const targetTop = computeFocusScrollTop(
        focus,
        el.scrollHeight,
        el.clientHeight
      );
      const targetLeft = Math.max(
        0,
        Math.round((el.scrollWidth - el.clientWidth) / 2)
      );
      el.scrollTo({
        top: targetTop,
        left: targetLeft,
        behavior: instant ? 'auto' : 'smooth',
      });
      setActiveFocus(focus);
    },
    []
  );

  useEffect(() => {
    if (targetingActive && hasOpponentValidTarget) {
      const el = scrollStageRef.current;
      if (el && el.scrollTop > 24) {
        focusBattlefield(
          el.clientHeight < 260 ? 'opponent' : 'center',
          false
        );
      }
    }
  }, [targetingActive, hasOpponentValidTarget, focusBattlefield]);

  useEffect(() => {
    if (
      gameState.phase === 'combat_blockers' &&
      gameState.activePlayerId === topPlayer.id &&
      gameState.combat.attackers.length > 0
    ) {
      const el = scrollStageRef.current;
      if (el && el.scrollHeight > el.clientHeight + 24) {
        focusBattlefield('center', false);
      }
    }
  }, [
    gameState.phase,
    gameState.activePlayerId,
    topPlayer.id,
    gameState.combat.attackers.length,
    focusBattlefield,
  ]);

  const handleZoomStep = (dir: 1 | -1) => {
    userAdjustedZoomRef.current = true;
    setBoardZoom((prev) => stepBoardZoom(prev, dir));
  };

  const handleResetView = () => {
    userAdjustedZoomRef.current = false;
    setBoardZoom(clampBoardZoom(defaultZoom));
    requestAnimationFrame(() => focusBattlefield('center', false));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest('button, a, input, select, textarea, [draggable="true"]')
    ) {
      return;
    }
    const el = scrollStageRef.current;
    if (!el) return;
    panStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: el.scrollLeft,
      startScrollTop: el.scrollTop,
    };
    setIsDraggingPan(true);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture limitations
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    const el = scrollStageRef.current;
    if (!pan || !el || pan.pointerId !== e.pointerId) return;
    const next = computeDragPanScroll({
      startScrollLeft: pan.startScrollLeft,
      startScrollTop: pan.startScrollTop,
      deltaX: e.clientX - pan.startX,
      deltaY: e.clientY - pan.startY,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
    });
    el.scrollLeft = next.scrollLeft;
    el.scrollTop = next.scrollTop;
  };

  const endDragPan = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    const el = scrollStageRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    panStateRef.current = null;
    setIsDraggingPan(false);
    try {
      if (el?.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
  };

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      handleZoomStep(e.deltaY < 0 ? 1 : -1);
    }
  };

  const topTotal = topLands.length + topCreatures.length + topSupport.length;
  const bottomTotal =
    bottomLands.length + bottomCreatures.length + bottomSupport.length;
  const isScaled = Math.abs(boardZoom - 1) > 0.005;
  const isVeryShortStage = stageSize.h > 0 && stageSize.h < 220;

  const safeStageW = stageSize.w || 800;
  const safeStageH = stageSize.h || 320;
  const planeWidth = isScaled
    ? boardZoom > 1
      ? Math.max(safeStageW, 640)
      : Math.min(1480, Math.max(safeStageW, Math.round(safeStageW / boardZoom)))
    : undefined;

  const visualScaledW = Math.ceil((contentSize.w || safeStageW) * boardZoom);
  const visualScaledH = Math.ceil((contentSize.h || safeStageH) * boardZoom);
  const wrapperHeight = isScaled
    ? Math.max(safeStageH, visualScaledH)
    : undefined;
  const wrapperWidth = isScaled
    ? Math.max(safeStageW, visualScaledW)
    : undefined;
  const scaledTopOffset =
    isScaled && visualScaledH < safeStageH
      ? Math.floor((safeStageH - visualScaledH) / 2)
      : 0;

  const scaledWrapperStyle: React.CSSProperties = isScaled
    ? {
        width: wrapperWidth,
        height: wrapperHeight,
      }
    : {
        minHeight: '100%',
        width: '100%',
      };

  const innerPlaneStyle: React.CSSProperties = isScaled
    ? {
        position: 'absolute',
        top: scaledTopOffset,
        left: '50%',
        width: planeWidth,
        transform: `translateX(-50%) scale(${boardZoom})`,
        transformOrigin: 'top center',
      }
    : {};

  const topGyTopCard =
    topPlayer.graveyard[topPlayer.graveyard.length - 1] ?? null;
  const bottomGyTopCard =
    bottomPlayer.graveyard[bottomPlayer.graveyard.length - 1] ?? null;
  const bottomExileTopCard =
    bottomPlayer.exile[bottomPlayer.exile.length - 1] ?? null;
  const topExileTopCard =
    topPlayer.exile[topPlayer.exile.length - 1] ?? null;

  const renderPermanentCard = (perm: CardInstance, isPlayerSide: boolean) => (
    <CardView
      key={perm.instanceId}
      card={perm.card}
      instance={perm}
      gameState={gameState}
      variant="battlefield"
      density={cardDensity}
      draggableCard={isPlayerSide}
      isValidTarget={
        isPlayerSide
          ? validTargetSet.has(perm.instanceId)
          : validTargetSet.has(perm.instanceId) ||
            validBlockableAttackerSet.has(perm.instanceId)
      }
      isSelected={isPlayerSide ? selectedBlockerId === perm.instanceId : false}
      isAttacking={gameState.combat.attackers.includes(perm.instanceId)}
      isBlocking={isBlockingPerm(perm.instanceId)}
      combatBadgeText={getCombatBadgeText(perm)}
      attachedCards={attachmentsByHostId.get(perm.instanceId)}
      onInspectAttachment={onInspectAttachment}
      onDragStartCard={
        isPlayerSide ? () => onDragStartBattlefieldCard(perm) : undefined
      }
      onDragEndCard={isPlayerSide ? onDragEndCard : undefined}
      onDragOverCard={(e) => {
        if (draggedCard) e.preventDefault();
      }}
      onDropOnCard={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDropOnPermanent(perm);
      }}
      onClick={() => onCardClick(perm)}
      onInspect={() => onCardInspect(perm)}
    />
  );

  const renderLandCard = (perm: CardInstance, isPlayerSide: boolean) => (
    <CardView
      key={perm.instanceId}
      card={perm.card}
      instance={perm}
      gameState={gameState}
      variant="land"
      density={cardDensity}
      draggableCard={isPlayerSide}
      isValidTarget={validTargetSet.has(perm.instanceId)}
      onDragStartCard={
        isPlayerSide ? () => onDragStartBattlefieldCard(perm) : undefined
      }
      onDragEndCard={isPlayerSide ? onDragEndCard : undefined}
      onDragOverCard={(e) => {
        if (draggedCard) e.preventDefault();
      }}
      onDropOnCard={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDropOnPermanent(perm);
      }}
      onClick={() => onCardClick(perm)}
      onInspect={() => onCardInspect(perm)}
    />
  );

  return (
    <div
      data-testid="battlefield-viewport"
      aria-label="Arena Battlefield"
      className="relative z-10 flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      {/* Floating Tabletop Camera & Focus Bar (Pinned Top-Right, Unobtrusive) */}
      <div
        data-testid="battlefield-camera-bar"
        aria-label="Battlefield Camera Controls"
        className="absolute top-1.5 right-2 sm:right-3 z-20 flex items-center gap-1 rounded-lg bg-[#0b0f18]/92 border border-slate-700/80 p-0.5 shadow-lg backdrop-blur-sm"
      >
        <div
          role="group"
          aria-label="Field focus"
          className="flex items-center gap-0.5"
        >
          <button
            type="button"
            data-testid="focus-opponent-btn"
            aria-pressed={activeFocus === 'opponent'}
            title={`Focus ${topPlayer.name}'s side of the field`}
            onClick={() => focusBattlefield('opponent')}
            className={`min-h-[28px] px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              activeFocus === 'opponent'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Opp{topTotal > 0 ? ` (${topTotal})` : ''}
          </button>
          <button
            type="button"
            data-testid="focus-center-btn"
            aria-pressed={activeFocus === 'center'}
            title="Show both sides of the battlefield"
            onClick={() => focusBattlefield('center')}
            className={`min-h-[28px] px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              activeFocus === 'center'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            Both
          </button>
          <button
            type="button"
            data-testid="focus-player-btn"
            aria-pressed={activeFocus === 'player'}
            title={`Focus ${bottomPlayer.name}'s side of the field`}
            onClick={() => focusBattlefield('player')}
            className={`min-h-[28px] px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              activeFocus === 'player'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            You{bottomTotal > 0 ? ` (${bottomTotal})` : ''}
          </button>
        </div>

        <span className="h-4 w-px bg-slate-700/80 mx-0.5" aria-hidden="true" />

        <div
          role="group"
          aria-label="Battlefield zoom"
          className="flex items-center gap-0.5"
        >
          <button
            type="button"
            data-testid="zoom-out-btn"
            aria-label="Zoom out battlefield"
            disabled={boardZoom <= BOARD_ZOOM_MIN}
            onClick={() => handleZoomStep(-1)}
            className="min-h-[28px] min-w-[26px] px-1.5 rounded text-xs font-mono font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            −
          </button>
          <button
            type="button"
            data-testid="zoom-reset-btn"
            aria-label={`Reset battlefield zoom (${Math.round(boardZoom * 100)}%)`}
            title="Click to reset zoom & center view"
            onClick={handleResetView}
            className="min-h-[28px] px-1.5 rounded font-mono text-[11px] text-slate-200 hover:bg-slate-800 tabular-nums whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            {Math.round(boardZoom * 100)}%
          </button>
          <button
            type="button"
            data-testid="zoom-in-btn"
            aria-label="Zoom in battlefield"
            disabled={boardZoom >= BOARD_ZOOM_MAX}
            onClick={() => handleZoomStep(1)}
            className="min-h-[28px] min-w-[26px] px-1.5 rounded text-xs font-mono font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            +
          </button>
        </div>
      </div>

      {/* Offscreen Opponent Peek Cue when scrolled down */}
      {scrollIndicators.opponentOffscreen && (
        <button
          type="button"
          data-testid="peek-opponent-cue"
          onClick={() => focusBattlefield('opponent')}
          className="absolute top-1.5 left-2 sm:left-3 z-20 min-h-[28px] px-2.5 py-0.5 rounded-md bg-[#0b0f18]/92 hover:bg-slate-800 border border-amber-500/60 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          ↑ {topPlayer.name}&apos;s Field
          {topTotal > 0 ? ` (${topTotal})` : ''}
        </button>
      )}

      {/* Offscreen Player Peek Cue when scrolled up inspecting opponent */}
      {scrollIndicators.playerOffscreen && (
        <button
          type="button"
          data-testid="peek-player-cue"
          onClick={() => focusBattlefield('player')}
          className="absolute bottom-1.5 left-2 sm:left-3 z-20 min-h-[28px] px-2.5 py-0.5 rounded-md bg-[#0b0f18]/92 hover:bg-slate-800 border border-slate-600/90 text-[11px] font-medium text-slate-200 shadow-lg backdrop-blur-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          ↓ Your Field{bottomTotal > 0 ? ` (${bottomTotal})` : ''}
        </button>
      )}

      {/* Unified Scrollable & Drag-Pannable Playtable Stage */}
      <div
        ref={scrollStageRef}
        data-testid="battlefield-scroll-stage"
        onScroll={updateScrollState}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDragPan}
        onPointerCancel={endDragPan}
        onWheel={handleWheelZoom}
        className={`w-full h-full overflow-auto overscroll-contain touch-pan-x touch-pan-y ${
          isDraggingPan
            ? 'cursor-grabbing'
            : scrollIndicators.canScroll
            ? 'cursor-grab'
            : ''
        }`}
      >
        <div
          style={scaledWrapperStyle}
          className={
            isScaled ? 'relative' : 'relative flex flex-col items-center'
          }
        >
          <div
            ref={contentRef}
            style={innerPlaneStyle}
            className={`${
              isScaled ? '' : 'w-full max-w-[1480px] flex-1'
            } flex flex-col justify-between px-2.5 sm:px-4 ${
              isVeryShortStage
                ? 'pt-8 pb-1.5 gap-1'
                : 'pt-9 sm:pt-8 pb-2 gap-1.5'
            }`}
          >
            {/* ============== OPPONENT'S PLAYMAT (OFFICIAL MIRRORED WOTC LAYOUT) ============== */}
            <div
              data-testid="opponent-battlefield-zone"
              className="flex-1 flex items-stretch gap-2 sm:gap-2.5 rounded-xl border border-slate-800/75 bg-[#0b111d]/55 px-2 py-1.5"
            >
              {/* Opponent's Mirrored Right-Side Zone Rail (Viewer's Left: Exile · Graveyard · Library) */}
              <div
                data-testid="opponent-mat-zones"
                aria-label={`${topPlayer.name} playmat zones`}
                className="hidden md:flex flex-col justify-center gap-1 w-[84px] lg:w-[94px] shrink-0 border-r border-slate-800/80 pr-2"
              >
                <button
                  type="button"
                  onClick={() => onOpenZoneModal(topPlayer.id, 'exile')}
                  title={`Inspect ${topPlayer.name}'s Exile`}
                  className="w-full rounded-md border border-dashed border-slate-700/80 bg-slate-950/60 hover:bg-slate-900 px-1.5 py-1.5 text-left transition-colors"
                >
                  <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-wider text-slate-500">
                    <span>Exile</span>
                    <span className="font-bold text-slate-300 tabular-nums">
                      {topPlayer.exile.length}
                    </span>
                  </div>
                  {topExileTopCard && (
                    <div className="text-[9px] text-slate-400 truncate mt-0.5">
                      {topExileTopCard.card.name}
                    </div>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenZoneModal(topPlayer.id, 'graveyard')}
                  title={`Inspect ${topPlayer.name}'s Graveyard`}
                  className="w-full rounded-md border border-slate-700/80 bg-slate-950/70 hover:bg-slate-900 px-1.5 py-1.5 text-left transition-colors"
                >
                  <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-wider text-slate-400">
                    <span>Graveyard</span>
                    <span className="font-bold text-slate-200 tabular-nums">
                      {topPlayer.graveyard.length}
                    </span>
                  </div>
                  {topGyTopCard ? (
                    <div className="text-[9px] text-amber-200/85 truncate mt-0.5">
                      {topGyTopCard.card.name}
                    </div>
                  ) : (
                    <div className="text-[8px] text-slate-600 mt-0.5">Empty</div>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenZoneModal(topPlayer.id, 'library')}
                  title={`Inspect ${topPlayer.name}'s Library`}
                  className="w-full rounded-md border border-slate-700/80 bg-slate-950/80 hover:bg-slate-900 p-1.5 flex items-center gap-1.5 transition-colors"
                >
                  <div className="w-6 h-8 rounded-[3px] overflow-hidden border border-amber-700/70 shrink-0 shadow">
                    <img
                      src={cardBackImg}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 text-left">
                    <div className="text-[8px] font-mono uppercase tracking-wider text-slate-400">
                      Library
                    </div>
                    <div className="font-mono text-xs font-bold text-slate-100 tabular-nums leading-tight">
                      {topPlayer.library.length}
                    </div>
                  </div>
                </button>
              </div>

              {/* Opponent Main Battlefield Rows: Lands (Back) -> Support (Mid) -> Creatures (Front) */}
              <div className="flex-1 min-w-0 flex flex-col justify-between gap-1.5">
                {/* Back Row: Lands */}
                <div
                  data-testid="opponent-mat-lands"
                  className="flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between text-[9px] font-mono uppercase tracking-[0.12em] text-slate-500">
                    <span>
                      {topPlayer.name} · Lands ({topLands.length})
                    </span>
                    <span className="tabular-nums text-slate-500">
                      {topCreatures.length} Cr · {topSupport.length} Perm
                    </span>
                  </div>
                  {topLands.length > 0 && (
                    <div className="flex items-center justify-center gap-1.5 sm:gap-2 flex-wrap">
                      {topLands.map((perm) => renderLandCard(perm, false))}
                    </div>
                  )}
                </div>

                {/* Middle Row: Planeswalkers · Artifacts · Enchantments */}
                {topSupport.length > 0 && (
                  <div
                    data-testid="opponent-mat-support"
                    className="rounded-lg border border-slate-800/70 bg-slate-950/35 px-2 py-1"
                  >
                    <div className="text-[8px] font-mono uppercase tracking-[0.14em] text-amber-300/60 mb-1">
                      Planeswalkers · Artifacts · Enchantments
                    </div>
                    <div className="flex items-center justify-center gap-2 sm:gap-2.5 flex-wrap">
                      {topSupport.map((perm) =>
                        renderPermanentCard(perm, false)
                      )}
                    </div>
                  </div>
                )}

                {/* Front Combat Row: Creatures (Closest to Centerline) */}
                <div
                  data-testid="opponent-mat-creatures"
                  className="flex-1 flex flex-col justify-center rounded-lg border border-slate-800/50 bg-slate-950/25 px-2 py-1 min-h-[60px] sm:min-h-[86px]"
                >
                  <div className="text-[8px] font-mono uppercase tracking-[0.14em] text-slate-500/90 mb-0.5">
                    Creatures
                  </div>
                  <div className="flex items-center justify-center gap-2 sm:gap-3 flex-wrap">
                    {topCreatures.map((perm) =>
                      renderPermanentCard(perm, false)
                    )}
                    {topCreatures.length === 0 &&
                      topSupport.length === 0 &&
                      topLands.length === 0 && (
                        <span className="text-xs text-slate-500 py-1">
                          {topPlayer.name}&apos;s battlefield is clear
                        </span>
                      )}
                  </div>
                </div>
              </div>
            </div>

            {/* ============== CENTER TABLETOP CLASH LINE ============== */}
            <div
              aria-hidden="true"
              className="flex items-center gap-3 px-2 py-0.5"
            >
              <div className="flex-1 h-px bg-gradient-to-r from-transparent via-amber-500/35 to-slate-600/80" />
              {(!isVeryShortStage || gameState.combat.attackers.length > 0) && (
                <span
                  className={`text-[10px] font-mono tracking-wider uppercase whitespace-nowrap ${
                    gameState.combat.attackers.length > 0
                      ? 'text-amber-300 font-semibold'
                      : 'text-slate-500'
                  }`}
                >
                  {gameState.combat.attackers.length > 0
                    ? `Combat · ${gameState.combat.attackers.length} Attacking`
                    : 'Battlefield Centerline'}
                </span>
              )}
              <div className="flex-1 h-px bg-gradient-to-l from-transparent via-amber-500/35 to-slate-600/80" />
            </div>

            {/* ============== PLAYER'S PLAYMAT (OFFICIAL WOTC MTR 4.7 LAYOUT) ============== */}
            <div
              data-testid="player-battlefield-zone"
              onDragOver={(e) => {
                if (draggedCard?.fromZone === 'hand') e.preventDefault();
              }}
              onDrop={(e) => {
                if (draggedCard?.fromZone === 'hand') {
                  e.preventDefault();
                  onDropHandCardOnPlayerField(draggedCard.instance);
                }
              }}
              className="flex-1 flex items-stretch gap-2 sm:gap-2.5 rounded-xl border border-slate-800/80 bg-[#0d1422]/60 px-2 py-1.5"
            >
              {/* Player Main Battlefield Rows: Creatures (Front) -> Support (Mid) -> Lands (Back, closest to hand) */}
              <div className="flex-1 min-w-0 flex flex-col justify-between gap-1.5">
                {/* Front Combat Row: Creatures (Closest to Centerline) */}
                <div
                  data-testid="player-mat-creatures"
                  className="flex-1 flex flex-col justify-center rounded-lg border border-slate-800/55 bg-slate-950/25 px-2 py-1 min-h-[60px] sm:min-h-[86px]"
                >
                  <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-[0.14em] text-slate-500/90 mb-0.5">
                    <span>Creatures</span>
                    <span className="tabular-nums">
                      {bottomCreatures.length}
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 sm:gap-3 flex-wrap">
                    {bottomCreatures.map((perm) =>
                      renderPermanentCard(perm, true)
                    )}
                    {bottomCreatures.length === 0 &&
                      bottomSupport.length === 0 &&
                      bottomLands.length === 0 && (
                        <span className="text-xs text-slate-500 py-1">
                          Play or drag lands, creatures, planeswalkers, or
                          spells from your hand below
                        </span>
                      )}
                  </div>
                </div>

                {/* Middle Row: Planeswalkers · Artifacts · Enchantments */}
                {bottomSupport.length > 0 && (
                  <div
                    data-testid="player-mat-support"
                    className="rounded-lg border border-amber-500/20 bg-slate-950/35 px-2 py-1"
                  >
                    <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-[0.14em] text-amber-300/70 mb-1">
                      <span>Planeswalkers · Artifacts · Enchantments</span>
                      <span className="tabular-nums">
                        {bottomSupport.length}
                      </span>
                    </div>
                    <div className="flex items-center justify-center gap-2 sm:gap-2.5 flex-wrap">
                      {bottomSupport.map((perm) =>
                        renderPermanentCard(perm, true)
                      )}
                    </div>
                  </div>
                )}

                {/* Back Row: Lands (Closest to Player's Hand per MTR 4.7) */}
                <div
                  data-testid="player-mat-lands"
                  className="flex flex-col gap-1"
                >
                  {bottomLands.length > 0 && (
                    <div className="flex items-center justify-center gap-1.5 sm:gap-2 flex-wrap">
                      {bottomLands.map((perm) => renderLandCard(perm, true))}
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[9px] font-mono uppercase tracking-[0.12em] text-slate-500">
                    <span>
                      {bottomPlayer.name} · Lands ({bottomLands.length})
                    </span>
                    <span className="tabular-nums">
                      {bottomCreatures.length} Cr · {bottomSupport.length} Perm
                    </span>
                  </div>
                </div>
              </div>

              {/* Player's Official Right-Side Zone Rail (Library · Graveyard · Exile · Sideboard) */}
              <div
                data-testid="player-mat-zones"
                aria-label={`${bottomPlayer.name} playmat zones`}
                className="hidden md:flex flex-col justify-center gap-1 w-[84px] lg:w-[94px] shrink-0 border-l border-slate-800/80 pl-2"
              >
                <button
                  type="button"
                  onClick={() => onOpenZoneModal(bottomPlayer.id, 'library')}
                  title="Inspect or search your Library"
                  className="w-full rounded-md border border-slate-700/85 bg-slate-950/80 hover:bg-slate-900 p-1 flex items-center gap-1.5 transition-colors"
                >
                  <div className="w-5 h-7 rounded-[3px] overflow-hidden border border-amber-600/80 shrink-0 shadow">
                    <img
                      src={cardBackImg}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 text-left">
                    <div className="text-[8px] font-mono uppercase tracking-wider text-slate-400">
                      Library
                    </div>
                    <div className="font-mono text-xs font-bold text-slate-100 tabular-nums leading-tight">
                      {bottomPlayer.library.length}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenZoneModal(bottomPlayer.id, 'graveyard')}
                  onDragOver={(e) => {
                    if (draggedCard) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (draggedCard) {
                      onDropCardToZone(draggedCard.instance, 'graveyard');
                    }
                  }}
                  title="Inspect Graveyard (or drop a card here)"
                  className={`w-full rounded-md border px-1.5 py-1 text-left transition-colors ${
                    playableFlashbackCount > 0
                      ? 'border-cyan-400 bg-cyan-950/80 text-cyan-100'
                      : 'border-slate-700/85 bg-slate-950/75 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-wider text-slate-400">
                    <span>Graveyard</span>
                    <span className="font-bold text-slate-100 tabular-nums">
                      {bottomPlayer.graveyard.length}
                    </span>
                  </div>
                  {bottomGyTopCard ? (
                    <div className="text-[9px] text-amber-200/90 truncate">
                      {bottomGyTopCard.card.name}
                    </div>
                  ) : (
                    <div className="text-[8px] text-slate-600">Empty</div>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenZoneModal(bottomPlayer.id, 'exile')}
                  onDragOver={(e) => {
                    if (draggedCard) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (draggedCard) {
                      onDropCardToZone(draggedCard.instance, 'exile');
                    }
                  }}
                  title="Inspect Exile (or drop a card here)"
                  className="w-full rounded-md border border-dashed border-slate-700/80 bg-slate-950/60 hover:bg-slate-900 px-1.5 py-1 text-left transition-colors"
                >
                  <div className="flex items-center justify-between text-[8px] font-mono uppercase tracking-wider text-slate-500">
                    <span>Exile</span>
                    <span className="font-bold text-slate-300 tabular-nums">
                      {bottomPlayer.exile.length}
                    </span>
                  </div>
                  {bottomExileTopCard && (
                    <div className="text-[9px] text-slate-400 truncate mt-0.5">
                      {bottomExileTopCard.card.name}
                    </div>
                  )}
                </button>

                {bottomPlayer.sideboard.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenZoneModal(bottomPlayer.id, 'sideboard')
                    }
                    title="Inspect Sideboard"
                    className="w-full rounded-md border border-cyan-600/50 bg-cyan-950/45 hover:bg-cyan-900/55 px-1.5 py-1 flex items-center justify-between text-[8px] font-mono uppercase tracking-wider text-cyan-200 transition-colors"
                  >
                    <span>Sideboard</span>
                    <span className="font-bold tabular-nums">
                      {bottomPlayer.sideboard.length}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
