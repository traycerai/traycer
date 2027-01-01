import {
  botSettingsDialog,
  browserSessionTile,
  commGraphTile,
  draftsDialog,
  eChartsChart,
  ghostDepiction,
  inspectorPanel,
  landingBrowserTile,
  taskDashboard,
  taskDashboardTile,
  usageOverview,
} from "@/components/late-parts";
import type { FirstPartyClientKind } from "@traycer/protocol/framework/index";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import {
  preloadDraftSurfaceProvider,
  preloadLandingDraftSurface,
} from "@/stores/tabs/kinds/draft";
import { loadHighlighterParts } from "@/markdown/shiki-highlighter";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import { hostedChatSurfaces } from "@/stores/tabs/kinds/surface-code";
import { preloadHistoryModalContent } from "@/stores/tabs/overlays/history";
import { preloadSettingsModalContent } from "@/stores/tabs/overlays/settings";

/**
 * Warm tab modules at idle to spare the first open a Vite transform
 * waterfall in development or a chunk download in a packaged build.
 * This imports modules without running route loaders or their host RPCs.
 *
 * The phone warms only its epic list at first idle. Waiting for the first
 * route render delays a restored task without improving first paint. Settings,
 * History and draft surfaces stay off the phone warm-up list.
 *
 * The website adds the Start Page and what the first task needs, and stops
 * there: its chunks come over the person's network, and the rest is megabytes
 * nobody asked for yet.
 *
 * On the desktop the first idle moment can come before the window has drawn
 * anything, and code that is here by then is drawn in the same commit as the
 * tabs. The task page is large enough to hold them back, so whatever brings it
 * waits for `releaseTaskPageWarmUp`, on the website too. A tab in front that
 * needs it asks for it itself when it is drawn, ahead of this.
 */
let warmed = false;
let windowDrawn = false;
let warmTaskPage: (() => void) | null = null;

/** The window has drawn its first screen: its tabs, sign-in or the tour. */
export function releaseTaskPageWarmUp(): void {
  windowDrawn = true;
  warmTaskPage?.();
  warmTaskPage = null;
}

export interface RouteChunkWarmer {
  /**
   * The warmed module's specifier: the one `load` imports, or the one the tab
   * kind's deferred component behind `load` loads.
   */
  readonly module: string;
  readonly load: () => Promise<unknown>;
}

// The surface a phone opens all the time.
const EPIC_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  // Tab descriptors load surfaces dynamically. Warm each by name to avoid
  // a blank pane on first open, especially for the large epic surface.
  // surface-modules-are-warmed.test.ts checks these entries against the
  // imports in stores/tabs/kinds/.
  {
    module: "@/components/epic-tabs/epic-surface",
    load: () => preloadEpicSurface(),
  },
  // The layer that draws a task's chats. The task surface waits for it.
  {
    module: "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
    load: () => hostedChatSurfaces.preload(),
  },
];

const START_PAGE_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  // The Start Page's two halves load through their deferred components, which
  // keep the loaded components: the next Start Page then renders in the
  // commit that opens it rather than behind a Suspense fallback.
  {
    module: "@/components/home/landing-draft-surface",
    load: () => preloadLandingDraftSurface(),
  },
  {
    module: "@/providers/draft-surface-provider",
    load: () => preloadDraftSurfaceProvider(),
  },
];

// What `components/late-parts.ts` keeps out of the start. A desktop app has the
// files at hand, so each is drawn at once there.
const LATE_PART_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  {
    module: "@/components/layout-editor/inspector/inspector-panel",
    load: () => inspectorPanel.preload(),
  },
  {
    module: "@/components/layout-editor/ghost-depiction",
    load: () => ghostDepiction.preload(),
  },
  {
    module: "@/components/task-bots/bot-settings-dialog",
    load: () => botSettingsDialog.preload(),
  },
  {
    module: "@/components/composer/drafts/drafts-dialog",
    load: () => draftsDialog.preload(),
  },
  {
    module: "@/components/factory-dashboard/task-dashboard-dialog",
    load: () =>
      Promise.all([taskDashboard.preload(), taskDashboardTile.preload()]),
  },
  {
    module: "@/components/epic-canvas/panels/epic-usage-dialog",
    load: () => usageOverview.preload(),
  },
  {
    module: "@/components/usage-analytics/echarts-chart",
    load: () => eChartsChart.preload(),
  },
  {
    module: "@/components/epic-canvas/renderers/browser-session-tile",
    load: () => browserSessionTile.preload(),
  },
  {
    module: "@/components/home/terminal-panel/landing-browser-tile",
    load: () => landingBrowserTile.preload(),
  },
  {
    module: "@/components/epic-canvas/renderers/comm-graph-tile",
    load: () => commGraphTile.preload(),
  },
];

// What the first task asks for next. Elsewhere these files are at hand.
const WEB_TASK_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  {
    module: "@/stores/epics/open-epic/runtime/worker/fetch-epic-runtime-worker",
    load: () =>
      import("@/stores/epics/open-epic/runtime/worker/fetch-epic-runtime-worker").then(
        ({ fetchEpicRuntimeWorker }) => fetchEpicRuntimeWorker(),
      ),
  },
  {
    module: "@/markdown/shiki-parts",
    load: () => loadHighlighterParts(),
  },
];

const DESKTOP_ONLY_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  ...START_PAGE_WARMERS,
  {
    module: "@/components/epics/history-surface",
    load: () => import("@/components/epics/history-surface"),
  },
  {
    module: "@/components/settings/settings-surface",
    load: () => import("@/components/settings/settings-surface"),
  },
  // The same two pages as the windows a wide app opens them in.
  {
    module: "@/components/epics/history-modal-content",
    load: () => preloadHistoryModalContent(),
  },
  {
    module: "@/components/settings/settings-modal-content",
    load: () => preloadSettingsModalContent(),
  },
  // The experimental layout editor's sample workspace (Settings >
  // Appearance). Off by default, and never a phone boot path.
  {
    module: "@/components/sample-workspace/sample-workspace-surface",
    load: () =>
      import("@/components/sample-workspace/sample-workspace-surface"),
  },
  ...LATE_PART_WARMERS,
];

/**
 * The warmed modules that wait for the window to have drawn: the task page,
 * what imports it, and the parts nobody has opened yet.
 */
const AFTER_WINDOW_MODULES: ReadonlySet<string> = new Set([
  "@/components/epic-tabs/epic-surface",
  "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
  "@/components/home/landing-draft-surface",
  ...WEB_TASK_WARMERS.map(({ module }) => module),
  ...LATE_PART_WARMERS.map(({ module }) => module),
]);

export function routeChunkWarmers(
  shell: FirstPartyClientKind,
): ReadonlyArray<RouteChunkWarmer> {
  switch (shell) {
    case "mobile":
      return EPIC_WARMERS;
    case "web":
      return [...EPIC_WARMERS, ...START_PAGE_WARMERS, ...WEB_TASK_WARMERS];
    case "desktop":
    case "cli":
      return [...EPIC_WARMERS, ...DESKTOP_ONLY_WARMERS];
  }
}

export function warmRouteChunks(): void {
  if (typeof window === "undefined") return;
  // The module-level router is created before the shell's entry says which
  // shell it is. Read that at idle, never while scheduling the work.
  whenIdle(() => {
    if (warmed) return;
    warmed = true;
    const shell = getGuiClientIdentity().kind;
    const warmers = routeChunkWarmers(shell);
    if (shell === "mobile" || windowDrawn) {
      warm(warmers);
      return;
    }
    warm(warmers.filter(({ module }) => !AFTER_WINDOW_MODULES.has(module)));
    warmTaskPage = () => {
      whenIdle(() => {
        warm(warmers.filter(({ module }) => AFTER_WINDOW_MODULES.has(module)));
      });
    };
  });
}

// Warming is best effort and nobody waits on it, so a chunk that fails to load
// here is only logged. Left unhandled, the rejection became an error report for
// a load the person never saw. If the surface itself later cannot load, its own
// import fails into the route error screen, which offers a refresh.
function warm(warmers: ReadonlyArray<RouteChunkWarmer>): void {
  for (const warmer of warmers) {
    void warmer.load().catch((error: unknown) => {
      appLogger.warn("[warm-route-chunks] chunk warm-up failed", {
        module: warmer.module,
        error: describeLogErrorSummary(error),
      });
    });
  }
}

function whenIdle(run: () => void): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 2000 });
  } else {
    window.setTimeout(run, 1000);
  }
}
