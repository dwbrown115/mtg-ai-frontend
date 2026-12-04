import React, { useState } from 'react';
import { canPlayCard } from '../engine/gameEngine';
import {
  CardInstance,
  GameAction,
  GameState,
  ManaColor,
} from '../engine/types';
import { CardBackView, CardView } from './CardView';

interface ZoneBrowserModalProps {
  gameState: GameState;
  playerId: 0 | 1;
  zone: 'graveyard' | 'exile' | 'library' | 'sideboard' | 'tokens';
  onClose: () => void;
  onDispatch: (action: GameAction) => void;
  onInspectCard: (inst: CardInstance) => void;
  onCastFromGraveyard?: (inst: CardInstance) => void;
  onOpenSideboardEditor?: () => void;
}

interface PresetToken {
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  types: string[];
  subtypes: string[];
  keywords: string[];
  text?: string;
}

const PRESET_TOKENS: PresetToken[] = [
  {
    name: 'Soldier Token',
    power: 1,
    toughness: 1,
    colors: ['W'],
    types: ['Creature'],
    subtypes: ['Soldier'],
    keywords: [],
  },
  {
    name: 'Knight Token',
    power: 2,
    toughness: 2,
    colors: ['W'],
    types: ['Creature'],
    subtypes: ['Knight'],
    keywords: ['Vigilance'],
  },
  {
    name: 'Spirit Token',
    power: 1,
    toughness: 1,
    colors: ['W'],
    types: ['Creature'],
    subtypes: ['Spirit'],
    keywords: ['Flying'],
  },
  {
    name: 'Beast Token',
    power: 3,
    toughness: 3,
    colors: ['G'],
    types: ['Creature'],
    subtypes: ['Beast'],
    keywords: ['Trample'],
  },
  {
    name: 'Angel Token',
    power: 4,
    toughness: 4,
    colors: ['W'],
    types: ['Creature'],
    subtypes: ['Angel'],
    keywords: ['Flying', 'Vigilance'],
  },
  {
    name: 'Treasure',
    power: 0,
    toughness: 0,
    colors: [],
    types: ['Artifact'],
    subtypes: ['Treasure'],
    keywords: [],
    text: '{T}, Sacrifice Treasure: Add one mana of any color.',
  },
];

export const ZoneBrowserModal: React.FC<ZoneBrowserModalProps> = ({
  gameState,
  playerId,
  zone,
  onClose,
  onDispatch,
  onInspectCard,
  onCastFromGraveyard,
  onOpenSideboardEditor,
}) => {
  const player = gameState.players[playerId];
  const [tokName, setTokName] = useState('Elemental Token');
  const [tokPower, setTokPower] = useState(2);
  const [tokToughness, setTokToughness] = useState(2);
  const [tokKeywords, setTokKeywords] = useState('Flying, Haste');
  const [libraryReveal, setLibraryReveal] = useState<'hidden' | 'top_n' | 'full'>(
    'hidden'
  );
  const [peekCount, setPeekCount] = useState<number>(3);
  const [searchFilter, setSearchFilter] = useState<string>('');

  if (zone === 'tokens') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create Tabletop Token"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-2xl rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-slate-700 shadow-2xl p-4 sm:p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-100">
                Tabletop Token Generator ({player.name})
              </h2>
              <p className="text-xs text-slate-400">
                Spawn standard MTG tokens or custom creature tokens directly onto the battlefield.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {PRESET_TOKENS.map((t) => (
              <button
                key={t.name}
                type="button"
                onClick={() => {
                  onDispatch({
                    type: 'SANDBOX_CREATE_TOKEN',
                    playerId,
                    ...t,
                  });
                  onClose();
                }}
                className="min-h-[60px] p-3 rounded-lg bg-[#0d111a] hover:bg-slate-800 border border-slate-700 text-left space-y-1 transition-colors"
              >
                <div className="text-xs font-bold text-slate-100">{t.name}</div>
                <div className="text-[11px] font-mono text-amber-300">
                  {t.types.includes('Creature')
                    ? `${t.power}/${t.toughness}`
                    : 'Artifact'}{' '}
                  {t.keywords.length > 0 ? `· ${t.keywords.join(', ')}` : ''}
                </div>
              </button>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-800 space-y-3">
            <h3 className="text-xs font-semibold text-slate-300">
              Custom Creature Token
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="col-span-2 sm:col-span-1">
                <label
                  htmlFor="tok-name"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Name
                </label>
                <input
                  id="tok-name"
                  type="text"
                  value={tokName}
                  onChange={(e) => setTokName(e.target.value)}
                  className="w-full min-h-[40px] rounded bg-[#0c1018] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div>
                <label
                  htmlFor="tok-p"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Power
                </label>
                <input
                  id="tok-p"
                  type="number"
                  value={tokPower}
                  onChange={(e) => setTokPower(parseInt(e.target.value, 10) || 0)}
                  className="w-full min-h-[40px] rounded bg-[#0c1018] border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label
                  htmlFor="tok-t"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Toughness
                </label>
                <input
                  id="tok-t"
                  type="number"
                  value={tokToughness}
                  onChange={(e) =>
                    setTokToughness(parseInt(e.target.value, 10) || 1)
                  }
                  className="w-full min-h-[40px] rounded bg-[#0c1018] border border-slate-700 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label
                  htmlFor="tok-kw"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Keywords
                </label>
                <input
                  id="tok-kw"
                  type="text"
                  value={tokKeywords}
                  onChange={(e) => setTokKeywords(e.target.value)}
                  className="w-full min-h-[40px] rounded bg-[#0c1018] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onDispatch({
                  type: 'SANDBOX_CREATE_TOKEN',
                  playerId,
                  name: tokName.trim() || 'Custom Token',
                  power: tokPower,
                  toughness: tokToughness,
                  colors: ['C'],
                  types: ['Creature'],
                  subtypes: ['Token'],
                  keywords: tokKeywords
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                });
                onClose();
              }}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
            >
              Create Custom Token
            </button>
          </div>
        </div>
      </div>
    );
  }

  const cards = player[zone];

  if (zone === 'library' && libraryReveal === 'hidden') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${player.name} Library Menu`}
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-slate-700 shadow-2xl p-4 sm:p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-100">
                {player.name} — Library ({cards.length})
              </h2>
              <p className="text-xs text-slate-400">
                Face-down tabletop deck — draw, peek top cards, mill, or search without spoiling draw order.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
            >
              Close
            </button>
          </div>

          <div className="flex items-center gap-4 p-3.5 rounded-xl bg-[#0c1018] border border-slate-800">
            <CardBackView />
            <div className="space-y-1">
              <div className="font-mono text-2xl font-bold text-slate-100 tabular-nums">
                {cards.length}{' '}
                <span className="text-xs font-normal text-slate-400">
                  cards face-down
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Deck order is hidden just like paper Magic. Choose an action below.
              </p>
            </div>
          </div>

          {gameState.mode === 'p2p_multiplayer' ? (
            <div className="rounded-lg bg-[#0d121d] border border-cyan-500/35 p-3.5 text-xs text-slate-300 leading-relaxed">
              Library order is hidden during live P2P matches to preserve fair play. Use card effects (Scry, Tutor, Fetchlands) to interact with your deck.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => {
                    onDispatch({ type: 'SANDBOX_DRAW', playerId, count: 1 });
                    onClose();
                  }}
                  className="min-h-[46px] px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs whitespace-nowrap"
                >
                  Draw 1 Card
                </button>
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => {
                    if (cards[0]) {
                      onDispatch({
                        type: 'SANDBOX_MOVE_CARD',
                        instanceId: cards[0].instanceId,
                        toZone: 'graveyard',
                      });
                    }
                  }}
                  className="min-h-[46px] px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-100 font-semibold text-xs whitespace-nowrap"
                >
                  Mill Top Card
                </button>
                <button
                  type="button"
                  disabled={cards.length < 2}
                  onClick={() => onDispatch({ type: 'SANDBOX_SHUFFLE', playerId })}
                  className="min-h-[46px] px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-amber-300 font-semibold text-xs whitespace-nowrap"
                >
                  Shuffle Library
                </button>
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => {
                    setPeekCount(1);
                    setLibraryReveal('top_n');
                  }}
                  className="min-h-[44px] px-3 py-2 rounded-lg bg-[#0d121d] hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-slate-200 font-medium text-xs whitespace-nowrap"
                >
                  Peek / Scry Top 1
                </button>
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => {
                    setPeekCount(3);
                    setLibraryReveal('top_n');
                  }}
                  className="min-h-[44px] px-3 py-2 rounded-lg bg-[#0d121d] hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-slate-200 font-medium text-xs whitespace-nowrap"
                >
                  Peek Top 3
                </button>
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => {
                    setPeekCount(5);
                    setLibraryReveal('top_n');
                  }}
                  className="min-h-[44px] px-3 py-2 rounded-lg bg-[#0d121d] hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-slate-200 font-medium text-xs whitespace-nowrap"
                >
                  Peek Top 5
                </button>
              </div>

              <div className="pt-2 border-t border-slate-800">
                <button
                  type="button"
                  disabled={cards.length === 0}
                  onClick={() => setLibraryReveal('full')}
                  className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-xs font-semibold text-cyan-300"
                >
                  Search Full Library (Reveals All {cards.length} Cards)
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const displayedCards = (() => {
    if (zone === 'library' && libraryReveal === 'top_n') {
      return cards.slice(0, peekCount);
    }
    if (zone === 'library' && searchFilter.trim()) {
      const q = searchFilter.trim().toLowerCase();
      return cards.filter(
        (inst) =>
          inst.card.name.toLowerCase().includes(q) ||
          inst.card.type.toLowerCase().includes(q)
      );
    }
    return cards;
  })();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${player.name} ${zone}`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-4xl max-h-[88dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-slate-700 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-5 py-3.5 border-b border-slate-800">
          <div className="min-w-0">
            <h2 className="font-display text-base sm:text-lg font-bold text-slate-100 capitalize truncate">
              {zone === 'library' && libraryReveal === 'top_n'
                ? `${player.name} — Top ${displayedCards.length} of Library`
                : `${player.name} — ${zone} (${cards.length})`}
            </h2>
            <p className="text-xs text-slate-400 truncate">
              {zone === 'library' && libraryReveal === 'top_n'
                ? 'Look at top cards and move any to hand, board, graveyard, or bottom of library.'
                : zone === 'sideboard'
                ? 'Outside-the-game sideboard pool — inspect, fetch via wish effects, or open the sideboard editor.'
                : zone === 'exile'
                ? 'Click any exiled card or Inspect to view full oracle text, linked permanents, or cast foretold/plotted spells.'
                : 'Tap any card to inspect, cast with Flashback, or move between zones.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {zone === 'sideboard' && onOpenSideboardEditor && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSideboardEditor();
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
              >
                Edit Sideboard
              </button>
            )}
            {zone === 'library' && libraryReveal === 'full' && (
              <input
                type="search"
                aria-label="Search library cards"
                placeholder="Filter cards..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="min-h-[36px] w-36 sm:w-48 rounded-lg bg-[#0b0f18] border border-slate-700 px-2.5 py-1 text-xs text-slate-100"
              />
            )}
            {zone === 'library' && (
              <>
                <button
                  type="button"
                  onClick={() => setLibraryReveal('hidden')}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
                >
                  Hide Deck
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDispatch({ type: 'SANDBOX_SHUFFLE', playerId });
                    onClose();
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                >
                  Shuffle &amp; Close
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
            >
              Close
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {displayedCards.length === 0 ? (
            <div className="py-14 text-center text-sm text-slate-400">
              No matching cards in {zone}.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 justify-items-center">
              {displayedCards.map((inst, idx) => {
                const fbCheck =
                  zone === 'graveyard'
                    ? canPlayCard(gameState, playerId, inst, 'graveyard')
                    : null;
                const exileSource =
                  zone === 'exile' && inst.exiledByInstanceId
                    ? [
                        ...gameState.players[0].battlefield,
                        ...gameState.players[1].battlefield,
                        ...gameState.players[0].graveyard,
                        ...gameState.players[1].graveyard,
                        ...gameState.players[0].exile,
                        ...gameState.players[1].exile,
                      ].find((b) => b.instanceId === inst.exiledByInstanceId)
                    : undefined;
                return (
                  <div
                    key={inst.instanceId}
                    data-testid={`zone-card-${inst.instanceId}`}
                    className="flex flex-col items-center gap-1.5"
                  >
                    {zone === 'library' && libraryReveal === 'top_n' && (
                      <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                        #{idx + 1} {idx === 0 ? '(Top)' : ''}
                      </span>
                    )}
                    {zone === 'exile' && (
                      <div className="flex flex-wrap items-center justify-center gap-1 max-w-[160px]">
                        {exileSource && (
                          <span
                            data-testid={`exiled-with-badge-${inst.instanceId}`}
                            className="px-1.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-500/50 text-[10px] font-mono text-cyan-200 truncate max-w-full"
                            title={`Exiled with ${exileSource.card.name}`}
                          >
                            Exiled with {exileSource.card.name}
                          </span>
                        )}
                        {inst.isFaceDown && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-600 text-[10px] font-mono text-slate-300">
                            Face Down
                          </span>
                        )}
                        {inst.suspended && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-950/90 border border-sky-500/50 text-[10px] font-mono text-sky-200">
                            Suspended ({inst.counters?.time ?? 0})
                          </span>
                        )}
                        {inst.foretoldTurn !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-950/90 border border-amber-500/50 text-[10px] font-mono text-amber-200">
                            Foretold
                          </span>
                        )}
                        {inst.plottedTurn !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/50 text-[10px] font-mono text-emerald-200">
                            Plotted
                          </span>
                        )}
                      </div>
                    )}
                    <CardView
                      card={inst.card}
                      instance={inst}
                      gameState={gameState}
                      variant="hand"
                      playable={Boolean(fbCheck?.playable)}
                      onClick={() => onInspectCard(inst)}
                      onInspect={() => onInspectCard(inst)}
                    />
                    <div className="flex flex-wrap items-center justify-center gap-1">
                      <button
                        type="button"
                        data-testid={`zone-inspect-${inst.instanceId}`}
                        onClick={() => onInspectCard(inst)}
                        className="min-h-[32px] px-2.5 py-1 rounded bg-cyan-900/80 hover:bg-cyan-800 border border-cyan-500/50 text-[11px] font-semibold text-cyan-100 whitespace-nowrap"
                      >
                        Inspect
                      </button>
                      {zone === 'graveyard' &&
                        fbCheck?.playable &&
                        onCastFromGraveyard && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onCastFromGraveyard(inst);
                            }}
                            className="min-h-[32px] px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-[11px] font-bold text-slate-950 whitespace-nowrap"
                          >
                            Flashback
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() =>
                          onDispatch({
                            type: 'SANDBOX_MOVE_CARD',
                            instanceId: inst.instanceId,
                            toZone: 'hand',
                          })
                        }
                        className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 whitespace-nowrap"
                      >
                        To Hand
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatch({
                            type: 'SANDBOX_MOVE_CARD',
                            instanceId: inst.instanceId,
                            toZone: 'battlefield',
                          })
                        }
                        className="min-h-[32px] px-2 py-1 rounded bg-amber-500/90 hover:bg-amber-400 text-[11px] font-semibold text-slate-950 whitespace-nowrap"
                      >
                        To Board
                      </button>
                      {zone === 'sideboard' && (
                        <button
                          type="button"
                          onClick={() =>
                            onDispatch({
                              type: 'SANDBOX_MOVE_CARD',
                              instanceId: inst.instanceId,
                              toZone: 'library',
                            })
                          }
                          className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-emerald-300 whitespace-nowrap"
                        >
                          To Deck
                        </button>
                      )}
                      {zone === 'library' && libraryReveal === 'top_n' && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              onDispatch({
                                type: 'SANDBOX_MOVE_CARD',
                                instanceId: inst.instanceId,
                                toZone: 'graveyard',
                              })
                            }
                            className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 whitespace-nowrap"
                          >
                            Mill
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onDispatch({
                                type: 'SANDBOX_MOVE_CARD',
                                instanceId: inst.instanceId,
                                toZone: 'library',
                                toTopOfLibrary: false,
                              })
                            }
                            className="min-h-[32px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-amber-200 whitespace-nowrap"
                          >
                            Bottom
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
