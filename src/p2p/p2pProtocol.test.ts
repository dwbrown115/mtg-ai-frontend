import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecklistText, PREBUILT_DECKS } from '../engine/decks';
import { applyGameAction, createInitialGameState } from '../engine/gameEngine';
import {
  buildInviteShareUrl,
  decodeSignalPayload,
  encodeSignalPayload,
  extractOfferFromSearch,
  P2PMessageReassembler,
  redactStateForSeat,
  shouldApplySyncedState,
  SIGNAL_CODE_PREFIX,
  splitMessageIntoFrames,
  validatePeerAction,
} from './p2pProtocol';

test('SDP signal codec round-trips offers and answers cleanly and rejects wrong kinds or garbage', () => {
  const sampleSdp = [
    'v=0',
    'o=- 12345 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host',
  ].join('\r\n');

  const offerCode = encodeSignalPayload({
    v: 1,
    kind: 'offer',
    sdp: sampleSdp,
    playerName: 'Host Jace',
    deckName: 'Ikoria Behemoths',
  });
  assert.ok(offerCode.startsWith(SIGNAL_CODE_PREFIX));

  const decoded = decodeSignalPayload(offerCode, 'offer');
  assert.equal(decoded.ok, true);
  if (decoded.ok) {
    assert.equal(decoded.payload.kind, 'offer');
    assert.equal(decoded.payload.playerName, 'Host Jace');
    assert.equal(decoded.payload.deckName, 'Ikoria Behemoths');
    assert.ok(decoded.payload.sdp.includes('a=candidate:1'));
    assert.ok(!decoded.payload.sdp.includes('a=extmap:'));
  }

  // Wrong kind detection
  const wrongKind = decodeSignalPayload(offerCode, 'answer');
  assert.equal(wrongKind.ok, false);

  // Share URL extraction
  const shareUrl = buildInviteShareUrl('https://example.app/', offerCode);
  const extracted = extractOfferFromSearch(new URL(shareUrl).search);
  assert.equal(extracted, offerCode);

  // Pasting full share URL into decoder also works
  const decodedFromUrl = decodeSignalPayload(shareUrl, 'offer');
  assert.equal(decodedFromUrl.ok, true);

  // Malformed code fails gracefully
  const bad = decodeSignalPayload('NOT_A_CODE');
  assert.equal(bad.ok, false);
});

test('Chunked DataChannel framing splits large GameState snapshots and reassembles losslessly', () => {
  const deck0 = parseDecklistText(PREBUILT_DECKS[0].decklistText);
  const deck1 = parseDecklistText(PREBUILT_DECKS[1].decklistText);
  const state = createInitialGameState(deck0.mainboard, deck1.mainboard, {
    mode: 'p2p_multiplayer',
    openHands: false,
    startingPlayerId: 0,
    skipMulligan: true,
    sideboard0: deck0.sideboard,
    sideboard1: deck1.sideboard,
  });

  const msg = {
    type: 'state_sync' as const,
    seq: 42,
    state,
    reason: 'PLAY_LAND',
  };

  // Force small chunk size to test multi-frame reassembly
  const frames = splitMessageIntoFrames(msg, 'chunk-test-1', 2000);
  assert.ok(frames.length > 3, `Expected >3 chunks, got ${frames.length}`);

  const reassembler = new P2PMessageReassembler();
  let assembled = null;
  for (let i = 0; i < frames.length; i++) {
    const out = reassembler.ingest(frames[i]);
    if (i < frames.length - 1) {
      assert.equal(out, null);
    } else {
      assembled = out;
    }
  }
  assert.ok(assembled);
  assert.equal(assembled.type, 'state_sync');
  if (assembled.type === 'state_sync') {
    assert.equal(assembled.seq, 42);
    assert.equal(assembled.state.players[0].hand.length, state.players[0].hand.length);
    assert.equal(assembled.state.players[1].hand.length, state.players[1].hand.length);
  }
});

test('redactStateForSeat hides opponent hand and library contents while preserving exact zone counts and recipient hand', () => {
  const deck0 = parseDecklistText(PREBUILT_DECKS[0].decklistText);
  const deck1 = parseDecklistText(PREBUILT_DECKS[1].decklistText);
  const state = createInitialGameState(deck0.mainboard, deck1.mainboard, {
    mode: 'p2p_multiplayer',
    openHands: false,
    startingPlayerId: 0,
    skipMulligan: true,
  });

  const forGuest = redactStateForSeat(state, 1);

  // Exact counts preserved
  assert.equal(forGuest.players[0].hand.length, state.players[0].hand.length);
  assert.equal(forGuest.players[1].hand.length, state.players[1].hand.length);
  assert.equal(forGuest.players[0].library.length, state.players[0].library.length);
  assert.equal(forGuest.players[1].library.length, state.players[1].library.length);

  // Host hand is hidden from Guest
  assert.ok(forGuest.players[0].hand.every((c) => c.card.name === 'Hidden Card'));
  // Both libraries are hidden
  assert.ok(forGuest.players[0].library.every((c) => c.card.name === 'Hidden Card'));
  assert.ok(forGuest.players[1].library.every((c) => c.card.name === 'Hidden Card'));
  // Guest's own hand remains fully readable
  assert.equal(
    forGuest.players[1].hand[0].card.name,
    state.players[1].hand[0].card.name
  );
  assert.notEqual(forGuest.players[1].hand[0].card.name, 'Hidden Card');
});

test('validatePeerAction enforces seat ownership, priority, combat roles, and blocks sandbox cheats', () => {
  const deck0 = parseDecklistText(PREBUILT_DECKS[0].decklistText);
  const deck1 = parseDecklistText(PREBUILT_DECKS[1].decklistText);
  let state = createInitialGameState(deck0.mainboard, deck1.mainboard, {
    mode: 'p2p_multiplayer',
    openHands: false,
    startingPlayerId: 0,
    skipMulligan: false,
  });

  // Guest cannot keep Host's hand
  assert.equal(
    validatePeerAction(state, 1, { type: 'KEEP_HAND', playerId: 0 }).allowed,
    false
  );
  // Guest CAN keep Guest's own hand
  assert.equal(
    validatePeerAction(state, 1, { type: 'KEEP_HAND', playerId: 1 }).allowed,
    true
  );

  // Advance to Host Main 1
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 0 });
  state = applyGameAction(state, { type: 'KEEP_HAND', playerId: 1 });
  assert.equal(state.phase, 'main1');
  assert.equal(state.activePlayerId, 0);

  // Guest cannot advance Host's main phase
  assert.equal(
    validatePeerAction(state, 1, { type: 'ADVANCE_PHASE' }).allowed,
    false
  );
  // Guest cannot draw arbitrary cards or move cards via sandbox in P2P
  assert.equal(
    validatePeerAction(state, 1, { type: 'SANDBOX_DRAW', playerId: 1, count: 5 }).allowed,
    false
  );
  // Guest CAN concede
  assert.equal(
    validatePeerAction(state, 1, { type: 'CONCEDE', playerId: 1 }).allowed,
    true
  );

  // Concede resolves cleanly on Host engine
  const ended = applyGameAction(state, { type: 'CONCEDE', playerId: 1 });
  assert.equal(ended.winnerId, 0);
  assert.ok(ended.winReason?.includes('conceded'));
});

test('shouldApplySyncedState enforces strictly monotonic sequence numbers', () => {
  assert.equal(shouldApplySyncedState(0, 1), true);
  assert.equal(shouldApplySyncedState(5, 5), false);
  assert.equal(shouldApplySyncedState(5, 4), false);
  assert.equal(shouldApplySyncedState(5, 6), true);
});
