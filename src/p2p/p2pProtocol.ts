import {
  AtomicCard,
  CardInstance,
  GameAction,
  GameState,
  MatchFormat,
} from '../engine/types';

export type P2PRole = 'host' | 'guest';

export type P2PConnectionStatus =
  | 'idle'
  | 'gathering'
  | 'waiting_answer'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface P2PSignalPayload {
  v: 1;
  kind: 'offer' | 'answer';
  sdp: string;
  playerName: string;
  deckName: string;
  sessionId?: string;
}

export interface P2PDeckSubmission {
  playerName: string;
  deckName: string;
  decklistText: string;
  customCards?: AtomicCard[];
}

export type P2PWireMessage =
  | {
      type: 'hello';
      role: P2PRole;
      submission: P2PDeckSubmission;
      matchFormat?: MatchFormat;
    }
  | {
      type: 'state_sync';
      seq: number;
      state: GameState;
      reason?: string;
    }
  | {
      type: 'series_sync';
      format: MatchFormat;
      gameNumber: number;
      wins: [number, number];
      lastGameLoserId: 0 | 1 | null;
      nextStartingPlayerId: 0 | 1;
      matchWinnerId: 0 | 1 | null;
      inSideboarding: boolean;
      sideboardReady: [boolean, boolean];
    }
  | {
      type: 'sideboard_ready';
      fromSeat: 0 | 1;
      submission: P2PDeckSubmission;
      chosenStarter?: 0 | 1;
    }
  | {
      type: 'action_request';
      actionId: string;
      action: GameAction;
    }
  | {
      type: 'action_rejected';
      actionId: string;
      reason: string;
    }
  | {
      type: 'rematch_request';
      fromSeat: 0 | 1;
    }
  | {
      type: 'emote';
      fromSeat: 0 | 1;
      text: string;
    }
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'pong';
      ts: number;
    };

export interface P2PChunkFrame {
  __afChunk: 1;
  id: string;
  index: number;
  total: number;
  data: string;
}

export const SIGNAL_CODE_PREFIX = 'AF1:';
export const MAX_DATACHANNEL_CHUNK_BYTES = 12000;

/**
 * Compact UTF-8 safe base64url encoding that works in both browser & Node.js.
 */
function utf8ToBase64Url(text: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64url: string): string {
  const normalized = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(padded, 'base64').toString('utf8');
  }
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Strip non-essential SDP lines (keeping ICE/DTLS/SCTP data-channel essentials)
 * so manual copy-paste invite codes stay as compact as possible.
 */
export function compactSdpForDataChannel(sdp: string): string {
  const lines = sdp.replace(/\r\n/g, '\n').split('\n');
  const kept = lines.filter((line) => {
    if (!line.trim()) return false;
    // Preserve all session/media/ICE/fingerprint/sctp lines; drop verbose extmap/rtpmap if any
    if (line.startsWith('a=extmap:')) return false;
    return true;
  });
  return kept.join('\r\n') + '\r\n';
}

export function encodeSignalPayload(payload: P2PSignalPayload): string {
  const cleaned: P2PSignalPayload = {
    v: 1,
    kind: payload.kind,
    sdp: compactSdpForDataChannel(payload.sdp),
    playerName: payload.playerName.trim().slice(0, 32) || 'Planeswalker',
    deckName: payload.deckName.trim().slice(0, 48) || 'Deck',
    ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
  };
  return `${SIGNAL_CODE_PREFIX}${utf8ToBase64Url(JSON.stringify(cleaned))}`;
}

export function decodeSignalPayload(
  rawInput: string,
  expectedKind?: 'offer' | 'answer'
): { ok: true; payload: P2PSignalPayload } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste an invite or answer code first.' };
  }

  let token = trimmed;
  // Also allow pasting a full share URL containing ?p2p_offer=...
  if (token.startsWith('http://') || token.startsWith('https://')) {
    try {
      const url = new URL(token);
      const fromQuery = url.searchParams.get('p2p_offer');
      if (fromQuery) token = fromQuery.trim();
    } catch {
      return { ok: false, error: 'That URL could not be parsed.' };
    }
  }

  if (!token.startsWith(SIGNAL_CODE_PREFIX)) {
    return {
      ok: false,
      error: `Invalid code format — expected a code starting with "${SIGNAL_CODE_PREFIX}".`,
    };
  }

  try {
    const json = base64UrlToUtf8(token.slice(SIGNAL_CODE_PREFIX.length));
    const parsed = JSON.parse(json) as Partial<P2PSignalPayload>;
    if (
      parsed.v !== 1 ||
      (parsed.kind !== 'offer' && parsed.kind !== 'answer') ||
      typeof parsed.sdp !== 'string' ||
      !parsed.sdp.includes('v=0')
    ) {
      return { ok: false, error: 'Code payload is incomplete or corrupted.' };
    }
    if (expectedKind && parsed.kind !== expectedKind) {
      return {
        ok: false,
        error:
          expectedKind === 'offer'
            ? 'This is a Guest Answer Code. Paste the Host Invite Code instead.'
            : 'This is a Host Invite Code. Paste the Guest Answer Code instead.',
      };
    }
    return {
      ok: true,
      payload: {
        v: 1,
        kind: parsed.kind,
        sdp: parsed.sdp,
        playerName:
          typeof parsed.playerName === 'string' && parsed.playerName.trim()
            ? parsed.playerName.trim().slice(0, 32)
            : 'Planeswalker',
        deckName:
          typeof parsed.deckName === 'string' && parsed.deckName.trim()
            ? parsed.deckName.trim().slice(0, 48)
            : 'Deck',
        ...(typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
          ? { sessionId: parsed.sessionId.trim().slice(0, 32) }
          : {}),
      },
    };
  } catch {
    return {
      ok: false,
      error: 'Could not decode signal payload — make sure the entire code was copied.',
    };
  }
}

export function buildInviteShareUrl(baseHref: string, offerCode: string): string {
  try {
    const url = new URL(baseHref);
    url.searchParams.set('p2p_offer', offerCode);
    return url.toString();
  } catch {
    return offerCode;
  }
}

export function extractOfferFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const offer = params.get('p2p_offer');
    return offer && offer.startsWith(SIGNAL_CODE_PREFIX) ? offer : null;
  } catch {
    return null;
  }
}

/**
 * Split large JSON wire payloads into <=12KB WebRTC DataChannel frames for
 * cross-browser / mobile Android SCTP reliability.
 */
export function splitMessageIntoFrames(
  msg: P2PWireMessage,
  msgId: string,
  chunkSize = MAX_DATACHANNEL_CHUNK_BYTES
): string[] {
  const serialized = JSON.stringify(msg);
  if (serialized.length <= chunkSize) {
    return [serialized];
  }
  const total = Math.ceil(serialized.length / chunkSize);
  const frames: string[] = [];
  for (let i = 0; i < total; i++) {
    const frame: P2PChunkFrame = {
      __afChunk: 1,
      id: msgId,
      index: i,
      total,
      data: serialized.slice(i * chunkSize, (i + 1) * chunkSize),
    };
    frames.push(JSON.stringify(frame));
  }
  return frames;
}

export class P2PMessageReassembler {
  private readonly pending = new Map<
    string,
    { total: number; parts: string[]; received: number }
  >();

  ingest(raw: string): P2PWireMessage | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      '__afChunk' in parsed &&
      (parsed as P2PChunkFrame).__afChunk === 1
    ) {
      const frame = parsed as P2PChunkFrame;
      if (
        typeof frame.id !== 'string' ||
        typeof frame.index !== 'number' ||
        typeof frame.total !== 'number' ||
        frame.total <= 0 ||
        frame.index < 0 ||
        frame.index >= frame.total ||
        typeof frame.data !== 'string'
      ) {
        return null;
      }

      let bucket = this.pending.get(frame.id);
      if (!bucket) {
        bucket = {
          total: frame.total,
          parts: new Array<string>(frame.total).fill(''),
          received: 0,
        };
        this.pending.set(frame.id, bucket);
      }

      if (bucket.parts[frame.index] === '') {
        bucket.parts[frame.index] = frame.data;
        bucket.received += 1;
      }

      if (bucket.received === bucket.total) {
        this.pending.delete(frame.id);
        try {
          return JSON.parse(bucket.parts.join('')) as P2PWireMessage;
        } catch {
          return null;
        }
      }
      return null;
    }

    if (parsed && typeof parsed === 'object' && 'type' in parsed) {
      return parsed as P2PWireMessage;
    }
    return null;
  }

  clear(): void {
    this.pending.clear();
  }
}

const HIDDEN_CARD_STUB: AtomicCard = {
  name: 'Hidden Card',
  manaCost: '',
  manaValue: 0,
  colors: [],
  colorIdentity: [],
  type: 'Hidden',
  types: [],
  subtypes: [],
  supertypes: [],
  text: '',
  keywords: [],
};

function redactCardInstance(inst: CardInstance): CardInstance {
  return {
    ...inst,
    card: HIDDEN_CARD_STUB,
    parsedAbilities: [],
    isFaceDown: true,
    counters: {},
  };
}

/**
 * Redacts hidden zones (opponent's hand & both players' hidden library orders)
 * when syncing authoritative state to a peer seat. Preserves exact array lengths
 * and instanceIds while cutting wire payload size by ~60% and enforcing fair play.
 */
export function redactStateForSeat(
  state: GameState,
  recipientSeat: 0 | 1
): GameState {
  const opponentSeat: 0 | 1 = recipientSeat === 0 ? 1 : 0;
  const players: [GameState['players'][0], GameState['players'][1]] = [
    { ...state.players[0] },
    { ...state.players[1] },
  ];

  // Keep cards in opponent's hand visible if openHands is enabled OR that card is publicly revealed!
  if (!state.openHands) {
    players[opponentSeat] = {
      ...players[opponentSeat],
      hand: players[opponentSeat].hand.map((inst) =>
        inst.revealedToAll ? inst : redactCardInstance(inst)
      ),
    };
  }

  // If recipientSeat is actively resolving a library choice (search_library, look_top_library, scry),
  // keep those specific library cards unredacted for recipientSeat so their modal can render them.
  const recipientVisibleLibraryIds =
    state.pendingChoice && state.pendingChoice.playerId === recipientSeat
      ? new Set(state.pendingChoice.cardIds)
      : null;

  players[0] = {
    ...players[0],
    library: players[0].library.map((inst) => {
      if (inst.revealedToAll) return inst;
      if (recipientSeat === 0 && recipientVisibleLibraryIds?.has(inst.instanceId)) {
        return inst;
      }
      return redactCardInstance(inst);
    }),
  };
  players[1] = {
    ...players[1],
    library: players[1].library.map((inst) => {
      if (inst.revealedToAll) return inst;
      if (recipientSeat === 1 && recipientVisibleLibraryIds?.has(inst.instanceId)) {
        return inst;
      }
      return redactCardInstance(inst);
    }),
  };

  return {
    ...state,
    players,
  };
}

/**
 * Authoritative Host validation for incoming peer actions.
 * Prevents seat spoofing, out-of-turn priority violations, and hidden-zone cheats.
 */
export function validatePeerAction(
  state: GameState,
  senderSeat: 0 | 1,
  action: GameAction
): { allowed: true } | { allowed: false; reason: string } {
  if (state.winnerId !== null) {
    return { allowed: false, reason: 'Match is already finished.' };
  }

  // Pending choice must belong to the sender
  if (state.pendingChoice) {
    if (action.type !== 'RESOLVE_PENDING_CHOICE' && action.type !== 'CONCEDE') {
      return {
        allowed: false,
        reason: 'Waiting for pending choice resolution.',
      };
    }
    if (
      action.type === 'RESOLVE_PENDING_CHOICE' &&
      state.pendingChoice.playerId !== senderSeat
    ) {
      return {
        allowed: false,
        reason: 'That pending choice belongs to the other player.',
      };
    }
    return { allowed: true };
  }

  const defendingSeat: 0 | 1 = state.activePlayerId === 0 ? 1 : 0;

  switch (action.type) {
    case 'KEEP_HAND':
    case 'MULLIGAN':
    case 'PLAY_LAND':
    case 'CAST_SPELL':
    case 'ACTIVATE_ABILITY':
    case 'CYCLE_CARD':
    case 'SUSPEND_CARD':
    case 'FORETELL_CARD':
    case 'PLOT_CARD':
    case 'UNEARTH_CARD':
    case 'TURN_FACE_UP':
    case 'CREW_VEHICLE':
    case 'SADDLE_MOUNT':
    case 'REVEAL_CARD':
    case 'REVEAL_HAND':
    case 'CONCEDE':
    case 'SANDBOX_ROLL_DIE':
    case 'SANDBOX_ADJUST_LIFE':
    case 'SANDBOX_CREATE_TOKEN': {
      if (action.playerId !== senderSeat) {
        return {
          allowed: false,
          reason: `Cannot perform ${action.type} on behalf of the other player.`,
        };
      }
      return { allowed: true };
    }

    case 'TOGGLE_ATTACKER':
    case 'ATTACK_ALL': {
      if (state.activePlayerId !== senderSeat) {
        return {
          allowed: false,
          reason: 'Only the active player can declare attackers.',
        };
      }
      return { allowed: true };
    }

    case 'ASSIGN_BLOCKER':
    case 'PASS_BLOCKER_PRIORITY': {
      if (defendingSeat !== senderSeat) {
        return {
          allowed: false,
          reason: 'Only the defending player can assign or confirm blockers.',
        };
      }
      return { allowed: true };
    }

    case 'PASS_PRIORITY':
    case 'RESOLVE_TOP_STACK':
    case 'RESOLVE_ALL_STACK':
    case 'ADVANCE_PHASE': {
      if (state.stack.length > 0) {
        const top = state.stack[state.stack.length - 1];
        // Either player can resolve when opponent has passed or active player holds stack
        if (top.controllerId === senderSeat && state.activePlayerId !== senderSeat) {
          return {
            allowed: false,
            reason: 'Wait for opponent to respond or pass on the stack.',
          };
        }
        return { allowed: true };
      }

      if (state.phase === 'combat_blockers' && !state.blockersDeclaredPaused) {
        if (defendingSeat !== senderSeat) {
          return {
            allowed: false,
            reason: 'Waiting for defending player to confirm blockers.',
          };
        }
        return { allowed: true };
      }

      // Beginning of combat yield window allows non-active player to pass priority
      if (
        action.type === 'PASS_PRIORITY' &&
        state.phase === 'combat_attackers' &&
        !state.attackersDeclaredPaused &&
        state.combat.attackers.length === 0 &&
        !state.combatBeginPriorityPassed &&
        senderSeat !== state.activePlayerId
      ) {
        return { allowed: true };
      }

      if (state.activePlayerId === senderSeat) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: 'It is not your priority window to advance the step.',
      };
    }

    case 'SANDBOX_MODIFY_COUNTER':
    case 'SANDBOX_TOGGLE_TAP':
    case 'SANDBOX_SET_NOTE': {
      const ownBoard = state.players[senderSeat].battlefield;
      if (!ownBoard.some((p) => p.instanceId === action.instanceId)) {
        return {
          allowed: false,
          reason: 'You can only adjust permanents you control in P2P matches.',
        };
      }
      return { allowed: true };
    }

    case 'TOGGLE_PHASE_STOP':
      return { allowed: true };

    case 'COUNTER_STACK_ITEM':
    case 'TOGGLE_OPEN_HANDS':
    case 'TOGGLE_AUTO_RESOLVE':
    case 'SANDBOX_MOVE_CARD':
    case 'SANDBOX_UNTAP_ALL':
    case 'SANDBOX_MODIFY_PLAYER_COUNTER':
    case 'SANDBOX_PUMP_CARD':
    case 'SANDBOX_CLONE_PERMANENT':
    case 'SANDBOX_ADJUST_MANA':
    case 'SANDBOX_DRAW':
    case 'SANDBOX_SHUFFLE':
    case 'SANDBOX_MULLIGAN_FREE':
    case 'SANDBOX_CHANGE_CONTROLLER':
    case 'SANDBOX_TOGGLE_FACE_DOWN':
    case 'SANDBOX_SPAWN_CARD':
      return {
        allowed: false,
        reason: 'Arbitrary sandbox manipulation is disabled during P2P matches.',
      };

    default:
      return { allowed: true };
  }
}

/**
 * Pure monotonic sequence tracker for Guest state synchronization.
 */
export function shouldApplySyncedState(
  lastAppliedSeq: number,
  incomingSeq: number
): boolean {
  return Number.isFinite(incomingSeq) && incomingSeq > lastAppliedSeq;
}
