import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { OpenChatQueuedPromptItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { OPENING_QUEUE_ITEM_ID_PREFIX } from "@/components/chat/chat-queue-utils";
import { useOpenQueueOnSend } from "@/components/chat/use-open-queue-on-send";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SAMPLE_QUEUE } from "@/components/sample-workspace/sample-workspace-scene";
import {
  chatDockKey,
  useChatDockOpenSection,
  useChatDockOpenStore,
  useChatQueueCollapsed,
} from "@/stores/chats/chat-dock-open-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";

const EPIC_ID = "epic-open-on-send";
const CHAT_ID = "chat-open-on-send";
const HOST_ID = "host-open-on-send";
const CHAT_KEY = chatDockKey(EPIC_ID, CHAT_ID);

function queued(queueItemId: string): OpenChatQueuedPromptItem {
  const template = SAMPLE_QUEUE.items.find((item) => item.kind === "prompt");
  if (template?.kind !== "prompt") {
    throw new Error("the sample queue has no prompt row");
  }
  return { ...template, queueItemId, messageId: `${queueItemId}-message` };
}

const HELD = queued("held-by-host");
const SENT = queued(optimisticQueuedItemId("send-1"));
const SENT_NEXT = queued(optimisticQueuedItemId("send-2"));

function renderDock(
  folded: boolean,
  first: ReadonlyArray<OpenChatQueuedPromptItem>,
) {
  return renderHook(
    ({ items }) => {
      useOpenQueueOnSend({ epicId: EPIC_ID, chatId: CHAT_ID, items, folded });
      return {
        open: useChatDockOpenSection(CHAT_KEY),
        collapsed: useChatQueueCollapsed(HOST_ID, EPIC_ID, CHAT_ID),
      };
    },
    {
      initialProps: { items: first },
      wrapper: (props: { readonly children: ReactNode }) => (
        <TabHostContext value={HOST_ID}>{props.children}</TabHostContext>
      ),
    },
  );
}

beforeEach(() => {
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
});

describe("useOpenQueueOnSend", () => {
  it("opens the chip's list for a sent message, in place of another open list", () => {
    useChatDockOpenStore.getState().openSection(CHAT_KEY, "filesChanged");
    const { result, rerender } = renderDock(true, [HELD]);
    expect(result.current.open).toBe("filesChanged");

    rerender({ items: [HELD, SENT] });

    expect(result.current.open).toBe("queue");
  });

  it("opens for a follow-up queued before a new task's chat exists", () => {
    const { result, rerender } = renderDock(true, []);

    rerender({ items: [queued(`${OPENING_QUEUE_ITEM_ID_PREFIX}follow-up`)] });

    expect(result.current.open).toBe("queue");
  });

  it("stays closed once closed, until the next message is sent", () => {
    const { result, rerender } = renderDock(true, []);
    rerender({ items: [SENT] });
    useChatDockOpenStore.getState().closeSection(CHAT_KEY);

    // The host takes the message over, and the row gets the host's own id.
    rerender({ items: [HELD] });
    expect(result.current.open).toBeNull();

    rerender({ items: [HELD, SENT_NEXT] });
    expect(result.current.open).toBe("queue");
  });

  it("leaves the list closed for rows this window did not send or that were there at mount", () => {
    const { result, rerender } = renderDock(true, [SENT]);
    expect(result.current.open).toBeNull();

    rerender({ items: [SENT, HELD] });

    expect(result.current.open).toBeNull();
  });

  it("unfolds the full row, and opens no chip's list", () => {
    useChatDockOpenStore
      .getState()
      .setQueueCollapsed(HOST_ID, EPIC_ID, CHAT_ID, true);
    const { result, rerender } = renderDock(false, [HELD]);
    expect(result.current.collapsed).toBe(true);

    rerender({ items: [HELD, SENT] });

    expect(result.current).toEqual({ open: null, collapsed: false });
  });
});
