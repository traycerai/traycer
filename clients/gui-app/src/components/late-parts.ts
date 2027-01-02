import { DelayedTilePendingScreen } from "@/components/loading/route-pending-screen";
import { deferredComponent } from "@/lib/deferred-component";
import { deferredWindow } from "@/lib/deferred-window";

/**
 * Parts that the app's first screens can name but do not need, each large
 * enough to hold them back over a network. Import them from here: a fixed
 * import of one of these modules from anything the app starts with puts it all
 * back into the start, and `start-import-chain.test.ts` reads this file to
 * refuse that.
 *
 * The desktop app warms every part once it is idle (`warm-route-chunks.ts`), so
 * there it is drawn at once. The website does not: most people open none of
 * them.
 */
export const eChartsChart = deferredComponent(
  () =>
    import("@/components/usage-analytics/echarts-chart").then(
      (module) => module.EChartsChart,
    ),
  null,
);

export const ghostDepiction = deferredComponent(
  () =>
    import("@/components/layout-editor/ghost-depiction").then(
      (module) => module.GhostDepiction,
    ),
  null,
);

export const inspectorPanel = deferredComponent(
  () =>
    import("@/components/layout-editor/inspector/inspector-panel").then(
      (module) => module.InspectorPanel,
    ),
  null,
);

export const botSettingsDialog = deferredComponent(
  () =>
    import("@/components/task-bots/bot-settings-dialog").then(
      (module) => module.BotSettingsDialogMount,
    ),
  null,
);

export const draftsDialog = deferredComponent(
  () =>
    import("@/components/composer/drafts/drafts-dialog").then(
      (module) => module.DraftsDialog,
    ),
  null,
);

export const taskDashboard = deferredWindow(
  () =>
    import("@/components/factory-dashboard/task-dashboard-dialog").then(
      (module) => module.TaskDashboardDialog,
    ),
  "Couldn't open the dashboard. Reload Traycer and try again.",
);

export const usageOverview = deferredWindow(
  () =>
    import("@/components/epic-canvas/panels/epic-usage-dialog").then(
      (module) => module.EpicUsageDialog,
    ),
  "Couldn't open usage. Reload Traycer and try again.",
);

// The error boundary around every tile shows a load that fails.
export const taskDashboardTile = deferredComponent(
  () =>
    import("@/components/factory-dashboard/task-dashboard-dialog").then(
      (module) => module.TaskDashboardTile,
    ),
  DelayedTilePendingScreen,
);

export const browserSessionTile = deferredComponent(
  () =>
    import("@/components/epic-canvas/renderers/browser-session-tile").then(
      (module) => module.BrowserSessionTile,
    ),
  DelayedTilePendingScreen,
);

export const commGraphTile = deferredComponent(
  () =>
    import("@/components/epic-canvas/renderers/comm-graph-tile").then(
      (module) => module.CommGraphTile,
    ),
  DelayedTilePendingScreen,
);

export const landingBrowserTile = deferredComponent(
  () =>
    import("@/components/home/terminal-panel/landing-browser-tile").then(
      (module) => module.LandingBrowserTile,
    ),
  DelayedTilePendingScreen,
);
