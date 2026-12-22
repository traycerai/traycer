import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { cssEscape } from "@/lib/dom/css-escape";
import type { TaskListGroupBy } from "./task-list-grouping";

/** Minimum vertical pointer travel (px) before a header press becomes a drag. */
const SECTION_DRAG_THRESHOLD_PX = 5;
/** Distance (px) from the scroller's top/bottom edges that triggers auto-scroll. */
const EDGE_SCROLL_ZONE_PX = 36;
/** Maximum auto-scroll step (px per animation frame). */
const EDGE_SCROLL_MAX_STEP_PX = 8;

export interface SectionDropIndicator {
  readonly targetKey: string;
  readonly edge: "before" | "after";
}

interface ActiveDragSession {
  readonly activeKey: string;
  readonly pointerId: number;
  readonly targetElement: HTMLElement;
  readonly startY: number;
  lastClientY: number;
  readonly startGroupBy: TaskListGroupBy;
  readonly startVisibleKeys: readonly string[];
  crossedThreshold: boolean;
  targetIndex: number;
}

export interface SectionHeaderPointerProps {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface SectionHeaderDragState {
  readonly draggingKey: string | null;
  readonly dropIndicator: SectionDropIndicator | null;
  readonly headerPointerProps: (
    sectionKey: string,
  ) => SectionHeaderPointerProps;
}

/**
 * Pointer-driven section header reorder kept completely outside `@dnd-kit`'s
 * `DndContext` tree so unpinned open tabs keep registering directly with
 * `RootDndProvider` (preserving strip reorder, split, canvas drop, and tear-off).
 */
export function useSectionHeaderDrag(input: {
  readonly scroller: HTMLElement | null;
  readonly groupBy: TaskListGroupBy;
  readonly headedSectionKeys: readonly string[];
  readonly onReorder: (visibleReordered: readonly string[]) => void;
}): SectionHeaderDragState {
  const { scroller, groupBy, headedSectionKeys, onReorder } = input;
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] =
    useState<SectionDropIndicator | null>(null);

  const sessionRef = useRef<ActiveDragSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const suppressClickKeyRef = useRef<string | null>(null);
  const stopSuppressingRef = useRef<(() => void) | null>(null);
  const latestRef = useRef({ scroller, groupBy, headedSectionKeys, onReorder });
  useEffect(() => {
    latestRef.current = { scroller, groupBy, headedSectionKeys, onReorder };
  });

  // The release that ends a drag must not also fold its section. A cancelled
  // drag's button can stay held for any time, so this holds until that release,
  // whose click is dispatched before the timeout queued on it.
  const armClickSuppression = useCallback((key: string): void => {
    stopSuppressingRef.current?.();
    suppressClickKeyRef.current = key;
    const stop = (): void => {
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
      suppressClickKeyRef.current = null;
      stopSuppressingRef.current = null;
    };
    const onRelease = (): void => {
      window.setTimeout(() => {
        if (stopSuppressingRef.current === stop) stop();
      }, 0);
    };
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    stopSuppressingRef.current = stop;
  }, []);

  const stopAutoScroll = useCallback((): void => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const endSession = useCallback(
    (commit: boolean): void => {
      const session = sessionRef.current;
      if (session === null) return;
      sessionRef.current = null;
      stopAutoScroll();
      const cleanup = cleanupListenersRef.current;
      cleanupListenersRef.current = null;
      cleanup?.();
      try {
        if (session.targetElement.hasPointerCapture(session.pointerId)) {
          session.targetElement.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Synthetic pointer events in tests may not hold real browser capture.
      }
      setDraggingKey(null);
      setDropIndicator(null);

      if (session.crossedThreshold) {
        armClickSuppression(session.activeKey);
      }
      if (!commit || !session.crossedThreshold) return;

      const current = latestRef.current;
      if (
        current.groupBy !== session.startGroupBy ||
        !sameStringList(current.headedSectionKeys, session.startVisibleKeys)
      ) {
        return;
      }
      const fromIndex = session.startVisibleKeys.indexOf(session.activeKey);
      const toIndex = session.targetIndex;
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
      const reordered = [...session.startVisibleKeys];
      const [moved] = reordered.splice(fromIndex, 1);
      reordered.splice(toIndex, 0, moved);
      current.onReorder(reordered);
    },
    [armClickSuppression, stopAutoScroll],
  );

  const recomputeTarget = useCallback((): void => {
    const session = sessionRef.current;
    const container = latestRef.current.scroller;
    if (session === null || !session.crossedThreshold || container === null) {
      return;
    }
    const keys = session.startVisibleKeys;
    const fromIndex = keys.indexOf(session.activeKey);
    if (fromIndex < 0) return;

    const nodes = Array.from(
      container.querySelectorAll<HTMLElement>(
        "[data-task-list-section-headed]",
      ),
    );
    const rectsByKey = new Map<
      string,
      { readonly section: DOMRect; readonly header: DOMRect }
    >();
    for (const node of nodes) {
      const key = node.dataset.taskListSectionHeaded;
      if (key === undefined) continue;
      const sectionRect = node.getBoundingClientRect();
      const headerNode = node.querySelector<HTMLElement>(
        `[data-testid="task-list-section-header-${cssEscape(key)}"]`,
      );
      rectsByKey.set(key, {
        section: sectionRect,
        header:
          headerNode === null
            ? sectionRect
            : headerNode.getBoundingClientRect(),
      });
    }

    const clientY = session.lastClientY;
    let insertBeforeSlot = keys.length;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const rects = rectsByKey.get(key);
      if (rects === undefined) continue;
      // In stacked split panels an open section below can span half the
      // sidebar: trigger as soon as a downward drag reaches its header, while
      // an upward drag triggers as soon as it crosses the upper section's center.
      const pivotRect = index > fromIndex ? rects.header : rects.section;
      const midpoint = pivotRect.top + pivotRect.height / 2;
      if (clientY < midpoint) {
        insertBeforeSlot = index;
        break;
      }
    }

    // Convert insertion gap [0..n] into arrayMove target index [0..n-1].
    const targetIndex =
      insertBeforeSlot > fromIndex ? insertBeforeSlot - 1 : insertBeforeSlot;
    const clampedTarget = Math.max(0, Math.min(keys.length - 1, targetIndex));
    session.targetIndex = clampedTarget;

    if (clampedTarget === fromIndex) {
      setDropIndicator(null);
      return;
    }
    const targetKey = keys[clampedTarget];
    const edge: "before" | "after" =
      clampedTarget < fromIndex ? "before" : "after";
    setDropIndicator((previous) =>
      previous?.targetKey === targetKey && previous.edge === edge
        ? previous
        : { targetKey, edge },
    );
  }, []);

  const startAutoScroll = useCallback((): void => {
    if (rafRef.current !== null) return;
    const tick = (): void => {
      rafRef.current = null;
      const session = sessionRef.current;
      const container = latestRef.current.scroller;
      if (session === null || !session.crossedThreshold || container === null) {
        return;
      }
      const rect = container.getBoundingClientRect();
      let delta = 0;
      if (session.lastClientY < rect.top + EDGE_SCROLL_ZONE_PX) {
        const ratio = Math.min(
          1,
          Math.max(
            0,
            (rect.top + EDGE_SCROLL_ZONE_PX - session.lastClientY) /
              EDGE_SCROLL_ZONE_PX,
          ),
        );
        delta = -Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX);
      } else if (session.lastClientY > rect.bottom - EDGE_SCROLL_ZONE_PX) {
        const ratio = Math.min(
          1,
          Math.max(
            0,
            (session.lastClientY - (rect.bottom - EDGE_SCROLL_ZONE_PX)) /
              EDGE_SCROLL_ZONE_PX,
          ),
        );
        delta = Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX);
      }
      if (delta !== 0) {
        const before = container.scrollTop;
        container.scrollTop += delta;
        if (container.scrollTop !== before) {
          recomputeTarget();
        }
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
  }, [recomputeTarget]);

  // Cancel any live drag if grouping or visible section membership changes mid-drag.
  useEffect(() => {
    const session = sessionRef.current;
    if (session === null) return;
    if (
      session.startGroupBy !== groupBy ||
      !sameStringList(session.startVisibleKeys, headedSectionKeys)
    ) {
      endSession(false);
    }
  }, [endSession, groupBy, headedSectionKeys]);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      endSession(false);
      stopSuppressingRef.current?.();
    };
  }, [endSession]);

  const headerPointerProps = useCallback(
    (sectionKey: string) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>): void => {
        const current = latestRef.current;
        if (current.headedSectionKeys.length < 2) return;
        if (event.button !== 0 || !event.isPrimary) return;
        if (sessionRef.current !== null) {
          endSession(false);
        }
        stopSuppressingRef.current?.();
        const targetElement = event.currentTarget;
        const startIndex = current.headedSectionKeys.indexOf(sectionKey);
        if (startIndex < 0) return;

        const session: ActiveDragSession = {
          activeKey: sectionKey,
          pointerId: event.pointerId,
          targetElement,
          startY: event.clientY,
          lastClientY: event.clientY,
          startGroupBy: current.groupBy,
          startVisibleKeys: [...current.headedSectionKeys],
          crossedThreshold: false,
          targetIndex: startIndex,
        };
        sessionRef.current = session;

        try {
          targetElement.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic jsdom pointer events may not support capture.
        }

        const onPointerMove = (moveEvent: PointerEvent): void => {
          const active = sessionRef.current;
          if (active === null || moveEvent.pointerId !== active.pointerId) {
            return;
          }
          active.lastClientY = moveEvent.clientY;
          if (!active.crossedThreshold) {
            if (
              Math.abs(moveEvent.clientY - active.startY) <
              SECTION_DRAG_THRESHOLD_PX
            ) {
              return;
            }
            active.crossedThreshold = true;
            setDraggingKey(active.activeKey);
            startAutoScroll();
          }
          recomputeTarget();
        };

        const onPointerUp = (upEvent: PointerEvent): void => {
          const active = sessionRef.current;
          if (active === null || upEvent.pointerId !== active.pointerId) return;
          endSession(true);
        };

        const onPointerCancel = (cancelEvent: PointerEvent): void => {
          const active = sessionRef.current;
          if (active === null || cancelEvent.pointerId !== active.pointerId) {
            return;
          }
          endSession(false);
        };

        const onLostCapture = (): void => {
          endSession(false);
        };

        const onWindowBlur = (): void => {
          endSession(false);
        };

        const onKeyDown = (keyEvent: KeyboardEvent): void => {
          if (keyEvent.key === "Escape") {
            keyEvent.preventDefault();
            endSession(false);
          }
        };

        const scrollTarget = current.scroller;
        const onScroll = (): void => {
          recomputeTarget();
        };

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerCancel);
        window.addEventListener("blur", onWindowBlur);
        window.addEventListener("keydown", onKeyDown, true);
        targetElement.addEventListener("lostpointercapture", onLostCapture);
        scrollTarget?.addEventListener("scroll", onScroll, { passive: true });

        cleanupListenersRef.current = () => {
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerCancel);
          window.removeEventListener("blur", onWindowBlur);
          window.removeEventListener("keydown", onKeyDown, true);
          targetElement.removeEventListener(
            "lostpointercapture",
            onLostCapture,
          );
          scrollTarget?.removeEventListener("scroll", onScroll);
        };
      },
      onClickCapture: (event: ReactMouseEvent<HTMLElement>): void => {
        if (suppressClickKeyRef.current !== sectionKey) return;
        stopSuppressingRef.current?.();
        event.preventDefault();
        event.stopPropagation();
      },
    }),
    [endSession, recomputeTarget, startAutoScroll],
  );

  return {
    draggingKey,
    dropIndicator,
    headerPointerProps,
  };
}

function sameStringList(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
