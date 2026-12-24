import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { UserMenu } from "@/components/auth/user-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { NewTerminalPicker } from "@/components/epic-canvas/sidebar/new-terminal-picker";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { installAuthValidationFetch } from "../../../../__tests__/test-browser-apis";
const openSettings = vi.fn();
vi.mock("@/stores/tabs/system-tab-modal-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/tabs/system-tab-modal-bridge")
  >()),
  getSystemTabModalApi: () => ({ openSettings }),
}));

function buildHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function makeMessengerFactory(): (args: {
  registry: HostRpcRegistry;
}) => IHostMessenger<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => "req-1",
      handlers: {
        "host.status": () =>
          Promise.resolve({
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          }),
      },
    });
}

function installFetch(): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

function mountMenu(host: MockRunnerHost, children: ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <RunnerHostProvider runnerHost={host}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={makeMessengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">…</div>}
          >
            <TooltipProvider>{children}</TooltipProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

describe("<UserMenu /> host section", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "test-user",
        userName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { userId: "test-user", username: "Ada Lovelace" },
      [],
    );
    restoreFetch = installFetch();
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useDesktopDialogStore.getState().close();
    useSelectionAuthorityStore.getState().reset();
    openSettings.mockClear();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useDesktopDialogStore.getState().close();
    restoreFetch();
    useSelectionAuthorityStore.getState().reset();
  });

  it.each([false, true])(
    "keeps the base menu, composer and terminal trigger with no pool address (computer: %s)",
    async (hasComputer) => {
      const host = buildHost();
      const hostId = "host-local";
      if (hasComputer) {
        host.setLocalHost({
          hostId,
          websocketUrl: "ws://127.0.0.1:4917/rpc",
          version: "1.2.3",
          pid: 4242,
          systemHostName: "Studio",
          displayName: "Studio",
          availability: "available",
        });
      }
      const restoreValidation = installAuthValidationFetch();
      await host.tokenStore.signIn(
        { token: "menu-test-token", refreshToken: "menu-test-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      const poolSession = "unexpected-presence-in-no-address-build";
      try {
        expect(host.poolBaseUrl).toBe("");
        poolSessionPresence.sessionEstablished(POOL_HOST_ID, poolSession);
        mountMenu(
          host,
          <>
            <UserMenu
              userName="Test User"
              email="test@example.com"
              avatarUrl={null}
              showAppSettings={false}
              triggerTooltip={null}
              trigger={null}
            />
            <LandingComposer
              draftId={null}
              pendingCreateId={null}
              initialSettings={null}
              workspaceControls={() => null}
            />
            <NewTerminalPicker
              epicId="epic-1"
              tabId="tab-1"
              onLaunched={null}
            />
          </>,
        );
        await waitFor(() => {
          const selection = useSelectionAuthorityStore.getState();
          expect(selection.attached).toBe(true);
          expect(selection.servingPeer).toEqual(
            hasComputer ? { kind: "computer", hostId } : null,
          );
        });
        expect(
          screen
            .getByRole("button", { name: "New terminal" })
            .matches(":disabled"),
        ).toBe(false);
        expect(
          screen.queryByRole("button", { name: "Start a sandbox" }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Connect a computer" }),
        ).toBeNull();
        fireEvent.click(screen.getByTestId("user-menu-trigger"));
        expect(screen.queryByText(POOL_HOST_LABEL, { exact: true })).toBeNull();
        expect(
          await screen.findByRole("menuitem", { name: "Drafts" }),
        ).toBeTruthy();
        expect(screen.queryByRole("menuitemradio")).toBeNull();
        expect(screen.queryByTestId("user-menu-manage-hosts")).toBeNull();
        expect(screen.queryByTestId("user-menu-app-settings")).toBeNull();
      } finally {
        poolSessionPresence.sessionLost(POOL_HOST_ID, poolSession);
        restoreValidation();
      }
    },
  );

  it("opens host settings from the account menu", async () => {
    mountMenu(
      buildHost(),
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings
        triggerTooltip={null}
        trigger={null}
      />,
    );
    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    await screen.findByTestId("user-menu-identity");
    expect(screen.getByText("Drafts")).toBeTruthy();
    expect(screen.getByText("App settings")).toBeTruthy();
    expect(screen.getByText("Manage subscription")).toBeTruthy();
    expect(screen.getByText("Sign out")).toBeTruthy();
    fireEvent.click(screen.getByTestId("user-menu-manage-hosts"));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith({
      section: "host",
      tab: "updates",
      resetToGeneral: false,
      draft: null,
      hostId: null,
    });
  });
});
