import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CourierBubbleActions } from "@/components/courier/courier-bubble-actions";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BotThreadAnchorAppearance } from "@/lib/bots-in-tasks/start-thread";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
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

const EPIC_ID = "epic-bubble-thread";
const HOST = "host-bubble";
const BOT = "bot-1";

const createBotThread = vi.hoisted(() => vi.fn());

vi.mock("@/lib/bots-in-tasks/start-thread", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/start-thread")
  >()),
  createBotThread,
}));

const CREATES_THREADS = { "epic.createChat": { major: 1, minor: 6 } };

beforeEach(() => {
  // jsdom has no ResizeObserver, which the strip beside a bubble measures with.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  recordNegotiatedHostManifest(HOST, CREATES_THREADS);
});

afterEach(() => {
  cleanup();
  createBotThread.mockReset();
  coolAllEpics();
  resetNegotiatedManifests();
});

function BubbleOfBot(props: {
  readonly appearance: BotThreadAnchorAppearance;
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
      anchor={{
        messageId: "m-1",
        at: null,
        text: "hello",
        appearance: props.appearance,
      }}
      quoted={{ kind: "message", messageId: "m-1" }}
      details={null}
      more={[]}
    />
  );
}

const BLOCK: BotThreadAnchorAppearance = { kind: "block" };

function renderBubble(appearance: BotThreadAnchorAppearance): void {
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
          <BubbleOfBot appearance={appearance} />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function offersCreateThread(): boolean {
  return screen.queryByRole("button", { name: "Create thread" }) !== null;
}

describe("a bot's bubble", () => {
  it("offers Create thread while the bot is a stated bot a person may write to", () => {
    renderBubble(BLOCK);

    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();
    expect(offersCreateThread()).toBe(true);
  });

  it("offers it no more once its computer runs an older Traycer, though it states its kind, and offers it again once that computer serves the migration", () => {
    renderBubble(BLOCK);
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

describe("Create thread on a bubble", () => {
  it.each([
    [
      "a person's row passes its occurrence",
      { kind: "person", occurrenceId: "occ-1" },
    ],
    [
      "a person's row without one passes none",
      { kind: "person", occurrenceId: null },
    ],
    ["a bot's bubble passes a block", { kind: "block" }],
  ] as const)("%s", async (_what, appearance) => {
    renderBubble(appearance);

    await userEvent.click(
      screen.getByRole("button", { name: "Create thread" }),
    );

    expect(createBotThread).toHaveBeenCalledWith(EPIC_ID, BOT, {
      messageId: "m-1",
      at: null,
      text: "hello",
      appearance,
    });
  });
});

/**
 * A bubble of `chatId` in a task holding a bot and a thread of it, with the
 * tile's message-box answer for the chat the bubble is in given outright.
 */
function BubbleOf(props: {
  readonly chatId: string;
  readonly messageInput: boolean;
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
      anchor={{
        messageId: "m-1",
        at: null,
        text: "hello",
        appearance: { kind: "block" },
      }}
      quoted={{ kind: "message", messageId: "m-1" }}
      details={null}
      more={[]}
    />
  );
}

const THREAD = "thread-1";

function renderBubbleOf(
  chatId: string,
  messageInput: boolean,
  bot: { readonly chatKind?: "bot" },
  thread: { readonly anchorMessageId?: string },
): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      ...bot,
    }),
    chatProjection(THREAD, {
      title: "A thread",
      userId: "owner-1",
      hostId: HOST,
      parentId: BOT,
      threadOf: BOT,
      chatKind: "thread",
      ...thread,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <BubbleOf chatId={chatId} messageInput={messageInput} />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The task's lane says the kind-less chats are being updated. */
function laneUpdating(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: true,
          exemptChatIds: [],
          uncheckedChatIds: [],
          setAsideChatIds: [],
          counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
        },
        lastFinished: null,
      },
    });
  });
}

describe("a bubble in a thread's conversation", () => {
  // A thread starts no thread (`settledBot` is false for a chat that is a
  // thread), so the thread's bot's answer never shows there, whichever way it
  // reads: pinned so a change that offers one is a decision, not a drift.
  it("offers none when the bot is open and the thread's own box is not", () => {
    renderBubbleOf(THREAD, false, { chatKind: "bot" }, {});

    expect(offersCreateThread()).toBe(false);
  });

  it("offers none when the thread's own box is open and the bot is not", () => {
    renderBubbleOf(THREAD, true, {}, {});
    laneUpdating();

    expect(offersCreateThread()).toBe(false);
  });
});

describe("a bubble in the bot's own conversation", () => {
  it("follows the message box's answer where it differs from the task's view: a bot nothing states is open by its host's own word", () => {
    // The task reads the bot as not ready: no kind, no result. Its computer's
    // stream says it takes a person's message, which the tile passes here.
    renderBubbleOf(BOT, true, {}, {});

    expect(offersCreateThread()).toBe(true);
  });

  it("is not offered when the message box is closed, though the bot states its kind", () => {
    // Its computer's stream says it is being updated.
    renderBubbleOf(BOT, false, { chatKind: "bot" }, {});

    expect(offersCreateThread()).toBe(false);
  });
});

/**
 * The bubble's thread button, told apart by its icon: a touch screen shows no
 * tooltip, so Create thread and Open thread must not draw the same mark. Open
 * thread wears the thread's own mark, which its tab wears too; Create thread
 * draws that mark with a plus.
 */
const THREAD_MARK = ".lucide-messages-square";
const NEW_THREAD_MARK = ".lucide-message-square-plus";

describe("a bubble's thread button", () => {
  it("draws Create thread with the thread mark and a plus", () => {
    // The bubble's anchor has no thread of the viewer's yet.
    renderBubbleOf(BOT, true, { chatKind: "bot" }, {});

    const button = screen.getByRole("button", { name: "Create thread" });

    expect(button.querySelector(NEW_THREAD_MARK)).not.toBeNull();
    expect(button.querySelector(THREAD_MARK)).toBeNull();
  });

  it("draws Open thread with the thread's own mark, without the plus", () => {
    // The same bubble, once the viewer's thread is anchored at it.
    renderBubbleOf(BOT, true, { chatKind: "bot" }, { anchorMessageId: "m-1" });

    const button = screen.getByRole("button", { name: "Open thread" });

    expect(button.querySelector(THREAD_MARK)).not.toBeNull();
    expect(button.querySelector(NEW_THREAD_MARK)).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
  });
});
