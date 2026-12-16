import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import { taskChatMentionEntry } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { ChatTargetMenu } from "@/components/epic-canvas/renderers/chat-target-menu/chat-target-menu";
import type { QuoteChatTarget } from "@/components/epic-canvas/renderers/chat-target-menu/quote-chat-targets";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { iconForSuggestion } from "@/lib/composer/mentions/mention-entry-display";
import type { MentionAttachment } from "@/lib/composer/types";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_PROJECTED_SLICES,
  type ChatProjection,
} from "@/stores/epics/open-epic/types";

/**
 * The chat marks in the lists that name a chat of the open task, through the
 * real consumers: the @-menu's row icon, an inserted chat mention's chip and
 * the Send to agent roster. A bot wears its own mascot, a thread the thread
 * mark, an agent the worker mark; a chat the task does not place keeps the
 * list's chat glyph.
 */

const EPIC_ID = "epic-chat-marks";

const CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection("bot-1", { chatKind: "bot", title: "Builder" }),
  chatProjection("thread-1", {
    chatKind: "thread",
    threadOf: "bot-1",
    title: "Review",
  }),
  chatProjection("agent-1", {
    chatKind: "agent",
    parentId: "bot-1",
    title: "Runner",
  }),
  chatProjection("bot-archived", { title: "Old bot", archivedAt: 9 }),
];

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function Task(props: {
  readonly open: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.open) return props.children;
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <EpicSessionContext.Provider value={handle}>
      {props.children}
    </EpicSessionContext.Provider>
  );
}

function renderIn(open: boolean, ui: ReactNode): HTMLElement {
  if (open) warmEpic(EPIC_ID, CHATS);
  return render(
    <TooltipProvider>
      <Task open={open}>{ui}</Task>
    </TooltipProvider>,
  ).container;
}

function marks(root: HTMLElement): {
  readonly mascots: ReadonlyArray<string>;
  readonly thread: number;
  readonly worker: number;
  readonly glyph: number;
} {
  return {
    mascots: [...root.querySelectorAll('[data-testid^="bot-mascot-"]')].map(
      (node) => node.getAttribute("data-testid") ?? "",
    ),
    thread: root.querySelectorAll('[data-testid="thread-mark"]').length,
    worker: root.querySelectorAll('[data-testid="worker-mark"]').length,
    glyph: root.querySelectorAll(".lucide-message-square").length,
  };
}

// The menu offers a row for a chat the open task does not hold only because a
// task it was built from did: `stranger` is such a chat.
const MENU_CHATS = [...CHATS, chatProjection("stranger", {})];
const MENU_STATE = {
  ...EMPTY_PROJECTED_SLICES,
  chats: {
    allIds: MENU_CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(MENU_CHATS.map((chat) => [chat.id, chat])),
  },
  chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
};

function entryIcon(chatId: string): ReactNode {
  const entry = taskChatMentionEntry({
    state: MENU_STATE,
    epicId: EPIC_ID,
    epicTitle: "Task",
    chatId,
    currentChatId: null,
  });
  if (entry === null) throw new Error(`the menu offers no row for ${chatId}`);
  return iconForSuggestion(entry);
}

function chip(chatId: string, epicId: string): ReactNode {
  const mention: MentionAttachment = {
    kind: "mention",
    contextType: "chat",
    path: `chat:${epicId}/${chatId}`,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: chatId,
    description: "",
    epicId,
    artifactId: null,
    artifactType: null,
    chatId,
    terminalAgentId: null,
    terminalId: null,
    botId: null,
    botTrunkChatId: null,
    status: null,
  };
  return (
    <ComposerMentionDecorator
      density="regular"
      clipboardTwin={null}
      openable={false}
      mention={mention}
    />
  );
}

const MASCOT = (id: string) => ({
  mascots: [`bot-mascot-${id}`],
  thread: 0,
  worker: 0,
  glyph: 0,
});
const THREAD = { mascots: [], thread: 1, worker: 0, glyph: 0 };
const WORKER = { mascots: [], thread: 0, worker: 1, glyph: 0 };
const GLYPH = { mascots: [], thread: 0, worker: 0, glyph: 1 };

describe("the @-menu's chat row icon", () => {
  it("wears the mark of the chat's kind", () => {
    expect(marks(renderIn(true, entryIcon("bot-1")))).toEqual(MASCOT("bot-1"));
    cleanup();
    expect(marks(renderIn(true, entryIcon("thread-1")))).toEqual(THREAD);
    cleanup();
    expect(marks(renderIn(true, entryIcon("agent-1")))).toEqual(WORKER);
  });

  it("wears its own mascot for an archived bot that states no kind", () => {
    expect(marks(renderIn(true, entryIcon("bot-archived")))).toEqual(
      MASCOT("bot-archived"),
    );
  });

  it("keeps the chat glyph with no open task or for a chat it does not hold", () => {
    expect(marks(renderIn(false, entryIcon("bot-1")))).toEqual(GLYPH);
    cleanup();
    expect(marks(renderIn(true, entryIcon("stranger")))).toEqual(GLYPH);
  });
});

describe("an inserted chat mention's chip", () => {
  it("wears the mark of the chat's kind", () => {
    expect(marks(renderIn(true, chip("bot-1", EPIC_ID)))).toEqual(
      MASCOT("bot-1"),
    );
    cleanup();
    expect(marks(renderIn(true, chip("thread-1", EPIC_ID)))).toEqual(THREAD);
    cleanup();
    expect(marks(renderIn(true, chip("agent-1", EPIC_ID)))).toEqual(WORKER);
  });

  it("keeps the chat glyph with no open task", () => {
    expect(marks(renderIn(false, chip("bot-1", EPIC_ID)))).toEqual(GLYPH);
  });

  it("keeps the chat glyph for a mention of another task whose chat id names this task's bot", () => {
    expect(marks(renderIn(true, chip("bot-1", "elsewhere")))).toEqual(GLYPH);
  });
});

function target(chatId: string, title: string): QuoteChatTarget {
  return {
    chatId,
    title,
    isOpen: true,
    isLastFocused: false,
    isOnOtherHost: false,
  };
}

describe("the Send to agent roster", () => {
  it("marks each row by its chat's kind, the chat glyph for a chat the task does not hold", () => {
    renderIn(
      true,
      <ChatTargetMenu
        targets={[
          target("bot-1", "Builder"),
          target("thread-1", "Review"),
          target("agent-1", "Runner"),
          target("stranger", "Elsewhere"),
        ]}
        onSelectChat={() => undefined}
        onSelectNewChat={null}
        open
        onOpenChange={() => undefined}
        onClosed={null}
        trigger={<button type="button">Send</button>}
      />,
    );
    const row = (name: string): HTMLElement =>
      screen.getByRole("menuitem", { name });
    expect(marks(row("Builder"))).toEqual(MASCOT("bot-1"));
    expect(marks(row("Review"))).toEqual(THREAD);
    expect(marks(row("Runner"))).toEqual(WORKER);
    expect(marks(row("Elsewhere"))).toEqual(GLYPH);
  });
});
