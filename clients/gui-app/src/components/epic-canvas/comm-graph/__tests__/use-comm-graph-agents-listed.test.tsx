/**
 * What `useCommGraphAgents` reads off the host's chat list: the harness each
 * row names, and the model the chat's own host answers for the viewer's own
 * chats. Rows are ingested through the real open-epic store; the host answers
 * through a real `HostClient` over a mock messenger.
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
const HOST_ID = mockLocalHostEntry.hostId;
const VIEWER = "viewer-1";
const TEAMMATE = "teammate-1";
const BATCH = "epic.getChatRunSettingsBatch";
const SERVED_VERSION = { major: 1, minor: 0 };

function settingsOf(model: string): ChatRunSettings {
  return {
    ultracode: false,
    harnessId: "claude",
    model,
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

function listedRow(
  chatId: string,
  harness: string | null,
  ownerUserId: string,
): ChatRecordSummaryV17 {
  return {
    ...chatListRow(chatId, chatId, 1),
    ownerUserId,
    originHostId: HOST_ID,
    runSettingsSummary: harness,
    origin: ownerUserId === VIEWER ? "own" : "foreign",
  };
}

interface HostFixture {
  /** The chat ids of each batch request the host received, in order. */
  readonly asked: ReadonlyArray<ReadonlyArray<string>>;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/**
 * A host that answers `answer(chatId)` for every chat a batch asks about, or
 * whatever `reply` returns when the suite gives one.
 */
function installHost(
  reply: (chatIds: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>,
  answer: (chatId: string) => ChatRunSettings | null,
): HostFixture {
  const queryClient = createAppQueryClient();
  const asked: string[][] = [];
  let requestCount = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestCount += 1;
        return `req-${String(requestCount)}`;
      },
      handlers: {
        [BATCH]: async (params) => {
          asked.push([...params.chatIds]);
          const answered = await reply(params.chatIds);
          return {
            entries: answered.map((chatId) => ({
              chatId,
              settings: answer(chatId),
            })),
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  bindingMock.current = { hostClient: spine };
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session is not mounted");
  return {
    asked,
    wrapper: (props) => (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
      </QueryClientProvider>
    ),
  };
}

const everyChat = (chatIds: ReadonlyArray<string>) => Promise.resolve(chatIds);

let session: OpenedStoreForTest;

async function listRows(rows: ReadonlyArray<ChatRecordSummaryV17>) {
  act(() => {
    session.store.getState().applyChatRecords(rows, null);
  });
  await session.flush();
}

beforeEach(() => {
  // The store's projector reads the signed-in user off `profile`; the
  // model read keys its cache by `contextMetadata`.
  useAuthStore.setState({
    profile: { userId: VIEWER, userName: VIEWER, email: "viewer@x.test" },
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  session = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, VIEWER);
  recordNegotiatedHostManifest(HOST_ID, { [BATCH]: SERVED_VERSION });
});

afterEach(() => {
  cleanup();
  bindingMock.current = null;
  resetNegotiatedManifests();
  __getOpenEpicRegistryForTests().disposeAll();
  session.dispose();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function nodeOf(nodes: ReadonlyArray<CommGraphAgentNode>, id: string) {
  return nodes.find((node) => node.id === id);
}

describe("useCommGraphAgents on the host's chat list", () => {
  it("gives a node the harness its row names, and moves it when a later row names another", async () => {
    const host = installHost(everyChat, () => null);
    await listRows([listedRow("chat-1", "claude", VIEWER)]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });
    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("claude");
    });

    act(() => {
      session.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: EPIC_ID,
        record: {
          ...streamedChatRecord("chat-1", VIEWER, "chat-1"),
          originHostId: HOST_ID,
          runSettingsSummary: "codex",
          revision: 2,
        },
      });
    });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-1")?.harnessId).toBe("codex");
    });
  });

  it("gives a node no harness for an id this build does not know", async () => {
    const host = installHost(everyChat, () => null);
    await listRows([
      listedRow("chat-known", "claude", VIEWER),
      listedRow("chat-future", "future-harness", VIEWER),
    ]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-known")?.harnessId).toBe(
        "claude",
      );
    });
    expect(nodeOf(result.current.nodes, "chat-future")?.harnessId).toBeNull();
  });
});

describe("useCommGraphAgents model read", () => {
  it("takes the model the chat's host answers for the viewer's own chat, and asks the host nothing about a teammate's", async () => {
    const host = installHost(everyChat, () => settingsOf("claude-opus-4-5"));
    await listRows([
      listedRow("chat-own", "claude", VIEWER),
      listedRow("chat-teammate", "claude", TEAMMATE),
    ]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-own")?.model).toBe(
        "claude-opus-4-5",
      );
    });
    expect(nodeOf(result.current.nodes, "chat-teammate")).toBeUndefined();
    expect(host.asked).toEqual([["chat-own"]]);
  });

  it("leaves the model unknown for a chat the host answers no settings for, as for a teammate's chat on a team host", async () => {
    const host = installHost(everyChat, (chatId) =>
      chatId === "chat-served" ? settingsOf("claude-opus-4-5") : null,
    );
    await listRows([
      listedRow("chat-served", "claude", VIEWER),
      listedRow("chat-refused", "claude", VIEWER),
    ]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });

    // One batch carries both, so the refused chat is answered once the served
    // one has its model.
    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-served")?.model).toBe(
        "claude-opus-4-5",
      );
    });
    expect(host.asked).toEqual([["chat-refused", "chat-served"]]);
    expect(nodeOf(result.current.nodes, "chat-refused")?.model).toBeNull();
  });

  it("sends no request to a host whose manifest lacks the batch method", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.getChatRunSettings": SERVED_VERSION,
    });
    const host = installHost(everyChat, () => settingsOf("claude-opus-4-5"));
    await listRows([listedRow("chat-own", "codex", VIEWER)]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });

    // The harness still arrives from the row, so the node is drawn in full
    // before the absent read is judged.
    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-own")?.harnessId).toBe("codex");
    });
    expect(nodeOf(result.current.nodes, "chat-own")?.model).toBeNull();
    expect(host.asked).toEqual([]);
  });

  it("leaves the model unknown while the read is in flight and takes it once answered", async () => {
    let answerNow: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answerNow = resolve;
    });
    const host = installHost(
      (chatIds) => answered.then(() => chatIds),
      () => settingsOf("claude-opus-4-5"),
    );
    await listRows([listedRow("chat-own", "claude", VIEWER)]);
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });
    await waitFor(() => {
      expect(host.asked).toHaveLength(1);
    });
    expect(nodeOf(result.current.nodes, "chat-own")?.model).toBeNull();

    answerNow();

    await waitFor(() => {
      expect(nodeOf(result.current.nodes, "chat-own")?.model).toBe(
        "claude-opus-4-5",
      );
    });
  });

  it("asks a host that holds more than the cap in several requests and reads every chat's model", async () => {
    const count = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1;
    const ids = Array.from(
      { length: count },
      (_unused, index) => `chat-${String(index).padStart(3, "0")}`,
    );
    const host = installHost(everyChat, () => settingsOf("claude-opus-4-5"));
    await listRows(ids.map((id) => listedRow(id, "claude", VIEWER)));
    const { result } = renderHook(() => useCommGraphAgents(), {
      wrapper: host.wrapper,
    });

    await waitFor(() => {
      expect(
        result.current.nodes.filter((node) => node.model === "claude-opus-4-5"),
      ).toHaveLength(count);
    });
    expect(
      host.asked
        .map((chatIds) => chatIds.length)
        .toSorted((left, right) => left - right),
    ).toEqual([1, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS]);
  });
});
