import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";
import { SIDE_STRIP_RAIL_WIDTH_PX } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  fitDesktopPanes,
  type PaneFitTask,
} from "@/lib/layout/desktop-pane-fit";
import { sideTabStripEdge } from "@/lib/layout/layout-arrangement";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  useLeftPanelStore,
  useMinSidebarWidthPx,
  useSidebarWidthPx,
} from "@/stores/epics/left-panel-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  useRailFoldStore,
  type PanelFold,
  type StripFold,
} from "@/stores/layout/rail-fold-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import type { StripItem } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";

type TaskPlace = StripFold["heldBy"][number];

const NO_FOLDED_PANELS: Readonly<Record<string, PanelFold | undefined>> = {};
/** The panel's collapsed strip (`w-12`) and a split's divider, in rem. */
const PANEL_RAIL_REM = 3;
const SPLIT_DIVIDER_REM = 0.25;
/** The most of the window the open strip and the open panel take. */
const STRIP_MAX_SHARE = 0.4;
const PANEL_MAX_SHARE = 0.5;

/**
 * Folds the visible tasks' panels and the task strip to their icon rails while
 * the window is too narrow for the canvas beside them, and opens them again
 * when there is room (`fitDesktopPanes` decides). Desktop only: the phone
 * shell budgets its own columns, and while the layout is being customized the
 * folds stay as they stand.
 *
 * Measured from the whole row, strip included, so what it folds changes
 * nothing it measures. It writes the unsaved fold store and nothing else.
 */
export function useDesktopRailFold(
  hostRef: RefObject<HTMLElement | null>,
  activeItem: StripItem | null,
): void {
  const phone = useIsMobileViewport();
  const phoneStrip = useMobileStripForm() !== null;
  const desktop = !phone && !phoneStrip;
  const editing = useLayoutEditorStore((state) => state.session !== null);
  const tabsAtSide = sideTabStripEdge(useTabStripPlacement()) !== null;
  const visible = useMemo(() => taskPlacesOf(activeItem), [activeItem]);
  const canvases = useEpicCanvasStore(
    useShallow((state) =>
      visible.flatMap(({ tabId }) => {
        const canvas = state.canvasByTabId[tabId];
        return [canvas?.root, canvas?.sizesByGroupId];
      }),
    ),
  );
  const saved = useLeftPanelStore((state) => state.mainCollapsedByTabId);
  const startCollapsed = useLayoutStore(
    (state) => state.arrangement.sidebarStartCollapsed,
  );
  const panelWidthPx = useSidebarWidthPx();
  const panelLeastPx = useMinSidebarWidthPx();
  const stripWidthPx = useSideTabStripStore((state) => state.widthPx);
  const stripCollapsed = useSideTabStripStore((state) => state.collapsed);
  const stripFold = useRailFoldStore((state) => state.strip);
  const panelFolds = useRailFoldStore((state) => state.panels);
  const lastRowPx = useRef<number | null>(null);
  // The strip's own least width open, which its rail does not state.
  const stripLeastPx = useRef(0);

  useLayoutEffect(() => {
    if (desktop) return;
    useRailFoldStore.setState({ strip: null, panels: NO_FOLDED_PANELS });
  }, [desktop]);

  useLayoutEffect(() => {
    const column =
      hostRef.current?.closest<HTMLElement>("[data-layout-column]") ?? null;
    if (!desktop || editing || column === null) return undefined;
    const refit = (): void => {
      const rowPx = column.clientWidth;
      // A hidden window measures nothing, which is not an answer.
      if (rowPx === 0) return;
      const strip = tabsAtSide
        ? column.querySelector<HTMLElement>('[data-testid="side-tab-strip"]')
        : null;
      const remPx = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      if (strip?.dataset.collapsed === "false") {
        const leastPx = Number.parseFloat(getComputedStyle(strip).minWidth);
        stripLeastPx.current = Number.isNaN(leastPx) ? 0 : leastPx;
      }
      const taskAt = ({ tabId, share }: TaskPlace): PaneFitTask => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        const leastPx = panelFolds[tabId]?.leastPx ?? null;
        return {
          tabId,
          share,
          panel: {
            openPx: Math.min(
              Math.max(panelWidthPx, panelLeastPx, leastPx ?? 0),
              rowPx * PANEL_MAX_SHARE,
            ),
            railPx: PANEL_RAIL_REM * remPx,
            collapsed: saved[tabId] ?? startCollapsed,
            folded: leastPx !== null,
          },
          root: canvas?.root ?? null,
          sizesByGroupId: canvas?.sizesByGroupId ?? {},
        };
      };
      const fit = fitDesktopPanes({
        rowPx,
        resized: lastRowPx.current !== null && lastRowPx.current !== rowPx,
        dividerPx: SPLIT_DIVIDER_REM * remPx,
        strip: {
          openPx:
            strip === null
              ? 0
              : Math.max(
                  Math.min(stripWidthPx, rowPx * STRIP_MAX_SHARE),
                  stripLeastPx.current,
                ),
          railPx: strip === null ? 0 : SIDE_STRIP_RAIL_WIDTH_PX,
          collapsed: strip === null || stripCollapsed,
        },
        visible: visible.map(taskAt),
        stripFold:
          stripFold === null
            ? null
            : {
                heldBy: stripFold.heldBy.map(taskAt),
                reopened: stripFold.reopened,
              },
      });
      lastRowPx.current = rowPx;
      const panels = foldedPanels(
        panelFolds,
        visible,
        fit.foldPanels,
        panelLeastPx,
      );
      const nextStripFold = foldedStrip(stripFold, visible, fit.foldStrip);
      if (panels !== panelFolds || nextStripFold !== stripFold)
        useRailFoldStore.setState({ strip: nextStripFold, panels });
    };
    refit();
    const observer = new ResizeObserver(refit);
    observer.observe(column);
    return () => {
      observer.disconnect();
    };
  }, [
    canvases,
    desktop,
    editing,
    hostRef,
    panelFolds,
    panelLeastPx,
    panelWidthPx,
    saved,
    startCollapsed,
    stripCollapsed,
    stripFold,
    stripWidthPx,
    tabsAtSide,
    visible,
  ]);
}

/** The tasks on screen for a selected tab or split, at their part of the row. */
function taskPlacesOf(item: StripItem | null): ReadonlyArray<TaskPlace> {
  if (item === null) return [];
  if (item.kind === "tab") return taskPlace(item.ref, 1);
  const { left, right, leftRatio } = item;
  return [
    ...(left.kind === "tab" ? taskPlace(left.ref, leftRatio) : []),
    ...(right.kind === "tab" ? taskPlace(right.ref, 1 - leftRatio) : []),
  ];
}

function taskPlace(ref: TabRef, share: number): ReadonlyArray<TaskPlace> {
  return ref.kind === "epic" ? [{ tabId: ref.id, share }] : [];
}

/** `current` with the visible tabs' folds as the fit has them. */
function foldedPanels(
  current: Readonly<Record<string, PanelFold | undefined>>,
  visible: ReadonlyArray<TaskPlace>,
  folded: ReadonlyArray<string>,
  leastPx: number,
): Readonly<Record<string, PanelFold | undefined>> {
  const next = { ...current };
  let changed = false;
  for (const { tabId } of visible) {
    const fold = current[tabId];
    if (!folded.includes(tabId)) {
      if (fold === undefined) continue;
      delete next[tabId];
    } else {
      if (fold !== undefined && fold.leastPx !== null) continue;
      next[tabId] = {
        leastPx,
        reopened: fold?.reopened ?? false,
      };
    }
    changed = true;
  }
  return changed ? next : current;
}

function foldedStrip(
  current: StripFold | null,
  visible: ReadonlyArray<TaskPlace>,
  fold: "visible" | "held" | null,
): StripFold | null {
  if (fold === null) return null;
  if (fold === "held" || current?.heldBy === visible) return current;
  return { heldBy: visible, reopened: current?.reopened ?? false };
}
