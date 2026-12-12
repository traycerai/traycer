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
];

const TASK_PANE = { chats: TASK_CHATS, taskPane: true };

function chatTile(id: string): EpicCanvasTileRef {
  return { id, instanceId: id, type: "chat", name: "Chat", hostId: "host-a" };
}

function renderIcon(
  tab: EpicCanvasTileRef,
  options: {
    readonly chats: ReadonlyArray<ChatProjection>;
    readonly taskPane: boolean;
  },
): HTMLElement {
  warmEpic(EPIC_ID, options.chats);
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
      taskPane={options.taskPane}
      epicId={EPIC_ID}
      tab={tab}
      titleGenerationPending={false}
      browserPresentation={null}
    />,
    { wrapper: Session },
  );
  return container;
}

function publishedCopy(ownerUserId: string): EpicCanvasTileRef {
  return makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: "thread-x",
    ownerUserId,
    ownerHostId: "host-a",
    name: "A thread",
    hostId: "host-a",
  });
}

describe("TabItemIcon in a task pane", () => {
  it("draws the thread mark, never its bot's mascot, for a collaborator's published tab that shares the id of the viewer's own thread", () => {
    // Not the viewer's row, so its stated kind does not decide. The viewer's
    // row under the same id names a bot it is a thread of: the strip drew the
    // thread mark for it, never that bot's mascot.
    const icon = renderIcon(publishedCopy("collaborator"), TASK_PANE);
    expect(
      icon.querySelector('[data-testid="thread-tab-mark"]'),
    ).not.toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("draws the stated thread's mark for the viewer's own published thread", () => {
    const icon = renderIcon(publishedCopy(VIEWER_ID), TASK_PANE);
    expect(
      icon.querySelector('[data-testid="thread-tab-mark"]'),
    ).not.toBeNull();
  });

  it("draws a stated bot's own mascot for its live tab", () => {
    const icon = renderIcon(
      {
        id: "bot-x",
        instanceId: "bot-x",
        type: "chat",
        name: "Bot",
        hostId: "host-a",
      },
      TASK_PANE,
    );
    expect(
      icon.querySelector('[data-testid="bot-mascot-bot-x"]'),
    ).not.toBeNull();
  });
});

const AGENT_CHATS: ReadonlyArray<ChatProjection> = [
  ...TASK_CHATS,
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

const AGENTS_IN_PANE = { chats: AGENT_CHATS, taskPane: true };
const AGENTS_IN_TILE = { chats: AGENT_CHATS, taskPane: false };

describe("TabItemIcon for an agent", () => {
  it.each(["agent-stated", "agent-child"])(
    "draws the worker mark, no mascot, for %s in the bots pane",
    (id) => {
      const icon = renderIcon(chatTile(id), AGENTS_IN_PANE);
      expect(icon.querySelector('[data-testid="worker-mark"]')).not.toBeNull();
      expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    },
  );

  it("draws the worker mark for the same agent in a tile", () => {
    const icon = renderIcon(chatTile("agent-stated"), AGENTS_IN_TILE);
    expect(icon.querySelector('[data-testid="worker-mark"]')).not.toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("dims an archived agent's worker mark", () => {
    const icon = renderIcon(chatTile("agent-archived"), AGENTS_IN_PANE);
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
    const icon = renderIcon(chatTile("agent-stated"), AGENTS_IN_PANE);
    expect(
      icon.querySelector(
        '[data-testid="chat-tab-spinner-activity-agent-stated"]',
      ),
    ).not.toBeNull();
    expect(icon.querySelector('[data-testid="worker-mark"]')).toBeNull();
  });
});
