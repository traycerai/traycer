import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  act,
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
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSiblingThreadsContext } from "@/components/courier/courier-sibling-threads";
import { CourierReactionPicker } from "@/components/courier/courier-reaction-marks";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { CourierSiblingThreads } from "@/components/courier/courier-sibling-threads";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";
import {
  closeThreadDraftTile,
  prepareThreadDraftEnvironment,
} from "@/components/courier/__tests__/thread-draft-tiles";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

/**
 * "Create thread" on a bot's bubble is offered only while a person may write
 * to the bot, as its message box says: a stated bot is open, and one whose
 * computer runs an older Traycer is not, though it states its kind.
 */

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "epic-bubble-thread";
const HOST = "host-bubble";
const BOT = "bot-1";

const CREATES_THREADS = { "epic.createChat": { major: 1, minor: 6 } };
const THREAD_DRAFTS = { "epic.createChat": { major: 1, minor: 8 } };

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  // jsdom has no ResizeObserver for the message action capsule layout.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  recordNegotiatedHostManifest(HOST, THREAD_DRAFTS);
});

afterEach(() => {
  assistant.task = false;
  cleanup();
  useChatDrafts.setState(new Map(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  disposeAllChatSessions();
  coolAllEpics();
  resetNegotiatedManifests();
});

function BubbleOfBot(props: {
  readonly react: React.ReactNode;
}): React.ReactNode {
  // The tile's message-box answer for a bot whose computer states nothing on
  // its stream: its powers as the task reads them.
  const messageInput = useChatPowers(BOT, HOST) === "full";
  const scope = useCourierChatScopeValue(EPIC_ID, BOT, HOST, messageInput);
  if (scope === null) return null;
  return (
    <CourierBubbleActions
      scope={scope}
      author="Bot"
      anchor={{ messageId: "m-1", at: null, text: "hello", from: "bot" }}
      rowId="m-1"
      quoted={{ kind: "message", messageId: "m-1" }}
      details={null}
      more={[]}
      react={props.react}
      edit={null}
    />
  );
}

function renderBubble(react: React.ReactNode): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <BubbleOfBot react={react} />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function offersCreateThread(): boolean {
  return screen.queryByRole("button", { name: "Create thread" }) !== null;
}

function actionLabels(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"))
    .filter((label) => label !== null);
}

describe("a bot's bubble's actions", () => {
  it("puts React after Reply and before Create thread", () => {
    renderBubble(
      <CourierReactionPicker
        blockId="block-1"
        current={null}
        onPick={vi.fn()}
      />,
    );

    expect(actionLabels()).toEqual(["Reply", "React", "Create thread"]);
  });

  it("offers no React where the bubble passes none, as the person's own does", () => {
    renderBubble(null);

    expect(actionLabels()).toEqual(["Reply", "Create thread"]);
  });
});

describe("a bot's bubble", () => {
  it("offers no Create thread in the assistant task", () => {
    assistant.task = true;
    renderBubble(null);

    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();
    expect(offersCreateThread()).toBe(false);
  });

  it("offers Create thread while the bot is a stated bot a person may write to", () => {
    renderBubble(null);

    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();
    expect(offersCreateThread()).toBe(true);
  });

  it("offers it no more once its computer runs an older Traycer, though it states its kind, and offers it again once that computer serves the migration", () => {
    renderBubble(null);
    expect(offersCreateThread()).toBe(true);

    // Serves thread creation still, but not the migration: an older Traycer.
    act(() => {
      recordNegotiatedHostManifest(
        HOST,
        manifestOf(BASE_COMPUTER_METHODS, CREATES_THREADS),
      );
    });
    expect(offersCreateThread()).toBe(false);
    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();

    act(() => {
      recordNegotiatedHostManifest(
        HOST,
        manifestOf(BRANCH_COMPUTER_METHODS, CREATES_THREADS),
      );
    });
    expect(offersCreateThread()).toBe(true);
  });
});

/**
 * A bubble of `chatId` in a task holding a bot and a thread of it, with the
 * tile's message-box answer for the chat the bubble is in given outright.
 */
function BubbleOf(props: {
  readonly chatId: string;
  readonly messageInput: boolean;
  readonly rowId: string;
}): React.ReactNode {
  const scope = useCourierChatScopeValue(
    EPIC_ID,
    props.chatId,
    HOST,
    props.messageInput,
  );
  if (scope === null) return null;
  return (
    <CourierBubbleActions
      scope={scope}
      author="Bot"
      anchor={{ messageId: "m-1", at: null, text: "hello", from: "bot" }}
      rowId={props.rowId}
      quoted={{ kind: "message", messageId: "m-1" }}
      details={null}
      more={[]}
      react={null}
      edit={null}
    />
  );
}

const THREAD = "thread-1";

function renderBubbleOf(input: {
  readonly chatId: string;
  readonly messageInput: boolean;
  readonly bot: Parameters<typeof chatProjection>[1];
  readonly thread: Parameters<typeof chatProjection>[1];
  readonly messages?: ReadonlyArray<ChatMessage>;
  readonly siblingThreads?: CourierSiblingThreads | null;
  readonly rowId?: string;
  readonly sessionVerdict?: ChatAccessVerdict | null;
}): void {
  const messages = input.messages ?? [finishedAssistant("m-1")];
  const rowId = input.rowId ?? "m-1";
  let sessionVerdict = input.sessionVerdict;
  if (sessionVerdict === undefined) {
    sessionVerdict = input.chatId === THREAD ? { kind: "allowed" } : null;
  }
  const session =
    sessionVerdict === null
      ? null
      : holdChatSession({
          epicId: EPIC_ID,
          chatId: input.chatId,
          hostId: HOST,
          connectionStatus: "open",
          pendingApprovals: [],
          accessVerdict: sessionVerdict,
        });
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      ...input.bot,
    }),
    chatProjection(THREAD, {
      title: "A thread",
      userId: "owner-1",
      hostId: HOST,
      parentId: BOT,
      threadOf: BOT,
      chatKind: "thread",
      ...input.thread,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <ChatSessionHandleContext value={session}>
            <CourierConversationScope
              taskId={EPIC_ID}
              chatId={input.chatId}
              sessionHostId={HOST}
              messageInput={input.messageInput}
              loaded
              messages={messages}
              transcriptWindow={null}
            >
              {input.siblingThreads === undefined ? (
                <BubbleOf
                  chatId={input.chatId}
                  messageInput={input.messageInput}
                  rowId={rowId}
                />
              ) : (
                <CourierSiblingThreadsContext value={input.siblingThreads}>
                  <BubbleOf
                    chatId={input.chatId}
                    messageInput={input.messageInput}
                    rowId={rowId}
                  />
                </CourierSiblingThreadsContext>
              )}
            </CourierConversationScope>
          </ChatSessionHandleContext>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function finishedAssistant(id: string): ChatMessage {
  return {
    id,
    role: "assistant",
    content: "hello",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: 2,
    stopped: null,
    persistentMessageId: id,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

describe("a bubble in a thread's conversation", () => {
  it("offers Create thread for a finished turn in the viewer's own bot's thread", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
    });

    expect(offersCreateThread()).toBe(true);
  });

  it("offers none when the thread's message box is closed", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: false,
      bot: { chatKind: "bot" },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the bot is not the viewer's", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot", ownedByViewer: false },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the bot is archived", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot", archivedAt: 3 },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the thread is on another host", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: { hostId: "other-host" },
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the bot is on another host", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot", hostId: "other-host" },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it.each([
    [7, false],
    [8, true],
  ] as const)(
    "at epic.createChat 1.%s offers Create thread: %s",
    (minor, offered) => {
      recordNegotiatedHostManifest(HOST, {
        "epic.createChat": { major: 1, minor },
      });
      renderBubbleOf({
        chatId: THREAD,
        messageInput: true,
        bot: { chatKind: "bot" },
        thread: {},
        sessionVerdict: { kind: "allowed" },
      });

      expect(offersCreateThread()).toBe(offered);
    },
  );

  it.each([
    ["a published copy", { kind: "inapplicable" }, false],
    ["a task denial", { kind: "refused", code: "task-denied" }, false],
    ["no session handle", null, false],
    ["an allowed session", { kind: "allowed" }, true],
  ] as const)(
    "inside a thread with %s, offers Create thread: %s",
    (_label, sessionVerdict, offered) => {
      renderBubbleOf({
        chatId: THREAD,
        messageInput: true,
        bot: { chatKind: "bot" },
        thread: {},
        sessionVerdict,
      });

      expect(offersCreateThread()).toBe(offered);
    },
  );

  it("does not offer Create thread on a person's bubble inside a thread", () => {
    const question = { ...makeMessageAt(1, "user", 1), id: "user:q" };
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
      rowId: question.id,
      messages: [question, finishedAssistant("assistant:T")],
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none until the row's turn has finished", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
      messages: [
        { ...finishedAssistant("m-1"), completedAt: null, runState: "running" },
      ],
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the thread and bot belong to different users", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot", userId: "someone-else" },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("pressing Create thread saves a sibling draft forked at this thread's turn", async () => {
    prepareThreadDraftEnvironment(EPIC_ID);
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
    });

    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    await waitFor(() => expect(useChatDrafts.getState().size).toBe(1));
    const [draft] = Array.from(useChatDrafts.getState().values());
    expect(draft.thread).toEqual({
      botChatId: BOT,
      anchorMessageId: null,
      anchorAt: null,
    });
    expect(draft).toMatchObject({
      epicId: EPIC_ID,
      hostId: HOST,
      fork: {
        forkSource: {
          boundary: "assistantMessage",
          sourceChatId: THREAD,
          assistantMessageId: "m-1",
          interviewBlockId: null,
          carriedInterviews: "settled",
          sourceOwnerUserId: "owner-1",
        },
        titlePrefix: null,
      },
      startMessage: { from: "bot", text: "hello" },
      submission: null,
    });
    const chats = __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.getState().chats;
    if (chats === undefined) throw new Error("task chat store was not open");
    expect(chats.allIds).toEqual([BOT, THREAD]);

    await closeThreadDraftTile(EPIC_ID, draft.id);
    expect(
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState().chats
        .allIds,
    ).toEqual([BOT, THREAD]);
  });
});

describe("a bubble in the bot's own conversation", () => {
  it("follows the message box's answer where it differs from the task's view: a bot nothing states is open by its host's own word", () => {
    // The task reads the bot as not ready: no kind, no result. Its computer's
    // stream says it takes a person's message, which the tile passes here.
    renderBubbleOf({ chatId: BOT, messageInput: true, bot: {}, thread: {} });

    expect(offersCreateThread()).toBe(true);
  });

  it("is not offered when the message box is closed, though the bot states its kind", () => {
    // Its computer's stream says it is being updated.
    renderBubbleOf({
      chatId: BOT,
      messageInput: false,
      bot: { chatKind: "bot" },
      thread: {},
    });

    expect(offersCreateThread()).toBe(false);
  });

  it("pressing Create thread stays anchored even when sibling-thread context is present", async () => {
    prepareThreadDraftEnvironment(EPIC_ID);
    const start = vi.fn();
    renderBubbleOf({
      chatId: BOT,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
      messages: [finishedAssistant("m-1")],
      siblingThreads: {
        cuts: new Map([["m-1", "different-cut"]]),
        start,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    await waitFor(() => expect(useChatDrafts.getState().size).toBe(1));
    const [draft] = Array.from(useChatDrafts.getState().values());
    expect(draft).toMatchObject({
      thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: null },
      fork: null,
      startMessage: { from: "bot", text: "hello" },
      submission: null,
    });
    expect(start).not.toHaveBeenCalled();
    expect(
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState().chats
        .allIds,
    ).toEqual([BOT, THREAD]);
    await closeThreadDraftTile(EPIC_ID, draft.id);
  });

  it("offers Create thread at epic.createChat 1.6 with no session handle", () => {
    recordNegotiatedHostManifest(HOST, CREATES_THREADS);
    renderBubbleOf({
      chatId: BOT,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
      sessionVerdict: null,
    });

    expect(offersCreateThread()).toBe(true);
  });

  it("offers Create thread on a person's bubble in the bot's own chat", () => {
    const question = { ...makeMessageAt(1, "user", 1), id: "user:q" };

    renderBubbleOf({
      chatId: BOT,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
      rowId: question.id,
      messages: [question],
      sessionVerdict: null,
    });

    expect(offersCreateThread()).toBe(true);
  });
});

/**
 * The bubble's thread button, told apart by its icon: a touch screen shows no
 * tooltip. The bubble only ever offers Create thread, drawn with the thread
 * mark and a plus; the threads already started at it show as chips.
 */
const THREAD_MARK = ".lucide-thread-spool";
const NEW_THREAD_MARK = ".lucide-message-square-plus";

describe("a bubble's thread button", () => {
  it("draws Create thread with the thread mark and a plus", () => {
    // The bubble's anchor has no thread of the viewer's yet.
    renderBubbleOf({
      chatId: BOT,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: {},
    });

    const button = screen.getByRole("button", { name: "Create thread" });

    expect(button.querySelector(NEW_THREAD_MARK)).not.toBeNull();
    expect(button.querySelector(THREAD_MARK)).toBeNull();
  });

  it("draws Open thread with the thread mark once the viewer's thread is anchored at the bubble", () => {
    renderBubbleOf({
      chatId: BOT,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: { anchorMessageId: "m-1" },
    });

    const button = screen.getByRole("button", { name: "Open thread" });

    expect(button.querySelector(THREAD_MARK)).not.toBeNull();
    expect(button.querySelector(NEW_THREAD_MARK)).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
  });

  it("draws Create thread, never Open thread, inside a thread even where a thread of the bot is anchored at the bubble's id", () => {
    renderBubbleOf({
      chatId: THREAD,
      messageInput: true,
      bot: { chatKind: "bot" },
      thread: { anchorMessageId: "m-1" },
    });

    const button = screen.getByRole("button", { name: "Create thread" });

    expect(button.querySelector(NEW_THREAD_MARK)).not.toBeNull();
    expect(button.querySelector(THREAD_MARK)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
  });
});
