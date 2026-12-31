// Details works from any surface because the app's root answers it, also while
// the default computer is not ready and the gate holds the page back.
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, it, vi } from "vitest";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RootComponent } from "@/routes/root-route-components";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxPageRequest,
  requestSandboxPage,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";

const host = vi.hoisted(() => ({ binding: null as object | null }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => host.binding,
  useAuthService: () => ({}),
}));
// The list names no sandbox, so there is no host to resolve.
vi.mock(
  "@/components/settings/host-scope/use-settings-host-entry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-settings-host-entry")
    >()),
    useHostEntryResolution: () => ({
      outcome: null,
      failed: false,
      retryStatus: null,
      account: { decides: false, listEntryHash: null },
    }),
  }),
);
vi.mock("@/components/layout/bridges/menu-command-listener", () => ({
  MenuCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/host-tray-command-listener", () => ({
  HostTrayCommandListener: () => null,
}));
vi.mock("@/components/layout/bridges/notification-emission-controller", () => ({
  NotificationEmissionController: () => null,
}));
vi.mock("@/hooks/notifications/use-app-icon-badge", () => ({
  useAppIconBadge: () => undefined,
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

afterEach(() => {
  cleanup();
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useAuthStore.getState().setSignedOut();
});

it("answers a sandbox's Details from the app's root, outside the readiness gate", async () => {
  host.binding = createFakeSandboxBinding();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "User One", email: "user@example.com" },
      { userId: "user-1", username: "User One" },
      [],
    );
  render(
    <RunnerHostProvider
      runnerHost={createFakeRunnerHost({ hostLifecycle: null })}
    >
      <QueryClientProvider client={new QueryClient()}>
        <RootComponent />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  act(() => requestSandboxPage("sbx_1", null));

  await screen.findByRole("dialog", { name: "This sandbox was destroyed" });
});
