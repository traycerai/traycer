import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDashboardChangesHost,
  type DashboardChangesHost,
} from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { DASHBOARD_EPIC_ID } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  useCancelRemovedRequests,
  useDraftedRequests,
} from "@/hooks/factory-dashboard/use-drafted-requests";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import {
  draftedRequests,
  EMPTIED_DRAFT_SETTLE_MS,
  REMOVED_REQUEST_RETRY_MS,
  REMOVED_REQUEST_SETTLE_MS,
  removeDraftedRequest,
  takeRequestsFromQueue,
  watchRemovedRequests,
  type RequestTakenFrom,
} from "@/lib/factory-dashboard/drafted-requests";
import { queuedMessage } from "@/lib/factory-dashboard/__tests__/queued-message-fixture";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

const CHAT = { epicId: DASHBOARD_EPIC_ID, chatId: "agent-canvas" };
const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const drafted = contentWithRequests(["request-1"]);

/** What the message box records as the person types, deletes or undoes. */
function type(content: JsonContent): void {
  act(() => {
    useComposerDraftStore.getState().setSnapshot(CHAT, content, null);
  });
}

/** What sending, or anything else from outside the message box, does. */
function emptyDraft(): void {
  act(() => {
    useComposerDraftStore.getState().clearDraft(CHAT);
  });
}

/**
 * The agent's chat is open, and this message waits in its queue until the
 * answer is called: then the agent has it.
 */
function queueMessage(content: JsonContent): () => void {
  const chat = holdChatSession({
    ...CHAT,
    connectionStatus: "open",
    pendingApprovals: [],
  });
  chat.store.setState((state) => ({
    queue: { ...state.queue, items: [queuedMessage(content)] },
  }));
  return () =>
    chat.store.setState((state) => ({ queue: { ...state.queue, items: [] } }));
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useComposerDraftStore.setState({ drafts: {} });
  useNewConversationModalStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  vi.useRealTimers();
});

describe("requests waiting in drafts", () => {
  it("finds one in a chat's draft and one in a new bot's, of this task", () => {
    type(drafted);
    useComposerDraftStore
      .getState()
      .setSnapshot(
        { epicId: "another-task", chatId: "agent-canvas" },
        contentWithRequests(["request-elsewhere"]),
        null,
      );
    useNewConversationModalStore
      .getState()
      .setContent(DASHBOARD_EPIC_ID, contentWithRequests(["request-2"]));

    expect(draftedRequests(DASHBOARD_EPIC_ID)).toEqual([
      { requestId: "request-1", chatId: "agent-canvas" },
      { requestId: "request-2", chatId: null },
    ]);
  });

  it("tells the screen as soon as a request enters or leaves a draft", () => {
    const { result } = renderHook(() => useDraftedRequests(DASHBOARD_EPIC_ID));
    expect([...result.current]).toEqual([]);

    type(drafted);
    expect([...result.current.values()]).toEqual([
      { requestId: "request-1", chatId: "agent-canvas" },
    ]);

    type(TYPED);
    expect([...result.current]).toEqual([]);
  });

  it("takes a discarded request out of whichever draft holds it", () => {
    type(drafted);
    useNewConversationModalStore
      .getState()
      .setContent(DASHBOARD_EPIC_ID, contentWithRequests(["request-2"]));

    for (const held of draftedRequests(DASHBOARD_EPIC_ID))
      removeDraftedRequest(DASHBOARD_EPIC_ID, held, "Show tickets");

    expect(draftedRequests(DASHBOARD_EPIC_ID)).toEqual([]);
  });
});

describe("noticing a request the person removed", () => {
  const removed = vi.fn((_requestId: string, _from: RequestTakenFrom) =>
    Promise.resolve("settled" as const),
  );
  let stop: () => void = () => undefined;

  beforeEach(() => {
    removed.mockClear();
    type(drafted);
    stop = watchRemovedRequests(DASHBOARD_EPIC_ID, removed);
  });

  afterEach(() => stop());

  it("tells of one deleted by typing after it stayed out, not before", async () => {
    type(TYPED);

    await wait(REMOVED_REQUEST_SETTLE_MS - 1);
    expect(removed).not.toHaveBeenCalled();
    await wait(1);
    expect(removed.mock.calls).toEqual([["request-1", "draft"]]);
  });

  it("says nothing of one put back in time", async () => {
    type(TYPED);
    await wait(REMOVED_REQUEST_SETTLE_MS - 1);
    type(drafted);

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    expect(removed).not.toHaveBeenCalled();
  });

  it("gives a draft emptied from outside, as by a send, much longer", async () => {
    emptyDraft();

    await wait(EMPTIED_DRAFT_SETTLE_MS - 1);
    expect(removed).not.toHaveBeenCalled();
    await wait(1);
    expect(removed.mock.calls).toEqual([["request-1", "emptiedDraft"]]);
  });

  it("says nothing once it has stopped watching", async () => {
    type(TYPED);
    stop();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    expect(removed).not.toHaveBeenCalled();
  });
});

describe("cancelling a removed request", () => {
  let host: DashboardChangesHost;
  let requestId: string;

  async function request(): Promise<void> {
    const create = host.handlers["host.factory.dashboard.request"];
    if (create === undefined) throw new Error("no request handler");
    await create({
      action: "create",
      epicId: DASHBOARD_EPIC_ID,
      operationId: crypto.randomUUID(),
      about: { kind: "tab", tabId: "usage" },
      note: "Show tickets",
      agentId: CHAT.chatId,
    });
  }

  beforeEach(async () => {
    negotiateDashboardHost(DASHBOARD_METHODS);
    host = createDashboardChangesHost({ tabs: BUILT_IN_TABS, overrides: {} });
    await request();
    requestId = "request-1";
    type(drafted);
  });

  function withQueries() {
    const queryClient = new QueryClient();
    return (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  }

  function watch(): { readonly unmount: () => void } {
    return renderHook(
      () =>
        useCancelRemovedRequests({
          client: host.client,
          epicId: DASHBOARD_EPIC_ID,
        }),
      { wrapper: withQueries() },
    );
  }

  it("cancels a request whose draft is removed", async () => {
    watch();
    type(TYPED);

    await wait(REMOVED_REQUEST_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("cancelled");
  });

  it("keeps one put back in the draft while the host is asked", async () => {
    const asked = Promise.withResolvers<void>();
    const get = vi.fn(async () => {
      await asked.promise;
      return host.dashboard();
    });
    host = createDashboardChangesHost({
      tabs: BUILT_IN_TABS,
      overrides: { "host.factory.dashboard.get": get },
    });
    await request();
    watch();
    type(TYPED);
    await wait(REMOVED_REQUEST_SETTLE_MS);
    expect(get).toHaveBeenCalledOnce();

    type(drafted);
    asked.resolve();

    await wait(100);
    expect(host.request(requestId).state).toBe("draft");
  });

  it("keeps one the host says was sent when its draft empties", async () => {
    watch();
    host.send(requestId);
    emptyDraft();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("sent");
    expect(host.writes()).toEqual(["create"]);
  });

  it("cancels a sent one the person took back to the draft and deleted there", async () => {
    watch();
    host.send(requestId);
    type(TYPED);

    await wait(REMOVED_REQUEST_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("cancelled");
  });

  it("keeps one deleted from the edit of a message that still waits in the queue", async () => {
    watch();
    host.send(requestId);
    queueMessage(drafted);
    type(TYPED);

    await wait(REMOVED_REQUEST_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("sent");
  });

  it("keeps one its queue still holds after the host refused the edit without it", async () => {
    watch();
    host.send(requestId);
    emptyDraft();
    queueMessage(drafted);
    takeRequestsFromQueue(DASHBOARD_EPIC_ID, drafted, TYPED);

    await wait(REMOVED_REQUEST_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("sent");
  });

  describe("in a queued message with two", () => {
    const both = contentWithRequests(["request-1", "request-2"]);

    beforeEach(async () => {
      await request();
      for (const id of ["request-1", "request-2"]) host.send(id);
      emptyDraft();
      watch();
    });

    it.each([
      { act: "cancelled", after: null, states: ["cancelled", "cancelled"] },
      {
        act: "saved without the first",
        after: contentWithRequests(["request-2"]),
        states: ["cancelled", "sent"],
      },
    ])("leaves them $states when it is $act", async ({ after, states }) => {
      const release = host.holdWrites();
      takeRequestsFromQueue(DASHBOARD_EPIC_ID, both, after);

      await wait(REMOVED_REQUEST_SETTLE_MS);
      await wait(100);
      release();
      await wait(100);
      expect(
        ["request-1", "request-2"].map((id) => host.request(id).state),
      ).toEqual(states);
    });

    it("keeps both when its words come back to the draft", async () => {
      takeRequestsFromQueue(DASHBOARD_EPIC_ID, both, null);
      type(both);

      await wait(EMPTIED_DRAFT_SETTLE_MS);
      expect(host.writes()).toEqual(["create", "create"]);
    });
  });

  describe("when the host fails", () => {
    const READ = "host.factory.dashboard.get";
    const WRITE = "host.factory.dashboard.request";

    /** Until the answer is called, the host fails what it is asked. */
    function failing(method: typeof READ | typeof WRITE): () => void {
      const failure = vi
        .spyOn(host.handlers, method)
        .mockRejectedValue(new Error("connection lost"));
      return () => failure.mockRestore();
    }

    /** The first try, with the reads that follow a failed one. */
    async function firstTry(settleMs: number): Promise<void> {
      await wait(settleMs);
      await wait(10_000);
    }

    it("keeps one sent since the last answer, when it can't be asked", async () => {
      renderHook(
        () => {
          useFactoryDashboardQuery({
            client: host.client,
            epicId: DASHBOARD_EPIC_ID,
            enabled: true,
          });
          useCancelRemovedRequests({
            client: host.client,
            epicId: DASHBOARD_EPIC_ID,
          });
        },
        { wrapper: withQueries() },
      );
      await wait(100);
      failing(READ);
      host.send(requestId);
      emptyDraft();

      await firstTry(EMPTIED_DRAFT_SETTLE_MS);
      expect(host.request(requestId).state).toBe("sent");
      expect(host.writes()).toEqual(["create"]);
    });

    it.each([
      { failed: "read", method: READ },
      { failed: "cancel", method: WRITE },
    ] as const)(
      "cancels it later after a failed $failed",
      async ({ method }) => {
        watch();
        const recover = failing(method);
        type(TYPED);
        await firstTry(REMOVED_REQUEST_SETTLE_MS);
        expect(host.request(requestId).state).toBe("draft");
        recover();

        await wait(REMOVED_REQUEST_RETRY_MS);
        expect(host.request(requestId).state).toBe("cancelled");
      },
    );

    it("tries a failed cancel once more, and no third time", async () => {
      watch();
      failing(WRITE);
      const cancel = host.handlers[WRITE];
      type(TYPED);
      await firstTry(REMOVED_REQUEST_SETTLE_MS);
      expect(cancel).toHaveBeenCalledTimes(1);
      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(cancel).toHaveBeenCalledTimes(2);

      await wait(3 * REMOVED_REQUEST_RETRY_MS);
      expect(cancel).toHaveBeenCalledTimes(2);
    });

    it("keeps trying while the host can't be asked", async () => {
      watch();
      const recover = failing(READ);
      type(TYPED);
      await firstTry(REMOVED_REQUEST_SETTLE_MS);
      await wait(3 * REMOVED_REQUEST_RETRY_MS);
      recover();

      await wait(REMOVED_REQUEST_RETRY_MS);
      await wait(10_000);
      expect(host.request(requestId).state).toBe("cancelled");
    });

    it("keeps one put back in the draft before the next try", async () => {
      watch();
      const recover = failing(WRITE);
      type(TYPED);
      await firstTry(REMOVED_REQUEST_SETTLE_MS);
      recover();
      type(drafted);

      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(host.request(requestId).state).toBe("draft");
    });

    it("keeps one the host says was sent by the next try", async () => {
      watch();
      const recover = failing(READ);
      emptyDraft();
      await firstTry(EMPTIED_DRAFT_SETTLE_MS);
      recover();
      host.send(requestId);

      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(host.request(requestId).state).toBe("sent");
    });

    it.each([
      {
        removal: "deleted from the edit of a queued message",
        remove: () => type(TYPED),
      },
      {
        removal: "in a queued message whose edit the host refused",
        remove: () => {
          emptyDraft();
          takeRequestsFromQueue(DASHBOARD_EPIC_ID, drafted, TYPED);
        },
      },
    ])("keeps one $removal, delivered by the next try", async ({ remove }) => {
      watch();
      host.send(requestId);
      const deliver = queueMessage(drafted);
      const recover = failing(READ);
      remove();
      await firstTry(REMOVED_REQUEST_SETTLE_MS);
      recover();
      deliver();

      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(host.request(requestId).state).toBe("sent");
    });

    it("tries no more for a removal the person made again since", async () => {
      const asked = Promise.withResolvers<never>();
      const read = vi
        .spyOn(host.handlers, READ)
        .mockReturnValueOnce(asked.promise);
      watch();
      host.send(requestId);
      type(TYPED);
      await wait(REMOVED_REQUEST_SETTLE_MS);
      expect(read).toHaveBeenCalledOnce();
      read.mockRejectedValue(new Error("connection lost"));

      type(drafted);
      const deliver = queueMessage(drafted);
      type(TYPED);
      await wait(REMOVED_REQUEST_SETTLE_MS);
      asked.reject(new Error("connection lost"));
      await wait(10_000);
      read.mockRestore();
      deliver();

      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(host.request(requestId).state).toBe("sent");
    });

    it("tries no more once the dashboard is gone", async () => {
      const { unmount } = watch();
      const recover = failing(READ);
      type(TYPED);
      await wait(REMOVED_REQUEST_SETTLE_MS);
      unmount();
      await wait(10_000);
      recover();

      await wait(REMOVED_REQUEST_RETRY_MS);
      expect(host.request(requestId).state).toBe("draft");
    });
  });

  it("cancels nothing once the dashboard is gone", async () => {
    const { unmount } = watch();
    type(TYPED);
    unmount();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    expect(host.request(requestId).state).toBe("draft");
  });
});
