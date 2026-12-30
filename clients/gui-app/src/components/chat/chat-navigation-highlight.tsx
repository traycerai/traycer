/* oxlint-disable react/only-export-components -- store, hooks, and the anchor share one module */
import { blockTargets } from "@/stores/chats/segment-block-ids";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { announceChatTimelineReveal } from "@/components/chat/chat-timeline-follow-latch";
import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  queryMountedChatBlock,
  queryMountedChatMessageRoots,
} from "@/components/chat/chat-find-highlighter";
import { useIsCurrentRequest } from "@/components/chat/open-requests-shown";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { cn } from "@/lib/utils";

export { queryMountedChatBlock };

/**
 * Temporary highlight painted on an external-navigation landing: a whole
 * transcript row when the jump names a message, or a single card/bubble when
 * it names a block. Styled via isolated `::before` (tint behind text) and
 * `::after` (inset ring) overlays in `index.css` so text keeps full contrast
 * while the chrome fades in, holds, and dissolves. Find uses a different
 * highlighter; the minimap does not flash.
 */
export const CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME = "chat-navigation-highlight";

/**
 * The same highlight in a bot's conversation, in the info role: there the
 * row's text stands on the chat's bare ground, and the info foreground holds
 * 3:1 as a ring and 4.5:1 for the text under its tint in every preset, where
 * `--primary` does not.
 */
export const COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME =
  "courier-navigation-highlight";

export const CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS = 2_200;

/**
 * The landing on a pending card in the composer slot (an approval or an
 * interview): a warning ring that fades over 600ms, then goes away. The
 * card's flag is cleared after the same 600ms, so with reduced motion the
 * ring shows that long instead of fading.
 */
export const PENDING_CARD_HIGHLIGHT_CLASSNAME = "pending-card-highlight";

export const PENDING_CARD_HIGHLIGHT_DURATION_MS = 600;

/**
 * Restarts the highlight's animation when `generation` advances so a repeated
 * jump to the same composer card flashes again. Does not remount the element,
 * so the interview card keeps focus and draft state.
 */
export function useRestartHighlightPulse(
  highlighted: boolean,
  generation: number,
  elementRef: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    if (!highlighted) return;
    const node = elementRef.current;
    if (node === null) return;
    node.style.animation = "none";
    void node.offsetWidth;
    node.style.animation = "";
  }, [elementRef, generation, highlighted]);
}

export interface ChatNavigationHighlightTarget {
  readonly messageId: string;
  readonly blockId: string | null;
  readonly generation?: number;
}

export interface NavigationHighlightStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ChatNavigationHighlightTarget | null;
  readonly setHighlightedTarget: (
    next: ChatNavigationHighlightTarget | null,
  ) => void;
}

function highlightTargetsEqual(
  left: ChatNavigationHighlightTarget | null,
  right: ChatNavigationHighlightTarget | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.messageId === right.messageId &&
    left.blockId === right.blockId &&
    (left.generation ?? 0) === (right.generation ?? 0)
  );
}

export function createNavigationHighlightStore(
  initialTarget: ChatNavigationHighlightTarget | null,
): NavigationHighlightStore {
  let highlightedTarget = initialTarget;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return highlightedTarget;
    },
    setHighlightedTarget(next) {
      if (highlightTargetsEqual(next, highlightedTarget)) return;
      highlightedTarget = next;
      for (const listener of listeners) listener();
    },
  };
}

const EMPTY_NAVIGATION_HIGHLIGHT_STORE = createNavigationHighlightStore(null);

export const NavigationHighlightStoreContext =
  createContext<NavigationHighlightStore>(EMPTY_NAVIGATION_HIGHLIGHT_STORE);

/**
 * Positive generation when `messageId` is row-highlighted (`blockId === null`),
 * or `0` otherwise so non-matching rows never re-render when generation moves.
 */
export function useRowNavigationHighlightGeneration(
  store: NavigationHighlightStore,
  messageId: string,
): number {
  return useSyncExternalStore(store.subscribe, () => {
    const snapshot = store.getSnapshot();
    if (
      snapshot === null ||
      snapshot.messageId !== messageId ||
      snapshot.blockId !== null
    ) {
      return 0;
    }
    return Math.max(1, snapshot.generation ?? 1);
  });
}

function useNavigationHighlightedBlockGeneration(
  blockId: string,
  targets: readonly string[] | undefined,
): number {
  const store = use(NavigationHighlightStoreContext);
  return useSyncExternalStore(store.subscribe, () => {
    const snapshot = store.getSnapshot();
    if (
      snapshot === null ||
      (snapshot.blockId !== blockId &&
        (snapshot.blockId === null || !targets?.includes(snapshot.blockId)))
    )
      return 0;
    return Math.max(1, snapshot.generation ?? 1);
  });
}

/**
 * Rewinds and plays any active `navigation-highlight-overlay` pseudo-element
 * animations inside `elementRef` whenever `generation` advances, so repeated
 * jumps to an already-highlighted row or block replay from 0% in lockstep with
 * the refreshed dismissal timer.
 */
export function useReplayNavigationHighlight(
  generation: number,
  elementRef: RefObject<HTMLElement | null>,
): void {
  const previousGenerationRef = useRef(generation);
  useLayoutEffect(() => {
    const previousGeneration = previousGenerationRef.current;
    previousGenerationRef.current = generation;
    if (generation === 0 || previousGeneration === generation) return;
    const node = elementRef.current;
    if (node === null || typeof node.getAnimations !== "function") return;
    for (const animation of node.getAnimations({ subtree: true })) {
      if (
        "animationName" in animation &&
        animation.animationName === "navigation-highlight-overlay"
      ) {
        animation.currentTime = 0;
        animation.play();
      }
    }
  }, [elementRef, generation]);
}

export type ChatBlockScrollAttempt = "scrolled" | "row-absent" | "block-absent";

// A split turn can have several mounted parts. An outgoing part can still
// be in the DOM when a glide frame or a deferred reveal runs.
function indexedChatBlock(
  scroller: HTMLElement,
  messageId: string,
  blockId: string,
  index: ReadonlyMap<string, number>,
): HTMLElement | "row-absent" | "block-absent" {
  let mounted = false;
  for (const root of queryMountedChatMessageRoots(scroller, messageId)) {
    const key = root.dataset.rowKey;
    if (key === undefined || !index.has(key)) continue;
    mounted = true;
    const block = queryMountedChatBlock(root, blockId);
    if (block !== null) return block;
  }
  return mounted ? "block-absent" : "row-absent";
}

export function scrollChatBlockIntoView(
  scroller: HTMLElement,
  messageId: string,
  blockId: string,
  index: ReadonlyMap<string, number>,
): ChatBlockScrollAttempt {
  const blockRoot = indexedChatBlock(scroller, messageId, blockId, index);
  if (typeof blockRoot === "string") return blockRoot;
  announceChatTimelineReveal(blockRoot);
  blockRoot.scrollIntoView({
    block: "center",
    inline: "nearest",
    behavior: "auto",
  });
  return "scrolled";
}

/**
 * The scroll offset at which `scrollChatBlockIntoView` would leave the card,
 * centred as the browser centres it (the card's scroll margin inside the
 * scroller's scroll padding) and kept within the scroller's range, or `null`
 * while the card is not mounted.
 */
export function chatBlockCenteredScrollTop(
  scroller: HTMLElement,
  messageId: string,
  blockId: string,
  index: ReadonlyMap<string, number>,
): number | null {
  const blockRoot = indexedChatBlock(scroller, messageId, blockId, index);
  if (typeof blockRoot === "string") return null;
  const block = blockRoot.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const margin = getComputedStyle(blockRoot);
  const padding = getComputedStyle(scroller);
  const boxTop = block.top - pixels(margin.scrollMarginTop);
  const boxBottom = block.bottom + pixels(margin.scrollMarginBottom);
  const portTop = view.top + pixels(padding.scrollPaddingTop);
  const portBottom = view.bottom - pixels(padding.scrollPaddingBottom);
  const centered =
    scroller.scrollTop + (boxTop + boxBottom) / 2 - (portTop + portBottom) / 2;
  return Math.min(
    Math.max(0, centered),
    Math.max(0, scroller.scrollHeight - scroller.clientHeight),
  );
}

/** A computed length in px; `auto` and anything unparsed is 0. */
function pixels(length: string): number {
  const value = Number.parseFloat(length);
  return Number.isFinite(value) ? value : 0;
}

/**
 * After a row-level `scrollToIndex` has settled, the named card may still be
 * off-screen inside a tall assistant turn, or not mounted until an activity
 * group opens. If the scroller or row is absent, stop and wait for
 * `onRowMount` (Find's rule). While the row is mounted, retry until the flash
 * deadline — a late `setOpen` must still be able to center the card. Aborting
 * `takenBack` ends the wait: the reader took back the jump that asked for it.
 */
export function useChatNavigationBlockReveal(args: {
  readonly rowIndexByKeyRef: RefObject<ReadonlyMap<string, number>>;
  readonly getScroller: () => HTMLElement | null;
}): {
  readonly requestReveal: (
    messageId: string,
    blockId: string,
    takenBack: AbortSignal | undefined,
  ) => void;
  readonly clearReveal: () => void;
  readonly onRowMount: (messageId: string) => void;
} {
  const { getScroller, rowIndexByKeyRef } = args;
  const pendingRef = useRef<{
    readonly messageId: string;
    readonly blockId: string;
    readonly takenBack: AbortSignal | undefined;
    readonly generation: number;
    readonly expiresAt: number;
  } | null>(null);
  const frameRef = useRef<number | null>(null);
  const generationRef = useRef(0);
  const getScrollerRef = useRef(getScroller);

  useLayoutEffect(() => {
    getScrollerRef.current = getScroller;
  }, [getScroller]);

  const cancelFrame = useCallback((): void => {
    if (frameRef.current === null) return;
    window.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const attemptRef = useRef<(generation: number) => void>(() => undefined);

  const attempt = useCallback(
    (generation: number): void => {
      const pending = pendingRef.current;
      if (pending === null || pending.generation !== generation) return;
      if (pending.takenBack?.aborted || Date.now() >= pending.expiresAt) {
        pendingRef.current = null;
        return;
      }
      const scroller = getScrollerRef.current();
      if (scroller === null) {
        // Keep `pending` so `onRowMount` can revive; do not spin.
        return;
      }
      const result = scrollChatBlockIntoView(
        scroller,
        pending.messageId,
        pending.blockId,
        rowIndexByKeyRef.current,
      );
      if (result === "scrolled") {
        if (pendingRef.current?.generation === generation) {
          pendingRef.current = null;
        }
        return;
      }
      // Row not mounted: leave pending for `onRowMount`. Do not reschedule —
      // Find returns the same way.
      if (result === "row-absent") {
        return;
      }
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        attemptRef.current(generation);
      });
    },
    [rowIndexByKeyRef],
  );

  useLayoutEffect(() => {
    attemptRef.current = attempt;
  }, [attempt]);

  const requestReveal = useCallback(
    (
      messageId: string,
      blockId: string,
      takenBack: AbortSignal | undefined,
    ): void => {
      cancelFrame();
      generationRef.current += 1;
      const generation = generationRef.current;
      pendingRef.current = {
        messageId,
        blockId,
        takenBack,
        generation,
        expiresAt: Date.now() + CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
      };
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        attempt(generation);
      });
    },
    [attempt, cancelFrame],
  );

  const clearReveal = useCallback((): void => {
    cancelFrame();
    pendingRef.current = null;
  }, [cancelFrame]);

  const onRowMount = useCallback(
    (messageId: string): void => {
      const pending = pendingRef.current;
      if (pending === null || pending.messageId !== messageId) return;
      cancelFrame();
      const generation = pending.generation;
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        attempt(generation);
      });
    },
    [attempt, cancelFrame],
  );

  useLayoutEffect(
    () => () => {
      cancelFrame();
    },
    [cancelFrame],
  );

  return useMemo(
    () => ({ requestReveal, clearReveal, onRowMount }),
    [clearReveal, onRowMount, requestReveal],
  );
}

/**
 * Marks a transcript card as a navigation-flash target. Subscribes to the
 * timeline highlight store so only the matching block re-renders. Isolated
 * renders (no provider) never flash.
 */
export function ChatBlockNavigationAnchor(props: {
  readonly segment?: MessageSegment;
  readonly blockId: string;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const targets =
    props.segment?.sourceMessageId === undefined
      ? undefined
      : blockTargets(props.segment);
  const localId = targets?.[1];
  const highlightGeneration = useNavigationHighlightedBlockGeneration(
    props.blockId,
    targets,
  );
  const highlighted = highlightGeneration > 0;
  useReplayNavigationHighlight(highlightGeneration, anchorRef);
  const courierSkin = useCourierSkin();
  // The request the person stepped to stays marked, in the flash's own ring,
  // once the flash has gone.
  const currentRequest = useIsCurrentRequest(props.blockId);
  return (
    <div
      ref={anchorRef}
      data-block-id={props.blockId}
      data-block-aliases={
        targets && targets.length > 2 ? JSON.stringify(targets) : undefined
      }
      data-local-block-id={localId === props.blockId ? undefined : localId}
      data-current-request={currentRequest ? "" : undefined}
      data-navigation-highlighted={highlighted ? "true" : undefined}
      className={cn(
        // A block that draws nothing (a setup card before setup reads as on)
        // takes no gap in the turn's column.
        "min-w-0 rounded-md empty:hidden",
        props.className,
        currentRequest && "outline-[1.5px] -outline-offset-[1.5px]",
        currentRequest &&
          (courierSkin ? "outline-info-foreground/80" : "outline-primary/75"),
        highlighted &&
          (courierSkin
            ? COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME
            : CHAT_NAVIGATION_HIGHLIGHT_CLASSNAME),
      )}
    >
      {props.children}
    </div>
  );
}

/** Owns the store's lifetime and publishes the latest target before paint. */
export function useNavigationHighlightStore(
  messageId: string | null | undefined,
  blockId: string | null | undefined,
  generation: number | undefined,
): NavigationHighlightStore {
  const [store] = useState<NavigationHighlightStore>(() =>
    createNavigationHighlightStore(
      messageId === undefined || messageId === null
        ? null
        : { messageId, blockId: blockId ?? null, generation: generation ?? 0 },
    ),
  );

  useLayoutEffect(() => {
    store.setHighlightedTarget(
      messageId === undefined || messageId === null
        ? null
        : { messageId, blockId: blockId ?? null, generation: generation ?? 0 },
    );
  }, [blockId, generation, messageId, store]);

  return store;
}

export function resolvedScrollBlockId(blockId: string | null): string | null {
  if (blockId === null || blockId.length === 0) return null;
  return blockId;
}
