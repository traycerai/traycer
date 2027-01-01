import {
  LOCAL_VOICE,
  createSynth,
  installSpeech,
} from "./fake-speech-synthesis";
import { RETRY_ENDED_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { savedToolCall } from "@/__tests__/browser/saved-conversation-messages";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
} from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { ReactNode } from "react";
import type {
  AgentSender,
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  ChatMessage,
  type ChatMessageAssistantActions,
} from "@/components/chat/chat-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";

/**
 * Both bugs (wrong empty-branch variant, 1ms-short duration
 * anchor) only surfaced once the hook's synthesized boundary row was actually
 * rendered through `ChatMessage`/`AssistantMessageBody` - the hook-only tests
 * in `rendered-messages.test.tsx` verify the row's fields, and the
 * component-only tests in `chat-message-assistant-body.test.tsx` verify
 * rendering from hand-built props, but neither composes the two. These tests
 * close that gap.
 */

function render(ui: ReactNode) {
  return rtlRender(
    <TooltipProvider delayDuration={0}>
      <ChatExpansionTestProviders tileInstanceId="stopped-boundary-integration-tile">
        {ui}
      </ChatExpansionTestProviders>
    </TooltipProvider>,
  );
}

let restoreClipboardMock = () => undefined;

afterEach(() => {
  restoreClipboardMock();
  restoreClipboardMock = () => undefined;
  cleanup();
});

interface ClipboardMock {
  readonly writeText: Mock<(value: string) => Promise<void>>;
}

function installClipboardMock(): ClipboardMock {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn((_value: string) => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { writeText },
  });
  restoreClipboardMock = () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
      return;
    }
    Object.defineProperty(navigator, "clipboard", descriptor);
  };
  return { writeText };
}

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
};

const ASSISTANT_SENDER: AgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat",
  viewTabId: "tab-1",
} satisfies Pick<
  RenderedMessagesInput,
  "epicId" | "ownerId" | "ownerKind" | "viewTabId"
>;

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: (_sender, reasoningEffort) =>
    reasoningEffort === null ? null : `Resolved ${reasoningEffort}`,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function userMessage(messageId: string): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: CONTENT,
      browserAnnotations: [],
    },
    timestamp: 1000,
    sessionAnchor: null,
  };
}

function assistantMessage(
  turnId: string,
  startedAt: number,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: turnId,
    sender: ASSISTANT_SENDER,
    blocks: [],
    startedAt,
    timestamp: startedAt,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function textBlock(
  blockId: string,
  timestamp: number,
  text: string,
): Extract<Message, { role: "assistant" }>["blocks"][number] {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp,
    text,
    providerNotice: null,
  };
}

function steerBlock(
  blockId: string,
  messageId: string,
  timestamp: number,
): Extract<Message, { role: "assistant" }>["blocks"][number] {
  return {
    blockId,
    status: "completed",
    timestamp,
    type: "steer",
    queueItemId: `queue:${blockId}`,
    messageId,
    content: CONTENT,
    mode: "safe_point",
    sender: null,
  };
}

function turnStoppedEvent(turnId: string, timestamp: number): ChatEvent {
  return {
    eventId: `event:turn.stopped:${turnId}:${timestamp}`,
    type: "turn.stopped",
    timestamp,
    clientActionId: null,
    actor: null,
    message: "Stop requested by owner.",
    turnId,
    messageId: "m1",
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "warning",
    metadata: { reason: "Stop requested by owner." },
  };
}

const FORK_ACTION: ChatMessageAssistantActions = {
  type: "assistant",
  fork: { enabled: true, pending: false, onFork: () => undefined },
};

describe("Stopped-turn boundary row: hook -> ChatMessage -> AssistantMessageBody", () => {
  it.each([
    ["text", false, "Stopped"],
    ["posted", true, "Stopped"],
    ["no words", false, "Stopped before responding"],
    ["different message", true, "Stopped before responding"],
  ] as const)(
    "labels a stop after an interrupted reply with %s",
    (kind, hasRow, label) => {
      const earlier = assistantMessage("cut", 2000);
      if (kind === "posted") {
        earlier.blocks.push(
          savedToolCall("post", "traycer_reply", 2100, {
            detail: "",
            stamps: {
              agentMessageSend: {
                receiverAgentId: COURIER_PERSON_RECIPIENT,
                message: "Received",
                expectReply: false,
                responseId: null,
              },
            },
          }),
        );
      } else if (kind !== "no words") {
        earlier.blocks.push(textBlock("answer", 2100, "First part"));
      }
      const stop = turnStoppedEvent("resume", 4000);
      const { result } = renderHook(() =>
        useRenderedMessages(
          {
            ...BINDING,
            messages: [
              userMessage(kind === "different message" ? "other" : "m1"),
              earlier,
              ...(kind === "different message"
                ? [{ ...userMessage("m1"), timestamp: 2500 }]
                : []),
              ...(hasRow ? [assistantMessage("resume", 3000)] : []),
            ],
            events: [
              {
                ...stop,
                eventId: "interrupted",
                type: "turn.interrupted",
                turnId: "cut",
                messageId: null,
                timestamp: 2200,
                metadata: null,
                message: null,
              },
              stop,
            ],
            rowContext: {},
            pendingUserMessages: [],
            withdrawnMessageId: null,
            liveAssistantMessage: null,
            activeTurn: null,
            runStatus: "idle",
            setupCardWindows: [],
          },
          displayContext,
        ),
      );
      const row = result.current.find((item) => item.stopped);
      if (!row) throw new Error("Missing stopped row");
      render(
        <ChatMessage
          message={row}
          actions={null}
          backgroundToolBlockIds={new Set()}
          nextStepActions={null}
        />,
      );
      expect(screen.getByRole("status").textContent).toBe(label);
    },
  );

  it('renders "Stopped before responding" from a settled event with no assistant record', () => {
    const { result } = renderHook(() =>
      useRenderedMessages(
        {
          messages: [userMessage("m1")],
          events: [turnStoppedEvent("turn-pre-setup", 10_500)],
          rowContext: {},
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          setupCardWindows: [],
          ...BINDING,
        },
        displayContext,
      ),
    );

    const assistantRow = result.current.find((row) => row.role === "assistant");
    if (assistantRow === undefined) {
      throw new Error("expected an event-only stopped assistant boundary");
    }

    render(
      <ChatMessage
        message={assistantRow}
        actions={null}
        backgroundToolBlockIds={new Set()}
        nextStepActions={null}
      />,
    );

    expect(
      screen.getByRole("status", { name: "Stopped before responding" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Stopped ·/ })).toBeNull();
  });

  it('renders "Stopped · {whole-turn elapsed}" plus unchanged copy/fork controls for a [text, steer] stopped turn that DID produce output', () => {
    const clipboard = installClipboardMock();
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 13_000,
      blocks: [
        textBlock("block-1", 11_000, "Working on it"),
        steerBlock("block-2", "steer-msg-1", 13_000),
      ],
    };

    const { result } = renderHook(() =>
      useRenderedMessages(
        {
          messages: [userMessage("m1"), assistant],
          events: [turnStoppedEvent("turn-1", 13_000)],
          rowContext: {},
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          setupCardWindows: [],
          ...BINDING,
        },
        displayContext,
      ),
    );

    const assistantRows = result.current.filter(
      (row) => row.role === "assistant",
    );
    expect(assistantRows).toHaveLength(2);

    render(
      <>
        {assistantRows.map((row) => (
          <ChatMessage
            key={row.id}
            message={row}
            actions={FORK_ACTION}
            backgroundToolBlockIds={new Set()}
            nextStepActions={null}
          />
        ))}
      </>,
    );

    // The turn's true duration (13_000 - 10_000 = 3000ms) renders as "3s" -
    // exactly the boundary this test guards: the pre-fix ordering-only
    // `startedAt + 1` anchor made this "2s" (formatWorkedFor floors seconds).
    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toBe("Stopped · 3s");
    expect(
      footer.querySelector('[data-testid="assistant-stop-badge"]'),
    ).not.toBeNull();
    expect(footer.querySelector("span.text-destructive")?.textContent).toBe(
      "Stopped",
    );
    expect(
      screen.queryByTestId("assistant-stopped-before-responding"),
    ).toBeNull();
    expect(screen.getByTestId("assistant-fork-chat")).not.toBeNull();

    // The copy control renders on the boundary row (its own segments are
    // empty) and copies the turn's actual assistant text, sourced from the
    // text chunk above the steer bubble.
    const copyButton = screen.getByTestId("assistant-reply-copy");
    fireEvent.click(copyButton);
    expect(clipboard.writeText).toHaveBeenCalledWith("Working on it");
  });

  it('renders "Stopped before responding" for a [steer]-only stopped turn with no output anywhere', () => {
    const assistant = {
      ...assistantMessage("turn-1", 10_000),
      timestamp: 10_500,
      blocks: [steerBlock("block-1", "steer-msg-1", 10_500)],
    };

    const { result } = renderHook(() =>
      useRenderedMessages(
        {
          messages: [userMessage("m1"), assistant],
          events: [turnStoppedEvent("turn-1", 10_500)],
          rowContext: {},
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          setupCardWindows: [],
          ...BINDING,
        },
        displayContext,
      ),
    );

    const assistantRows = result.current.filter(
      (row) => row.role === "assistant",
    );
    expect(assistantRows).toHaveLength(1);

    render(
      <ChatMessage
        message={assistantRows[0]}
        actions={FORK_ACTION}
        backgroundToolBlockIds={new Set()}
        nextStepActions={null}
      />,
    );

    const note = screen.getByTestId("assistant-stopped-before-responding");
    expect(note.textContent).toBe("Stopped before responding");
    expect(note.classList.contains("text-destructive")).toBe(true);
    expect(
      note.querySelector('[data-testid="assistant-stop-badge"]'),
    ).not.toBeNull();
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });
});

function replySend(id: string, at: number, status: "completed" | "errored") {
  return savedToolCall(id, "traycer_reply", at, {
    detail: "",
    stamps: {
      status,
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: status === "completed" ? "First part." : "Unsent draft.",
        expectReply: false,
        responseId: null,
      },
    },
  });
}

describe.each(["completed", "stopped"])("%s turn reply", (ending) => {
  afterEach(() => installSpeech(null));

  const first = replySend("first", 11_000, "completed");
  const steer = steerBlock("steer", "s1", 12_000);
  const again = replySend("again", 13_000, "completed");
  const hiddenRetry: Extract<Message, { role: "assistant" }>["blocks"][number] =
    {
      type: "error",
      blockId: "retry",
      timestamp: 13_000,
      status: "completed",
      message: "The retry ended.",
      recoverable: true,
      code: RETRY_ENDED_ERROR_CODE,
      failure: null,
    };
  const once = ["First part."];
  const twice = ["First part.", "First part."];
  const read = savedToolCall("read", "Read", 13_000, {
    detail: "tool",
    stamps: {},
  });

  it.each([
    {
      name: "text after a steer",
      blocks: [first, steer, textBlock("last", 13_000, "Second part.")],
      expected: ["First part.", "Second part."],
    },
    {
      name: "a tool after a steer",
      blocks: [first, steer, read],
      expected: once,
    },
    {
      name: "a failed send after a steer",
      blocks: [first, steer, replySend("failed", 13_000, "errored")],
      expected: once,
    },
    {
      name: "equal sends across a steer",
      blocks: [first, steer, again],
      expected: twice,
    },
    { name: "equal sends in one row", blocks: [first, again], expected: twice },
    {
      name: "a hidden retry after a steer",
      blocks: [first, steer, hiddenRetry],
      expected: once,
    },
    { name: "a trailing steer", blocks: [first, steer], expected: once },
  ])("copies and reads just this turn with $name", ({ blocks, expected }) => {
    const clipboard = installClipboardMock();
    const synth = createSynth([LOCAL_VOICE]);
    installSpeech(synth);
    const prior = assistantMessage("prior", 2000);
    prior.blocks.push(textBlock("previous", 2100, "Other turn."));
    const turn: Extract<Message, { role: "assistant" }> = {
      ...assistantMessage("answer", 10_000),
      sender: {
        ...ASSISTANT_SENDER,
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
      },
      timestamp: 14_000,
      blocks,
    };
    const stop = turnStoppedEvent("answer", 14_000);
    const start: ChatEvent = {
      ...stop,
      eventId: "start",
      type: "turn.started",
      timestamp: 10_000,
      message: null,
      metadata: null,
      severity: "info",
    };
    const end: ChatEvent =
      ending === "stopped"
        ? stop
        : {
            ...start,
            eventId: "end",
            type: "turn.completed",
            timestamp: 14_000,
          };
    const { result } = renderHook(() =>
      useRenderedMessages(
        {
          ...BINDING,
          messages: [userMessage("m1"), prior, turn],
          events: [start, end],
          rowContext: {},
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          setupCardWindows: [],
        },
        displayContext,
      ),
    );
    const rows = result.current.filter(
      (row) => row.role === "assistant" && row.turnId === "answer",
    );
    render(
      <>
        {rows.map((row) => (
          <ChatMessage
            key={row.id}
            message={row}
            actions={FORK_ACTION}
            backgroundToolBlockIds={new Set()}
            nextStepActions={null}
          />
        ))}
      </>,
    );
    expect(screen.getAllByText("First part.")).toHaveLength(
      expected.filter((text) => text === "First part.").length,
    );
    fireEvent.click(screen.getByTestId("assistant-reply-copy"));
    fireEvent.click(screen.getByTestId("assistant-reply-read-aloud"));
    act(() => synth.finishAll());
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(
      expected.join("\n\n"),
    );
    expect(synth.spoken.map((part) => part.text).join(" ")).toBe(
      expected.join(" "),
    );
  });
});
