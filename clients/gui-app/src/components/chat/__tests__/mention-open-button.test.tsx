/**
 * A sent message's @-mention of a task or a chat opens it, through the real
 * chip, the real task lookup and loss register, the real listed-chat rows and
 * the real task-panel and canvas opens. Only the edges are stood in for: the
 * host's replies, the router's navigation, and the phone's room for two tiles.
 */
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mentionAttachmentFromAttrs,
  type MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import {
  HOST_ID,
  OTHER_TASK_ID,
  USER_ID,
  lookupAnswer,
  signedInViewerId,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  LOOKUP_HOST_ID,
  lookupComputer,
  lookupRow,
  negotiateChatList,
  rowsAnswer,
  type LookupComputer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { attachChatLookupSender } from "@/lib/chats/ensure-chats-held";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { TabActivationIntent } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";

const mocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  return {
    request,
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
    activateTabIntent: vi.fn<(navigate: unknown, intent: unknown) => void>(),
    operations: [] as Array<Promise<unknown>>,
    twoTilesFit: false,
    dragged: vi.fn<(source: EpicCanvasDragSourceData | null) => void>(),
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => mocks.client,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-reactive-host-readiness")
  >()),
  useReactiveHostReadiness: () => ({
    hostId: "host-test",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/somewhere" } } }),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: mocks.activateTabIntent,
}));
vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => mocks.twoTilesFit,
}));
// The real boundary, keeping each lookup's operation so a test can await the
// host's answer and its admission.
vi.mock("@/lib/query/host-query-error-boundary", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/query/host-query-error-boundary")
    >();
  return {
    ...original,
    withHostQueryErrorBoundary: <T,>(
      method: string,
      run: () => Promise<T>,
    ): Promise<T> => {
      const operation = original.withHostQueryErrorBoundary(method, run);
      mocks.operations.push(operation);
      return operation;
    },
  };
});

const OPEN_TASK = "open-task";
const VIEW_TAB = "view-tab";
const MORE_THAN_ONE = "This mention could name more than one chat";
const GONE = "This chat is no longer in the task";
const NOT_YET = "This chat can't be opened yet";
const UNAVAILABLE = "This task isn't available";
const BOT: EpicNodeRef = {
  id: "bot",
  instanceId: "inst-bot",
  type: "chat",
  name: "Bot",
  hostId: "host-a",
};

let queryClient: QueryClient;
let toastError: MockInstance<typeof toast.error>;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.operations.length = 0;
  mocks.twoTilesFit = false;
  mocks.request.mockImplementation((method, params) =>
    method === "epic.getTaskContexts"
      ? Promise.resolve(
          lookupAnswer(
            { [OTHER_TASK_ID]: "Real title", [OPEN_TASK]: "Open task" },
            params,
          ),
        )
      : Promise.reject(new Error(`unexpected method: ${method}`)),
  );
  useTaskLossRegister.setState({ byUserId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.clearAllMocks();
  mocks.request.mockReset();
  toastError.mockRestore();
  useAuthStore.getState().setSignedOut();
});

function attachmentOf(attrs: Record<string, unknown>): MentionAttachment {
  const mention = mentionAttachmentFromAttrs(attrs);
  if (mention === null) throw new Error("not a mention");
  return mention;
}

const taskAttrs = (taskId: string): Record<string, unknown> => ({
  contextType: "epic",
  epicId: taskId,
  id: taskId,
  label: "Mention label",
  description: "Mention label",
});
const chatAttrs = (
  taskId: string,
  chatId: string,
): Record<string, unknown> => ({
  contextType: "chat",
  epicId: taskId,
  id: chatId,
  chatId,
  label: "Mention label",
  description: "Mention label",
});
const botAttrs = (trunk: string | null): Record<string, unknown> => ({
  contextType: "bot",
  epicId: OPEN_TASK,
  botId: OPEN_TASK,
  botTrunkChatId: trunk,
  label: "Mention label",
});

type Draw = (attrs: Record<string, unknown>) => ReactNode;

const PLAIN: Draw = (attrs) => {
  const mention = attachmentOf(attrs);
  return (
    <ChatUserMessageContent
      content={`See @${mention.path} now`}
      attachments={[mention]}
      openMentions
    />
  );
};

const STRUCTURED: Draw = (attrs) => {
  const doc: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "mention", attrs },
          { type: "text", text: " now" },
        ],
      },
    ],
  };
  return (
    <ComposerContentRenderer
      content={doc}
      variant="message"
      className={undefined}
      testId={undefined}
    />
  );
};

const RENDERERS = [
  ["plain text", PLAIN],
  ["structured content", STRUCTURED],
] as const;

function Surroundings(props: {
  readonly children: ReactNode;
  readonly inOpenTask: boolean;
  readonly tabId: string | null;
}): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  const body = (
    <DragSurface onDrag={mocks.dragged}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <EpicViewTabContext value={VIEW_TAB}>
            <MobileTileOpenTargetContext
              value={
                props.tabId === null
                  ? null
                  : { tabId: props.tabId, slot: "secondary" }
              }
            >
              {props.children}
            </MobileTileOpenTargetContext>
          </EpicViewTabContext>
        </TooltipProvider>
      </QueryClientProvider>
    </DragSurface>
  );
  if (!props.inOpenTask) return body;
  if (handle === null) throw new Error("the task is not warm");
  return (
    <EpicSessionContext.Provider value={handle}>
      {body}
    </EpicSessionContext.Provider>
  );
}

/** Draws the message and waits for the chip's lookup, if it makes one, to end. */
async function drawn(
  node: ReactNode,
  options: { readonly inOpenTask: boolean; readonly tabId: string | null },
): Promise<void> {
  render(
    <Surroundings inOpenTask={options.inOpenTask} tabId={options.tabId}>
      {node}
    </Surroundings>,
  );
  await lookupsCompleted();
}

async function lookupsCompleted(): Promise<void> {
  await act(async () => {
    await Promise.allSettled(mocks.operations);
  });
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
  });
}

const chip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (found === null) throw new Error("no mention chip");
  return found;
};

function openedTaskIntents(): Array<
  Extract<TabActivationIntent, { kind: "open-epic" }>
> {
  return mocks.activateTabIntent.mock.calls.map(
    ([, intent]) =>
      intent as Extract<TabActivationIntent, { kind: "open-epic" }>,
  );
}

function openTabs(): string[] {
  return Object.keys(useEpicCanvasStore.getState().tabsById);
}

/** The open task's tab with a bot on the left, as the task panel leaves it. */
function openTaskTab(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(OPEN_TASK, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT);
  return tabId;
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return canvas;
}

/** The open task, its chat list not yet answered. */
function warmOpenTask(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(OPEN_TASK, [
    chatProjection("bot", { chatKind: "bot", hostId: "host-a" }),
    ...chats,
  ]);
}

/** The open task, whose chat list has answered with no rows of its own. */
function warmAnsweredTask(chats: ReadonlyArray<ChatProjection>): void {
  warmOpenTask(chats);
  applyListedChats([]);
}

function applyListedChats(
  rows: ReadonlyArray<{
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly pendingMove: boolean;
  }>,
): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  act(() => {
    handle.store.getState().applyChatRecordRefs(
      rows.map((row) => ({
        chatId: row.chatId,
        ownerUserId: row.ownerUserId,
        originHostId: HOST_ID,
        ownerEpoch: 0,
        title: "A teammate's chat",
        publicId: null,
        pendingMove: row.pendingMove,
        runSettingsSummary: null,
      })),
      null,
      true,
      signedInViewerId(),
    );
    // The list has answered, as a read that succeeded marks it.
    handle.store.getState().markChatRecordListAuthoritative();
  });
}

describe.each(RENDERERS)("a sent task mention, %s", (_name, draw) => {
  it("opens the task under its own title on a click, and with Enter and Space", async () => {
    await drawn(draw(taskAttrs(OTHER_TASK_ID)), {
      inOpenTask: false,
      tabId: null,
    });
    expect(chip().tagName).toBe("BUTTON");

    await userEvent.click(chip());
    expect(openedTaskIntents()).toEqual([
      expect.objectContaining({
        kind: "open-epic",
        epicId: OTHER_TASK_ID,
        name: "Real title",
      }),
    ]);

    chip().focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(openedTaskIntents()).toHaveLength(3);
  });

  it("opens the task in a background tab on Ctrl-click and on the middle button", async () => {
    await drawn(draw(taskAttrs(OTHER_TASK_ID)), {
      inOpenTask: false,
      tabId: null,
    });

    fireEvent.click(chip(), { ctrlKey: true });
    const tabsAfterCtrl = openTabs();
    expect(tabsAfterCtrl).toHaveLength(1);
    expect(
      Object.values(useEpicCanvasStore.getState().tabsById).map(
        (tab) => tab?.epicId,
      ),
    ).toEqual([OTHER_TASK_ID]);

    fireEvent(chip(), new MouseEvent("auxclick", { button: 2, bubbles: true }));
    expect(openTabs()).toEqual(tabsAfterCtrl);
    fireEvent(chip(), new MouseEvent("auxclick", { button: 1, bubbles: true }));
    expect(openTabs().length).toBeGreaterThanOrEqual(1);
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
  });

  it("opens nothing, in front or behind, once the host says the task is gone", async () => {
    mocks.request.mockImplementation((_method, params) =>
      Promise.resolve(lookupAnswer({}, params)),
    );
    await drawn(draw(taskAttrs(OTHER_TASK_ID)), {
      inOpenTask: false,
      tabId: null,
    });

    await userEvent.click(chip());
    fireEvent.click(chip(), { ctrlKey: true });
    fireEvent(chip(), new MouseEvent("auxclick", { button: 1, bubbles: true }));

    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
    expect(openTabs()).toEqual([]);
    expect(toastError).toHaveBeenCalledTimes(3);
    expect(toastError).toHaveBeenCalledWith(UNAVAILABLE);
  });

  it("opens nothing for a task the window has learned the person lost", async () => {
    recordTaskLoss(
      { hostId: HOST_ID, userId: USER_ID },
      [OTHER_TASK_ID],
      "denied",
    );
    await drawn(draw(taskAttrs(OTHER_TASK_ID)), {
      inOpenTask: false,
      tabId: null,
    });

    await userEvent.click(chip());
    fireEvent.click(chip(), { ctrlKey: true });

    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
    expect(openTabs()).toEqual([]);
    expect(toastError).toHaveBeenCalledWith(UNAVAILABLE);
  });

  it("opens nothing for a chat of another task that the person lost", async () => {
    recordTaskLoss(
      { hostId: HOST_ID, userId: USER_ID },
      [OTHER_TASK_ID],
      "denied",
    );
    await drawn(draw(chatAttrs(OTHER_TASK_ID, "chat-1")), {
      inOpenTask: false,
      tabId: null,
    });

    await userEvent.click(chip());

    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
    expect(openTabs()).toEqual([]);
    expect(toastError).toHaveBeenCalledWith(UNAVAILABLE);
  });

  it("opens a chat of another task as that task, with no focus, under the task's own title", async () => {
    await drawn(draw(chatAttrs(OTHER_TASK_ID, "chat-1")), {
      inOpenTask: false,
      tabId: null,
    });

    await userEvent.click(chip());

    expect(openedTaskIntents()).toEqual([
      expect.objectContaining({
        epicId: OTHER_TASK_ID,
        name: "Real title",
        focus: undefined,
      }),
    ]);
  });
});

describe.each(RENDERERS)(
  "a sent chat mention of the open task, %s",
  (_name, draw) => {
    it("opens the task's own bot as its tab", async () => {
      warmAnsweredTask([]);
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTab(OPEN_TASK, "Task");
      await drawn(draw(chatAttrs(OPEN_TASK, "bot")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens the migrated chat named by a saved phase mention", async () => {
      warmAnsweredTask([]);
      const tabId = openTaskTab();
      const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
      applyListedChats([
        { chatId, ownerUserId: "teammate", pendingMove: false },
      ]);
      await drawn(
        draw(
          chatAttrs(
            OPEN_TASK,
            "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
          ),
        ),
        {
          inOpenTask: true,
          tabId: null,
        },
      );
      await userEvent.click(chip());
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: [chatId] },
      ]);
    });

    it("opens a teammate's chat the task's list names but its own chats do not", async () => {
      warmAnsweredTask([]);
      const tabId = openTaskTab();
      applyListedChats([
        { chatId: "team-chat", ownerUserId: "teammate", pendingMove: false },
      ]);
      await drawn(draw(chatAttrs(OPEN_TASK, "team-chat")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: ["team-chat"] },
      ]);
      const tile = Object.values(canvasOf(tabId).tilesByInstanceId).find(
        (ref) => ref?.id === "team-chat",
      );
      // The tile is bound to the host the teammate's chat is served from.
      expect(tile).toEqual(
        expect.objectContaining({ id: "team-chat", hostId: HOST_ID }),
      );
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens nothing for a chat id the list names under two owners", async () => {
      warmAnsweredTask([]);
      const tabId = openTaskTab();
      applyListedChats([
        { chatId: "shared", ownerUserId: "teammate-1", pendingMove: false },
        { chatId: "shared", ownerUserId: "teammate-2", pendingMove: false },
      ]);
      await drawn(draw(chatAttrs(OPEN_TASK, "shared")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(MORE_THAN_ONE);
    });

    it("says a chat the task names under no owner is gone, and opens nothing", async () => {
      warmAnsweredTask([]);
      const tabId = openTaskTab();
      await drawn(draw(chatAttrs(OPEN_TASK, "nowhere")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(GONE);
    });

    it("says a chat that is still moving can't be opened yet, and opens nothing", async () => {
      warmAnsweredTask([]);
      const tabId = openTaskTab();
      applyListedChats([
        { chatId: "moving", ownerUserId: "teammate", pendingMove: true },
      ]);
      await drawn(draw(chatAttrs(OPEN_TASK, "moving")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
    });

    it("opens a bot mention on the bot's chat when its trunk is known, else on the task", async () => {
      warmAnsweredTask([]);
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTab(OPEN_TASK, "Task");
      await drawn(draw(botAttrs("bot")), { inOpenTask: true, tabId: null });
      await userEvent.click(chip());
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);

      cleanup();
      mocks.activateTabIntent.mockClear();
      mocks.request.mockImplementation((_method, params) =>
        Promise.resolve(lookupAnswer({ [OPEN_TASK]: "Open task" }, params)),
      );
      await drawn(draw(botAttrs(null)), { inOpenTask: true, tabId: null });
      await userEvent.click(chip());
      expect(openedTaskIntents()).toEqual([
        expect.objectContaining({ epicId: OPEN_TASK }),
      ]);
    });

    it("opens in the other tile on a phone where two tiles fit, not in the side pane", async () => {
      mocks.twoTilesFit = true;
      warmAnsweredTask([
        chatProjection("thread-1", {
          chatKind: "thread",
          threadOf: "bot",
          hostId: "host-a",
        }),
      ]);
      const tabId = openTaskTab();
      await drawn(draw(chatAttrs(OPEN_TASK, "thread-1")), {
        inOpenTask: true,
        tabId,
      });

      await userEvent.click(chip());

      const state = useEpicCanvasStore.getState();
      const primary = selectMobileTile(canvasOf(tabId));
      const secondary = selectMobileSecondaryTile(
        canvasOf(tabId),
        state.mobileSecondaryTileByTabId[tabId],
        primary,
      );
      expect([primary?.ref.id, secondary?.ref.id]).toEqual(["bot", "thread-1"]);
      expect(
        paneLayout(canvasOf(tabId)).map((pane) => pane.role),
      ).not.toContain("threads");
    });
  },
);

describe.each(RENDERERS)(
  "a sent chat mention of the open task opens only what is certain, %s",
  (_name, draw) => {
    const THREAD = chatProjection("thread-1", {
      chatKind: "thread",
      threadOf: "bot",
      hostId: "host-a",
    });

    it.each([
      ["a teammate's chat", "team-chat"],
      ["the person's own chat", "thread-1"],
    ])(
      "opens nothing for %s once the person loses the task after the message is drawn",
      async (_who, chatId) => {
        warmAnsweredTask([THREAD]);
        const tabId = openTaskTab();
        applyListedChats([
          { chatId: "team-chat", ownerUserId: "teammate", pendingMove: false },
        ]);
        await drawn(draw(chatAttrs(OPEN_TASK, chatId)), {
          inOpenTask: true,
          tabId: null,
        });

        act(() => {
          recordTaskLoss(
            { hostId: HOST_ID, userId: USER_ID },
            [OPEN_TASK],
            "denied",
          );
        });
        await userEvent.click(chip());

        expect(paneLayout(canvasOf(tabId))).toEqual([
          { role: "bots", tabs: ["bot"] },
        ]);
        expect(toastError).toHaveBeenCalledExactlyOnceWith(UNAVAILABLE);
      },
    );

    it("opens nothing, and says so, until the task's chat list has answered", async () => {
      warmOpenTask([THREAD]);
      const tabId = openTaskTab();
      await drawn(draw(chatAttrs(OPEN_TASK, "thread-1")), {
        inOpenTask: true,
        tabId: null,
      });

      await userEvent.click(chip());
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);

      applyListedChats([]);
      toastError.mockClear();
      await userEvent.click(chip());

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: ["thread-1"] },
      ]);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("names a chat under two owners ambiguous, and one under none gone, once the list has answered", async () => {
      warmOpenTask([THREAD]);
      const tabId = openTaskTab();
      await drawn(draw(chatAttrs(OPEN_TASK, "shared")), {
        inOpenTask: true,
        tabId: null,
      });
      await userEvent.click(chip());
      expect(toastError).toHaveBeenLastCalledWith(NOT_YET);

      applyListedChats([
        { chatId: "shared", ownerUserId: "teammate-1", pendingMove: false },
        { chatId: "shared", ownerUserId: "teammate-2", pendingMove: false },
      ]);
      await userEvent.click(chip());
      expect(toastError).toHaveBeenLastCalledWith(MORE_THAN_ONE);

      applyListedChats([]);
      await userEvent.click(chip());
      expect(toastError).toHaveBeenLastCalledWith(GONE);
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot"] },
      ]);
    });
  },
);

describe("a key on a mention after a drag released elsewhere", () => {
  it("opens the task at the first Enter, and at the first Space", async () => {
    await drawn(PLAIN(taskAttrs(OTHER_TASK_ID)), {
      inOpenTask: false,
      tabId: null,
    });

    await userEvent.pointer([
      {
        keys: "[MouseLeft>]",
        target: chip(),
        coords: { clientX: 100, clientY: 100 },
      },
      { target: document.body, coords: { clientX: 400, clientY: 300 } },
      { keys: "[/MouseLeft]", target: document.body },
    ]);
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();

    chip().focus();
    await userEvent.keyboard("{Enter}");
    expect(openedTaskIntents()).toHaveLength(1);

    await userEvent.pointer([
      {
        keys: "[MouseLeft>]",
        target: chip(),
        coords: { clientX: 100, clientY: 100 },
      },
      { target: document.body, coords: { clientX: 400, clientY: 300 } },
      { keys: "[/MouseLeft]", target: document.body },
    ]);
    await userEvent.keyboard(" ");
    expect(openedTaskIntents()).toHaveLength(2);
  });
});

describe("a sent mention followed by punctuation", () => {
  it.each([".", ",", ")"])(
    "keeps %s as text after the chip and still opens the task it names",
    async (mark) => {
      const mention = attachmentOf(taskAttrs(OTHER_TASK_ID));
      await drawn(
        <ChatUserMessageContent
          content={`see @${mention.path}${mark}`}
          attachments={[mention]}
          openMentions
        />,
        { inOpenTask: false, tabId: null },
      );
      expect(chip().tagName).toBe("BUTTON");
      expect(chip().nextSibling?.textContent).toBe(mark);

      await userEvent.click(chip());

      expect(openedTaskIntents()).toEqual([
        expect.objectContaining({ epicId: OTHER_TASK_ID }),
      ]);
    },
  );

  it("keeps the mark after a chat mention too, and opens that chat", async () => {
    warmAnsweredTask([]);
    const tabId = openTaskTab();
    const mention = attachmentOf(chatAttrs(OPEN_TASK, "bot"));
    await drawn(
      <ChatUserMessageContent
        content={`ask @${mention.path},`}
        attachments={[mention]}
        openMentions
      />,
      { inOpenTask: true, tabId: null },
    );
    expect(chip().nextSibling?.textContent).toBe(",");

    await userEvent.click(chip());

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: ["bot"] },
    ]);
  });

  it("draws a token no attachment names as a passive chip that opens nothing", async () => {
    await drawn(
      <ChatUserMessageContent
        content={`see @epic:${OTHER_TASK_ID}.`}
        attachments={[]}
        openMentions
      />,
      { inOpenTask: false, tabId: null },
    );

    expect(chip().tagName).toBe("SPAN");
    await userEvent.click(chip());
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
  });
});

describe("where a mention's chip is not a control", () => {
  it.each(["minimap", "preview"] as const)(
    "keeps a structured chip a span in the %s",
    async (variant) => {
      const doc: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "mention", attrs: taskAttrs(OTHER_TASK_ID) }],
          },
        ],
      };
      await drawn(
        <ComposerContentRenderer
          content={doc}
          variant={variant}
          className={undefined}
          testId={undefined}
        />,
        { inOpenTask: false, tabId: null },
      );

      expect(chip().tagName).toBe("SPAN");
    },
  );

  it("keeps a plain-text chip a span when the message does not open mentions", async () => {
    const mention = attachmentOf(taskAttrs(OTHER_TASK_ID));
    await drawn(
      <ChatUserMessageContent
        content={`See @${mention.path} now`}
        attachments={[mention]}
        openMentions={false}
      />,
      { inOpenTask: false, tabId: null },
    );

    expect(chip().tagName).toBe("SPAN");
  });
});

describe.each(RENDERERS)("dragging a sent chat mention, %s", (_name, draw) => {
  const OWN = chatProjection("mine", { userId: USER_ID, hostId: "host-a" });

  /** Points at the chip and drags it away, as a mouse does. */
  async function pointAndDrag(): Promise<void> {
    await userEvent.hover(chip());
    dragWithMouse(chip(), document.body);
  }

  it("carries the person's own chat, as the tile its click opens", async () => {
    warmAnsweredTask([OWN]);
    const tabId = openTaskTab();
    await drawn(draw(chatAttrs(OPEN_TASK, "mine")), {
      inOpenTask: true,
      tabId: null,
    });

    await pointAndDrag();

    expect(mocks.dragged.mock.calls).toEqual([
      [
        {
          kind: "sidebar-node",
          epicId: OPEN_TASK,
          viewTabId: VIEW_TAB,
          hostId: "host-a",
          nodeId: "mine",
          ownerUserId: USER_ID,
          chatRow: true,
          mentionOnly: false,
          rowKind: null,
          title: null,
        },
      ],
    ]);
    const opened = () =>
      Object.values(canvasOf(tabId).tilesByInstanceId).filter(
        (tile) => tile?.id === "mine",
      );
    expect(opened()).toEqual([]);
    await userEvent.click(chip());
    expect(opened()).toMatchObject([{ type: "chat", hostId: "host-a" }]);
  });

  it.each([
    {
      chat: "a teammate's chat",
      arrange: () => {
        warmOpenTask([]);
        applyListedChats([
          { chatId: "other", ownerUserId: "teammate", pendingMove: false },
        ]);
      },
    },
    {
      chat: "a chat before the task's list has answered",
      arrange: () => {
        warmOpenTask([chatProjection("other", { userId: USER_ID })]);
      },
    },
  ])("offers no drag on $chat", async ({ arrange }) => {
    arrange();
    await drawn(draw(chatAttrs(OPEN_TASK, "other")), {
      inOpenTask: true,
      tabId: null,
    });

    await pointAndDrag();

    expect(chip().classList).not.toContain("cursor-grab");
    expect(mocks.dragged).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("offers no drag on the person's own chat before its parent has arrived, which a click refuses", async () => {
    warmAnsweredTask([
      chatProjection("child", { userId: USER_ID, parentId: "absent" }),
    ]);
    await drawn(draw(chatAttrs(OPEN_TASK, "child")), {
      inOpenTask: true,
      tabId: null,
    });

    await pointAndDrag();

    expect(chip().classList).not.toContain("cursor-grab");
    expect(mocks.dragged).not.toHaveBeenCalled();
    await userEvent.click(chip());
    expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
  });

  it("closes its tooltip on a press, though the press can start a drag", async () => {
    warmAnsweredTask([OWN]);
    await drawn(draw(chatAttrs(OPEN_TASK, "mine")), {
      inOpenTask: true,
      tabId: null,
    });
    await userEvent.hover(chip());
    expect(chip().classList).toContain("cursor-grab");
    expect(await screen.findByRole("tooltip")).toBeTruthy();

    const press = { pointerType: "mouse", isPrimary: true, button: 0 };
    fireEvent.pointerDown(chip(), press);

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
    fireEvent.pointerUp(chip(), press);
  });
});

describe("a mention of a chat the open task holds no row of", () => {
  let computer: LookupComputer;
  let detach: () => void = () => undefined;
  let tabId: string;
  let session: OpenedStoreForTest;

  /** The open task on a computer that lists chats at `minor`, drawn and ready. */
  async function mentioned(minor: number): Promise<void> {
    negotiateChatList(minor);
    session = openStoreForTestAtHost(
      {
        epicId: OPEN_TASK,
        userId: USER_ID,
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      LOOKUP_HOST_ID,
    );
    session.store.setState({ hostTransportStatus: "open" });
    session.store.getState().markChatRecordListAuthoritative();
    __getOpenEpicRegistryForTests().acquire(OPEN_TASK, () => session);
    computer = lookupComputer(USER_ID);
    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: USER_ID,
    });
    tabId = openTaskTab();
    await drawn(PLAIN(chatAttrs(OPEN_TASK, "w")), {
      inOpenTask: true,
      tabId: null,
    });
  }

  afterEach(() => {
    cleanup();
    detach();
    resetNegotiatedManifests();
    vi.useRealTimers();
  });

  const row = rowsAnswer({
    chats: [
      lookupRow("w", { ownerUserId: USER_ID, originHostId: LOOKUP_HOST_ID }),
    ],
  });

  function opened(): boolean {
    return Object.values(canvasOf(tabId).tilesByInstanceId).some(
      (tile) => tile?.id === "w",
    );
  }

  /** Holds the computer's answer until the returned function is called. */
  function holdAnswer(): (reply: LookupReply) => Promise<void> {
    let release: (reply: LookupReply) => void = () => undefined;
    computer.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release = resolve;
      });
    return async (reply) => {
      await waitFor(() => {
        expect(computer.asked()).toEqual([["w"]]);
      });
      await act(() => {
        release(reply);
        return Promise.resolve();
      });
    };
  }

  it("reads it at the click and opens it", async () => {
    await mentioned(17);
    computer.answer = () => row;

    await userEvent.click(chip());

    await waitFor(() => {
      expect(opened()).toBe(true);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  /** Answers the read with `w`, and keeps the worker's rows back. */
  function answerWithRowsHeldBack(
    overrides: Partial<ChatRecordSummaryV116>,
  ): () => void {
    computer.answer = () =>
      rowsAnswer({
        chats: [
          lookupRow("w", {
            originHostId: LOOKUP_HOST_ID,
            chatKind: "bot",
            ...overrides,
          }),
        ],
      });
    return session.holdMainFramesFrom((message) =>
      JSON.stringify(message).includes("apply-unlisted-chat-rows"),
    );
  }

  function referenced(): boolean {
    return Object.values(session.store.getState().chatRecordRefs.byKey).some(
      (ref) => ref.chatId === "w",
    );
  }

  it("waits for the person's own bot, and opens it as a bot", async () => {
    await mentioned(17);
    const publish = answerWithRowsHeldBack({ ownerUserId: USER_ID });

    await userEvent.click(chip());
    await waitFor(() => {
      expect(referenced()).toBe(true);
    });
    expect(opened()).toBe(false);

    await act(async () => {
      publish();
      await session.flush();
    });
    await waitFor(() => {
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot", "w"] },
      ]);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a second click before the bot's own row lands", async () => {
    await mentioned(17);
    const publish = answerWithRowsHeldBack({ ownerUserId: USER_ID });
    await userEvent.click(chip());
    await waitFor(() => {
      expect(referenced()).toBe(true);
    });

    await userEvent.click(chip());
    expect(opened()).toBe(false);

    await act(async () => {
      publish();
      await session.flush();
    });
    await waitFor(() => {
      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: ["bot", "w"] },
      ]);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens a teammate's chat from its reference alone", async () => {
    await mentioned(17);
    const publish = answerWithRowsHeldBack({
      ownerUserId: "teammate",
      origin: "foreign",
      visibility: "task",
    });

    await userEvent.click(chip());

    await waitFor(() => {
      expect(opened()).toBe(true);
    });
    publish();
  });

  it.each([
    { answer: "absent", reply: rowsAnswer({ absent: ["w"] }), notice: GONE },
    {
      answer: "undecided",
      reply: rowsAnswer({ undecided: ["w"] }),
      notice: NOT_YET,
    },
  ])(
    "opens nothing and says why once a read answers $answer",
    async ({ reply, notice }) => {
      await mentioned(17);
      computer.answer = () => reply;

      await userEvent.click(chip());

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(notice);
      });
      expect(opened()).toBe(false);
    },
  );

  it("says it can't be opened yet when no answer comes in time", async () => {
    await mentioned(17);
    holdAnswer();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(chip());
    await act(() => vi.advanceTimersByTimeAsync(CHAT_ANSWER_WAIT_MS - 1));
    expect(toastError).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
  });

  it("opens nothing for a chip that is gone before the answer", async () => {
    await mentioned(17);
    const answer = holdAnswer();

    fireEvent.click(chip());
    await waitFor(() => {
      expect(computer.asked()).toEqual([["w"]]);
    });
    cleanup();
    await answer(row);

    expect(opened()).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a second click while the first waits", async () => {
    await mentioned(17);
    const answer = holdAnswer();

    fireEvent.click(chip());
    fireEvent.click(chip());
    await answer(rowsAnswer({ absent: ["w"] }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(GONE);
  });

  it("says it is gone at once on a computer that cannot read by id", async () => {
    await mentioned(16);

    fireEvent.click(chip());

    expect(toastError).toHaveBeenCalledExactlyOnceWith(GONE);
    expect(computer.asked()).toEqual([]);
  });
});
