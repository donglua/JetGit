import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { computeChunkedRange, scrollTopToReveal, type ChunkRange } from "../utils/virtualList";

export type VirtualScrollRequest = number | { index: number; token: number };

export interface VirtualListProps<T> {
  items: readonly T[];
  rowHeight: number;
  chunkSize?: number;
  overscanChunks?: number;
  renderRow: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string | number;
  scrollToIndex?: VirtualScrollRequest | null;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  role?: string;
  ariaLabel?: string;
  className?: string;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  emptyState?: ReactNode;
}

const EMPTY_CHUNK_RANGE: ChunkRange = { startChunk: 0, endChunk: 0, start: 0, end: 0 };

interface VirtualChunkProps<T> {
  items: readonly T[];
  startIndex: number;
  endIndex: number;
  rowHeight: number;
  renderRow: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string | number;
}

const VirtualChunk = memo(function VirtualChunk<T>({
  items,
  startIndex,
  endIndex,
  rowHeight,
  renderRow,
  getKey,
}: VirtualChunkProps<T>) {
  return (
    <div
      style={{
        position: "absolute",
        top: startIndex * rowHeight,
        left: 0,
        right: 0,
        height: (endIndex - startIndex) * rowHeight,
        contain: "layout style paint",
      }}
    >
      {items.slice(startIndex, endIndex).map((item, offset) => {
        const index = startIndex + offset;
        return <Fragment key={getKey(item, index)}>{renderRow(item, index)}</Fragment>;
      })}
    </div>
  );
}) as <T>(props: VirtualChunkProps<T>) => ReactElement;

/**
 * Chunked virtual list that mounts stationary chunk layers so WKWebView does not
 * repaint or shift rows on every scroll tick.
 */
export default function VirtualList<T>({
  items,
  rowHeight,
  chunkSize = 10,
  overscanChunks = 2,
  renderRow,
  getKey,
  scrollToIndex,
  scrollContainerRef,
  role,
  ariaLabel,
  className,
  onContextMenu,
  emptyState,
}: VirtualListProps<T>) {
  const ownRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const viewportHeightRef = useRef(400);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [range, setRange] = useState<ChunkRange>(() =>
    computeChunkedRange(0, 400, rowHeight, items.length, chunkSize, overscanChunks),
  );
  const rangeRef = useRef<ChunkRange | null>(range);
  const rafRef = useRef<number | null>(null);
  const prevScrollKeyRef = useRef<string | null>(null);

  const syncRange = useCallback((count: number) => {
    let next: ChunkRange;

    if (scrollContainerRef) {
      const scrollEl = scrollContainerRef.current;
      const trackEl = trackRef.current;
      if (scrollEl && trackEl) {
        if (scrollEl.clientHeight > 0) {
          viewportHeightRef.current = scrollEl.clientHeight;
        }
        const relativeOffsetTop =
          trackEl.getBoundingClientRect().top -
          scrollEl.getBoundingClientRect().top +
          scrollEl.scrollTop;
        const trackHeight = count * rowHeight;
        const viewportTop = scrollEl.scrollTop;
        const viewportBottom = viewportTop + scrollEl.clientHeight;
        if (
          count <= 0 ||
          rowHeight <= 0 ||
          scrollEl.clientHeight <= 0 ||
          relativeOffsetTop >= viewportBottom ||
          relativeOffsetTop + trackHeight <= viewportTop
        ) {
          next = EMPTY_CHUNK_RANGE;
        } else {
          const localScrollTop = Math.max(0, viewportTop - relativeOffsetTop);
          const effectiveViewportHeight = Math.max(
            0,
            scrollEl.clientHeight - Math.max(0, relativeOffsetTop - viewportTop),
          );
          next = computeChunkedRange(
            localScrollTop,
            effectiveViewportHeight,
            rowHeight,
            count,
            chunkSize,
            overscanChunks,
            rangeRef.current,
          );
        }
      } else {
        const scrollTop = scrollEl?.scrollTop ?? 0;
        const height = scrollEl && scrollEl.clientHeight > 0 ? scrollEl.clientHeight : viewportHeightRef.current;
        viewportHeightRef.current = height;
        next = computeChunkedRange(
          scrollTop,
          height,
          rowHeight,
          count,
          chunkSize,
          overscanChunks,
          rangeRef.current,
        );
      }
    } else {
      const ownEl = ownRef.current;
      const scrollTop = ownEl?.scrollTop ?? 0;
      const height = ownEl && ownEl.clientHeight > 0 ? ownEl.clientHeight : viewportHeightRef.current;
      viewportHeightRef.current = height;
      next = computeChunkedRange(
        scrollTop,
        height,
        rowHeight,
        count,
        chunkSize,
        overscanChunks,
        rangeRef.current,
      );
    }

    if (
      rangeRef.current &&
      next.startChunk === rangeRef.current.startChunk &&
      next.endChunk === rangeRef.current.endChunk &&
      next.start === rangeRef.current.start &&
      next.end === rangeRef.current.end
    ) {
      return;
    }
    rangeRef.current = next;
    setRange(next);
  }, [scrollContainerRef, rowHeight, chunkSize, overscanChunks]);

  const scheduleSync = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      syncRange(itemsRef.current.length);
    });
  }, [syncRange]);

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  useLayoutEffect(() => {
    syncRange(items.length);
  }, [items.length, syncRange]);

  useEffect(() => {
    const scrollEl = scrollContainerRef?.current;
    const targetEl = scrollContainerRef ? scrollEl : ownRef.current;
    if (!targetEl) return;

    const observer = new ResizeObserver(() => {
      if (targetEl.clientHeight > 0) viewportHeightRef.current = targetEl.clientHeight;
      scheduleSync();
    });
    observer.observe(targetEl);

    if (scrollContainerRef && scrollEl) {
      const observeChildren = () => {
        for (const child of Array.from(scrollEl.children)) {
          observer.observe(child);
        }
      };
      observeChildren();
      const mutationObserver = new MutationObserver(() => {
        observeChildren();
        scheduleSync();
      });
      mutationObserver.observe(scrollEl, { childList: true });
      scrollEl.addEventListener("scroll", scheduleSync, { passive: true });
      return () => {
        scrollEl.removeEventListener("scroll", scheduleSync);
        mutationObserver.disconnect();
        observer.disconnect();
      };
    }

    return () => observer.disconnect();
  }, [scrollContainerRef, scheduleSync]);

  useLayoutEffect(() => {
    const targetIndex = typeof scrollToIndex === "number" ? scrollToIndex : scrollToIndex?.index ?? null;
    const scrollKey =
      scrollToIndex == null
        ? null
        : typeof scrollToIndex === "number"
          ? `n:${scrollToIndex}`
          : `t:${scrollToIndex.token}:${scrollToIndex.index}`;

    if (
      targetIndex == null ||
      targetIndex < 0 ||
      targetIndex >= items.length ||
      scrollKey === prevScrollKeyRef.current
    ) {
      prevScrollKeyRef.current = scrollKey;
      return;
    }
    prevScrollKeyRef.current = scrollKey;

    if (scrollContainerRef) {
      const scrollEl = scrollContainerRef.current;
      const trackEl = trackRef.current;
      if (!scrollEl || !trackEl) return;
      const relativeOffsetTop =
        trackEl.getBoundingClientRect().top -
        scrollEl.getBoundingClientRect().top +
        scrollEl.scrollTop;
      const top = relativeOffsetTop + targetIndex * rowHeight;
      const bottom = top + rowHeight;
      let nextTop = scrollEl.scrollTop;
      if (top < scrollEl.scrollTop) nextTop = top;
      else if (bottom > scrollEl.scrollTop + scrollEl.clientHeight) nextTop = bottom - scrollEl.clientHeight;
      if (nextTop !== scrollEl.scrollTop) {
        scrollEl.scrollTop = nextTop;
        syncRange(items.length);
      }
      return;
    }

    const ownEl = ownRef.current;
    if (!ownEl) return;
    const nextTop = scrollTopToReveal(targetIndex, rowHeight, ownEl.scrollTop, ownEl.clientHeight);
    if (nextTop !== ownEl.scrollTop) {
      ownEl.scrollTop = nextTop;
      syncRange(items.length);
    }
  }, [scrollToIndex, items.length, rowHeight, scrollContainerRef, syncRange]);

  const chunkIndices: number[] = [];
  for (let chunkIndex = range.startChunk; chunkIndex < range.endChunk; chunkIndex += 1) {
    if (chunkIndex * chunkSize < items.length) chunkIndices.push(chunkIndex);
  }

  const chunks = chunkIndices.map((chunkIndex) => {
    const startIndex = chunkIndex * chunkSize;
    const endIndex = Math.min(items.length, startIndex + chunkSize);
    return (
      <VirtualChunk
        key={chunkIndex}
        items={items}
        startIndex={startIndex}
        endIndex={endIndex}
        rowHeight={rowHeight}
        renderRow={renderRow}
        getKey={getKey}
      />
    );
  });

  if (scrollContainerRef) {
    return (
      <div
        ref={trackRef}
        role={role}
        aria-label={ariaLabel}
        onContextMenu={onContextMenu}
        style={{
          height: items.length > 0 ? items.length * rowHeight : undefined,
          position: "relative",
          isolation: "isolate",
          contain: "layout style",
        }}
        className={className}
      >
        {items.length > 0 ? chunks : emptyState}
      </div>
    );
  }

  return (
    <div
      ref={ownRef}
      role={role}
      aria-label={ariaLabel}
      onContextMenu={onContextMenu}
      onScroll={scheduleSync}
      style={{ overflowAnchor: "none", contain: "layout paint" }}
      className={`overflow-auto ${className ?? ""}`}
    >
      {items.length > 0 ? (
        <div ref={trackRef} style={{ height: items.length * rowHeight, position: "relative", isolation: "isolate" }}>
          {chunks}
        </div>
      ) : emptyState}
    </div>
  );
}
