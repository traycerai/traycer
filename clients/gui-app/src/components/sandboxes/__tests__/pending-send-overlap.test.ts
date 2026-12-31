import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  listAnswers,
  mocks,
  mount,
  NEW_TARGET,
  PERSONAL_ENVIRONMENT_ID,
  READY_SETTINGS_STATUS,
  RESUME_TARGET,
  SANDBOX_HOST,
  SANDBOX_ID,
  sandboxListState,
  sendFromTaskComposer,
} from "./pending-sandbox-send-fixture";
import { act, renderHook } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import * as remote from "@traycer-clients/shared/host-transport/remote/index";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useHostBinding } from "@/lib/host";
import { mountReturnWatch } from "@/lib/host/return-watch";
import * as owners from "@/lib/host/host-owner";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  clearSessionCreatedEpics,
  markEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

const transport = vi.hoisted(() => ({
  start: vi.fn<() => void>(),
  open: vi.fn(),
}));
vi.mock("@/lib/host/host-messenger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/host-messenger")>()),
  buildRawHostMessengerForTarget: () => ({
    remoteTransport: {
      session: {
        start: transport.start,
        close: () => {},
        isClosed: () => false,
        terminalFatal: () => null,
      },
    },
  }),
}));
vi.mock("@/lib/registries/epic-session-controller", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/epic-session-controller")
  >()),
  getEpicSessionController: () => ({ openStatusTransport: transport.open }),
}));

function watchDestination() {
  const { result } = renderHook(useHostBinding);
  const directory = result.current?.directory;
  if (!directory) throw new Error("missing directory");
  const kernel = new SelectionEvidenceKernel({
    client: {
      attach: () => Promise.reject(new Error("unexpected attachment")),
      reportEvidence: () => Promise.resolve(),
      onSelectionChanged: () => ({ dispose: () => undefined }),
      onLeasesChanged: () => ({ dispose: () => undefined }),
      onReattachRequired: () => ({ dispose: () => undefined }),
    },
    now: Date.now,
    log: silentAuthorityLog,
  });
  const requestContextProvider = new DefaultRequestContextProvider({
    origin: "renderer",
  });
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  vi.spyOn(requestContextProvider, "current").mockReturnValue({
    ...context,
    identity: { ...context.identity, userId: "user-1" },
  });
  const watch = mountReturnWatch({
    kernel,
    directory,
    requestContextProvider,
    awakeChatSandboxes: {
      read: () => new Set(),
      subscribe: () => () => undefined,
    },
    registry: hostRpcRegistry,
    auth: {
      revalidateForReconnect: () =>
        Promise.reject(new Error("unexpected reconnect")),
    },
    authnBaseUrl: "https://authn.traycer.invalid",
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: Date.now,
    }),
    requestId: () => "request-1",
  });
  onTestFinished(() => {
    watch.dispose();
    kernel.dispose();
  });
}

function publishedTask() {
  const registry = __getOpenEpicRegistryForTests();
  const handle = registry.acquire("epic-1", () =>
    openStoreForTest({
      epicId: "epic-1",
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    }),
  );
  handleHostIds.set(handle, "origin");
  markEpicCreatedThisSession("epic-1", "origin");
  handle.store.setState({
    snapshotLoaded: true,
    hostTransportStatus: "open",
    cloudSyncStatus: "connected",
    permissionRole: "owner",
    statusAuthorityEpoch: "published",
    durabilityStatus: "cloud",
  });
  vi.spyOn(owners, "readHostOwner").mockReturnValue({
    kind: "user",
    id: "user-1",
  });
  const stream = new FakeStreamClient(true);
  transport.open.mockReturnValue({ wsStreamClient: stream, close: () => {} });
  onTestFinished(() => {
    registry.release("epic-1", "discard", null);
    clearSessionCreatedEpics();
    resetNegotiatedStreamVersions();
  });
  return vi.spyOn(stream, "subscribe");
}

type Path = "create" | "wake" | "short wake";
type RecordTime = (event: string) => void;

// Only the wire is timed. The return watch and the first settings RPC
// compete to start one dial. The settings receipt arrives 1312 ms after
// the RPC gets its connection. Opening the task cannot move that deadline.
function destinationConnection(record: RecordTime, subscribed: () => boolean) {
  const ready = Promise.withResolvers<void>();
  const changes = new Set<() => void>();
  vi.spyOn(remote, "subscribeRemoteSessionReadiness").mockImplementation(
    (listener) => {
      changes.add(listener);
      return () => {
        changes.delete(listener);
      };
    },
  );
  let dialing = false;
  let connected = false;
  vi.spyOn(remote, "hasReadyRemoteSession").mockImplementation(
    (id) => id === SANDBOX_HOST && connected,
  );
  // The watch and the first host RPC share a single connection.
  function dial() {
    if (dialing) return;
    dialing = true;
    record("dial");
    setTimeout(() => {
      connected = true;
      recordNegotiatedStreamMethodVersions(
        SANDBOX_HOST,
        new Map([["epic.status.subscribe", { major: 1, minor: 3 }]]),
      );
      record("connected");
      for (const change of changes) change();
      ready.resolve();
    }, 800);
  }
  transport.start.mockImplementation(dial);
  let statusBeforeReceipt = false;
  mocks.readSettings.mockImplementation(async () => {
    record("settings requested");
    dial();
    await ready.promise;
    await new Promise((resolve) => setTimeout(resolve, 1312));
    statusBeforeReceipt = subscribed();
    record("settings ready");
    return READY_SETTINGS_STATUS;
  });

  return () => statusBeforeReceipt;
}

// The control plane takes 100 ms to accept the POST. An ordinary two-second
// poll can see the short wake already awake. The other two paths see an
// attaching row before the first Awake. No test directly grants Send demand.
function controlPlane(path: Path, start: number, record: RecordTime) {
  const waiting = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state: path === "create" ? "creating" : "resuming",
    phase: "attaching",
  });
  const awake = {
    ...waiting,
    state: "awake",
    guestConfigured: true,
    phase: "ready",
  } as const;
  let admitted = false;
  const entry = sandboxHostEntry(SANDBOX_HOST, null);
  mocks.directoryRows = path === "create" ? [] : [entry];
  mocks.findById.mockImplementation(
    (id) => mocks.directoryRows.find((host) => host.hostId === id) ?? null,
  );
  const row = () => {
    if (!admitted) return { ...waiting, state: "suspended" } as const;
    return Date.now() - start < (path === "short wake" ? 1800 : 3800)
      ? waiting
      : awake;
  };
  sandboxListState.realRows = true;
  mocks.createSandbox.mockImplementation(async () => {
    record("create");
    await new Promise((resolve) => setTimeout(resolve, 100));
    admitted = true;
    mocks.directoryRows = [entry];
    return {
      kind: "ok",
      accepted: {
        sandboxId: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        sandbox: waiting,
      },
    };
  });
  mocks.realWake = true;
  mocks.runSandboxVerb.mockImplementation(async () => {
    record("resume");
    await new Promise((resolve) => setTimeout(resolve, 100));
    admitted = true;
    return {
      kind: "ok",
      settled: false,
      state: "resuming",
      sandbox: waiting,
    };
  });

  mocks.getSandbox.mockImplementation(() =>
    Promise.resolve({ kind: "ok", sandbox: row() }),
  );
  mocks.listSandboxes.mockImplementation(() =>
    Promise.resolve(listAnswers(path === "create" && !admitted ? [] : [row()])),
  );
}

// Recorded from the same mounted consumers on c106767118, with only
// this test and its fixture installed. Times are ms from the composer Send.
const scenarios = [
  {
    path: "create",
    main: {
      Send: 0,
      create: 0,
      "settings requested": 4100,
      dial: 4100,
      connected: 4900,
      "settings ready": 6212,
      "epic.createChat": 6713,
    },
  },
  {
    path: "wake",
    main: {
      Send: 0,
      resume: 0,
      "settings requested": 4100,
      dial: 4100,
      connected: 4900,
      "settings ready": 6212,
      "epic.createChat": 6713,
    },
  },
  {
    path: "short wake",
    main: {
      Send: 0,
      resume: 0,
      "settings requested": 2100,
      dial: 2100,
      connected: 2900,
      "settings ready": 4212,
      "epic.createChat": 4713,
    },
  },
] as const;

it.each(scenarios)(
  "overlaps the destination connection on $path up to chat dispatch",
  async ({ path, main }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    const start = Date.now();
    const trace = new Map<string, number>();
    const record = (event: string) => {
      trace.set(event, Date.now() - start);
    };
    const subscribe = publishedTask();
    const openedDuringSetup = destinationConnection(
      record,
      () => subscribe.mock.calls.length === 1,
    );
    controlPlane(path, start, record);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const surface = newConversationSurfaceKey("epic-1");
    useStagedSandboxStore
      .getState()
      .stage(surface, path === "create" ? NEW_TARGET : RESUME_TARGET);
    watchDestination();
    mount();
    const push = mocks.createChatCalls.push.bind(mocks.createChatCalls);
    vi.spyOn(mocks.createChatCalls, "push").mockImplementation((...calls) => {
      record("epic.createChat");
      return push(...calls);
    });
    record("Send");
    sendFromTaskComposer(surface);
    // Let mounted observers render between control-plane and host events.
    while (Date.now() - start < 7500 && mocks.createChatCalls.length === 0) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    expect(createChatCalls()).toHaveLength(1);
    expect(createChatCalls()[0].clientHostId).toBe(SANDBOX_HOST);

    expect(mocks.readSettings).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledExactlyOnceWith("epic.status.subscribe", {
      epicId: "epic-1",
    });
    expect(openedDuringSetup()).toBe(true);
    // In the short wake the first usable row is already awake. The watch
    // gets just the gap between that row and the wake's own list poll.
    const saved = path === "short wake" ? 99 : 800;
    const dial = path === "create" ? 100 : 2001;
    expect(Object.fromEntries(trace)).toEqual({
      ...main,
      dial,
      connected: dial + 800,
      "settings ready": main["settings ready"] - saved,
      "epic.createChat": main["epic.createChat"] - saved,
    });
  },
);
