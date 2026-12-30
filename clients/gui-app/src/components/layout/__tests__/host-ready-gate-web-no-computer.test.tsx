import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  useHostBinding,
  type HostDirectoryService,
  type HostRpcRegistry,
} from "@/lib/host";
import { DefaultHostReadyGate } from "@/components/layout/host-readiness-controller";
import { HostReadinessControllerProvider } from "@/components/layout/host-readiness-controller";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { setWebApp } from "@/lib/mobile-app";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { HostCompatibilityProvider } from "@/lib/host/compatibility-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { installAuthValidationFetch } from "../../../../__tests__/test-browser-apis";

const sandboxes = vi.hoisted(() => ({ isLoading: false }));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: sandboxes.isLoading ? undefined : { providers: [] },
    isLoading: sandboxes.isLoading,
  }),
}));
vi.mock("@/components/layout/header/app-header", () => ({
  AppHeader: () => <header />,
}));

function personalSandbox(state: "creating" | "awake" | "destroyed") {
  const entry = sandboxHostEntry("host-sandbox", null);
  if (entry.sandbox === null) throw new Error("fixture lost its sandbox");
  return { ...entry, sandbox: { ...entry.sandbox, state } };
}

function teamComputer(): RemoteHostDirectoryEntry {
  return {
    ...sandboxHostEntry("host-team", { id: "team-1", name: "Team" }),
    sandbox: null,
  };
}

function offOwnComputer(): RemoteHostDirectoryEntry {
  const entry = sandboxHostEntry("host-own", null);
  return {
    ...entry,
    sandbox: null,
    transportDialability: "not-dialable",
    remoteStatus: { ...entry.remoteStatus, connectivity: "offline" },
  };
}

let restoreFetch: () => void = () => undefined;
const queryClients: QueryClient[] = [];

async function mountGate(initial: ReadonlyArray<RemoteHostDirectoryEntry>) {
  restoreFetch = installAuthValidationFetch();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
    hostManagement: null,
    lastKnownLocalHostId: null,
  });
  await runnerHost.tokenStore.signIn(
    { token: "web-token", refreshToken: "web-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  queryClients.push(queryClient);
  let rows = initial;
  const remoteFetcher = () =>
    Promise.resolve({ kind: "hosts" as const, entries: [...rows] });
  const directoryRef: {
    current: HostDirectoryService | null;
  } = { current: null };
  function CaptureDirectory() {
    directoryRef.current = useHostBinding()?.directory ?? null;
    return null;
  }

  const app = (
    <RunnerHostContext.Provider value={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          fallback={<div />}
          messengerFactory={(args) =>
            new MockHostMessenger<HostRpcRegistry>({
              registry: args.registry,
              requestId: () => "req-web-gate",
              handlers: {},
            })
          }
          invalidator={null}
          requestId={null}
          remoteFetcher={remoteFetcher}
        >
          <HostCompatibilityProvider>
            <HostReadinessControllerProvider
              onConfigureShell={() => undefined}
              onOpenSettings={() => undefined}
              startPageShown={false}
            >
              <CaptureDirectory />
              <DefaultHostReadyGate>
                <input aria-label="Message" />
              </DefaultHostReadyGate>
            </HostReadinessControllerProvider>
          </HostCompatibilityProvider>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: () => app }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => {
    expect(directoryRef.current?.hasSettledFleet()).toBe(true);
  });

  return {
    router,
    async list(next: ReadonlyArray<RemoteHostDirectoryEntry>) {
      rows = next;
      await act(async () => {
        await directoryRef.current?.refresh();
      });
    },
  };
}

const message = () => screen.queryByRole("textbox", { name: "Message" });
const connectButton = () =>
  screen.queryByRole("button", { name: "Connect a computer" });

describe("the ready gate on the website, for a person with no computer", () => {
  beforeEach(() => {
    setWebApp(true);
    sandboxes.isLoading = false;
  });

  afterEach(() => {
    cleanup();
    setWebApp(false);
    for (const client of queryClients.splice(0)) client.clear();
    restoreFetch();
    useAuthStore.getState().setSignedOut();
    useSelectionAuthorityStore.getState().reset();
    window.localStorage.clear();
  });

  it("keeps the same app mounted while the first sandbox is listed and wakes", async () => {
    const gate = await mountGate([personalSandbox("creating")]);
    const box = message();
    expect(box).not.toBeNull();

    await gate.list([personalSandbox("awake")]);

    expect(message()).toBe(box);
    expect(screen.queryByText("No host is available")).toBeNull();
  });

  it.each([
    ["only a team's computer", [teamComputer()]],
    ["only a destroyed sandbox", [personalSandbox("destroyed")]],
    ["nothing", []],
  ])("offers to connect a computer with %s listed", async (_name, rows) => {
    await mountGate(rows);

    await waitFor(() => {
      expect(screen.getByText("No computer connected.")).not.toBeNull();
    });
    expect(connectButton()).not.toBeNull();
    expect(message()).toBeNull();
  });

  it("opens Add host on the card itself, and drops it when the card goes", async () => {
    const gate = await mountGate([]);
    await waitFor(() => {
      expect(connectButton()).not.toBeNull();
    });
    const before = gate.router.state.location.href;

    fireEvent.click(screen.getByRole("button", { name: "Connect a computer" }));

    await act(() => gate.router.latestLoadPromise ?? Promise.resolve());
    expect(gate.router.state.location.href).toBe(before);
    expect(await screen.findByTestId("add-host-dialog")).not.toBeNull();

    await gate.list([personalSandbox("awake")]);

    await waitFor(() => {
      expect(useAddHostDialogStore.getState().open).toBe(false);
    });
  });

  it("holds the no-computer card back while the sandbox list loads", async () => {
    sandboxes.isLoading = true;
    await mountGate([]);

    expect(screen.getByTestId("host-gate-launch-mark")).not.toBeNull();
    expect(screen.queryByText("No computer connected.")).toBeNull();
  });

  it("leaves a person whose own computer is off to the usual gate", async () => {
    await mountGate([offOwnComputer()]);

    expect(screen.queryByText("No computer connected.")).toBeNull();
    // The usual gate here is the app itself.
    expect(message()).not.toBeNull();
  });

  it("leaves a team member's phone or desktop to the usual gate", async () => {
    setWebApp(false);
    await mountGate([teamComputer()]);

    expect(screen.queryByText("No computer connected.")).toBeNull();
    // The usual gate here is the app itself.
    expect(message()).not.toBeNull();
  });

  it("keeps the usual no-host card outside the website", async () => {
    setWebApp(false);
    await mountGate([]);

    await waitFor(() => {
      expect(screen.getByTestId("mobile-no-host")).not.toBeNull();
    });
    expect(screen.queryByText("No computer connected.")).toBeNull();
    expect(connectButton()).toBeNull();
  });
});
