import { surfaceGroupLabel } from "@/components/layout-editor/regions/region-grammar";
import {
  type SettingsAvailabilityContext,
  alwaysAvailable,
  isDesktopLayoutRowAvailable,
  isLayoutEditorAvailable,
  isMobileFooterRowAvailable,
  neverOffered,
} from "@/lib/settings/settings-availability";
import { TASK_TITLE_ACTION_IDS } from "@/lib/layout/layout-arrangement";
import { TASK_TITLE_ACTIONS } from "@/lib/layout/task-title-actions";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/**
 * Where the app's own chrome sits and how much of it shows: the members of the
 * `appearance` collection its Layout tab draws (`appearance-settings.definitions.ts`
 * spreads them in). Here because a layout row is added beside its region, and
 * `keyof typeof LAYOUT_MEMBERS` is what holds the effect sweep to every one.
 *
 * The tab is the full-width host for the SAME section tree the inspector
 * docks (L-03), so this describes only what search has to land on: the presets
 * block, one anchor per surface group, and the rows that belong to a surface
 * rather than to a region.
 *
 * The regions themselves are not listed here. They come from
 * `components/layout-editor/layout-search.definitions.ts`, generated from the region
 * registry, because the registry is already the one description of a region's
 * name and its keywords and a second copy here could only drift from it.
 */
export const LAYOUT_MEMBERS = {
  /**
   * The tab row's way into the canvas editor (L-15, L-33, H2). In no group: it
   * sits above the sections, on the Layout tab only, so a search result for it
   * opens that tab. Withheld where the editor can never open, with the button.
   */
  customizeEntry: {
    kind: "row",
    group: null,
    search: { anchor: "layout-customize" },
    label: "Customize layout",
    // What pressing it actually does (L-87): the editor always opens a sample
    // workspace, so the user's own task is never rearranged under them. The old
    // copy said "where it lives", which read as "in your task".
    description:
      "Point at the app's own chrome in a sample workspace and change it there. The areas on this page are the same set of settings.",
    availableWhen: isLayoutEditorAvailable,
    keywords: [
      "customize",
      "edit",
      "editor",
      "arrange",
      "move",
      "reorder",
      "drag",
      "visual",
    ],
  },
  // First on the tab: the coarsest control here, and the one every section's
  // values are measured against ("Compact · Modified"). The words for the tab
  // as a whole are its, because a result for the page opens another tab.
  presets: {
    kind: "group",
    search: { anchor: "layout-presets" },
    label: "Layout presets",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [
      "preset",
      "compact",
      "detailed",
      "reset",
      "defaults",
      "density",
      "custom",
      "chrome",
    ],
  },
  topBar: {
    kind: "group",
    search: { anchor: "layout-surface-top-bar" },
    label: surfaceGroupLabel("topBar"),
    description: null,
    breadcrumb: null,
    availableWhen: (context: SettingsAvailabilityContext) =>
      isDesktopLayoutRowAvailable(context) || context.tracyOn,
    keywords: ["tabs", "top bar", "title bar"],
  },
  /**
   * Where the task tabs sit: a surface-level row, because the tab strip is not
   * a region. Drawn by `TabStripPositionRow` on both hosts.
   */
  tabStripPlacement: {
    kind: "row",
    group: "topBar",
    search: { anchor: "layout-tab-strip-placement" },
    label: "Placement",
    description: "Across the top, or as a vertical strip at either edge.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      "vertical tabs",
      "side tabs",
      "left",
      "right",
      "top",
      "position",
    ],
  },
  /**
   * How tabs fit a top strip: the arrangement's `taskTabLayout`, drawn by
   * `TabOverflowRow` on both hosts.
   */
  taskTabLayout: {
    kind: "row",
    group: "topBar",
    search: { anchor: "layout-task-tab-layout" },
    label: "Tab overflow",
    description:
      "Scroll keeps titles readable. Shrink to fit makes tabs narrower as you open more.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      "task tabs",
      "scroll",
      "shrink",
      "overflow",
      "hidden",
      "count",
      "chrome",
    ],
  },
  /**
   * What a task's row lists in a side strip: the arrangement's `sideTabView`,
   * drawn by `SideTabViewRow` on both hosts.
   */
  sideTabView: {
    kind: "row",
    group: "topBar",
    search: { anchor: "layout-side-tab-view" },
    label: "Side tab view",
    description:
      "Tabs, bots and threads also lists each open task's active bots and threads under its tab, with what each is doing or needs from you.",
    availableWhen: alwaysAvailable,
    keywords: [
      "view",
      "tabs only",
      "bots",
      "threads",
      "agents",
      "needs you",
      "vertical tabs",
      "nested",
    ],
  },
  sidebar: {
    kind: "group",
    search: { anchor: "layout-surface-sidebar" },
    label: surfaceGroupLabel("sidebar"),
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["rail", "panels", "icons", "order", "group"],
  },
  /**
   * Which side of the task canvas the sidebar takes: a surface-level row,
   * drawn by `SidebarSideRow` on both hosts.
   */
  sidebarSide: {
    kind: "row",
    group: "sidebar",
    search: { anchor: "layout-sidebar-side" },
    label: "Side",
    description: "Which side of the task canvas the sidebar sits on.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: ["sidebar", "left", "right", "side"],
  },
  /**
   * Whether a task tab opened for the first time starts with the sidebar
   * collapsed: a surface-level row, drawn by `SidebarStartCollapsedRow` on both
   * hosts. A tab the user has collapsed or expanded keeps its own state.
   */
  sidebarStartCollapsed: {
    kind: "row",
    group: "sidebar",
    search: { anchor: "layout-sidebar-start-collapsed" },
    label: "Collapsed in new tasks",
    description:
      "New task tabs open with the sidebar collapsed to its icons. A tab you expand stays expanded.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      "sidebar",
      "collapsed",
      "collapse",
      "hidden",
      "default",
      "new task",
      "start",
    ],
  },
  /**
   * Which of the task menu's actions also show as buttons beside the task's
   * title: a surface-level row, drawn by `TaskTitleActionsRow` on both hosts.
   */
  taskTitleActions: {
    kind: "row",
    group: "sidebar",
    search: { anchor: "layout-task-title-actions" },
    label: "Buttons by the task title",
    description: "Show these next to the “…” menu. The menu keeps them all.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      ...TASK_TITLE_ACTION_IDS.map((id) => TASK_TITLE_ACTIONS[id].label),
      "pin",
      "task title",
      "buttons",
      "icons",
      "menu",
      "more",
    ],
  },
  /**
   * The resource readings beside each agent and terminal row, drawn by
   * `ResourceReadingsRow` on both hosts. Whether rows print is this switch;
   * which readings is the Resource monitor's Metrics choice (L-174).
   */
  resourceReadings: {
    kind: "row",
    group: "sidebar",
    search: { anchor: "layout-resource-readings" },
    label: "Readings on agent rows",
    description:
      "Shows the metrics chosen under Usage and resources > Resource monitor.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      "resource",
      "readings",
      "cpu",
      "memory",
      "processes",
      "agent rows",
      "terminals",
    ],
  },
  chat: {
    kind: "group",
    search: { anchor: "layout-surface-chat" },
    label: surfaceGroupLabel("chat"),
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["agent", "transcript", "minimap", "context"],
  },
  /**
   * How wide chat and artifacts read: a surface-level row, because the
   * content column is not a thing to point at. Drawn by `ReadingWidthRow` on
   * both hosts; presets leave it alone (it is arrangement, not density).
   */
  readingWidth: {
    kind: "row",
    group: "chat",
    search: { anchor: "layout-reading-width" },
    label: "Reading width",
    description: "Messages and artifacts. Wide suits a large monitor.",
    availableWhen: isDesktopLayoutRowAvailable,
    keywords: [
      "width",
      "wide",
      "column",
      "measure",
      "full width",
      "max width",
      "comfortable",
      "artifact",
    ],
  },
  agent: {
    kind: "group",
    search: { anchor: "layout-surface-agent" },
    label: surfaceGroupLabel("agent"),
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["bot", "messages", "unread", "bold"],
  },
  /**
   * Which unread messages make a task, a bot and the bot's tab stand out: a
   * surface-level row, drawn by `HighlightUnreadRow` on both hosts.
   */
  highlightUnread: {
    kind: "row",
    group: "agent",
    search: { anchor: "layout-highlight-unread" },
    label: "Highlight unread messages",
    description:
      "Makes the task, the bot and the bot’s tab stand out until you open the message. “Important only” leaves out messages that just say what the bot is doing.",
    availableWhen: alwaysAvailable,
    keywords: [
      "unread",
      "bold",
      "highlight",
      "important",
      "all updates",
      "bot",
      "agent",
      "message",
      "notification",
    ],
  },
  composer: {
    kind: "group",
    search: { anchor: "layout-surface-composer" },
    label: surfaceGroupLabel("composer"),
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["toolbar", "dock", "message box", "buttons"],
  },
  /**
   * The whole toolbar row's chrome - attach, access, model and microphone -
   * so a Composer row rather than a detail of the Model region it is stored
   * on (C3). Drawn by `ToolbarStyleRow` on both hosts.
   */
  toolbarStyle: {
    kind: "row",
    group: "composer",
    search: { anchor: "layout-toolbar-style" },
    label: "Toolbar style",
    description: "Every button on the composer's toolbar.",
    availableWhen: alwaysAvailable,
    keywords: ["toolbar", "flat", "bordered", "buttons", "chrome", "outline"],
  },
  statusBar: {
    kind: "group",
    search: { anchor: "layout-surface-status-bar" },
    label: surfaceGroupLabel("statusBar"),
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["footer", "status bar", "strip", "usage", "resources"],
  },
  /*
   * There is no surface-tier row for where the strip's readings live any more
   * (L-156). "Show these in" moved both at once and said so in its own copy;
   * each reading now names its own bar and its own end of it, on its own
   * region row, which is where the page draws them - the same Position and
   * Side rows the inspector draws (L-03). A region's search entries are
   * generated from the registry
   * (`components/layout-editor/layout-search.definitions.ts`), so the two
   * picks are findable without an entry here.
   */

  /**
   * The grammar's surface tier (L-51): it belongs to no region, and it decides
   * whether the strip exists at all in the phone layout, which withholds the
   * footer by default and draws the two readings as header icons instead. So
   * the switch exists wherever that layout is drawn - the installed app, and a
   * browser tab below 768px - and it is the area's first row there (U1).
   */
  mobileFooter: {
    kind: "row",
    group: "statusBar",
    search: { anchor: "layout-mobile-footer" },
    label: "Status bar on small screens",
    description: "Off, usage and resources show as icons in the header.",
    availableWhen: isMobileFooterRowAvailable,
    keywords: ["footer", "phone", "mobile", "small screen", "status bar"],
  },
  /**
   * Last in Layout presets, and the only card with a tone: `Reset layout…`
   * puts every setting and the whole arrangement back, behind a confirm in
   * both hosts (L-108 overturned).
   */
  resetLayout: {
    kind: "group",
    search: { anchor: "layout-reset" },
    label: "Reset layout",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["reset", "default", "start over", "restore", "undo all"],
  },
  resetLayoutAction: {
    kind: "row",
    group: "resetLayout",
    // The card's own name and this row's are the same words, and two results
    // under one name on one page is a choice with no answer.
    search: { contributesTo: "resetLayout" },
    label: "Reset layout",
    description:
      "Where things sit and how much shows goes back to how the app shipped. Themes and fonts stay.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
} as const;

// Retired: its rows are the `appearance` page's Layout tab. Every section keeps
// its one collection; no shell offers this one, so search never leads to it,
// and its route opens that tab.
export const LAYOUT = defineSettingsSection("layout", {
  page: {
    availableWhen: neverOffered,
    label: "Layout",
    description:
      "Where the app's chrome sits and how much of it shows. Changes apply right away.",
    keywords: ["chrome", "customize"],
  },
});
