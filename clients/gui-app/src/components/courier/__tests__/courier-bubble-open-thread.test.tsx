import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CourierBubbleActions } from "@/components/courier/courier-bubble-actions";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A bot's bubble offers "Open thread" when the person already has a thread of
 * the bot from that message, and "Create thread" otherwise.
 */

const onDrag = vi.hoisted(() =>
  vi.fn<(source: EpicCanvasDragSourceData | null) => void>(),
);

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "epic-bubble-open-thread";
const HOST = "host-bubble";
const SESSION_HOST = "session-host";
const BOT = "bot-1";
const ANCHOR = "m-1";
const VIEWER = "owner-1";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  globalThis.indexedDB = new IDBFactory();
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: VIEWER, email: `${VIEWER}@test.dev` },
      { userId: VIEWER, username: VIEWER },
      [],
    );
});

afterEach(() => {
  assistant.task = false;
  cleanup();
  coolAllEpics();
  onDrag.mockClear();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function BubbleOfBot(): React.ReactNode {
  const messageInput = useChatPowers(BOT, HOST) === "full";
  const scope = useCourierChatScopeValue(
    EPIC_ID,
    BOT,
    SESSION_HOST,
    messageInput,
  );
  if (scope === null) return null;
  return (
    <>
      <CourierBubbleActions
        scope={scope}
        author="Bot"
        anchor={{ messageId: ANCHOR, at: null, text: "hello", from: "bot" }}
        rowId={ANCHOR}
        quoted={{ kind: "message", messageId: ANCHOR }}
        details={null}
        more={[]}
        react={null}
        edit={null}
      />
      <CourierThreadChip scope={scope} anchorId={ANCHOR} align="start" />
    </>
  );
}

function threadOfBot(
  id: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title: id,
    userId: VIEWER,
    hostId: HOST,
    parentId: BOT,
    threadOf: BOT,
    chatKind: "thread",
    anchorMessageId: ANCHOR,
    ...overrides,
  });
}

/** The task holds the bot and `threads`, with the task open in a header tab. */
function renderBubble(threads: ReadonlyArray<ChatProjection>): string {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: VIEWER,
      hostId: HOST,
      chatKind: "bot",
    }),
    ...threads,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, SESSION_HOST);
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <DragSurface onDrag={onDrag}>
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <EpicSessionContext value={handle}>
            <EpicViewTabContext value={tabId}>
              <BubbleOfBot />
            </EpicViewTabContext>
          </EpicSessionContext>
        </TooltipProvider>
      </QueryClientProvider>
    </DragSurface>,
  );
  return tabId;
}

function openedTiles(tabId: string): ReadonlyArray<{
  readonly type: string;
  readonly id: string;
}> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return [];
  return Object.values(canvas.tilesByInstanceId).flatMap((ref) =>
    ref === undefined ? [] : [{ type: ref.type, id: ref.id }],
  );
}

describe("a bot's bubble with the person's thread already at its message", () => {
  it("offers Open thread, and pressing it opens that thread, not a draft", () => {
    const tabId = renderBubble([threadOfBot("thread-1", { createdAt: 5 })]);

    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));

    expect(openedTiles(tabId)).toEqual([{ type: "chat", id: "thread-1" }]);
  });

  it("opens it from its chip alone in the assistant task", () => {
    assistant.task = true;
    const tabId = renderBubble([threadOfBot("thread-1", {})]);

    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "thread-1" }));

    expect(openedTiles(tabId)).toEqual([{ type: "chat", id: "thread-1" }]);
  });

  it("shows and opens the thread on the bot's host from another session host", () => {
    const tabId = renderBubble([threadOfBot("thread-on-bot-host", {})]);
    expect(screen.getByRole("button", { name: "Open thread" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "thread-on-bot-host" }));

    expect(openedTiles(tabId)).toEqual([
      { type: "chat", id: "thread-on-bot-host" },
    ]);
  });

  it("opens the earliest created of two threads at the message", () => {
    const tabId = renderBubble([
      threadOfBot("thread-later", { createdAt: 20 }),
      threadOfBot("thread-earlier", { createdAt: 10 }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));

    expect(openedTiles(tabId)).toEqual([
      { type: "chat", id: "thread-earlier" },
    ]);
  });

  it("opens the viewer's later thread instead of an earlier admitted team thread at the message", () => {
    const tabId = renderBubble([
      threadOfBot("thread-env-team", {
        userId: "env_team",
        ownedByViewer: true,
        createdAt: 5,
      }),
      threadOfBot("thread-viewer", { createdAt: 20 }),
    ]);

    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));

    expect(openedTiles(tabId)).toEqual([{ type: "chat", id: "thread-viewer" }]);
  });
});

describe("a bot's bubble with no thread of the person's at its message", () => {
  it("offers Create thread, and pressing it opens a draft", async () => {
    const tabId = renderBubble([]);

    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    await waitFor(() => {
      expect(openedTiles(tabId).map((tile) => tile.type)).toEqual([
        "chat-draft",
      ]);
    });
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
  });

  it("does not count a teammate's thread, an archived thread, or the person's thread at another message", () => {
    renderBubble([
      threadOfBot("thread-teammate", {
        userId: "teammate",
        ownedByViewer: false,
      }),
      threadOfBot("thread-archived", { archivedAt: 5 }),
      threadOfBot("thread-elsewhere", { anchorMessageId: "m-2" }),
    ]);

    expect(
      screen.getByRole("button", { name: "Create thread" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
  });

  it("offers Create thread and opens a draft when only an admitted team thread shares the bot and message", async () => {
    const tabId = renderBubble([
      threadOfBot("thread-env-team", {
        userId: "env_team",
        ownedByViewer: true,
        createdAt: 5,
      }),
    ]);

    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    await waitFor(() => {
      expect(openedTiles(tabId).map((tile) => tile.type)).toEqual([
        "chat-draft",
      ]);
    });
  });
});

describe("dragging a thread's chip", () => {
  it("carries the thread its press opens, and opens nothing itself", () => {
    const tabId = renderBubble([threadOfBot("thread-1", {})]);
    const threadChip = screen.getByRole("button", { name: /thread-1/ });

    dragWithMouse(threadChip, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: "sidebar-node",
          epicId: EPIC_ID,
          viewTabId: tabId,
          hostId: HOST,
          nodeId: "thread-1",
          chatRow: true,
          rowKind: null,
        },
      ],
    ]);
    expect(openedTiles(tabId)).toEqual([]);
    fireEvent.click(threadChip);
    expect(openedTiles(tabId)).toEqual([{ type: "chat", id: "thread-1" }]);
  });

  it("does not drag a thread being moved", () => {
    renderBubble([threadOfBot("thread-1", { pendingMove: true })]);
    const threadChip = screen.getByRole("button", { name: /thread-1/ });

    dragWithMouse(threadChip, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(threadChip.classList).not.toContain("cursor-grab");
  });
});
