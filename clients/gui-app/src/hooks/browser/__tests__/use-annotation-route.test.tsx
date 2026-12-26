import { useMemo, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { BrowserAnnotationTargetOption } from "@traycer-clients/shared/platform/browser-annotation";
import type { BrowserViewTileKey } from "@traycer-clients/shared/platform/browser-view";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SESSION_HOST_ID,
  warmSendToTask,
} from "@/components/task-bots/__tests__/send-to-task";
import { useBrowserAnnotationSession } from "@/hooks/browser/use-browser-annotation-session";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
} from "@/lib/task-bots/mascot-mark";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { showChatTabAs } from "@/lib/canvas/tile-open/__tests__/chat-tab-shown-as";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { createAnnotationBridge } from "./annotation-bridge-fixture";

/*
 * What the annotate layer is told about where a note can go: the route the
 * session pushes to the page through the browser bridge, read from a real open
 * task's chats.
 */

const EPIC_ID = "task-annotation-route";
const BROWSER_HOST_ID = SESSION_HOST_ID;
const OTHER_HOST_ID = "host-elsewhere";

const ALPHA_APPEARANCE: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#4a6fe3",
};

function tileKey(tileInstanceId: string): BrowserViewTileKey {
  return {
    viewTabId: "view-1",
    paneId: "pane-1",
    tileInstanceId,
    pageSessionId: "page-1",
  };
}

/**
 * A task with two bots on the browser's computer (the second recorded on none),
 * a thread under the first, workers, an archived bot, and a bot on another
 * computer with a thread of its own. Beta is listed before Alpha in the task's
 * records but was added after it.
 */
function openTask(): void {
  warmSendToTask(EPIC_ID, [
    chatProjection("bot-beta", {
      title: "Beta",
      chatKind: "bot",
      createdAt: 2,
      hostId: null,
    }),
    chatProjection("bot-alpha", {
      title: "Alpha",
      chatKind: "bot",
      createdAt: 1,
      hostId: BROWSER_HOST_ID,
      appearance: ALPHA_APPEARANCE,
    }),
    chatProjection("thread-alpha", {
      title: "Alpha thread",
      chatKind: "thread",
      parentId: "bot-alpha",
      threadOf: "bot-alpha",
      createdAt: 3,
      hostId: BROWSER_HOST_ID,
    }),
    chatProjection("worker-alpha", {
      title: "Alpha worker",
      chatKind: "agent",
      parentId: "bot-alpha",
      createdAt: 4,
      hostId: BROWSER_HOST_ID,
    }),
    chatProjection("worker-under-thread", {
      title: "Thread worker",
      chatKind: "agent",
      parentId: "thread-alpha",
      createdAt: 5,
      hostId: BROWSER_HOST_ID,
    }),
    chatProjection("bot-archived", {
      title: "Archived",
      chatKind: "bot",
      createdAt: 6,
      archivedAt: 100,
      hostId: BROWSER_HOST_ID,
    }),
    chatProjection("bot-elsewhere", {
      title: "Elsewhere",
      chatKind: "bot",
      createdAt: 7,
      hostId: OTHER_HOST_ID,
    }),
    chatProjection("thread-elsewhere", {
      title: "Elsewhere thread",
      chatKind: "thread",
      parentId: "bot-elsewhere",
      threadOf: "bot-elsewhere",
      createdAt: 8,
      hostId: OTHER_HOST_ID,
    }),
  ]);
}

function openedTask(): OpenEpicStoreHandle {
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (task === null) throw new Error(`${EPIC_ID} is not open`);
  return task;
}

function InOpenTask({ children }: { readonly children: ReactNode }) {
  return (
    <EpicSessionContext value={openedTask()}>{children}</EpicSessionContext>
  );
}

/** What the route is, as the page layer last heard it. */
interface PushedRoute {
  readonly targets: readonly BrowserAnnotationTargetOption[];
  readonly defaultChatId: string | null;
}

interface SessionProps {
  readonly tileInstanceId: string;
  readonly driverChatId: string | null;
}

/** Starts annotation on a ready browser tile, and gives its route as pushed. */
async function startAnnotation(
  initialProps: SessionProps,
  wrapper: ({ children }: { readonly children: ReactNode }) => ReactNode,
) {
  const bridge = createAnnotationBridge();
  const rendered = renderHook(
    (props: SessionProps) => {
      // The tile keeps its key until its instance changes.
      const key = useMemo(
        () => tileKey(props.tileInstanceId),
        [props.tileInstanceId],
      );
      return useBrowserAnnotationSession({
        browserView: bridge.browserView,
        tileKey: key,
        status: "ready",
        epicId: EPIC_ID,
        browserHostId: BROWSER_HOST_ID,
        driverChatId: props.driverChatId,
      });
    },
    { initialProps, wrapper },
  );
  act(() => {
    rendered.result.current.toggle();
  });
  await waitFor(() => {
    expect(bridge.setTargets).toHaveBeenCalled();
  });
  const pushedRoute = (): PushedRoute => {
    const push = bridge.setTargets.mock.lastCall?.[0];
    if (push === undefined) throw new Error("no route was pushed");
    return { targets: push.targets, defaultChatId: push.defaultChatId };
  };
  return { ...rendered, bridge, pushedRoute };
}

function lastFocus(chatId: string | null): void {
  useLastFocusedChatStore.setState({
    chatIdByEpicId: chatId === null ? {} : { [EPIC_ID]: chatId },
  });
}

function mascotOf(chatId: string, appearance: ChatAppearance | null) {
  return drawMascotMark(chatMascot(chatId, appearance), 16, MASCOT_AT_REST);
}

beforeEach(() => {
  openTask();
  lastFocus(null);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  lastFocus(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("the route pushed to the annotate layer", () => {
  it("lists the browser computer's bots in the panel's order, each with its threads and its mascot", async () => {
    const { pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      InOpenTask,
    );

    expect(pushedRoute().targets).toEqual([
      {
        kind: "bot",
        chatId: "bot-alpha",
        label: "Alpha",
        lastUsed: false,
        mascot: mascotOf("bot-alpha", ALPHA_APPEARANCE),
      },
      {
        kind: "thread",
        chatId: "thread-alpha",
        label: "Alpha thread",
        lastUsed: false,
      },
      {
        kind: "bot",
        chatId: "bot-beta",
        label: "Beta",
        lastUsed: false,
        mascot: mascotOf("bot-beta", null),
      },
    ]);
  });

  it("drops a bot while another owner's tab holds its address in the task", async () => {
    act(() => {
      openedTask().store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "bot-alpha": {
              ...state.chats.byId["bot-alpha"],
              userId: "owner-alpha",
            },
          },
        },
      }));
    });
    const { pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      InOpenTask,
    );
    const offered = () => pushedRoute().targets.map((target) => target.chatId);
    const canvas = useEpicCanvasStore.getState();
    let tabId = "";
    act(() => {
      tabId = canvas.openEpicTab(EPIC_ID, "Task");
    });
    expect(offered()).toContain("bot-alpha");

    act(() => {
      canvas.openBotsPaneTileInTab(tabId, {
        id: "bot-alpha",
        instanceId: "their-tab",
        type: "chat",
        name: "Another owner's",
        hostId: BROWSER_HOST_ID,
        ownerUserId: "someone-else",
      });
    });
    await waitFor(() => expect(offered()).toEqual(["bot-beta"]));

    act(() => {
      const [pane] = collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
      );
      canvas.closeCanvasTab(tabId, pane.id, "their-tab");
    });
    await waitFor(() => expect(offered()).toContain("bot-alpha"));
  });

  it("drops a bot while a tab that names nobody shows another owner's chat at its address", async () => {
    onTestFinished(() => {
      useAuthStore.setState(useAuthStore.getInitialState(), true);
    });
    act(() => {
      openedTask().store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "bot-alpha": {
              ...state.chats.byId["bot-alpha"],
              userId: "owner-alpha",
            },
          },
        },
      }));
    });
    const { pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      InOpenTask,
    );
    const offered = () => pushedRoute().targets.map((target) => target.chatId);
    const unnamed: EpicCanvasTileRef = {
      id: "bot-alpha",
      instanceId: "unnamed",
      type: "chat",
      name: "Another owner's",
      hostId: BROWSER_HOST_ID,
    };
    act(() => {
      const canvas = useEpicCanvasStore.getState();
      canvas.openBotsPaneTileInTab(
        canvas.openEpicTab(EPIC_ID, "Task"),
        unnamed,
      );
    });
    expect(offered()).toContain("bot-alpha");

    const shown = showChatTabAs(EPIC_ID, unnamed, "someone-else");
    await waitFor(() => expect(offered()).toEqual(["bot-beta"]));

    act(() => shown.unmount());
    await waitFor(() => expect(offered()).toContain("bot-alpha"));
  });

  it("flags the last-focused chat as used last, and follows it when the person uses another", async () => {
    lastFocus("thread-alpha");
    const { bridge, pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      InOpenTask,
    );
    const usedLast = () =>
      pushedRoute()
        .targets.filter((target) => target.lastUsed)
        .map((target) => target.chatId);
    expect(usedLast()).toEqual(["thread-alpha"]);

    act(() => {
      lastFocus("bot-beta");
    });

    await waitFor(() => {
      expect(bridge.setTargets).toHaveBeenCalledTimes(2);
    });
    expect(usedLast()).toEqual(["bot-beta"]);
  });

  describe("names as the default", () => {
    it.each([
      {
        name: "the chat driving the browser when it is a recipient",
        driverChatId: "bot-beta",
        lastFocused: "thread-alpha",
        expected: "bot-beta",
      },
      {
        name: "a driving thread over its bot",
        driverChatId: "thread-alpha",
        lastFocused: "bot-beta",
        expected: "thread-alpha",
      },
      {
        name: "the bot behind a driving worker",
        driverChatId: "worker-alpha",
        lastFocused: "bot-beta",
        expected: "bot-alpha",
      },
      {
        name: "the thread behind a worker driving under a thread",
        driverChatId: "worker-under-thread",
        lastFocused: "bot-beta",
        expected: "thread-alpha",
      },
      {
        name: "the recipient used last when nothing drives the browser",
        driverChatId: null,
        lastFocused: "thread-alpha",
        expected: "thread-alpha",
      },
      {
        name: "the first bot when nothing drives it and none was used",
        driverChatId: null,
        lastFocused: null,
        expected: "bot-alpha",
      },
    ])("$name", async ({ driverChatId, lastFocused, expected }) => {
      lastFocus(lastFocused);

      const { pushedRoute } = await startAnnotation(
        { tileInstanceId: "tile-1", driverChatId },
        InOpenTask,
      );

      expect(pushedRoute().defaultChatId).toBe(expected);
    });
  });

  describe("when the driver stops driving", () => {
    it("keeps naming it for the same tile", async () => {
      lastFocus("thread-alpha");
      const { rerender, pushedRoute } = await startAnnotation(
        { tileInstanceId: "tile-1", driverChatId: "bot-beta" },
        InOpenTask,
      );
      expect(pushedRoute().defaultChatId).toBe("bot-beta");

      rerender({ tileInstanceId: "tile-1", driverChatId: null });

      expect(pushedRoute().defaultChatId).toBe("bot-beta");
    });

    it("is forgotten by a different tile", async () => {
      lastFocus("thread-alpha");
      const { rerender, pushedRoute } = await startAnnotation(
        { tileInstanceId: "tile-1", driverChatId: "bot-beta" },
        InOpenTask,
      );

      rerender({ tileInstanceId: "tile-2", driverChatId: null });

      expect(pushedRoute().defaultChatId).toBe("thread-alpha");
    });
  });

  describe("while the task's chats change", () => {
    function updateChat(chatId: string, change: Partial<ChatProjection>): void {
      act(() => {
        openedTask().store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [chatId]: { ...state.chats.byId[chatId], ...change },
            },
          },
        }));
      });
    }

    it("pushes nothing new when a chat is re-made with the same content, as a streamed reply does", async () => {
      const { bridge } = await startAnnotation(
        { tileInstanceId: "tile-1", driverChatId: null },
        InOpenTask,
      );
      const pushes = bridge.setTargets.mock.calls.length;

      updateChat("bot-alpha", {
        updatedAt:
          openedTask().store.getState().chats.byId["bot-alpha"].updatedAt + 1,
      });

      expect(bridge.setTargets).toHaveBeenCalledTimes(pushes);
    });

    it("pushes once when a bot is renamed", async () => {
      const { bridge, pushedRoute } = await startAnnotation(
        { tileInstanceId: "tile-1", driverChatId: null },
        InOpenTask,
      );
      const pushes = bridge.setTargets.mock.calls.length;

      updateChat("bot-alpha", { title: "Alpha renamed" });

      expect(bridge.setTargets).toHaveBeenCalledTimes(pushes + 1);
      expect(pushedRoute().targets[0]).toMatchObject({
        chatId: "bot-alpha",
        label: "Alpha renamed",
      });
    });
  });

  it("does not throw with no task open, and offers nothing", async () => {
    const { pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      ({ children }) => children,
    );

    expect(pushedRoute()).toEqual({ targets: [], defaultChatId: null });
  });
});
