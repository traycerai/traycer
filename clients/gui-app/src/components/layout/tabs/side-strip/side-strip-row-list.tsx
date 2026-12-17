import { useFixedSystemItems } from "./fixed-system-items";
import { useMemo, useState, type ReactNode } from "react";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { resolveMinimapRailMaskClassName } from "@/components/minimap/minimap-rail-mask";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { cn } from "@/lib/utils";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../header-strip-geometry";
import type { TabStripController } from "../tab-strip-controller";
import { stripRowsOf } from "../tab-strip-rows";
import { useStripScroller } from "../use-strip-scroller";
import { rowDropSide, stripDropLine } from "../strip-drop-line";
import { SideStripItem } from "./side-strip-item";
import { SideStripSections } from "./side-strip-sections";
import { moveFocusByArrow, useSideStripHandlers } from "./side-strip-handlers";
import { useSectionedStrip } from "./strip-agents-mode";
import {
  SIDE_STRIP_LIST_CLASS,
  SIDE_STRIP_SECTIONED_SCROLL_PADDING_CLASS,
} from "./side-strip-tokens";
import type { SideTabRowVariant } from "./side-tab-row";
import { useSectionScroll } from "./use-section-scroll";

/**
 * The vertical strip's scrolling row list. The scroller is the drag contract
 * the provider reads (`data-strip-axis="y"`, `data-strip-edge`), holds the
 * trailing drop slot, re-bases every item after each commit and keeps the
 * active row in view (L-146). There is no hidden-tabs menu: the column
 * scrolls, and every row is reachable by wheel and by the leader badges.
 *
 * The Layered view lists the rows in the user's order; the Activity view lists
 * them in its sections, where the expanded list fades at its bottom edge while
 * more lies below, and the rail runs its tiles in the same sections.
 */
export function SideStripRowList(props: {
  readonly controller: TabStripController;
  readonly edge: EdgeSide;
  readonly variant: SideTabRowVariant;
}): ReactNode {
  const { controller, edge, variant } = props;
  const {
    headerItemIds,
    layoutItems,
    activeItemId,
    dropIndicatorIndex,
    dragSourceItemId,
  } = controller;
  const fixedSystemItems = useFixedSystemItems();
  // The drop line is placed by strip index, so it reads every row; only the
  // drawn rows leave out the fixed Settings and History items.
  const stripRows = useMemo(
    () => stripRowsOf(headerItemIds, layoutItems),
    [headerItemIds, layoutItems],
  );
  const rows = useMemo(
    () => stripRows.filter((row) => !fixedSystemItems.has(row.itemId)),
    [fixedSystemItems, stripRows],
  );
  const handlers = useSideStripHandlers(controller);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const setScrollerNode = useStripScroller({
    axis: VERTICAL_STRIP_AXIS,
    activeItemId,
    itemCount: headerItemIds.length,
    extraRef: setScroller,
  });
  const dropLine = useMemo(() => {
    const sourceIndex = stripRows.findIndex(
      (row) => row.itemId === dragSourceItemId,
    );
    const line = stripDropLine(
      stripRows.length,
      dropIndicatorIndex,
      sourceIndex < 0 ? null : sourceIndex,
    );
    // A line on a hidden fixed row is drawn on the nearest drawn row on its
    // side instead; the drop keeps its strip index.
    const lineRow = line === null ? undefined : stripRows.at(line.index);
    if (line === null || lineRow === undefined) return line;
    if (!fixedSystemItems.has(lineRow.itemId)) return line;
    // Never the dragged row: it leaves its own slot, as `stripDropLine` has it.
    const candidates = rows.filter((row) => row.itemId !== dragSourceItemId);
    const before = candidates.findLast((row) => row.stripIndex < line.index);
    const after = candidates.find((row) => row.stripIndex > line.index);
    if (line.side === "before" && after !== undefined)
      return { index: after.stripIndex, side: "before" as const };
    if (before !== undefined)
      return { index: before.stripIndex, side: "after" as const };
    return after === undefined
      ? null
      : { index: after.stripIndex, side: "before" as const };
  }, [stripRows, rows, fixedSystemItems, dropIndicatorIndex, dragSourceItemId]);
  const sectioned = useSectionedStrip();
  // Only the expanded list has section headers to stick, fold and scroll to.
  const sectionedList = sectioned && variant === "expanded";
  const scroll = useSectionScroll(sectionedList ? scroller : null);
  return (
    <div
      ref={setScrollerNode}
      role="tablist"
      aria-label="Open tabs"
      aria-orientation="vertical"
      // The task rows are non-editable chrome and dim while a layout session
      // is live; the session's own row carries the marker that keeps it lit.
      data-layout-passive-members
      data-testid={HEADER_STRIP_SCROLL_TEST_ID}
      data-strip-axis="y"
      data-strip-edge={edge}
      // Out of the Tab order: focus lands on its tabs, and the arrows move it.
      tabIndex={-1}
      onKeyDown={moveFocusByArrow}
      className={cn(
        SIDE_STRIP_LIST_CLASS[variant],
        "no-scrollbar min-h-0 flex-[0_1_auto] overflow-y-auto overscroll-y-contain [-webkit-app-region:no-drag]",
        sectionedList && SIDE_STRIP_SECTIONED_SCROLL_PADDING_CLASS,
        sectionedList &&
          resolveMinimapRailMaskClassName(false, scroll.moreBelow),
      )}
    >
      {sectioned ? (
        <SideStripSections
          controller={controller}
          handlers={handlers}
          variant={variant}
          scroller={scroller}
          needsYouAbove={scroll.needsYouAbove}
          stuck={scroll.stuck}
        />
      ) : (
        rows.map((row) => (
          <SideStripItem
            key={row.itemId}
            itemId={row.itemId}
            stripIndex={row.stripIndex}
            offset={controller.offsets.get(row.itemId) ?? 0}
            memberOffset={row.memberOffset}
            isActive={row.itemId === activeItemId}
            dropIndicator={rowDropSide(dropLine, row.stripIndex)}
            variant={variant}
            lane={null}
            members={null}
            handlers={handlers}
          />
        ))
      )}
    </div>
  );
}
