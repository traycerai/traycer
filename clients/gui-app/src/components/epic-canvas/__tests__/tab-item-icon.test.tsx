import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * The canvas strip's chat tab icon over a real open task: the record-stated
 * mark, and for a tab it leaves alone the icon the strip drew before.
 */

const EPIC_ID = "epic-tab-item-icon";
const VIEWER_ID = "viewer";

afterEach(() => {
  cleanup();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
});

const TASK_CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection("bot-x", { chatKind: "bot", userId: VIEWER_ID }),
  chatProjection("thread-x", {
    chatKind: "thread",
    threadOf: "bot-x",
    userId: VIEWER_ID,
  }),
  chatProjection("bot-archived", {
    userId: VIEWER_ID,
    archivedAt: 9,
  }),
  chatProjection("agent-stated", {
    chatKind: "agent",
    parentId: "bot-x",
    userId: VIEWER_ID,
  }),
  chatProjection("agent-child", { parentId: "bot-x", userId: VIEWER_ID }),
  chatProjection("agent-archived", {
    chatKind: "agent",
    parentId: "bot-x",
    userId: VIEWER_ID,
    archivedAt: 9,
  }),
];

function chatTileOn(id: string, hostId: string): EpicCanvasTileRef {
  return { id, instanceId: id, type: "chat", name: "Chat", hostId };
}

function chatTile(id: string): EpicCanvasTileRef {
  return chatTileOn(id, "host-a");
}

function renderIcon(tab: EpicCanvasTileRef): HTMLElement {
  warmEpic(EPIC_ID, TASK_CHATS);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }
  const { container } = render(
    <TabItemIcon
      epicId={EPIC_ID}
      tab={tab}
      titleGenerationPending={false}
      browserPresentation={null}
    />,
    { wrapper: Session },
  );
  return container;
}

function publishedCopyOn(
  ownerUserId: string,
  ownerHostId: string,
): EpicCanvasTileRef {
  return makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: "thread-x",
    ownerUserId,
    ownerHostId,
    name: "A thread",
    hostId: "host-a",
  });
}

function publishedCopy(ownerUserId: string): EpicCanvasTileRef {
  return publishedCopyOn(ownerUserId, "host-a");
}

describe("TabItemIcon for a chat tab", () => {
  it("draws no mark for a collaborator's published tab that shares the id of the viewer's own thread", () => {
    // The row under that id is the viewer's, so it is another chat's record.
    const icon = renderIcon(publishedCopy("collaborator"));
    expect(icon.querySelector(".lucide-lock")).not.toBeNull();
    expect(icon.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(icon.querySelector('[data-testid="worker-mark"]')).toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("draws the stated thread's mark for the viewer's own published thread", () => {
    const icon = renderIcon(publishedCopy(VIEWER_ID));
    expect(icon.querySelector('[data-testid="thread-mark"]')).not.toBeNull();
  });

  it("draws the thread mark for the owner's published copy saved without its owner's host", () => {
    const icon = renderIcon(publishedCopyOn(VIEWER_ID, ""));
    expect(icon.querySelector('[data-testid="thread-mark"]')).not.toBeNull();
  });

  it("draws a bot's own mascot for a live tab whose host is the unknown-host placeholder", () => {
    const icon = renderIcon(chatTileOn("bot-x", UNKNOWN_HOST_PLACEHOLDER));
    expect(
      icon.querySelector('[data-testid="bot-mascot-bot-x"]'),
    ).not.toBeNull();
  });

  it("draws the thread mark, no mascot, for a live thread tab", () => {
    const icon = renderIcon(chatTile("thread-x"));
    expect(icon.querySelector('[data-testid="thread-mark"]')).not.toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("draws no mascot for a tab of the same chat id on another host than the record's", () => {
    const icon = renderIcon(chatTileOn("bot-x", "host-b"));
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(icon.querySelector(".lucide-message-square")).not.toBeNull();
  });

  it.each(["bot-x", "bot-archived"])(
    "draws %s's own mascot for its live tab",
    (id) => {
      const icon = renderIcon(chatTile(id));
      expect(
        icon.querySelector(`[data-testid="bot-mascot-${id}"]`),
      ).not.toBeNull();
    },
  );
});

describe("TabItemIcon for an agent", () => {
  it.each(["agent-stated", "agent-child"])(
    "draws the worker mark, no mascot, for %s",
    (id) => {
      const icon = renderIcon(chatTile(id));
      expect(icon.querySelector('[data-testid="worker-mark"]')).not.toBeNull();
      expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    },
  );

  it("dims an archived agent's worker mark", () => {
    const icon = renderIcon(chatTile("agent-archived"));
    expect(
      icon.querySelector(
        '[data-testid="archived-tab-icon"] [data-testid="worker-mark"]',
      ),
    ).not.toBeNull();
  });

  it("shows the working spinner in place of the worker mark while the agent runs", () => {
    __setAgentActivityStateForTests(
      { [EPIC_ID]: { working: ["agent-stated"], turn: ["agent-stated"] } },
      "local",
      "connected",
    );
    const icon = renderIcon(chatTile("agent-stated"));
    expect(
      icon.querySelector(
        '[data-testid="chat-tab-spinner-activity-agent-stated"]',
      ),
    ).not.toBeNull();
    expect(icon.querySelector('[data-testid="worker-mark"]')).toBeNull();
  });
});
