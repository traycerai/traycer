import { isMobileApp } from "@/lib/mobile-app";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import {
  preloadDraftSurfaceProvider,
  preloadLandingDraftSurface,
} from "@/stores/tabs/kinds/draft";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";

/**
 * Warm tab modules at idle to spare the first open a Vite transform
 * waterfall in development or a chunk download in a packaged build.
 * Prime only the module cache. Avoid loaders and host RPCs during startup.
 *
 * The phone warms only its epic list at first idle. Waiting for the first
 * route render delays a restored task without improving first paint. Settings,
 * History and draft surfaces stay off the phone warm-up list.
 *
 * On the desktop the first idle moment can come before the window has drawn
 * anything, and code that is here by then is drawn in the same commit as the
 * tabs. The task page is large enough to hold them back, so whatever brings it
 * waits for `releaseTaskPageWarmUp`. A tab in front that needs it asks for it
 * itself when it is drawn, ahead of this.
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
];

const DESKTOP_ONLY_WARMERS: ReadonlyArray<RouteChunkWarmer> = [
  // Preload both halves of the Start Page so the next render can
  // show the composer without a Suspense fallback.
  {
    module: "@/components/home/landing-draft-surface",
    load: () => preloadLandingDraftSurface(),
  },
  {
    module: "@/providers/draft-surface-provider",
    load: () => preloadDraftSurfaceProvider(),
  },
  {
    module: "@/components/epics/history-surface",
    load: () => import("@/components/epics/history-surface"),
  },
  {
    module: "@/components/settings/settings-surface",
    load: () => import("@/components/settings/settings-surface"),
  },
  // The experimental layout editor's sample workspace (Settings >
  // Appearance). Off by default, and never a phone boot path.
  {
    module: "@/components/sample-workspace/sample-workspace-surface",
    load: () =>
      import("@/components/sample-workspace/sample-workspace-surface"),
  },
];

/** The warmed modules that are the task page, or import it. */
const TASK_PAGE_MODULES: ReadonlySet<string> = new Set([
  "@/components/epic-tabs/epic-surface",
  "@/components/home/landing-draft-surface",
]);

export function routeChunkWarmers(
  mobileApp: boolean,
): ReadonlyArray<RouteChunkWarmer> {
  return mobileApp ? EPIC_WARMERS : [...EPIC_WARMERS, ...DESKTOP_ONLY_WARMERS];
}

export function warmRouteChunks(): void {
  if (typeof window === "undefined") return;
  // The module-level router is created before the mobile entry sets its
  // platform flag. Read that flag at idle, never while scheduling the work.
  whenIdle(() => {
    if (warmed) return;
    warmed = true;
    const mobileApp = isMobileApp();
    const warmers = routeChunkWarmers(mobileApp);
    if (mobileApp || windowDrawn) {
      warm(warmers);
      return;
    }
    warm(warmers.filter(({ module }) => !TASK_PAGE_MODULES.has(module)));
    warmTaskPage = () => {
      whenIdle(() => {
        warm(warmers.filter(({ module }) => TASK_PAGE_MODULES.has(module)));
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
