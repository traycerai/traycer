// The desktop warms the task page up only once the window has drawn: the app's
// root says so, also while the gate still holds the page back.
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { warmRouteChunks } from "@/lib/warm-route-chunks";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RootComponent } from "@/routes/root-route-components";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";

const seen = vi.hoisted(() => ({
  binding: null as object | null,
  imported: [] as string[],
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => seen.binding,
  useAuthService: () => ({}),
}));
vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/host-tray-command-listener", () => ({
  HostTrayCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouterState: (options: {
    readonly select: (state: object) => unknown;
  }): unknown =>
    options.select({ location: { pathname: "/", search: {} }, matches: [] }),
}));
vi.mock("@/components/layout/host-ready-gate", () => ({
  HostReadyGate: () => null,
}));

// Every warmed module, each recording that it ran.
vi.mock("@/routes/epics-layout-route-components", () => {
  seen.imported.push("epics layout");
  return {};
});
vi.mock("@/routes/epic-tab-route-components", () => ({}));
vi.mock("@/routes/draft-route-components", () => ({}));
vi.mock("@/components/home-focus/home-focus-view", () => ({}));
vi.mock("@/providers/draft-surface-provider", () => ({
  DraftSurfaceProvider: () => null,
}));
vi.mock("@/components/epics/history-surface", () => ({}));
vi.mock("@/components/settings/settings-surface", () => ({}));
vi.mock("@/components/sample-workspace/sample-workspace-surface", () => ({}));
vi.mock("@/components/epic-tabs/epic-surface", () => {
  seen.imported.push("task page");
  return { EpicSurface: () => null };
});
vi.mock("@/components/home/landing-draft-surface", () => {
  seen.imported.push("Start Page");
  return { LandingDraftSurface: () => null };
});

beforeEach(() => {
  vi.stubGlobal("requestIdleCallback", (run: () => void) => {
    queueMicrotask(run);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lets the task page be warmed up once the app's root is drawn", async () => {
  seen.binding = createFakeSandboxBinding();
  warmRouteChunks();
  await vi.waitFor(() => expect(seen.imported).toContain("epics layout"));
  await vi.dynamicImportSettled();
  expect(seen.imported).toEqual(["epics layout"]);

  render(
    <RunnerHostProvider
      runnerHost={createFakeRunnerHost({ hostLifecycle: null })}
    >
      <QueryClientProvider client={new QueryClient()}>
        <RootComponent />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  await vi.waitFor(() =>
    expect(seen.imported.toSorted()).toEqual([
      "Start Page",
      "epics layout",
      "task page",
    ]),
  );
});
