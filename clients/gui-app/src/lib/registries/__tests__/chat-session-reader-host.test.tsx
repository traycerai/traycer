/**
 * Which host a reader of a chat's session gets it from: the chat's own host,
 * or the copy in Traycer cloud while that host is away or has dropped it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { useChatPeer } from "@/lib/chats/chat-peer-state";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
} from "@/lib/chats/test-support/chat-hosts";
import {
  evictFromList,
  openListedEpic,
} from "@/lib/chats/test-support/listed-epic";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  __setChatStreamClientFactoryForTests,
  disposeAllChatSessions,
  useChatSessionHandle,
  useChatSessionHandleForContainer,
} from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const EPIC_ID = "epic-1";
const HOST_ID = "host-of-the-chat";
const OWNER_ID = "owner-1";

const hosts = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    directory: HostDirectoryService | null;
    client: HostClient<HostRpcRegistry> | null;
  } => ({ entry: null, directory: null, client: null }),
);

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    hosts.directory === null ? null : { directory: hosts.directory },
  useHostClient: () => {
    if (hosts.client === null) throw new Error("expected the test client");
    return hosts.client;
  },
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" }),
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) => {
    if (hostId === POOL_HOST_ID) return poolEntry;
    return hostId === hosts.entry?.hostId ? hosts.entry : null;
  },
}));

vi.mock("@/lib/host/use-durable-stream-transport", () => {
  const open = () => {
    throw new Error("the test's stream client opens no transport");
  };
  return { useDurableStreamTransportFactory: () => open };
});

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => actual.createHostRpcTierPlan(poolEntry),
    };
  },
);

/** The server says nothing of any chat. */
const SILENT_WITNESS: RetainingChatServingWitness = {
  subscribe: () => () => undefined,
  retain: () => () => undefined,
  reopen: () => undefined,
  servingFor: () => null,
};

/** The chat's host as this app sees it. */
function chatHostIs(state: "running" | "away"): void {
  const running = state === "running";
  const entry = chatHostEntry("another computer", HOST_ID, running);
  hosts.entry = entry;
  hosts.directory = directoryOf(entry);
  publishChatHostLease(entry, running);
}

/** The open task, listed by `listHostId`, with one chat of the chat's host. */
function openTaskWith(chatId: string, listHostId: string): OpenEpicStoreHandle {
  const task = openListedEpic(EPIC_ID, listHostId);
  task.store.setState({
    chats: {
      allIds: [chatId],
      byId: {
        [chatId]: chatProjection(chatId, {
          hostId: HOST_ID,
          userId: OWNER_ID,
        }),
      },
    },
  });
  __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => task);
  return task;
}

function publish(task: OpenEpicStoreHandle, chatId: string): void {
  task.store.setState({
    chatRecordHeads: {
      [chatRecordKey(OWNER_ID, HOST_ID, chatId)]: {
        headSha256: "a".repeat(64),
        publishedAt: 1,
        throughRecordSeq: 1,
      },
    },
  });
}

function inTask(task: OpenEpicStoreHandle) {
  const queryClient = new QueryClient();
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <ChatServingWitnessContext value={SILENT_WITNESS}>
          <EpicSessionContext value={task}>{props.children}</EpicSessionContext>
        </ChatServingWitnessContext>
      </QueryClientProvider>
    );
  };
}

beforeEach(() => {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    findHostById: () => null,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  hosts.client = client;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: OWNER_ID,
      userName: OWNER_ID,
      email: `${OWNER_ID}@example.com`,
    },
  });
  __setChatStreamClientFactoryForTests(() => ({
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    draftBlobBridgeSupported: () => true,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  __setChatStreamClientFactoryForTests(null);
  __getOpenEpicRegistryForTests().disposeAll();
  hosts.entry = null;
  hosts.directory = null;
  hosts.client = null;
  useAuthStore.setState({ profile: null, status: "signed-out" });
});

describe("a reader that is no chat tile", () => {
  it.each([
    { host: "running", chat: "published", readsAt: HOST_ID },
    { host: "running", chat: "dropped", readsAt: POOL_HOST_ID },
    { host: "running", chat: "unpublished", readsAt: HOST_ID },
    { host: "away", chat: "published", readsAt: POOL_HOST_ID },
    { host: "away", chat: "dropped", readsAt: POOL_HOST_ID },
    { host: "away", chat: "unpublished", readsAt: HOST_ID },
  ] as const)(
    "reads the $chat chat of a host that is $host at $readsAt",
    async ({ host, chat, readsAt }) => {
      const chatId = `chat-reader-${host}-${chat}`;
      chatHostIs(host);
      const task = openTaskWith(chatId, HOST_ID);
      if (chat === "published") publish(task, chatId);
      if (chat === "dropped") evictFromList(task, chatId);

      const { result } = renderHook(
        () => useChatSessionHandle(chatId, HOST_ID, true),
        { wrapper: inTask(task) },
      );

      await waitFor(() => expect(result.current).not.toBeNull());
      expect(result.current?.servingHostId).toBe(readsAt);
    },
  );
});

it("stays with a chat's host that is away, though another host's list says the chat was dropped", async () => {
  const chatId = "chat-dropped-by-another-list";
  chatHostIs("away");
  const task = openTaskWith(chatId, "another-host");
  evictFromList(task, chatId);

  const { result } = renderHook(
    () => useChatSessionHandle(chatId, HOST_ID, true),
    { wrapper: inTask(task) },
  );

  await waitFor(() => expect(result.current).not.toBeNull());
  expect(result.current?.servingHostId).toBe(HOST_ID);
});

describe("a bot's own container", () => {
  it.each(["running", "away"] as const)(
    "reads a dropped chat from the chat's own host while that host is %s",
    async (host) => {
      const chatId = `chat-container-${host}`;
      chatHostIs(host);
      const task = openTaskWith(chatId, HOST_ID);
      evictFromList(task, chatId);

      const { result } = renderHook(
        () => useChatSessionHandleForContainer(EPIC_ID, chatId, HOST_ID, true),
        { wrapper: inTask(task) },
      );

      await waitFor(() => expect(result.current).not.toBeNull());
      expect(result.current?.servingHostId).toBe(HOST_ID);
    },
  );
});

describe("a chat its host's list says was dropped, opened from that host", () => {
  let answers = 0;

  /** The host answers its list: the chat is in it, its records dropped. */
  function hostListsChatDropped(
    task: OpenEpicStoreHandle,
    chatId: string,
  ): void {
    const row: ChatRecordSummaryV116 = {
      chatId,
      ownerUserId: OWNER_ID,
      originHostId: HOST_ID,
      title: chatId,
      isTitleEditedByUser: false,
      parentChatId: null,
      parentKind: "none",
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: true,
      publicId: null,
      pendingMove: false,
      ownerEpoch: 0,
    };
    answers += 1;
    act(() => {
      task.store.getState().applyChatRecordSnapshot({
        revision: null,
        supported: null,
        answerSequence: answers,
        rows: [row],
        issuedAtSeq: null,
        refsIssuedAtSeq: null,
        evictionRequestedAt: null,
        publicIdStated: true,
        askedForViewer: OWNER_ID,
        kept: [],
        ended: [],
      });
    });
  }

  /** The chat listed as dropped, then open from its host with its content. */
  async function openDroppedChat(chatId: string) {
    chatHostIs("running");
    const task = openTaskWith(chatId, HOST_ID);
    hostListsChatDropped(task, chatId);
    const wrapper = inTask(task);
    const chat: ChatServingKey = { hostId: HOST_ID, epicId: EPIC_ID, chatId };
    const peer = renderHook(() => useChatPeer(chat).state, { wrapper });
    expect(peer.result.current).toBe("dropped");

    const opened = renderHook(
      () => useChatSessionHandleForContainer(EPIC_ID, chatId, HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => expect(opened.result.current).not.toBeNull());
    const session = opened.result.current;
    if (session === null) throw new Error("expected the chat's session");
    expect(peer.result.current).toBe("dropped");
    act(() => {
      session.store.setState((state) => ({
        connectionStatus: "open",
        snapshotLoaded: true,
        transcriptBaselineEpoch: state.connectionEpoch,
      }));
    });
    return { task, peer, close: opened.unmount };
  }

  it("is not dropped by the list read before that open, also once it is closed", async () => {
    const { peer, close } = await openDroppedChat("chat-older-list");
    expect(peer.result.current).toBe("ready");

    close();
    act(() => disposeAllChatSessions());
    expect(peer.result.current).toBe("ready");
  });

  it("is dropped again by the next list read after it is closed, though that list repeats the last one", async () => {
    const chatId = "chat-closed-before-list";
    const { task, peer, close } = await openDroppedChat(chatId);
    const listed = task.store.getState().evictedChatIds;
    close();
    act(() => disposeAllChatSessions());

    hostListsChatDropped(task, chatId);

    expect(task.store.getState().evictedChatIds).toBe(listed);
    expect(peer.result.current).toBe("dropped");
  });

  it("is not dropped by a list read while it is still open", async () => {
    const chatId = "chat-open-at-list";
    const { task, peer } = await openDroppedChat(chatId);

    hostListsChatDropped(task, chatId);

    expect(peer.result.current).toBe("ready");
  });
});
