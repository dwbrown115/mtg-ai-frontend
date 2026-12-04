import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import playmatUrl from './assets/images/arena_playmat_surface_1794622448804.jpg';
import { BattlefieldViewport } from './components/BattlefieldViewport';
import { CardBackView, CardView } from './components/CardView';
import {
  CastConfigurationChoice,
  CastOptionsModal,
  GraveyardTargetModal,
} from './components/CastOptionsModal';
import { ManaSymbol } from './components/ManaSymbol';
import { MatchSideboardModal } from './components/MatchSideboardModal';
import { P2PLobbyModal } from './components/P2PLobbyModal';
import { RevealedCardsModal } from './components/RevealedCardsModal';
import { PendingChoiceModal, StatusModal } from './components/StatusModal';
import { TitleScreen } from './components/TitleScreen';
import { classifyViewport, ViewportMetrics } from './utils/battlefieldLayout';

const CardInspectorModal = lazy(() =>
  import('./components/CardInspectorModal').then((m) => ({
    default: m.CardInspectorModal,
  }))
);
const DeckWorkshopModal = lazy(() =>
  import('./components/DeckWorkshopModal').then((m) => ({
    default: m.DeckWorkshopModal,
  }))
);
const ZoneBrowserModal = lazy(() =>
  import('./components/ZoneBrowserModal').then((m) => ({
    default: m.ZoneBrowserModal,
  }))
);
import { computeNextBotAction } from './engine/botAi';
import {
  parseDecklistText,
  PREBUILT_DECKS,
  registerCustomCard,
} from './engine/decks';
import {
  deleteSavedDeck,
  loadActiveDeckPrefs,
  loadPersistedCustomCards,
  loadSavedDecks,
  saveActiveDeckPrefs,
  SavedDeck,
  saveOrUpdateDeck,
} from './engine/localDeckStorage';
import {
  applyGameAction,
  canActivatePermanentAbility,
  canCreatureAttack,
  canCreatureBlockAttacker,
  canCycleCard,
  canPlayCard,
  createInitialGameState,
  findCardAnywhere,
  getValidTargets,
  PlayabilityResult,
} from './engine/gameEngine';
import { MANA_COLORS } from './engine/mana';
import {
  advanceToNextGame,
  applySideboardSwapInSeries,
  createMatchSeries,
  markSeatSideboardReady,
  MatchSeriesState,
  recordGameResult,
  restoreGame1Decklist,
  setNextStarterInSeries,
  setSeatDecklistInSeries,
} from './engine/matchSeries';
import { sfx } from './engine/sound';
import {
  AtomicCard,
  CardInstance,
  GameAction,
  GameMode,
  GameState,
  ManaColor,
  MatchFormat,
  ParsedAbility,
  TargetRequirement,
  TurnPhase,
} from './engine/types';
import { P2PPeerConnection } from './p2p/p2pConnection';
import {
  P2PConnectionStatus,
  P2PDeckSubmission,
  P2PRole,
  P2PWireMessage,
  redactStateForSeat,
  shouldApplySyncedState,
  validatePeerAction,
} from './p2p/p2pProtocol';

type AppScreenState = 'title' | 'playing' | 'paused' | 'gameover';

interface ActiveTargeting {
  kind: 'spell' | 'ability';
  playerId: 0 | 1;
  instance: CardInstance;
  abilityId?: string;
  requirements: TargetRequirement[];
  stepIndex: number;
  collectedIds: string[];
  collectedGroups: string[][];
  currentStepPicks?: string[];
  castMeta?: {
    fromZone: 'hand' | 'graveyard' | 'exile';
    modeIndex?: number;
    modeIndices?: number[];
    xValue?: number;
    kicked?: boolean;
  };
}

interface PendingCastConfig {
  playerId: 0 | 1;
  instance: CardInstance;
  fromZone: 'hand' | 'graveyard' | 'exile';
  playability: PlayabilityResult;
}

const PHASE_STEPS: Array<{ key: TurnPhase; label: string }> = [
  { key: 'upkeep', label: 'Upkeep' },
  { key: 'draw', label: 'Draw' },
  { key: 'main1', label: 'Main 1' },
  { key: 'combat_attackers', label: 'Attackers' },
  { key: 'combat_blockers', label: 'Blockers' },
  { key: 'combat_damage', label: 'Damage' },
  { key: 'main2', label: 'Main 2' },
  { key: 'end', label: 'End' },
];

const PHASE_LABELS: Record<TurnPhase, string> = {
  mulligan: 'Mulligan',
  untap: 'Untap',
  upkeep: 'Upkeep',
  draw: 'Draw',
  main1: 'Main 1',
  combat_attackers: 'Attackers',
  combat_blockers: 'Blockers',
  combat_damage: 'Damage',
  main2: 'Main 2',
  end: 'End',
};

export interface AppProps {
  initialMode?: GameMode;
  initialMatchFormat?: MatchFormat;
  initialDeck0Id?: string;
  initialDeck1Id?: string;
  initialEntry?: 'title' | 'playing' | 'workshop' | 'autostart' | 'p2p_lobby';
  initialP2POffer?: string | null;
}

export function App({
  initialMode = 'vs_ai',
  initialMatchFormat,
  initialDeck0Id = 'boros_valor',
  initialDeck1Id = 'simic_horizon',
  initialEntry,
  initialP2POffer = null,
}: AppProps = {}) {
  const isAutostart = useMemo(() => {
    if (initialEntry === 'autostart') return true;
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, [initialEntry]);

  const initialPrefs = useMemo(() => loadActiveDeckPrefs(), []);
  const [savedDecks, setSavedDecks] = useState<SavedDeck[]>(() =>
    loadSavedDecks()
  );
  const [registryVersion, setRegistryVersion] = useState(0);

  const [mode, setMode] = useState<GameMode>(initialMode);
  const [matchFormat, setMatchFormat] = useState<MatchFormat>(() => {
    if (initialMatchFormat) return initialMatchFormat;
    try {
      return localStorage.getItem('aetherforge.matchFormat') === 'bo3'
        ? 'bo3'
        : 'bo1';
    } catch {
      return 'bo1';
    }
  });
  const handleChangeMatchFormat = useCallback((next: MatchFormat) => {
    setMatchFormat(next);
    try {
      localStorage.setItem('aetherforge.matchFormat', next);
    } catch {
      // Ignore storage quota errors
    }
  }, []);
  const [selectedDeck0Id, setSelectedDeck0Id] = useState<string>(() => {
    const candidate = initialDeck0Id || initialPrefs.selectedDeck0Id;
    if (
      candidate &&
      (candidate === 'custom' ||
        PREBUILT_DECKS.some((d) => d.id === candidate) ||
        savedDecks.some((d) => d.id === candidate))
    ) {
      return candidate;
    }
    return 'boros_valor';
  });
  const [selectedDeck1Id, setSelectedDeck1Id] = useState<string>(() => {
    const candidate = initialDeck1Id || initialPrefs.selectedDeck1Id;
    if (
      candidate &&
      (candidate === 'custom' ||
        PREBUILT_DECKS.some((d) => d.id === candidate) ||
        savedDecks.some((d) => d.id === candidate))
    ) {
      return candidate;
    }
    return 'simic_horizon';
  });
  const [customDeck0Text, setCustomDeck0Text] = useState<string>(
    () => initialPrefs.customDeck0Text ?? PREBUILT_DECKS[0].decklistText
  );
  const [customDeck1Text, setCustomDeck1Text] = useState<string>(
    () => initialPrefs.customDeck1Text ?? PREBUILT_DECKS[1].decklistText
  );

  const activeDeck0Text = useMemo(() => {
    if (selectedDeck0Id === 'custom') return customDeck0Text;
    const saved = savedDecks.find((d) => d.id === selectedDeck0Id);
    if (saved) return saved.decklistText;
    return (
      PREBUILT_DECKS.find((d) => d.id === selectedDeck0Id)?.decklistText ??
      PREBUILT_DECKS[0].decklistText
    );
  }, [selectedDeck0Id, savedDecks, customDeck0Text]);

  const activeDeck1Text = useMemo(() => {
    if (selectedDeck1Id === 'custom') return customDeck1Text;
    const saved = savedDecks.find((d) => d.id === selectedDeck1Id);
    if (saved) return saved.decklistText;
    return (
      PREBUILT_DECKS.find((d) => d.id === selectedDeck1Id)?.decklistText ??
      PREBUILT_DECKS[1].decklistText
    );
  }, [selectedDeck1Id, savedDecks, customDeck1Text]);

  const deck0Parsed = useMemo(() => {
    void registryVersion;
    return parseDecklistText(activeDeck0Text);
  }, [activeDeck0Text, registryVersion]);

  const deck1Parsed = useMemo(() => {
    void registryVersion;
    return parseDecklistText(activeDeck1Text);
  }, [activeDeck1Text, registryVersion]);

  const deck0Cards = deck0Parsed.mainboard;
  const deck0Sideboard = deck0Parsed.sideboard;
  const deck1Cards = deck1Parsed.mainboard;
  const deck1Sideboard = deck1Parsed.sideboard;

  const handleSelectDeck0 = useCallback((id: string) => {
    setSelectedDeck0Id(id);
    saveActiveDeckPrefs({ selectedDeck0Id: id });
  }, []);

  const handleSelectDeck1 = useCallback((id: string) => {
    setSelectedDeck1Id(id);
    saveActiveDeckPrefs({ selectedDeck1Id: id });
  }, []);

  const handleSaveCustomDeck0Text = useCallback((txt: string) => {
    setCustomDeck0Text(txt);
    setSelectedDeck0Id('custom');
    saveActiveDeckPrefs({ customDeck0Text: txt, selectedDeck0Id: 'custom' });
  }, []);

  const handleSaveCustomDeck1Text = useCallback((txt: string) => {
    setCustomDeck1Text(txt);
    setSelectedDeck1Id('custom');
    saveActiveDeckPrefs({ customDeck1Text: txt, selectedDeck1Id: 'custom' });
  }, []);

  const handleSaveNamedDeck = useCallback(
    (
      input: { id?: string; name: string; decklistText: string },
      assignTo?: 0 | 1
    ): SavedDeck => {
      const { saved, decks } = saveOrUpdateDeck(input);
      setSavedDecks(decks);
      if (assignTo === 0) {
        setSelectedDeck0Id(saved.id);
        setCustomDeck0Text(saved.decklistText);
        saveActiveDeckPrefs({
          selectedDeck0Id: saved.id,
          customDeck0Text: saved.decklistText,
        });
      } else if (assignTo === 1) {
        setSelectedDeck1Id(saved.id);
        setCustomDeck1Text(saved.decklistText);
        saveActiveDeckPrefs({
          selectedDeck1Id: saved.id,
          customDeck1Text: saved.decklistText,
        });
      }
      return saved;
    },
    []
  );

  const handleDeleteSavedDeck = useCallback(
    (id: string) => {
      const next = deleteSavedDeck(id);
      setSavedDecks(next);
      if (selectedDeck0Id === id) {
        setSelectedDeck0Id('boros_valor');
        saveActiveDeckPrefs({ selectedDeck0Id: 'boros_valor' });
      }
      if (selectedDeck1Id === id) {
        setSelectedDeck1Id('simic_horizon');
        saveActiveDeckPrefs({ selectedDeck1Id: 'simic_horizon' });
      }
    },
    [selectedDeck0Id, selectedDeck1Id]
  );

  const handleSelectSavedDeckForSlot = useCallback(
    (slot: 0 | 1, deck: SavedDeck) => {
      if (slot === 0) {
        setSelectedDeck0Id(deck.id);
        setCustomDeck0Text(deck.decklistText);
        saveActiveDeckPrefs({
          selectedDeck0Id: deck.id,
          customDeck0Text: deck.decklistText,
        });
      } else {
        setSelectedDeck1Id(deck.id);
        setCustomDeck1Text(deck.decklistText);
        saveActiveDeckPrefs({
          selectedDeck1Id: deck.id,
          customDeck1Text: deck.decklistText,
        });
      }
    },
    []
  );

  const [screen, setScreen] = useState<AppScreenState>(() =>
    isAutostart || initialEntry === 'playing' ? 'playing' : 'title'
  );

  const [gameState, setGameState] = useState<GameState>(() =>
    createInitialGameState(deck0Cards, deck1Cards, {
      mode: initialMode,
      openHands: initialMode === 'tabletop_2p',
      startingPlayerId: isAutostart ? 0 : undefined,
      skipMulligan: isAutostart,
      sideboard0: deck0Sideboard,
      sideboard1: deck1Sideboard,
    })
  );
  const [matchSeries, setMatchSeries] = useState<MatchSeriesState | null>(() =>
    isAutostart || initialEntry === 'playing'
      ? createMatchSeries(matchFormat, activeDeck0Text, activeDeck1Text, 0)
      : null
  );
  const [showMatchSideboard, setShowMatchSideboard] = useState<boolean>(false);
  const matchSeriesRef = useRef<MatchSeriesState | null>(matchSeries);
  matchSeriesRef.current = matchSeries;
  const matchFormatRef = useRef<MatchFormat>(matchFormat);
  matchFormatRef.current = matchFormat;

  const [muted, setMuted] = useState(false);
  const [playmatErr, setPlaymatErr] = useState(false);
  const [targeting, setTargeting] = useState<ActiveTargeting | null>(null);
  const [castConfigModal, setCastConfigModal] =
    useState<PendingCastConfig | null>(null);
  const [selectedBlockerId, setSelectedBlockerId] = useState<string | null>(null);
  const [inspected, setInspected] = useState<{
    card: AtomicCard;
    instance?: CardInstance;
  } | null>(null);
  const [workshopOpen, setWorkshopOpen] = useState<boolean>(
    () => initialEntry === 'workshop'
  );
  const [workshopInitialTab, setWorkshopInitialTab] = useState<
    'decks' | 'browser' | 'custom_creator'
  >('decks');
  const [zoneModal, setZoneModal] = useState<{
    playerId: 0 | 1;
    zone: 'graveyard' | 'exile' | 'library' | 'sideboard' | 'tokens';
  } | null>(null);
  const [showLogDrawer, setShowLogDrawer] = useState(false);
  const [revealedModalOpen, setRevealedModalOpen] = useState(false);
  const [liveRevealBannerId, setLiveRevealBannerId] = useState<string | null>(
    null
  );
  const lastSeenRevealIdRef = useRef<string | null>(null);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [activeSeatView, setActiveSeatView] = useState<0 | 1>(0);

  // Direct Serverless WebRTC P2P State
  const [p2pLobbyOpen, setP2pLobbyOpen] = useState<boolean>(
    () => initialEntry === 'p2p_lobby' || Boolean(initialP2POffer)
  );
  const [p2pRole, setP2pRole] = useState<P2PRole | null>(null);
  const [p2pStatus, setP2pStatus] = useState<P2PConnectionStatus>('idle');
  const [p2pStatusDetail, setP2pStatusDetail] = useState<string>('');
  const [p2pError, setP2pError] = useState<string | null>(null);
  const [p2pPlayerName, setP2pPlayerName] = useState<string>(() => {
    try {
      return localStorage.getItem('aetherforge.p2pName') || 'Planeswalker';
    } catch {
      return 'Planeswalker';
    }
  });
  const [p2pHostOfferCode, setP2pHostOfferCode] = useState<string>('');
  const [p2pGuestAnswerCode, setP2pGuestAnswerCode] = useState<string>('');
  const [p2pRemotePreview, setP2pRemotePreview] = useState<{
    playerName: string;
    deckName: string;
  } | null>(null);
  const [p2pToast, setP2pToast] = useState<string | null>(null);

  const p2pPeerRef = useRef<P2PPeerConnection | null>(null);
  const p2pRoleRef = useRef<P2PRole | null>(null);
  const p2pSeqRef = useRef<number>(0);
  const p2pLastAppliedSeqRef = useRef<number>(0);
  const p2pRemoteSubmissionRef = useRef<P2PDeckSubmission | null>(null);
  const p2pToastTimerRef = useRef<number | null>(null);
  const screenRef = useRef<AppScreenState>(screen);
  screenRef.current = screen;

  const latestRevealEvent = gameState.revealHistory?.[0] ?? null;
  useEffect(() => {
    const newestId = latestRevealEvent?.id ?? null;
    if (!newestId) {
      lastSeenRevealIdRef.current = null;
      setLiveRevealBannerId(null);
      return;
    }
    if (newestId !== lastSeenRevealIdRef.current) {
      lastSeenRevealIdRef.current = newestId;
      setLiveRevealBannerId(newestId);
      const timer = window.setTimeout(() => {
        setLiveRevealBannerId((curr) => (curr === newestId ? null : curr));
      }, 9000);
      return () => window.clearTimeout(timer);
    }
  }, [latestRevealEvent?.id]);

  const activeDeck0DisplayName = useMemo(() => {
    if (selectedDeck0Id === 'custom') return 'Custom Working Draft';
    const saved = savedDecks.find((d) => d.id === selectedDeck0Id);
    if (saved) return saved.name;
    return (
      PREBUILT_DECKS.find((d) => d.id === selectedDeck0Id)?.name ??
      PREBUILT_DECKS[0].name
    );
  }, [selectedDeck0Id, savedDecks]);

  const p2pLocalDeckRef = useRef<{
    playerName: string;
    deckName: string;
    decklistText: string;
  }>({
    playerName: p2pPlayerName,
    deckName: activeDeck0DisplayName,
    decklistText: activeDeck0Text,
  });
  p2pLocalDeckRef.current = {
    playerName: p2pPlayerName.trim() || 'Planeswalker',
    deckName: activeDeck0DisplayName,
    decklistText: activeDeck0Text,
  };

  const gameStateRef = useRef<GameState>(gameState);
  gameStateRef.current = gameState;
  const undoStackRef = useRef<GameState[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [diceBanner, setDiceBanner] = useState<string | null>(null);
  const diceTimerRef = useRef<number | null>(null);
  const [draggedCard, setDraggedCard] = useState<{
    instance: CardInstance;
    fromZone: 'hand' | 'battlefield';
  } | null>(null);
  const handScrollRef = useRef<HTMLDivElement | null>(null);
  const [handScrollState, setHandScrollState] = useState<{
    canLeft: boolean;
    canRight: boolean;
  }>({ canLeft: false, canRight: false });
  const [viewportMetrics, setViewportMetrics] = useState<ViewportMetrics>(() =>
    typeof window !== 'undefined'
      ? classifyViewport(window.innerWidth, window.innerHeight)
      : classifyViewport(1280, 720)
  );
  const [handCollapsed, setHandCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? classifyViewport(window.innerWidth, window.innerHeight)
          .recommendCollapsedHand
      : false
  );
  const prevRecommendCollapsedRef = useRef<boolean>(
    viewportMetrics.recommendCollapsedHand
  );
  const [mobilePhaseStopsOpen, setMobilePhaseStopsOpen] = useState(false);

  const updateHandScrollState = useCallback(() => {
    const el = handScrollRef.current;
    if (!el) {
      setHandScrollState({ canLeft: false, canRight: false });
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    setHandScrollState({
      canLeft: el.scrollLeft > 2,
      canRight: maxScroll - el.scrollLeft > 2,
    });
  }, []);

  useEffect(() => {
    const syncViewport = () => {
      const next = classifyViewport(window.innerWidth, window.innerHeight);
      setViewportMetrics(next);
      if (next.recommendCollapsedHand !== prevRecommendCollapsedRef.current) {
        prevRecommendCollapsedRef.current = next.recommendCollapsedHand;
        setHandCollapsed(next.recommendCollapsedHand);
      }
      updateHandScrollState();
    };
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
    };
  }, [updateHandScrollState]);

  useEffect(() => {
    document.body.dataset.state = screen;
  }, [screen]);

  useEffect(() => {
    if (gameState.phase !== 'combat_blockers' && selectedBlockerId !== null) {
      setSelectedBlockerId(null);
    }
  }, [gameState.phase, selectedBlockerId]);

  const p0HandCount = gameState.players[0].hand.length;
  const p1HandCount = gameState.players[1].hand.length;

  useEffect(() => {
    updateHandScrollState();
  }, [
    screen,
    p0HandCount,
    p1HandCount,
    activeSeatView,
    handCollapsed,
    viewportMetrics.handCardDensity,
    updateHandScrollState,
  ]);

  useEffect(() => {
    return () => {
      if (diceTimerRef.current !== null) {
        window.clearTimeout(diceTimerRef.current);
      }
    };
  }, []);

  const showP2PToast = useCallback((msg: string) => {
    setP2pToast(msg);
    if (p2pToastTimerRef.current !== null) {
      window.clearTimeout(p2pToastTimerRef.current);
    }
    p2pToastTimerRef.current = window.setTimeout(() => {
      setP2pToast(null);
    }, 3400);
  }, []);

  const broadcastHostState = useCallback((next: GameState, reason?: string) => {
    const peer = p2pPeerRef.current;
    if (!peer || !peer.isOpen() || p2pRoleRef.current !== 'host') return;
    p2pSeqRef.current += 1;
    peer.send({
      type: 'state_sync',
      seq: p2pSeqRef.current,
      state: redactStateForSeat(next, 1),
      reason,
    });
  }, []);

  const broadcastHostSeries = useCallback((series: MatchSeriesState) => {
    const peer = p2pPeerRef.current;
    if (!peer || !peer.isOpen() || p2pRoleRef.current !== 'host') return;
    peer.send({
      type: 'series_sync',
      format: series.format,
      gameNumber: series.gameNumber,
      wins: series.wins,
      lastGameLoserId: series.lastGameLoserId,
      nextStartingPlayerId: series.nextStartingPlayerId,
      matchWinnerId: series.matchWinnerId,
      inSideboarding: series.inSideboarding,
      sideboardReady: series.sideboardReady,
    });
  }, []);

  const startHostP2PMatch = useCallback(
    (
      guestSubmission: P2PDeckSubmission,
      options?: { existingSeries?: MatchSeriesState }
    ) => {
      if (guestSubmission.customCards?.length) {
        for (const c of guestSubmission.customCards) {
          registerCustomCard(c);
        }
        setRegistryVersion((v) => v + 1);
      }

      const hostLocal = p2pLocalDeckRef.current;
      const hostDeckText =
        options?.existingSeries?.activeDecklists[0] ?? hostLocal.decklistText;
      const guestDeckText =
        options?.existingSeries?.activeDecklists[1] ??
        guestSubmission.decklistText;

      const hostParsed = parseDecklistText(hostDeckText);
      const guestParsed = parseDecklistText(guestDeckText);

      const d0 =
        hostParsed.mainboard.length > 0
          ? hostParsed.mainboard
          : parseDecklistText(PREBUILT_DECKS[0].decklistText).mainboard;
      const d1 =
        guestParsed.mainboard.length > 0
          ? guestParsed.mainboard
          : parseDecklistText(PREBUILT_DECKS[1].decklistText).mainboard;

      const fresh = createInitialGameState(d0, d1, {
        mode: 'p2p_multiplayer',
        openHands: false,
        skipMulligan: false,
        startingPlayerId: options?.existingSeries?.nextStartingPlayerId,
        player0Name: hostLocal.playerName || 'Host',
        player1Name: guestSubmission.playerName || 'Guest',
        sideboard0: hostParsed.sideboard,
        sideboard1: guestParsed.sideboard,
      });

      const nextSeries =
        options?.existingSeries ??
        createMatchSeries(
          matchFormatRef.current,
          hostLocal.decklistText,
          guestSubmission.decklistText,
          fresh.activePlayerId
        );

      undoStackRef.current = [];
      setUndoCount(0);
      setDiceBanner(null);
      setDraggedCard(null);
      setTargeting(null);
      setCastConfigModal(null);
      setSelectedBlockerId(null);
      setInspected(null);
      setZoneModal(null);
      setMobileToolsOpen(false);
      setMobilePhaseStopsOpen(false);
      setActiveSeatView(0);
      setP2pLobbyOpen(false);
      setShowMatchSideboard(false);
      matchSeriesRef.current = nextSeries;
      setMatchSeries(nextSeries);
      gameStateRef.current = fresh;
      setGameState(fresh);
      document.body.dataset.state = 'playing';
      setScreen('playing');
      sfx.playCardDraw();
      broadcastHostState(fresh, 'match_start');
      broadcastHostSeries(nextSeries);
    },
    [broadcastHostSeries, broadcastHostState]
  );

  const ensureP2PPeer = useCallback((): P2PPeerConnection => {
    if (p2pPeerRef.current) return p2pPeerRef.current;
    const peer = new P2PPeerConnection({
      onStatusChange: (nextStatus, detail) => {
        setP2pStatus(nextStatus);
        setP2pStatusDetail(detail ?? '');
        if (nextStatus === 'connected') {
          setP2pError(null);
          if (p2pRoleRef.current === 'guest') {
            const local = p2pLocalDeckRef.current;
            peer.send({
              type: 'hello',
              role: 'guest',
              submission: {
                playerName: local.playerName,
                deckName: local.deckName,
                decklistText: local.decklistText,
                customCards: loadPersistedCustomCards(),
              },
              matchFormat: matchFormatRef.current,
            });
          }
        } else if (nextStatus === 'disconnected') {
          if (screenRef.current === 'playing') {
            showP2PToast(detail || 'Peer disconnected from P2P match.');
          }
        }
      },
      onMessage: (msg: P2PWireMessage) => {
        if (msg.type === 'hello' && p2pRoleRef.current === 'host') {
          p2pRemoteSubmissionRef.current = msg.submission;
          setP2pRemotePreview({
            playerName: msg.submission.playerName,
            deckName: msg.submission.deckName,
          });
          startHostP2PMatch(msg.submission);
          return;
        }

        if (msg.type === 'series_sync' && p2pRoleRef.current === 'guest') {
          const prev = matchSeriesRef.current;
          const guestLocalDeck = p2pLocalDeckRef.current.decklistText;
          const isNewSeries =
            !prev ||
            (msg.gameNumber === 1 &&
              msg.wins[0] === 0 &&
              msg.wins[1] === 0 &&
              !msg.inSideboarding);
          const originalDecklists: [string, string] = isNewSeries
            ? ['', guestLocalDeck]
            : prev.originalDecklists;
          const activeDecklists: [string, string] = isNewSeries
            ? ['', guestLocalDeck]
            : prev.activeDecklists;
          const synced: MatchSeriesState = {
            format: msg.format,
            gameNumber: msg.gameNumber,
            wins: msg.wins,
            gameWinners: prev?.gameWinners ?? [],
            lastGameLoserId: msg.lastGameLoserId,
            nextStartingPlayerId: msg.nextStartingPlayerId,
            matchWinnerId: msg.matchWinnerId,
            inSideboarding: msg.inSideboarding,
            originalDecklists,
            activeDecklists,
            sideboardReady: msg.sideboardReady,
          };
          matchSeriesRef.current = synced;
          setMatchSeries(synced);
          if (!msg.inSideboarding) {
            setShowMatchSideboard(false);
          }
          return;
        }

        if (msg.type === 'sideboard_ready' && p2pRoleRef.current === 'host') {
          p2pRemoteSubmissionRef.current = msg.submission;
          const cur = matchSeriesRef.current;
          if (!cur) return;
          let updated = setSeatDecklistInSeries(
            cur,
            1,
            msg.submission.decklistText
          );
          if (
            msg.chosenStarter !== undefined &&
            cur.lastGameLoserId === 1
          ) {
            updated = setNextStarterInSeries(updated, msg.chosenStarter);
          }
          updated = markSeatSideboardReady(updated, 1, true);
          matchSeriesRef.current = updated;
          setMatchSeries(updated);
          broadcastHostSeries(updated);
          if (updated.sideboardReady[0] && updated.sideboardReady[1]) {
            const nextSeries = advanceToNextGame(updated);
            startHostP2PMatch(msg.submission, { existingSeries: nextSeries });
          } else {
            showP2PToast('Opponent finished sideboarding — waiting for you.');
          }
          return;
        }

        if (msg.type === 'state_sync' && p2pRoleRef.current === 'guest') {
          if (!shouldApplySyncedState(p2pLastAppliedSeqRef.current, msg.seq)) {
            return;
          }
          p2pLastAppliedSeqRef.current = msg.seq;
          setTargeting(null);
          setCastConfigModal(null);
          setSelectedBlockerId(null);
          setActiveSeatView(1);
          setP2pLobbyOpen(false);
          gameStateRef.current = msg.state;
          setGameState(msg.state);
          if (msg.state.winnerId === null && screenRef.current !== 'playing') {
            setShowMatchSideboard(false);
            document.body.dataset.state = 'playing';
            setScreen('playing');
            sfx.playCardDraw();
          } else if (msg.reason === 'PLAY_LAND') {
            sfx.playLandDrop();
          } else if (
            msg.reason === 'CAST_SPELL' ||
            msg.reason === 'CYCLE_CARD'
          ) {
            sfx.playSpellCast();
          } else if (
            msg.reason === 'RESOLVE_TOP_STACK' ||
            msg.reason === 'RESOLVE_ALL_STACK'
          ) {
            sfx.playResolve();
          }
          return;
        }

        if (msg.type === 'action_request' && p2pRoleRef.current === 'host') {
          const prev = gameStateRef.current;
          const check = validatePeerAction(prev, 1, msg.action);
          if (!check.allowed) {
            peer.send({
              type: 'action_rejected',
              actionId: msg.actionId,
              reason: check.reason,
            });
            return;
          }
          const next = applyGameAction(prev, msg.action);
          gameStateRef.current = next;
          setGameState(next);
          broadcastHostState(next, msg.action.type);
          return;
        }

        if (msg.type === 'action_rejected') {
          showP2PToast(msg.reason);
          return;
        }

        if (msg.type === 'rematch_request' && p2pRoleRef.current === 'host') {
          if (p2pRemoteSubmissionRef.current) {
            startHostP2PMatch(p2pRemoteSubmissionRef.current);
          }
          return;
        }

        if (msg.type === 'emote') {
          const senderName =
            gameStateRef.current.players[msg.fromSeat]?.name ?? 'Opponent';
          showP2PToast(`${senderName}: ${msg.text}`);
        }
      },
    });
    p2pPeerRef.current = peer;
    return peer;
  }, [broadcastHostSeries, broadcastHostState, showP2PToast, startHostP2PMatch]);

  const resetP2PSession = useCallback(() => {
    p2pPeerRef.current?.close(true);
    p2pRoleRef.current = null;
    p2pLastAppliedSeqRef.current = 0;
    p2pRemoteSubmissionRef.current = null;
    setP2pRole(null);
    setP2pStatus('idle');
    setP2pStatusDetail('');
    setP2pError(null);
    setP2pHostOfferCode('');
    setP2pGuestAnswerCode('');
    setP2pRemotePreview(null);
    setShowMatchSideboard(false);
  }, []);

  useEffect(() => {
    return () => {
      p2pPeerRef.current?.close(false);
      if (p2pToastTimerRef.current !== null) {
        window.clearTimeout(p2pToastTimerRef.current);
      }
    };
  }, []);

  const handleChangeP2PPlayerName = useCallback((name: string) => {
    setP2pPlayerName(name);
    try {
      localStorage.setItem('aetherforge.p2pName', name);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleCreateP2POffer = useCallback(async () => {
    setP2pError(null);
    setP2pHostOfferCode('');
    p2pRoleRef.current = 'host';
    setP2pRole('host');
    const peer = ensureP2PPeer();
    try {
      const offerCode = await peer.createHostOffer({
        playerName: p2pLocalDeckRef.current.playerName,
        deckName: p2pLocalDeckRef.current.deckName,
      });
      setP2pHostOfferCode(offerCode);
    } catch (err) {
      setP2pError(
        err instanceof Error ? err.message : 'Failed to create invite code.'
      );
    }
  }, [ensureP2PPeer]);

  const handleAcceptP2PAnswer = useCallback(
    async (answerCode: string) => {
      setP2pError(null);
      const peer = ensureP2PPeer();
      try {
        const preview = await peer.acceptGuestAnswer(answerCode);
        setP2pRemotePreview(preview);
      } catch (err) {
        setP2pError(
          err instanceof Error ? err.message : 'Failed to connect with Answer Code.'
        );
      }
    },
    [ensureP2PPeer]
  );

  const handleJoinP2PWithOffer = useCallback(
    async (offerCode: string) => {
      setP2pError(null);
      setP2pGuestAnswerCode('');
      p2pRoleRef.current = 'guest';
      p2pLastAppliedSeqRef.current = 0;
      setP2pRole('guest');
      const peer = ensureP2PPeer();
      try {
        const res = await peer.joinWithHostOffer(offerCode, {
          playerName: p2pLocalDeckRef.current.playerName,
          deckName: p2pLocalDeckRef.current.deckName,
        });
        setP2pGuestAnswerCode(res.answerCode);
        setP2pRemotePreview({
          playerName: res.hostName,
          deckName: res.hostDeckName,
        });
      } catch (err) {
        setP2pError(
          err instanceof Error ? err.message : 'Failed to decode Host Invite Code.'
        );
      }
    },
    [ensureP2PPeer]
  );

  const startNewMatch = useCallback(
    (
      skipMull = false,
      options?: { continueSeries?: MatchSeriesState }
    ) => {
      if (mode === 'p2p_multiplayer' && !options?.continueSeries) {
        setP2pLobbyOpen(true);
        return;
      }

      let d0 = deck0Cards;
      let sb0 = deck0Sideboard;
      let d1 = deck1Cards;
      let sb1 = deck1Sideboard;

      if (options?.continueSeries) {
        const p0 = parseDecklistText(options.continueSeries.activeDecklists[0]);
        const p1 = parseDecklistText(options.continueSeries.activeDecklists[1]);
        d0 =
          p0.mainboard.length > 0
            ? p0.mainboard
            : parseDecklistText(PREBUILT_DECKS[0].decklistText).mainboard;
        sb0 = p0.sideboard;
        d1 =
          p1.mainboard.length > 0
            ? p1.mainboard
            : parseDecklistText(PREBUILT_DECKS[1].decklistText).mainboard;
        sb1 = p1.sideboard;
      } else {
        if (d0.length === 0) {
          d0 = parseDecklistText(PREBUILT_DECKS[0].decklistText).cards;
          sb0 = [];
        }
        if (d1.length === 0) {
          d1 = parseDecklistText(PREBUILT_DECKS[1].decklistText).cards;
          sb1 = [];
        }
      }

      const fresh = createInitialGameState(d0, d1, {
        mode,
        openHands: mode === 'tabletop_2p',
        skipMulligan: skipMull,
        startingPlayerId: options?.continueSeries?.nextStartingPlayerId,
        sideboard0: sb0,
        sideboard1: sb1,
      });

      const nextSeries =
        options?.continueSeries ??
        createMatchSeries(
          matchFormat,
          activeDeck0Text,
          activeDeck1Text,
          fresh.activePlayerId
        );

      undoStackRef.current = [];
      setUndoCount(0);
      setDiceBanner(null);
      setDraggedCard(null);
      setTargeting(null);
      setCastConfigModal(null);
      setSelectedBlockerId(null);
      setInspected(null);
      setZoneModal(null);
      setMobileToolsOpen(false);
      setMobilePhaseStopsOpen(false);
      setShowMatchSideboard(false);
      setHandCollapsed(
        typeof window !== 'undefined'
          ? classifyViewport(window.innerWidth, window.innerHeight)
              .recommendCollapsedHand
          : false
      );
      setActiveSeatView(0);
      matchSeriesRef.current = nextSeries;
      setMatchSeries(nextSeries);
      gameStateRef.current = fresh;
      setGameState(fresh);
      document.body.dataset.state = 'playing';
      setScreen('playing');
      sfx.playCardDraw();
    },
    [
      activeDeck0Text,
      activeDeck1Text,
      deck0Cards,
      deck0Sideboard,
      deck1Cards,
      deck1Sideboard,
      matchFormat,
      mode,
    ]
  );

  const handleSideboardSwap = useCallback(
    (
      seat: 0 | 1,
      cardName: string,
      direction: 'to_sideboard' | 'to_mainboard'
    ) => {
      const cur = matchSeriesRef.current;
      if (!cur) return;
      const updated = applySideboardSwapInSeries(
        cur,
        seat,
        cardName,
        direction
      );
      matchSeriesRef.current = updated;
      setMatchSeries(updated);
    },
    []
  );

  const handleSideboardRestoreGame1 = useCallback((seat: 0 | 1) => {
    const cur = matchSeriesRef.current;
    if (!cur) return;
    const updated = restoreGame1Decklist(cur, seat);
    matchSeriesRef.current = updated;
    setMatchSeries(updated);
  }, []);

  const handleSideboardSelectStarter = useCallback(
    (starterId: 0 | 1) => {
      const cur = matchSeriesRef.current;
      if (!cur) return;
      const updated = setNextStarterInSeries(cur, starterId);
      matchSeriesRef.current = updated;
      setMatchSeries(updated);
      if (
        gameStateRef.current.mode === 'p2p_multiplayer' &&
        p2pRoleRef.current === 'host'
      ) {
        broadcastHostSeries(updated);
      }
    },
    [broadcastHostSeries]
  );

  const handleSideboardConfirmReady = useCallback(
    (seat: 0 | 1) => {
      const cur = matchSeriesRef.current;
      if (!cur) return;

      if (gameStateRef.current.mode === 'p2p_multiplayer') {
        if (p2pRoleRef.current === 'host') {
          const updated = markSeatSideboardReady(cur, 0, true);
          matchSeriesRef.current = updated;
          setMatchSeries(updated);
          broadcastHostSeries(updated);
          if (
            updated.sideboardReady[0] &&
            updated.sideboardReady[1] &&
            p2pRemoteSubmissionRef.current
          ) {
            const nextSeries = advanceToNextGame(updated);
            startHostP2PMatch(p2pRemoteSubmissionRef.current, {
              existingSeries: nextSeries,
            });
          } else {
            showP2PToast('Sideboard locked — waiting for opponent.');
          }
          return;
        }
        if (p2pRoleRef.current === 'guest') {
          const peer = p2pPeerRef.current;
          if (!peer || !peer.isOpen()) {
            showP2PToast('Direct P2P link disconnected.');
            return;
          }
          const updated = markSeatSideboardReady(cur, 1, true);
          matchSeriesRef.current = updated;
          setMatchSeries(updated);
          const local = p2pLocalDeckRef.current;
          peer.send({
            type: 'sideboard_ready',
            fromSeat: 1,
            submission: {
              playerName: local.playerName,
              deckName: local.deckName,
              decklistText: updated.activeDecklists[1],
              customCards: loadPersistedCustomCards(),
            },
            chosenStarter:
              updated.lastGameLoserId === 1
                ? updated.nextStartingPlayerId
                : undefined,
          });
          showP2PToast('Sideboard locked — waiting for host to deal.');
          return;
        }
      }

      void seat;
      const nextSeries = advanceToNextGame(cur);
      startNewMatch(false, { continueSeries: nextSeries });
    },
    [broadcastHostSeries, showP2PToast, startHostP2PMatch, startNewMatch]
  );

  const dispatch = useCallback(
    (action: GameAction, options?: { recordUndo?: boolean }) => {
      setTargeting(null);
      const prev = gameStateRef.current;

      if (prev.mode === 'p2p_multiplayer') {
        if (p2pRoleRef.current === 'guest') {
          const peer = p2pPeerRef.current;
          if (!peer || !peer.isOpen()) {
            showP2PToast('Direct P2P link disconnected.');
            return;
          }
          peer.send({
            type: 'action_request',
            actionId: `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            action,
          });
          return;
        }

        // Host validates & applies locally, then broadcasts redacted authoritative state
        const check = validatePeerAction(prev, 0, action);
        if (!check.allowed) {
          showP2PToast(check.reason);
          return;
        }
        if (action.type === 'PLAY_LAND') sfx.playLandDrop();
        else if (action.type === 'CAST_SPELL' || action.type === 'CYCLE_CARD')
          sfx.playSpellCast();
        else if (action.type === 'ACTIVATE_ABILITY') sfx.playManaTap();
        else if (
          action.type === 'RESOLVE_TOP_STACK' ||
          action.type === 'RESOLVE_ALL_STACK'
        )
          sfx.playResolve();
        else if (action.type === 'ADVANCE_PHASE') sfx.playPhaseStep();

        const next = applyGameAction(prev, action);
        gameStateRef.current = next;
        setGameState(next);
        broadcastHostState(next, action.type);
        return;
      }

      if (action.type === 'PLAY_LAND') sfx.playLandDrop();
      else if (action.type === 'CAST_SPELL' || action.type === 'CYCLE_CARD')
        sfx.playSpellCast();
      else if (action.type === 'ACTIVATE_ABILITY') sfx.playManaTap();
      else if (
        action.type === 'RESOLVE_TOP_STACK' ||
        action.type === 'RESOLVE_ALL_STACK'
      )
        sfx.playResolve();
      else if (action.type === 'ADVANCE_PHASE') sfx.playPhaseStep();

      const next = applyGameAction(prev, action);
      if (options?.recordUndo !== false && next !== prev) {
        undoStackRef.current = [...undoStackRef.current.slice(-29), prev];
        setUndoCount(undoStackRef.current.length);
      }
      gameStateRef.current = next;
      setGameState(next);
    },
    [broadcastHostState, showP2PToast]
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const restored = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    setUndoCount(undoStackRef.current.length);
    gameStateRef.current = restored;
    setGameState(restored);
    setTargeting(null);
    setCastConfigModal(null);
    setSelectedBlockerId(null);
    sfx.playPhaseStep();
  }, []);

  const rollTabletopDie = useCallback(
    (sides: 2 | 6 | 20, playerId: 0 | 1) => {
      const result = Math.floor(Math.random() * sides) + 1;
      dispatch(
        { type: 'SANDBOX_ROLL_DIE', playerId, sides, result },
        { recordUndo: false }
      );
      const label =
        sides === 2
          ? result === 1
            ? 'Coin: Heads!'
            : 'Coin: Tails!'
          : `d${sides}: ${result}`;
      setDiceBanner(label);
      if (diceTimerRef.current !== null) {
        window.clearTimeout(diceTimerRef.current);
      }
      diceTimerRef.current = window.setTimeout(() => {
        setDiceBanner(null);
      }, 3600);
    },
    [dispatch]
  );

  useEffect(() => {
    if (screen !== 'playing' || gameState.winnerId === null) return;
    const winnerId = gameState.winnerId;
    const isGuest =
      gameState.mode === 'p2p_multiplayer' && p2pRoleRef.current === 'guest';
    if (!isGuest) {
      const curSeries = matchSeriesRef.current;
      if (curSeries && curSeries.gameWinners.length < curSeries.gameNumber) {
        const updatedSeries = recordGameResult(curSeries, winnerId);
        matchSeriesRef.current = updatedSeries;
        setMatchSeries(updatedSeries);
        if (gameState.mode === 'p2p_multiplayer') {
          broadcastHostSeries(updatedSeries);
        }
      }
    }
    const timer = window.setTimeout(() => {
      const localSeat: 0 | 1 = isGuest ? 1 : 0;
      if (winnerId === localSeat) sfx.playVictory();
      else sfx.playDefeat();
      setScreen('gameover');
    }, 450);
    return () => window.clearTimeout(timer);
  }, [screen, gameState.winnerId, gameState.mode, broadcastHostSeries]);

  useEffect(() => {
    if (screen !== 'playing') return;
    if (gameState.mode !== 'vs_ai') return;
    if (gameState.winnerId !== null || gameState.pendingChoice) return;

    const botAction = computeNextBotAction(gameState, 1);
    if (!botAction) return;

    const delayMs = gameState.phase === 'mulligan' ? 350 : 620;
    const timer = window.setTimeout(() => {
      dispatch(botAction, { recordUndo: false });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [screen, gameState, dispatch]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');
      if (inInput) return;

      if (screen === 'title') {
        if ((e.key === 'Enter' || e.key === ' ') && !workshopOpen) {
          e.preventDefault();
          startNewMatch(false);
        }
        return;
      }

      if (e.key === 'Escape' || e.key.toLowerCase() === 'p') {
        if (targeting) {
          setTargeting(null);
          return;
        }
        if (castConfigModal) {
          setCastConfigModal(null);
          return;
        }
        if (mobileToolsOpen) {
          setMobileToolsOpen(false);
          return;
        }
        if (inspected) {
          setInspected(null);
          return;
        }
        if (workshopOpen) {
          setWorkshopOpen(false);
          return;
        }
        if (zoneModal) {
          setZoneModal(null);
          return;
        }
        if (showMatchSideboard) {
          setShowMatchSideboard(false);
          return;
        }
        if (mobilePhaseStopsOpen) {
          setMobilePhaseStopsOpen(false);
          return;
        }
        if (screen === 'playing') {
          e.preventDefault();
          setScreen('paused');
        } else if (screen === 'paused') {
          e.preventDefault();
          setScreen('playing');
        }
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'z' &&
        screen === 'playing'
      ) {
        e.preventDefault();
        handleUndo();
        return;
      }

      if (e.key.toLowerCase() === 'm') {
        setMuted(sfx.toggleMute());
        return;
      }

      if (
        e.key.toLowerCase() === 'h' &&
        screen === 'playing' &&
        !inspected &&
        !workshopOpen &&
        !zoneModal &&
        !castConfigModal &&
        !mobileToolsOpen
      ) {
        e.preventDefault();
        setHandCollapsed((v) => !v);
        return;
      }

      if (
        e.key.toLowerCase() === 'r' &&
        (screen === 'playing' || screen === 'paused')
      ) {
        startNewMatch(false);
        return;
      }

      if (
        e.key === ' ' &&
        screen === 'playing' &&
        !inspected &&
        !workshopOpen &&
        !zoneModal &&
        !castConfigModal &&
        !mobileToolsOpen &&
        !gameState.pendingChoice
      ) {
        e.preventDefault();
        if (gameState.phase === 'mulligan') {
          if (gameState.mode === 'p2p_multiplayer') {
            const seat: 0 | 1 = p2pRole === 'guest' ? 1 : 0;
            if (!gameState.players[seat].hasKeptHand) {
              dispatch({ type: 'KEEP_HAND', playerId: seat });
            }
          } else if (!gameState.players[0].hasKeptHand) {
            dispatch({ type: 'KEEP_HAND', playerId: 0 });
          } else if (
            gameState.mode === 'tabletop_2p' &&
            !gameState.players[1].hasKeptHand
          ) {
            dispatch({ type: 'KEEP_HAND', playerId: 1 });
          }
        } else if (gameState.stack.length > 0) {
          dispatch({ type: 'RESOLVE_TOP_STACK' });
        } else if (
          gameState.phase === 'combat_attackers' &&
          !gameState.attackersDeclaredPaused &&
          gameState.combat.attackers.length === 0 &&
          gameState.activePlayerId !==
            (gameState.mode === 'p2p_multiplayer'
              ? p2pRole === 'guest'
                ? 1
                : 0
              : gameState.mode === 'tabletop_2p'
              ? activeSeatView
              : 0) &&
          !gameState.combatBeginPriorityPassed
        ) {
          dispatch({ type: 'PASS_PRIORITY' });
        } else {
          dispatch({ type: 'ADVANCE_PHASE' });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    screen,
    workshopOpen,
    targeting,
    castConfigModal,
    mobileToolsOpen,
    mobilePhaseStopsOpen,
    inspected,
    zoneModal,
    gameState.phase,
    gameState.stack.length,
    gameState.pendingChoice,
    gameState.players,
    gameState.mode,
    p2pRole,
    activeSeatView,
    showMatchSideboard,
    startNewMatch,
    dispatch,
    handleUndo,
  ]);

  const controlledSeatId: 0 | 1 =
    gameState.mode === 'p2p_multiplayer'
      ? p2pRole === 'guest'
        ? 1
        : 0
      : gameState.mode === 'tabletop_2p'
      ? activeSeatView
      : 0;
  const bottomPlayer = gameState.players[controlledSeatId];
  const topPlayerId: 0 | 1 = controlledSeatId === 0 ? 1 : 0;
  const topPlayer = gameState.players[topPlayerId];

  const currentRequirement = targeting
    ? targeting.requirements[targeting.stepIndex]
    : undefined;

  const validTargetSet = useMemo(() => {
    if (!targeting || !currentRequirement) return new Set<string>();
    const raw = getValidTargets(
      gameState,
      targeting.playerId,
      currentRequirement,
      targeting.instance.instanceId,
      targeting.instance.card,
      targeting.castMeta?.xValue
    );
    // CR 115.3: Separate modes CAN target the same player/permanent; only disallow duplicates
    // within the SAME multi-target step or within the SAME mode slot.
    const usedInSameScope = new Set<string>();
    for (const id of targeting.currentStepPicks ?? []) {
      usedInSameScope.add(id);
    }
    if (currentRequirement.modeSlotIndex === undefined) {
      for (const id of targeting.collectedIds) {
        usedInSameScope.add(id);
      }
    } else {
      for (let i = 0; i < targeting.stepIndex; i++) {
        if (
          targeting.requirements[i]?.modeSlotIndex ===
          currentRequirement.modeSlotIndex
        ) {
          for (const id of targeting.collectedGroups[i] ?? []) {
            usedInSameScope.add(id);
          }
        }
      }
    }
    const isMultiStep = currentRequirement.maxTargets !== undefined;
    return new Set(
      raw.filter((id) => isMultiStep || !usedInSameScope.has(id))
    );
  }, [gameState, targeting, currentRequirement]);

  const hasOpponentValidTarget = useMemo(() => {
    if (!targeting) return false;
    if (validTargetSet.has(`player_${topPlayer.id}`)) return true;
    return topPlayer.battlefield.some((perm) =>
      validTargetSet.has(perm.instanceId)
    );
  }, [targeting, validTargetSet, topPlayer.id, topPlayer.battlefield]);

  const isTargetStepActionable = (
    req: TargetRequirement,
    playerId: 0 | 1,
    inst: CardInstance,
    xVal: number | undefined
  ): boolean => {
    if (req.maxTargets !== undefined) {
      const maxAllowed = req.maxTargets === 'X' ? Math.max(0, xVal ?? 0) : req.maxTargets;
      if (maxAllowed <= 0) return false;
    }
    return (
      getValidTargets(
        gameState,
        playerId,
        req,
        inst.instanceId,
        inst.card,
        xVal
      ).length > 0
    );
  };

  const finalizeOrAdvanceTargeting = (
    active: ActiveTargeting,
    stepPickedIds: string[]
  ) => {
    const nextGroups = [...active.collectedGroups];
    nextGroups[active.stepIndex] = stepPickedIds;

    // Advance to next actionable target step, auto-filling [] for skipped optional/0-max steps
    let nextIdx = active.stepIndex + 1;
    while (nextIdx < active.requirements.length) {
      const nextReq = active.requirements[nextIdx];
      if (
        isTargetStepActionable(
          nextReq,
          active.playerId,
          active.instance,
          active.castMeta?.xValue
        )
      ) {
        setTargeting({
          ...active,
          stepIndex: nextIdx,
          collectedIds: nextGroups.flat(),
          collectedGroups: nextGroups,
          currentStepPicks: [],
        });
        return;
      }
      nextGroups[nextIdx] = [];
      nextIdx++;
    }

    const flatCollected = nextGroups.flat();

    if (active.kind === 'spell') {
      const modeIndices = active.castMeta?.modeIndices;
      let modeTargetGroups: string[][] | undefined;
      if (modeIndices && modeIndices.length > 0) {
        modeTargetGroups = modeIndices.map(() => []);
        for (let rIdx = 0; rIdx < active.requirements.length; rIdx++) {
          const slotIdx = active.requirements[rIdx].modeSlotIndex;
          if (slotIdx !== undefined && modeTargetGroups[slotIdx]) {
            modeTargetGroups[slotIdx].push(...(nextGroups[rIdx] ?? []));
          }
        }
      }
      dispatch({
        type: 'CAST_SPELL',
        playerId: active.playerId,
        instanceId: active.instance.instanceId,
        fromZone: active.castMeta?.fromZone ?? 'hand',
        modeIndex: active.castMeta?.modeIndex,
        modeIndices,
        modeTargetGroups,
        xValue: active.castMeta?.xValue,
        kicked: active.castMeta?.kicked,
        targetIds: flatCollected,
      });
    } else if (active.abilityId) {
      dispatch({
        type: 'ACTIVATE_ABILITY',
        playerId: active.playerId,
        instanceId: active.instance.instanceId,
        abilityId: active.abilityId,
        targetIds: flatCollected,
      });
    }
    setTargeting(null);
  };

  const handleSelectTarget = (targetId: string) => {
    if (!targeting || !currentRequirement || !validTargetSet.has(targetId)) return;
    if (
      currentRequirement.maxTargets !== undefined &&
      currentRequirement.criteria.zone !== 'graveyard'
    ) {
      const maxAllowed =
        currentRequirement.maxTargets === 'X'
          ? Math.max(0, targeting.castMeta?.xValue ?? 0)
          : currentRequirement.maxTargets;
      const prevPicks = targeting.currentStepPicks ?? [];
      if (prevPicks.includes(targetId)) {
        setTargeting({
          ...targeting,
          currentStepPicks: prevPicks.filter((id) => id !== targetId),
        });
      } else if (prevPicks.length < maxAllowed) {
        setTargeting({
          ...targeting,
          currentStepPicks: [...prevPicks, targetId],
        });
      }
      return;
    }
    finalizeOrAdvanceTargeting(targeting, [targetId]);
  };

  const proceedWithCastChoice = (
    playerId: 0 | 1,
    inst: CardInstance,
    fromZone: 'hand' | 'graveyard' | 'exile',
    playability: PlayabilityResult,
    choice: CastConfigurationChoice
  ) => {
    if (choice.actionKind === 'cycle') {
      dispatch({
        type: 'CYCLE_CARD',
        playerId,
        instanceId: inst.instanceId,
      });
      return;
    }

    if (inst.card.types.includes('Land')) {
      dispatch({ type: 'PLAY_LAND', playerId, instanceId: inst.instanceId });
      return;
    }

    const chosenModeIndices =
      choice.modeIndices && choice.modeIndices.length > 0
        ? choice.modeIndices
        : choice.modeIndex !== undefined
        ? [choice.modeIndex]
        : undefined;

    let reqs: TargetRequirement[];
    if (chosenModeIndices && playability.modes) {
      reqs = [];
      chosenModeIndices.forEach((mIdx, slotIdx) => {
        const entry = playability.modes!.find((m) => m.index === mIdx);
        if (!entry) return;
        for (const tReq of entry.mode.targets) {
          const prettyLabel =
            choice.xValue !== undefined
              ? tReq.label
                  .replace(/\bmana value X or less\b/i, `mana value ${choice.xValue} or less`)
                  .replace(/\bup to X\b/i, `up to ${choice.xValue}`)
              : tReq.label;
          reqs.push({
            ...tReq,
            label: prettyLabel,
            modeSlotIndex: slotIdx,
            modeLabel: entry.mode.label,
          });
        }
      });
    } else {
      reqs = playability.targetRequirements;
    }

    const initialGroups: string[][] = reqs.map(() => []);
    const firstViableIdx = reqs.findIndex((r) =>
      isTargetStepActionable(r, playerId, inst, choice.xValue)
    );

    if (firstViableIdx >= 0) {
      setTargeting({
        kind: 'spell',
        playerId,
        instance: inst,
        requirements: reqs,
        stepIndex: firstViableIdx,
        collectedIds: [],
        collectedGroups: initialGroups,
        currentStepPicks: [],
        castMeta: {
          fromZone,
          modeIndex: chosenModeIndices?.[0] ?? choice.modeIndex,
          modeIndices: chosenModeIndices,
          xValue: choice.xValue,
          kicked: choice.kicked,
        },
      });
      return;
    }

    dispatch({
      type: 'CAST_SPELL',
      playerId,
      instanceId: inst.instanceId,
      fromZone,
      modeIndex: chosenModeIndices?.[0] ?? choice.modeIndex,
      modeIndices: chosenModeIndices,
      modeTargetGroups: chosenModeIndices ? chosenModeIndices.map(() => []) : undefined,
      xValue: choice.xValue,
      kicked: choice.kicked,
    });
  };

  const initiateCardPlayOrOptions = (
    playerId: 0 | 1,
    inst: CardInstance,
    fromZone: 'hand' | 'graveyard' | 'exile'
  ) => {
    const check = canPlayCard(gameState, playerId, inst, fromZone);
    const cyc =
      fromZone === 'hand'
        ? canCycleCard(gameState, playerId, inst)
        : { cyclable: false };

    if (!check.playable && !cyc.cyclable) {
      setInspected({ card: inst.card, instance: inst });
      return;
    }

    const needsOptionsPrompt =
      Boolean(check.modes && check.modes.length > 0) ||
      Boolean(check.hasX) ||
      Boolean(check.canAffordKicker) ||
      Boolean(cyc.cyclable);

    if (needsOptionsPrompt) {
      setCastConfigModal({
        playerId,
        instance: inst,
        fromZone,
        playability: check,
      });
      return;
    }

    proceedWithCastChoice(playerId, inst, fromZone, check, {
      actionKind: 'cast',
    });
  };

  const handleRequestAbilityTarget = (
    instance: CardInstance,
    ability: ParsedAbility,
    reqs: TargetRequirement[]
  ) => {
    setTargeting({
      kind: 'ability',
      playerId: instance.controllerId,
      instance,
      abilityId: ability.id,
      requirements: reqs,
      stepIndex: 0,
      collectedIds: [],
      collectedGroups: reqs.map(() => []),
      currentStepPicks: [],
    });
  };

  const handleBattlefieldCardClick = (perm: CardInstance) => {
    if (targeting && validTargetSet.has(perm.instanceId)) {
      handleSelectTarget(perm.instanceId);
      return;
    }

    if (
      gameState.phase === 'combat_attackers' &&
      !gameState.attackersDeclaredPaused &&
      perm.controllerId === gameState.activePlayerId &&
      (perm.card.types.includes('Creature') ||
        perm.isFaceDown ||
        perm.crewedUntilEndOfTurn)
    ) {
      if (canCreatureAttack(gameState, perm)) {
        dispatch({ type: 'TOGGLE_ATTACKER', instanceId: perm.instanceId });
        return;
      }
    }

    const defendingId: 0 | 1 = gameState.activePlayerId === 0 ? 1 : 0;
    if (gameState.phase === 'combat_blockers' && !gameState.blockersDeclaredPaused) {
      if (
        perm.controllerId === defendingId &&
        (perm.card.types.includes('Creature') ||
          perm.isFaceDown ||
          perm.crewedUntilEndOfTurn) &&
        !perm.tapped
      ) {
        const alreadyAssigned = Object.values(gameState.combat.blockers).some(
          (arr) => arr.includes(perm.instanceId)
        );
        const canBlockAnyCurrentAttacker = gameState.combat.attackers.some(
          (atkId) => {
            const atk = gameState.players[
              gameState.activePlayerId
            ].battlefield.find((c) => c.instanceId === atkId);
            return Boolean(atk && canCreatureBlockAttacker(gameState, perm, atk));
          }
        );

        // Only intercept click as blocker assignment if this creature can legally block an attacker (or is already blocking);
        // otherwise fall through so creatures like Llanowar Elves vs Flyers can tap for mana / activate abilities in 1 click!
        if (alreadyAssigned || canBlockAnyCurrentAttacker) {
          if (gameState.combat.attackers.length === 1) {
            const singleAtkId = gameState.combat.attackers[0];
            const singleAtk = gameState.players[
              gameState.activePlayerId
            ].battlefield.find((c) => c.instanceId === singleAtkId);
            const alreadyBlockingSingle = (
              gameState.combat.blockers[singleAtkId] ?? []
            ).includes(perm.instanceId);
            if (alreadyBlockingSingle) {
              dispatch({
                type: 'ASSIGN_BLOCKER',
                blockerId: perm.instanceId,
                attackerId: null,
              });
              setSelectedBlockerId(null);
              return;
            }
            if (singleAtk && canCreatureBlockAttacker(gameState, perm, singleAtk)) {
              dispatch({
                type: 'ASSIGN_BLOCKER',
                blockerId: perm.instanceId,
                attackerId: singleAtkId,
              });
              setSelectedBlockerId(null);
              return;
            }
          }
          setSelectedBlockerId((prev) =>
            prev === perm.instanceId ? null : perm.instanceId
          );
          return;
        }
      }
      if (
        selectedBlockerId &&
        perm.controllerId === gameState.activePlayerId &&
        gameState.combat.attackers.includes(perm.instanceId)
      ) {
        dispatch({
          type: 'ASSIGN_BLOCKER',
          blockerId: selectedBlockerId,
          attackerId: perm.instanceId,
        });
        setSelectedBlockerId(null);
        return;
      }
    }

    // Single-action permanent execution on own permanent (mana tap OR activated ability like Evolving Wilds / Equip)
    if (perm.controllerId === controlledSeatId) {
      const legalAbilities = perm.parsedAbilities
        .filter((a) => a.kind === 'mana' || a.kind === 'activated')
        .map((ab) => ({
          ab,
          check: canActivatePermanentAbility(
            gameState,
            controlledSeatId,
            perm,
            ab
          ),
        }))
        .filter((item) => item.check.activatable);

      if (legalAbilities.length === 1) {
        const { ab, check } = legalAbilities[0];
        if (ab.kind === 'mana') {
          const addMana = ab.effects.find((e) => e.type === 'ADD_MANA');
          if (
            addMana &&
            addMana.type === 'ADD_MANA' &&
            addMana.options.length === 1 &&
            !ab.cost?.sacrificeSelf
          ) {
            dispatch({
              type: 'ACTIVATE_ABILITY',
              playerId: controlledSeatId,
              instanceId: perm.instanceId,
              abilityId: ab.id,
            });
            return;
          }
        } else if (ab.kind === 'activated') {
          if (check.targetRequirements.length > 0) {
            handleRequestAbilityTarget(perm, ab, check.targetRequirements);
            return;
          }
          dispatch({
            type: 'ACTIVATE_ABILITY',
            playerId: controlledSeatId,
            instanceId: perm.instanceId,
            abilityId: ab.id,
          });
          return;
        }
      }
    }

    setInspected({ card: perm.card, instance: perm });
  };

    if (screen === 'title') {
    const activeSaved0Name =
      savedDecks.find((d) => d.id === selectedDeck0Id)?.name ?? '';
    return (
      <>
        <TitleScreen
          mode={mode}
          onChangeMode={setMode}
          matchFormat={matchFormat}
          onChangeMatchFormat={handleChangeMatchFormat}
          selectedDeck0Id={selectedDeck0Id}
          selectedDeck1Id={selectedDeck1Id}
          onSelectDeck0={handleSelectDeck0}
          onSelectDeck1={handleSelectDeck1}
          deck0CardCount={deck0Cards.length}
          deck1CardCount={deck1Cards.length}
          deck0SideboardCount={deck0Sideboard.length}
          deck1SideboardCount={deck1Sideboard.length}
          savedDecks={savedDecks}
          onStartMatch={() => startNewMatch(false)}
          onOpenWorkshop={() => {
            setWorkshopInitialTab('decks');
            setWorkshopOpen(true);
          }}
        />
        <P2PLobbyModal
          isOpen={p2pLobbyOpen}
          initialOfferCode={initialP2POffer}
          selectedDeckName={activeDeck0DisplayName}
          deckCardCount={deck0Cards.length}
          sideboardCardCount={deck0Sideboard.length}
          status={p2pStatus}
          statusDetail={p2pStatusDetail}
          errorText={p2pError}
          playerName={p2pPlayerName}
          onChangePlayerName={handleChangeP2PPlayerName}
          hostOfferCode={p2pHostOfferCode}
          guestAnswerCode={p2pGuestAnswerCode}
          remotePeerPreview={p2pRemotePreview}
          onCreateOffer={handleCreateP2POffer}
          onAcceptAnswer={handleAcceptP2PAnswer}
          onJoinWithOffer={handleJoinP2PWithOffer}
          onResetSession={resetP2PSession}
          onClose={() => {
            if (p2pStatus !== 'connected') {
              resetP2PSession();
            }
            setP2pLobbyOpen(false);
          }}
        />
        {workshopOpen && (
          <Suspense fallback={null}>
            <DeckWorkshopModal
              deck0Text={activeDeck0Text}
              deck1Text={activeDeck1Text}
              initialDeck0Name={activeSaved0Name}
              savedDecks={savedDecks}
              initialTab={workshopInitialTab}
              onSaveDeck0Text={handleSaveCustomDeck0Text}
              onSaveDeck1Text={handleSaveCustomDeck1Text}
              onSaveNamedDeck={handleSaveNamedDeck}
              onDeleteSavedDeck={handleDeleteSavedDeck}
              onSelectSavedDeckForSlot={handleSelectSavedDeckForSlot}
              onRegistryUpdated={() => setRegistryVersion((v) => v + 1)}
              onClose={() => setWorkshopOpen(false)}
            />
          </Suspense>
        )}
      </>
    );
  }

  // Build attachment lookup so attached Auras & Equipment visually tuck onto their host permanent
  const allBattlefieldIds = new Set<string>([
    ...gameState.players[0].battlefield.map((c) => c.instanceId),
    ...gameState.players[1].battlefield.map((c) => c.instanceId),
  ]);
  const attachmentsByHostId = new Map<string, CardInstance[]>();
  for (const p of gameState.players) {
    for (const perm of p.battlefield) {
      if (perm.attachedToId && allBattlefieldIds.has(perm.attachedToId)) {
        const arr = attachmentsByHostId.get(perm.attachedToId) ?? [];
        arr.push(perm);
        attachmentsByHostId.set(perm.attachedToId, arr);
      }
    }
  }

  const isCreaturePermanent = (c: CardInstance) =>
    c.card.types.includes('Creature') ||
    Boolean(c.isFaceDown) ||
    Boolean(c.crewedUntilEndOfTurn);
  const topLands = topPlayer.battlefield.filter((c) =>
    c.card.types.includes('Land')
  );
  const topNonLands = topPlayer.battlefield.filter(
    (c) =>
      !c.card.types.includes('Land') &&
      !(c.attachedToId && allBattlefieldIds.has(c.attachedToId))
  );
  const topCreatures = topNonLands.filter(isCreaturePermanent);
  const topSupport = topNonLands.filter((c) => !isCreaturePermanent(c));

  const bottomLands = bottomPlayer.battlefield.filter((c) =>
    c.card.types.includes('Land')
  );
  const bottomNonLands = bottomPlayer.battlefield.filter(
    (c) =>
      !c.card.types.includes('Land') &&
      !(c.attachedToId && allBattlefieldIds.has(c.attachedToId))
  );
  const bottomCreatures = bottomNonLands.filter(isCreaturePermanent);
  const bottomSupport = bottomNonLands.filter((c) => !isCreaturePermanent(c));

  const playableFlashbackCount = bottomPlayer.graveyard.filter(
    (c) => canPlayCard(gameState, bottomPlayer.id, c, 'graveyard').playable
  ).length;

  const defendingPlayerId: 0 | 1 = gameState.activePlayerId === 0 ? 1 : 0;
  const assignedBlockerCount = Object.values(gameState.combat.blockers).reduce(
    (sum, arr) => sum + arr.length,
    0
  );

  const selectedBlockerPerm =
    selectedBlockerId && gameState.phase === 'combat_blockers'
      ? gameState.players[defendingPlayerId].battlefield.find(
          (c) => c.instanceId === selectedBlockerId
        ) ?? null
      : null;

  const validBlockableAttackerSet = new Set<string>(
    selectedBlockerPerm
      ? gameState.combat.attackers.filter((atkId) => {
          const atk = gameState.players[
            gameState.activePlayerId
          ].battlefield.find((c) => c.instanceId === atkId);
          return Boolean(
            atk && canCreatureBlockAttacker(gameState, selectedBlockerPerm, atk)
          );
        })
      : []
  );

  const isOpponentBeginningOfCombatYield =
    gameState.phase === 'combat_attackers' &&
    !gameState.attackersDeclaredPaused &&
    gameState.combat.attackers.length === 0 &&
    gameState.activePlayerId !== bottomPlayer.id &&
    !gameState.combatBeginPriorityPassed;

  const isWaitingForP2POpponent =
    gameState.mode === 'p2p_multiplayer' &&
    gameState.phase !== 'mulligan' &&
    gameState.winnerId === null &&
    (() => {
      if (gameState.stack.length > 0) {
        const top = gameState.stack[gameState.stack.length - 1];
        return (
          top.controllerId === bottomPlayer.id &&
          gameState.activePlayerId !== bottomPlayer.id
        );
      }
      if (
        gameState.phase === 'combat_blockers' &&
        !gameState.blockersDeclaredPaused
      ) {
        return defendingPlayerId !== bottomPlayer.id;
      }
      if (isOpponentBeginningOfCombatYield) {
        return false;
      }
      return gameState.activePlayerId !== bottomPlayer.id;
    })();

  const primaryPhaseButtonLabel = (() => {
    if (isWaitingForP2POpponent) {
      return gameState.phase === 'combat_blockers' &&
        !gameState.blockersDeclaredPaused
        ? `Waiting for ${topPlayer.name} to block…`
        : `Waiting for ${topPlayer.name}…`;
    }
    if (gameState.stack.length > 0) {
      return `Resolve (${gameState.stack.length})`;
    }
    switch (gameState.phase) {
      case 'mulligan':
        return 'Begin Turn 1';
      case 'upkeep':
        return 'To Draw →';
      case 'draw':
        return 'To Main 1 →';
      case 'main1':
        return 'To Combat →';
      case 'combat_attackers':
        if (gameState.attackersDeclaredPaused) {
          return 'To Blockers →';
        }
        if (isOpponentBeginningOfCombatYield) {
          return 'Allow Attackers →';
        }
        return gameState.combat.attackers.length > 0
          ? `Attack (${gameState.combat.attackers.length}) →`
          : 'Skip Combat →';
      case 'combat_blockers':
        if (defendingPlayerId === bottomPlayer.id && !gameState.blockersDeclaredPaused) {
          return assignedBlockerCount > 0
            ? `Confirm Blocks (${assignedBlockerCount}) →`
            : 'No Blocks →';
        }
        return 'Resolve Damage →';
      case 'combat_damage':
        return gameState.combat.damageStepStage === 'first_strike_done'
          ? 'Normal Damage →'
          : 'To Main 2 →';
      case 'main2':
        return 'End Turn →';
      case 'end':
        return 'Pass Turn →';
      default:
        return 'Next Step →';
    }
  })();

  // Unspent Mana Pool calculations for the active/bottom player
  const unspentManaTotal = MANA_COLORS.reduce(
    (sum, c) => sum + (bottomPlayer.manaPool[c] ?? 0),
    0
  );
  const unspentManaOrbs: Array<{ color: ManaColor; key: string }> = [];
  for (const c of MANA_COLORS) {
    const count = bottomPlayer.manaPool[c] ?? 0;
    for (let i = 0; i < Math.min(count, 12); i++) {
      unspentManaOrbs.push({ color: c, key: `${c}_${i}` });
    }
  }

  const untappedManaSources = bottomPlayer.battlefield
    .filter((perm) => !perm.tapped && !perm.isFaceDown)
    .map((perm) => {
      const manaAb = perm.parsedAbilities.find(
        (a) =>
          a.kind === 'mana' &&
          !a.cost?.sacrificeSelf &&
          canActivatePermanentAbility(gameState, bottomPlayer.id, perm, a)
            .activatable
      );
      return manaAb ? { perm, manaAb } : null;
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  // Dynamic Available Engine Options: only legal, executable options right now
  const availableEngineActions = (() => {
    const opts: Array<{
      id: string;
      label: string;
      badge?: string;
      tone: 'amber' | 'emerald' | 'cyan' | 'slate';
      execute: () => void;
    }> = [];

    if (gameState.winnerId !== null || gameState.pendingChoice) {
      return opts;
    }

    if (gameState.phase === 'mulligan') {
      if (!bottomPlayer.hasKeptHand) {
        opts.push({
          id: 'keep_hand',
          label: 'Keep Opening Hand',
          badge: `${bottomPlayer.hand.length} cards`,
          tone: 'amber',
          execute: () => dispatch({ type: 'KEEP_HAND', playerId: bottomPlayer.id }),
        });
        opts.push({
          id: 'mulligan_hand',
          label: `Mulligan to ${Math.max(1, 7 - (bottomPlayer.mulliganCount + 1))}`,
          tone: 'slate',
          execute: () => dispatch({ type: 'MULLIGAN', playerId: bottomPlayer.id }),
        });
      }
      return opts;
    }

    // 1. Stack resolution if items are on the stack
    if (gameState.stack.length > 0) {
      const topItem = gameState.stack[gameState.stack.length - 1];
      opts.push({
        id: `resolve_${topItem.stackId}`,
        label: `Resolve: ${topItem.title}`,
        badge: 'Stack',
        tone: 'amber',
        execute: () => dispatch({ type: 'RESOLVE_TOP_STACK' }),
      });
    }

    // 2. Playable Lands from Hand (deduplicated by card name)
    const seenLandNames = new Set<string>();
    for (const inst of bottomPlayer.hand) {
      if (!inst.card.types.includes('Land')) continue;
      if (seenLandNames.has(inst.card.name)) continue;
      const check = canPlayCard(gameState, bottomPlayer.id, inst, 'hand');
      if (check.playable) {
        seenLandNames.add(inst.card.name);
        opts.push({
          id: `play_land_${inst.instanceId}`,
          label: `Play Land: ${inst.card.name}`,
          badge: 'Land Drop',
          tone: 'emerald',
          execute: () => initiateCardPlayOrOptions(bottomPlayer.id, inst, 'hand'),
        });
      }
    }

    // 3. Legal Activated Abilities on the Battlefield (e.g. Evolving Wilds, Planeswalkers, Equip, Sacrifice Mana)
    const seenAbilityKeys = new Set<string>();
    for (const perm of bottomPlayer.battlefield) {
      if (perm.isFaceDown) continue;
      for (const ab of perm.parsedAbilities) {
        if (ab.kind !== 'activated' && ab.kind !== 'mana') continue;
        const check = canActivatePermanentAbility(
          gameState,
          bottomPlayer.id,
          perm,
          ab
        );
        if (!check.activatable) continue;

        if (ab.kind === 'activated') {
          const dedupKey = `${perm.card.name}_${ab.id}`;
          if (seenAbilityKeys.has(dedupKey)) continue;
          seenAbilityKeys.add(dedupKey);

          const isSearchFetch = ab.effects.some(
            (e) => e.type === 'SEARCH_LIBRARY' || e.type === 'SEARCH_BASIC_LAND'
          );
          const cleanText = ab.rawText.replace(/~/g, perm.card.name);
          const label = isSearchFetch
            ? `${ab.cost?.sacrificeSelf ? 'Sacrifice' : 'Activate'} ${perm.card.name} → Search Library`
            : ab.cost?.loyaltyDelta !== undefined
            ? `${perm.card.name} (${ab.cost.loyaltyDelta >= 0 ? `+${ab.cost.loyaltyDelta}` : ab.cost.loyaltyDelta})`
            : `Activate ${perm.card.name}: ${cleanText.length > 42 ? `${cleanText.slice(0, 40)}…` : cleanText}`;

          opts.push({
            id: `act_${perm.instanceId}_${ab.id}`,
            label,
            badge: ab.cost?.sacrificeSelf ? 'Sacrifice' : ab.cost?.manaCost || 'Ability',
            tone: 'amber',
            execute: () => {
              if (check.targetRequirements.length > 0) {
                handleRequestAbilityTarget(perm, ab, check.targetRequirements);
              } else {
                dispatch({
                  type: 'ACTIVATE_ABILITY',
                  playerId: bottomPlayer.id,
                  instanceId: perm.instanceId,
                  abilityId: ab.id,
                });
              }
            },
          });
        } else if (ab.kind === 'mana') {
          const addMana = ab.effects.find((e) => e.type === 'ADD_MANA');
          if (!addMana || addMana.type !== 'ADD_MANA') continue;
          addMana.options.forEach((opt, idx) => {
            const manaStr = opt.map((c) => `{${c}}`).join('');
            const dedupKey = `${perm.card.name}_mana_${manaStr}`;
            if (seenAbilityKeys.has(dedupKey)) return;
            seenAbilityKeys.add(dedupKey);
            opts.push({
              id: `mana_${perm.instanceId}_${ab.id}_${idx}`,
              label: `${ab.cost?.sacrificeSelf ? 'Sacrifice' : 'Tap'} ${perm.card.name} → +${manaStr}`,
              badge: `+${manaStr}`,
              tone: 'slate',
              execute: () =>
                dispatch({
                  type: 'ACTIVATE_ABILITY',
                  playerId: bottomPlayer.id,
                  instanceId: perm.instanceId,
                  abilityId: ab.id,
                  manaChoiceIndex: idx,
                }),
            });
          });
        }
      }
    }

    // 4. Castable Spells from Hand (deduplicated by card name)
    const seenSpellNames = new Set<string>();
    for (const inst of bottomPlayer.hand) {
      if (inst.card.types.includes('Land')) continue;
      if (seenSpellNames.has(inst.card.name)) continue;
      const check = canPlayCard(gameState, bottomPlayer.id, inst, 'hand');
      if (check.playable) {
        seenSpellNames.add(inst.card.name);
        opts.push({
          id: `cast_${inst.instanceId}`,
          label: `Cast ${inst.card.name}`,
          badge: check.effectiveBaseCost || '0',
          tone: 'amber',
          execute: () => initiateCardPlayOrOptions(bottomPlayer.id, inst, 'hand'),
        });
      }
    }

    // 5. Cyclable Cards in Hand & Flashback Spells in Graveyard
    const seenCycleNames = new Set<string>();
    for (const inst of bottomPlayer.hand) {
      if (seenCycleNames.has(inst.card.name)) continue;
      const cyc = canCycleCard(gameState, bottomPlayer.id, inst);
      if (cyc.cyclable) {
        seenCycleNames.add(inst.card.name);
        opts.push({
          id: `cycle_${inst.instanceId}`,
          label: `Cycle ${inst.card.name}`,
          badge: cyc.cost ?? '',
          tone: 'cyan',
          execute: () =>
            dispatch({
              type: 'CYCLE_CARD',
              playerId: bottomPlayer.id,
              instanceId: inst.instanceId,
            }),
        });
      }
    }

    const seenFlashbackNames = new Set<string>();
    for (const inst of bottomPlayer.graveyard) {
      if (seenFlashbackNames.has(inst.card.name)) continue;
      const fb = canPlayCard(gameState, bottomPlayer.id, inst, 'graveyard');
      if (fb.playable) {
        seenFlashbackNames.add(inst.card.name);
        opts.push({
          id: `fb_${inst.instanceId}`,
          label: `Flashback ${inst.card.name}`,
          badge: fb.effectiveBaseCost || '',
          tone: 'cyan',
          execute: () =>
            initiateCardPlayOrOptions(bottomPlayer.id, inst, 'graveyard'),
        });
      }
    }

    // 6. Combat Attackers / Declare Blockers Quick Actions
    if (
      gameState.phase === 'combat_attackers' &&
      !gameState.attackersDeclaredPaused &&
      gameState.activePlayerId === bottomPlayer.id
    ) {
      const readyAttackers = bottomPlayer.battlefield.filter((p) =>
        canCreatureAttack(gameState, p)
      );
      if (readyAttackers.length > 0) {
        opts.push({
          id: 'attack_all_ready',
          label: `Attack with All (${readyAttackers.length})`,
          badge: 'Combat',
          tone: 'amber',
          execute: () => dispatch({ type: 'ATTACK_ALL' }),
        });
      }
    }

    if (
      gameState.phase === 'combat_blockers' &&
      defendingPlayerId === bottomPlayer.id &&
      !gameState.blockersDeclaredPaused
    ) {
      const atkPlayer = gameState.players[gameState.activePlayerId];
      const defCreatures = bottomPlayer.battlefield.filter(
        (c) => (c.card.types.includes('Creature') || c.isFaceDown) && !c.tapped
      );
      for (const blk of defCreatures) {
        const currentBlockedAtkId = Object.entries(
          gameState.combat.blockers
        ).find(([, bIds]) => bIds.includes(blk.instanceId))?.[0];

        if (currentBlockedAtkId) {
          const atkPerm = atkPlayer.battlefield.find(
            (c) => c.instanceId === currentBlockedAtkId
          );
          opts.push({
            id: `unblock_${blk.instanceId}`,
            label: `Unblock: ${blk.card.name}${atkPerm ? ` (vs ${atkPerm.card.name})` : ''}`,
            badge: 'Unblock',
            tone: 'slate',
            execute: () =>
              dispatch({
                type: 'ASSIGN_BLOCKER',
                blockerId: blk.instanceId,
                attackerId: null,
              }),
          });
        }

        for (const atkId of gameState.combat.attackers) {
          if (atkId === currentBlockedAtkId) continue;
          const atkPerm = atkPlayer.battlefield.find(
            (c) => c.instanceId === atkId
          );
          if (!atkPerm || !canCreatureBlockAttacker(gameState, blk, atkPerm)) {
            continue;
          }
          opts.push({
            id: `block_${blk.instanceId}_${atkId}`,
            label: `Block ${atkPerm.card.name} with ${blk.card.name}`,
            badge: 'Block',
            tone: 'cyan',
            execute: () => {
              dispatch({
                type: 'ASSIGN_BLOCKER',
                blockerId: blk.instanceId,
                attackerId: atkId,
              });
              setSelectedBlockerId(null);
            },
          });
        }
      }
    }

    // 7. Phase / Priority Advancement Option
    if (!isWaitingForP2POpponent) {
      const isDefendingBlockStep =
        gameState.phase === 'combat_blockers' &&
        defendingPlayerId === bottomPlayer.id;
      opts.push({
        id: 'advance_phase_option',
        label: primaryPhaseButtonLabel,
        badge: isDefendingBlockStep ? 'Combat' : 'Step',
        tone: isDefendingBlockStep ? 'amber' : 'slate',
        execute: () =>
          dispatch(
            gameState.stack.length > 0
              ? { type: 'RESOLVE_TOP_STACK' }
              : isOpponentBeginningOfCombatYield
              ? { type: 'PASS_PRIORITY' }
              : { type: 'ADVANCE_PHASE' }
          ),
      });
    }

    return opts;
  })();

  const isBlockingPerm = (instanceId: string) =>
    Boolean(gameState.combat.blockingCreatureIds?.includes(instanceId)) ||
    Object.values(gameState.combat.blockers).some((arr) =>
      arr.includes(instanceId)
    );

  const getCombatBadgeText = (perm: CardInstance): string | undefined => {
    if (gameState.combat.attackers.includes(perm.instanceId)) {
      const bIds = gameState.combat.blockers[perm.instanceId] ?? [];
      const wasLockedBlocked = Boolean(
        gameState.combat.blockedAttackerIds?.includes(perm.instanceId)
      );
      return bIds.length > 0
        ? `ATK · ${bIds.length} BLK`
        : wasLockedBlocked
        ? 'ATK · BLOCKED'
        : 'ATK';
    }
    for (const [atkId, bIds] of Object.entries(gameState.combat.blockers)) {
      if (bIds.includes(perm.instanceId)) {
        const atkName =
          findCardAnywhere(gameState, atkId)?.card.card.name.split(/[ ,]/)[0] ??
          'ATK';
        return `BLK → ${atkName}`;
      }
    }
    if (gameState.combat.blockingCreatureIds?.includes(perm.instanceId)) {
      return 'BLK';
    }
    return undefined;
  };

  const formatStackTargetName = (tid: string): string => {
    if (tid === 'player_0') return gameState.players[0].name;
    if (tid === 'player_1') return gameState.players[1].name;
    const onStack = gameState.stack.find((s) => s.stackId === tid);
    if (onStack) return onStack.title;
    const found = findCardAnywhere(gameState, tid);
    if (found) return found.card.card.name;
    return 'missing target';
  };

  const handleDropOnPlayerBadge = (targetPlayerId: 0 | 1) => {
    if (!draggedCard || draggedCard.fromZone !== 'hand') {
      setDraggedCard(null);
      return;
    }
    const inst = draggedCard.instance;
    const check = canPlayCard(gameState, bottomPlayer.id, inst, 'hand');
    const targetKey = `player_${targetPlayerId}`;
    if (
      check.playable &&
      check.targetRequirements.length === 1 &&
      !check.modes?.length &&
      !check.hasX &&
      getValidTargets(
        gameState,
        bottomPlayer.id,
        check.targetRequirements[0]
      ).includes(targetKey)
    ) {
      dispatch({
        type: 'CAST_SPELL',
        playerId: bottomPlayer.id,
        instanceId: inst.instanceId,
        fromZone: 'hand',
        targetIds: [targetKey],
      });
    }
    setDraggedCard(null);
  };

  const handleDropOnPermanent = (perm: CardInstance) => {
    if (!draggedCard) return;

    if (draggedCard.fromZone === 'hand') {
      const inst = draggedCard.instance;
      const check = canPlayCard(gameState, bottomPlayer.id, inst, 'hand');
      if (
        check.playable &&
        check.targetRequirements.length === 1 &&
        !check.modes?.length &&
        !check.hasX &&
        getValidTargets(
          gameState,
          bottomPlayer.id,
          check.targetRequirements[0]
        ).includes(perm.instanceId)
      ) {
        dispatch({
          type: 'CAST_SPELL',
          playerId: bottomPlayer.id,
          instanceId: inst.instanceId,
          fromZone: 'hand',
          targetIds: [perm.instanceId],
        });
        setDraggedCard(null);
        return;
      }
      if (
        perm.controllerId === bottomPlayer.id &&
        check.targetRequirements.length === 0
      ) {
        initiateCardPlayOrOptions(bottomPlayer.id, inst, 'hand');
      }
      setDraggedCard(null);
      return;
    }

    if (
      draggedCard.fromZone === 'battlefield' &&
      draggedCard.instance.instanceId !== perm.instanceId
    ) {
      const src = draggedCard.instance;
      const defendingId: 0 | 1 = gameState.activePlayerId === 0 ? 1 : 0;
      if (
        gameState.phase === 'combat_blockers' &&
        !gameState.blockersDeclaredPaused &&
        src.controllerId === defendingId &&
        (src.card.types.includes('Creature') ||
          src.isFaceDown ||
          src.crewedUntilEndOfTurn) &&
        !src.tapped &&
        gameState.combat.attackers.includes(perm.instanceId)
      ) {
        dispatch({
          type: 'ASSIGN_BLOCKER',
          blockerId: src.instanceId,
          attackerId: perm.instanceId,
        });
        setDraggedCard(null);
        return;
      }

      if (
        src.controllerId === bottomPlayer.id &&
        src.card.subtypes?.includes('Equipment') &&
        perm.controllerId === bottomPlayer.id &&
        (perm.card.types.includes('Creature') ||
          perm.isFaceDown ||
          perm.crewedUntilEndOfTurn)
      ) {
        const equipAb = src.parsedAbilities.find(
          (a) =>
            a.kind === 'activated' &&
            a.effects.some((ef) => ef.type === 'ATTACH_TO_TARGET')
        );
        if (
          equipAb &&
          canActivatePermanentAbility(gameState, bottomPlayer.id, src, equipAb)
            .activatable
        ) {
          dispatch({
            type: 'ACTIVATE_ABILITY',
            playerId: bottomPlayer.id,
            instanceId: src.instanceId,
            abilityId: equipAb.id,
            targetIds: [perm.instanceId],
          });
        }
      }
    }
    setDraggedCard(null);
  };

  return (
    <main className="relative w-full max-w-full h-[100dvh] overflow-hidden bg-[#0e121a] text-slate-100 flex flex-col justify-between select-none">
      {/* Playmat Surface Backdrop */}
      <div className="absolute inset-0 z-0 pointer-events-none">
        {!playmatErr ? (
          <img
            src={playmatUrl}
            alt="Arena tabletop playmat"
            referrerPolicy="no-referrer"
            onError={() => setPlaymatErr(true)}
            className="w-full h-full object-cover opacity-50"
          />
        ) : (
          <div className="w-full h-full bg-[#131822]" />
        )}
        <div className="absolute inset-0 bg-[#0d1118]/60" />
      </div>

      {/* ================= TOP ZONE: OPPONENT HUD ================= */}
      <section
        aria-label="Opponent Zone"
        className={`relative z-20 shrink-0 flex flex-col border-b border-slate-800/80 bg-[#0b0f17]/90 px-2 sm:px-3.5 ${
          viewportMetrics.useCompactChrome ? 'py-1' : 'py-1.5'
        }`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                if (targeting && validTargetSet.has(`player_${topPlayer.id}`)) {
                  handleSelectTarget(`player_${topPlayer.id}`);
                }
              }}
              onDragOver={(e) => {
                if (draggedCard?.fromZone === 'hand') e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnPlayerBadge(topPlayer.id);
              }}
              aria-label={`${topPlayer.name} Life ${topPlayer.life}`}
              className={`${
                viewportMetrics.useCompactChrome
                  ? 'min-h-[32px] px-2 py-0.5'
                  : 'min-h-[38px] px-2.5 sm:px-3 py-1'
              } flex items-center gap-2 rounded-lg border transition-all min-w-0 ${
                targeting && validTargetSet.has(`player_${topPlayer.id}`)
                  ? 'bg-rose-950/90 border-rose-400 ring-2 ring-rose-400 cursor-pointer'
                  : gameState.activePlayerId === topPlayer.id
                  ? 'bg-[#1a2232] border-amber-500/70'
                  : 'bg-[#121722] border-slate-700'
              }`}
            >
              <div className="min-w-0 text-left flex items-baseline gap-1.5 sm:block">
                <div className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-400 truncate max-w-[96px] sm:max-w-[160px]">
                  {topPlayer.name}
                </div>
                <div
                  className={`font-mono font-bold leading-none text-slate-50 tabular-nums ${
                    viewportMetrics.useCompactChrome
                      ? 'text-base sm:text-lg'
                      : 'text-lg sm:text-xl'
                  }`}
                >
                  {topPlayer.life}{' '}
                  <span className="text-[9px] sm:text-[10px] font-normal text-slate-400">
                    HP
                  </span>
                </div>
              </div>
              {(topPlayer.counters?.poison ?? 0) > 0 && (
                <span
                  data-testid="top-player-poison-badge"
                  title="Poison counters (10+ loses the game per CR 704.5c)"
                  className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-500/70 font-mono text-[10px] font-bold text-emerald-300 tabular-nums whitespace-nowrap"
                >
                  ☠ {topPlayer.counters?.poison ?? 0}/10
                </span>
              )}
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <button
                type="button"
                aria-label={`Subtract 1 life from ${topPlayer.name}`}
                onClick={() =>
                  dispatch({
                    type: 'SANDBOX_ADJUST_LIFE',
                    playerId: topPlayer.id,
                    delta: -1,
                  })
                }
                className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200"
              >
                -1
              </button>
              <button
                type="button"
                aria-label={`Add 1 life to ${topPlayer.name}`}
                onClick={() =>
                  dispatch({
                    type: 'SANDBOX_ADJUST_LIFE',
                    playerId: topPlayer.id,
                    delta: 1,
                  })
                }
                className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200"
              >
                +1
              </button>
            </div>

            {/* Opponent Zone Counts */}
            <div className="flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs text-slate-300 font-mono">
              <span className="lg:hidden px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-800 tabular-nums whitespace-nowrap">
                Hand {topPlayer.hand.length}
              </span>
              <button
                type="button"
                onClick={() =>
                  setZoneModal({ playerId: topPlayer.id, zone: 'graveyard' })
                }
                className="min-h-[30px] px-2 py-0.5 rounded bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 tabular-nums whitespace-nowrap"
              >
                GY {topPlayer.graveyard.length}
              </button>
              <button
                type="button"
                onClick={() =>
                  setZoneModal({ playerId: topPlayer.id, zone: 'library' })
                }
                className="hidden sm:inline-flex items-center min-h-[30px] px-2 py-0.5 rounded bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 tabular-nums whitespace-nowrap"
              >
                Deck {topPlayer.library.length}
              </button>
              <button
                type="button"
                onClick={() =>
                  setZoneModal({ playerId: topPlayer.id, zone: 'exile' })
                }
                className="hidden md:inline-flex items-center min-h-[30px] px-2 py-0.5 rounded bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 tabular-nums whitespace-nowrap"
              >
                Exile {topPlayer.exile.length}
              </button>
            </div>
          </div>

          {/* Opponent Hand Display on Large Desktop */}
          <div
            data-testid="opponent-hand-bar"
            className="hidden lg:flex items-center gap-1.5 overflow-x-auto max-w-xl py-0.5"
          >
            {(() => {
              if (topPlayer.hand.length === 0) {
                return (
                  <span className="text-xs text-slate-500">Empty hand</span>
                );
              }
              if (gameState.openHands) {
                return topPlayer.hand.map((inst) => {
                  const isRevealed = Boolean(
                    inst.revealedToAll && !inst.isFaceDown
                  );
                  return (
                    <button
                      key={inst.instanceId}
                      type="button"
                      data-testid={
                        isRevealed
                          ? 'opponent-revealed-hand-card'
                          : 'opponent-open-hand-card'
                      }
                      aria-label={
                        isRevealed
                          ? `Opponent revealed hand card: ${inst.card.name}`
                          : `Opponent hand: ${inst.card.name}`
                      }
                      onClick={() =>
                        setInspected({ card: inst.card, instance: inst })
                      }
                      className={`shrink-0 px-2 py-0.5 rounded border text-[11px] whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                        isRevealed
                          ? 'bg-cyan-950/90 hover:bg-cyan-900/90 border-cyan-400/70 text-cyan-100 font-semibold shadow-sm'
                          : 'bg-slate-800/90 hover:bg-slate-700 border-slate-600 text-slate-100'
                      }`}
                    >
                      {isRevealed && (
                        <span
                          className="text-[10px] text-cyan-300"
                          aria-hidden="true"
                        >
                          ◉
                        </span>
                      )}
                      <span>{inst.card.name}</span>
                    </button>
                  );
                });
              }

              const revealedCards = topPlayer.hand.filter(
                (inst) => inst.revealedToAll && !inst.isFaceDown
              );
              const hiddenCards = topPlayer.hand.filter(
                (inst) => !(inst.revealedToAll && !inst.isFaceDown)
              );

              return (
                <>
                  {revealedCards.map((inst) => (
                    <button
                      key={inst.instanceId}
                      type="button"
                      data-testid="opponent-revealed-hand-card"
                      aria-label={`Opponent revealed hand card: ${inst.card.name}`}
                      onClick={() =>
                        setInspected({ card: inst.card, instance: inst })
                      }
                      className="shrink-0 px-2 py-0.5 rounded border text-[11px] whitespace-nowrap inline-flex items-center gap-1.5 transition-colors bg-cyan-950/90 hover:bg-cyan-900/90 border-cyan-400/70 text-cyan-100 font-semibold shadow-sm"
                    >
                      <span
                        className="text-[10px] text-cyan-300"
                        aria-hidden="true"
                      >
                        ◉
                      </span>
                      <span>{inst.card.name}</span>
                    </button>
                  ))}
                  {revealedCards.length > 0 && hiddenCards.length > 3 ? (
                    <span
                      data-testid="opponent-hidden-hand-stack"
                      className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700/80 text-[10px] font-mono text-slate-300 whitespace-nowrap"
                      title={`${hiddenCards.length} hidden cards in opponent's hand`}
                    >
                      <CardBackView compact />
                      <span>×{hiddenCards.length} hidden</span>
                    </span>
                  ) : (
                    hiddenCards.map((inst) => (
                      <CardBackView key={inst.instanceId} compact />
                    ))
                  )}
                </>
              );
            })()}
          </div>

          {/* Top-Right Compact SVG Utility Controls */}
          <div className="flex items-center gap-1 shrink-0">
            {(() => {
              const revealEventCount = gameState.revealHistory?.length ?? 0;
              const liveKnownHandCount = gameState.players.reduce(
                (acc, p) =>
                  acc +
                  p.hand.filter((c) => c.revealedToAll && !c.isFaceDown).length +
                  (p.library[0]?.revealedToAll && !p.library[0]?.isFaceDown ? 1 : 0),
                0
              );
              const hasReveals = revealEventCount > 0 || liveKnownHandCount > 0;
              return (
                <button
                  type="button"
                  data-testid="hud-revealed-btn"
                  aria-label={`View revealed cards (${revealEventCount} events, ${liveKnownHandCount} currently known)`}
                  title="Inspect Revealed Cards (shared between both players)"
                  onClick={() => setRevealedModalOpen(true)}
                  className={`min-h-[32px] px-2 sm:px-2.5 py-0.5 rounded-md border text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    hasReveals
                      ? 'bg-cyan-950/85 hover:bg-cyan-900/85 border-cyan-400/65 text-cyan-100'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  <svg
                    className="w-3.5 h-3.5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  <span className="hidden sm:inline">Revealed</span>
                  <span className="font-mono text-[10px] px-1 rounded bg-black/30 tabular-nums">
                    {liveKnownHandCount > 0 ? liveKnownHandCount : revealEventCount}
                  </span>
                </button>
              );
            })()}
            {matchSeries?.format === 'bo3' && (
              <span
                data-testid="hud-bo3-score"
                title={`Best of 3 Match · Game ${matchSeries.gameNumber} · ${gameState.players[0].name} ${matchSeries.wins[0]} – ${matchSeries.wins[1]} ${gameState.players[1].name}`}
                className="min-h-[30px] px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/45 font-mono text-[10px] sm:text-[11px] font-bold text-amber-200 inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
              >
                <span>Bo3</span>
                <span className="text-amber-400/70">·</span>
                <span>G{matchSeries.gameNumber}</span>
                <span className="text-amber-400/70">·</span>
                <span>
                  {matchSeries.wins[controlledSeatId]}–
                  {matchSeries.wins[controlledSeatId === 0 ? 1 : 0]}
                </span>
              </span>
            )}
            {gameState.mode === 'p2p_multiplayer' && (
              <span
                data-testid="p2p-live-badge"
                className={`min-h-[30px] px-2 py-0.5 rounded-md border text-[10px] sm:text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
                  p2pStatus === 'connected'
                    ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-200'
                    : 'bg-rose-950/70 border-rose-500/50 text-rose-200'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    p2pStatus === 'connected'
                      ? 'bg-emerald-400'
                      : 'bg-rose-400'
                  }`}
                />
                {p2pStatus === 'connected'
                  ? `P2P · ${p2pRole === 'host' ? 'Host' : 'Guest'}`
                  : 'P2P Offline'}
              </span>
            )}
            {gameState.mode === 'tabletop_2p' && (
              <button
                type="button"
                onClick={() =>
                  setActiveSeatView((prev) => (prev === 0 ? 1 : 0))
                }
                className="min-h-[32px] px-2 sm:px-2.5 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 text-[11px] sm:text-xs font-semibold whitespace-nowrap"
              >
                Swap Seat
              </button>
            )}
            {gameState.mode !== 'p2p_multiplayer' && (
              <button
                type="button"
                tabIndex={-1}
                disabled={undoCount === 0}
                aria-label="Undo last action (Ctrl+Z)"
                title={`Undo take-back (${undoCount})`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  handleUndo();
                }}
                className={`${
                  viewportMetrics.useCompactChrome ? 'w-8 h-8' : 'w-9 h-9'
                } rounded-md bg-slate-900 hover:bg-slate-800 disabled:opacity-35 border border-slate-700 flex items-center justify-center text-amber-300`}
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" aria-hidden="true">
                  <path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z" />
                </svg>
              </button>
            )}
            <button
              type="button"
              tabIndex={-1}
              aria-label={muted ? 'Unmute audio (M)' : 'Mute audio (M)'}
              onClick={(e) => {
                e.currentTarget.blur();
                setMuted(sfx.toggleMute());
              }}
              className={`${
                viewportMetrics.useCompactChrome ? 'w-8 h-8' : 'w-9 h-9'
              } rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200`}
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" aria-hidden="true">
                {muted ? (
                  <path d="M16.5 12l4.5 4.5-1.5 1.5L15 13.5l-4.5 4.5H7v-6H3v-4h4V4l4.5 4.5L16 4l1.5 1.5L13 10l3.5 2z" />
                ) : (
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                )}
              </svg>
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Restart match (R)"
              onClick={(e) => {
                e.currentTarget.blur();
                startNewMatch(false);
              }}
              className={`${
                viewportMetrics.useCompactChrome ? 'w-8 h-8' : 'w-9 h-9'
              } rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200`}
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" aria-hidden="true">
                <path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" />
              </svg>
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Pause match (P)"
              onClick={(e) => {
                e.currentTarget.blur();
                setScreen('paused');
              }}
              className={`${
                viewportMetrics.useCompactChrome ? 'w-8 h-8' : 'w-9 h-9'
              } rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200`}
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" aria-hidden="true">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
              </svg>
            </button>
          </div>
        </div>
      </section>

      {/* ================= UNIFIED SCROLLABLE, PANNABLE & ZOOMABLE BATTLEFIELD ================= */}
      <BattlefieldViewport
        gameState={gameState}
        topPlayer={topPlayer}
        bottomPlayer={bottomPlayer}
        topLands={topLands}
        topCreatures={topCreatures}
        topSupport={topSupport}
        bottomLands={bottomLands}
        bottomCreatures={bottomCreatures}
        bottomSupport={bottomSupport}
        playableFlashbackCount={playableFlashbackCount}
        cardDensity={viewportMetrics.cardDensity}
        defaultZoom={viewportMetrics.defaultBoardZoom}
        validTargetSet={validTargetSet}
        validBlockableAttackerSet={validBlockableAttackerSet}
        selectedBlockerId={selectedBlockerId}
        attachmentsByHostId={attachmentsByHostId}
        draggedCard={draggedCard}
        targetingActive={Boolean(targeting)}
        hasOpponentValidTarget={hasOpponentValidTarget}
        isBlockingPerm={isBlockingPerm}
        getCombatBadgeText={getCombatBadgeText}
        onCardClick={handleBattlefieldCardClick}
        onCardInspect={(perm) =>
          setInspected({ card: perm.card, instance: perm })
        }
        onInspectAttachment={(att) =>
          setInspected({ card: att.card, instance: att })
        }
        onDragStartBattlefieldCard={(perm) =>
          setDraggedCard({ instance: perm, fromZone: 'battlefield' })
        }
        onDragEndCard={() => setDraggedCard(null)}
        onDropOnPermanent={handleDropOnPermanent}
        onDropHandCardOnPlayerField={(inst) => {
          initiateCardPlayOrOptions(bottomPlayer.id, inst, 'hand');
          setDraggedCard(null);
        }}
        onOpenZoneModal={(playerId, zone) => setZoneModal({ playerId, zone })}
        onDropCardToZone={(inst, toZone) => {
          dispatch({
            type: 'SANDBOX_MOVE_CARD',
            instanceId: inst.instanceId,
            toZone,
          });
          setDraggedCard(null);
        }}
      />

      {/* ================= PHASE, STACK & PRIORITY COMMAND STRIP ================= */}
      <div
        data-testid="phase-command-bar"
        className={`relative z-20 shrink-0 border-t border-slate-800/90 bg-[#0b0f18]/96 px-2 sm:px-3.5 ${
          viewportMetrics.useCompactChrome ? 'py-1' : 'py-1.5'
        } flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 shadow-lg`}
      >
        {/* Turn & Phase Steps */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
          <span className="font-mono text-[11px] sm:text-xs font-bold text-amber-300 tabular-nums truncate max-w-[120px] sm:max-w-none">
            T{gameState.turnNumber} ·{' '}
            {gameState.players[gameState.activePlayerId].name}
          </span>

          {gameState.phase === 'mulligan' ? (
            <span className="text-[11px] sm:text-xs text-cyan-300 font-medium whitespace-nowrap">
              Mulligan
            </span>
          ) : (
            <>
              {/* Mobile Active Phase + Priority Stops Disclosure */}
              <div className="md:hidden relative flex items-center gap-1">
                <span className="px-2 py-0.5 rounded bg-amber-500 text-slate-950 text-[11px] font-bold whitespace-nowrap">
                  {PHASE_LABELS[gameState.phase]}
                </span>
                <button
                  type="button"
                  data-testid="mobile-phase-stops-btn"
                  aria-expanded={mobilePhaseStopsOpen}
                  onClick={() => setMobilePhaseStopsOpen((v) => !v)}
                  className={`min-h-[26px] px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap ${
                    (gameState.stopPhases?.length ?? 0) > 0
                      ? 'bg-cyan-950/90 border-cyan-400/70 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300'
                  }`}
                >
                  Stops
                  {(gameState.stopPhases?.length ?? 0) > 0
                    ? ` (${gameState.stopPhases?.length ?? 0})`
                    : ''}
                </button>
                {mobilePhaseStopsOpen && (
                  <div
                    role="dialog"
                    aria-label="Phase Priority Stops"
                    className="absolute bottom-full left-0 mb-1.5 z-40 w-[230px] rounded-xl bg-[#0e1420] border border-slate-700 p-2 shadow-2xl"
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
                        Priority Stops
                      </span>
                      <button
                        type="button"
                        onClick={() => setMobilePhaseStopsOpen(false)}
                        className="text-[10px] text-slate-400 hover:text-slate-200 px-1"
                      >
                        Done
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {PHASE_STEPS.map((st) => {
                        const hasStop = Boolean(
                          gameState.stopPhases?.includes(st.key)
                        );
                        return (
                          <button
                            key={st.key}
                            type="button"
                            aria-pressed={hasStop}
                            onClick={() =>
                              dispatch(
                                { type: 'TOGGLE_PHASE_STOP', phase: st.key },
                                { recordUndo: false }
                              )
                            }
                            className={`px-2 py-1 rounded text-[11px] font-medium text-left flex items-center gap-1.5 ${
                              hasStop
                                ? 'bg-cyan-950 border border-cyan-400/70 text-cyan-200'
                                : 'bg-slate-900 border border-slate-800 text-slate-400'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                hasStop ? 'bg-cyan-400' : 'bg-slate-600'
                              }`}
                              aria-hidden="true"
                            />
                            <span>{st.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <span className="text-[10px] sm:text-[11px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                L {gameState.players[gameState.activePlayerId].landsPlayedThisTurn}/
                {gameState.players[gameState.activePlayerId].maxLandsPerTurn}
              </span>

              {/* Desktop Interactive Phase Track (Click any step to toggle a Priority Stop) */}
              <div className="hidden md:flex items-center gap-0.5">
                {PHASE_STEPS.map((st) => {
                  const isCurrent = gameState.phase === st.key;
                  const hasStop = Boolean(gameState.stopPhases?.includes(st.key));
                  return (
                    <button
                      key={st.key}
                      type="button"
                      data-testid={`phase-stop-${st.key}`}
                      aria-pressed={hasStop}
                      title={
                        hasStop
                          ? `${st.label}: Priority Stop ON (click to clear)`
                          : `${st.label}: Click to set Priority Stop`
                      }
                      onClick={() =>
                        dispatch(
                          { type: 'TOGGLE_PHASE_STOP', phase: st.key },
                          { recordUndo: false }
                        )
                      }
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition-colors ${
                        isCurrent
                          ? 'bg-amber-500 text-slate-950 font-bold'
                          : hasStop
                          ? 'bg-cyan-950/90 border border-cyan-400/70 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
                      }`}
                    >
                      {hasStop && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isCurrent ? 'bg-slate-950' : 'bg-cyan-400'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <span>{st.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {diceBanner && (
            <span className="px-2 py-0.5 rounded bg-amber-950 border border-amber-500/70 font-mono text-[11px] font-bold text-amber-200 tabular-nums whitespace-nowrap">
              🎲 {diceBanner}
            </span>
          )}
        </div>

        {/* Targeting Banner or Blocker Prompt or Stack / Priority Items */}
        {targeting && currentRequirement ? (
          <div
            data-testid="targeting-banner"
            className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-rose-950/90 border border-rose-500/70 text-[11px] sm:text-xs text-rose-100 w-full sm:w-auto justify-between flex-wrap"
          >
            <span className="truncate">
              <strong>{targeting.instance.card.name}</strong>
              {targeting.requirements.length > 1 && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 font-mono text-[10px] text-amber-200">
                  Target {targeting.stepIndex + 1}/{targeting.requirements.length}
                  {targeting.requirements.length - targeting.stepIndex - 1 > 0
                    ? ` · ${targeting.requirements.length - targeting.stepIndex - 1} left`
                    : ' · Final'}
                </span>
              )}
              {': '}
              {currentRequirement.label}
              {currentRequirement.modeLabel && (
                <span className="ml-1.5 text-rose-200/80 hidden sm:inline">
                  ({currentRequirement.modeLabel.slice(0, 44)}
                  {currentRequirement.modeLabel.length > 44 ? '…' : ''})
                </span>
              )}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {currentRequirement.maxTargets !== undefined &&
                currentRequirement.criteria.zone !== 'graveyard' && (
                  <button
                    type="button"
                    onClick={() =>
                      finalizeOrAdvanceTargeting(
                        targeting,
                        targeting.currentStepPicks ?? []
                      )
                    }
                    className="min-h-[28px] px-2.5 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold"
                  >
                    Confirm ({(targeting.currentStepPicks ?? []).length})
                  </button>
                )}
              {currentRequirement.optional &&
                currentRequirement.maxTargets === undefined && (
                  <button
                    type="button"
                    onClick={() => finalizeOrAdvanceTargeting(targeting, [])}
                    className="min-h-[28px] px-2.5 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold"
                  >
                    Skip
                  </button>
                )}
              <button
                type="button"
                onClick={() => setTargeting(null)}
                className="min-h-[28px] px-2.5 py-0.5 rounded bg-rose-800 hover:bg-rose-700 text-white font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : selectedBlockerId ? (
          <div className="flex items-center gap-2 px-2.5 py-0.5 rounded-lg bg-sky-950/90 border border-sky-500/70 text-[11px] sm:text-xs text-sky-100 w-full sm:w-auto justify-between">
            <span>Tap an attacker above to block</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {isBlockingPerm(selectedBlockerId) && (
                <button
                  type="button"
                  onClick={() => {
                    dispatch({
                      type: 'ASSIGN_BLOCKER',
                      blockerId: selectedBlockerId,
                      attackerId: null,
                    });
                    setSelectedBlockerId(null);
                  }}
                  className="min-h-[28px] px-2.5 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold"
                >
                  Clear Block
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedBlockerId(null)}
                className="min-h-[28px] px-2.5 py-0.5 rounded bg-sky-800 hover:bg-sky-700 text-white font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : gameState.stack.length > 0 ? (
          <div
            data-testid="active-stack-chain"
            className="flex items-center gap-1.5 flex-wrap"
          >
            <span className="text-[11px] font-mono font-bold text-cyan-300 whitespace-nowrap">
              {gameState.stack[gameState.stack.length - 1].controllerId !==
              bottomPlayer.id
                ? `CHAIN (${gameState.stack.length}) · RESPOND OR RESOLVE:`
                : `CHAIN (${gameState.stack.length}) · LIFO:`}
            </span>
            {[...gameState.stack]
              .slice(-3)
              .reverse()
              .map((item, revIdx) => {
                const isTopOfChain = revIdx === 0;
                const targetLabel =
                  item.targetIds.length > 0
                    ? ` → ${item.targetIds.map(formatStackTargetName).join(', ')}`
                    : '';
                return (
                  <button
                    key={item.stackId}
                    type="button"
                    onClick={() => {
                      if (targeting && validTargetSet.has(item.stackId)) {
                        handleSelectTarget(item.stackId);
                      } else {
                        setInspected({
                          card: item.card,
                          instance: item.spellInstance,
                        });
                      }
                    }}
                    className={`min-h-[30px] px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap flex items-center gap-1 ${
                      validTargetSet.has(item.stackId)
                        ? 'bg-rose-900 border-rose-400 text-white'
                        : isTopOfChain
                        ? 'bg-cyan-950/95 border-cyan-400 text-cyan-50'
                        : 'bg-slate-800/90 border-slate-600 text-slate-200'
                    }`}
                  >
                    {isTopOfChain && (
                      <span className="px-1 rounded bg-cyan-400 text-slate-950 font-mono text-[9px] font-bold uppercase">
                        Next
                      </span>
                    )}
                    <span>
                      {item.title}
                      {targetLabel}
                    </span>
                  </button>
                );
              })}
            {gameState.stack.length > 1 && (
              <button
                type="button"
                onClick={() => dispatch({ type: 'RESOLVE_TOP_STACK' })}
                className="min-h-[30px] px-2.5 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] whitespace-nowrap"
              >
                Resolve Top
              </button>
            )}
            <button
              type="button"
              onClick={() => dispatch({ type: 'RESOLVE_ALL_STACK' })}
              className="min-h-[30px] px-2.5 py-0.5 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-[11px] whitespace-nowrap"
            >
              Resolve All
            </button>
          </div>
        ) : gameState.blockersDeclaredPaused ? (
          <span
            data-testid="post-blocker-priority-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            Blockers declared — cast instants/abilities or Resolve Damage
          </span>
        ) : isOpponentBeginningOfCombatYield ? (
          <span
            data-testid="begin-combat-priority-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            Beginning of Combat — cast instants before attackers are declared
          </span>
        ) : gameState.phase === 'combat_attackers' &&
          gameState.attackersDeclaredPaused ? (
          <span
            data-testid="post-attacker-priority-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            Attackers declared — cast instants/abilities before Declare Blockers
          </span>
        ) : gameState.phase === 'combat_blockers' &&
          defendingPlayerId === bottomPlayer.id ? (
          <span
            data-testid="declare-blockers-banner"
            className="px-2 py-0.5 rounded-md bg-sky-950/90 border border-sky-400/60 text-[11px] text-sky-100 font-medium"
          >
            Declare Blockers ({gameState.combat.attackers.length} attacking):{' '}
            {gameState.combat.attackers.length === 1
              ? 'Click your creature to block, cast instants, or confirm'
              : 'Click your creature then an attacker, cast instants, or confirm'}
          </span>
        ) : gameState.phase === 'combat_damage' ? (
          <span
            data-testid="post-combat-damage-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            {gameState.combat.damageStepStage === 'first_strike_done'
              ? 'First Strike damage dealt — cast instants before Normal Damage'
              : 'Combat damage dealt — cast instants/abilities before Main 2'}
          </span>
        ) : gameState.phase === 'end' ? (
          <span
            data-testid="end-step-priority-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            {gameState.activePlayerId !== bottomPlayer.id
              ? "Opponent's End Step — cast instants/abilities before your turn"
              : 'End Step — cast instants/abilities before turn ends'}
          </span>
        ) : gameState.phase === 'upkeep' || gameState.phase === 'draw' ? (
          <span
            data-testid="step-priority-banner"
            className="px-2 py-0.5 rounded-md bg-cyan-950/90 border border-cyan-500/60 text-[11px] text-cyan-200 font-medium"
          >
            {PHASE_LABELS[gameState.phase]} Step Priority — cast instants/abilities or continue
          </span>
        ) : gameState.log[0] &&
          /\bcounters\b|\bfizzles\b/i.test(gameState.log[0].message) ? (
          <span
            data-testid="stack-resolution-notice"
            className="px-2 py-0.5 rounded-md bg-rose-950/90 border border-rose-500/60 text-[11px] text-rose-100 font-medium truncate max-w-[340px]"
          >
            {gameState.log[0].message}
          </span>
        ) : null}

        {/* Primary Phase / Mulligan / Combat Controls */}
        <div className="flex items-center gap-1.5 ml-auto">
          {gameState.phase === 'mulligan' ? (
            !bottomPlayer.hasKeptHand ? (
              <>
                {gameState.mode !== 'p2p_multiplayer' && (
                  <button
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: 'SANDBOX_MULLIGAN_FREE',
                        playerId: bottomPlayer.id,
                      })
                    }
                    className={`${
                      viewportMetrics.useCompactChrome
                        ? 'min-h-[32px] px-2 py-1'
                        : 'min-h-[36px] px-2.5 py-1'
                    } rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-cyan-300 whitespace-nowrap`}
                  >
                    Free 7
                  </button>
                )}
                <button
                  type="button"
                  disabled={bottomPlayer.mulliganCount >= 6}
                  onClick={() =>
                    dispatch({ type: 'MULLIGAN', playerId: bottomPlayer.id })
                  }
                  className={`${
                    viewportMetrics.useCompactChrome
                      ? 'min-h-[32px] px-2.5 py-1'
                      : 'min-h-[36px] px-3 py-1'
                  } rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-600 text-xs font-semibold text-slate-200 whitespace-nowrap`}
                >
                  Mulligan ({Math.max(1, 6 - bottomPlayer.mulliganCount)})
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatch({ type: 'KEEP_HAND', playerId: bottomPlayer.id })
                  }
                  className={`${
                    viewportMetrics.useCompactChrome
                      ? 'min-h-[32px] px-3 py-1'
                      : 'min-h-[36px] px-4 py-1'
                  } rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap`}
                >
                  {bottomPlayer.mulliganCount > 0
                    ? `Keep (${Math.max(1, 7 - bottomPlayer.mulliganCount)})`
                    : 'Keep Hand'}
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-400">
                Waiting for opponent...
              </span>
            )
          ) : (
            <>
              {gameState.phase === 'combat_attackers' &&
                !gameState.attackersDeclaredPaused &&
                gameState.activePlayerId === bottomPlayer.id && (
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'ATTACK_ALL' })}
                    className={`${
                      viewportMetrics.useCompactChrome
                        ? 'min-h-[32px] px-2.5 py-1'
                        : 'min-h-[36px] px-3 py-1'
                    } rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-amber-200 whitespace-nowrap`}
                  >
                    Attack All
                  </button>
                )}
              <button
                type="button"
                disabled={isWaitingForP2POpponent}
                onClick={() =>
                  dispatch(
                    gameState.stack.length > 0
                      ? { type: 'RESOLVE_TOP_STACK' }
                      : isOpponentBeginningOfCombatYield
                      ? { type: 'PASS_PRIORITY' }
                      : { type: 'ADVANCE_PHASE' }
                  )
                }
                className={`${
                  viewportMetrics.useCompactChrome
                    ? 'min-h-[32px] px-3 py-1'
                    : 'min-h-[36px] px-3.5 sm:px-4 py-1'
                } rounded-lg font-bold text-xs shadow transition-colors whitespace-nowrap ${
                  isWaitingForP2POpponent
                    ? 'bg-slate-800/90 border border-slate-700 text-slate-400 cursor-not-allowed'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {primaryPhaseButtonLabel}
              </button>
            </>
          )}
        </div>
      </div>


      {/* ================= BOTTOM PERIMETER DOCK: PLAYER HUD, MANA, COLLAPSIBLE HAND & ENGINE ================= */}
      <section
        aria-label="Player Dock and Hand"
        className={`relative z-20 shrink-0 border-t border-slate-800 bg-[#0b0f17]/96 px-2 sm:px-3.5 ${
          viewportMetrics.useCompactChrome ? 'py-1 gap-1' : 'py-1.5 gap-1.5'
        } flex flex-col`}
      >
        {/* Unified Adaptive HUD + Mana Pool Row (Single compact bar on wide/landscape screens, 2 tidy non-wrapping rows on narrow portrait) */}
        <div
          className={`flex items-center justify-between gap-1.5 sm:gap-2 min-w-0 ${
            viewportMetrics.useCompactChrome
              ? 'flex-nowrap overflow-x-auto'
              : 'flex-wrap'
          }`}
        >
          {/* Player Vitality, Life Adjusters & Zone Controls */}
          <div
            className={`flex items-center gap-1 sm:gap-1.5 min-w-0 ${
              viewportMetrics.useCompactChrome
                ? 'flex-nowrap shrink-0'
                : 'flex-nowrap overflow-x-auto max-w-full'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (targeting && validTargetSet.has(`player_${bottomPlayer.id}`)) {
                  handleSelectTarget(`player_${bottomPlayer.id}`);
                }
              }}
              onDragOver={(e) => {
                if (draggedCard?.fromZone === 'hand') e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnPlayerBadge(bottomPlayer.id);
              }}
              aria-label={`${bottomPlayer.name} Life ${bottomPlayer.life}`}
              className={`${
                viewportMetrics.useCompactChrome
                  ? 'min-h-[30px] px-2 py-0.5'
                  : 'min-h-[34px] px-2 sm:px-2.5 py-0.5'
              } flex items-center gap-1.5 rounded-lg border transition-all shrink-0 ${
                targeting && validTargetSet.has(`player_${bottomPlayer.id}`)
                  ? 'bg-rose-950 border-rose-400 ring-2 ring-rose-400'
                  : gameState.activePlayerId === bottomPlayer.id
                  ? 'bg-[#1a2232] border-amber-500/70'
                  : 'bg-[#121722] border-slate-700'
              }`}
            >
              <span className="hidden sm:inline text-[11px] font-semibold text-slate-300 truncate max-w-[110px]">
                {bottomPlayer.name}
              </span>
              <span className="font-mono text-base sm:text-lg font-bold text-emerald-300 tabular-nums leading-none">
                {bottomPlayer.life}
              </span>
              <span className="text-[9px] text-slate-400">HP</span>
              {(bottomPlayer.counters?.poison ?? 0) > 0 && (
                <span
                  data-testid="bottom-player-poison-badge"
                  title="Poison counters (10+ loses the game per CR 704.5c)"
                  className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-500/70 font-mono text-[10px] font-bold text-emerald-300 tabular-nums whitespace-nowrap"
                >
                  ☠ {bottomPlayer.counters?.poison ?? 0}/10
                </span>
              )}
            </button>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                aria-label="Lose 1 life"
                onClick={() =>
                  dispatch({
                    type: 'SANDBOX_ADJUST_LIFE',
                    playerId: bottomPlayer.id,
                    delta: -1,
                  })
                }
                className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-200"
              >
                -1
              </button>
              <button
                type="button"
                aria-label="Gain 1 life"
                onClick={() =>
                  dispatch({
                    type: 'SANDBOX_ADJUST_LIFE',
                    playerId: bottomPlayer.id,
                    delta: 1,
                  })
                }
                className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-200"
              >
                +1
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                setZoneModal({ playerId: bottomPlayer.id, zone: 'library' })
              }
              className="min-h-[30px] px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 font-mono text-[11px] text-slate-200 tabular-nums whitespace-nowrap shrink-0"
            >
              Deck {bottomPlayer.library.length}
            </button>
            <button
              type="button"
              onClick={() =>
                setZoneModal({ playerId: bottomPlayer.id, zone: 'graveyard' })
              }
              onDragOver={(e) => {
                if (draggedCard) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (draggedCard) {
                  dispatch({
                    type: 'SANDBOX_MOVE_CARD',
                    instanceId: draggedCard.instance.instanceId,
                    toZone: 'graveyard',
                  });
                  setDraggedCard(null);
                }
              }}
              className={`min-h-[30px] px-2 py-0.5 rounded-md border font-mono text-[11px] tabular-nums whitespace-nowrap shrink-0 ${
                playableFlashbackCount > 0
                  ? 'bg-cyan-950 border-cyan-400 text-cyan-200 font-bold'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
            >
              GY {bottomPlayer.graveyard.length}
            </button>
            <button
              type="button"
              data-testid="dock-exile-btn"
              onClick={() =>
                setZoneModal({ playerId: bottomPlayer.id, zone: 'exile' })
              }
              onDragOver={(e) => {
                if (draggedCard) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (draggedCard) {
                  dispatch({
                    type: 'SANDBOX_MOVE_CARD',
                    instanceId: draggedCard.instance.instanceId,
                    toZone: 'exile',
                  });
                  setDraggedCard(null);
                }
              }}
              className={`inline-flex items-center min-h-[30px] px-2 py-0.5 rounded-md border font-mono text-[11px] tabular-nums whitespace-nowrap shrink-0 transition-colors ${
                bottomPlayer.exile.length > 0
                  ? 'bg-cyan-950/75 hover:bg-cyan-900/80 border-cyan-500/60 text-cyan-200'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
            >
              Exile {bottomPlayer.exile.length}
            </button>
            {bottomPlayer.sideboard.length > 0 && (
              <button
                type="button"
                data-testid="dock-sideboard-btn"
                onClick={() =>
                  setZoneModal({ playerId: bottomPlayer.id, zone: 'sideboard' })
                }
                className="inline-flex items-center min-h-[30px] px-2 py-0.5 rounded-md bg-cyan-950/70 hover:bg-cyan-900/70 border border-cyan-600/60 font-mono text-[11px] text-cyan-200 tabular-nums whitespace-nowrap shrink-0"
              >
                SB {bottomPlayer.sideboard.length}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowLogDrawer((v) => !v)}
              className="hidden sm:inline-flex items-center min-h-[30px] px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 font-medium text-[11px] text-slate-300 whitespace-nowrap shrink-0"
            >
              {showLogDrawer ? 'Hide Log' : 'Log'}
            </button>
            <button
              type="button"
              onClick={() => setMobileToolsOpen(true)}
              className="min-h-[30px] px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 font-semibold text-[11px] text-amber-300 whitespace-nowrap shrink-0"
            >
              Tools
            </button>
            <button
              type="button"
              data-testid="toggle-hand-btn"
              aria-expanded={!handCollapsed}
              title="Toggle hand tray to expand battlefield view (H)"
              onClick={() => setHandCollapsed((v) => !v)}
              className={`min-h-[30px] px-2 py-0.5 rounded-md border text-[11px] font-semibold tabular-nums whitespace-nowrap shrink-0 transition-colors ${
                handCollapsed
                  ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/70 text-amber-200'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
            >
              {handCollapsed
                ? `Show Hand (${bottomPlayer.hand.length})`
                : `Hide Hand (${bottomPlayer.hand.length})`}
            </button>
          </div>

          {/* Always-Visible Turn Unspent Mana Pool Bar (Inline on Wide/Landscape Viewports) */}
          <div
            data-testid="mana-pool-bar"
            aria-label="Turn Unspent Mana Pool"
            className={`flex items-center justify-between sm:justify-end gap-1.5 px-2 py-1 rounded-lg border transition-colors overflow-x-auto max-w-full ${
              viewportMetrics.useCompactChrome ? 'shrink-0' : ''
            } ${
              unspentManaTotal > 0
                ? 'bg-amber-950/35 border-amber-400/60 shadow-inner'
                : 'bg-[#090d15]/90 border-slate-800/90'
            }`}
          >
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 whitespace-nowrap">
                Mana
              </span>
              <span
                data-testid="unspent-mana-count"
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums whitespace-nowrap ${
                  unspentManaTotal > 0
                    ? 'bg-amber-400 text-slate-950 font-bold'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {unspentManaTotal} Unspent
              </span>

              {unspentManaTotal > 0 && (
                <div
                  data-testid="unspent-mana-orbs"
                  className="flex items-center gap-0.5"
                >
                  {unspentManaOrbs.map((orb) => (
                    <span
                      key={orb.key}
                      title={`Unspent {${orb.color}} in mana pool`}
                      className="inline-flex items-center justify-center p-0.5 rounded-full bg-slate-950/90 border border-amber-400/70 shadow-sm"
                    >
                      <ManaSymbol symbol={orb.color} size="xs" />
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {MANA_COLORS.map((c) => {
                const amt = bottomPlayer.manaPool[c] ?? 0;
                return (
                  <button
                    key={c}
                    type="button"
                    data-testid={`mana-pool-${c}`}
                    title={`Unspent {${c}}: ${amt} (Click to add +1 {${c}})`}
                    onClick={() =>
                      dispatch({
                        type: 'SANDBOX_ADJUST_MANA',
                        playerId: bottomPlayer.id,
                        color: c,
                        delta: 1,
                      })
                    }
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap ${
                      amt > 0
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-bold'
                        : 'bg-slate-900/80 hover:bg-slate-800 border-slate-800 text-slate-400'
                    }`}
                  >
                    <ManaSymbol symbol={c} size="xs" />
                    <span>{amt}</span>
                  </button>
                );
              })}

              {untappedManaSources.length > 0 && (
                <button
                  type="button"
                  data-testid="tap-all-lands-btn"
                  onClick={() => {
                    for (const { perm, manaAb } of untappedManaSources) {
                      dispatch({
                        type: 'ACTIVATE_ABILITY',
                        playerId: bottomPlayer.id,
                        instanceId: perm.instanceId,
                        abilityId: manaAb.id,
                      });
                    }
                  }}
                  className="min-h-[26px] px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-[11px] font-semibold text-emerald-200 whitespace-nowrap"
                >
                  Tap All (+{untappedManaSources.length})
                </button>
              )}

              {unspentManaTotal > 0 && (
                <button
                  type="button"
                  data-testid="clear-mana-pool-btn"
                  onClick={() => {
                    for (const c of MANA_COLORS) {
                      const amt = bottomPlayer.manaPool[c] ?? 0;
                      if (amt > 0) {
                        dispatch({
                          type: 'SANDBOX_ADJUST_MANA',
                          playerId: bottomPlayer.id,
                          color: c,
                          delta: -amt,
                        });
                      }
                    }
                  }}
                  className="min-h-[26px] px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300 whitespace-nowrap"
                >
                  Empty
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Player Interactive Hand (Horizontally Scrollable without Left-Edge Clipping) */}
        {!handCollapsed && (
          <div className="relative flex items-center min-w-0">
            {handScrollState.canLeft && (
              <button
                type="button"
                aria-label="Scroll hand left"
                onClick={() => {
                  handScrollRef.current?.scrollBy({
                    left: -260,
                    behavior: 'smooth',
                  });
                }}
                className="absolute left-0.5 z-30 h-10 w-7 rounded-lg bg-slate-900/95 hover:bg-slate-800 border border-amber-400/60 text-amber-300 font-bold text-base shadow-lg flex items-center justify-center"
              >
                ‹
              </button>
            )}

            <div
              ref={handScrollRef}
              data-testid="player-hand-scroll"
              onScroll={updateHandScrollState}
              onWheel={(e) => {
                const el = handScrollRef.current;
                if (!el) return;
                if (
                  el.scrollWidth > el.clientWidth &&
                  Math.abs(e.deltaY) > Math.abs(e.deltaX)
                ) {
                  el.scrollLeft += e.deltaY;
                }
              }}
              className="w-full overflow-x-auto overscroll-x-contain scroll-smooth"
            >
              <div
                className={`flex items-center gap-2 sm:gap-2.5 w-max mx-auto px-3 sm:px-4 ${
                  viewportMetrics.handCardDensity === 'mini'
                    ? 'py-1 min-h-[140px]'
                    : viewportMetrics.handCardDensity === 'compact'
                    ? 'py-1 min-h-[168px]'
                    : 'py-1.5 min-h-[170px] sm:min-h-[204px]'
                }`}
              >
                {bottomPlayer.hand.map((inst) => {
                  const check = canPlayCard(
                    gameState,
                    bottomPlayer.id,
                    inst,
                    'hand'
                  );
                  const cyc = canCycleCard(gameState, bottomPlayer.id, inst);
                  return (
                    <div
                      key={inst.instanceId}
                      className="relative shrink-0"
                    >
                      {inst.revealedToAll && (
                        <span
                          data-testid="own-hand-revealed-badge"
                          title="This card is currently revealed to both players"
                          className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 z-20 px-1.5 py-0.5 rounded bg-cyan-950/95 border border-cyan-400/75 font-mono text-[9px] font-bold uppercase tracking-wider text-cyan-200 shadow whitespace-nowrap"
                        >
                          Revealed
                        </span>
                      )}
                      <CardView
                        card={inst.card}
                        instance={inst}
                        gameState={gameState}
                        variant="hand"
                        density={viewportMetrics.handCardDensity}
                        draggableCard
                        playable={check.playable || cyc.cyclable}
                        onDragStartCard={() =>
                          setDraggedCard({ instance: inst, fromZone: 'hand' })
                        }
                        onDragEndCard={() => setDraggedCard(null)}
                        onClick={() =>
                          initiateCardPlayOrOptions(bottomPlayer.id, inst, 'hand')
                        }
                        onInspect={() =>
                          setInspected({ card: inst.card, instance: inst })
                        }
                      />
                    </div>
                  );
                })}
                {bottomPlayer.hand.length === 0 && (
                  <div className="w-full text-center text-xs text-slate-500 px-4">
                    No cards in hand — draw a card or pass turn.
                  </div>
                )}
              </div>
            </div>

            {handScrollState.canRight && (
              <button
                type="button"
                aria-label="Scroll hand right"
                onClick={() => {
                  handScrollRef.current?.scrollBy({
                    left: 260,
                    behavior: 'smooth',
                  });
                }}
                className="absolute right-0.5 z-30 h-10 w-7 rounded-lg bg-slate-900/95 hover:bg-slate-800 border border-amber-400/60 text-amber-300 font-bold text-base shadow-lg flex items-center justify-center"
              >
                ›
              </button>
            )}
          </div>
        )}

        {/* Bottom Action Engine Bar: ONLY shows currently available legal options and executes them on click */}
        <div
          data-testid="available-engine-bar"
          aria-label="Available Engine Options"
          className={`flex items-center gap-2 overflow-x-auto px-2.5 ${
            viewportMetrics.useCompactChrome ? 'py-1' : 'py-1.5'
          } rounded-lg bg-[#080c14] border border-slate-800/90`}
        >
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400 shrink-0">
            Available Actions ({availableEngineActions.length}):
          </span>
          {availableEngineActions.length === 0 ? (
            <span className="text-xs text-slate-400">
              Waiting for priority or pending choice…
            </span>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {availableEngineActions.map((act) => {
                const toneClasses =
                  act.tone === 'amber'
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold border-amber-400'
                    : act.tone === 'emerald'
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold border-emerald-400'
                    : act.tone === 'cyan'
                    ? 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold border-cyan-400'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-100 font-semibold border-slate-600';
                return (
                  <button
                    key={act.id}
                    type="button"
                    data-testid={`engine-action-${act.id}`}
                    onClick={act.execute}
                    className={`${
                      viewportMetrics.useCompactChrome
                        ? 'min-h-[28px] px-2.5 py-0.5'
                        : 'min-h-[32px] px-3 py-1'
                    } rounded-md border text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${toneClasses}`}
                  >
                    <span>{act.label}</span>
                    {act.badge && (
                      <span className="px-1.5 py-0.5 rounded bg-black/20 font-mono text-[10px]">
                        {act.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ================= MOBILE SLIDE-UP TOOLS & ZONES BOTTOM SHEET ================= */}
      {mobileToolsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tabletop Tools and Zones"
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/75"
          onClick={() => setMobileToolsOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-2xl bg-[#121723] border-t border-slate-700 p-4 space-y-4 max-h-[82dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <h2 className="font-display text-base font-bold text-slate-100">
                Tabletop Tools &amp; Zones ({bottomPlayer.name})
              </h2>
              <button
                type="button"
                onClick={() => setMobileToolsOpen(false)}
                className="min-h-[38px] px-3 py-1 rounded-lg bg-slate-800 text-xs font-semibold text-slate-200"
              >
                Done
              </button>
            </div>

            {/* Floating Mana Adjusters */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Floating Mana Pool (Tap to Add +1)
              </span>
              <div className="grid grid-cols-6 gap-1.5">
                {MANA_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: 'SANDBOX_ADJUST_MANA',
                        playerId: bottomPlayer.id,
                        color: c,
                        delta: 1,
                      })
                    }
                    className="min-h-[44px] rounded-lg bg-[#0b0f18] border border-slate-700 flex flex-col items-center justify-center gap-0.5 font-mono text-xs tabular-nums"
                  >
                    <ManaSymbol symbol={c} size="xs" />
                    <span
                      className={
                        bottomPlayer.manaPool[c] > 0
                          ? 'text-amber-300 font-bold'
                          : 'text-slate-400'
                      }
                    >
                      {bottomPlayer.manaPool[c]}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Zones Grid */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Zones
              </span>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileToolsOpen(false);
                    setZoneModal({ playerId: bottomPlayer.id, zone: 'library' });
                  }}
                  className="min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 font-mono text-xs text-slate-200 tabular-nums"
                >
                  Deck ({bottomPlayer.library.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileToolsOpen(false);
                    setZoneModal({
                      playerId: bottomPlayer.id,
                      zone: 'graveyard',
                    });
                  }}
                  className="min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 font-mono text-xs text-slate-200 tabular-nums"
                >
                  GY ({bottomPlayer.graveyard.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileToolsOpen(false);
                    setZoneModal({ playerId: bottomPlayer.id, zone: 'exile' });
                  }}
                  className="min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 font-mono text-xs text-slate-200 tabular-nums"
                >
                  Exile ({bottomPlayer.exile.length})
                </button>
              </div>
            </div>

            {/* Dice & Coin Rollers */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  rollTabletopDie(20, bottomPlayer.id);
                  setMobileToolsOpen(false);
                }}
                className="min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 font-mono text-xs font-semibold text-amber-200"
              >
                Roll d20
              </button>
              <button
                type="button"
                onClick={() => {
                  rollTabletopDie(6, bottomPlayer.id);
                  setMobileToolsOpen(false);
                }}
                className="min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 font-mono text-xs font-semibold text-amber-200"
              >
                Roll d6
              </button>
              <button
                type="button"
                onClick={() => {
                  rollTabletopDie(2, bottomPlayer.id);
                  setMobileToolsOpen(false);
                }}
                className="min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-200"
              >
                Flip Coin
              </button>
            </div>

            {/* Sandbox Actions Grid */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={undoCount === 0}
                onClick={() => {
                  handleUndo();
                  setMobileToolsOpen(false);
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 disabled:opacity-40 border border-amber-500/50 text-xs font-semibold text-amber-300"
              >
                Undo Take-Back ({undoCount})
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch({
                    type: 'SANDBOX_DRAW',
                    playerId: bottomPlayer.id,
                    count: 1,
                  });
                  setMobileToolsOpen(false);
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-100"
              >
                Draw 1 Card
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch({
                    type: 'SANDBOX_UNTAP_ALL',
                    playerId: bottomPlayer.id,
                  });
                  setMobileToolsOpen(false);
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-100"
              >
                Untap All
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileToolsOpen(false);
                  setZoneModal({ playerId: bottomPlayer.id, zone: 'tokens' });
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-100"
              >
                + Create Token
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileToolsOpen(false);
                  setZoneModal({ playerId: bottomPlayer.id, zone: 'sideboard' });
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 border border-cyan-500/40 text-xs font-semibold text-cyan-200"
              >
                Sideboard ({bottomPlayer.sideboard.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileToolsOpen(false);
                  setWorkshopInitialTab('decks');
                  setWorkshopOpen(true);
                }}
                className="min-h-[44px] rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-amber-300"
              >
                Deck &amp; Card Workshop
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_AUTO_RESOLVE' })}
                className={`min-h-[44px] rounded-lg border text-xs font-semibold ${
                  !gameState.autoResolveStack
                    ? 'bg-cyan-950 border-cyan-500/60 text-cyan-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                Full Control: {!gameState.autoResolveStack ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_OPEN_HANDS' })}
                className={`min-h-[42px] rounded-lg border text-xs font-semibold ${
                  gameState.openHands
                    ? 'bg-amber-950 border-amber-500/60 text-amber-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                Open Hands: {gameState.openHands ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                disabled={bottomPlayer.hand.length === 0}
                onClick={() => {
                  dispatch({ type: 'REVEAL_HAND', playerId: bottomPlayer.id });
                  setMobileToolsOpen(false);
                }}
                className="min-h-[42px] rounded-lg bg-cyan-950/75 hover:bg-cyan-900/75 disabled:opacity-40 border border-cyan-500/50 text-xs font-semibold text-cyan-100"
              >
                Reveal Hand ({bottomPlayer.hand.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setMobileToolsOpen(false);
                setShowLogDrawer((v) => !v);
              }}
              className="w-full min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 text-xs font-medium text-slate-300"
            >
              {showLogDrawer ? 'Hide Match Action Log' : 'View Match Action Log'}
            </button>
          </div>
        </div>
      )}

      {/* Optional Slide-Over Action History Log */}
      {showLogDrawer && (
        <aside
          aria-label="Match Action Log"
          className="fixed left-3 right-3 sm:left-auto sm:right-4 bottom-48 sm:bottom-64 z-30 sm:w-80 max-h-64 sm:max-h-72 rounded-xl bg-[#101520]/95 border border-slate-700 shadow-2xl flex flex-col overflow-hidden"
        >
          <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800">
            <span className="text-xs font-semibold text-slate-200">
              Match Action History
            </span>
            <button
              type="button"
              onClick={() => setShowLogDrawer(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-1.5 text-xs">
            {gameState.log.map((entry) => (
              <div key={entry.id} className="text-slate-300 leading-snug">
                <span className="font-mono text-[10px] text-slate-500 mr-1.5 tabular-nums">
                  [T{entry.turn}]
                </span>
                <span>{entry.message}</span>
              </div>
            ))}
          </div>
        </aside>
      )}

      {/* Cast Options Modal (Modal Spells, {X}, Kicker, Cycling) */}
      {castConfigModal && (
        <CastOptionsModal
          cardInst={castConfigModal.instance}
          fromZone={castConfigModal.fromZone}
          playability={castConfigModal.playability}
          gameState={gameState}
          playerId={castConfigModal.playerId}
          onConfirm={(choice) => {
            const cfg = castConfigModal;
            setCastConfigModal(null);
            proceedWithCastChoice(
              cfg.playerId,
              cfg.instance,
              cfg.fromZone,
              cfg.playability,
              choice
            );
          }}
          onInspectInstead={() => {
            const cfg = castConfigModal;
            setCastConfigModal(null);
            setInspected({ card: cfg.instance.card, instance: cfg.instance });
          }}
          onCancel={() => setCastConfigModal(null)}
        />
      )}

      {/* Automatic Graveyard Target Picker Modal when targeting a card in graveyard */}
      {targeting &&
        currentRequirement &&
        currentRequirement.criteria.zone === 'graveyard' && (
          <GraveyardTargetModal
            gameState={gameState}
            controllerId={targeting.playerId}
            sourceName={targeting.instance.card.name}
            requirement={currentRequirement}
            xValue={targeting.castMeta?.xValue}
            stepBadge={
              targeting.requirements.length > 1
                ? `Target ${targeting.stepIndex + 1} of ${targeting.requirements.length}`
                : undefined
            }
            onSelectTarget={handleSelectTarget}
            onConfirmMultiTargets={(picked) =>
              finalizeOrAdvanceTargeting(targeting, picked)
            }
            onCancel={() => setTargeting(null)}
          />
        )}

      {/* Card Inspector & Sandbox Modal */}
      {inspected && (
        <Suspense fallback={null}>
          <CardInspectorModal
            card={inspected.card}
            instance={inspected.instance}
            gameState={gameState}
            activeControlPlayerId={controlledSeatId}
            onClose={() => setInspected(null)}
            onDispatch={dispatch}
            onRequestAbilityTarget={(
              instance: CardInstance,
              ability: ParsedAbility,
              reqs: TargetRequirement[]
            ) => {
              setTargeting({
                kind: 'ability',
                playerId: instance.controllerId,
                instance,
                abilityId: ability.id,
                requirements: reqs,
                stepIndex: 0,
                collectedIds: [],
                collectedGroups: reqs.map(() => []),
                currentStepPicks: [],
              });
            }}
            onInitiateCastFromInspector={(inst, fromZone) =>
              initiateCardPlayOrOptions(inst.ownerId, inst, fromZone)
            }
            onInspectCard={(inst) =>
              setInspected({ card: inst.card, instance: inst })
            }
            returnToZoneLabel={
              inspected.instance?.zone === 'exile' ? 'Back to Exile' : undefined
            }
            onReturnToZone={
              inspected.instance?.zone === 'exile'
                ? () => {
                    const pid = inspected.instance!.ownerId;
                    setInspected(null);
                    setZoneModal({ playerId: pid, zone: 'exile' });
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {/* Zone Browser & Token Generator Modal */}
      {zoneModal && (
        <Suspense fallback={null}>
          <ZoneBrowserModal
            gameState={gameState}
            playerId={zoneModal.playerId}
            zone={zoneModal.zone}
            onClose={() => setZoneModal(null)}
            onDispatch={dispatch}
            onInspectCard={(inst) => {
              setZoneModal(null);
              setInspected({ card: inst.card, instance: inst });
            }}
            onCastFromGraveyard={(inst) =>
              initiateCardPlayOrOptions(zoneModal.playerId, inst, 'graveyard')
            }
            onOpenSideboardEditor={() => {
              setWorkshopInitialTab('decks');
              setWorkshopOpen(true);
            }}
          />
        </Suspense>
      )}

      {/* Deck & Zero-Code Custom Card Workshop Modal */}
      {workshopOpen && (
        <Suspense fallback={null}>
          <DeckWorkshopModal
            deck0Text={activeDeck0Text}
            deck1Text={activeDeck1Text}
            initialDeck0Name={
              savedDecks.find((d) => d.id === selectedDeck0Id)?.name ?? ''
            }
            savedDecks={savedDecks}
            initialTab={workshopInitialTab}
            onSaveDeck0Text={handleSaveCustomDeck0Text}
            onSaveDeck1Text={handleSaveCustomDeck1Text}
            onSaveNamedDeck={handleSaveNamedDeck}
            onDeleteSavedDeck={handleDeleteSavedDeck}
            onSelectSavedDeckForSlot={handleSelectSavedDeckForSlot}
            onRegistryUpdated={() => setRegistryVersion((v) => v + 1)}
            onClose={() => setWorkshopOpen(false)}
            onSpawnCardInActiveMatch={(card, toZone) =>
              dispatch({
                type: 'SANDBOX_SPAWN_CARD',
                playerId: controlledSeatId,
                card,
                toZone,
              })
            }
          />
        </Suspense>
      )}

      {/* Live Revealed Card Banner (visible to both players on any new reveal) */}
      {liveRevealBannerId &&
        latestRevealEvent &&
        latestRevealEvent.id === liveRevealBannerId &&
        !revealedModalOpen &&
        !gameState.pendingChoice && (
          <div
            role="status"
            aria-live="polite"
            data-testid="live-reveal-banner"
            className="fixed top-14 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] sm:max-w-2xl rounded-xl bg-[#101827]/95 border border-cyan-400/65 px-3.5 py-2 shadow-2xl flex flex-wrap items-center gap-2.5"
          >
            <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/50 font-mono text-[10px] font-bold uppercase text-cyan-200 whitespace-nowrap">
              Revealed · {latestRevealEvent.sourceName}
            </span>
            <span className="text-xs text-slate-200 truncate max-w-[260px] sm:max-w-sm">
              {latestRevealEvent.playerName}:{' '}
              <strong className="text-cyan-100">
                {latestRevealEvent.cards.map((c) => c.card.name).join(', ')}
              </strong>
            </span>
            <div className="flex items-center gap-1.5 ml-auto">
              <button
                type="button"
                onClick={() => {
                  setLiveRevealBannerId(null);
                  setRevealedModalOpen(true);
                }}
                className="min-h-[28px] px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-[11px] whitespace-nowrap"
              >
                Inspect Revealed
              </button>
              <button
                type="button"
                aria-label="Dismiss reveal notification"
                onClick={() => setLiveRevealBannerId(null)}
                className="min-h-[28px] w-7 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold"
              >
                ×
              </button>
            </div>
          </div>
        )}

      {/* Shared Revealed Cards Viewer Modal (accessible to either player) */}
      {revealedModalOpen && (
        <RevealedCardsModal
          gameState={gameState}
          controlledSeatId={controlledSeatId}
          onClose={() => setRevealedModalOpen(false)}
          onDispatch={dispatch}
          onInspectCard={(card, inst) => {
            setRevealedModalOpen(false);
            setInspected({ card, instance: inst });
          }}
        />
      )}

      {/* P2P Notification Toast */}
      {p2pToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-lg bg-[#131824]/95 border border-cyan-500/60 text-xs font-medium text-cyan-100 shadow-2xl"
        >
          {p2pToast}
        </div>
      )}

      {/* Scry / Discard / London Mulligan / Library Search Interactive Modal */}
      {gameState.pendingChoice &&
        (gameState.mode !== 'p2p_multiplayer' ||
          gameState.pendingChoice.playerId === controlledSeatId) && (
          <PendingChoiceModal
            key={`${gameState.pendingChoice.kind}-${gameState.pendingChoice.cardIds.join(',')}`}
            choice={gameState.pendingChoice}
            gameState={gameState}
            onDispatch={dispatch}
          />
        )}
      {gameState.pendingChoice &&
        gameState.mode === 'p2p_multiplayer' &&
        gameState.pendingChoice.playerId !== controlledSeatId && (
          <div
            role="status"
            className="fixed top-14 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-[#131824]/95 border border-amber-500/60 text-xs font-semibold text-amber-200 shadow-xl"
          >
            Waiting for {gameState.players[gameState.pendingChoice.playerId].name} to finish choosing…
          </div>
        )}

      {/* Inter-Game Best-of-3 Sideboarding Modal */}
      {showMatchSideboard && matchSeries && matchSeries.inSideboarding && (
        <MatchSideboardModal
          mode={gameState.mode}
          series={matchSeries}
          playerNames={[gameState.players[0].name, gameState.players[1].name]}
          localSeatId={controlledSeatId}
          onSwapCard={handleSideboardSwap}
          onRestoreGame1={handleSideboardRestoreGame1}
          onSelectStarter={handleSideboardSelectStarter}
          onConfirmReady={handleSideboardConfirmReady}
          onClose={() => setShowMatchSideboard(false)}
        />
      )}

      {/* Pause & Game Over Modals */}
      {(screen === 'paused' || screen === 'gameover') && !showMatchSideboard && (
        <StatusModal
          kind={screen}
          gameState={gameState}
          localSeatId={controlledSeatId}
          matchSeries={matchSeries}
          onResume={() => setScreen('playing')}
          onRestart={() => {
            if (gameState.mode === 'p2p_multiplayer') {
              if (p2pRole === 'host' && p2pRemoteSubmissionRef.current) {
                startHostP2PMatch(p2pRemoteSubmissionRef.current);
              } else if (p2pRole === 'guest') {
                p2pPeerRef.current?.send({
                  type: 'rematch_request',
                  fromSeat: 1,
                });
                showP2PToast('Rematch requested — starting new game…');
              }
              return;
            }
            startNewMatch(false);
          }}
          onConcede={
            gameState.mode === 'p2p_multiplayer' ||
            matchSeries?.format === 'bo3'
              ? () => {
                  setScreen('playing');
                  dispatch({ type: 'CONCEDE', playerId: controlledSeatId });
                }
              : undefined
          }
          onOpenMatchSideboard={
            matchSeries?.format === 'bo3' && matchSeries.inSideboarding
              ? () => setShowMatchSideboard(true)
              : undefined
          }
          onSkipSideboardNextGame={
            matchSeries?.format === 'bo3' && matchSeries.inSideboarding
              ? () => handleSideboardConfirmReady(controlledSeatId)
              : undefined
          }
          onOpenSideboard={
            gameState.mode !== 'p2p_multiplayer'
              ? () => {
                  setWorkshopInitialTab('decks');
                  setWorkshopOpen(true);
                }
              : undefined
          }
          onReturnToTitle={() => {
            if (gameState.mode === 'p2p_multiplayer') {
              resetP2PSession();
            }
            setShowMatchSideboard(false);
            setScreen('title');
          }}
        />
      )}
    </main>
  );
}

export default App;
