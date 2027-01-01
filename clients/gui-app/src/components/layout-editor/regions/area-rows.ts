import {
  SIDE_TAB_VIEW_AT_TOP,
  TAB_OVERFLOW_AT_SIDE,
  type SurfaceGroupId,
} from "@/components/layout-editor/regions/region-grammar";
import {
  ABSENT,
  disabledBy,
  INDEPENDENT,
  LIVE,
  strictest,
  wideLayoutRow,
  type RowDependency,
  type RowRule,
} from "@/components/layout-editor/regions/row-availability";
import {
  isDesktopLayoutRowAvailable,
  isMobileFooterRowAvailable,
} from "@/lib/settings/settings-availability";

/**
 * Declare area rows in display order. Share RowDependency with region rows
 * for consistent nesting, ordering and disabled states. Use the same shell
 * predicates as Settings search so it only offers rows the form can show.
 */

export type AreaRowId =
  | "tabStripPlacement"
  | "taskTabLayout"
  | "sideTabView"
  | "sidebarSide"
  | "sidebarStartCollapsed"
  | "taskTitleActions"
  | "showWorkers"
  | "botsOrdering"
  | "resourceReadings"
  | "readingWidth"
  | "wideReadingWidth"
  | "highlightUnread"
  | "toolbarStyle"
  | "mobileFooter";

export interface AreaRow {
  readonly id: AreaRowId;
  readonly surface: SurfaceGroupId;
  /** Before the area's lists, or after them. */
  readonly place: "leading" | "trailing";
  readonly depends: RowDependency;
}

const desktopLayoutRow: RowRule = (context) => wideLayoutRow(context.shell);

const DESKTOP_LAYOUT_ROW: RowDependency = {
  under: null,
  availability: desktopLayoutRow,
};

export const AREA_ROWS: ReadonlyArray<AreaRow> = [
  {
    id: "tabStripPlacement",
    surface: "topBar",
    place: "leading",
    depends: DESKTOP_LAYOUT_ROW,
  },
  {
    // A side strip stacks its tabs and never scrolls or shrinks them sideways.
    id: "taskTabLayout",
    surface: "topBar",
    place: "leading",
    depends: {
      under: "tabStripPlacement",
      availability: (context) =>
        strictest([
          desktopLayoutRow(context),
          context.arrangement.tabStripPlacement === "top"
            ? LIVE
            : disabledBy(TAB_OVERFLOW_AT_SIDE, null),
        ]),
    },
  },
  {
    // Only a list of tasks at a side has room under a row. The phone layout
    // always has one, whatever Placement says, so the row is live there and
    // in the installed app, which draws no Placement row to sit under.
    id: "sideTabView",
    surface: "topBar",
    place: "leading",
    depends: {
      under: null,
      availability: (context) =>
        context.shell.phoneLayout ||
        context.arrangement.tabStripPlacement !== "top"
          ? LIVE
          : disabledBy(SIDE_TAB_VIEW_AT_TOP, null),
    },
  },
  {
    id: "sidebarSide",
    surface: "sidebar",
    place: "leading",
    depends: DESKTOP_LAYOUT_ROW,
  },
  {
    id: "sidebarStartCollapsed",
    surface: "sidebar",
    place: "leading",
    depends: DESKTOP_LAYOUT_ROW,
  },
  {
    id: "taskTitleActions",
    surface: "sidebar",
    place: "leading",
    depends: DESKTOP_LAYOUT_ROW,
  },
  {
    id: "showWorkers",
    surface: "sidebar",
    place: "trailing",
    depends: INDEPENDENT,
  },
  {
    id: "botsOrdering",
    surface: "sidebar",
    place: "trailing",
    depends: INDEPENDENT,
  },
  {
    id: "resourceReadings",
    surface: "sidebar",
    place: "trailing",
    // A narrow browser still shows readings in the terminal switcher.
    depends: {
      under: null,
      availability: (context) =>
        isDesktopLayoutRowAvailable(context.shell) ? LIVE : ABSENT,
    },
  },
  {
    id: "readingWidth",
    surface: "chat",
    place: "leading",
    depends: DESKTOP_LAYOUT_ROW,
  },
  {
    // Kept in place while Comfortable, so the slider does not come and go
    // with the choice above it (C5).
    id: "wideReadingWidth",
    surface: "chat",
    place: "leading",
    depends: {
      under: "readingWidth",
      availability: (context) =>
        strictest([
          desktopLayoutRow(context),
          context.arrangement.readingWidth === "wide"
            ? LIVE
            : disabledBy("Set Reading width to Wide to use this.", null),
        ]),
    },
  },
  {
    id: "highlightUnread",
    surface: "agent",
    place: "leading",
    depends: INDEPENDENT,
  },
  {
    // Applies to the entire toolbar on every layout.
    id: "toolbarStyle",
    surface: "composer",
    place: "leading",
    depends: INDEPENDENT,
  },
  {
    // First in its area wherever it exists: while it is off, the phone layout
    // draws neither reading's settings, only the header's icons (U1).
    id: "mobileFooter",
    surface: "statusBar",
    place: "leading",
    depends: {
      under: null,
      availability: (context) =>
        isMobileFooterRowAvailable(context.shell) ? LIVE : ABSENT,
    },
  },
];
