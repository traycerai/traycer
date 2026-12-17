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

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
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
  type ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { streamedChatRecord } from "@/components/chat/__tests__/agent-reference-chip-support";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-listed-agents";
const HOST_A = "host-a";
const HOST_B = "host-b";
const VIEWER = "viewer-1";
const TEAMMATE = "teammate-1";
const ENVIRONMENT_OWNER = "env_team-sandbox-1";
const BATCH = "epic.getChatRunSettingsBatch";
const SERVED_VERSION = { major: 1, minor: 0 };
const OPUS = "claude-opus-4-5";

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
  const fixture = { spine, messenger, asked };
  hosts.set(hostId, fixture);
  dialable.add(hostId);
  recordNegotiatedHostManifest(hostId, { [BATCH]: SERVED_VERSION });
  return fixture;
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

/** Every method this host's messenger was asked for: the full request trace. */
function traceOf(hostId: string): string[] {
  const fixture = hosts.get(hostId);
  if (fixture === undefined) throw new Error(`no host ${hostId}`);
  return fixture.messenger.calls.map((call) => call.method);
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
): ChatRecordSummaryV17 {
  return {
    ...chatListRow(chatId, chatId, 1),
    ownerUserId,
    originHostId: hostId,
    runSettingsSummary: harness,
  };
}

/** The viewer's `claude` chats `chat-000` upward, on `hostId`. */
function viewerChats(count: number, hostId: string): ChatRecordSummaryV17[] {
  return Array.from({ length: count }, (_unused, index) =>
    listedRow(
      `chat-${String(index).padStart(3, "0")}`,
      "claude",
      VIEWER,
      hostId,
    ),
  );
}

async function listRows(rows: ReadonlyArray<ChatRecordSummaryV17>) {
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
    session.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: {
        ...streamedChatRecord(chatId, VIEWER, changes.title),
        originHostId: hostId,
        ...changes,
      },
    });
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
  return renderHook(() => useCommGraphAgents(readsModels), { wrapper });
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

  it("keeps every node, and the list, when only a chat's recency moves; and every other node when a title changes", async () => {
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

    await upsert("chat-1", HOST_A, {
      revision: 3,
      runSettingsSummary: "claude",
      title: "Renamed",
      updatedAt: 60,
      createdAt: 1,
    });
    expect(result.current.nodes).not.toBe(first);
    expect(nodeOf(result.current.nodes, "chat-1")?.name).toBe("Renamed");
    expect(nodeOf(result.current.nodes, "chat-2")).toBe(
      nodeOf(first, "chat-2"),
    );
  });
});

describe("useCommGraphAgents model read", () => {
  it("takes the model each host answers for the viewer's chat, and none where the host answers no settings for a team creator's chat", async () => {
    const host = addHost(HOST_A, (chatIds) =>
      Promise.resolve(
        chatIds.map((chatId) => ({
          chatId,
          settings:
            chatId === "chat-environment" ? null : settingsOf(OPUS, "claude"),
        })),
      ),
    );
    installBinding();
    await listRows([
      listedRow("chat-own", "claude", VIEWER, HOST_A),
      // A chat a teammate started in the team's environment: its owner is the
      // environment, and the host will not serve its settings to this viewer.
      listedRow("chat-environment", "claude", ENVIRONMENT_OWNER, HOST_A),
      // A teammate's own chat the task shows: listed, never asked about.
      {
        ...listedRow("chat-teammate", "codex", TEAMMATE, HOST_A),
        visibility: "task",
        origin: "foreign",
      },
    ]);
    const { result } = render(true);

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-own")?.model).toBe(OPUS);
    });
    expect(nodeOf(result.current.nodes, "chat-environment")).toBeDefined();
    expect(nodeOf(result.current.nodes, "chat-environment")?.model).toBeNull();
    expect(host.asked).toEqual([["chat-environment", "chat-own"]]);
    // A teammate's own chat is not the viewer's: it is neither drawn nor asked.
    expect(nodeOf(result.current.nodes, "chat-teammate")).toBeUndefined();
  });

  it("sends nothing to a host whose negotiated manifest lacks the batch, not even single reads", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_A, {
      "epic.getChatRunSettings": SERVED_VERSION,
    });
    // A second host that serves the batch, whose answer is the signal that
    // the unserving host's read would have gone out by now.
    addHost(
      HOST_B,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([
      listedRow("chat-a", "claude", VIEWER, HOST_A),
      listedRow("chat-b", "claude", VIEWER, HOST_B),
    ]);
    const { result } = render(true);

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-b")?.model).toBe(OPUS);
    });
    expect(traceOf(HOST_A)).toEqual([]);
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
    const { result } = render(true);

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    });
  });

  it("leaves the model unknown while the read is in flight, and takes it once the host answers", async () => {
    let requested: () => void = () => undefined;
    const requestSeen = new Promise<void>((resolve) => {
      requested = resolve;
    });
    let respond: () => void = () => undefined;
    const responseGiven = new Promise<void>((resolve) => {
      respond = resolve;
    });
    addHost(HOST_A, async (chatIds) => {
      requested();
      await responseGiven;
      return chatIds.map((chatId) => ({
        chatId,
        settings: settingsOf(OPUS, "claude"),
      }));
    });
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    const { result } = render(true);

    await requestSeen;
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();

    respond();

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    });
  });

  it("asks a host that holds more than the cap in several requests and reads every chat's model", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);

    await waitFor(() => {
      expect(
        result.current.nodes.filter((node) => node.model === OPUS),
      ).toHaveLength(count);
    });
    expect(host.asked.map((chatIds) => chatIds.length)).toEqual([
      GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
      1,
    ]);
  });

  it("keeps the chunks that answered when another chunk of the host fails", async () => {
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
    const { result } = render(true);

    await waitFor(() => {
      expect(
        result.current.nodes.filter((node) => node.model === OPUS),
      ).toHaveLength(GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS);
    });
    // Both chunks have gone out, so the failed one is not merely unsent.
    expect(host.asked).toHaveLength(2);
    expect(nodeOf(result.current.nodes, lastId)?.model).toBeNull();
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
    const { result } = render(true);
    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    });
    expect(hostB.asked).toEqual([]);

    act(() => {
      dialable.add(HOST_B);
      for (const listener of [...directoryListeners]) listener();
    });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-b")?.model).toBe(OPUS);
    });
    expect(hostB.asked).toEqual([["chat-b"]]);
  });

  it("sends nothing to a host whose credentials are another user's", async () => {
    addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    const hostB = addHost(
      HOST_B,
      answering(() => settingsOf(OPUS, "claude")),
    );
    hostB.spine.setRequestContext(contextFor("someone-else"));
    installBinding();
    await listRows([
      listedRow("chat-a", "claude", VIEWER, HOST_A),
      listedRow("chat-b", "claude", VIEWER, HOST_B),
    ]);
    const { result } = render(true);

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    });
    expect(traceOf(HOST_B)).toEqual([]);
    expect(nodeOf(result.current.nodes, "chat-b")?.model).toBeNull();
  });

  it("sends nothing as another user when the host's credentials move while a failed read waits to be retried", async () => {
    const host = addHost(HOST_A, () =>
      Promise.reject(new Error("the host could not read this chunk")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    // The retry waits on its delay: from here the clock is the test's.
    vi.useFakeTimers();
    const { result } = render(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.asked).toHaveLength(1);

    host.spine.setRequestContext(contextFor("someone-else"));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(host.messenger.calls).toHaveLength(1);
    expect(nodeOf(result.current.nodes, "chat-a")?.model).toBeNull();
  });

  it("asks a chunk again when a chat in it moves to another harness, and only that chunk", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const harnessOf = new Map<string, "claude" | "codex">();
    const host = addHost(HOST_A, (chatIds) =>
      Promise.resolve(
        chatIds.map((chatId) => ({
          chatId,
          settings: settingsOf(OPUS, harnessOf.get(chatId) ?? "claude"),
        })),
      ),
    );
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);
    await waitFor(() => {
      expect(
        result.current.nodes.filter((node) => node.model === OPUS),
      ).toHaveLength(count);
    });
    expect(host.asked).toHaveLength(2);
    harnessOf.set("chat-000", "codex");

    await upsert("chat-000", HOST_A, {
      revision: 2,
      runSettingsSummary: "codex",
      title: "chat-000",
      updatedAt: 3,
      createdAt: 1,
    });

    // Its cached tuple is the old harness's, so its model is unknown until the
    // chunk answers again; the other chunk keeps its model.
    expect(nodeOf(result.current.nodes, "chat-000")?.model).toBeNull();
    expect(nodeOf(result.current.nodes, "chat-050")?.model).toBe(OPUS);
    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-000")?.model).toBe(OPUS);
    });
    expect(host.asked).toHaveLength(3);
    expect(host.asked[2]).toEqual(host.asked[0]);
  });

  it("asks only the last chunk again when a chat created after the others joins a full host", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows(viewerChats(count, HOST_A));
    const { result } = render(true);
    await waitFor(() => {
      expect(
        result.current.nodes.filter((node) => node.model === OPUS),
      ).toHaveLength(count);
    });

    await upsert("chat-newest", HOST_A, {
      revision: 1,
      runSettingsSummary: "claude",
      title: "chat-newest",
      updatedAt: 9,
      createdAt: 9,
    });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-newest")?.model).toBe(OPUS);
    });
    expect(host.asked).toHaveLength(3);
    expect(host.asked[2]).toEqual(["chat-050", "chat-newest"]);
  });

  it("asks no host when the caller does not draw models, and asks once it does", async () => {
    const host = addHost(
      HOST_A,
      answering(() => settingsOf(OPUS, "claude")),
    );
    installBinding();
    await listRows([listedRow("chat-a", "claude", VIEWER, HOST_A)]);
    const { result, rerender } = renderHook(
      (props: { readonly readsModels: boolean }) =>
        useCommGraphAgents(props.readsModels),
      { wrapper, initialProps: { readsModels: false } },
    );
    expect(nodeOf(result.current.nodes, "chat-a")?.harnessId).toBe("claude");
    expect(traceOf(HOST_A)).toEqual([]);

    rerender({ readsModels: true });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-a")?.model).toBe(OPUS);
    });
    expect(host.asked).toEqual([["chat-a"]]);
  });
});
