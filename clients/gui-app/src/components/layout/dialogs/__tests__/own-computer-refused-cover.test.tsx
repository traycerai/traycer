import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  installAuthValidationFetch,
  installAuthValidationFetchFor,
} from "../../../../../__tests__/test-browser-apis";
import { useTileDoorCover } from "@/hooks/host/use-tile-door-cover";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { TileDoorCoverLayer } from "@/components/hosts/tile-door-cover";
import { WindowHostModalHost } from "@/components/layout/dialogs/window-host-modal-host";
import {
  HostReadinessControllerContext,
  type HostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import {
  appHostDoorObserver,
  noteHostTokenRefusal,
} from "@/lib/host/host-door-observer";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  hostDoorStateFor,
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const THIS_COMPUTER = "this-computer";
const OTHER_COMPUTER = "other-computer";

const TITLE = "This account cannot access this computer";
const TODAY = "Switch accounts to use it.";
const OWN = "Sign in again. If that doesn't work, switch accounts.";

const disposers: Array<() => void> = [];

const controller: HostReadinessController = {
  readinessFor: () => ({ kind: "ready" }),
  defaultHostPresentation: {
    recoveryInFlight: null,
    targetKind: "local",
    localBootIntent: false,
    localHostState: "unknown",
    stage: "loading",
    progress: null,
    lastProgress: null,
    provisioningError: null,
    ensureFailure: null,
    provisioning: false,
    removed: false,
    hostBusy: false,
    canManageHost: false,
    retryProvisioning: () => undefined,
    forceProvisioning: () => undefined,
    reinstall: () => undefined,
    configureShell: () => undefined,
    refreshDirectory: () => undefined,
    openSettings: () => undefined,
    compatibility: {
      status: "compatible",
      degraded: false,
      unreachable: false,
      hostStatus: null,
    },
  },
  hasBeenDefaultHostReady: false,
  startPageAwaitingHost: false,
};

/** This computer's registry row, as the account's list names it. */
function listedAs(
  owner: NonNullable<HostDirectoryEntry["owner"]>,
): RemoteHostDirectoryEntry {
  return { ...remoteEntry(THIS_COMPUTER, null), owner };
}

/**
 * A signed-in app on a computer whose host runs, with the account's computer
 * list holding `rows`. A computer removed from the account is not in it.
 */
async function signedInApp(rows: readonly RemoteHostDirectoryEntry[]) {
  disposers.push(installAuthValidationFetch());
  const localSnapshot = {
    hostId: THIS_COMPUTER,
    websocketUrl: "ws://127.0.0.1:43210/rpc",
    version: "2.0.0",
    pid: 4242,
    systemHostName: "Priya's laptop",
    displayName: "Priya's laptop",
    availability: "available",
  } as const;
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: localSnapshot,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: undefined,
  });
  await runnerHost.tokenStore.signIn(
    { token: "old-sign-in", refreshToken: "old-sign-in-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  const auth = new AuthService({ runnerHost });
  await auth.start();
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: rows }),
    onRegistryPollTick: null,
    authContextId: () => "user-1",
    credentialGeneration: () => 0,
    localHostIdSeeder: () => Promise.resolve(THIS_COMPUTER),
  });
  await directory.start();
  await directory.refresh();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let requestSeq = 0;
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `own-cover-${++requestSeq}`,
      handlers: {},
    }),
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
  });
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  disposers.push(() => {
    runtime.dispose();
    directory.dispose();
    auth.dispose();
  });
  const draw = (node: ReactNode) =>
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeContext.Provider value={binding}>
            <HostReadinessControllerContext.Provider value={controller}>
              {node}
            </HostReadinessControllerContext.Provider>
          </HostRuntimeContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
  return { runnerHost, draw, localSnapshot };
}

/** The window's cover for this computer, refused as not admitted. */
function refuseThisComputer(): void {
  act(() => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: THIS_COMPUTER,
          kind: "local",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: THIS_COMPUTER,
      pool: "disabled",
    });
    noteHostDoorState({
      hostId: THIS_COMPUTER,
      kind: "not-admitted",
      detail: null,
    });
  });
}

function LocalTile() {
  const cover = useTileDoorCover(THIS_COMPUTER);
  return cover === null ? null : (
    <TileDoorCoverLayer hostId={THIS_COMPUTER} cover={cover} />
  );
}

function Workspace() {
  if (!useShellLocalPlaneAdmission().admitted) return null;
  return (
    <>
      <button type="button">Other computer</button>
      <LocalTile />
      <WindowHostModalHost bypassed={false} taskOrStartPage />
    </>
  );
}

function buttonNames(surface: HTMLElement): readonly (string | null)[] {
  return within(surface)
    .queryAllByRole("button")
    .map((button) => button.textContent);
}

beforeEach(() => {
  useHostDoorStateStore.setState({ byHost: new Map() });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const dispose of disposers.splice(0).reverse()) dispose();
  useSelectionAuthorityStore.getState().reset();
  useHostDoorStateStore.setState({ byHost: new Map() });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("this computer refused this account", () => {
  it.each([
    { name: "not in the account's list", rows: [] },
    {
      name: "listed as the signed-in person's",
      rows: [listedAs({ kind: "user", id: "user-1" })],
    },
  ])(
    "offers Sign in again on the window's cover when it is $name",
    async ({ rows }) => {
      const app = await signedInApp(rows);
      refuseThisComputer();
      app.draw(<WindowHostModalHost bypassed={false} taskOrStartPage />);

      const surface = await screen.findByTestId("window-host-modal");
      expect(within(surface).getByRole("heading").textContent).toBe(TITLE);
      expect(within(surface).getByText(OWN)).toBeTruthy();
      expect(buttonNames(surface)).toEqual([
        "Sign in again",
        "Switch account",
        "Open settings",
      ]);
    },
  );

  it("offers both on the tile's cover", async () => {
    const app = await signedInApp([]);
    app.draw(
      <TileDoorCoverLayer
        hostId={THIS_COMPUTER}
        cover={{ kind: "not-admitted" }}
      />,
    );

    const cover = screen.getByTestId("tile-door-cover");
    await waitFor(() => expect(within(cover).getByText(OWN)).toBeTruthy());
    expect(buttonNames(cover)).toEqual(["Sign in again", "Switch account"]);
    fireEvent.click(
      within(cover).getByRole("button", { name: "Switch account" }),
    );
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe("signed-out"),
    );
  });

  it.each([
    {
      name: "this computer listed as another person's",
      rows: [listedAs({ kind: "user", id: "user-2" })],
      hostId: THIS_COMPUTER,
    },
    {
      name: "this computer listed as a team's",
      rows: [listedAs({ kind: "team", id: "team-1", name: "Northwind" })],
      hostId: THIS_COMPUTER,
    },
    { name: "another computer", rows: [], hostId: OTHER_COMPUTER },
  ])("keeps today's cover for $name", async ({ rows, hostId }) => {
    const app = await signedInApp(rows);
    app.draw(
      <TileDoorCoverLayer hostId={hostId} cover={{ kind: "not-admitted" }} />,
    );

    const cover = screen.getByTestId("tile-door-cover");
    expect(within(cover).getByText(TODAY)).toBeTruthy();
    expect(buttonNames(cover)).toEqual([]);
  });

  async function retry(result: "authorized" | "denied", second: boolean) {
    const app = await signedInApp([]);
    refuseThisComputer();
    app.draw(<Workspace />);
    await pressRetry(app.runnerHost);
    await answer(app.runnerHost, result, second);
  }

  async function pressRetry(runnerHost: MockRunnerHost) {
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() =>
      expect(runnerHost.deviceFlow.lastSession).not.toBeNull(),
    );
  }

  async function answer(
    runnerHost: MockRunnerHost,
    result: "denied" | "authorized",
    second: boolean,
  ) {
    if (second) disposers.push(installAuthValidationFetchFor("user-2"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      runnerHost.deviceFlow.emitResult(
        result === "denied"
          ? { kind: "denied" }
          : {
              kind: "authorized",
              token: "approved",
              refreshToken: "new-refresh",
            },
      );
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      second ? "user-2" : "user-1",
    );
    expect(useAuthStore.getState().status).toBe("signed-in");
  }

  it.each(["denied", "authorized"] as const)(
    "keeps an admission received before the browser answers %s",
    async (result) => {
      const app = await signedInApp([]);
      refuseThisComputer();
      app.draw(<Workspace />);
      await pressRetry(app.runnerHost);
      act(() => {
        disposers.push(appHostDoorObserver(THIS_COMPUTER).admitted());
      });
      await answer(app.runnerHost, result, false);
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(45001);
      });
      expect(hostDoorStateFor(THIS_COMPUTER)).toBeNull();
    },
  );

  it("focuses the waiting dialog so Enter cannot sign out", async () => {
    await retry("authorized", false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(document.activeElement).toBe(
      screen.getByTestId("window-host-modal"),
    );
  });

  async function reconnectTile() {
    const app = await signedInApp([]);
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: THIS_COMPUTER,
          kind: "local",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: OTHER_COMPUTER,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: THIS_COMPUTER,
      readyComputers: [THIS_COMPUTER, OTHER_COMPUTER],
      pool: "disabled",
    });
    authority.goCold(THIS_COMPUTER);
    noteHostTokenRefusal(THIS_COMPUTER, "not-admitted", "mint");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      authority.advance(1);
    });
    app.draw(<Workspace />);
    await screen.findByTestId("tile-door-cover");
    await pressRetry(app.runnerHost);
    await answer(app.runnerHost, "authorized", false);
    return app;
  }

  it("hides the reconnecting tile cover while the local host is down", async () => {
    const { runnerHost, localSnapshot } = await reconnectTile();
    const message = "Reconnecting to your computer.";
    expect(screen.getByText(message)).toBeTruthy();
    act(() => runnerHost.setLocalHost(null));
    expect(screen.queryByTestId("tile-door-cover")).toBeNull();
    act(() => runnerHost.setLocalHost(localSnapshot));
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("keeps the other computer usable while the tile reconnects", async () => {
    await reconnectTile();
    const checkTile = () => {
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Other computer" }),
      ).toBeTruthy();
      const tile = screen.getByTestId("tile-door-cover");
      expect(
        within(tile).getByText("Reconnecting to your computer."),
      ).toBeTruthy();
      expect(buttonNames(tile)).toEqual(["Switch account"]);
    };
    checkTile();
    act(() => {
      noteHostTokenRefusal(THIS_COMPUTER, "not-admitted", "mint");
    });
    checkTile();
    act(() => {
      disposers.push(appHostDoorObserver(THIS_COMPUTER).admitted());
    });
    expect(screen.queryByTestId("tile-door-cover")).toBeNull();
  });

  it.each([false, true])(
    "covers the workspace through registration (different user %s)",
    async (second) => {
      await retry("authorized", second);
      const connecting = () =>
        screen.getByText("Reconnecting to your computer.");
      expect(connecting()).toBeTruthy();
      expect(buttonNames(screen.getByTestId("window-host-modal"))).toEqual([
        "Switch account",
        "Open settings",
      ]);
      act(() => {
        vi.advanceTimersByTime(2600);
        noteHostTokenRefusal(THIS_COMPUTER, "not-admitted", "mint");
        vi.advanceTimersByTime(7700);
      });
      expect(connecting()).toBeTruthy();
      expect(screen.queryByText(TITLE)).toBeNull();
      act(() => {
        appHostDoorObserver(THIS_COMPUTER).admitted()();
      });
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(45000);
      });
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
    },
  );

  it("returns to the refusal immediately on denial", async () => {
    await retry("denied", false);
    expect(screen.getByText(OWN)).toBeTruthy();
  });

  it("shows a refusal of the newly minted token without waiting", async () => {
    await retry("authorized", false);
    act(() => {
      noteHostTokenRefusal(
        THIS_COMPUTER,
        "not-admitted",
        "fresh-token-refused",
      );
    });
    expect(screen.getByText(OWN)).toBeTruthy();
  });

  it("bounds a silent computer's registration wait", async () => {
    await retry("authorized", false);
    act(() => {
      vi.advanceTimersByTime(44998);
    });
    expect(screen.getByText("Reconnecting to your computer.")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(screen.getByText(OWN)).toBeTruthy();
  });

  it("writes a new sign-in over the held one at Sign in again", async () => {
    const app = await signedInApp([]);
    refuseThisComputer();
    app.draw(<WindowHostModalHost bypassed={false} taskOrStartPage />);
    const surface = await screen.findByTestId("window-host-modal");

    fireEvent.click(
      within(surface).getByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() =>
      expect(app.runnerHost.deviceFlow.lastSession).not.toBeNull(),
    );
    expect(hostDoorStateFor(THIS_COMPUTER)).toBeNull();
    act(() => {
      app.runnerHost.deviceFlow.emitResult({
        kind: "authorized",
        token: "new-sign-in",
        refreshToken: "new-sign-in-refresh",
      });
    });

    await waitFor(async () =>
      expect((await app.runnerHost.tokenStore.get())?.token).toBe(
        "new-sign-in",
      ),
    );
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe("signed-in"),
    );
  });
});
