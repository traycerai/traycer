/**
 * What `useCommGraphAgents` reads off the host's chat list: the harness each
 * row names, and the model the chat's own host answers for the viewer's own
 * chats. Rows are ingested through the real open-epic store; each host answers
 * through a real `HostClient` over a mock messenger of its own.
 */
const bindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bindingMock.current,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () =>
    hosts.get(HOST_A)?.spine.createRequesterForHostId(HOST_A) ?? null,
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "dark" as const,
    themePreset: "default",
  }),
}));

import {
  act,
  cleanup,
  render as renderElement,
  renderHook,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
  type CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { useEpicUpdateChatRunSettings } from "@/hooks/epic/use-epic-chat-mutations";
import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import {
  commGraphMessageOf,
  heldChatsOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { useAgentsOfChatList } from "@/components/epic-canvas/comm-graph/__tests__/use-agents-of-chat-list";
import { streamedChatRecord } from "@/components/chat/__tests__/agent-reference-chip-support";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  invalidateChatRunSettings,
  useChatRunSettingsBatch,
} from "@/hooks/chats/use-chat-run-settings-query";
import { createAppQueryClient } from "@/lib/query-client";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { noteChangedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { OfficeFloor } from "@/components/epic-canvas/comm-graph/__tests__/office-floor";
import {
  ControllableIntersectionObserver,
  installCanvasRuntime,
  resetIntersectionObservers,
  setIntersecting,
} from "@/components/epic-canvas/comm-graph/__tests__/office-floor-fixture";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-listed-agents";
const HOST_A = "host-a";
const HOST_B = "host-b";
const VIEWER = "viewer-1";
const TEAMMATE = "teammate-1";
const ENVIRONMENT_OWNER = "env_team-sandbox-1";
const BATCH = "epic.getChatRunSettingsBatch";
const SERVED_VERSION = { major: 2, minor: 2 };
const OPUS = "claude-opus-4-5";
const HAIKU = "claude-haiku-4-5";
const CODEX_MODEL = "gpt-5-codex";
const OTHER_USER = "someone-else";

function settingsOf(model: string, harnessId: "claude" | "codex" | "cursor") {
  const settings: ChatRunSettings = {
    ultracode: false,
    harnessId,
    model,
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
  return settings;
}

interface BatchEntry {
  readonly chatId: string;
  readonly settings: ChatRunSettings | null;
}

/** What a host does with one batch request: answer its entries, or throw. */
type Script = (chatIds: ReadonlyArray<string>) => Promise<BatchEntry[]>;

interface HostFixture {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  /** The chats of each batch request this host received, in order. */
  readonly asked: string[][];
  readonly writtenModels: Array<string | null>;
}

const hosts = new Map<string, HostFixture>();
/** The hosts the directory can dial: a host outside it has no row yet. */
const dialable = new Set<string>();
/** The window's directory-change listeners: what a host row appearing wakes. */
const directoryListeners = new Set<() => void>();
let queryClient = createAppQueryClient();
let session: OpenedStoreForTest;

function contextFor(userId: string) {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: `tok-${userId}`,
    identity: { userId, username: userId, providerHandle: null },
  });
}

function addHost(hostId: string, script: Script): HostFixture {
  const asked: string[][] = [];
  const writtenModels: Array<string | null> = [];
  let requestCount = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestCount += 1;
      return `${hostId}-req-${String(requestCount)}`;
    },
    handlers: {
      [BATCH]: async (params) => {
        asked.push([...params.chatIds]);
        return { entries: await script(params.chatIds) };
      },
      "epic.updateChatRunSettings": ({ settings }) => {
        writtenModels.push(settings.model);
        return { updated: true };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === hostId && dialable.has(hostId)
        ? { ...mockLocalHostEntry, hostId }
        : null,
    messenger,
  });
  spine.setRequestContext(contextFor(VIEWER));
  const fixture = { spine, messenger, asked, writtenModels };
  hosts.set(hostId, fixture);
  dialable.add(hostId);
  recordNegotiatedHostManifest(hostId, { [BATCH]: SERVED_VERSION });
  return fixture;
}

/** One batch request a held host has received and not yet answered. */
interface HeldRequest {
  readonly chatIds: ReadonlyArray<string>;
  readonly answer: (entries: BatchEntry[]) => void;
}

/**
 * A host that answers nothing until the test does: `request(n)` resolves with
 * the nth request once the host has received it, which is the signal that the
 * read is in flight.
 */
function holdingHost(hostId: string) {
  const arrived: HeldRequest[] = [];
  const waiting: Array<{
    readonly index: number;
    readonly resolve: (held: HeldRequest) => void;
  }> = [];
  const host = addHost(
    hostId,
    (chatIds) =>
      new Promise<BatchEntry[]>((resolve) => {
        const held: HeldRequest = {
          chatIds,
          answer: resolve,
        };
        arrived.push(held);
        for (const waiter of waiting) {
          if (waiter.index === arrived.length - 1) waiter.resolve(held);
        }
      }),
  );
  return {
    host,
    request: (index: number): Promise<HeldRequest> =>
      index < arrived.length
        ? Promise.resolve(arrived[index])
        : new Promise((resolve) => {
            waiting.push({ index, resolve });
          }),
  };
}

/** Answers every chat of a held request with `settings`. */
function answerEach(held: HeldRequest, settings: ChatRunSettings | null) {
  held.answer(held.chatIds.map((chatId) => ({ chatId, settings })));
}

/** Lets everything the test's fake clock can reach run, past any dispatch budget. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
}

/** Delivers TanStack's scheduled notifications without aging the batch. */
async function flushModelUpdates() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

/** The cached batch reads of one host. */
function batchQueries(hostId: string) {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: hostQueryKeys.methodScope(hostId, BATCH) });
}

/** The window's host directory, answering what the hosts can dial now. */
function installDirectory(): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        dialable.has(hostId) ? { ...mockLocalHostEntry, hostId } : null,
      onDirectoryChanged: (listener) => {
        directoryListeners.add(listener);
        return { dispose: () => directoryListeners.delete(listener) };
      },
    },
    leases: null,
  });
}

function installBinding(): void {
  bindingMock.current = {
    hostClient: {
      createRequesterForHostId: (hostId: string) => {
        const fixture = hosts.get(hostId);
        if (fixture === undefined) throw new Error(`no host ${hostId}`);
        return fixture.spine.createRequesterForHostId(hostId);
      },
    },
  };
}

/** A host that answers `settingsFor` for every chat a request names. */
function answering(
  settingsFor: (chatId: string) => ChatRunSettings | null,
): Script {
  return (chatIds) =>
    Promise.resolve(
      chatIds.map((chatId) => ({ chatId, settings: settingsFor(chatId) })),
    );
}

function listedRow(
  chatId: string,
  harness: string | null,
  ownerUserId: string,
  hostId: string,
): CompatibleChatRecordSummary {
  return {
    ...chatListRow(chatId, chatId, 1),
    ownerUserId,
    originHostId: hostId,
    runSettingsSummary: harness,
  };
}

/** The viewer's `claude` chats `chat-000` upward, on `hostId`. */
function viewerChats(
  count: number,
  hostId: string,
): CompatibleChatRecordSummary[] {
  return Array.from({ length: count }, (_unused, index) =>
    listedRow(
      `chat-${String(index).padStart(3, "0")}`,
      "claude",
      VIEWER,
      hostId,
    ),
  );
}

async function listRows(rows: ReadonlyArray<CompatibleChatRecordSummary>) {
  await act(async () => {
    session.store.getState().applyChatRecords(rows, null);
    await session.flush();
  });
}

/** A later row of the chat: the host's `host.chatRecords.subscribe` upsert. */
async function upsert(
  chatId: string,
  hostId: string,
  changes: {
    readonly revision: number;
    readonly runSettingsSummary: string | null;
    readonly title: string;
    readonly updatedAt: number;
    readonly createdAt: number;
  },
) {
  await act(async () => {
    session.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: {
          ...streamedChatRecord(chatId, VIEWER, changes.title),
          originHostId: hostId,
          ...changes,
        },
      },
    ]);
    await session.flush();
  });
}

function wrapper(props: { readonly children: ReactNode }) {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session is not mounted");
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
    </QueryClientProvider>
  );
}

function render(readsModels: boolean) {
  return renderHook(() => useAgentsOfChatList(readsModels), { wrapper });
}

function nodeOf(nodes: ReadonlyArray<CommGraphAgentNode>, id: string) {
  return nodes.find((node) => node.id === id);
}

beforeEach(() => {
  queryClient = createAppQueryClient();
  // The store's projector reads the signed-in user off `profile`; the model
  // read keys its cache by `contextMetadata`.
  useAuthStore.setState({
    profile: { userId: VIEWER, userName: VIEWER, email: "viewer@x.test" },
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  session = newEmptyEpicSessionForUser(EPIC_ID, HOST_A, VIEWER).handle;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  hosts.clear();
  dialable.clear();
  directoryListeners.clear();
  resetHostConnectionRegistryForTest();
  bindingMock.current = null;
  resetNegotiatedManifests();
  __getOpenEpicRegistryForTests().disposeAll();
  session.dispose();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useCommGraphAgents on the host's chat list", () => {
  it("gives a node the harness its row names, and the next one once a later row names it", async () => {
    addHost(
      HOST_A,
      answering(() => null),
    );
    installBinding();
    await listRows([listedRow("chat-1", "claude", VIEWER, HOST_A)]);
    const { result } = render(true);
    expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("claude");

    await upsert("chat-1", HOST_A, {
      revision: 2,
      runSettingsSummary: "codex",
      title: "chat-1",
      updatedAt: 3,
      createdAt: 1,
    });

    expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("codex");
  });

  it("gives a node no harness for an id this build does not know", async () => {
    addHost(
      HOST_A,
      answering(() => null),
    );
    installBinding();
    await listRows([
      listedRow("chat-known", "claude", VIEWER, HOST_A),
      listedRow("chat-future", "future-harness", VIEWER, HOST_A),
    ]);

    const { result } = render(true);

    expect(nodeOf(result.current.nodes, "chat-known")?.harnessId).toBe(
      "claude",
    );
    expect(nodeOf(result.current.nodes, "chat-future")?.harnessId).toBeNull();
  });

  it("keeps every node, and the list, when only a chat's recency moves; replaces only that node when its harness alone moves, or its title", async () => {
    addHost(
      HOST_A,
      answering(() => null),
    );
    installBinding();
    await listRows([
      listedRow("chat-1", "claude", VIEWER, HOST_A),
      listedRow("chat-2", "claude", VIEWER, HOST_A),
    ]);
    const { result } = render(true);
    const first = result.current.nodes;

    await upsert("chat-1", HOST_A, {
      revision: 2,
      runSettingsSummary: "claude",
      title: "chat-1",
      updatedAt: 50,
      createdAt: 1,
    });
    expect(result.current.nodes).toBe(first);

    // Nothing but the listed harness differs: same title, same `updatedAt`.
    await upsert("chat-1", HOST_A, {
      revision: 3,
      runSettingsSummary: "codex",
      title: "chat-1",
      updatedAt: 50,
      createdAt: 1,
    });
    const moved = result.current.nodes;
    expect(moved).not.toBe(first);
    expect(nodeOf(moved, "chat-1")).not.toBe(nodeOf(first, "chat-1"));
    expect(nodeOf(moved, "chat-1")?.harnessId).toBe("codex");
    expect(nodeOf(moved, "chat-2")).toBe(nodeOf(first, "chat-2"));

    await upsert("chat-1", HOST_A, {
      revision: 4,
      runSettingsSummary: "codex",
      title: "Renamed",
      updatedAt: 60,
      createdAt: 1,
    });
    expect(nodeOf(result.current.nodes, "chat-1")?.name).toBe("Renamed");
    expect(nodeOf(result.current.nodes, "chat-2")).toBe(
      nodeOf(first, "chat-2"),
    );
  });
});

describe("useCommGraphAgents model read", () => {
  it("takes the model each host answers for the viewer's chats, a team environment's among them, and none where it answers no settings", async () => {
    const host = addHost(HOST_A, (chatIds) =>
      Promise.resolve(
        chatIds.map((chatId) => ({
          chatId,
          settings:
            chatId === "chat-refused" ? null : settingsOf(OPUS, "claude"),
        })),
      ),
    );
    installBinding();
    await listRows([
      listedRow("chat-own", "claude", VIEWER, HOST_A),
      // A chat the viewer started in a team's environment: owned by the
      // environment, and the host answers it for the viewer who started it.
      listedRow("chat-environment", "claude", ENVIRONMENT_OWNER, HOST_A),
      listedRow("chat-refused", "claude", VIEWER, HOST_A),
      // A teammate's own chat the task shows: listed, never asked about.
      {
        ...listedRow("chat-teammate", "codex", TEAMMATE, HOST_A),
        visibility: "task",
        origin: "foreign",
      },
    ]);
    vi.useFakeTimers();
    const { result } = render(true);

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-environment")?.model).toBe(OPUS);
    expect(nodeOf(result.current.nodes, "chat-own")?.model).toBe(OPUS);
    expect(nodeOf(result.current.nodes, "chat-refused")?.model).toBeNull();
    expect(host.asked).toEqual([
      ["chat-environment", "chat-own", "chat-refused"],
    ]);
    // A teammate's own chat is not the viewer's: it is neither drawn nor asked.
    expect(nodeOf(result.current.nodes, "chat-teammate")).toBeUndefined();
  });

  it("sends nothing to a host whose negotiated manifest lacks the batch, not even single reads", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_A, {
      "epic.getChatRunSettings": SERVED_VERSION,
    });
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    await settle();

    expect(host.messenger.calls).toEqual([]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
  });

  it("asks a host whose manifest is not known yet, and takes its answer", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    resetNegotiatedManifests();
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
  });

  it("leaves the model unknown while the read is in flight, and takes it once the host answers", async () => {
    const { request } = holdingHost(HOST_A);
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    const held = await request(0);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();

    answerEach(held, settingsOf(OPUS, "claude"));

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
  });

  it("asks a host that holds more than the cap in several requests and reads every chat's model", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    vi.useFakeTimers();
    const { result } = render(true);

    await flushModelUpdates();
    expect(
      result.current.nodes.filter((node) => node.model === OPUS),
    ).toHaveLength(count);
    expect(host.asked.map((chatIds) => chatIds.length)).toEqual([
      GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
      1,
    ]);
  });

  it("keeps the chunks that answered when another chunk of the host fails, and asks the failed one once", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const lastId = `chat-${String(count - 1).padStart(3, "0")}`;
    const host = addHost(HOST_A, (chatIds) =>
      chatIds.includes(lastId)
        ? Promise.reject(new Error("the host could not read this chunk"))
        : Promise.resolve(
            chatIds.map((chatId) => ({
              chatId,
              settings: settingsOf(OPUS, "claude"),
            })),
          ),
    );
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    vi.useFakeTimers();
    const { result } = render(true);
    await settle();
    expect(batchQueries(HOST_A).map((query) => query.state.status)).toEqual([
      "success",
      "error",
    ]);
    expect(
      result.current.nodes.filter((node) => node.model === OPUS),
    ).toHaveLength(GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS);
    expect(nodeOf(result.current.nodes, lastId)?.model).toBeNull();
    expect(host.asked).toHaveLength(2);
  });

  it("asks only the host a chat is on, and a host the directory cannot dial yet once it can", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    const hostB = addHost(
      HOST_B,
      answering(() => settingsOf(OPUS, "codex")),
    );
    dialable.delete(HOST_B);
    installDirectory();
    installBinding();
    await listRows([
      listedRow("chat-a", "claude", VIEWER, HOST_A),
      listedRow("chat-b", "codex", VIEWER, HOST_B),
    ]);
    vi.useFakeTimers();
    const { result } = render(true);
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(hostB.asked).toEqual([]);

    act(() => {
      dialable.add(HOST_B);
      for (const listener of [...directoryListeners]) listener();
    });

    await settle();
    expect(nodeOf(result.current.nodes, "chat-b")?.model).toBe(OPUS);
    expect(hostB.asked).toEqual([["chat-b"]]);
  });

  it("sends nothing while the host's credentials are another user's, and asks once they become the viewer's with no directory event", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    host.spine.setRequestContext(contextFor(OTHER_USER));
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    await settle();
    expect(host.messenger.calls).toEqual([]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();

    act(() => {
      host.spine.setRequestContext(contextFor(VIEWER));
    });
    await settle();

    expect(host.asked).toEqual([["chat-a"]]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
  });

  it("sends nothing for a read dispatched while the host's credentials are another user's, and asks again once they are the viewer's", async () => {
    let answered = 0;
    const host = addHost(HOST_A, (chatIds) => {
      answered += 1;
      return Promise.resolve(
        chatIds.map((chatId) => ({
          chatId,
          settings: settingsOf(answered === 1 ? OPUS : HAIKU, "claude"),
        })),
      );
    });
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(host.messenger.calls).toHaveLength(1);

    // The credentials move and the chunk is invalidated before React has
    // rendered the move, so the fetch reaches its dispatch check mismatched.
    act(() => {
      host.spine.setRequestContext(contextFor(OTHER_USER));
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(HOST_A, BATCH),
      });
    });
    await settle();
    expect(host.messenger.calls).toHaveLength(1);
    expect(
      batchQueries(HOST_A).map(({ state }) => [
        state.status,
        state.fetchStatus,
      ]),
    ).toEqual([["error", "idle"]]);

    act(() => {
      host.spine.setRequestContext(contextFor(VIEWER));
    });
    await settle();

    expect(host.messenger.calls).toHaveLength(2);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(HAIKU);
  });

  it("refreshes a cold Office and Composer batch after a same-harness settings write", async () => {
    const beforeWrite = Promise.withResolvers<void>();
    const afterWrite = Promise.withResolvers<void>();
    const readModels: string[] = [];
    const host = addHost(HOST_A, async (chatIds) => {
      const model = host.writtenModels.at(-1) ?? OPUS;
      readModels.push(model);
      await (model === OPUS ? beforeWrite.promise : afterWrite.promise);
      return chatIds.map((chatId) => ({
        chatId,
        settings: settingsOf(model, "claude"),
      }));
    });
    recordNegotiatedHostManifest(HOST_A, {
      [BATCH]: SERVED_VERSION,
      "epic.updateChatRunSettings": { major: 1, minor: 3 },
    });
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const graph = render(true);
    const client = host.spine.createRequesterForHostId(HOST_A);
    const composer = renderHook(
      () =>
        useChatRunSettingsBatch({
          client,
          epicId: EPIC_ID,
          chatIds: ["chat-a"],
          enabled: true,
        }),
      { wrapper },
    );
    const mutation = renderHook(() => useEpicUpdateChatRunSettings(), {
      wrapper,
    });
    await flushModelUpdates();
    expect(batchQueries(HOST_A).map(({ state }) => state.fetchStatus)).toEqual([
      "fetching",
      "fetching",
    ]);
    expect(readModels).toContain(OPUS);

    await act(async () => {
      await mutation.result.current.mutateAsync({
        epicId: EPIC_ID,
        chatId: "chat-a",
        settings: settingsOf(HAIKU, "claude"),
      });
    });
    expect(host.writtenModels).toEqual([HAIKU]);

    // Release the pre-write answer while the post-write response is held.
    beforeWrite.resolve();
    await flushModelUpdates();
    expect(nodeOf(graph.result.current.nodes, "chat-a")?.model).toBeNull();
    expect(composer.result.current[0].data).toBeUndefined();
    expect(readModels).toContain(HAIKU);

    afterWrite.resolve();
    await settle();
    expect(nodeOf(graph.result.current.nodes, "chat-a")?.model).toBe(HAIKU);
    expect(composer.result.current[0].data?.settings?.model).toBe(HAIKU);
  });

  it("refreshes a chunk once when Office and a retained conversation see a harness change", async () => {
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    const office = render(true);
    const conversation = render(false);
    const initial = await request(0);
    vi.useFakeTimers();
    answerEach(initial, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    expect(host.asked).toEqual([["chat-a"]]);
    expect(nodeOf(office.result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(
      nodeOf(conversation.result.current.nodes, "chat-a")?.model,
    ).toBeNull();

    vi.useRealTimers();
    await upsert("chat-a", HOST_A, {
      revision: 2,
      runSettingsSummary: "codex",
      title: "chat-a",
      updatedAt: 1,
      createdAt: 1,
    });
    const refreshed = await request(1);
    expect(nodeOf(office.result.current.nodes, "chat-a")?.model).toBeNull();
    vi.useFakeTimers();
    answerEach(refreshed, settingsOf(CODEX_MODEL, "codex"));
    await settle();
    expect(host.asked).toEqual([["chat-a"], ["chat-a"]]);
    expect(nodeOf(office.result.current.nodes, "chat-a")?.model).toBe(
      CODEX_MODEL,
    );
    expect(
      nodeOf(conversation.result.current.nodes, "chat-a")?.model,
    ).toBeNull();
  });

  it("refreshes a warm chunk when its requester returns to the directory", async () => {
    const { host, request } = holdingHost(HOST_A);
    installDirectory();
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    const { result } = render(true);
    const first = await request(0);
    vi.useFakeTimers();
    answerEach(first, settingsOf(OPUS, "claude"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);

    await act(async () => {
      dialable.delete(HOST_A);
      for (const listener of directoryListeners) listener();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
    act(() => {
      dialable.add(HOST_A);
      for (const listener of directoryListeners) listener();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(host.asked).toEqual([["chat-a"], ["chat-a"]]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
    answerEach(await request(1), settingsOf(HAIKU, "claude"));
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(HAIKU);
  });

  it("recovers a cancelled cold batch when credentials leave and return before React disables it", async () => {
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    const { result } = render(true);
    await request(0);
    vi.useFakeTimers();

    act(() => {
      host.spine.setRequestContext(contextFor(OTHER_USER));
      const { state } = batchQueries(HOST_A)[0];
      expect([state.status, state.fetchStatus]).toEqual(["pending", "idle"]);
      host.spine.setRequestContext(contextFor(VIEWER));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(host.asked).toEqual([["chat-a"], ["chat-a"]]);
    answerEach(await request(1), settingsOf(OPUS, "claude"));
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(host.asked).toHaveLength(2);
  });

  it("keeps Office credentials and retry policy independent of Composer on the same host and chunk", async () => {
    let fail = false;
    const host = addHost(HOST_A, (chatIds) =>
      fail
        ? Promise.reject(new Error("host unavailable"))
        : answering(() => settingsOf(OPUS, "claude"))(chatIds),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const graph = render(true);
    // Mount Composer last, so its options would win a shared cache entry.
    const client = host.spine.createRequesterForHostId(HOST_A);
    const composer = renderHook(
      () =>
        useChatRunSettingsBatch({
          client,
          epicId: EPIC_ID,
          chatIds: ["chat-a"],
          enabled: true,
        }),
      { wrapper },
    );
    await settle();
    expect(nodeOf(graph.result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(composer.result.current[0].data?.settings?.model).toBe(OPUS);
    expect(host.asked).toHaveLength(2);

    act(() => {
      host.spine.setRequestContext(contextFor(OTHER_USER));
      invalidateChatRunSettings(queryClient, HOST_A);
    });
    await settle();
    expect(host.asked).toHaveLength(2);

    act(() => host.spine.setRequestContext(contextFor(VIEWER)));
    await settle();
    expect(host.asked).toHaveLength(4);

    fail = true;
    act(() => invalidateChatRunSettings(queryClient, HOST_A));
    await settle();

    const queries = batchQueries(HOST_A);
    const ordinary = queries.find((query) => query.queryKey.at(-1) === VIEWER);
    const office = queries.find((query) =>
      Array.isArray(query.queryKey.at(-1)),
    );
    expect([
      ordinary?.state.fetchFailureCount,
      office?.state.fetchFailureCount,
    ]).toEqual([3, 1]);
    expect(host.asked).toHaveLength(8);
    expect(composer.result.current[0].isError).toBe(true);
    expect(nodeOf(graph.result.current.nodes, "chat-a")?.model).toBe(OPUS);
  });

  it("recovers when the viewer's credentials return before the dispatch refusal settles", async () => {
    let model = OPUS;
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(model, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);

    model = HAIKU;
    act(() => {
      host.spine.setRequestContext(contextFor(OTHER_USER));
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(HOST_A, BATCH),
      });
      expect(batchQueries(HOST_A)[0].state.fetchStatus).toBe("fetching");
      expect(host.messenger.calls).toHaveLength(1);
      host.spine.setRequestContext(contextFor(VIEWER));
    });
    await settle();

    expect(host.messenger.calls).toHaveLength(2);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(HAIKU);
  });

  it("shows the next person who signs in no model answered for the one before", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);
    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);

    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: OTHER_USER, username: OTHER_USER },
      }),
    );

    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
  });

  it("leaves a moved chat's model unknown while its chunk is asked again, and re-asks only that chunk", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);
    const first = await request(0);
    const second = await request(1);
    vi.useFakeTimers();
    answerEach(first, settingsOf(OPUS, "claude"));
    answerEach(second, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    expect(
      result.current.nodes.filter((node) => node.model === OPUS),
    ).toHaveLength(count);

    vi.useRealTimers();
    await upsert("chat-000", HOST_A, {
      revision: 2,
      runSettingsSummary: "codex",
      title: "chat-000",
      updatedAt: 3,
      createdAt: 1,
    });

    // The re-ask is in flight and held: the old tuple is the old harness's.
    const reasked = await request(2);
    expect(reasked.chatIds).toEqual(host.asked[0]);
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBeNull();
    // One beside it in the chunk, and one of the other chunk.
    expect(nodeOf(result.current.nodes, "chat-001")?.model).toBe(OPUS);
    expect(nodeOf(result.current.nodes, "chat-050")?.model).toBe(OPUS);

    vi.useFakeTimers();
    answerEach(reasked, settingsOf(CODEX_MODEL, "codex"));

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBe(CODEX_MODEL);
    expect(host.asked).toHaveLength(3);
  });

  it("never shows a harness's earlier model once its chat has moved away, and not when it returns before the re-ask answers", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);
    const first = await request(0);
    const second = await request(1);
    vi.useFakeTimers();
    answerEach(first, settingsOf(OPUS, "claude"));
    answerEach(second, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBe(OPUS);

    vi.useRealTimers();
    await upsert("chat-000", HOST_A, {
      revision: 2,
      runSettingsSummary: "codex",
      title: "chat-000",
      updatedAt: 3,
      createdAt: 1,
    });
    const away = await request(2);
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBeNull();

    // Back on the first harness before the chunk answered for the second.
    await upsert("chat-000", HOST_A, {
      revision: 3,
      runSettingsSummary: "claude",
      title: "chat-000",
      updatedAt: 4,
      createdAt: 1,
    });
    const back = await request(3);
    expect(away.chatIds).toEqual(host.asked[0]);
    expect(back.chatIds).toEqual(host.asked[0]);
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBeNull();
    expect(nodeOf(result.current.nodes, "chat-050")?.model).toBe(OPUS);
    expect(batchQueries(HOST_A)).toHaveLength(2);

    vi.useFakeTimers();
    answerEach(back, settingsOf(HAIKU, "claude"));

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBe(HAIKU);
    expect(host.asked).toHaveLength(4);
  });

  it("asks the last chunk alone again for a chat created after the others, and keeps their models meanwhile", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);
    const first = await request(0);
    const second = await request(1);
    vi.useFakeTimers();
    answerEach(first, settingsOf(OPUS, "claude"));
    answerEach(second, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    expect(
      result.current.nodes.filter((node) => node.model === OPUS),
    ).toHaveLength(count);

    vi.useRealTimers();
    await upsert("chat-newest", HOST_A, {
      revision: 1,
      runSettingsSummary: "claude",
      title: "chat-newest",
      updatedAt: 9,
      createdAt: 2,
    });
    const extended = await request(2);
    expect(extended.chatIds).toEqual(["chat-050", "chat-newest"]);
    expect(
      result.current.nodes.filter((node) => node.model === OPUS),
    ).toHaveLength(count);
    vi.useFakeTimers();
    answerEach(extended, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-newest")?.model).toBe(OPUS);
    expect(host.asked).toHaveLength(3);
  });

  it.each([
    { harness: "codex", model: CODEX_MODEL },
    { harness: "claude", model: HAIKU },
  ] as const)(
    "replaces a fresh cached batch on reopening Office with $harness",
    async ({ harness, model }) => {
      const { host, request } = holdingHost(HOST_A);
      installBinding();
      await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
      const first = render(true);
      const initial = await request(0);
      vi.useFakeTimers();
      answerEach(initial, settingsOf(OPUS, "claude"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(nodeOf(first.result.current.nodes, "chat-a")?.model).toBe(OPUS);
      first.unmount();

      vi.useRealTimers();
      await upsert("chat-a", HOST_A, {
        revision: 2,
        runSettingsSummary: "codex",
        title: "chat-a",
        updatedAt: 1,
        createdAt: 1,
      });
      if (harness === "claude") {
        await upsert("chat-a", HOST_A, {
          revision: 3,
          runSettingsSummary: "claude",
          title: "chat-a",
          updatedAt: 1,
          createdAt: 1,
        });
      }
      vi.useFakeTimers();
      const reopened = render(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(nodeOf(reopened.result.current.nodes, "chat-a")).toMatchObject({
        harnessId: harness,
        model: null,
      });
      expect(host.asked).toEqual([["chat-a"], ["chat-a"]]);

      answerEach(await request(1), settingsOf(model, harness));
      await settle();
      expect(nodeOf(reopened.result.current.nodes, "chat-a")?.model).toBe(
        model,
      );
    },
  );

  it("takes the host's model for a chat whose row names no harness", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", null, VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    await flushModelUpdates();
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    expect(nodeOf(result.current.nodes, "chat-a")?.harnessId).toBeNull();
  });

  it("takes no model from a tuple of another harness than its row lists", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "codex", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result } = render(true);

    await settle();

    expect(host.asked).toEqual([["chat-a"]]);
    expect(batchQueries(HOST_A).map((query) => query.state.status)).toEqual([
      "success",
    ]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
  });

  it("asks no host when the caller does not draw models, and asks once it does", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      (props: { readonly readsModels: boolean }) =>
        useAgentsOfChatList(props.readsModels),
      { wrapper, initialProps: { readsModels: false } },
    );
    await settle();
    expect(nodeOf(result.current.nodes, "chat-a")?.harnessId).toBe("claude");
    expect(host.messenger.calls).toEqual([]);

    rerender({ readsModels: true });
    await settle();

    expect(host.asked).toEqual([["chat-a"]]);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
  });

  it("leaves no observer on a chunk when the caller stops drawing models, sends nothing for an invalidation then, and asks again when it resumes", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    vi.useFakeTimers();
    const { rerender } = renderHook(
      (props: { readonly readsModels: boolean }) =>
        useAgentsOfChatList(props.readsModels),
      { wrapper, initialProps: { readsModels: true } },
    );
    await settle();
    expect(host.asked).toHaveLength(1);
    expect(
      batchQueries(HOST_A).map((query) => query.getObserversCount()),
    ).toEqual([1]);

    rerender({ readsModels: false });
    await settle();
    expect(
      batchQueries(HOST_A).map((query) => query.getObserversCount()),
    ).toEqual([0]);
    act(() => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(HOST_A, BATCH),
      });
    });
    await settle();
    expect(host.asked).toHaveLength(1);

    rerender({ readsModels: true });
    await settle();

    expect(host.asked).toHaveLength(2);
  });
});

/** A held feed with a message from the bot to each of `receivers`. */
function naming(receivers: ReadonlyArray<string>) {
  return heldFeedOf({
    events: receivers.map((receiverAgentId, index) =>
      commGraphMessageOf({
        id: index + 1,
        senderAgentId: "bot",
        receiverAgentId,
      }),
    ),
  });
}

function worker(chatId: string, hostId: string): CompatibleChatRecordSummary {
  return {
    ...listedRow(chatId, "claude", VIEWER, hostId),
    chatKind: "agent",
  };
}

function renderKnown(
  held: CommGraphHeldFeed,
  initialPlacedEvents: ReadonlyArray<CommGraphEvent>,
) {
  return renderHook(
    (placedEvents: ReadonlyArray<CommGraphEvent>) => {
      const listed = useCommGraphAgents();
      const known = useCommGraphKnownAgents(listed, held, {
        placedEvents,
        readsModels: true,
      });
      return { ...known, hostIds: listed.hostIds };
    },
    { wrapper, initialProps: initialPlacedEvents },
  );
}

/** `rows`, and how often they were read since `reads` was last asked. */
function countingReads(rows: ReadonlyArray<CommGraphEvent>) {
  let count = 0;
  return {
    rows: new Proxy(rows, {
      get: (target, key, receiver) => {
        count += 1;
        const value: unknown = Reflect.get(target, key, receiver);
        return value;
      },
    }),
    reads: () => {
      const since = count;
      count = 0;
      return since;
    },
  };
}

describe("useCommGraphKnownAgents model read of workers", () => {
  it("draws and asks for the bot, the thread and the workers its messages name alone", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    const other = addHost(
      HOST_B,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([
      { ...listedRow("bot", "claude", VIEWER, HOST_A), chatKind: "bot" },
      { ...listedRow("thread", "claude", VIEWER, HOST_A), chatKind: "thread" },
      worker("worker-placed", HOST_A),
      worker("worker-older", HOST_A),
      worker("worker-silent", HOST_B),
    ]);
    const held = naming(["worker-placed", "worker-older"]);

    const { result } = renderKnown(held, held.events.slice(0, 1));

    await vi.waitFor(() => {
      expect(host.asked).not.toEqual([]);
    });
    expect(result.current.nodes.map((node) => node.id).sort()).toEqual([
      "bot",
      "thread",
      "worker-older",
      "worker-placed",
    ]);
    expect(result.current.hostIds).toEqual([HOST_A, HOST_B]);
    expect(host.asked.flat().sort()).toEqual([
      "bot",
      "thread",
      "worker-placed",
    ]);
    expect(other.asked).toEqual([]);
  });

  it("keeps the models of the workers that stay in the picture while one leaves it and another comes", async () => {
    const workerIds = Array.from(
      { length: GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 3 },
      (_unused, index) => `worker-${String(index).padStart(3, "0")}`,
    );
    const { host, request } = holdingHost(HOST_A);
    installBinding();
    await listRows(workerIds.map((chatId) => worker(chatId, HOST_A)));
    const held = naming(workerIds);
    const { rerender, result } = renderKnown(held, held.events.slice(0, -1));
    const first = await request(0);
    const second = await request(1);
    vi.useFakeTimers();
    answerEach(first, settingsOf(OPUS, "claude"));
    answerEach(second, settingsOf(OPUS, "claude"));
    await flushModelUpdates();
    vi.useRealTimers();
    const staying = workerIds.slice(1, -1);
    const modelsOfStaying = () =>
      staying.map((id) => nodeOf(result.current.nodes, id)?.model);
    expect(new Set(modelsOfStaying())).toEqual(new Set([OPUS]));

    rerender(held.events.slice(1));
    await request(3);

    expect(new Set(modelsOfStaying())).toEqual(new Set([OPUS]));
    expect(host.asked.slice(2).flat()).toEqual(workerIds.slice(1));
  });

  it.each([
    { harness: "claude", model: HAIKU },
    { harness: "codex", model: CODEX_MODEL },
  ] as const)(
    "asks no more for a worker that has left the picture, and afresh once it is back on $harness, beside one that stays",
    async ({ harness, model }) => {
      const { host, request } = holdingHost(HOST_A);
      installBinding();
      const chat = listedRow("chat-1", "claude", VIEWER, HOST_A);
      await listRows([chat, worker("worker-1", HOST_A)]);
      const held = naming(["worker-1"]);
      const { rerender, result } = renderKnown(held, held.events);
      const models = () =>
        ["chat-1", "worker-1"].map(
          (id) => nodeOf(result.current.nodes, id)?.model,
        );
      const together = await request(0);
      vi.useFakeTimers();
      answerEach(together, settingsOf(OPUS, "claude"));
      await flushModelUpdates();
      expect(models()).toEqual([OPUS, OPUS]);

      rerender([]);
      await flushModelUpdates();
      answerEach(await request(1), settingsOf(OPUS, "claude"));
      await flushModelUpdates();
      act(() => invalidateChatRunSettings(queryClient, HOST_A));
      await flushModelUpdates();
      answerEach(await request(2), settingsOf(OPUS, "claude"));
      await flushModelUpdates();
      expect(host.asked.slice(1)).toEqual([["chat-1"], ["chat-1"]]);

      vi.useRealTimers();
      await listRows([
        chat,
        {
          ...worker("worker-1", HOST_A),
          revision: 2,
          runSettingsSummary: harness,
        },
      ]);
      rerender(held.events);
      const returned = await request(3);
      expect(returned.chatIds).toEqual(["chat-1", "worker-1"]);
      expect(models()).toEqual([OPUS, null]);
      vi.useFakeTimers();
      returned.answer([
        { chatId: "chat-1", settings: settingsOf(OPUS, "claude") },
        { chatId: "worker-1", settings: settingsOf(model, harness) },
      ]);
      await flushModelUpdates();
      expect(models()).toEqual([OPUS, model]);
      expect(host.asked).toHaveLength(4);
    },
  );

  it("reads no message of the whole history again when the chat list alone changes", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([
      listedRow("chat-1", "claude", VIEWER, HOST_A),
      worker("worker-1", HOST_A),
    ]);
    const { events } = naming(["worker-1"]);
    const history = countingReads(events);
    const picture = countingReads(events);
    const held = heldFeedOf({
      events: history.rows,
      wholeSnapshot: { isComplete: true, isWhole: true },
    });
    const { result } = renderKnown(held, picture.rows);
    expect(history.reads()).toBeGreaterThan(0);
    expect(picture.reads()).toBeGreaterThan(0);
    const changes = {
      revision: 2,
      runSettingsSummary: "claude",
      title: "Renamed",
      updatedAt: 5,
      createdAt: 1,
    };

    await upsert("chat-1", HOST_A, changes);
    expect(nodeOf(result.current.nodes, "chat-1")?.name).toBe("Renamed");
    expect(history.reads()).toBe(0);
    expect(picture.reads()).toBe(0);

    await upsert("chat-2", HOST_A, changes);
    expect(result.current.nodes.map((node) => node.id).sort()).toEqual([
      "chat-1",
      "chat-2",
      "worker-1",
    ]);
    expect(history.reads()).toBe(0);
  });

  it("gives a worker known by its card a model while the session holds its record", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    const held: CommGraphHeldFeed = {
      ...naming(["worker-1"]),
      ...heldChatsOf(
        EPIC_ID,
        [
          stretchCardOf({
            chatId: "worker-1",
            taskId: EPIC_ID,
            kind: "agent",
            hostId: HOST_A,
            harnessId: "claude",
          }),
        ],
        () => null,
      ),
    };
    const { result } = renderKnown(held, held.events);
    const model = () => nodeOf(result.current.nodes, "worker-1")?.model;
    expect(model()).toBeNull();

    await listRows([worker("worker-1", HOST_A)]);
    await vi.waitFor(() => {
      expect(model()).toBe(OPUS);
    });

    await listRows([]);
    expect(nodeOf(result.current.nodes, "worker-1")?.card?.kind).toBe("agent");
    expect(model()).toBeNull();
  });

  it.each([
    { named: "no message", receivers: [] },
    { named: "a message of the picture", receivers: ["child"] },
  ])(
    "keeps a child chat that says no kind, named by $named",
    async ({ receivers }) => {
      const host = addHost(
        HOST_A,
        answering(() => settingsOf(OPUS, "claude")),
      );
      const other = addHost(
        HOST_B,
        answering(() => settingsOf(OPUS, "claude")),
      );
      installBinding();
      // Neither row says what it is; one has a parent in the task.
      await listRows([
        listedRow("parentless", "claude", VIEWER, HOST_A),
        {
          ...listedRow("child", "claude", VIEWER, HOST_B),
          parentChatId: "parentless",
          parentKind: "chat",
        },
      ]);
      const held = naming(receivers);

      const { result } = renderKnown(held, held.events);

      await vi.waitFor(() => {
        expect(nodeOf(result.current.nodes, "parentless")?.model).toBe(OPUS);
        expect(nodeOf(result.current.nodes, "child")?.model).toBe(OPUS);
      });
      expect(result.current.nodes.map((node) => node.id)).toEqual([
        "parentless",
        "child",
      ]);
      expect([...result.current.namedOnlyIds]).toEqual([]);
      expect(result.current.hostIds).toEqual([HOST_A, HOST_B]);
      expect(host.asked.flat()).toEqual(["parentless"]);
      expect(other.asked.flat()).toEqual(["child"]);
    },
  );
});

describe.each([
  { beside: "no office", office: false },
  { beside: "the office on screen", office: true },
])("after a change to one chat of many, with $beside", ({ office }) => {
  const SILENT = Array.from(
    { length: 200 },
    (_unused, index) => `silent-${String(index).padStart(3, "0")}`,
  );

  let restoreCanvas: (() => void) | null = null;
  afterEach(() => {
    cleanup();
    restoreCanvas?.();
    restoreCanvas = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The office floor over the graph's agents, painted once. */
  function showOffice(held: CommGraphHeldFeed): void {
    resetIntersectionObservers();
    vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
    const canvas = installCanvasRuntime();
    restoreCanvas = canvas.restore;
    function Office() {
      const known = useCommGraphKnownAgents(useCommGraphAgents(), held, {
        placedEvents: held.events,
        readsModels: true,
      });
      return <OfficeFloor epicId={EPIC_ID} agents={known.nodes} />;
    }
    renderElement(<Office />, { wrapper });
    setIntersecting(true);
    canvas.step();
  }

  /**
   * Puts `change` on chat `chatId` as a patch from the worker does, the same
   * ids with one row replaced, and returns the ids of the rows read from then on.
   */
  function patchChat(
    chatId: string,
    change: Partial<ChatProjection>,
  ): ReadonlySet<string> {
    const read = new Set<string>();
    const note = (key: string | symbol): void => {
      if (typeof key === "string") read.add(key);
    };
    act(() => {
      session.store.setState(({ chats }) => {
        const next = new Proxy(
          { ...chats.byId, [chatId]: { ...chats.byId[chatId], ...change } },
          {
            get: (rows, key, receiver) => {
              note(key);
              const value: unknown = Reflect.get(rows, key, receiver);
              return value;
            },
            has: (rows, key) => {
              note(key);
              return Reflect.has(rows, key);
            },
            getOwnPropertyDescriptor: (rows, key) => {
              note(key);
              return Reflect.getOwnPropertyDescriptor(rows, key);
            },
          },
        );
        noteChangedRows(next, chats.byId, [chatId]);
        return { chats: { allIds: chats.allIds, byId: next } };
      });
    });
    return read;
  }

  /** The graph's agents over a bot, a thread, one named worker and 200 more. */
  async function renderOverMany() {
    await listRows([
      { ...listedRow("bot", "claude", VIEWER, HOST_A), chatKind: "bot" },
      { ...listedRow("thread", "claude", VIEWER, HOST_A), chatKind: "thread" },
      worker("worker-named", HOST_A),
      ...SILENT.map((chatId) => worker(chatId, HOST_B)),
    ]);
    const held = naming(["worker-named"]);
    const rendered = renderHook(
      () => {
        const listed = useCommGraphAgents();
        const known = useCommGraphKnownAgents(listed, held, {
          placedEvents: held.events,
          readsModels: true,
        });
        return { ...known, listed };
      },
      { wrapper },
    );
    expect(rendered.result.current.nodes.map((node) => node.id)).toEqual([
      "bot",
      "thread",
      "worker-named",
    ]);
    if (office) showOffice(held);
    return rendered;
  }

  it("reads that row alone for a worker no message names, and gives the same agents", async () => {
    const { result } = await renderOverMany();
    const { listed, nodes } = result.current;

    const read = patchChat("silent-007", { title: "Renamed" });

    expect([...read].filter((id) => id !== "silent-007")).toEqual([]);
    expect(result.current.listed.chats).toBe(listed.chats);
    expect(result.current.listed.hostIds).toBe(listed.hostIds);
    expect(result.current.nodes).toBe(nodes);
  });

  it.each(["bot", "worker-named"])(
    "renames %s without reading a worker no message names",
    async (chatId) => {
      const { result } = await renderOverMany();

      const read = patchChat(chatId, { title: "Renamed" });

      expect(nodeOf(result.current.nodes, chatId)?.name).toBe("Renamed");
      expect(SILENT.filter((id) => read.has(id))).toEqual([]);
    },
  );

  /** A task whose chats are all checked, and one with an unchecked chat. */
  const CHECKS = [
    { task: "checked", unchecked: false },
    { task: "holding an unchecked chat", unchecked: true },
  ];

  /** The reads of the task's unchecked chats from then on. */
  function countUncheckedReads(): () => number {
    let reads = 0;
    const uncheckedChatIds = new Proxy(
      [
        {
          chatId: "silent-100",
          ownerUserId: VIEWER,
          reason: "no-evidence" as const,
        },
      ],
      {
        get: (entries, key, receiver) => {
          reads += 1;
          const value: unknown = Reflect.get(entries, key, receiver);
          return value;
        },
      },
    );
    act(() => {
      session.store.setState(({ chatMigration }) => ({
        chatMigration: {
          ...chatMigration,
          result: {
            authorityEpoch: "epoch-1",
            generation: "generation-1",
            seq: 1,
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds,
            setAsideChatIds: [],
            counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
          },
        },
      }));
    });
    reads = 0;
    return () => reads;
  }

  // The office asks of each bot whether it is settled, which reads the row of
  // every unchecked chat.
  it.each(office ? CHECKS.slice(0, 1) : CHECKS)(
    "draws a worker no message names once it is a thread, and not once it is a worker again, in a task $task",
    async ({ unchecked }) => {
      const { result } = await renderOverMany();
      const uncheckedReads = unchecked ? countUncheckedReads() : () => 0;
      const listedIds = () => result.current.listed.chats.map(({ id }) => id);
      const before = listedIds();
      const otherSilent = (read: ReadonlySet<string>) =>
        SILENT.filter((id) => id !== "silent-007" && read.has(id));

      const promoted = patchChat("silent-007", { chatKind: "thread" });

      expect(nodeOf(result.current.nodes, "silent-007")).toBeDefined();
      const { allIds } = session.store.getState().chats;
      expect(listedIds()).toEqual(
        allIds.filter((id) => id === "silent-007" || before.includes(id)),
      );
      expect(otherSilent(promoted)).toEqual([]);

      const demoted = patchChat("silent-007", { chatKind: "agent" });

      expect(nodeOf(result.current.nodes, "silent-007")).toBeUndefined();
      expect(listedIds()).toEqual(before);
      expect(otherSilent(demoted)).toEqual([]);
      expect(uncheckedReads()).toBe(0);
    },
  );
});
