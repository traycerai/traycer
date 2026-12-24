import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { FactoryDashboardRequest } from "@traycer/protocol/host/factory-dashboard";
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
import { dashboardRequestBlocks } from "@/lib/factory-dashboard/dashboard-request-draft";
import {
  draftedRequests,
  EMPTIED_DRAFT_SETTLE_MS,
  REMOVED_REQUEST_SETTLE_MS,
  removeDraftedRequest,
  watchRemovedRequests,
} from "@/lib/factory-dashboard/drafted-requests";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

const CHAT = { epicId: DASHBOARD_EPIC_ID, chatId: "agent-canvas" };
const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

function draftOf(request: FactoryDashboardRequest): JsonContent {
  return {
    type: "doc",
    content: [
      ...dashboardRequestBlocks({
        epicId: DASHBOARD_EPIC_ID,
        request,
        label: "Usage dashboard",
      }),
    ],
  };
}

function requestNamed(requestId: string): FactoryDashboardRequest {
  return {
    requestId,
    about: { kind: "tab", tabId: "usage" },
    note: "Show tickets",
    agentId: CHAT.chatId,
    state: "draft",
    reason: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

const drafted = draftOf(requestNamed("request-1"));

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
  vi.useRealTimers();
});

describe("requests waiting in drafts", () => {
  it("finds one in a chat's draft and one in a new bot's, of this task", () => {
    type(drafted);
    useComposerDraftStore
      .getState()
      .setSnapshot(
        { epicId: "another-task", chatId: "agent-canvas" },
        draftOf(requestNamed("request-elsewhere")),
        null,
      );
    useNewConversationModalStore
      .getState()
      .setContent(DASHBOARD_EPIC_ID, draftOf(requestNamed("request-2")));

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
      .setContent(DASHBOARD_EPIC_ID, draftOf(requestNamed("request-2")));

    for (const held of draftedRequests(DASHBOARD_EPIC_ID))
      removeDraftedRequest(DASHBOARD_EPIC_ID, held, "Show tickets");

    expect(draftedRequests(DASHBOARD_EPIC_ID)).toEqual([]);
  });
});

describe("noticing a request the person removed", () => {
  const removed = vi.fn<(requestId: string) => void>();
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
    expect(removed.mock.calls).toEqual([["request-1"]]);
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
    expect(removed.mock.calls).toEqual([["request-1"]]);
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

  beforeEach(async () => {
    negotiateDashboardHost(DASHBOARD_METHODS);
    host = createDashboardChangesHost({ tabs: BUILT_IN_TABS, overrides: {} });
    const create = host.handlers["host.factory.dashboard.request"];
    if (create === undefined) throw new Error("no request handler");
    await create({
      action: "create",
      epicId: DASHBOARD_EPIC_ID,
      operationId: "operation-1",
      about: { kind: "tab", tabId: "usage" },
      note: "Show tickets",
      agentId: CHAT.chatId,
    });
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

  it("keeps one the host says was sent when its draft empties", async () => {
    watch();
    host.send(requestId);
    emptyDraft();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    await wait(100);
    expect(host.request(requestId).state).toBe("sent");
    expect(host.writes()).toEqual(["create"]);
  });

  it("cancels nothing once the dashboard is gone", async () => {
    const { unmount } = watch();
    type(TYPED);
    unmount();

    await wait(EMPTIED_DRAFT_SETTLE_MS);
    expect(host.request(requestId).state).toBe("draft");
  });
});
