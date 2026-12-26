import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type {
  RenameChatRequest,
  SetChatArchivedRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useEpicArchiveChat,
  useEpicDeleteChat,
  useEpicRenameChat,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  forgetListedSandboxStates,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
  },
}));

const LOCAL = mockLocalHostEntry;
const SANDBOX_HOST_ID = "suspended-test-sandbox";
const REMOTE: HostDirectoryEntry = {
  ...mockRemoteHostEntry,
  hostId: SANDBOX_HOST_ID,
  label: "Suspended test sandbox",
};
const EPIC_ID = "epic-suspended-chat-writes";
const VIEWER_ID = "viewer-suspended-chat-writes";
const BOT_ID = "bot-parent";
const CHAT_ID = "thread-on-sandbox";
const ASLEEP =
  "That sandbox is asleep, so nothing on it was changed. Wake the sandbox first, then try again.";

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);
const directoryEntry = vi.hoisted<{ value: RemoteHostDirectoryEntry | null }>(
  () => ({
    value: null,
  }),
);
const remoteSessions = vi.hoisted(() => ({ ready: new Set<string>() }));

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => remoteSessions.ready.has(hostId),
  }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) =>
      hostId === SANDBOX_HOST_ID ? directoryEntry.value : null,
  }),
);

interface Fixture {
  readonly queryClient: QueryClient;
  readonly handle: OpenedStoreForTest;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly calls: { readonly method: string; readonly hostId: string }[];
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly dispose: () => void;
  failure: Error | null;
}

function row(overrides: Partial<ChatRecordSummaryV116>): ChatRecordSummaryV116 {
  return {
    chatId: CHAT_ID,
    ownerUserId: VIEWER_ID,
    originHostId: SANDBOX_HOST_ID,
    title: "A conversation",
    isTitleEditedByUser: false,
    parentChatId: BOT_ID,
    parentKind: "chat",
    chatKind: "thread",
    threadOf: BOT_ID,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "foreign",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    ...overrides,
  };
}

function createFixture(): Fixture {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const calls: { method: string; hostId: string }[] = [];
  const messengerRef: { current: MockHostMessenger<HostRpcRegistry> | null } = {
    current: null,
  };
  const hostId = (): string =>
    messengerRef.current?.calls.at(-1)?.authority.endpoint.hostId ??
    "missing-host";
  const handlers = {
    "epic.listChatRecords": () => ({
      kind: "snapshot" as const,
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [
        row({
          chatId: BOT_ID,
          title: "Parent bot",
          parentChatId: null,
          parentKind: "none",
          chatKind: "bot",
          threadOf: undefined,
        }),
        row({}),
      ],
    }),
    "epic.setChatArchived": (_request: SetChatArchivedRequest) => {
      calls.push({ method: "epic.setChatArchived", hostId: hostId() });
      if (state.failure !== null) throw state.failure;
      return { updated: true, outcome: "applied" as const };
    },
    "epic.deleteChat": () => {
      calls.push({ method: "epic.deleteChat", hostId: hostId() });
      if (state.failure !== null) throw state.failure;
      return {
        deleted: true,
        publicationChatId: null,
        outcome: "applied" as const,
      };
    },
    "epic.renameChat": (_request: RenameChatRequest) => {
      calls.push({ method: "epic.renameChat", hostId: hostId() });
      if (state.failure !== null) throw state.failure;
      return { updated: true };
    },
  };
  const state: { failure: Error | null } = { failure: null };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `suspended-write-${String(calls.length + 1)}`,
    handlers,
  });
  messengerRef.current = messenger;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      [LOCAL, REMOTE].find((entry) => entry.hostId === id) ?? null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  spineRef.value = spine;
  const localClient = spine.createRequester(LOCAL);
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Suspended chat writes",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(
    laneTask({ title: "Suspended chat writes", permissionRole: "editor" }),
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.disposeAll();
  handleHostIds.set(handle, LOCAL.hostId);
  registry.acquireMounted(EPIC_ID, () => handle);
  const bot = row({
    chatId: BOT_ID,
    title: "Parent bot",
    originHostId: SANDBOX_HOST_ID,
    parentChatId: null,
    parentKind: "none",
    chatKind: "bot",
    threadOf: undefined,
  });
  handle.store.getState().applyChatRecords([bot, row({})], 0);
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={localClient}>
          {props.children}
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  return {
    queryClient,
    handle,
    messenger,
    calls,
    wrapper,
    get failure() {
      return state.failure;
    },
    set failure(value: Error | null) {
      state.failure = value;
    },
    dispose: () => {
      registry.disposeAll();
      handleHostIds.delete(handle);
      handle.store.getState().dispose();
      spine.dispose();
      spineRef.value = null;
    },
  };
}

let fixture: Fixture;
let authority: SelectionAuthorityFixture;

beforeEach(() => {
  fixture = createFixture();
  authority = mountTestSelectionAuthority({
    hosts: [
      {
        hostId: LOCAL.hostId,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: SANDBOX_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: LOCAL.hostId,
    readyComputers: [LOCAL.hostId],
    pool: "disabled",
  });
  recordNegotiatedHostManifest(LOCAL.hostId, {
    "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
    "epic.deleteChat": { major: 1, minor: 2, supportedMajors: [1] },
  });
  forgetListedSandboxStates();
  directoryEntry.value = null;
  remoteSessions.ready.clear();
  vi.mocked(toast.message).mockClear();
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  cleanup();
  fixture.dispose();
  forgetListedSandboxStates();
  remoteSessions.ready.clear();
  resetNegotiatedManifests();
});

function sandboxState(state: "suspended" | "awake"): void {
  useListedSandboxStatesStore.setState({
    byHostId: { [SANDBOX_HOST_ID]: state },
  });
}

async function runMutation(
  hook: "archive" | "delete" | "rename",
  archived: boolean,
): Promise<void> {
  if (hook === "archive") {
    const { result } = renderHook(() => useEpicArchiveChat(), {
      wrapper: fixture.wrapper,
    });
    await act(async () => {
      try {
        await result.current.mutateAsync({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: SANDBOX_HOST_ID,
          archived,
        });
      } catch {
        // Mutation errors are asserted through the public toast contract.
      }
    });
  } else if (hook === "delete") {
    const { result } = renderHook(() => useEpicDeleteChat(), {
      wrapper: fixture.wrapper,
    });
    await act(async () => {
      try {
        await result.current.mutateAsync({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: SANDBOX_HOST_ID,
        });
      } catch {
        // Mutation errors are asserted through the public toast contract.
      }
    });
  } else {
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });
    await act(async () => {
      try {
        await result.current.mutateAsync({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: SANDBOX_HOST_ID,
          title: "Renamed conversation",
        });
      } catch {
        // Mutation errors are asserted through the public toast contract.
      }
    });
  }
}

describe("suspended sandbox chat writes", () => {
  it("notices stand-in missing records, then routes to the owner when awake", async () => {
    sandboxState("suspended");
    fixture.failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "RECORD_NOT_FOUND: epic.setChatArchived found no chat",
      requestId: "req-1",
      method: "epic.setChatArchived",
      fatalDetails: null,
    });
    await runMutation("archive", true);
    fixture.failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "RECORD_NOT_FOUND: epic.deleteChat found no chat",
      requestId: "req-2",
      method: "epic.deleteChat",
      fatalDetails: null,
    });
    await runMutation("delete", true);
    expect(toast.message).toHaveBeenCalledTimes(2);
    expect(toast.message).toHaveBeenCalledWith(ASLEEP, expect.anything());
    expect(toast.error).not.toHaveBeenCalledWith("Couldn't archive agent.");
    expect(toast.error).not.toHaveBeenCalledWith("Couldn't delete agent.");

    fixture.failure = null;
    sandboxState("awake");
    remoteSessions.ready.add(SANDBOX_HOST_ID);
    authority.connectComputer(SANDBOX_HOST_ID);
    await runMutation("archive", true);
    await runMutation("delete", true);
    expect(fixture.calls.slice(-2).map((call) => call.hostId)).toEqual([
      SANDBOX_HOST_ID,
      SANDBOX_HOST_ID,
    ]);
  });

  it("shows the sleeping notice for direct pre-send archive, rename, and delete failures", async () => {
    sandboxState("suspended");
    const detached = (method: string): RetryableTransportError =>
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "Remote host is detached from the relay",
        requestId: "detached",
        method,
        replaySafetyFromKey: false,
        fatalDetails: null,
      });
    fixture.failure = detached("epic.setChatArchived");
    await runMutation("archive", true);
    fixture.failure = new HostRpcError({
      code: "E_COMPUTER_NEEDED",
      message: "Remote host is detached from the relay",
      requestId: "client-preflight",
      method: "epic.renameChat",
      fatalDetails: null,
    });
    await runMutation("rename", true);
    fixture.failure = detached("epic.deleteChat");
    await runMutation("delete", true);
    expect(
      vi.mocked(toast.message).mock.calls.map(([message]) => message),
    ).toEqual([ASLEEP, ASLEEP, ASLEEP]);
  });

  it("uses the directory sandbox state while the sandbox list is unsettled", async () => {
    forgetListedSandboxStates();
    directoryEntry.value = {
      ...REMOTE,
      remoteStatus: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "test",
        lastSeenAt: null,
      },
      publicKey: "test-public-key",
      pqPublicKey: null,
      owner: null,
      relayFuseGrace: false,
      sandbox: {
        state: "suspended",
        frozen: false,
        profile: null,
        ownerTeamName: null,
        ownerTeamId: null,
      },
    };
    renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        return useEpicArchiveChat();
      },
      { wrapper: fixture.wrapper },
    );
    await runMutation("archive", true);
    await runMutation("delete", true);
    expect(fixture.calls.slice(-2).map((call) => call.hostId)).toEqual([
      LOCAL.hostId,
      LOCAL.hostId,
    ]);
  });

  it("uses conversation nouns for awake-host archive, unarchive, rename, and delete errors", async () => {
    sandboxState("awake");
    remoteSessions.ready.add(SANDBOX_HOST_ID);
    authority.connectComputer(SANDBOX_HOST_ID);
    fixture.failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "unexpected failure",
      requestId: "unexpected",
      method: "epic.setChatArchived",
      fatalDetails: null,
    });
    await runMutation("archive", true);
    await runMutation("archive", false);
    fixture.failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "unexpected failure",
      requestId: "unexpected-rename",
      method: "epic.renameChat",
      fatalDetails: null,
    });
    await runMutation("rename", true);
    fixture.failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "unexpected failure",
      requestId: "unexpected-delete",
      method: "epic.deleteChat",
      fatalDetails: null,
    });
    await runMutation("delete", true);
    expect(toast.error).toHaveBeenCalledWith("Couldn't archive thread.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't unarchive thread.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't rename thread.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't delete thread.");
  });
});
