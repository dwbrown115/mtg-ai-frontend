import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_ZOOM_MAX,
  BOARD_ZOOM_MIN,
  clampBoardZoom,
  classifyViewport,
  computeDragPanScroll,
  computeFocusScrollTop,
  detectActiveFocus,
  stepBoardZoom,
} from './battlefieldLayout';

test('classifyViewport adapts cleanly across desktop, laptop, ultrawide, tablet, portrait phone, and landscape phone', () => {
  const desktop = classifyViewport(1440, 900);
  assert.equal(desktop.heightTier, 'standard');
  assert.equal(desktop.widthTier, 'desktop');
  assert.equal(desktop.aspectClass, 'landscape');
  assert.equal(desktop.cardDensity, 'standard');
  assert.equal(desktop.recommendCollapsedHand, false);

  const laptop169 = classifyViewport(1280, 720);
  assert.equal(laptop169.heightTier, 'compact');
  assert.equal(laptop169.cardDensity, 'compact');
  assert.equal(laptop169.handCardDensity, 'compact');
  assert.equal(laptop169.useCompactChrome, true);
  assert.equal(laptop169.recommendCollapsedHand, false);

  const ultrawide = classifyViewport(2560, 1080);
  assert.equal(ultrawide.widthTier, 'ultrawide');
  assert.equal(ultrawide.aspectClass, 'ultrawide');
  assert.equal(ultrawide.heightTier, 'spacious');

  const mobilePortrait = classifyViewport(390, 844);
  assert.equal(mobilePortrait.widthTier, 'mobile');
  assert.equal(mobilePortrait.aspectClass, 'portrait');
  assert.equal(mobilePortrait.cardDensity, 'mini');
  assert.equal(mobilePortrait.recommendCollapsedHand, false);

  const mobileLandscape = classifyViewport(844, 390);
  assert.equal(mobileLandscape.heightTier, 'cramped');
  assert.equal(mobileLandscape.aspectClass, 'ultrawide');
  assert.equal(mobileLandscape.cardDensity, 'mini');
  assert.equal(mobileLandscape.handCardDensity, 'mini');
  assert.equal(mobileLandscape.recommendCollapsedHand, true);

  const squareTablet = classifyViewport(768, 768);
  assert.equal(squareTablet.aspectClass, 'square');
  assert.equal(squareTablet.widthTier, 'tablet');
});

test('board zoom clamping and stepping stays within readable bounds', () => {
  assert.equal(clampBoardZoom(0.2), BOARD_ZOOM_MIN);
  assert.equal(clampBoardZoom(2.5), BOARD_ZOOM_MAX);
  assert.equal(clampBoardZoom(Number.NaN), 1);
  assert.equal(stepBoardZoom(1, 1), 1.1);
  assert.equal(stepBoardZoom(1, -1), 0.9);
  assert.equal(stepBoardZoom(BOARD_ZOOM_MIN, -1), BOARD_ZOOM_MIN);
  assert.equal(stepBoardZoom(BOARD_ZOOM_MAX, 1), BOARD_ZOOM_MAX);
});

test('focus scroll calculation and active focus detection map opponent, center, and player views accurately', () => {
  assert.equal(computeFocusScrollTop('opponent', 800, 400), 0);
  assert.equal(computeFocusScrollTop('center', 800, 400), 200);
  assert.equal(computeFocusScrollTop('player', 800, 400), 400);
  assert.equal(computeFocusScrollTop('player', 350, 400), 0);

  assert.equal(detectActiveFocus(0, 800, 400), 'opponent');
  assert.equal(detectActiveFocus(200, 800, 400), 'center');
  assert.equal(detectActiveFocus(390, 800, 400), 'player');
  assert.equal(detectActiveFocus(10, 410, 400), 'center');
});

test('drag-pan math moves opposite to pointer delta and clamps inside scrollable stage bounds', () => {
  const draggedUp = computeDragPanScroll({
    startScrollLeft: 100,
    startScrollTop: 150,
    deltaX: -60,
    deltaY: 90,
    scrollWidth: 1200,
    scrollHeight: 900,
    clientWidth: 800,
    clientHeight: 400,
  });
  assert.deepEqual(draggedUp, { scrollLeft: 160, scrollTop: 60 });

  const clampedOverflow = computeDragPanScroll({
    startScrollLeft: 380,
    startScrollTop: 480,
    deltaX: -200,
    deltaY: -200,
    scrollWidth: 1200,
    scrollHeight: 900,
    clientWidth: 800,
    clientHeight: 400,
  });
  assert.deepEqual(clampedOverflow, { scrollLeft: 400, scrollTop: 500 });

  const clampedZero = computeDragPanScroll({
    startScrollLeft: 20,
    startScrollTop: 30,
    deltaX: 100,
    deltaY: 100,
    scrollWidth: 1200,
    scrollHeight: 900,
    clientWidth: 800,
    clientHeight: 400,
  });
  assert.deepEqual(clampedZero, { scrollLeft: 0, scrollTop: 0 });
});
