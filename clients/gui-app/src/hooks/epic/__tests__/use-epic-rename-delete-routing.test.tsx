import { recordWholeChatListFixture } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { stableTestHostRequester } from "@/lib/host/test-support/stable-host-requester";
/**
 * `useEpicRenameChat` / `useEpicDeleteChat` must address the record's owning
 * host, not the viewing epic session: same-host dispatches through the
 * session client and strips `hostId` from the wire, a remote row routes to
 * its true owner and never writes another host's same-id row, and a
 * `null`/unreachable host rejects without dispatching.
 *
 * Drives the real hooks against a real `HostClient` over `MockHostMessenger`
 * and a real `QueryClient`. The chat suite also drives a real open-epic store
 * and `useEpicSyncChatRecords` to prove the remote row is reachable through
 * this epic's own list projection before it is renamed.
 */
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { DiscordServersResponse } from "@traycer/protocol/environment/connector-discord-bots";
import type {
  DeleteChatRequest,
  RenameChatRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useEpicDeleteChat,
  useEpicRenameChat,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useCloudChatDeletions } from "@/lib/chats/cloud-chat-deletions";
import { useEpicDeleteAgentSubtree } from "@/hooks/epic/use-epic-delete-agent-subtree";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import {
  useBotRenameStore,
  useRecentBotRename,
} from "@/stores/task-bots/bot-rename-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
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
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { toast } from "sonner";
import {
  forgetEndedSandboxes,
  forgetListedSandboxStates,
  recordEndedSandboxes,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { botConnectorQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";

vi.mock("sonner", () => ({
  toast: { message: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

const LOCAL = mockLocalHostEntry;
const REMOTE = mockRemoteHostEntry;
const DIRECTORY: readonly HostDirectoryEntry[] = [LOCAL, REMOTE];
const EPIC_ID = "epic-rename-delete-routing";
const VIEWER_ID = "viewer-rename-delete";
const REMOTE_CHAT_ID = "chat-remote";
const LOCAL_CHAT_ID = "chat-local";
const SUBTREE_PARENT_ID = "chat-subtree-parent";
const SUBTREE_CHILD_ID = "chat-subtree-child";

const spineRef = vi.hoisted<{
  value: HostClient<HostRpcRegistry> | null;
}>(() => ({ value: null }));

const sessions = vi.hoisted(() => ({ ready: new Set<string>() }));
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => sessions.ready.has(hostId),
  }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
  useHostClient: () =>
    spineRef.value === null
      ? null
      : stableTestHostRequester(spineRef.value, LOCAL.hostId),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
  useHostClient: () =>
    spineRef.value === null
      ? null
      : stableTestHostRequester(spineRef.value, LOCAL.hostId),
}));

interface MutationCall {
  readonly hostId: string;
  readonly params: unknown;
}

interface RoutingFixture {
  readonly queryClient: QueryClient;
  readonly handle: OpenedStoreForTest;
  readonly localRecords: ChatRecordSummaryV116[];
  readonly remoteRecords: ChatRecordSummaryV116[];
  readonly viewerForeign: ChatRecordSummaryV116[];
  /** A bot the deletes never touch, so the task keeps one; kept out of `localRecords`. */
  readonly survivors: ChatRecordSummaryV116[];
  readonly renameChatCalls: MutationCall[];
  readonly deleteChatCalls: MutationCall[];
  readonly selfDeletedAtChatDelete: Record<string, boolean>;
  readonly listCallsByHost: Record<string, number>;
  /**
   * Held open until resolved, so a test can unmount its `renderHook` while
   * the delete is still in flight - proving the hook-level `onSuccess`
   * (unlike a per-call one) survives that unmount.
   */
  holdDeleteChat: Promise<unknown> | null;
  failDeleteChatId: string | null;
  failRenameChatId: string | null;
  refusedDeleteId: string | null;
  requestedDeleteChatId: string | null;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly dispose: () => void;
}

function record(
  overrides: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  const parentChatId = overrides.parentChatId ?? null;
  return {
    chatId: "chat-1",
    ownerUserId: VIEWER_ID,
    originHostId: LOCAL.hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId,
    parentKind: parentChatId === null ? "none" : "chat",
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    ...overrides,
  };
}

function newSession(): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic rename/delete routing",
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
    laneTask({ title: "Epic rename/delete routing", permissionRole: "editor" }),
  );
  return handle;
}

function lastCallHost(messenger: MockHostMessenger<HostRpcRegistry>): string {
  if (messenger.calls.length === 0) {
    throw new Error("expected a host messenger call");
  }
  return messenger.calls[messenger.calls.length - 1].authority.endpoint.hostId;
}

function createRoutingFixture(): RoutingFixture {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const localRecords: ChatRecordSummaryV116[] = [];
  const remoteRecords: ChatRecordSummaryV116[] = [];
  const viewerForeign: ChatRecordSummaryV116[] = [];
  const survivors: ChatRecordSummaryV116[] = [];
  const renameChatCalls: MutationCall[] = [];
  const deleteChatCalls: MutationCall[] = [];
  const selfDeletedAtChatDelete: Record<string, boolean> = {};
  const listCallsByHost: Record<string, number> = {};
  const mutable: {
    holdDeleteChat: Promise<unknown> | null;
    failDeleteChatId: string | null;
    failRenameChatId: string | null;
    refusedDeleteId: string | null;
    requestedDeleteChatId: string | null;
  } = {
    holdDeleteChat: null,
    failDeleteChatId: null,
    failRenameChatId: null,
    refusedDeleteId: null,
    requestedDeleteChatId: null,
  };

  const requestSeq = { value: 0 };
  const messengerRef: { current: MockHostMessenger<HostRpcRegistry> | null } = {
    current: null,
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq.value += 1;
      return `rename-delete-${String(requestSeq.value)}`;
    },
    handlers: {
      "epic.listChatRecords": () => {
        const hostId = lastCallHost(messengerRef.current ?? messenger);
        listCallsByHost[hostId] = (listCallsByHost[hostId] ?? 0) + 1;
        if (hostId === LOCAL.hostId) {
          return {
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: [
              ...localRecords.map((row) => ({ ...row })),
              ...survivors.map((row) => ({ ...row })),
              ...viewerForeign.map((row) => ({ ...row })),
            ],
          };
        }
        if (hostId === REMOTE.hostId) {
          return {
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: remoteRecords.map((row) => ({ ...row })),
          };
        }
        return {
          kind: "snapshot" as const,
          publicationRedirectRevision: null,
          listStamp: null,
          chats: [],
        };
      },
      // `ChatRegistryWriter.commitMetadata` returns early on an absent row
      // rather than failing the call, and `epic.renameChat`'s resolver still
      // answers `updated: true` - a missing row is a no-op, not an error.
      "epic.renameChat": (request: RenameChatRequest) => {
        const hostId = lastCallHost(messengerRef.current ?? messenger);
        renameChatCalls.push({ hostId, params: request });
        if (request.chatId === mutable.failRenameChatId) {
          throw new Error("chat rename failed");
        }
        const target =
          hostId === REMOTE.hostId
            ? remoteRecords.find((row) => row.chatId === request.chatId)
            : localRecords.find((row) => row.chatId === request.chatId);
        if (target !== undefined) target.title = request.title;
        return { updated: true };
      },
      "epic.deleteChat": (request: DeleteChatRequest) => {
        const hostId = lastCallHost(messengerRef.current ?? messenger);
        deleteChatCalls.push({ hostId, params: request });
        selfDeletedAtChatDelete[request.chatId] = useEpicCanvasStore
          .getState()
          .selfDeletedArtifactIds.has(request.chatId);
        if (request.chatId === mutable.failDeleteChatId) {
          throw new Error("chat deletion failed");
        }
        const respond = () => {
          const foreign = viewerForeign.findIndex(
            (row) => row.chatId === request.chatId,
          );
          // A stand-in deletes the cloud row of a chat another host owns.
          if (hostId === LOCAL.hostId && foreign >= 0) {
            const [row] = viewerForeign.splice(foreign, 1);
            return {
              deleted: true,
              publicationChatId: request.chatId,
              outcome: "requested" as const,
              ownerHostId: row.originHostId,
            };
          }
          const pool = hostId === REMOTE.hostId ? remoteRecords : localRecords;
          const index = pool.findIndex((row) => row.chatId === request.chatId);
          if (index < 0 || request.chatId === mutable.refusedDeleteId) {
            return {
              deleted: false,
              publicationChatId: null,
              outcome: "applied" as const,
            };
          }
          if (request.chatId === mutable.requestedDeleteChatId) {
            return {
              deleted: true,
              publicationChatId: request.chatId,
              outcome: "requested" as const,
              ownerHostId: REMOTE.hostId,
            };
          }
          pool.splice(index, 1);
          return {
            deleted: true,
            publicationChatId: null,
            outcome: "applied" as const,
          };
        };
        return mutable.holdDeleteChat === null
          ? respond()
          : mutable.holdDeleteChat.then(respond);
      },
    },
  });
  messengerRef.current = messenger;

  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      DIRECTORY.find((entry) => entry.hostId === hostId) ?? null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "rename-delete-routing-token",
    }),
  );
  const localClient = spine.createRequester(LOCAL);
  spineRef.value = spine;
  const registry = __getOpenEpicRegistryForTests();
  registry.disposeAll();
  const handle = newSession();
  handleHostIds.set(handle, LOCAL.hostId);
  registry.acquireMounted(EPIC_ID, () => handle);

  // The session client is fixed for this suite's lifetime - no
  // host-swap-in-flight scenario here - so a plain `Provider` is enough.
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={localClient}>
          {props.children}
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );

  const dispose = (): void => {
    registry.disposeAll();
    handleHostIds.delete(handle);
    handle.store.getState().dispose();
    spine.dispose();
    spineRef.value = null;
  };

  return {
    queryClient,
    handle,
    localRecords,
    remoteRecords,
    viewerForeign,
    survivors,
    renameChatCalls,
    deleteChatCalls,
    selfDeletedAtChatDelete,
    listCallsByHost,
    get holdDeleteChat() {
      return mutable.holdDeleteChat;
    },
    set holdDeleteChat(value: Promise<unknown> | null) {
      mutable.holdDeleteChat = value;
    },
    get failDeleteChatId() {
      return mutable.failDeleteChatId;
    },
    set failDeleteChatId(value: string | null) {
      mutable.failDeleteChatId = value;
    },
    get failRenameChatId() {
      return mutable.failRenameChatId;
    },
    set failRenameChatId(value: string | null) {
      mutable.failRenameChatId = value;
    },
    get refusedDeleteId() {
      return mutable.refusedDeleteId;
    },
    set refusedDeleteId(value: string | null) {
      mutable.refusedDeleteId = value;
    },
    get requestedDeleteChatId() {
      return mutable.requestedDeleteChatId;
    },
    set requestedDeleteChatId(value: string | null) {
      mutable.requestedDeleteChatId = value;
    },
    wrapper: Wrapper,
    dispose,
  };
}

let fixture: RoutingFixture;

beforeEach(() => {
  resetNegotiatedManifests();
  __resetAgentActivityStoreForTests();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedIn(
    {
      userId: VIEWER_ID,
      userName: VIEWER_ID,
      email: `${VIEWER_ID}@example.com`,
    },
    { userId: VIEWER_ID, username: VIEWER_ID },
    [],
  );
  recordWholeChatListFixture(LOCAL.hostId, null, 17);
  recordWholeChatListFixture(REMOTE.hostId, null, 17);
  fixture = createRoutingFixture();
  forgetListedSandboxStates();
  forgetEndedSandboxes();
  sessions.ready.clear();
  vi.mocked(toast.success).mockClear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useBotRenameStore.setState({ renames: new Map(), namedSince: new Map() });
  fixture.dispose();
  __resetAgentActivityStoreForTests();
  useSelectionAuthorityStore.getState().reset();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

function discordServersFor(
  botChatId: string,
  name: string,
): DiscordServersResponse {
  return {
    environmentId: "env-1",
    servers: [
      {
        serverId: "1",
        name: "Alpha",
        state: "connected",
        install: {
          installKey: "discord-install",
          ownershipGeneration: "55555555-5555-4555-8555-555555555555",
          credentialRevision: 1,
        },
        openUrl: "https://discord.com/channels/1",
        reconnectingSince: null,
        answersAsTraycer: false,
        bots: [
          {
            taskId: EPIC_ID,
            botOwnerKey: "bot-owner",
            botChatId,
            id: botChatId,
            title: name,
            canEdit: true,
            state: "live",
            name,
            refusal: null,
          },
        ],
        botCount: 1,
      },
    ],
    waiting: [],
    readsAllMessages: true,
  };
}

function seedRemoteChat(): void {
  const remoteRow = record({
    chatId: REMOTE_CHAT_ID,
    originHostId: REMOTE.hostId,
    title: "Access X Saved Bookmarks",
    origin: "own",
  });
  fixture.remoteRecords.push(remoteRow);
  fixture.viewerForeign.push({ ...remoteRow, origin: "foreign" });
}

function seedLocalChat(): void {
  fixture.localRecords.push(
    record({ chatId: LOCAL_CHAT_ID, title: "Local chat" }),
  );
}

/** A parentless chat the subtree deletes leave alone: the task's other bot. */
function seedSurvivingBot(): void {
  fixture.survivors.push(
    record({ chatId: "chat-surviving-bot", title: "Surviving bot" }),
  );
}

function seedLocalChatSubtree(parentDocResident: boolean): void {
  seedSurvivingBot();
  fixture.localRecords.push(
    record({
      chatId: SUBTREE_PARENT_ID,
      title: "Parent chat",
      docResident: parentDocResident,
    }),
    record({
      chatId: SUBTREE_CHILD_ID,
      title: "Child chat",
      parentChatId: SUBTREE_PARENT_ID,
      docResident: false,
    }),
  );
}

function setSubtreeSelectionFleet(remoteIsDead: boolean): void {
  useSelectionAuthorityStore.setState((state) => ({
    ...state,
    attached: true,
    targetHostId: LOCAL.hostId,
    effectiveHostId: LOCAL.hostId,
    leases: [
      { hostId: LOCAL.hostId, status: "ready", dead: null },
      remoteIsDead
        ? { hostId: REMOTE.hostId, status: "dead", dead: { reason: "offline" } }
        : { hostId: REMOTE.hostId, status: "ready", dead: null },
    ],
  }));
}

/** A bot and its worker on one remote host, which this computer can stand in for. */
async function mountRemoteSubtree(remoteIsDead: boolean) {
  seedSurvivingBot();
  for (const [chatId, title, parentChatId] of [
    [SUBTREE_PARENT_ID, "Parent chat", null],
    [SUBTREE_CHILD_ID, "Child chat", SUBTREE_PARENT_ID],
  ] as const) {
    const row = record({
      chatId,
      title,
      parentChatId,
      parentKind: parentChatId === null ? "none" : "chat",
      originHostId: REMOTE.hostId,
    });
    fixture.remoteRecords.push(row);
    fixture.viewerForeign.push({ ...row, origin: "foreign" });
  }
  const mounted = mountSubtreeDelete(remoteIsDead);
  await settleSubtreeLists();
  recordNegotiatedHostManifest(LOCAL.hostId, {
    "epic.deleteChat": { major: 1, minor: 2 },
  });
  return mounted;
}

function setRemoteLease(status: "connecting" | "dead"): void {
  useSelectionAuthorityStore.setState((state) => ({
    ...state,
    leases: state.leases.map((lease) => {
      if (lease.hostId !== REMOTE.hostId) return lease;
      const { hostId } = lease;
      return status === "dead"
        ? { hostId, status, dead: { reason: "offline" } }
        : { hostId, status, dead: null };
    }),
  }));
}

/** The task's hosts, as its panels last read them, with the remote destroyed. */
function answerDestroyedSandbox(): void {
  recordEndedSandboxes([
    {
      hostId: REMOTE.hostId,
      sandboxEnd: {
        state: "destroyed",
        destroyedAt: 1,
        cause: "verb",
        actor: "you",
        idleMinutes: null,
      },
    },
  ]);
}

function mountSubtreeDelete(remoteIsDead: boolean) {
  setSubtreeSelectionFleet(remoteIsDead);
  return renderHook(
    () => {
      useEpicSyncChatRecords(EPIC_ID);
      return useEpicDeleteAgentSubtree();
    },
    { wrapper: fixture.wrapper },
  );
}

async function settleSubtreeLists(): Promise<void> {
  await settleViewerList();
  await waitFor(() => {
    const tree = fixture.handle.store.getState().tree;
    expect(tree.rootIds).toContain(SUBTREE_PARENT_ID);
    expect(tree.childrenByParent[SUBTREE_PARENT_ID]).toContain(
      SUBTREE_CHILD_ID,
    );
  });
}

async function settleViewerList(): Promise<void> {
  await waitFor(() => {
    expect(fixture.listCallsByHost[LOCAL.hostId]).toBeGreaterThanOrEqual(1);
  });
  await waitFor(() => {
    expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
      true,
    );
  });
}

describe("useEpicRenameChat routing", () => {
  it("invalidates only Discord lists that contain the renamed bot", async () => {
    seedLocalChat();
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });
    await act(async () => {
      await Promise.resolve();
    });
    const discordScope = {
      client: {},
      signIn: { identity: VIEWER_ID, session: 1 },
    };
    const discordQueryKey = botConnectorQueryKeys.discord(discordScope, {
      taskId: EPIC_ID,
      botOwnerKey: "bot-owner",
      botChatId: LOCAL_CHAT_ID,
    });
    const otherDiscordQueryKey = botConnectorQueryKeys.discord(discordScope, {
      taskId: EPIC_ID,
      botOwnerKey: "bot-owner",
      botChatId: "other-bot",
    });
    fixture.queryClient.setQueryData(
      discordQueryKey,
      discordServersFor(LOCAL_CHAT_ID, "Triage Bot"),
    );
    fixture.queryClient.setQueryData(
      otherDiscordQueryKey,
      discordServersFor("other-bot", "Other Bot"),
    );
    expect(
      fixture.queryClient.getQueryState(discordQueryKey)?.isInvalidated,
    ).toBe(false);
    expect(
      fixture.queryClient.getQueryState(otherDiscordQueryKey)?.isInvalidated,
    ).toBe(false);
    vi.useFakeTimers();
    const request = {
      epicId: EPIC_ID,
      chatId: LOCAL_CHAT_ID,
      title: "Renamed locally",
      hostId: LOCAL.hostId,
    };

    await act(async () => {
      await result.current.mutateAsync(request);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_999);
    });
    expect(
      fixture.queryClient.getQueryState(discordQueryKey)?.isInvalidated,
    ).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(
      fixture.queryClient.getQueryState(discordQueryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      fixture.queryClient.getQueryState(otherDiscordQueryKey)?.isInvalidated,
    ).toBe(false);
  });

  it("does not start Discord's delayed rereads after a failed rename", async () => {
    seedLocalChat();
    fixture.failRenameChatId = LOCAL_CHAT_ID;
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });
    await act(async () => {
      await Promise.resolve();
    });
    const discordQueryKey = botConnectorQueryKeys.discord(
      {
        client: {},
        signIn: { identity: VIEWER_ID, session: 1 },
      },
      {
        taskId: EPIC_ID,
        botOwnerKey: "bot-owner",
        botChatId: LOCAL_CHAT_ID,
      },
    );
    fixture.queryClient.setQueryData(
      discordQueryKey,
      discordServersFor(LOCAL_CHAT_ID, "Triage Bot"),
    );
    expect(
      fixture.queryClient.getQueryState(discordQueryKey)?.isInvalidated,
    ).toBe(false);
    vi.useFakeTimers();
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          epicId: EPIC_ID,
          chatId: LOCAL_CHAT_ID,
          title: "Rejected rename",
          hostId: LOCAL.hostId,
        }),
      ).rejects.toThrow("chat rename failed");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(
      fixture.queryClient.getQueryState(discordQueryKey)?.isInvalidated,
    ).toBe(false);
  });

  it("dispatches a same-host rename through the session client and strips hostId", async () => {
    seedLocalChat();
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({
        epicId: EPIC_ID,
        chatId: LOCAL_CHAT_ID,
        title: "Renamed locally",
        hostId: LOCAL.hostId,
      });
    });

    expect(fixture.renameChatCalls).toEqual([
      {
        hostId: LOCAL.hostId,
        params: {
          epicId: EPIC_ID,
          chatId: LOCAL_CHAT_ID,
          title: "Renamed locally",
        },
      },
    ]);
    expect(fixture.localRecords[0]?.title).toBe("Renamed locally");
  });

  it("renames a remote chat on the owning host, not the viewing session, and refreshes both list caches", async () => {
    // The remote row is reachable through THIS epic's own list projection
    // before the rename - not a fixture-only fact, but a row the session
    // actually surfaces as a foreign replica.
    seedRemoteChat();
    const invalidateQueries = vi.spyOn(
      fixture.queryClient,
      "invalidateQueries",
    );
    const { result } = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        return useEpicRenameChat();
      },
      { wrapper: fixture.wrapper },
    );
    await settleViewerList();
    const chatsById = fixture.handle.store.getState().chats.byId;
    expect(Object.hasOwn(chatsById, REMOTE_CHAT_ID)).toBe(true);
    const projectedRow = chatsById[REMOTE_CHAT_ID];
    expect(projectedRow.hostId).toBe(REMOTE.hostId);
    expect(projectedRow.docResident).toBe(false);
    // The real caller-facing gate agrees this row is registry-addressable
    // from the viewing (LOCAL) session - the scenario below is not just
    // routable, it is one a real rename affordance would actually send.
    expect(
      resolveChatWriteRoute({
        chatsById,
        isChatRow: true,
        nodeId: REMOTE_CHAT_ID,
      }),
    ).toBe("registry-rpc");

    await act(async () => {
      await result.current.mutateAsync({
        epicId: EPIC_ID,
        chatId: REMOTE_CHAT_ID,
        title: "Renamed remotely",
        hostId: REMOTE.hostId,
      });
    });

    expect(fixture.renameChatCalls).toEqual([
      {
        hostId: REMOTE.hostId,
        params: {
          epicId: EPIC_ID,
          chatId: REMOTE_CHAT_ID,
          title: "Renamed remotely",
        },
      },
    ]);
    expect(fixture.remoteRecords[0]?.title).toBe("Renamed remotely");
    // The bot's mention names are read again until they follow this title.
    const noted = renderHook(() => useRecentBotRename(EPIC_ID, REMOTE_CHAT_ID));
    expect(noted.result.current?.title).toBe("Renamed remotely");
    expect(fixture.localRecords).toEqual([]);
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope(
        REMOTE.hostId,
        "epic.listChatRecords",
      ),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope(LOCAL.hostId, "epic.listChatRecords"),
    });
  });

  it("fails closed for a null host without dispatching anywhere", async () => {
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });

    await expect(
      result.current.mutateAsync({
        epicId: EPIC_ID,
        chatId: REMOTE_CHAT_ID,
        title: "Should not land",
        hostId: null,
      }),
    ).rejects.toMatchObject({
      code: "RPC_ERROR",
      requestId: "client-unavailable",
      method: "epic.renameChat",
    });
    expect(fixture.renameChatCalls).toEqual([]);
  });

  it("does not fall back to the session host when the named host is unavailable", async () => {
    const { result } = renderHook(() => useEpicRenameChat(), {
      wrapper: fixture.wrapper,
    });

    await expect(
      result.current.mutateAsync({
        epicId: EPIC_ID,
        chatId: REMOTE_CHAT_ID,
        title: "Should not land",
        hostId: "host-missing",
      }),
    ).rejects.toBeTruthy();
    expect(fixture.renameChatCalls).toEqual([]);
  });
});

it("keeps the chat tile and child link when the host fulfills a delete refusal", async () => {
  seedLocalChatSubtree(false);
  fixture.refusedDeleteId = SUBTREE_PARENT_ID;
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  const tile = {
    id: SUBTREE_PARENT_ID,
    instanceId: "refused-chat-tile",
    type: "chat" as const,
    name: "Parent chat",
    hostId: LOCAL.hostId,
  };
  canvas.openTileInTab(tabId, tile);
  const { result } = renderHook(
    () => {
      useEpicSyncChatRecords(EPIC_ID);
      return useEpicDeleteChat();
    },
    { wrapper: fixture.wrapper },
  );
  await settleViewerList();
  const readParent = () =>
    fixture.handle.store.getState().tree.nodeById[SUBTREE_CHILD_ID]?.parentId;
  expect(readParent()).toBe(SUBTREE_PARENT_ID);
  const originalSuppression = useCloudChatDeletions.getState();
  const callsBefore = fixture.listCallsByHost[LOCAL.hostId] ?? 0;
  canvas.markArtifactSelfDeleted(SUBTREE_PARENT_ID);

  await act(async () => {
    const response = await result.current.mutateAsync({
      epicId: EPIC_ID,
      chatId: SUBTREE_PARENT_ID,
      hostId: LOCAL.hostId,
    });
    expect(response).toMatchObject({ deleted: false, outcome: "applied" });
  });

  expect(fixture.selfDeletedAtChatDelete[SUBTREE_PARENT_ID]).toBe(true);
  expect(useCloudChatDeletions.getState()).toEqual(originalSuppression);
  expect(
    useEpicCanvasStore.getState().selfDeletedArtifactIds.has(SUBTREE_PARENT_ID),
  ).toBe(false);
  await waitFor(() => {
    expect(fixture.listCallsByHost[LOCAL.hostId]).toBeGreaterThan(callsBefore);
  });
  expect(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
      tile.instanceId
    ],
  ).toEqual(tile);
  expect(readParent()).toBe(SUBTREE_PARENT_ID);
});

it("retires every owning-host tile and closed payload after unmount, preserving the peer host's", async () => {
  // Pre-existing closed-tile payloads, from an unrelated EARLIER close -
  // not produced by this delete, so a sweep that only ran because a
  // mounted caller's per-call `onSuccess` fired would miss them. Proves the
  // cleanup is the HOOK's own `onSuccess` (survives unmount), not the
  // per-call one TanStack drops when the observer is torn down first.
  seedRemoteChat();
  const canvasTabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Tab");
  const seedClosedPayload = (hostId: string, instanceId: string): void => {
    useEpicCanvasStore.getState().openTileInTab(canvasTabId, {
      id: REMOTE_CHAT_ID,
      instanceId,
      type: "chat",
      name: "Shared chat",
      hostId,
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[canvasTabId];
    if (canvas === undefined) throw new Error("expected a canvas");
    const paneId = collectPanes(canvas.root).at(0)?.id;
    if (paneId === undefined) throw new Error("expected a pane");
    useEpicCanvasStore
      .getState()
      .closeCanvasTab(canvasTabId, paneId, instanceId);
  };
  seedClosedPayload(REMOTE.hostId, "inst-remote-closed");
  seedClosedPayload(LOCAL.hostId, "inst-local-closed");

  // LIVE tiles for the deleted row (REMOTE.hostId), spread across two view
  // tabs and, within the first, two separate panes - the sweep must not be
  // scoped to whichever single tab/pane a caller happened to look in. A
  // same-id LOCAL.hostId peer, live alongside them, must survive.
  useEpicCanvasStore.getState().openTileInTab(canvasTabId, {
    id: REMOTE_CHAT_ID,
    instanceId: "inst-b-live-1",
    type: "chat",
    name: "Shared chat",
    hostId: REMOTE.hostId,
  });
  useEpicCanvasStore.getState().openTileInTab(canvasTabId, {
    id: REMOTE_CHAT_ID,
    instanceId: "inst-a-live",
    type: "chat",
    name: "Peer chat",
    hostId: LOCAL.hostId,
  });
  const canvasForSplit =
    useEpicCanvasStore.getState().canvasByTabId[canvasTabId];
  if (canvasForSplit === undefined) throw new Error("expected a canvas");
  const paneForSplit = collectPanes(canvasForSplit.root).at(0)?.id;
  if (paneForSplit === undefined) throw new Error("expected a pane");
  // `splitPaneWithNode` MOVES an existing same-id/host tile into the new
  // pane rather than opening a second instance - not what a genuinely
  // separate second live tile needs. `splitPaneEmptyInTab` makes the new
  // pane, then `openTileInPane` opens directly into it, bypassing dedup
  // (the same non-dedup path a second view of already-open content uses).
  const secondPaneId = useEpicCanvasStore
    .getState()
    .splitPaneEmptyInTab(canvasTabId, paneForSplit, "horizontal");
  if (secondPaneId === null) throw new Error("expected a new pane");
  useEpicCanvasStore.getState().openTileInPane(
    canvasTabId,
    secondPaneId,
    {
      id: REMOTE_CHAT_ID,
      instanceId: "inst-b-live-2",
      type: "chat",
      name: "Shared chat",
      hostId: REMOTE.hostId,
    },
    { mode: "permanent", index: null },
  );
  const secondViewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(EPIC_ID, "Tab 2");
  useEpicCanvasStore.getState().openTileInTab(secondViewTabId, {
    id: REMOTE_CHAT_ID,
    instanceId: "inst-b-live-3",
    type: "chat",
    name: "Shared chat",
    hostId: REMOTE.hostId,
  });

  function ownedInstanceIds(
    tabId: string,
    id: string,
    hostId: string,
  ): readonly string[] {
    const tiles =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
      {};
    return Object.entries(tiles)
      .filter(([, tile]) => tile?.id === id && tile.hostId === hostId)
      .map(([instanceId]) => instanceId);
  }

  // Preconditions: every instance this test claims to retire or preserve
  // genuinely exists, in genuinely separate tabs/panes, BEFORE the delete
  // runs - otherwise an instance that was never created would pass the
  // post-delete "is absent" assertions vacuously.
  expect(secondViewTabId).not.toBe(canvasTabId);
  const tab1BInstanceIds = ownedInstanceIds(
    canvasTabId,
    REMOTE_CHAT_ID,
    REMOTE.hostId,
  );
  const tab2BInstanceIds = ownedInstanceIds(
    secondViewTabId,
    REMOTE_CHAT_ID,
    REMOTE.hostId,
  );
  expect(tab1BInstanceIds).toHaveLength(2);
  expect(tab2BInstanceIds).toHaveLength(1);
  expect(
    useEpicCanvasStore.getState().canvasByTabId[canvasTabId]?.tilesByInstanceId[
      "inst-a-live"
    ],
  ).toBeDefined();
  const canvasBeforeDelete =
    useEpicCanvasStore.getState().canvasByTabId[canvasTabId];
  if (canvasBeforeDelete === undefined) throw new Error("expected a canvas");
  expect(collectPanes(canvasBeforeDelete.root).length).toBeGreaterThanOrEqual(
    2,
  );

  const { result, unmount } = renderHook(() => useEpicDeleteChat(), {
    wrapper: fixture.wrapper,
  });
  let resolveHold: (value: unknown) => void = () => {
    throw new Error("delete resolver is unavailable");
  };
  fixture.holdDeleteChat = new Promise((resolve) => {
    resolveHold = resolve;
  });

  let pending: Promise<unknown> | undefined;
  act(() => {
    pending = result.current.mutateAsync({
      epicId: EPIC_ID,
      chatId: REMOTE_CHAT_ID,
      hostId: REMOTE.hostId,
    });
  });
  unmount();
  resolveHold(undefined);
  await act(async () => {
    await pending;
  });

  expect(
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[canvasTabId]?.[
      "inst-remote-closed"
    ],
  ).toBeUndefined();
  expect(
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[canvasTabId]?.[
      "inst-local-closed"
    ],
  ).toBeDefined();

  const tab1Tiles =
    useEpicCanvasStore.getState().canvasByTabId[canvasTabId]
      ?.tilesByInstanceId ?? {};
  const tab2Tiles =
    useEpicCanvasStore.getState().canvasByTabId[secondViewTabId]
      ?.tilesByInstanceId ?? {};
  for (const instanceId of tab1BInstanceIds) {
    expect(tab1Tiles[instanceId]).toBeUndefined();
  }
  for (const instanceId of tab2BInstanceIds) {
    expect(tab2Tiles[instanceId]).toBeUndefined();
  }
  expect(tab1Tiles["inst-a-live"]).toBeDefined();
});

describe("useEpicDeleteAgentSubtree preflight and progress", () => {
  it.each([SUBTREE_PARENT_ID, SUBTREE_CHILD_ID])(
    "does not dispatch when %s has raw working activity",
    async (workingAgentId) => {
      seedLocalChatSubtree(false);
      __setAgentActivityStateForTests(
        { [EPIC_ID]: { working: [workingAgentId], turn: [] } },
        "local",
        null,
      );
      const { result } = mountSubtreeDelete(false);
      await settleSubtreeLists();

      await act(async () => {
        await result.current.deleteSubtree(
          SUBTREE_PARENT_ID,
          [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
          null,
        );
      });

      expect(fixture.deleteChatCalls).toEqual([]);
      await waitFor(() =>
        expect(result.current.mutation.error?.message).toContain("working"),
      );
    },
  );

  it("refuses a confirmation snapshot that no longer matches the subtree", async () => {
    seedLocalChatSubtree(false);
    const { result } = mountSubtreeDelete(false);
    await settleSubtreeLists();

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls).toEqual([]);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain(
        "nested agents changed",
      ),
    );
  });

  it("preflights every chat adoption route before deleting the first leaf", async () => {
    seedLocalChatSubtree(true);
    recordWholeChatListFixture(LOCAL.hostId, ["epic.listChatRecords"], 17);
    const { result } = mountSubtreeDelete(false);
    await settleSubtreeLists();
    expect(
      resolveChatWriteRoute({
        chatsById: fixture.handle.store.getState().chats.byId,
        isChatRow: true,
        nodeId: SUBTREE_PARENT_ID,
      }),
    ).toBe("unavailable");

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls).toEqual([]);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain("Parent chat"),
    );
  });

  it("refuses an offline owner that would be deleted through a stand-in host", async () => {
    seedSurvivingBot();
    fixture.localRecords.push(
      record({
        chatId: SUBTREE_PARENT_ID,
        title: "Parent chat",
      }),
    );
    const remoteChild = record({
      chatId: SUBTREE_CHILD_ID,
      originHostId: REMOTE.hostId,
      title: "Remote child",
      parentChatId: SUBTREE_PARENT_ID,
    });
    fixture.remoteRecords.push(remoteChild);
    fixture.viewerForeign.push({ ...remoteChild, origin: "foreign" });
    const { result } = mountSubtreeDelete(true);
    await settleSubtreeLists();
    recordNegotiatedHostManifest(LOCAL.hostId, {
      "epic.deleteChat": { major: 1, minor: 2 },
    });
    expect(
      fixture.handle.store.getState().chats.byId[SUBTREE_CHILD_ID]?.hostId,
    ).toBe(REMOTE.hostId);
    expect(
      readRecordWriteServingHostId(
        REMOTE.hostId,
        "epic.deleteChat",
        LOCAL.hostId,
      ),
    ).toBe(LOCAL.hostId);

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls).toEqual([]);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain("offline"),
    );
  });

  it.each([
    ["suspended", "connecting"],
    ["destroyed", "dead"],
    ["destroyed", "connecting"],
  ] as const)(
    "deletes a whole subtree through this computer when its sandbox is %s and its lease reads %s",
    async (state, lease) => {
      const { result } = await mountRemoteSubtree(false);
      if (state === "destroyed") {
        answerDestroyedSandbox();
        // The last thing heard of it before it went.
        __setAgentActivityStateForTests(
          { [EPIC_ID]: { working: [SUBTREE_CHILD_ID], turn: [] } },
          "local",
          null,
        );
      } else {
        useListedSandboxStatesStore.setState({
          byHostId: { [REMOTE.hostId]: state },
        });
      }
      act(() => setRemoteLease(lease));

      let complete: boolean | null = null;
      await act(async () => {
        const answer = await result.current.deleteSubtree(
          SUBTREE_PARENT_ID,
          [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
          null,
        );
        complete = answer.complete;
      });

      expect(result.current.mutation.error).toBeNull();
      expect(complete).toBe(true);
      expect(fixture.deleteChatCalls).toEqual(
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID].map((chatId) => ({
          hostId: LOCAL.hostId,
          params: { epicId: EPIC_ID, chatId },
        })),
      );
      // A destroyed sandbox has no files left to speak of.
      expect(vi.mocked(toast.success).mock.calls.length > 0).toBe(
        state === "suspended",
      );
    },
  );

  it("deletes on the sandbox itself once it is connected again, while the list and its lease still say it is gone", async () => {
    const { result } = await mountRemoteSubtree(false);
    useListedSandboxStatesStore.setState({
      byHostId: { [REMOTE.hostId]: "suspended" },
    });
    act(() => setRemoteLease("dead"));
    sessions.ready.add(REMOTE.hostId);

    await act(() =>
      result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      ),
    );

    expect(result.current.mutation.error).toBeNull();
    expect(fixture.deleteChatCalls).toEqual(
      [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID].map((chatId) => ({
        hostId: REMOTE.hostId,
        params: { epicId: EPIC_ID, chatId },
      })),
    );
  });

  it("keeps the parent when a child turns out to have moved to a computer that still has to delete it", async () => {
    const { result } = await mountRemoteSubtree(false);
    useListedSandboxStatesStore.setState({
      byHostId: { [REMOTE.hostId]: "suspended" },
    });
    act(() => setRemoteLease("connecting"));
    const child = fixture.viewerForeign.find(
      (row) => row.chatId === SUBTREE_CHILD_ID,
    );
    if (child === undefined) throw new Error("expected the child's row");
    child.originHostId = "host-moved-to";

    const answer = await act(() =>
      result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      ),
    );

    expect(answer).toEqual({
      complete: false,
      deletedIds: new Set([SUBTREE_CHILD_ID]),
      error: new Error(
        "Deleted 0 of 2 agents; stopped at “Child chat”: Deletion was requested on its host and is not confirmed yet.",
      ),
    });
    expect(fixture.deleteChatCalls).toEqual([
      {
        hostId: LOCAL.hostId,
        params: { epicId: EPIC_ID, chatId: SUBTREE_CHILD_ID },
      },
    ]);
  });

  it("says to connect a computer when none can delete for a sleeping sandbox", async () => {
    const { result } = await mountRemoteSubtree(false);
    resetNegotiatedManifests();
    useListedSandboxStatesStore.setState({
      byHostId: { [REMOTE.hostId]: "suspended" },
    });
    act(() => setRemoteLease("connecting"));

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls).toEqual([]);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toBe(
        "No other computer is connected to delete “Child chat”. Connect one, then try again.",
      ),
    );
  });

  it("stops and reports progress when a later member's real delete fails", async () => {
    seedLocalChatSubtree(false);
    fixture.failDeleteChatId = SUBTREE_PARENT_ID;
    const { result } = mountSubtreeDelete(false);
    await settleSubtreeLists();

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls.map(({ params }) => params)).toEqual([
      { epicId: EPIC_ID, chatId: SUBTREE_CHILD_ID },
      { epicId: EPIC_ID, chatId: SUBTREE_PARENT_ID },
    ]);
    expect(fixture.localRecords.map(({ chatId }) => chatId)).toEqual([
      SUBTREE_PARENT_ID,
    ]);
    await waitFor(() => {
      expect(result.current.mutation.error?.message).toContain(
        "Deleted 1 of 2 agents",
      );
      expect(result.current.mutation.error?.message).toContain("Parent chat");
    });
  });

  it("marks a chat self-deleted before its RPC and rolls the marker back on refusal", async () => {
    seedLocalChatSubtree(false);
    fixture.failDeleteChatId = SUBTREE_CHILD_ID;
    const { result } = mountSubtreeDelete(false);
    await settleSubtreeLists();

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls.map(({ params }) => params)).toEqual([
      { epicId: EPIC_ID, chatId: SUBTREE_CHILD_ID },
    ]);
    expect(fixture.selfDeletedAtChatDelete[SUBTREE_CHILD_ID]).toBe(true);
    expect(
      useEpicCanvasStore
        .getState()
        .selfDeletedArtifactIds.has(SUBTREE_CHILD_ID),
    ).toBe(false);
  });

  it("stops when a mutation unexpectedly returns requested", async () => {
    seedLocalChatSubtree(false);
    fixture.requestedDeleteChatId = SUBTREE_CHILD_ID;
    const { result } = mountSubtreeDelete(false);
    await settleSubtreeLists();

    await act(async () => {
      await result.current.deleteSubtree(
        SUBTREE_PARENT_ID,
        [SUBTREE_CHILD_ID, SUBTREE_PARENT_ID],
        null,
      );
    });

    expect(fixture.deleteChatCalls.map(({ params }) => params)).toEqual([
      { epicId: EPIC_ID, chatId: SUBTREE_CHILD_ID },
    ]);
    expect(fixture.localRecords.map(({ chatId }) => chatId)).toEqual([
      SUBTREE_PARENT_ID,
      SUBTREE_CHILD_ID,
    ]);
    await waitFor(() =>
      expect(result.current.mutation.error?.message).toContain("Child chat"),
    );
  });
});
