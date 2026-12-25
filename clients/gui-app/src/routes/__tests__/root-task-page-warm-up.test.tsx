// The desktop warms the task page up only once the window has drawn. The app's
// root is drawn before that too, while the gate still waits for the computer.
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { warmRouteChunks } from "@/lib/warm-route-chunks";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RootComponent } from "@/routes/root-route-components";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";

const seen = vi.hoisted(() => ({
  binding: null as object | null,
  gateOpen: false,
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
  Outlet: () => <p>First screen</p>,
}));
vi.mock("@/components/layout/host-ready-gate", () => ({
  HostReadyGate: (props: { readonly children: ReactNode }) =>
    seen.gateOpen ? props.children : null,
}));
// Beside the drawn screen and not part of it.
vi.mock("@/components/layout/host-readiness-controller", () => ({
  HostScopeReady: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskImportBridge: () => null,
}));
vi.mock("@/components/layout/bridges/quit-intercept-bridge", () => ({
  QuitInterceptBridge: () => null,
}));
vi.mock("@/hooks/organization/organization-provider", () => ({
  OrganizationProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/diff-worker-pool-provider", () => ({
  DiffWorkerPoolProvider: (props: { readonly children: ReactNode }) =>
    props.children,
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

it("lets the task page be warmed up once the gate has opened on the first screen", async () => {
  seen.binding = createFakeSandboxBinding();
  const runnerHost = createFakeRunnerHost({ hostLifecycle: null });
  const queryClient = new QueryClient();
  const root = () => (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <RootComponent />
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  warmRouteChunks();
  await vi.waitFor(() => expect(seen.imported).toContain("epics layout"));

  const view = render(root());
  await act(() => vi.dynamicImportSettled());
  expect(view.queryByText("First screen")).toBeNull();
  expect(seen.imported).toEqual(["epics layout"]);

  seen.gateOpen = true;
  view.rerender(root());
  expect(view.getByText("First screen")).not.toBeNull();
  await vi.waitFor(() =>
    expect(seen.imported.toSorted()).toEqual([
      "Start Page",
      "epics layout",
      "task page",
    ]),
  );
});
