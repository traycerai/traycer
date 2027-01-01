/**
 * A task with an empty canvas reads ahead the chat it will most likely land
 * on, from its chat list alone, and lets it go once the canvas has its answer.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import { likelyLandingChat } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  CHAT_A,
  pane,
  SPEC_A,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const prewarm = vi.hoisted(() => ({
  visible: true,
  /** How many leases hold each `host/chat` session now. */
  held: new Map<string, number>(),
}));

vi.mock("@/components/epic-tabs/pane-visibility-context", () => ({
  usePaneVisible: () => prewarm.visible,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const React = await import("react");
  return {
    ...(await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >()),
    useChatPrewarmSessionHandle: (
      _epicId: string,
      chatId: string,
      hostId: string,
      enabled: boolean,
    ) => {
      React.useEffect(() => {
        if (!enabled) return;
        const key = `${hostId}/${chatId}`;
        prewarm.held.set(key, (prewarm.held.get(key) ?? 0) + 1);
        return () => {
          const left = (prewarm.held.get(key) ?? 1) - 1;
          if (left === 0) prewarm.held.delete(key);
          else prewarm.held.set(key, left);
        };
      }, [chatId, enabled, hostId]);
    },
  };
});

const EPIC_ID = "epic-landing";
const TAB_ID = "tab-landing";
const HOST = "host-a";
const OLDER = "chat-older";
const NEWER = "chat-newer";

function chatTile(chatId: string): EpicCanvasTileRef {
  return {
    ...CHAT_A,
    id: chatId,
    instanceId: `inst-${chatId}`,
    hostId: HOST,
  };
}

function task() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the task's session");
  return handle;
}

function holdTask(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  handleHostIds.set(task(), HOST);
}

function answerChatList(): void {
  act(() => {
    task().store.setState({ chatRecordListAuthoritative: true });
  });
}

/** One pane of `tiles`, the first of them on screen. */
function placeTiles(tiles: ReadonlyArray<EpicCanvasTileRef>): void {
  act(() => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [TAB_ID]: {
          root: pane(
            "p1",
            tiles.map((tile) => tile.instanceId),
          ),
          activePaneId: "p1",
          tilesByInstanceId: Object.fromEntries(
            tiles.map((tile) => [tile.instanceId, tile]),
          ),
          sizesByGroupId: {},
        },
      },
    });
  });
}

function prewarmTree(snapshotLoaded: boolean) {
  return (
    <EpicSessionContext value={task()}>
      <ChatStreamPrewarm
        epicId={EPIC_ID}
        tabId={TAB_ID}
        snapshotLoaded={snapshotLoaded}
      />
    </EpicSessionContext>
  );
}

const held = (): ReadonlyArray<readonly [string, number]> => [...prewarm.held];

const initialCanvas = useEpicCanvasStore.getState();

const twoChats = [
  chatProjection(OLDER, { hostId: HOST, updatedAt: 1 }),
  chatProjection(NEWER, { hostId: HOST, updatedAt: 2 }),
];

beforeEach(() => {
  prewarm.visible = true;
  prewarm.held = new Map();
  holdTask(twoChats);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  coolAllEpics();
  useEpicCanvasStore.setState(initialCanvas, true);
  // The remembered focus is persisted under the task's id.
  window.localStorage.clear();
});

describe("the chat read ahead for an empty canvas", () => {
  it("is taken as soon as the chat list answers, before the snapshot", () => {
    render(prewarmTree(false));
    expect(held()).toEqual([]);

    answerChatList();

    expect(held()).toEqual([[`${HOST}/${NEWER}`, 1]]);
  });

  it("is taken too in a task whose snapshot was there first", () => {
    render(prewarmTree(true));
    expect(held()).toEqual([]);

    answerChatList();

    expect(held()).toEqual([[`${HOST}/${NEWER}`, 1]]);
  });

  it("is taken and kept with the empty pane that stands in for a layout", () => {
    act(() => {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [TAB_ID]: {
            root: { ...pane("p1", []), seededOpener: true },
            activePaneId: "p1",
            tilesByInstanceId: {},
            sizesByGroupId: {},
          },
        },
      });
    });
    render(prewarmTree(true));

    answerChatList();

    expect(held()).toEqual([[`${HOST}/${NEWER}`, 1]]);
  });

  it("is not taken for a canvas the person has emptied since", () => {
    placeTiles([SPEC_A]);
    const view = render(prewarmTree(false));
    answerChatList();
    view.rerender(prewarmTree(true));

    act(() => {
      useEpicCanvasStore.setState({ canvasByTabId: {} });
    });

    expect(held()).toEqual([]);
  });

  it("waits for its pane to be on screen", () => {
    prewarm.visible = false;
    const view = render(prewarmTree(false));
    answerChatList();
    expect(held()).toEqual([]);

    prewarm.visible = true;
    view.rerender(prewarmTree(false));

    expect(held()).toEqual([[`${HOST}/${NEWER}`, 1]]);
  });

  it("is not taken for a canvas that already has tiles", () => {
    // The likely chat sits behind another tile, so no tile's prewarm reads it.
    placeTiles([SPEC_A, chatTile(NEWER)]);
    render(prewarmTree(false));

    answerChatList();

    expect(held()).toEqual([]);
  });

  it("is let go at once when the canvas lands on something else", () => {
    render(prewarmTree(false));
    answerChatList();

    placeTiles([SPEC_A]);

    expect(held()).toEqual([]);
  });

  it("is held for 5 s after the chat's own tile is placed, then let go", () => {
    render(prewarmTree(false));
    answerChatList();

    // Behind another tile, so the only lease counted is the early one.
    placeTiles([SPEC_A, chatTile(NEWER)]);
    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    expect(held()).toEqual([[`${HOST}/${NEWER}`, 1]]);
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(held()).toEqual([]);
  });
});

describe("the likely landing chat", () => {
  const likely = () => likelyLandingChat(task().store.getState(), HOST);

  it("is unknown until the chat list has answered", () => {
    expect(likely()).toBeNull();
  });

  it("is the most recently active chat, unless one is remembered", () => {
    answerChatList();
    expect(likely()).toEqual({ id: NEWER, hostId: HOST });

    act(() => {
      task().store.getState().setLastFocusedArtifactId(OLDER);
    });

    expect(likely()).toEqual({ id: OLDER, hostId: HOST });
  });

  it("leaves out threads and a bot's agents, however recent", () => {
    act(() => {
      const chats = [
        ...twoChats,
        chatProjection("chat-thread", {
          hostId: HOST,
          updatedAt: 3,
          threadOf: NEWER,
        }),
        chatProjection("chat-agent", {
          hostId: HOST,
          updatedAt: 4,
          parentId: NEWER,
        }),
      ];
      task().store.setState({
        chats: {
          allIds: chats.map((chat) => chat.id),
          byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
        },
      });
    });
    answerChatList();

    expect(likely()).toEqual({ id: NEWER, hostId: HOST });
  });
});
