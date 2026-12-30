import type { FirstPartyClientKind } from "@traycer/protocol/framework/index";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import {
  preloadDraftSurfaceProvider,
  preloadLandingDraftSurface,
} from "@/stores/tabs/kinds/draft";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import { hostedChatSurfaces } from "@/stores/tabs/kinds/surface-code";
import { preloadHistoryModalContent } from "@/stores/tabs/overlays/history";
import { preloadSettingsModalContent } from "@/stores/tabs/overlays/settings";

/**
 * Eagerly warm the heavy tab surface chunks shortly after startup, so the first
 * open of a tab doesn't pay the code-split chunk download: in the Vite dev
 * server a multi-second unbundled-ESM transform waterfall for the whole
 * epic-canvas module graph, in a packaged build a one-off prebuilt-chunk fetch.
 * Importing the source modules at idle primes Vite's module graph (dev) / the
 * browser's module cache (prod).
 *
 * This warms the module graph ONLY. It does not run route loaders, so no host
 * RPCs are issued here - it is pure code priming, safe to run during the
 * cold-start RPC storm because `requestIdleCallback` defers it to thread gaps.
 *
 * The phone warms only its epic list at first idle. Waiting for the first
 * route render delays a restored task without improving first paint. Settings,
 * History and draft surfaces stay off the phone warm-up list.
 *
 * The website adds the Start Page and stops there: its chunks come over the
 * person's network, and the rest is megabytes nobody asked for yet.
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
  // The top-level tab host reaches every surface through
  // `tabSurfaceDescriptor(kind).render()`, which returns a `lazy()` or
  // `deferredComponent()` component - so NOTHING statically imports these
  // modules. Each one must be warmed by name or the first open of that tab
  // kind pays the cold dynamic import as a blank pane. `epic-surface` is the
  // expensive one: it owns `EpicRouteSessionBody` + `EpicSidebarColumn` +
  // `EpicSessionProvider`. `surface-modules-are-warmed.test.ts` keeps
  // this list in sync with the surface imports in `stores/tabs/kinds/`.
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
];

/** The warmed modules that are the task page, or import it. */
const TASK_PAGE_MODULES: ReadonlySet<string> = new Set([
  "@/components/epic-tabs/epic-surface",
  "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
  "@/components/home/landing-draft-surface",
]);

export function routeChunkWarmers(
  shell: FirstPartyClientKind,
): ReadonlyArray<RouteChunkWarmer> {
  switch (shell) {
    case "mobile":
      return EPIC_WARMERS;
    case "web":
      return [...EPIC_WARMERS, ...START_PAGE_WARMERS];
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
