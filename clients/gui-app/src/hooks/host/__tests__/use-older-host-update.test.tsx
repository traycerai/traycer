vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const remoteTransport = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return { ...actual, createRemoteHostTransport: remoteTransport };
  },
);

const socketBuilds = vi.hoisted(() => ({ rpc: 0, stream: 0 }));
vi.mock(
  "@traycer-clients/shared/host-transport/ws-rpc-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/ws-rpc-client")
      >();
    class CountingWsRpcClient {
      constructor() {
        socketBuilds.rpc += 1;
      }
    }
    return {
      ...actual,
      WsRpcClient: CountingWsRpcClient,
    };
  },
);
vi.mock(
  "@traycer-clients/shared/host-transport/ws-stream-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/ws-stream-client")
      >();
    class CountingWsStreamClient {
      constructor() {
        socketBuilds.stream += 1;
      }
    }
    return {
      ...actual,
      WsStreamClient: CountingWsStreamClient,
    };
  },
);

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: () => 0,
}));

const authErrorToast = vi.hoisted(() => ({
  show: vi.fn<(error: unknown, fallback: string) => void>(),
}));
vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: authErrorToast.show,
}));

import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { JSX } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sandboxFacts } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { setHostRepairVersion } from "@/lib/host/host-repair-version";
import { setWebApp } from "@/lib/mobile-app";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SelectionIncompatibility } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  IHostManagement,
  OlderHostUpdateState,
} from "@traycer-clients/shared/platform/runner-host";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { WindowHostModal } from "@/components/layout/dialogs/window-host-modal";
import { HostUpdateRequiredAction } from "@/components/settings/host-scope/host-update-required-action";
import {
  buildOverviewManagement,
  NOT_INSTALLED_CONTROLLER_STATUS,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { installAuthValidationFetch } from "../../../../__tests__/test-browser-apis";
import { AuthService } from "@/lib/auth/auth-service";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { lastLocalHostIdKey } from "@/lib/persist";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  EpicViewTab,
} from "@/stores/epics/canvas/types";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";

const HOST_ID = "host-remote";
const TEST_FLOOR = "2.0.0";

const OLDER_HOST: SelectionIncompatibility = {
  code: "older-host",
  hostVersion: "1.5.4",
  minSupportedVersion: "9.9.9",
  clientCompatibility: null,
};

const AUTHN = "http://localhost:5005";

type PatchAnswer = "ok" | "invalid" | "network-error" | "not-found";

const patchCalls: Array<{ readonly url: string; readonly body: string }> = [];
let patchAnswer: PatchAnswer = "ok";
let restoreFetch: (() => void) | null = null;
let canvasStateBeforeTest: Pick<
  EpicCanvasStore,
  "tabsById" | "canvasByTabId"
> | null = null;

interface OpenedRuntime {
  readonly auth: AuthService;
  readonly directory: HostDirectoryService;
  readonly runtime: HostRuntime<HostRpcRegistry>;
}

const opened: OpenedRuntime[] = [];

function remoteHost(
  updateState: "pending" | "current" | "required",
  version: string,
): RemoteHostDirectoryEntry {
  const base = remoteEntry(HOST_ID, null);
  return {
    ...base,
    version,
    remoteStatus: {
      ...base.remoteStatus,
      updateState,
      appVersion: version,
    },
  };
}

function installPolicyFetch(): void {
  const restoreValidation = installAuthValidationFetch();
  const validationFetch = globalThis.fetch;
  const stub = (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ): Promise<Response> => {
    let url: string;
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.toString();
    } else {
      url = input.url;
    }
    if ((init?.method ?? "GET") === "PATCH" && url.includes("/api/v3/hosts/")) {
      const raw = init?.body;
      if (typeof raw !== "string") {
        return Promise.reject(new Error("PATCH body was not text"));
      }
      patchCalls.push({ url, body: raw });
      if (patchAnswer === "network-error") {
        return Promise.reject(new TypeError("offline"));
      }
      if (patchAnswer === "invalid") {
        return Promise.resolve(new Response(null, { status: 400 }));
      }
      if (patchAnswer === "not-found") {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            host_id: HOST_ID,
            update_policy: "manual",
            desired_version:
              raw === JSON.stringify({ desiredVersion: "latest" })
                ? "latest:4645de30-aef5-4d84-ae00-f492080a4de7"
                : TEST_FLOOR,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    }
    return validationFetch(input, init);
  };
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: stub,
  });
  restoreFetch = restoreValidation;
}

function managementFor(
  applyStaged: IHostManagement["applyStaged"] | null,
  olderHostUpdate: OlderHostUpdateState | null,
): IHostManagement | null {
  if (applyStaged === null) {
    return null;
  }
  return buildOverviewManagement({
    applyStaged,
    getHostControllerStatus: () =>
      Promise.resolve({ ...NOT_INSTALLED_CONTROLLER_STATUS, olderHostUpdate }),
    convergeReady: () =>
      Promise.resolve({
        kind: "ok",
        value: { running: false, version: null },
      }),
  });
}

function renderUpdate(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  runnerHost: MockRunnerHost,
  narration: JSX.Element | undefined,
): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeContext.Provider value={binding}>
          <HostUpdateRequiredAction
            hostId={HOST_ID}
            detail={OLDER_HOST}
            testId="host-scope-update-host"
          />
          <DirectoryAppVersion />
          {narration}
        </HostRuntimeContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

function DirectoryAppVersion(): JSX.Element {
  const entry = useHostDirectoryEntry(HOST_ID);
  const appVersion =
    entry !== null && isRemoteHostDirectoryEntry(entry)
      ? (entry.remoteStatus.appVersion ?? "unknown")
      : "missing";
  return <span data-testid="directory-app-version">{appVersion}</span>;
}

interface SignedInHarness {
  readonly directory: HostDirectoryService;
  readonly rows: { current: readonly HostDirectoryEntry[] };
}

async function renderSignedIn(
  args: {
    readonly localHostId: string | null;
    readonly reachableLocalHost?: boolean;
    readonly entry: HostDirectoryEntry | null;
    readonly applyStaged: IHostManagement["applyStaged"] | null;
    /** What desktop main says of the update, as a surface that did not ask sees it. */
    readonly olderHostUpdate?: OlderHostUpdateState;
  },
  narration: JSX.Element | undefined,
): Promise<SignedInHarness> {
  const rows: SignedInHarness["rows"] = {
    current: args.entry === null ? [] : [args.entry],
  };
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN,
    localHost:
      args.reachableLocalHost && args.localHostId !== null
        ? {
            hostId: args.localHostId,
            websocketUrl: "ws://127.0.0.1:43210/rpc",
            version: "1.5.4",
            pid: 4242,
            systemHostName: "Test computer",
            displayName: "Test computer",
            availability: "available",
          }
        : null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: args.localHostId !== null,
    traycerCli: undefined,
    hostManagement: managementFor(
      args.applyStaged,
      args.olderHostUpdate ?? null,
    ),
    lastKnownLocalHostId: args.localHostId,
  });
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  await auth.start();
  const directory = createAuthBoundHostDirectory({
    auth,
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({
        kind: "hosts",
        entries: rows.current,
      }),
    localHostIdSeeder: () => Promise.resolve(args.localHostId),
    onRegistryPollTick: null,
  });
  await directory.start();
  await directory.refresh();
  let requestSeq = 0;
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    singleAttemptMessenger: null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `older-host-${++requestSeq}`,
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    ),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
  });
  opened.push({ auth, directory, runtime });
  renderUpdate(
    {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: null,
    },
    runnerHost,
    narration,
  );
  return { directory, rows };
}

function hostNarration(isTargetHost: boolean): JSX.Element {
  return (
    <WindowHostModal
      cause="no-usable-host"
      variant={olderHostUpdateVariant(HOST_ID, isTargetHost, "1.5.4")}
      failureBody={null}
      onRetry={null}
      retryPending={false}
      onOpenSettings={() => undefined}
      offersSignInAgain={false}
      showReportIssue={false}
      settingsEmphasis="button"
    />
  );
}

function updateButton(): HTMLButtonElement {
  const button = screen.getByTestId("host-scope-update-host");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("update control is not a button");
  }
  return button;
}

function expectPatch(desiredVersion: string): void {
  expect(patchCalls).toEqual([
    {
      url: `${AUTHN}/api/v3/hosts/${HOST_ID}`,
      body: JSON.stringify({ desiredVersion }),
    },
  ]);
}

function expectNoDial(): void {
  expect(remoteTransport).not.toHaveBeenCalled();
  expect(socketBuilds).toEqual({ rpc: 0, stream: 0 });
}

beforeEach(() => {
  const canvasState = useEpicCanvasStore.getState();
  canvasStateBeforeTest = {
    tabsById: canvasState.tabsById,
    canvasByTabId: canvasState.canvasByTabId,
  };
  socketBuilds.rpc = 0;
  socketBuilds.stream = 0;
  remoteTransport.mockReset();
  patchCalls.length = 0;
  patchAnswer = "ok";
  authErrorToast.show.mockReset();
  installPolicyFetch();
});

afterEach(() => {
  cleanup();
  for (const item of opened.splice(0)) {
    item.runtime.dispose();
    item.directory.dispose();
    item.auth.dispose();
  }
  restoreFetch?.();
  restoreFetch = null;
  useAuthStore.getState().setSignedOut();
  if (canvasStateBeforeTest !== null) {
    useEpicCanvasStore.setState(canvasStateBeforeTest);
    canvasStateBeforeTest = null;
  }
  useSettingsHostScopeStore.getState().reset();
  setWebApp(false);
  setHostRepairVersion(null);
  window.localStorage.removeItem(lastLocalHostIdKey());
});

const REQUESTED_CHECK_IN =
  "Update requested. Running work will finish before it updates.";

function ownOld(
  updateState: "pending" | "required",
  connectivity: "connectable" | "offline",
): RemoteHostDirectoryEntry {
  const base = remoteHost(updateState, "1.5.4");
  return {
    ...base,
    remoteStatus: { ...base.remoteStatus, connectivity },
  };
}

async function renderWeb(
  repairVersion: string | null,
  entry: RemoteHostDirectoryEntry,
): Promise<void> {
  setWebApp(true);
  setHostRepairVersion(repairVersion);
  await renderSignedIn(
    { localHostId: null, entry, applyStaged: null },
    undefined,
  );
}

describe("useOlderHostUpdate on the web, for a computer below the floor", () => {
  const old = remoteHost("current", "1.5.4");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits for confirmation before a repair that cuts off older desktop and phone apps", async () => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    await renderWeb("2.0.1", old);

    updateButton().click();

    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /desktop and phone apps.*older apps will .*connect/i,
      ),
    );
    expect(patchCalls).toHaveLength(0);

    updateButton().click();
    await waitFor(() => expectPatch("2.0.1"));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a computer of unknown version",
      { ...old, remoteStatus: { ...old.remoteStatus, appVersion: null } },
      "latest",
    ],
    [
      "a computer already at the floor",
      { ...old, remoteStatus: { ...old.remoteStatus, appVersion: "2.0.0" } },
      "latest",
    ],
    [
      "a person's own sandbox",
      { ...old, sandbox: sandboxFacts(null) },
      TEST_FLOOR,
    ],
    [
      "a team's computer",
      { ...old, owner: { kind: "team" as const, id: "team-1", name: "Team" } },
      TEST_FLOOR,
    ],
  ])("asks %s for %s", async (_label, entry, desiredVersion) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderWeb("2.0.1", entry);

    updateButton().click();

    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(patchCalls.map((call) => call.body)).toEqual([
        JSON.stringify({ desiredVersion }),
      ]);
    });
  });

  it.each([null, "1.9.0", "2.1.0-rc.1"])(
    "offers no button when the release to ask for is %s",
    async (repairVersion) => {
      await renderWeb(repairVersion, old);

      expect(screen.getByRole("status").textContent).toBe(
        "Update Traycer on that computer to use it here.",
      );
      expect(screen.queryByTestId("host-scope-update-host")).toBeNull();
    },
  );

  it("replaces the button after the press even while the registry still says required", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderWeb(TEST_FLOOR, ownOld("required", "connectable"));

    updateButton().click();

    await waitFor(() => {
      expect(screen.queryByTestId("host-scope-update-host")).toBeNull();
    });
    expect(screen.getByRole("status").textContent).toBe(REQUESTED_CHECK_IN);
  });

  it.each([
    ["connectable", REQUESTED_CHECK_IN],
    [
      "offline",
      "Update requested. It can update when that computer is back online and its work is finished.",
    ],
  ] as const)(
    "says a recorded request is waiting on a fresh page, computer %s",
    async (connectivity, line) => {
      await renderWeb("2.0.1", ownOld("pending", connectivity));

      expect(screen.getByRole("status").textContent).toBe(
        `Update pending${line}`,
      );
      expect(screen.queryByTestId("host-scope-update-host")).toBeNull();
    },
  );
});

const PUBLISHED_CHAT = {
  taskId: "epic-1",
  chatId: "agent-1",
  ownerUserId: "user-1",
  ownerHostId: HOST_ID,
  name: "Published agent title",
  hostId: "reading-host",
};

const SAVED_CHAT = {
  type: "chat",
  id: "agent-1",
  instanceId: "saved-title-tile",
  name: "Saved agent title",
  hostId: HOST_ID,
} as const;

function seedChatTab(epicId: string, tile: EpicCanvasTileRef): void {
  const store = useEpicCanvasStore.getState();
  const tab: EpicViewTab = { tabId: tile.instanceId, epicId, name: "Task" };
  const canvas: EpicCanvasState = {
    root: null,
    activePaneId: null,
    sizesByGroupId: {},
    tilesByInstanceId: { [tile.instanceId]: tile },
  };
  useEpicCanvasStore.setState({
    tabsById: { ...store.tabsById, [tab.tabId]: tab },
    canvasByTabId: { ...store.canvasByTabId, [tab.tabId]: canvas },
  });
}

const NAMED_AGENT_ACTIVITY = {
  workingAgents: [{ agentId: "agent-1", epicId: "epic-1" }],
  activeTerminalAgents: 0,
  busyTerminals: 0,
  pendingCreates: 0,
};

describe("useOlderHostUpdate remote write", () => {
  it.each([
    [
      "matches the local host id even when it is not the target",
      HOST_ID,
      false,
      "Traycer Host is running a version this app can't talk to. Update the host to continue - your agents and history are untouched.",
    ],
    [
      "uses remote copy when the target flag is true but the id is remote",
      "host-local",
      true,
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    ],
  ] as const)(
    "modal copy: %s",
    async (_label, localHostId, isTargetHost, copy) => {
      await renderSignedIn(
        {
          localHostId,
          entry: null,
          applyStaged: null,
        },
        hostNarration(isTargetHost),
      );

      expect(
        screen.getByTestId("window-host-modal-description").textContent,
      ).toBe(copy);
    },
  );

  it.each([
    [null, "latest"],
    ["1.5.4", TEST_FLOOR],
    ["2.0.0", "latest"],
    ["not-a-version", "latest"],
  ] as const)(
    "with registry version %s, requests %s without dialing the remote host",
    async (version, desiredVersion) => {
      await renderSignedIn(
        {
          localHostId: null,
          entry: version === null ? null : remoteHost("current", version),
          applyStaged: null,
        },
        undefined,
      );

      updateButton().click();

      await waitFor(() => expectPatch(desiredVersion));
      expectNoDial();
    },
  );

  it("asks a remote host for its newest version on desktop when the host is not this machine", async () => {
    const applyCalls: Array<readonly [string, boolean]> = [];
    const applyStaged: IHostManagement["applyStaged"] = (trigger, force) => {
      applyCalls.push([trigger, force]);
      return Promise.resolve({
        kind: "ok",
        value: {
          appliedVersion: TEST_FLOOR,
          runningActivated: false,
          applied: false,
        },
      });
    };
    await renderSignedIn(
      {
        localHostId: "this-machine",
        entry: null,
        applyStaged,
      },
      undefined,
    );

    updateButton().click();

    await waitFor(() => {
      expect(patchCalls).toHaveLength(1);
    });
    expectPatch("latest");
    expect(applyCalls).toEqual([]);
    expectNoDial();
  });

  it("installs the local host with a manual apply and does not patch", async () => {
    const applyCalls: Array<readonly [string, boolean]> = [];
    const applyStaged: IHostManagement["applyStaged"] = (trigger, force) => {
      applyCalls.push([trigger, force]);
      return Promise.resolve({
        kind: "ok",
        value: {
          appliedVersion: TEST_FLOOR,
          runningActivated: true,
          applied: true,
        },
      });
    };
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        entry: null,
        applyStaged,
      },
      undefined,
    );

    updateButton().click();

    await waitFor(() => {
      expect(applyCalls).toEqual([["manual", false]]);
    });
    expect(patchCalls).toEqual([]);
    expectNoDial();
  });

  it.each([
    ["invalid", "That update wasn't valid."],
    ["network-error", "Couldn't reach Traycer to update this host."],
    ["not-found", "This host is no longer available."],
  ] as const)(
    "reports the %s request failure inline without dialing",
    async (kind, message) => {
      patchAnswer = kind;
      await renderSignedIn(
        {
          localHostId: null,
          entry: null,
          applyStaged: null,
        },
        undefined,
      );

      updateButton().click();

      await waitFor(() => {
        expect(screen.getByRole("alert").textContent).toBe(message);
      });
      expect(authErrorToast.show).not.toHaveBeenCalled();
      expectPatch("latest");
      expectNoDial();
    },
  );

  it("says that the update waits for the agents where it was requested", async () => {
    const applyStaged: IHostManagement["applyStaged"] = () =>
      Promise.resolve({
        kind: "busy",
        continuation: "retry-with-force",
        message: "The host has work in progress.",
      });
    await renderSignedIn(
      { localHostId: HOST_ID, entry: null, applyStaged },
      undefined,
    );

    updateButton().click();

    expect((await screen.findByRole("status")).textContent).toBe(
      "Couldn't check what's running. This computer updates when it's free.",
    );
    expect(patchCalls).toEqual([]);
  });

  it("names published work and asks before it stops mixed work to update", async () => {
    seedChatTab("epic-1", makePublishedChatTileRef(PUBLISHED_CHAT));
    const applyCalls: Array<readonly [string, boolean]> = [];
    const activity = {
      workingAgents: [
        { agentId: "agent-1", epicId: "epic-1" },
        { agentId: "agent-2", epicId: "epic-2" },
      ],
      activeTerminalAgents: 0,
      busyTerminals: 1,
      pendingCreates: 0,
    };
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        entry: null,
        applyStaged: (trigger, force) => {
          applyCalls.push([trigger, force]);
          return new Promise(() => undefined);
        },
        olderHostUpdate: {
          kind: "host-busy",
          message: "The host has work in progress.",
          activity,
        },
      },
      undefined,
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "2 agents and 1 terminal are still working. This computer updates when they finish. If one is waiting for your answer, stop it to update.",
    );
    const stop = screen.getByRole("button", { name: "Stop them and update" });
    fireEvent.click(stop);
    const dialog = screen.getByTestId("host-busy-force-defer-dialog");
    const sessions = within(dialog).getByLabelText("Running sessions");
    expect(
      within(sessions).getByText("Agent · Published agent title"),
    ).toBeTruthy();
    expect(within(sessions).getByText("1 agent")).toBeTruthy();
    expect(
      within(sessions).getByText("1 terminal running a command"),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(applyCalls).toEqual([]);

    fireEvent.click(stop);
    expect(screen.getByText("Agent · Published agent title")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Force update" }));
    await waitFor(() => {
      expect(applyCalls).toEqual([["manual", true]]);
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Stopping work to update this computer…",
    );
  });

  it.each([
    [
      "unknown activity",
      undefined,
      "Couldn't check what's running. This computer updates when it's free.",
      "Stop work and update",
    ],
    [
      "agent activity",
      {
        workingAgents: [{ agentId: "agent-1", epicId: "epic-1" }],
        activeTerminalAgents: 0,
        busyTerminals: 0,
        pendingCreates: 0,
      },
      "1 agent is still working. This computer updates when it finishes. If it's waiting for your answer, stop it to update.",
      "Stop it and update",
    ],
    ["idle activity", "idle", "This computer will update shortly.", null],
    [
      "terminal activity",
      {
        workingAgents: [],
        activeTerminalAgents: 0,
        busyTerminals: 1,
        pendingCreates: 0,
      },
      "A command is still running in a terminal. This computer updates when it finishes.",
      "Stop it and update",
    ],
  ] as const)(
    "describes %s without inventing work",
    async (_label, activity, copy, button) => {
      await renderSignedIn(
        {
          localHostId: HOST_ID,
          entry: null,
          applyStaged: () => new Promise(() => undefined),
          olderHostUpdate: {
            kind: "host-busy",
            message: "The host has work in progress.",
            ...(activity === undefined ? {} : { activity }),
          },
        },
        undefined,
      );

      expect((await screen.findByRole("status")).textContent).toBe(copy);
      if (button === null) {
        expect(
          screen.queryByRole("button", { name: "Stop work and update" }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Stop it and update" }),
        ).toBeNull();
        return;
      }
      fireEvent.click(screen.getByRole("button", { name: button }));
      const dialog = screen.getByTestId("host-busy-force-defer-dialog");
      if (activity === undefined) {
        expect(within(dialog).queryByText("Running sessions")).toBeNull();
        expect(
          within(dialog).queryByTestId("host-busy-work-counts"),
        ).toBeNull();
        expect(
          within(dialog).getByText(
            "Couldn't check what's running. Updating now may stop work.",
          ),
        ).toBeTruthy();
      } else if (copy.startsWith("A command")) {
        expect(
          within(dialog).getByText("1 terminal running a command"),
        ).toBeTruthy();
      }
      expect(
        within(dialog).getByRole("button", { name: "Force update" }),
      ).toBeTruthy();
      expect(within(dialog).getByTestId("host-busy-defer")).toBeTruthy();
    },
  );

  it("uses a saved chat title only for the exact task and host while signed in", async () => {
    seedChatTab("epic-1", SAVED_CHAT);
    seedChatTab("epic-1", makePublishedChatTileRef(PUBLISHED_CHAT));
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        reachableLocalHost: true,
        entry: null,
        applyStaged: () => new Promise(() => undefined),
        olderHostUpdate: {
          kind: "host-busy",
          message: "Couldn't check what's running. Updating now may stop work.",
          activity: NAMED_AGENT_ACTIVITY,
        },
      },
      undefined,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Stop it and update" }),
    );
    const sessions = screen.getByLabelText("Running sessions");
    expect(
      within(sessions).getByText("Agent · Saved agent title"),
    ).toBeTruthy();
    expect(within(sessions).queryByText("1 agent")).toBeNull();
  });

  it.each([
    ["wrong host", "epic-1", { ...SAVED_CHAT, hostId: "another-host" }, false],
    ["wrong task", "another-epic", SAVED_CHAT, false],
    ["signed out", "epic-1", SAVED_CHAT, true],
    [
      "local reader only",
      "epic-1",
      makePublishedChatTileRef({
        ...PUBLISHED_CHAT,
        hostId: HOST_ID,
        ownerHostId: "other-host",
      }),
      false,
    ],
    [
      "another account",
      "epic-1",
      makePublishedChatTileRef({ ...PUBLISHED_CHAT, ownerUserId: "user-2" }),
      false,
    ],
    [
      "another published task",
      "epic-1",
      makePublishedChatTileRef({ ...PUBLISHED_CHAT, taskId: "other-epic" }),
      false,
    ],
    [
      "another tab task",
      "other-epic",
      makePublishedChatTileRef(PUBLISHED_CHAT),
      false,
    ],
    [
      "another chat",
      "epic-1",
      makePublishedChatTileRef({ ...PUBLISHED_CHAT, chatId: "other-agent" }),
      false,
    ],
    [
      "signed-out copy",
      "epic-1",
      makePublishedChatTileRef(PUBLISHED_CHAT),
      true,
    ],
  ] as const)(
    "does not use a saved chat title for %s",
    async (_case, tabEpicId, tile, signedOut) => {
      seedChatTab(tabEpicId, tile);
      await renderSignedIn(
        {
          localHostId: HOST_ID,
          reachableLocalHost: true,
          entry: null,
          applyStaged: () => new Promise(() => undefined),
          olderHostUpdate: {
            kind: "host-busy",
            message:
              "Couldn't check what's running. Updating now may stop work.",
            activity: NAMED_AGENT_ACTIVITY,
          },
        },
        undefined,
      );
      if (signedOut) useAuthStore.getState().setSignedOut();

      fireEvent.click(
        await screen.findByRole("button", { name: "Stop it and update" }),
      );
      const sessions = screen.getByLabelText("Running sessions");
      expect(within(sessions).getByText("1 agent")).toBeTruthy();
      expect(within(sessions).queryByText(/Agent ·/)).toBeNull();
    },
  );

  it.each([
    [
      "check-failed",
      "Couldn't check for updates. The app tries again on its own.",
    ],
    [
      "no-update",
      "No update is available for this computer yet. The app checks again on its own.",
    ],
  ] as const)("says that the app looks again (%s)", async (kind, line) => {
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        entry: null,
        applyStaged: () => Promise.reject(new Error("not asked")),
        olderHostUpdate: { kind },
      },
      undefined,
    );

    expect((await screen.findByRole("status")).textContent).toBe(line);
    expect(
      screen.queryByRole("button", { name: /Stop .*and update/ }),
    ).toBeNull();
  });

  it("shows why the app's own attempt failed", async () => {
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        entry: null,
        applyStaged: () => Promise.reject(new Error("not asked")),
        olderHostUpdate: {
          kind: "failed",
          message: "The background service failed to start.",
          errorCode: null,
        },
      },
      undefined,
    );

    expect(
      (await screen.findByTestId("host-ensure-failure-message")).textContent,
    ).toBe("The background service failed to start.");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("acknowledges a running host when the apply placed no new bytes", async () => {
    const applyStaged: IHostManagement["applyStaged"] = () =>
      Promise.resolve({
        kind: "ok",
        value: {
          appliedVersion: TEST_FLOOR,
          runningActivated: true,
          applied: false,
        },
      });
    await renderSignedIn(
      { localHostId: HOST_ID, entry: null, applyStaged },
      undefined,
    );

    updateButton().click();

    expect((await screen.findByRole("status")).textContent).toBe(
      "Host is running. Checking its version.",
    );
  });

  it("keeps a local apply failure inline", async () => {
    const applyStaged: IHostManagement["applyStaged"] = () =>
      Promise.resolve({
        kind: "failed",
        message: "Couldn't apply the staged host.",
        errorCode: null,
      });
    await renderSignedIn(
      {
        localHostId: HOST_ID,
        entry: null,
        applyStaged,
      },
      undefined,
    );

    updateButton().click();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-ensure-failure-message").textContent,
      ).toBe("Couldn't apply the staged host.");
    });
    expect(authErrorToast.show).not.toHaveBeenCalled();
    expect(patchCalls).toEqual([]);
    expectNoDial();
  });

  it("acknowledges the update request independently of the directory status", async () => {
    await renderSignedIn(
      {
        localHostId: null,
        entry: remoteHost("current", "1.5.4"),
        applyStaged: null,
      },
      undefined,
    );

    updateButton().click();

    await waitFor(() => {
      expect(patchCalls).toHaveLength(1);
    });
    expectPatch(TEST_FLOOR);
    await waitFor(() => {
      expect(updateButton().disabled).toBe(false);
    });
    expect(screen.getByRole("status").textContent).toContain(
      REQUESTED_CHECK_IN,
    );
    expect(screen.queryByText("Update pending")).toBeNull();
    expectNoDial();
  });

  it("explains that a host below authn's support floor will update after check-in and idle", async () => {
    await renderSignedIn(
      {
        localHostId: null,
        entry: remoteHost("required", "1.5.4"),
        applyStaged: null,
      },
      undefined,
    );

    updateButton().click();

    expect((await screen.findByRole("status")).textContent).toBe(
      "Update required. The host will update after it checks in and its running work finishes.",
    );
    expectPatch(TEST_FLOOR);
    expectNoDial();
  });

  it("replaces the action with pending status, then restores it when the directory clears pending", async () => {
    const harness = await renderSignedIn(
      {
        localHostId: null,
        entry: remoteHost("pending", "1.5.4"),
        applyStaged: null,
      },
      undefined,
    );

    expect(screen.queryByTestId("host-scope-update-host")).toBeNull();
    expect(screen.getByText("Update pending")).toBeTruthy();
    expect(
      screen.getByText(
        "Applied on this host's next check-in — within ~10 minutes, and only when no sessions are running.",
      ),
    ).toBeTruthy();
    expect(patchCalls).toEqual([]);

    harness.rows.current = [remoteHost("current", "1.5.4")];
    await harness.directory.refresh();
    await waitFor(() => {
      expect(screen.queryByText("Update pending")).toBeNull();
      expect(screen.getByTestId("host-scope-update-host")).toBeTruthy();
    });
    expect(updateButton().disabled).toBe(false);
    updateButton().click();
    await waitFor(() => {
      expect(patchCalls).toHaveLength(1);
    });
    expectPatch(TEST_FLOOR);
    expectNoDial();
  });

  it("publishes an appVersion-only change through the directory subscriber", async () => {
    const harness = await renderSignedIn(
      {
        localHostId: null,
        entry: remoteHost("current", "1.5.4"),
        applyStaged: null,
      },
      undefined,
    );

    expect(screen.getByTestId("directory-app-version").textContent).toBe(
      "1.5.4",
    );
    const currentEntry = harness.rows.current[0];
    if (!isRemoteHostDirectoryEntry(currentEntry)) {
      throw new Error("expected the remote host directory entry");
    }
    const updatedEntry: RemoteHostDirectoryEntry = {
      ...currentEntry,
      remoteStatus: {
        ...currentEntry.remoteStatus,
        appVersion: "1.5.5",
      },
    };
    harness.rows.current = [updatedEntry];
    expect(updatedEntry.version).toBe("1.5.4");
    expect(updatedEntry.remoteStatus.updateState).toBe("current");

    await harness.directory.refresh();

    await waitFor(() => {
      expect(screen.getByTestId("directory-app-version").textContent).toBe(
        "1.5.5",
      );
    });
    expectNoDial();
  });

  it("explains a missing sign-in at the gate without dialing", async () => {
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: AUTHN,
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: undefined,
      hostManagement: null,
    });
    renderUpdate(null, runnerHost, undefined);

    updateButton().click();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "Sign in to update this host.",
      );
    });
    expect(authErrorToast.show).not.toHaveBeenCalled();
    expect(patchCalls).toEqual([]);
    expectNoDial();
  });
});
