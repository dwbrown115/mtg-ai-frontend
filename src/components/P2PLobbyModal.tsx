import React, { useEffect, useState } from 'react';
import {
  buildInviteShareUrl,
  P2PConnectionStatus,
  P2PRole,
} from '../p2p/p2pProtocol';

export interface P2PLobbyModalProps {
  isOpen: boolean;
  initialOfferCode?: string | null;
  selectedDeckName: string;
  deckCardCount: number;
  sideboardCardCount: number;
  status: P2PConnectionStatus;
  statusDetail: string;
  errorText: string | null;
  playerName: string;
  onChangePlayerName: (name: string) => void;
  hostOfferCode: string;
  guestAnswerCode: string;
  remotePeerPreview: { playerName: string; deckName: string } | null;
  onCreateOffer: () => Promise<void>;
  onAcceptAnswer: (answerCode: string) => Promise<void>;
  onJoinWithOffer: (offerCode: string) => Promise<void>;
  onResetSession: () => void;
  onClose: () => void;
}

export const P2PLobbyModal: React.FC<P2PLobbyModalProps> = ({
  isOpen,
  initialOfferCode,
  selectedDeckName,
  deckCardCount,
  sideboardCardCount,
  status,
  statusDetail,
  errorText,
  playerName,
  onChangePlayerName,
  hostOfferCode,
  guestAnswerCode,
  remotePeerPreview,
  onCreateOffer,
  onAcceptAnswer,
  onJoinWithOffer,
  onResetSession,
  onClose,
}) => {
  const [tab, setTab] = useState<P2PRole>(() =>
    initialOfferCode ? 'guest' : 'host'
  );
  const [answerInput, setAnswerInput] = useState('');
  const [offerInput, setOfferInput] = useState(initialOfferCode ?? '');
  const [copiedField, setCopiedField] = useState<
    'offer' | 'link' | 'answer' | null
  >(null);

  useEffect(() => {
    if (initialOfferCode) {
      setTab('guest');
      setOfferInput(initialOfferCode);
    }
  }, [initialOfferCode]);

  if (!isOpen) return null;

  const isBusy = status === 'gathering' || status === 'connecting';

  const copyText = async (
    value: string,
    field: 'offer' | 'link' | 'answer'
  ) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const shareUrl =
    hostOfferCode && typeof window !== 'undefined'
      ? buildInviteShareUrl(
          `${window.location.origin}${window.location.pathname}`,
          hostOfferCode
        )
      : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Direct P2P Multiplayer Lobby"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/82 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl max-h-[92dvh] rounded-t-2xl sm:rounded-xl bg-[#131824] border-t sm:border border-slate-700 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-800">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-50">
              Direct P2P Multiplayer
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Serverless WebRTC DataChannel — moves sync directly device-to-device with zero game server.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap"
          >
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Player Identity & Deck Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-[#0c1018] border border-slate-800 p-3">
            <div>
              <label
                htmlFor="p2p-player-name"
                className="block text-[11px] font-medium text-slate-400 mb-1"
              >
                Your Display Name
              </label>
              <input
                id="p2p-player-name"
                type="text"
                maxLength={32}
                value={playerName}
                onChange={(e) => onChangePlayerName(e.target.value)}
                placeholder="Planeswalker"
                className="w-full min-h-[38px] rounded-md bg-[#111723] border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="flex flex-col justify-center">
              <div className="text-[11px] font-medium text-slate-400">
                Active Deck
              </div>
              <div className="text-xs font-bold text-amber-300 truncate mt-0.5">
                {selectedDeckName}
              </div>
              <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                {deckCardCount} main
                {sideboardCardCount > 0 ? ` · ${sideboardCardCount} sideboard` : ''}
              </div>
            </div>
          </div>

          {/* Role Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#0b0e15] border border-slate-800">
            <button
              type="button"
              data-testid="p2p-tab-host"
              onClick={() => {
                if (tab !== 'host') {
                  onResetSession();
                  setTab('host');
                }
              }}
              className={`min-h-[40px] py-2 px-3 rounded-md text-xs font-semibold transition-colors ${
                tab === 'host'
                  ? 'bg-amber-500 text-slate-950 shadow'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Host Match (Seat 1)
            </button>
            <button
              type="button"
              data-testid="p2p-tab-guest"
              onClick={() => {
                if (tab !== 'guest') {
                  onResetSession();
                  setTab('guest');
                }
              }}
              className={`min-h-[40px] py-2 px-3 rounded-md text-xs font-semibold transition-colors ${
                tab === 'guest'
                  ? 'bg-cyan-400 text-slate-950 shadow'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Join Host (Seat 2)
            </button>
          </div>

          {/* HOST FLOW */}
          {tab === 'host' ? (
            <div className="space-y-3.5">
              <div className="rounded-lg bg-[#0d121d] border border-slate-800 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-100">
                    Step 1 · Create Direct Invite Code
                  </span>
                  <button
                    type="button"
                    data-testid="p2p-create-offer-btn"
                    disabled={isBusy}
                    onClick={() => {
                      void onCreateOffer();
                    }}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs whitespace-nowrap"
                  >
                    {status === 'gathering'
                      ? 'Gathering ICE…'
                      : hostOfferCode
                      ? 'Regenerate Code'
                      : 'Generate Invite Code'}
                  </button>
                </div>

                {hostOfferCode && (
                  <div className="space-y-2">
                    <textarea
                      readOnly
                      data-testid="p2p-offer-output"
                      aria-label="Host Invite Code"
                      rows={3}
                      value={hostOfferCode}
                      onFocus={(e) => e.currentTarget.select()}
                      className="w-full rounded-md bg-slate-950 border border-amber-500/40 p-2 font-mono text-[10px] text-amber-200 break-all resize-none"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="p2p-copy-offer-btn"
                        onClick={() => {
                          void copyText(hostOfferCode, 'offer');
                        }}
                        className="min-h-[34px] px-3 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100"
                      >
                        {copiedField === 'offer'
                          ? 'Copied Invite Code!'
                          : 'Copy Invite Code'}
                      </button>
                      {shareUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            void copyText(shareUrl, 'link');
                          }}
                          className="min-h-[34px] px-3 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300"
                        >
                          {copiedField === 'link'
                            ? 'Copied Share Link!'
                            : 'Copy Share Link'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-lg bg-[#0d121d] border border-slate-800 p-3.5 space-y-2.5">
                <label
                  htmlFor="p2p-answer-input"
                  className="block text-xs font-bold text-slate-100"
                >
                  Step 2 · Paste Guest&apos;s Answer Code
                </label>
                <textarea
                  id="p2p-answer-input"
                  data-testid="p2p-answer-input"
                  rows={3}
                  disabled={!hostOfferCode || isBusy}
                  value={answerInput}
                  onChange={(e) => setAnswerInput(e.target.value)}
                  placeholder={
                    hostOfferCode
                      ? 'Paste the AF1:... Answer Code sent back by your opponent…'
                      : 'Generate an Invite Code above first.'
                  }
                  className="w-full rounded-md bg-slate-950 border border-slate-700 disabled:opacity-45 p-2 font-mono text-[10px] text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-400 resize-none"
                />
                <button
                  type="button"
                  data-testid="p2p-connect-answer-btn"
                  disabled={!hostOfferCode || !answerInput.trim() || isBusy}
                  onClick={() => {
                    void onAcceptAnswer(answerInput);
                  }}
                  className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-bold text-xs transition-colors"
                >
                  {status === 'connecting'
                    ? 'Connecting Peer…'
                    : 'Connect & Start P2P Match'}
                </button>
              </div>
            </div>
          ) : (
            /* GUEST FLOW */
            <div className="space-y-3.5">
              <div className="rounded-lg bg-[#0d121d] border border-slate-800 p-3.5 space-y-2.5">
                <label
                  htmlFor="p2p-offer-input"
                  className="block text-xs font-bold text-slate-100"
                >
                  Step 1 · Paste Host&apos;s Invite Code (or Invite Link)
                </label>
                <textarea
                  id="p2p-offer-input"
                  data-testid="p2p-offer-input"
                  rows={3}
                  disabled={isBusy}
                  value={offerInput}
                  onChange={(e) => setOfferInput(e.target.value)}
                  placeholder="Paste the Host's AF1:... Invite Code or full share link here…"
                  className="w-full rounded-md bg-slate-950 border border-slate-700 p-2 font-mono text-[10px] text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 resize-none"
                />
                <button
                  type="button"
                  data-testid="p2p-generate-answer-btn"
                  disabled={!offerInput.trim() || status === 'gathering'}
                  onClick={() => {
                    void onJoinWithOffer(offerInput);
                  }}
                  className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold text-xs transition-colors"
                >
                  {status === 'gathering'
                    ? 'Gathering ICE…'
                    : 'Generate Answer Code'}
                </button>
              </div>

              {guestAnswerCode && (
                <div className="rounded-lg bg-[#0d121d] border border-cyan-500/40 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-cyan-200">
                      Step 2 · Send This Answer Code Back to Host
                    </span>
                    <button
                      type="button"
                      data-testid="p2p-copy-answer-btn"
                      onClick={() => {
                        void copyText(guestAnswerCode, 'answer');
                      }}
                      className="min-h-[32px] px-3 py-1 rounded-md bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs whitespace-nowrap"
                    >
                      {copiedField === 'answer'
                        ? 'Copied Answer!'
                        : 'Copy Answer Code'}
                    </button>
                  </div>
                  {remotePeerPreview && (
                    <div className="text-[11px] text-slate-300">
                      Host: <strong className="text-amber-300">{remotePeerPreview.playerName}</strong> ·{' '}
                      <span className="text-slate-400">{remotePeerPreview.deckName}</span>
                    </div>
                  )}
                  <textarea
                    readOnly
                    data-testid="p2p-answer-output"
                    aria-label="Guest Answer Code"
                    rows={3}
                    value={guestAnswerCode}
                    onFocus={(e) => e.currentTarget.select()}
                    className="w-full rounded-md bg-slate-950 border border-cyan-500/40 p-2 font-mono text-[10px] text-cyan-200 break-all resize-none"
                  />
                  <p className="text-[11px] text-slate-400">
                    Waiting for Host to paste this code and connect — the playtable launches automatically once the direct WebRTC channel opens.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Status & Error Banner */}
          {errorText && (
            <div
              role="alert"
              className="rounded-lg bg-rose-950/80 border border-rose-500/60 px-3 py-2 text-xs text-rose-200"
            >
              {errorText}
            </div>
          )}
          {!errorText && statusDetail && (
            <div className="rounded-lg bg-slate-900/90 border border-slate-800 px-3 py-2 text-xs text-slate-300 flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  status === 'connected'
                    ? 'bg-emerald-400'
                    : status === 'gathering' || status === 'connecting'
                    ? 'bg-amber-400 animate-pulse'
                    : status === 'error' || status === 'disconnected'
                    ? 'bg-rose-400'
                    : 'bg-slate-500'
                }`}
              />
              <span>{statusDetail}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
