import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_EDGE_MARGIN,
  clampAssistantHeight,
  clampAssistantWidth,
  computeAssistantResize,
  DEFAULT_ASSISTANT_HEIGHT,
  DEFAULT_ASSISTANT_WIDTH,
  MIN_ASSISTANT_HEIGHT,
  MIN_ASSISTANT_WIDTH,
} from './assistantBubbleGeometry.js';

describe('assistantBubbleGeometry', () => {
  it('clamps width and height within min and viewport/stage bounds', () => {
    expect(clampAssistantWidth(100, { viewportWidth: 1440, stageWidth: 1200 })).toBe(MIN_ASSISTANT_WIDTH);
    expect(clampAssistantWidth(2000, { viewportWidth: 1440, stageWidth: 1200 })).toBe(1007);
    expect(clampAssistantWidth(DEFAULT_ASSISTANT_WIDTH, { viewportWidth: 1440, stageWidth: 1200 })).toBe(440);

    expect(clampAssistantHeight(200, { viewportHeight: 900, stageHeight: 800 })).toBe(MIN_ASSISTANT_HEIGHT);
    expect(clampAssistantHeight(2000, { viewportHeight: 900, stageHeight: 800 })).toBe(765);
    expect(clampAssistantHeight(DEFAULT_ASSISTANT_HEIGHT, { viewportHeight: 900, stageHeight: 800 })).toBe(
      640,
    );
  });

  it('resizes from west/north edges without shifting right/bottom offset', () => {
    const res = computeAssistantResize({
      dir: 'nw',
      dx: -60,
      dy: -40,
      startWidth: 440,
      startHeight: 640,
      startRight: 18,
      startBottom: 18,
      viewportWidth: 1440,
      viewportHeight: 900,
      stageWidth: 1200,
      stageHeight: 800,
    });
    expect(res).toEqual({
      width: 500,
      height: 680,
      right: 18,
      bottom: 18,
    });
  });

  it('resizes from east/south edges and adjusts right/bottom offset to keep top-left anchored', () => {
    const res = computeAssistantResize({
      dir: 'se',
      dx: 40,
      dy: 30,
      startWidth: 440,
      startHeight: 640,
      startRight: 100,
      startBottom: 80,
      viewportWidth: 1440,
      viewportHeight: 900,
      stageWidth: 1200,
      stageHeight: 800,
    });
    expect(res).toEqual({
      width: 480,
      height: 670,
      right: 60,
      bottom: 50,
    });
  });

  it('prevents east/south resize from pushing card past stage margin', () => {
    const res = computeAssistantResize({
      dir: 'se',
      dx: 200,
      dy: 200,
      startWidth: 440,
      startHeight: 640,
      startRight: 30,
      startBottom: 24,
      viewportWidth: 1440,
      viewportHeight: 900,
      stageWidth: 1200,
      stageHeight: 800,
    });
    expect(res.right).toBe(ASSISTANT_EDGE_MARGIN);
    expect(res.bottom).toBe(ASSISTANT_EDGE_MARGIN);
    expect(res.width).toBe(440 + (30 - ASSISTANT_EDGE_MARGIN));
    expect(res.height).toBe(640 + (24 - ASSISTANT_EDGE_MARGIN));
  });
});
