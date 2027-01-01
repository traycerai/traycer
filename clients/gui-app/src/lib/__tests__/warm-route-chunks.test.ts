import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeChunkWarmers } from "@/lib/warm-route-chunks";

const EPIC_MODULES = [
  "@/components/epic-tabs/epic-surface",
  "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
];

const WEB_TASK_MODULES = [
  "@/stores/epics/open-epic/runtime/worker/fetch-epic-runtime-worker",
  "@/markdown/shiki-parts",
];

const WEB_MODULES = [
  ...EPIC_MODULES,
  "@/components/home/landing-draft-surface",
  "@/providers/draft-surface-provider",
  ...WEB_TASK_MODULES,
];

const LATE_PARTS = [
  "@/components/layout-editor/inspector/inspector-panel",
  "@/components/layout-editor/ghost-depiction",
  "@/components/task-bots/bot-settings-dialog",
  "@/components/composer/drafts/drafts-dialog",
  "@/components/factory-dashboard/task-dashboard-dialog",
  "@/components/epic-canvas/panels/epic-usage-dialog",
  "@/components/usage-analytics/echarts-chart",
  "@/components/epic-canvas/renderers/browser-session-tile",
  "@/components/home/terminal-panel/landing-browser-tile",
  "@/components/epic-canvas/renderers/comm-graph-tile",
];

const DESKTOP_MODULES = [
  ...EPIC_MODULES,
  "@/components/home/landing-draft-surface",
  "@/providers/draft-surface-provider",
  "@/components/epics/history-surface",
  "@/components/settings/settings-surface",
  "@/components/epics/history-modal-content",
  "@/components/settings/settings-modal-content",
  "@/components/sample-workspace/sample-workspace-surface",
  ...LATE_PARTS,
];

// The task page, the Start Page that imports it, and the parts nobody has
// opened yet.
const AFTER_WINDOW_MODULES = [
  "@/components/epic-tabs/epic-surface",
  "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
  "@/components/home/landing-draft-surface",
  ...LATE_PARTS,
];

// Every warmed module is replaced by a stub that records its own evaluation,
// so the assertions see what `warmRouteChunks` actually imported rather than
// what a list claims it would.
const imported = new Set<string>();

// The modules warmed through deferred components, which read the module's
// component exports.
const COMPONENT_EXPORTS: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [
    "@/stores/epics/open-epic/runtime/worker/fetch-epic-runtime-worker",
    ["fetchEpicRuntimeWorker"],
  ],
  ["@/components/epic-tabs/epic-surface", ["EpicSurface"]],
  [
    "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
    ["HostedChatSurfaces"],
  ],
  ["@/components/epics/history-modal-content", ["HistoryModalContent"]],
  ["@/components/settings/settings-modal-content", ["SettingsModalContent"]],
  ["@/components/home/landing-draft-surface", ["LandingDraftSurface"]],
  ["@/providers/draft-surface-provider", ["DraftSurfaceProvider"]],
  ["@/components/layout-editor/inspector/inspector-panel", ["InspectorPanel"]],
  ["@/components/layout-editor/ghost-depiction", ["GhostDepiction"]],
  ["@/components/composer/drafts/drafts-dialog", ["DraftsDialog"]],
  ["@/components/task-bots/bot-settings-dialog", ["BotSettingsDialogMount"]],
  [
    "@/components/factory-dashboard/task-dashboard-dialog",
    ["TaskDashboardDialog", "TaskDashboardTile"],
  ],
  ["@/components/epic-canvas/panels/epic-usage-dialog", ["EpicUsageDialog"]],
  ["@/components/usage-analytics/echarts-chart", ["EChartsChart"]],
  [
    "@/components/epic-canvas/renderers/browser-session-tile",
    ["BrowserSessionTile"],
  ],
  [
    "@/components/home/terminal-panel/landing-browser-tile",
    ["LandingBrowserTile"],
  ],
  ["@/components/epic-canvas/renderers/comm-graph-tile", ["CommGraphTile"]],
]);

// Fresh module instances per test: `warmRouteChunks` runs once per module
// lifetime, and `isMobileApp()` must be read from the instance it imports.
// `doMock` rather than hoisted `mock`: a hoisted factory's module is cached
// across `resetModules`, so it would record only the first test's import.
// A module in `missing` fails to load the way a chunk the renderer cannot
// read does: its dynamic import rejects.
async function loadWarmer(mobileApp: boolean, missing: ReadonlyArray<string>) {
  vi.resetModules();
  for (const specifier of [...DESKTOP_MODULES, ...WEB_TASK_MODULES]) {
    vi.doMock(specifier, () => {
      if (missing.includes(specifier)) {
        throw new TypeError(
          `Failed to fetch dynamically imported module: ${specifier}`,
        );
      }
      imported.add(specifier);
      return Object.fromEntries(
        (COMPONENT_EXPORTS.get(specifier) ?? []).map((name) => [
          name,
          () => null,
        ]),
      );
    });
  }
  const mobile = await import("@/lib/mobile-app");
  mobile.setMobileApp(mobileApp);
  return import("@/lib/warm-route-chunks");
}

async function settleImports(): Promise<void> {
  await vi.dynamicImportSettled();
}

describe("warmRouteChunks", () => {
  beforeEach(() => {
    imported.clear();
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", (run: () => void) =>
      window.setTimeout(run, 0),
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    const mobile = await import("@/lib/mobile-app");
    mobile.setMobileApp(false);
    mobile.setWebApp(false);
  });

  it("warms only the task and Start Page surfaces on the website", async () => {
    const { warmRouteChunks, releaseTaskPageWarmUp } = await loadWarmer(
      false,
      [],
    );
    const mobile = await import("@/lib/mobile-app");

    warmRouteChunks();
    // The shell says which it is after the router asked to be warmed.
    mobile.setWebApp(true);
    releaseTaskPageWarmUp();
    await vi.runAllTimersAsync();
    await settleImports();

    expect([...imported].toSorted()).toEqual([...WEB_MODULES].toSorted());
  });

  it("warms every surface but the task page at idle on desktop, and that one once the window has drawn", async () => {
    const { warmRouteChunks, releaseTaskPageWarmUp } = await loadWarmer(
      false,
      [],
    );

    warmRouteChunks();
    await settleImports();
    expect([...imported]).toEqual([]);
    await vi.runAllTimersAsync();
    await settleImports();
    expect([...imported].toSorted()).toEqual(
      DESKTOP_MODULES.filter(
        (module) => !AFTER_WINDOW_MODULES.includes(module),
      ).toSorted(),
    );

    releaseTaskPageWarmUp();
    await vi.runAllTimersAsync();
    await settleImports();
    expect([...imported].toSorted()).toEqual([...DESKTOP_MODULES].toSorted());
  });

  it("warms every surface on desktop in one idle moment when the window has drawn before it", async () => {
    const { warmRouteChunks, releaseTaskPageWarmUp } = await loadWarmer(
      false,
      [],
    );

    warmRouteChunks();
    releaseTaskPageWarmUp();
    // A busy window's next idle moment can be 2 s away.
    await vi.runOnlyPendingTimersAsync();
    await settleImports();

    expect([...imported].toSorted()).toEqual([...DESKTOP_MODULES].toSorted());
  });

  it("warms only the epic surface at idle on the phone, before the first render", async () => {
    const { warmRouteChunks } = await loadWarmer(true, []);

    warmRouteChunks();
    await settleImports();
    expect([...imported]).toEqual([]);
    await vi.runAllTimersAsync();
    await settleImports();
    expect([...imported].toSorted()).toEqual([...EPIC_MODULES].toSorted());

    warmRouteChunks();
    await vi.runAllTimersAsync();
    await settleImports();

    expect([...imported].toSorted()).toEqual([...EPIC_MODULES].toSorted());
    expect(imported).not.toContain("@/components/settings/settings-surface");
    expect(imported).not.toContain("@/components/epics/history-surface");
  });

  it("warms only the epic list on the phone when a router was warmed before setMobileApp", async () => {
    // Mirrors boot: `router.tsx` builds and warms a module-level router
    // before the mobile entry calls `setMobileApp(true)`, and that router
    // never renders.
    const { warmRouteChunks } = await loadWarmer(false, []);
    const mobile = await import("@/lib/mobile-app");

    warmRouteChunks();
    mobile.setMobileApp(true);
    warmRouteChunks();

    await vi.runAllTimersAsync();
    await settleImports();
    // Even the never-rendered module-level router warms the phone list.
    expect([...imported].toSorted()).toEqual([...EPIC_MODULES].toSorted());

    warmRouteChunks();
    await vi.runAllTimersAsync();
    await settleImports();

    expect([...imported].toSorted()).toEqual([...EPIC_MODULES].toSorted());
  });

  it("leaves no unhandled rejection when a warmed chunk fails to load", async () => {
    const missing = [
      "@/components/home/landing-draft-surface",
      "@/components/epics/history-surface",
    ];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const { warmRouteChunks, releaseTaskPageWarmUp } = await loadWarmer(
        false,
        missing,
      );
      // The warmer's own logger instance: `loadWarmer` resets the module graph.
      const { appLogger } = await import("@/lib/logger");
      const warn = vi.spyOn(appLogger, "warn");

      warmRouteChunks();
      releaseTaskPageWarmUp();
      await vi.runAllTimersAsync();
      await settleImports();
      // Node reports an unhandled rejection only after the microtask queue
      // drains, so give it one real macrotask.
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toEqual([]);
      expect([...imported].toSorted()).toEqual(
        DESKTOP_MODULES.filter(
          (module) => !missing.includes(module),
        ).toSorted(),
      );
      expect(
        warn.mock.calls
          .map(([message, fields]) => [message, fields.module])
          .toSorted(),
      ).toEqual(
        missing
          .toSorted()
          .map((module) => [
            "[warm-route-chunks] chunk warm-up failed",
            module,
          ]),
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("routeChunkWarmers", () => {
  it("pins the exact phone warmer list, in order", () => {
    expect(routeChunkWarmers("mobile").map((warmer) => warmer.module)).toEqual([
      "@/components/epic-tabs/epic-surface",
      "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
    ]);
  });

  it("pins the exact desktop warmer list, in order", () => {
    expect(routeChunkWarmers("desktop").map((warmer) => warmer.module)).toEqual(
      [
        "@/components/epic-tabs/epic-surface",
        "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
        "@/components/home/landing-draft-surface",
        "@/providers/draft-surface-provider",
        "@/components/epics/history-surface",
        "@/components/settings/settings-surface",
        "@/components/epics/history-modal-content",
        "@/components/settings/settings-modal-content",
        "@/components/sample-workspace/sample-workspace-surface",
        ...LATE_PARTS,
      ],
    );
  });
});
