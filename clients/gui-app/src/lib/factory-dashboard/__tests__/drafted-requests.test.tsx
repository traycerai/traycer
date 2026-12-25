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
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import {
  draftedRequests,
  EMPTIED_DRAFT_SETTLE_MS,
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

/** The agent's chat is open, and this message waits in its queue. */
function queueMessage(content: JsonContent): void {
  const chat = holdChatSession({
    ...CHAT,
    connectionStatus: "open",
    pendingApprovals: [],
  });
  chat.store.setState((state) => ({
    queue: { ...state.queue, items: [queuedMessage(content)] },
  }));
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
  const removed = vi.fn<(requestId: string, from: RequestTakenFrom) => void>();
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

  function watch(): { readonly unmount: () => void } {
    const queryClient = new QueryClient();
    return renderHook(
      () =>
        useCancelRemovedRequests({
          client: host.client,
          epicId: DASHBOARD_EPIC_ID,
        }),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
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

  it("cancels nothing once the dashboard is gone", async () => {
    const { unmount } = watch();
    type(TYPED);
    unmount();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    expect(host.request(requestId).state).toBe("draft");
  });
});
