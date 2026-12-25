// The app itself shows, not the welcome tour, while main cannot read its
// index: whether the person finished the tour is not known yet.
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { nodeDesktopStateFs } from "../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
// The first load of the app's root can outlast a case's time limit on a busy
// machine. Loaded here, it counts against no case.
import "@/routes/root-route-components";

vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/host-tray-command-listener", () => ({
  HostTrayCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
vi.mock("@/components/layout/bridges/tab-navigation-route-bridge", () => ({
  TabNavigationRouteBridge: () => null,
}));
vi.mock("@/components/layout/dialogs/window-host-modal-host", () => ({
  WindowHostModalHost: () => null,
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

afterEach(cleanup);

it("reports the app in front, before and after the index is read", async () => {
  let indexReadable = true;
  const first = await DesktopStateTestMain.create();
  await first.bridge.open({
    requestId: "first-launch",
    importReport: { kind: "complete", values: {} },
  });
  await first.service.setItem({
    requestId: "finished-long-ago",
    id: { key: persistKey(STORE_KEYS.onboarding), accountId: null },
    value: { version: 2, state: { completedAt: 1_700_000_000_000 } },
  });
  await first.quit();
  indexReadable = false;
  const main = await DesktopStateTestMain.createIn(
    first.directory,
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      readFile: (path) =>
        !indexReadable && path.endsWith("/import.json")
          ? Promise.reject(
              Object.assign(new Error("index unreadable"), { code: "EACCES" }),
            )
          : nodeDesktopStateFs.readFile(path),
    },
  );
  try {
    // A window of its own, whose preferences open before the app loads, as in
    // the desktop entry.
    vi.resetModules();
    const { openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    await openDesktopPreferences(main.bridge);
    const { RunnerHostProvider } =
      await import("@/providers/runner-host-provider");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { RootComponent } = await import("@/routes/root-route-components");
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "User One", email: "user@example.com" },
        { userId: "user-1", username: "User One" },
        [],
      );
    const runnerHost = createFakeRunnerHost({ hostLifecycle: null });
    const reported = vi.spyOn(runnerHost, "reportVisibleScreen");
    render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <QueryClientProvider client={new QueryClient()}>
          <RootComponent />
        </QueryClientProvider>
      </RunnerHostProvider>,
    );
    expect(reported).toHaveBeenCalled();
    indexReadable = true;
    await act(() => main.flush());

    expect(reported.mock.calls.map(([screen]) => screen.kind)).not.toContain(
      "onboarding",
    );
  } finally {
    indexReadable = true;
    await main.close();
  }
});
