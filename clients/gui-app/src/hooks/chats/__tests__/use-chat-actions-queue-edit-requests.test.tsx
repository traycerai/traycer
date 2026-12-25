import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { queuedMessage } from "@/lib/factory-dashboard/__tests__/queued-message-fixture";
import {
  REMOVED_REQUEST_SETTLE_MS,
  watchRemovedRequests,
} from "@/lib/factory-dashboard/drafted-requests";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposeAllChatSessions();
  vi.useRealTimers();
});

it.each([
  { outcome: "sent", actionId: "action-1", taken: [["request-1", "queue"]] },
  { outcome: "refused here", actionId: null, taken: [] },
])(
  "a queued message saved without one of its dashboard requests, $outcome, takes $taken from the queue",
  ({ actionId, taken }) => {
    const chat = holdChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      connectionStatus: "open",
      pendingApprovals: [],
    });
    const item = queuedMessage(contentWithRequests(["request-1", "request-2"]));
    chat.store.setState((state) => ({
      queue: { ...state.queue, items: [item] },
      submitQueueEdit: () => actionId,
    }));
    const removed = vi.fn(() => Promise.resolve("settled" as const));
    const stop = watchRemovedRequests("epic-1", removed);
    const { result } = renderHook(() => useChatActions(chat));
    const content = sendable(contentWithRequests(["request-2"]));

    result.current.submitQueueEdit({
      queueItemId: item.queueItemId,
      editSessionId: "edit-1",
      content,
      restore: { content, browserAnnotations: [] },
      settings: item.settings,
      intent: "save",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-1",
    });

    vi.advanceTimersByTime(REMOVED_REQUEST_SETTLE_MS);
    expect(removed.mock.calls).toEqual(taken);
    stop();
  },
);
