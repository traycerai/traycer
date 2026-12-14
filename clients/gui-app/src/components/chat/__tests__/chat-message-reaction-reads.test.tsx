import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as rtlRender } from "@testing-library/react";
import type { ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatMessage } from "@/components/chat/chat-message";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
  type CourierSendReactions,
} from "@/components/courier/courier-reactions-context";
import { CourierOtherPersonContext } from "@/components/courier/courier-other-person";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({ data: undefined, error: null }),
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
  useMaybeTabHostClient: () => null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicLiveAgents: () => [],
  useEpicAgentReference: () => null,
  useMaybeOpenEpicId: () => "epic-1",
}));

const openTask = vi.hoisted(() => ({
  handle: null as OpenEpicStoreHandle | null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => openTask.handle,
  useOpenEpicHandle: () => {
    if (openTask.handle === null) throw new Error("no open task in this test");
    return openTask.handle;
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: vi.fn() }),
}));

vi.mock(
  "@/components/epic-canvas/hooks/use-tab-host-id",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
    >()),
    useTabHostId: () => "active-host-1",
  }),
);

/** How many times a bubble's reaction reader ran, by the send it reads. */
const readsBySend = vi.hoisted((): Map<string, number> => new Map());

vi.mock(
  "@/components/courier/courier-reactions-context",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/components/courier/courier-reactions-context")
      >();
    return {
      ...actual,
      useCourierSendReactions: (blockId: string): CourierSendReactions => {
        readsBySend.set(blockId, (readsBySend.get(blockId) ?? 0) + 1);
        return actual.useCourierSendReactions(blockId);
      },
    };
  },
);

const SCOPE: CourierChatScope = {
  taskId: "task-1",
  chatId: "chat-1",
  hostId: null,
  botChatId: "chat-1",
  botName: "Release helper",
  botTitle: null,
  canCreateThread: false,
};

function send(id: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: `Message ${id}`,
      responseId: null,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

/** The bots view draws a message to the person as a text bubble named by its send's block id. */
function text(id: string, markdown: string): MessageSegment {
  return { id, kind: "text", markdown, isStreaming: true };
}

/** A bot row (one stored record, then a streamed text) holding `send-1`. */
function row(
  markdown: string,
  sendRecordIds: ReadonlyMap<string, string> | undefined,
): ChatMessageModel {
  return {
    ...makeMessage(1, "assistant"),
    persistentMessageId: "record-last",
    ...(sendRecordIds === undefined ? {} : { sendRecordIds }),
    segments: [text("send-1", "The notes match."), text("text-1", markdown)],
  };
}

/** The stored record holding the send, as pairing reads it. */
const SEND_RECORD: ChatMessageModel = {
  ...makeMessage(1, "assistant"),
  persistentMessageId: "record-last",
  segments: [send("send-1")],
};

const WITH_REACTION: CourierReactionsValue = {
  reactions: pairCourierReactions([
    SEND_RECORD,
    {
      ...makeMessage(2, "user"),
      structuredContent: personReactionContent({
        onMessageId: "record-last",
        onBlockId: "send-1",
        emoji: "❤️",
      }),
    },
  ]),
  viewerUserId: "viewer",
  react: null,
};

const WITHOUT_REACTION: CourierReactionsValue = {
  reactions: pairCourierReactions([SEND_RECORD]),
  viewerUserId: "viewer",
  react: null,
};

function tree(
  message: ChatMessageModel,
  reactions: CourierReactionsValue,
): ReactNode {
  return (
    <TooltipProvider>
      <ChatExpansionTestProviders tileInstanceId="reaction-reads-tile">
        <CourierSkinContext value>
          <CourierChatScopeContext value={SCOPE}>
            <CourierReactionsContext value={reactions}>
              <ChatMessage
                message={message}
                actions={null}
                backgroundToolBlockIds={new Set()}
                nextStepActions={null}
              />
            </CourierReactionsContext>
          </CourierChatScopeContext>
        </CourierSkinContext>
      </ChatExpansionTestProviders>
    </TooltipProvider>
  );
}

beforeEach(() => {
  readsBySend.clear();
  warmEpic("epic-1", []);
  openTask.handle = __getOpenEpicRegistryForTests().peek("epic-1");
});
afterEach(() => {
  cleanup();
  openTask.handle = null;
  coolAllEpics();
});

describe.each([
  ["a chat with a reaction", WITH_REACTION],
  ["a chat with no reaction", WITHOUT_REACTION],
] as const)("a streamed row in %s", (_name, reactions) => {
  it("redraws no reaction reader when only its text changes", () => {
    const { rerender } = rtlRender(tree(row("Wor", undefined), reactions));
    expect(readsBySend.get("send-1")).toBe(1);

    rerender(tree(row("Working on", undefined), reactions));
    rerender(tree(row("Working on it.", undefined), reactions));

    expect(readsBySend.get("send-1")).toBe(1);
  });

  it("redraws none when a multi-record turn's send map is rebuilt with the same entries", () => {
    const map = (): ReadonlyMap<string, string> =>
      new Map([
        ["send-1", "record-last"],
        ["send-0", "record-first"],
      ]);
    const { rerender } = rtlRender(tree(row("Wor", map()), reactions));
    expect(readsBySend.get("send-1")).toBe(1);

    rerender(tree(row("Working on", map()), reactions));

    expect(readsBySend.get("send-1")).toBe(1);
  });

  it("redraws the reader when the send moves to another record", () => {
    const { rerender } = rtlRender(
      tree(row("Wor", new Map([["send-1", "record-first"]])), reactions),
    );

    rerender(
      tree(row("Wor", new Map([["send-1", "record-second"]])), reactions),
    );

    expect(readsBySend.get("send-1")).toBe(2);
  });
});

describe("the bot's mark under a person's bubble", () => {
  function reactTo(messageId: string): ChatMessageModel {
    return {
      ...makeMessage(9, "assistant"),
      segments: [
        {
          ...send("react-1"),
          toolName: "mcp__traycer_a2a__traycer_react",
          agentMessageSend: null,
          personReaction: { messageId, emoji: "👍" },
        },
      ],
    };
  }

  /** The side the mark sits on: its own alignment, else its column's. */
  function sideOf(mark: HTMLElement): "start" | "end" {
    const own = /\bself-(start|end)\b/u.exec(mark.className);
    if (own !== null) return own[1] === "end" ? "end" : "start";
    const column = mark.closest<HTMLElement>('[class*="items-"]');
    const aligned = /\bitems-(start|end)\b/u.exec(column?.className ?? "");
    if (aligned === null) throw new Error("the mark's column names no side");
    return aligned[1] === "end" ? "end" : "start";
  }

  function markUnder(person: ChatMessageModel, teammate: boolean): HTMLElement {
    const reactions: CourierReactionsValue = {
      reactions: pairCourierReactions([person, reactTo(person.id)]),
      viewerUserId: "viewer",
      react: null,
    };
    rtlRender(
      <TooltipProvider>
        <ChatExpansionTestProviders tileInstanceId="reaction-side-tile">
          <CourierSkinContext value>
            <CourierChatScopeContext value={SCOPE}>
              <CourierOtherPersonContext value={teammate}>
                <CourierReactionsContext value={reactions}>
                  <ChatMessage
                    message={person}
                    actions={null}
                    backgroundToolBlockIds={new Set()}
                    nextStepActions={null}
                  />
                </CourierReactionsContext>
              </CourierOtherPersonContext>
            </CourierChatScopeContext>
          </CourierSkinContext>
        </ChatExpansionTestProviders>
      </TooltipProvider>,
    );
    const mark = document.querySelector<HTMLElement>(
      '[data-testid="courier-bot-reactions"]',
    );
    if (mark === null) throw new Error("no mark was drawn");
    return mark;
  }

  it("sits on the right under the viewer's own bubble", () => {
    const mark = markUnder(makeMessage(1, "user"), false);

    expect(sideOf(mark)).toBe("end");
  });

  it("sits on the left under a teammate's bubble", () => {
    const mark = markUnder(
      { ...makeMessage(1, "user"), senderUserId: "ada", senderLabel: "Ada" },
      true,
    );

    expect(sideOf(mark)).toBe("start");
  });
});
