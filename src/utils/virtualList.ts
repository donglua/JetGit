export interface ChunkRange {
  startChunk: number;
  endChunk: number;
  start: number;
  end: number;
}

export function computeVisibleRange(scrollTop: number, viewportHeight: number, rowHeight: number, count: number, overscan = 8): { start: number; end: number } {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.min(count - 1, Math.floor(Math.max(0, scrollTop) / rowHeight));
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1;
  return { start: Math.min(count, Math.max(0, first - overscan)), end: Math.min(count, first + visible + overscan) };
}

/**
 * Computes a chunk-aligned virtual window with hysteresis so mounted chunks stay
 * stationary at fixed document offsets and do not shift or re-render on every row scroll.
 */
export function computeChunkedRange(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  count: number,
  chunkSize = 10,
  overscanChunks = 2,
  previous?: ChunkRange | null,
): ChunkRange {
  if (count <= 0 || rowHeight <= 0 || chunkSize <= 0) {
    if (previous && previous.startChunk === 0 && previous.endChunk === 0 && previous.start === 0 && previous.end === 0) {
      return previous;
    }
    return { startChunk: 0, endChunk: 0, start: 0, end: 0 };
  }

  const totalChunks = Math.ceil(count / chunkSize);
  const firstRow = Math.min(count - 1, Math.floor(Math.max(0, scrollTop) / rowHeight));
  const visibleRows = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1;
  const lastRow = Math.min(count - 1, firstRow + visibleRows - 1);
  const visStartChunk = Math.floor(firstRow / chunkSize);
  const visEndChunk = Math.min(totalChunks, Math.floor(lastRow / chunkSize) + 1);

  if (previous && previous.endChunk > previous.startChunk && previous.endChunk <= totalChunks) {
    const minBuffer = Math.min(1, overscanChunks);
    const expectedEnd = Math.min(count, previous.endChunk * chunkSize);
    const maxSpan = (visEndChunk - visStartChunk) + overscanChunks * 2 + 2;
    const topSafe = previous.startChunk === 0 || visStartChunk - previous.startChunk >= minBuffer;
    const bottomSafe = previous.endChunk === totalChunks || previous.endChunk - visEndChunk >= minBuffer;
    const spanSafe = previous.endChunk - previous.startChunk <= maxSpan;
    if (previous.end === expectedEnd && topSafe && bottomSafe && spanSafe) {
      return previous;
    }
  }

  const startChunk = Math.max(0, visStartChunk - overscanChunks);
  const endChunk = Math.min(totalChunks, visEndChunk + overscanChunks);
  const start = startChunk * chunkSize;
  const end = Math.min(count, endChunk * chunkSize);
  if (
    previous &&
    previous.startChunk === startChunk &&
    previous.endChunk === endChunk &&
    previous.start === start &&
    previous.end === end
  ) {
    return previous;
  }
  return { startChunk, endChunk, start, end };
}

export function shouldLoadMore(end: number, count: number, threshold = 20): boolean {
  return count > 0 && count - end <= threshold;
}

export function scrollTopToReveal(index: number, rowHeight: number, scrollTop: number, viewportHeight: number): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewportHeight) return bottom - viewportHeight;
  return scrollTop;
}
