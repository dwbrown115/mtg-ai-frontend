import React, { useMemo, useState } from 'react';
import {
  countDecklistBreakdown,
  fetchCardFromScryfall,
  fetchMissingCardsFromScryfall,
  parseDecklistText,
  registerCustomCard,
  searchCards,
  swapDecklistCard,
} from '../engine/decks';
import { SavedDeck } from '../engine/localDeckStorage';
import { parseManaCost } from '../engine/mana';
import { parseCardOracle } from '../engine/oracleParser';
import { AtomicCard } from '../engine/types';
import { CardView } from './CardView';

interface DeckWorkshopModalProps {
  deck0Text: string;
  deck1Text: string;
  initialDeck0Name?: string;
  savedDecks?: SavedDeck[];
  initialTab?: 'decks' | 'browser' | 'custom_creator';
  onSaveDeck0Text: (text: string) => void;
  onSaveDeck1Text: (text: string) => void;
  onSaveNamedDeck?: (
    input: { id?: string; name: string; decklistText: string },
    assignTo?: 0 | 1
  ) => SavedDeck;
  onDeleteSavedDeck?: (id: string) => void;
  onSelectSavedDeckForSlot?: (slot: 0 | 1, deck: SavedDeck) => void;
  onRegistryUpdated?: () => void;
  onClose: () => void;
  onSpawnCardInActiveMatch?: (
    card: AtomicCard,
    toZone: 'hand' | 'battlefield'
  ) => void;
}

export const DeckWorkshopModal: React.FC<DeckWorkshopModalProps> = ({
  deck0Text,
  deck1Text,
  initialDeck0Name = '',
  savedDecks = [],
  initialTab = 'decks',
  onSaveDeck0Text,
  onSaveDeck1Text,
  onSaveNamedDeck,
  onDeleteSavedDeck,
  onSelectSavedDeckForSlot,
  onRegistryUpdated,
  onClose,
  onSpawnCardInActiveMatch,
}) => {
  const [activeTab, setActiveTab] = useState<
    'decks' | 'browser' | 'custom_creator'
  >(initialTab);

  // Decklist editor state
  const [draft0, setDraft0] = useState(deck0Text);
  const [draft1, setDraft1] = useState(deck1Text);
  const [deckNameInput, setDeckNameInput] = useState(initialDeck0Name);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [showSwapper0, setShowSwapper0] = useState<boolean>(
    () => countDecklistBreakdown(deck0Text).sideboard > 0
  );
  const [showSwapper1, setShowSwapper1] = useState<boolean>(
    () => countDecklistBreakdown(deck1Text).sideboard > 0
  );
  const [isBatchImporting, setIsBatchImporting] = useState<0 | 1 | null>(null);

  // Card browser & Scryfall importer state
  const [query, setQuery] = useState('');
  const [scryfallStatus, setScryfallStatus] = useState<string | null>(null);
  const [isFetchingScry, setIsFetchingScry] = useState(false);
  const [registryTick, setRegistryTick] = useState(0);

  // Custom zero-code card studio state
  const [customName, setCustomName] = useState('Aetherwing Seraph');
  const [customManaCost, setCustomManaCost] = useState('{2}{W}{U}');
  const [customMainType, setCustomMainType] = useState<
    'Creature' | 'Instant' | 'Sorcery' | 'Enchantment' | 'Artifact' | 'Planeswalker' | 'Land'
  >('Creature');
  const [customSubtypes, setCustomSubtypes] = useState('Angel Wizard');
  const [customOracle, setCustomOracle] = useState(
    'Flying, vigilance\nWhen Aetherwing Seraph enters the battlefield, draw a card and you gain 2 life.'
  );
  const [customPower, setCustomPower] = useState('3');
  const [customToughness, setCustomToughness] = useState('3');
  const [customLoyalty, setCustomLoyalty] = useState('4');

  const parsed0 = useMemo(() => {
    void registryTick;
    return parseDecklistText(draft0);
  }, [draft0, registryTick]);

  const parsed1 = useMemo(() => {
    void registryTick;
    return parseDecklistText(draft1);
  }, [draft1, registryTick]);

  const rawCounts0 = useMemo(() => countDecklistBreakdown(draft0), [draft0]);
  const rawCounts1 = useMemo(() => countDecklistBreakdown(draft1), [draft1]);

  const browserResults = useMemo(() => {
    void registryTick;
    return searchCards(query);
  }, [query, registryTick]);

  const previewCustomCard: AtomicCard = useMemo(() => {
    const isLand = customMainType === 'Land';
    const parsedCost = isLand ? null : parseManaCost(customManaCost);
    const colors = parsedCost
      ? (['W', 'U', 'B', 'R', 'G'] as const).filter(
          (c) => parsedCost.colors[c] > 0
        )
      : [];
    const oracleColors = (['W', 'U', 'B', 'R', 'G'] as const).filter((c) =>
      customOracle.includes(`{${c}}`)
    );
    const colorIdentity = isLand
      ? oracleColors
      : Array.from(new Set([...colors, ...oracleColors]));
    const subs = customSubtypes
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return {
      name: customName.trim() || 'Untitled Card',
      manaCost: isLand ? undefined : customManaCost.trim(),
      manaValue: parsedCost ? parsedCost.cmc : 0,
      colors,
      colorIdentity,
      type: `${customMainType}${subs.length > 0 ? ` — ${subs.join(' ')}` : ''}`,
      types: [customMainType],
      subtypes: subs,
      text: customOracle,
      power: customMainType === 'Creature' ? customPower : undefined,
      toughness: customMainType === 'Creature' ? customToughness : undefined,
      loyalty: customMainType === 'Planeswalker' ? customLoyalty : undefined,
      printings: ['CUSTOM'],
    };
  }, [
    customName,
    customManaCost,
    customMainType,
    customSubtypes,
    customOracle,
    customPower,
    customToughness,
    customLoyalty,
  ]);

  const previewCompiledAbilities = useMemo(
    () => parseCardOracle(previewCustomCard),
    [previewCustomCard]
  );

  const handleFetchScryfall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setIsFetchingScry(true);
    setScryfallStatus('Searching Scryfall...');
    const card = await fetchCardFromScryfall(query);
    setIsFetchingScry(false);
    if (card) {
      setRegistryTick((t) => t + 1);
      onRegistryUpdated?.();
      setScryfallStatus(
        `Imported "${card.name}" into local engine registry (persisted in browser storage).`
      );
    } else {
      setScryfallStatus(
        'No external match or offline — use Card Studio tab to define any card offline.'
      );
    }
  };

  const handleBatchFetchMissing = async (slot: 0 | 1) => {
    const missing = slot === 0 ? parsed0.missingNames : parsed1.missingNames;
    if (missing.length === 0) return;
    setIsBatchImporting(slot);
    const { imported, failed } = await fetchMissingCardsFromScryfall(missing);
    setIsBatchImporting(null);
    setRegistryTick((t) => t + 1);
    onRegistryUpdated?.();
    if (imported.length > 0 && failed.length === 0) {
      setSaveBanner(
        `Imported all ${imported.length} missing cards via Scryfall and saved them to local storage.`
      );
    } else if (imported.length > 0) {
      setSaveBanner(
        `Imported ${imported.length} cards via Scryfall (${failed.length} could not be fetched: ${failed.slice(0, 3).join(', ')}).`
      );
    } else {
      setSaveBanner(
        'Could not reach Scryfall or match those card names — you can still define them offline in Card Studio.'
      );
    }
  };

  const handleSaveDecks = () => {
    onSaveDeck0Text(draft0);
    onSaveDeck1Text(draft1);
    setSaveBanner(
      `Applied working decklists (Your Deck: ${parsed0.mainboard.length} main · ${parsed0.sideboard.length} SB) and saved in browser storage.`
    );
  };

  const handleSaveNamedSlot = (slot: 0 | 1) => {
    if (!onSaveNamedDeck) return;
    const text = slot === 0 ? draft0 : draft1;
    const counts = countDecklistBreakdown(text);
    const fallbackName =
      slot === 0 ? `My Deck (${counts.main})` : `Opponent Deck (${counts.main})`;
    const name = deckNameInput.trim() || fallbackName;
    const saved = onSaveNamedDeck({ name, decklistText: text }, slot);
    setDeckNameInput(saved.name);
    setSaveBanner(
      `Saved "${saved.name}" (${counts.main} main${counts.sideboard > 0 ? ` · ${counts.sideboard} SB` : ''}) to browser local storage and equipped for ${slot === 0 ? 'Your Deck' : 'Player 2'}.`
    );
  };

  const handleSwapCard = (
    slot: 0 | 1,
    cardName: string,
    direction: 'to_sideboard' | 'to_mainboard'
  ) => {
    if (slot === 0) {
      const next = swapDecklistCard(draft0, cardName, direction, 1);
      setDraft0(next);
      onSaveDeck0Text(next);
    } else {
      const next = swapDecklistCard(draft1, cardName, direction, 1);
      setDraft1(next);
      onSaveDeck1Text(next);
    }
  };

  const handleRegisterCustom = (addToDeck0: boolean) => {
    if (!previewCustomCard.name.trim()) return;
    registerCustomCard(previewCustomCard, { persist: true });
    setRegistryTick((t) => t + 1);
    onRegistryUpdated?.();
    if (addToDeck0) {
      const updated = `4 ${previewCustomCard.name}\n${draft0}`;
      setDraft0(updated);
      onSaveDeck0Text(updated);
    }
    setSaveBanner(
      `Registered "${previewCustomCard.name}" in local storage${
        addToDeck0 ? ' and added 4x to Your Deck!' : '!'
      }`
    );
  };

  const appendCardToSideboard = (cardName: string) => {
    const trimmed = draft0.trimEnd();
    const hasSideboardHeader = /^\s*(sideboard|sb):?\s*$/im.test(trimmed);
    const updated = hasSideboardHeader
      ? `${trimmed}\n1 ${cardName}`
      : `${trimmed}\n\nSideboard\n1 ${cardName}`;
    setDraft0(updated);
    onSaveDeck0Text(updated);
    setShowSwapper0(true);
    setSaveBanner(`Added 1x ${cardName} to Your Sideboard.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Deck and Card Workshop"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-5xl h-[92dvh] sm:h-[86vh] rounded-t-2xl sm:rounded-xl bg-[#121722] border-t sm:border border-slate-700 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-3 border-b border-slate-800 bg-[#0e121b] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-xl font-bold text-slate-100 truncate">
                Deck &amp; Zero-Code Card Workshop
              </h2>
              <p className="hidden sm:block text-xs text-slate-400 truncate">
                Paste Arena/MTGO decklists with Sideboards, save decks locally, or author custom Oracle cards.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="sm:hidden min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
            >
              Close
            </button>
          </div>
          <div className="flex items-center gap-2 shrink-0 overflow-x-auto">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setActiveTab('decks')}
                className={`flex-1 sm:flex-initial min-h-[36px] px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'decks'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Decklists &amp; Sideboard
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('browser')}
                className={`flex-1 sm:flex-initial min-h-[36px] px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'browser'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Card Browser
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('custom_creator')}
                className={`flex-1 sm:flex-initial min-h-[36px] px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'custom_creator'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Card Studio
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:inline-flex min-h-[38px] items-center px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
            >
              Close
            </button>
          </div>
        </div>

        {saveBanner && (
          <div
            data-testid="workshop-banner"
            className="px-4 sm:px-6 py-2 bg-emerald-950/80 border-b border-emerald-700/50 text-xs text-emerald-200 flex items-center justify-between gap-2"
          >
            <span>{saveBanner}</span>
            <button
              type="button"
              onClick={() => setSaveBanner(null)}
              className="text-emerald-300 hover:text-white shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {activeTab === 'decks' && (
            <div className="space-y-5">
              {/* Saved Local Decks Bar */}
              {onSaveNamedDeck && (
                <section className="rounded-xl bg-[#0c1018] border border-slate-800 p-3.5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <div className="flex-1 min-w-0">
                      <label
                        htmlFor="saved-deck-name"
                        className="block text-[11px] font-semibold text-slate-300 mb-1"
                      >
                        Save Deck to Browser Local Memory (Persists Across Reloads)
                      </label>
                      <input
                        id="saved-deck-name"
                        type="text"
                        value={deckNameInput}
                        onChange={(e) => setDeckNameInput(e.target.value)}
                        placeholder="Deck name (e.g. Modern Broodscale Eldrazi)..."
                        className="w-full min-h-[38px] rounded-lg bg-[#131926] border border-slate-700 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="flex items-end gap-2 shrink-0 sm:pt-4">
                      <button
                        type="button"
                        data-testid="save-p1-local-btn"
                        onClick={() => handleSaveNamedSlot(0)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                      >
                        Save Your Deck
                      </button>
                      <button
                        type="button"
                        data-testid="save-p2-local-btn"
                        onClick={() => handleSaveNamedSlot(1)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-semibold text-xs whitespace-nowrap"
                      >
                        Save P2 Deck
                      </button>
                    </div>
                  </div>

                  {savedDecks.length > 0 && (
                    <div
                      data-testid="saved-decks-list"
                      className="space-y-1.5 pt-2 border-t border-slate-800/80"
                    >
                      <div className="text-[11px] font-medium text-slate-400">
                        Saved Local Decks ({savedDecks.length})
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto pr-1">
                        {savedDecks.map((sd) => {
                          const breakdown = countDecklistBreakdown(sd.decklistText);
                          return (
                            <div
                              key={sd.id}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#121826] border border-slate-800"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-100 truncate">
                                  {sd.name}
                                </div>
                                <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                                  {breakdown.main} main
                                  {breakdown.sideboard > 0
                                    ? ` · ${breakdown.sideboard} SB`
                                    : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDraft0(sd.decklistText);
                                    setDeckNameInput(sd.name);
                                    setShowSwapper0(breakdown.sideboard > 0);
                                    onSelectSavedDeckForSlot?.(0, sd);
                                    setSaveBanner(
                                      `Loaded "${sd.name}" into Your Deck.`
                                    );
                                  }}
                                  className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] font-semibold text-amber-200 whitespace-nowrap"
                                >
                                  Use P1
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDraft1(sd.decklistText);
                                    setShowSwapper1(breakdown.sideboard > 0);
                                    onSelectSavedDeckForSlot?.(1, sd);
                                    setSaveBanner(
                                      `Loaded "${sd.name}" into Opponent / P2 Deck.`
                                    );
                                  }}
                                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                                >
                                  Use P2
                                </button>
                                {onDeleteSavedDeck && (
                                  <button
                                    type="button"
                                    aria-label={`Delete saved deck ${sd.name}`}
                                    onClick={() => {
                                      onDeleteSavedDeck(sd.id);
                                      setSaveBanner(
                                        `Deleted saved deck "${sd.name}" from local storage.`
                                      );
                                    }}
                                    className="px-2 py-1 rounded bg-rose-950/70 hover:bg-rose-900/80 border border-rose-800/60 text-[11px] text-rose-200 whitespace-nowrap"
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Player 1 Deck Editor */}
                <div className="space-y-2">
                  <label
                    htmlFor="workshop-deck-0"
                    className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-slate-200"
                  >
                    <span>Your Decklist (Deck &amp; Sideboard)</span>
                    <span
                      data-testid="workshop-deck0-stats"
                      className="font-mono text-amber-300 tabular-nums"
                    >
                      {parsed0.mainboard.length} main · {parsed0.sideboard.length} SB
                      {(rawCounts0.main !== parsed0.mainboard.length ||
                        rawCounts0.sideboard !== parsed0.sideboard.length) && (
                        <span className="text-slate-400">
                          {' '}
                          ({rawCounts0.main}+{rawCounts0.sideboard} listed)
                        </span>
                      )}
                    </span>
                  </label>
                  <textarea
                    id="workshop-deck-0"
                    rows={10}
                    value={draft0}
                    onChange={(e) => setDraft0(e.target.value)}
                    placeholder={`Deck\n4 Lightning Bolt\n4 Monastery Swiftspear\n20 Mountain\n\nSideboard\n2 Abrade\n2 Negate`}
                    className="w-full rounded-lg bg-[#0a0d14] border border-slate-700 p-3 font-mono text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                  />

                  {parsed0.missingNames.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-amber-200 leading-snug flex-1 min-w-[180px]">
                        Unrecognized ({parsed0.missingNames.length}
                        {parsed0.mainMissingNames.length > 0 &&
                        parsed0.sideboardMissingNames.length > 0
                          ? `: ${parsed0.mainMissingNames.length} main, ${parsed0.sideboardMissingNames.length} SB`
                          : ''}
                        ): {parsed0.missingNames.slice(0, 4).join(', ')}
                        {parsed0.missingNames.length > 4 ? '…' : ''}
                      </p>
                      <button
                        type="button"
                        data-testid="batch-import-p1-btn"
                        disabled={isBatchImporting !== null}
                        onClick={() => handleBatchFetchMissing(0)}
                        className="px-2.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-[11px] whitespace-nowrap"
                      >
                        {isBatchImporting === 0
                          ? 'Importing…'
                          : `Fetch ${parsed0.missingNames.length} via Scryfall`}
                      </button>
                    </div>
                  )}

                  {/* Interactive Sideboard Swapper Toggle for P1 */}
                  <div className="pt-1">
                    <button
                      type="button"
                      data-testid="toggle-swapper-0"
                      onClick={() => setShowSwapper0((v) => !v)}
                      className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200"
                    >
                      {showSwapper0
                        ? '▾ Hide Sideboard Swapper (Main ↔ SB)'
                        : `▸ Open Sideboard Swapper (${rawCounts0.main} Main · ${rawCounts0.sideboard} SB)`}
                    </button>
                    {showSwapper0 && (
                      <div
                        data-testid="sideboard-swapper-0"
                        className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-[#0a0d14] border border-slate-800 p-2.5"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="text-[11px] font-bold text-slate-300 border-b border-slate-800 pb-1">
                            Mainboard ({rawCounts0.main})
                          </div>
                          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                            {parsed0.mainEntries.map((entry) => (
                              <div
                                key={`m0-${entry.name}`}
                                className="flex items-center justify-between gap-1 text-[11px]"
                              >
                                <span
                                  className={`truncate ${
                                    entry.card ? 'text-slate-200' : 'text-amber-300'
                                  }`}
                                  title={entry.name}
                                >
                                  {entry.count}x {entry.name}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSwapCard(0, entry.name, 'to_sideboard')
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-cyan-300 shrink-0"
                                  title={`Move 1 ${entry.name} to Sideboard`}
                                >
                                  → SB
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1 min-w-0">
                          <div className="text-[11px] font-bold text-cyan-300 border-b border-slate-800 pb-1">
                            Sideboard ({rawCounts0.sideboard})
                          </div>
                          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                            {parsed0.sideboardEntries.length === 0 ? (
                              <div className="text-[11px] text-slate-500 py-2">
                                No sideboard cards yet. Click → SB on any mainboard card or add a Sideboard section.
                              </div>
                            ) : (
                              parsed0.sideboardEntries.map((entry) => (
                                <div
                                  key={`s0-${entry.name}`}
                                  className="flex items-center justify-between gap-1 text-[11px]"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSwapCard(0, entry.name, 'to_mainboard')
                                    }
                                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-amber-300 shrink-0"
                                    title={`Move 1 ${entry.name} to Mainboard`}
                                  >
                                    ← Main
                                  </button>
                                  <span
                                    className={`truncate text-right flex-1 ${
                                      entry.card ? 'text-slate-200' : 'text-amber-300'
                                    }`}
                                    title={entry.name}
                                  >
                                    {entry.count}x {entry.name}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Player 2 Deck Editor */}
                <div className="space-y-2">
                  <label
                    htmlFor="workshop-deck-1"
                    className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-slate-200"
                  >
                    <span>Opponent / Player 2 Decklist</span>
                    <span
                      data-testid="workshop-deck1-stats"
                      className="font-mono text-amber-300 tabular-nums"
                    >
                      {parsed1.mainboard.length} main · {parsed1.sideboard.length} SB
                      {(rawCounts1.main !== parsed1.mainboard.length ||
                        rawCounts1.sideboard !== parsed1.sideboard.length) && (
                        <span className="text-slate-400">
                          {' '}
                          ({rawCounts1.main}+{rawCounts1.sideboard} listed)
                        </span>
                      )}
                    </span>
                  </label>
                  <textarea
                    id="workshop-deck-1"
                    rows={10}
                    value={draft1}
                    onChange={(e) => setDraft1(e.target.value)}
                    placeholder={`Deck\n4 Llanowar Elves\n4 Colossal Dreadmaw\n20 Forest\n\nSideboard\n2 Reclamation Sage`}
                    className="w-full rounded-lg bg-[#0a0d14] border border-slate-700 p-3 font-mono text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                  />

                  {parsed1.missingNames.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-amber-200 leading-snug flex-1 min-w-[180px]">
                        Unrecognized ({parsed1.missingNames.length}):{' '}
                        {parsed1.missingNames.slice(0, 4).join(', ')}
                        {parsed1.missingNames.length > 4 ? '…' : ''}
                      </p>
                      <button
                        type="button"
                        disabled={isBatchImporting !== null}
                        onClick={() => handleBatchFetchMissing(1)}
                        className="px-2.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-[11px] whitespace-nowrap"
                      >
                        {isBatchImporting === 1
                          ? 'Importing…'
                          : `Fetch ${parsed1.missingNames.length} via Scryfall`}
                      </button>
                    </div>
                  )}

                  {/* Interactive Sideboard Swapper Toggle for P2 */}
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowSwapper1((v) => !v)}
                      className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200"
                    >
                      {showSwapper1
                        ? '▾ Hide P2 Sideboard Swapper'
                        : `▸ Open P2 Sideboard Swapper (${rawCounts1.main} Main · ${rawCounts1.sideboard} SB)`}
                    </button>
                    {showSwapper1 && (
                      <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-[#0a0d14] border border-slate-800 p-2.5">
                        <div className="space-y-1 min-w-0">
                          <div className="text-[11px] font-bold text-slate-300 border-b border-slate-800 pb-1">
                            Mainboard ({rawCounts1.main})
                          </div>
                          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                            {parsed1.mainEntries.map((entry) => (
                              <div
                                key={`m1-${entry.name}`}
                                className="flex items-center justify-between gap-1 text-[11px]"
                              >
                                <span
                                  className={`truncate ${
                                    entry.card ? 'text-slate-200' : 'text-amber-300'
                                  }`}
                                  title={entry.name}
                                >
                                  {entry.count}x {entry.name}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSwapCard(1, entry.name, 'to_sideboard')
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-cyan-300 shrink-0"
                                >
                                  → SB
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1 min-w-0">
                          <div className="text-[11px] font-bold text-cyan-300 border-b border-slate-800 pb-1">
                            Sideboard ({rawCounts1.sideboard})
                          </div>
                          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                            {parsed1.sideboardEntries.length === 0 ? (
                              <div className="text-[11px] text-slate-500 py-2">
                                No sideboard cards yet.
                              </div>
                            ) : (
                              parsed1.sideboardEntries.map((entry) => (
                                <div
                                  key={`s1-${entry.name}`}
                                  className="flex items-center justify-between gap-1 text-[11px]"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSwapCard(1, entry.name, 'to_mainboard')
                                    }
                                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-amber-300 shrink-0"
                                  >
                                    ← Main
                                  </button>
                                  <span
                                    className={`truncate text-right flex-1 ${
                                      entry.card ? 'text-slate-200' : 'text-amber-300'
                                    }`}
                                    title={entry.name}
                                  >
                                    {entry.count}x {entry.name}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <span className="text-[11px] text-slate-400">
                  Supports Arena/MTGO <span className="font-mono text-slate-300">Deck</span> /{' '}
                  <span className="font-mono text-slate-300">Sideboard</span> headers,{' '}
                  <span className="font-mono text-slate-300">SB:</span> prefixes, and set codes.
                </span>
                <button
                  type="button"
                  data-testid="apply-custom-decks-btn"
                  onClick={handleSaveDecks}
                  className="px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                >
                  Apply Working Decklists
                </button>
              </div>
            </div>
          )}

          {activeTab === 'browser' && (
            <div className="space-y-4">
              <form
                onSubmit={handleFetchScryfall}
                className="flex flex-wrap items-center gap-3"
              >
                <label htmlFor="card-browser-search" className="sr-only">
                  Search cards by name, type, or rules text
                </label>
                <input
                  id="card-browser-search"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by name, keyword, or Oracle text (e.g., flying, draw, destroy)..."
                  className="flex-1 min-w-[240px] rounded-lg bg-[#0a0d14] border border-slate-700 px-3.5 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="submit"
                  disabled={isFetchingScry || !query.trim()}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-600 text-xs font-semibold text-slate-100 whitespace-nowrap"
                >
                  {isFetchingScry ? 'Fetching...' : 'Import Exact Name via Scryfall'}
                </button>
              </form>

              {scryfallStatus && (
                <p className="text-xs text-slate-300">{scryfallStatus}</p>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {browserResults.map((c) => (
                  <div
                    key={c.name}
                    className="flex flex-col items-center gap-1.5"
                  >
                    <CardView card={c} variant="hand" />
                    <div className="flex flex-wrap items-center justify-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const updated = `2 ${c.name}\n${draft0}`;
                          setDraft0(updated);
                          onSaveDeck0Text(updated);
                          setSaveBanner(`Added 2x ${c.name} to Your Deck.`);
                        }}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 whitespace-nowrap"
                      >
                        +2 Deck
                      </button>
                      <button
                        type="button"
                        onClick={() => appendCardToSideboard(c.name)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-cyan-300 whitespace-nowrap"
                      >
                        +1 SB
                      </button>
                      {onSpawnCardInActiveMatch && (
                        <button
                          type="button"
                          onClick={() => {
                            onSpawnCardInActiveMatch(c, 'hand');
                            onClose();
                          }}
                          className="px-2 py-1 rounded bg-amber-500/90 hover:bg-amber-400 text-[11px] font-semibold text-slate-950 whitespace-nowrap"
                        >
                          Spawn Hand
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'custom_creator' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Form */}
              <div className="lg:col-span-5 space-y-3.5 bg-[#0c1018] border border-slate-800 rounded-xl p-4">
                <div>
                  <label
                    htmlFor="custom-card-name"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Card Name
                  </label>
                  <input
                    id="custom-card-name"
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 text-sm text-slate-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="custom-card-type"
                      className="block text-xs font-medium text-slate-300 mb-1"
                    >
                      Card Type
                    </label>
                    <select
                      id="custom-card-type"
                      value={customMainType}
                      onChange={(e) =>
                        setCustomMainType(
                          e.target.value as typeof customMainType
                        )
                      }
                      className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 text-sm text-slate-100"
                    >
                      <option value="Creature">Creature</option>
                      <option value="Instant">Instant</option>
                      <option value="Sorcery">Sorcery</option>
                      <option value="Enchantment">Enchantment</option>
                      <option value="Artifact">Artifact</option>
                      <option value="Planeswalker">Planeswalker</option>
                      <option value="Land">Land</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="custom-card-cost"
                      className="block text-xs font-medium text-slate-300 mb-1"
                    >
                      Mana Cost (e.g. {'{1}{R}{W}'})
                    </label>
                    <input
                      id="custom-card-cost"
                      type="text"
                      disabled={customMainType === 'Land'}
                      value={customManaCost}
                      onChange={(e) => setCustomManaCost(e.target.value)}
                      className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 font-mono text-sm text-slate-100 disabled:opacity-40"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="custom-card-subtypes"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Subtypes
                  </label>
                  <input
                    id="custom-card-subtypes"
                    type="text"
                    value={customSubtypes}
                    onChange={(e) => setCustomSubtypes(e.target.value)}
                    placeholder="Human Wizard, Dragon, Plains..."
                    className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 text-sm text-slate-100"
                  />
                </div>

                {customMainType === 'Creature' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="custom-card-power"
                        className="block text-xs font-medium text-slate-300 mb-1"
                      >
                        Power
                      </label>
                      <input
                        id="custom-card-power"
                        type="number"
                        value={customPower}
                        onChange={(e) => setCustomPower(e.target.value)}
                        className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 font-mono text-sm text-slate-100"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="custom-card-toughness"
                        className="block text-xs font-medium text-slate-300 mb-1"
                      >
                        Toughness
                      </label>
                      <input
                        id="custom-card-toughness"
                        type="number"
                        value={customToughness}
                        onChange={(e) => setCustomToughness(e.target.value)}
                        className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 font-mono text-sm text-slate-100"
                      />
                    </div>
                  </div>
                )}

                {customMainType === 'Planeswalker' && (
                  <div>
                    <label
                      htmlFor="custom-card-loyalty"
                      className="block text-xs font-medium text-slate-300 mb-1"
                    >
                      Starting Loyalty
                    </label>
                    <input
                      id="custom-card-loyalty"
                      type="number"
                      value={customLoyalty}
                      onChange={(e) => setCustomLoyalty(e.target.value)}
                      className="w-full rounded-lg bg-[#131926] border border-slate-700 px-3 py-2 font-mono text-sm text-slate-100"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="custom-card-oracle"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Oracle Rules Text
                  </label>
                  <textarea
                    id="custom-card-oracle"
                    rows={4}
                    value={customOracle}
                    onChange={(e) => setCustomOracle(e.target.value)}
                    className="w-full rounded-lg bg-[#131926] border border-slate-700 p-2.5 text-xs text-slate-100"
                  />
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleRegisterCustom(true)}
                    className="flex-1 py-2.5 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                  >
                    Register &amp; Add 4x to Deck
                  </button>
                  {onSpawnCardInActiveMatch && (
                    <button
                      type="button"
                      onClick={() => {
                        registerCustomCard(previewCustomCard);
                        onSpawnCardInActiveMatch(previewCustomCard, 'battlefield');
                        onClose();
                      }}
                      className="py-2.5 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                    >
                      Spawn on Battlefield Now
                    </button>
                  )}
                </div>
              </div>

              {/* Live Card Preview & Compiled AST Output */}
              <div className="lg:col-span-7 flex flex-col sm:flex-row gap-6 items-start">
                <CardView card={previewCustomCard} variant="full" />
                <div className="flex-1 space-y-2.5 w-full">
                  <h3 className="text-xs font-semibold text-slate-200">
                    Live Engine Compilation Preview
                  </h3>
                  <p className="text-xs text-slate-400">
                    As you write standard MTG Oracle text, the engine compiles triggers, targets, costs, and effect atoms in real time:
                  </p>
                  <div className="space-y-2">
                    {previewCompiledAbilities.map((ab) => (
                      <div
                        key={ab.id}
                        className="p-3 rounded-lg bg-[#0b0e16] border border-slate-800 text-xs space-y-1"
                      >
                        <div className="font-mono text-amber-300">
                          {ab.kind.toUpperCase()}
                          {ab.trigger ? ` (${ab.trigger})` : ''}
                        </div>
                        <div className="text-slate-200">
                          {ab.rawText.replace(/~/g, previewCustomCard.name)}
                        </div>
                        {ab.effects.length > 0 && (
                          <div className="font-mono text-[11px] text-emerald-300">
                            Effects:{' '}
                            {ab.effects.map((e) => e.type).join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                    {previewCompiledAbilities.length === 0 && (
                      <div className="p-3 rounded-lg bg-[#0b0e16] border border-slate-800 text-xs text-slate-400">
                        Vanilla stats only — add keywords or triggered/activated clauses to see live compilation.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
