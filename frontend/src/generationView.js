// The tree viewport shows a fixed number of generation rows without removing
// any generations from the scene. These measurements mirror App.css:
// .spouse-generation is 126px tall, .spouse-tree has a 92px row gap and 26px
// top padding, and .tree-scroll has 10px/24px vertical padding.
export const GENERATION_ROW_HEIGHT = 126;
export const GENERATION_ROW_GAP = 92;
const TREE_TOP_PADDING = 26;
const TREE_SCROLL_PADDING = 34;
// Native scrollbars and fractional zoom can shave a few pixels off the
// viewport. Keep this below the 92px row gap so the next generation still
// does not peek into the selected window.
const TREE_VIEWPORT_SLACK = 32;

export function visibleGenerationCount(generationDepth, zoom) {
  if (generationDepth !== 'auto') {
    const numeric = Number(generationDepth);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
  }
  if (zoom >= 1) return 4;
  if (zoom >= 0.8) return 5;
  if (zoom >= 0.6) return 6;
  if (zoom >= 0.4) return 8;
  return 0;
}

export function generationViewportHeight(
  count,
  rowHeight = GENERATION_ROW_HEIGHT
) {
  if (!count || count <= 0) return undefined;
  return (
    TREE_TOP_PADDING +
    count * Math.max(GENERATION_ROW_HEIGHT, rowHeight || 0) +
    (count - 1) * GENERATION_ROW_GAP +
    TREE_SCROLL_PADDING +
    TREE_VIEWPORT_SLACK
  );
}

export function generationWindowStart(rowIndex, totalRows, count) {
  if (!count || count <= 0 || totalRows <= 0) return 0;
  if (totalRows <= count) return 0;
  const start = rowIndex - Math.floor((count - 1) / 2);
  return Math.max(0, Math.min(start, totalRows - count));
}
