import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { createServer } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { resolveShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RootComponent } from "@/routes/root-route-components";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";

const route = vi.hoisted(() => ({ pathname: "/" }));
const host = vi.hoisted(() => ({ binding: null as object | null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => host.binding,
  useAuthService: () => ({}),
}));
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
    options.select({
      location: { pathname: route.pathname, search: {} },
      matches: [],
    }),
}));
vi.mock("@/components/layout/host-ready-gate", () => ({
  HostReadyGate: () => null,
}));

const PROFILE = {
  userId: "user-1",
  userName: "User One",
  email: "user@example.com",
} as const;
const METADATA = { userId: "user-1", username: "User One" } as const;
const TICKET = "ticket_0123456789-abcdef";
const TITLE = "Connect @my_triage_bot";

afterEach(() => {
  cleanup();
  route.pathname = "/";
  useOnboardingStore.getState().reset();
  useAuthStore.getState().setSignedOut();
});

function mountRoot(hasLocalHost: boolean) {
  const listeners = new Set<(link: ConnectorAppLink) => void>();
  let held: ConnectorAppLink | null = {
    kind: "telegram-ticket",
    ticket: TICKET,
  };
  const runnerHost = createFakeRunnerHost({
    hasLocalHost,
    hostLifecycle: null,
    onConnectorAppLink: (handler) => {
      listeners.add(handler);
      const pending = held;
      held = null;
      if (pending !== null) handler(pending);
      return { dispose: () => void listeners.delete(handler) };
    },
  });
  const server = createServer({
    telegramTicket: {
      username: "my_triage_bot",
      choices: [],
      chosen: null,
    },
  });
  const queryClient = createAppQueryClient();
  const tree = () => (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <BotConnectorSettingsClientContext value={server.client}>
          <RootComponent />
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  const view = render(tree());
  return {
    listeners,
    isHeld: () => held !== null,
    rerender: () => view.rerender(tree()),
  };
}

describe("RootComponent connector app link gate", () => {
  it("does not subscribe while authStatus is unverified, even on an admitted desktop shell", () => {
    useOnboardingStore.getState().complete();
    useAuthStore.getState().setUnverifiedSession(PROFILE, METADATA);
    expect(
      resolveShellLocalPlaneAdmission("unverified", true, false).admitted,
    ).toBe(true);

    const { listeners, isHeld } = mountRoot(true);

    expect(listeners.size).toBe(0);
    expect(isHeld()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not subscribe while onboarding is due or on /onboarding", () => {
    useAuthStore.getState().setSignedIn(PROFILE, METADATA, []);
    const { listeners, isHeld, rerender } = mountRoot(true);

    expect(listeners.size).toBe(0);
    expect(isHeld()).toBe(true);

    route.pathname = "/onboarding";
    act(() => {
      useOnboardingStore.getState().complete();
    });
    rerender();

    expect(listeners.size).toBe(0);
    expect(isHeld()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("subscribes once signed in past onboarding and opens a held link", async () => {
    useAuthStore.getState().setUnverifiedSession(PROFILE, METADATA);
    const { listeners, isHeld } = mountRoot(true);
    expect(listeners.size).toBe(0);

    act(() => {
      useAuthStore.getState().setSignedIn(PROFILE, METADATA, []);
    });
    expect(listeners.size).toBe(0);
    expect(isHeld()).toBe(true);

    act(() => {
      useOnboardingStore.getState().complete();
    });

    expect(listeners.size).toBe(1);
    expect(isHeld()).toBe(false);
    await screen.findByRole("dialog", { name: TITLE });
  });
});
