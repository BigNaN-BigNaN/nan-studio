export const ASSISTANT_WIDTH_STORAGE_KEY = 'nan-studio:plan-assistant-width:v1';
export const ASSISTANT_HEIGHT_STORAGE_KEY = 'nan-studio:plan-assistant-height:v1';

export const DEFAULT_ASSISTANT_WIDTH = 440;
export const DEFAULT_ASSISTANT_HEIGHT = 640;
export const MIN_ASSISTANT_WIDTH = 340;
export const MIN_ASSISTANT_HEIGHT = 380;
export const ASSISTANT_EDGE_MARGIN = 12;

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface AssistantBubbleBoundsInput {
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly stageWidth?: number;
  readonly stageHeight?: number;
}

export function clampAssistantWidth(width: number, bounds?: AssistantBubbleBoundsInput): number {
  const maxByViewport =
    bounds?.viewportWidth !== undefined
      ? Math.max(MIN_ASSISTANT_WIDTH, Math.floor(bounds.viewportWidth * 0.7))
      : DEFAULT_ASSISTANT_WIDTH * 2;
  const maxByStage =
    bounds?.stageWidth !== undefined
      ? Math.max(MIN_ASSISTANT_WIDTH, Math.floor(bounds.stageWidth - ASSISTANT_EDGE_MARGIN * 2))
      : maxByViewport;
  const maxAllowed = Math.max(MIN_ASSISTANT_WIDTH, Math.min(maxByViewport, maxByStage));
  const safe = Number.isFinite(width) ? width : DEFAULT_ASSISTANT_WIDTH;
  return Math.max(MIN_ASSISTANT_WIDTH, Math.min(Math.round(safe), maxAllowed));
}

export function clampAssistantHeight(height: number, bounds?: AssistantBubbleBoundsInput): number {
  const maxByViewport =
    bounds?.viewportHeight !== undefined
      ? Math.max(MIN_ASSISTANT_HEIGHT, Math.floor(bounds.viewportHeight * 0.85))
      : DEFAULT_ASSISTANT_HEIGHT * 2;
  const maxByStage =
    bounds?.stageHeight !== undefined
      ? Math.max(MIN_ASSISTANT_HEIGHT, Math.floor(bounds.stageHeight - ASSISTANT_EDGE_MARGIN * 2))
      : maxByViewport;
  const maxAllowed = Math.max(MIN_ASSISTANT_HEIGHT, Math.min(maxByViewport, maxByStage));
  const safe = Number.isFinite(height) ? height : DEFAULT_ASSISTANT_HEIGHT;
  return Math.max(MIN_ASSISTANT_HEIGHT, Math.min(Math.round(safe), maxAllowed));
}

export interface ComputeAssistantResizeInput {
  readonly dir: ResizeDirection;
  readonly dx: number;
  readonly dy: number;
  readonly startWidth: number;
  readonly startHeight: number;
  readonly startRight: number;
  readonly startBottom: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly stageWidth?: number;
  readonly stageHeight?: number;
}

export interface AssistantResizeResult {
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
}

export function computeAssistantResize(input: ComputeAssistantResizeInput): AssistantResizeResult {
  const { dir, dx, dy, startWidth, startHeight, startRight, startBottom } = input;
  const bounds: AssistantBubbleBoundsInput = {
    ...(input.viewportWidth !== undefined ? { viewportWidth: input.viewportWidth } : {}),
    ...(input.viewportHeight !== undefined ? { viewportHeight: input.viewportHeight } : {}),
    ...(input.stageWidth !== undefined ? { stageWidth: input.stageWidth } : {}),
    ...(input.stageHeight !== undefined ? { stageHeight: input.stageHeight } : {}),
  };

  let width = startWidth;
  let right = startRight;
  if (dir.includes('w')) {
    const maxByRightEdge =
      input.stageWidth !== undefined
        ? Math.max(MIN_ASSISTANT_WIDTH, Math.floor(input.stageWidth - startRight - ASSISTANT_EDGE_MARGIN))
        : undefined;
    const rawWidth = startWidth - dx;
    const clamped = clampAssistantWidth(rawWidth, bounds);
    width = maxByRightEdge !== undefined ? Math.min(clamped, maxByRightEdge) : clamped;
    width = Math.max(MIN_ASSISTANT_WIDTH, width);
  } else if (dir.includes('e')) {
    const maxByLeftEdge = Math.max(
      MIN_ASSISTANT_WIDTH,
      Math.floor(startWidth + startRight - ASSISTANT_EDGE_MARGIN),
    );
    const rawWidth = startWidth + dx;
    const clamped = clampAssistantWidth(rawWidth, bounds);
    width = Math.max(MIN_ASSISTANT_WIDTH, Math.min(clamped, maxByLeftEdge));
    right = Math.max(ASSISTANT_EDGE_MARGIN, Math.round(startRight - (width - startWidth)));
  }

  let height = startHeight;
  let bottom = startBottom;
  if (dir.includes('n')) {
    const maxByBottomEdge =
      input.stageHeight !== undefined
        ? Math.max(MIN_ASSISTANT_HEIGHT, Math.floor(input.stageHeight - startBottom - ASSISTANT_EDGE_MARGIN))
        : undefined;
    const rawHeight = startHeight - dy;
    const clamped = clampAssistantHeight(rawHeight, bounds);
    height = maxByBottomEdge !== undefined ? Math.min(clamped, maxByBottomEdge) : clamped;
    height = Math.max(MIN_ASSISTANT_HEIGHT, height);
  } else if (dir.includes('s')) {
    const maxByTopEdge = Math.max(
      MIN_ASSISTANT_HEIGHT,
      Math.floor(startHeight + startBottom - ASSISTANT_EDGE_MARGIN),
    );
    const rawHeight = startHeight + dy;
    const clamped = clampAssistantHeight(rawHeight, bounds);
    height = Math.max(MIN_ASSISTANT_HEIGHT, Math.min(clamped, maxByTopEdge));
    bottom = Math.max(ASSISTANT_EDGE_MARGIN, Math.round(startBottom - (height - startHeight)));
  }

  return { width, height, right, bottom };
}
