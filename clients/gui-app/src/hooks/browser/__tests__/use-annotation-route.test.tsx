import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { BrowserAnnotationTargetOption } from "@traycer-clients/shared/platform/browser-annotation";
import type { BrowserViewTileKey } from "@traycer-clients/shared/platform/browser-view";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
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
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { createAnnotationBridge } from "./annotation-bridge-fixture";

/*
 * What the annotate layer is told about where a note can go: the route the
 * session pushes to the page through the browser bridge, read from a real open
 * task's chats.
 */

const EPIC_ID = "task-annotation-route";
const BROWSER_HOST_ID = "host-browser";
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
  warmEpic(EPIC_ID, [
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

function InOpenTask({ children }: { readonly children: ReactNode }) {
  return (
    <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
      {children}
    </EpicSessionContext>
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
    (props: SessionProps) =>
      useBrowserAnnotationSession({
        browserView: bridge.browserView,
        tileKey: tileKey(props.tileInstanceId),
        status: "ready",
        epicId: EPIC_ID,
        browserHostId: BROWSER_HOST_ID,
        driverChatId: props.driverChatId,
      }),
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

  it("offers nothing outside a task, as a Start Page browser does", async () => {
    const { pushedRoute } = await startAnnotation(
      { tileInstanceId: "tile-1", driverChatId: null },
      ({ children }) => children,
    );

    expect(pushedRoute()).toEqual({ targets: [], defaultChatId: null });
  });
});
