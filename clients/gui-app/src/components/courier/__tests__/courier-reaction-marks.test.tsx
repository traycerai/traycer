import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { CourierActionPlacementContext } from "@/components/courier/use-courier-action-room";
import { CourierActionLineContext } from "@/components/courier/use-courier-touch-line";
import {
  CourierBotReactionCallLine,
  CourierBotReactionMark,
  CourierPersonReactionMarks,
  CourierReactionPicker,
  CourierSendReactPicker,
  CourierPersonMessageReaction,
  CourierPersonReactionLines,
  CourierSendReactions,
} from "@/components/courier/courier-reaction-marks";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { ChatRowSendRecordContext } from "@/components/chat/chat-row-turn-context";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
} from "@/components/courier/courier-reactions-context";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { COURIER_REACTION_EMOJI } from "@/components/courier/courier-reactions";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";

/**
 * The reaction marks under a bubble, and the picker in a bot bubble's action
 * line. A mark's name is in the page for a screen reader; the person's own is
 * a button that takes it back where they may write, a picture where they may
 * not; everyone else's is a picture.
 */

afterEach(() => {
  cleanup();
});

describe("CourierBotReactionMark", () => {
  it("names the bot's reaction for a screen reader", () => {
    render(<CourierBotReactionMark emoji="👍" botName="Release helper" />);

    const mark = screen.getByRole("img", {
      name: "Release helper reacted with thumbs up",
    });
    expect(mark.textContent).toBe("👍");
  });

  it("draws nothing, and takes no room, without a reaction", () => {
    const { container } = render(
      <CourierBotReactionMark emoji={null} botName="Release helper" />,
    );

    expect(container.firstChild).toBeNull();
  });
});

describe("CourierBotReactionCallLine", () => {
  it("says what the bot reacted with, and that it took a reaction back", () => {
    const { rerender } = render(
      <CourierBotReactionCallLine messageId="person-1" emoji="👍" />,
    );
    expect(screen.getByTestId("courier-reaction-line").textContent).toContain(
      "Reacted to a message with",
    );

    rerender(<CourierBotReactionCallLine messageId="person-1" emoji={null} />);
    expect(screen.getByTestId("courier-reaction-line").textContent).toBe(
      "Took back its reaction to a message",
    );
  });

  it("draws nothing for an emoji outside the six, and names it nowhere", () => {
    const { container } = render(
      <CourierBotReactionCallLine messageId="person-1" emoji="🦄" />,
    );

    expect(container.firstChild).toBeNull();
    expect(document.body.textContent).not.toContain("🦄");
  });
});

type MarksProps = Parameters<typeof CourierPersonReactionMarks>[0];

function renderMarks(props: Omit<MarksProps, "onRemove">): RenderResult {
  return renderRemovableMarks({ ...props, onRemove: null });
}

function renderRemovableMarks(props: MarksProps): RenderResult {
  return render(
    <TooltipProvider>
      <CourierPersonReactionMarks {...props} />
    </TooltipProvider>,
  );
}

describe("CourierPersonReactionMarks", () => {
  it("draws the person's own reaction as a picture, not a control", () => {
    renderMarks({ own: "❤️", ownPending: false, others: [] });

    const mark = screen.getByRole("img", { name: "You reacted with heart" });
    expect(mark.getAttribute("data-testid")).toBe("courier-person-reaction");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("makes the person's own reaction a button that takes it back, handing over the pressed pill", () => {
    const onRemove = vi.fn();
    renderRemovableMarks({
      own: "❤️",
      ownPending: false,
      others: [],
      onRemove,
    });

    const mark = screen.getByRole("button", {
      name: "You reacted with heart. Remove",
    });
    fireEvent.click(mark);

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith(mark);
    expect(mark.getAttribute("data-pending")).toBeNull();
  });

  it("says sending on the button, and marks it pending, until the host stores it", () => {
    renderRemovableMarks({
      own: "❤️",
      ownPending: true,
      others: [],
      onRemove: () => undefined,
    });

    const mark = screen.getByRole("button", {
      name: "You reacted with heart, sending. Remove",
    });
    expect(mark.getAttribute("data-pending")).toBe("true");
  });

  it("says sending, and fades the mark, until the host stores the person's own", () => {
    const { rerender } = renderMarks({
      own: "❤️",
      ownPending: false,
      others: [],
    });
    const stored = screen.getByRole("img", { name: "You reacted with heart" });
    const storedLook = stored.className;

    rerender(
      <TooltipProvider>
        <CourierPersonReactionMarks
          own="❤️"
          ownPending
          others={[]}
          onRemove={null}
        />
      </TooltipProvider>,
    );

    const sending = screen.getByRole("img", {
      name: "You reacted with heart, sending",
    });
    expect(sending.className).not.toBe(storedLook);
    expect(sending.className).toContain("opacity-60");
    expect(storedLook).not.toContain("opacity-60");
  });

  it("names everyone else's reaction for who left it, in a picture each", () => {
    renderMarks({
      own: null,
      ownPending: false,
      others: [
        { userId: "ada", name: "Ada", emoji: "👀" },
        { userId: "grace", name: "Grace", emoji: "🎉" },
      ],
    });

    const pictures = screen.getAllByRole("img");
    expect(pictures.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Ada reacted with eyes",
      "Grace reacted with party popper",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says Someone for a reaction whose rows name no one", () => {
    renderMarks({
      own: null,
      ownPending: false,
      others: [{ userId: "ada", name: null, emoji: "❤️" }],
    });

    expect(
      screen.getByRole("img", { name: "Someone reacted with heart" }),
    ).not.toBeNull();
  });

  it("names who reacted in a hover as well", () => {
    renderMarks({
      own: null,
      ownPending: false,
      others: [{ userId: "ada", name: "Ada", emoji: "❤️" }],
    });

    // Focus, not hover: Radix honours it at once, where hover waits out a delay.
    const mark = screen.getByTestId("courier-other-reaction");
    expect(mark.getAttribute("tabindex")).toBe("0");
    fireEvent.focus(mark);

    expect(screen.getByRole("tooltip").textContent).toBe(
      "Ada reacted with heart",
    );
  });

  it("puts the person's own first, then the others'", () => {
    renderMarks({
      own: "✅",
      ownPending: false,
      others: [{ userId: "grace", name: "Grace", emoji: "😄" }],
    });

    const group = screen.getByTestId("courier-person-reactions");
    expect(
      Array.from(group.children).map((child) =>
        child.getAttribute("aria-label"),
      ),
    ).toEqual(["You reacted with check mark", "Grace reacted with smile"]);
  });

  it("draws nothing, and takes no room, without a reaction", () => {
    const { container } = renderMarks({
      own: null,
      ownPending: false,
      others: [],
    });

    expect(container.firstChild).toBeNull();
  });
});

function toolSegment(id: string, extra: Partial<ToolSegment>): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_react",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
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
    ...extra,
  };
}

function valueFor(rows: ReadonlyArray<ChatMessage>): CourierReactionsValue {
  return valueReacting(rows, null);
}

function valueReacting(
  rows: ReadonlyArray<ChatMessage>,
  react: CourierReactionsValue["react"],
): CourierReactionsValue {
  return {
    reactions: pairCourierReactions(rows),
    viewerUserId: "viewer",
    react,
  };
}

const SEND_ROWS: ReadonlyArray<ChatMessage> = [
  {
    ...makeMessage(1, "assistant"),
    persistentMessageId: "record-1",
    segments: [
      toolSegment("block-1", {
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: "Hello",
          responseId: null,
          expectReply: false,
        },
      }),
    ],
  },
];

const ON_SEND = { onMessageId: "record-1", onBlockId: "block-1" } as const;

function reactionRow(
  index: number,
  emoji: "❤️" | "🎉" | null,
  senderUserId: string | null,
  extra: Partial<ChatMessage>,
): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    structuredContent: personReactionContent({ ...ON_SEND, emoji }),
    ...(senderUserId === null ? {} : { senderUserId }),
    ...extra,
  };
}

describe("the marks under a bot's bubble, from the chat's reactions", () => {
  function renderBubble(
    reactionRows: ReadonlyArray<ChatMessage>,
    record: string,
  ): void {
    render(
      <TooltipProvider>
        <CourierReactionsContext
          value={valueFor([...SEND_ROWS, ...reactionRows])}
        >
          <ChatRowSendRecordContext value={() => record}>
            <CourierSendReactions blockId="block-1" />
          </ChatRowSendRecordContext>
        </CourierReactionsContext>
      </TooltipProvider>,
    );
  }

  it("draws the viewer's own first, sending while its row says Sending, then another person's by name", () => {
    renderBubble(
      [
        reactionRow(2, "🎉", "ada", { senderLabel: "Ada" }),
        reactionRow(3, "❤️", null, { statusLabel: "Sending" }),
      ],
      "record-1",
    );

    expect(
      Array.from(screen.getByTestId("courier-person-reactions").children).map(
        (child) => child.getAttribute("aria-label"),
      ),
    ).toEqual([
      "You reacted with heart, sending",
      "Ada reacted with party popper",
    ]);
  });

  it("draws the viewer's own as stored once its row no longer says Sending", () => {
    renderBubble(
      [reactionRow(2, "❤️", null, { statusLabel: null })],
      "record-1",
    );

    expect(
      screen.getByRole("img", { name: "You reacted with heart" }),
    ).not.toBeNull();
  });

  it("takes a reaction a person cleared away", () => {
    renderBubble(
      [reactionRow(2, "❤️", null, {}), reactionRow(3, null, null, {})],
      "record-1",
    );

    expect(screen.queryByTestId("courier-person-reactions")).toBeNull();
  });

  it("draws a row that names the signed-in person as their own", () => {
    renderBubble([reactionRow(2, "🎉", "viewer", {})], "record-1");

    expect(
      screen.getByRole("img", { name: "You reacted with party popper" }),
    ).not.toBeNull();
  });

  it("draws nothing under a bubble of another record", () => {
    renderBubble([reactionRow(2, "❤️", null, {})], "record-2");

    expect(screen.queryByTestId("courier-person-reactions")).toBeNull();
  });
});

describe("CourierPersonMessageReaction", () => {
  const scope: CourierChatScope = {
    taskId: "task-1",
    chatId: "chat-1",
    hostId: null,
    botChatId: "chat-1",
    botName: "Release helper",
    botTitle: null,
    canCreateThread: false,
  };
  const rows: ReadonlyArray<ChatMessage> = [
    { ...makeMessage(1, "user"), id: "person-1" },
    {
      ...makeMessage(2, "assistant"),
      segments: [
        toolSegment("react-1", {
          personReaction: { messageId: "person-1", emoji: "👍" },
        }),
      ],
    },
  ];

  function renderUnder(skin: boolean, messageId: string): void {
    render(
      <CourierSkinContext value={skin}>
        <CourierChatScopeContext value={scope}>
          <CourierReactionsContext value={valueFor(rows)}>
            <CourierPersonMessageReaction messageId={messageId} />
          </CourierReactionsContext>
        </CourierChatScopeContext>
      </CourierSkinContext>,
    );
  }

  it("draws the bot's emoji under the message it reacted to", () => {
    renderUnder(true, "person-1");

    expect(
      screen.getByRole("img", {
        name: "Release helper reacted with thumbs up",
      }),
    ).not.toBeNull();
  });

  it("draws nothing under a message it did not react to, or outside a bot's conversation", () => {
    renderUnder(true, "person-2");
    expect(screen.queryByTestId("courier-bot-reactions")).toBeNull();
    cleanup();

    renderUnder(false, "person-1");
    expect(screen.queryByTestId("courier-bot-reactions")).toBeNull();
  });
});

describe("CourierPersonReactionLines", () => {
  it("says each person's reaction on a line of its own, the viewer's first", () => {
    render(
      <CourierPersonReactionLines
        own="❤️"
        others={[{ userId: "ada", name: "Ada", emoji: "🎉" }]}
      />,
    );

    expect(
      screen.getAllByTestId("courier-reaction-line").map((l) => l.textContent),
    ).toEqual(["You reacted with❤️", "Ada reacted with🎉"]);
  });

  it("draws nothing without a reaction", () => {
    const { container } = render(
      <CourierPersonReactionLines own={null} others={[]} />,
    );

    expect(container.firstChild).toBeNull();
  });
});

describe("taking your own reaction back by its pill", () => {
  const rows: ReadonlyArray<ChatMessage> = [
    {
      ...makeMessage(1, "assistant"),
      persistentMessageId: "record-1",
      segments: [
        toolSegment("block-1", {
          toolName: "mcp__traycer_a2a__traycer_send_message",
          agentMessageSend: {
            receiverAgentId: COURIER_PERSON_RECIPIENT,
            message: "Hello",
            responseId: null,
            expectReply: false,
          },
        }),
      ],
    },
    {
      ...makeMessage(2, "user"),
      structuredContent: personReactionContent({
        onMessageId: "record-1",
        onBlockId: "block-1",
        emoji: "❤️",
      }),
    },
  ];

  function renderBubble(react: CourierReactionsValue["react"]): void {
    render(
      <TooltipProvider>
        <CourierReactionsContext value={valueReacting(rows, react)}>
          <ChatRowSendRecordContext value={() => "record-1"}>
            <div data-testid="bubble">
              <CourierSendReactions blockId="block-1" />
              <CourierSendReactPicker blockId="block-1" />
            </div>
          </ChatRowSendRecordContext>
        </CourierReactionsContext>
      </TooltipProvider>,
    );
  }

  it("moves focus to that bubble's React button, and sends the clear", () => {
    const react = vi.fn();
    renderBubble(react);
    const pill = screen.getByRole("button", {
      name: "You reacted with heart. Remove",
    });
    pill.focus();

    fireEvent.click(pill);

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "React" }),
    );
    expect(react).toHaveBeenCalledWith({
      onMessageId: "record-1",
      onBlockId: "block-1",
      emoji: null,
    });
  });

  it("hands the focus back without opening React's label", () => {
    renderBubble(vi.fn());
    const pill = screen.getByRole("button", {
      name: "You reacted with heart. Remove",
    });
    pill.focus();

    fireEvent.click(pill);

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "React" }),
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("marks the React button with the send it belongs to", () => {
    renderBubble(vi.fn());

    expect(
      screen
        .getByRole("button", { name: "React" })
        .getAttribute("data-courier-react-trigger"),
    ).toBe("block-1");
  });
});

describe("CourierBotReactionCallLine: whose message", () => {
  function user(
    id: string,
    senderUserId: string | null,
    senderLabel: string | null,
  ): ChatMessage {
    return {
      ...makeMessage(1, "user"),
      id,
      senderLabel,
      ...(senderUserId === null ? {} : { senderUserId }),
    };
  }

  const rows: ReadonlyArray<ChatMessage> = [
    user("viewer-message", null, "You"),
    user("viewer-by-id-message", "viewer", "Me"),
    user("ada-message", "ada", "Ada"),
    user("nameless-message", "grace", null),
    user("blank-message", "bob", ""),
    {
      ...makeMessage(9, "assistant"),
      segments: [
        "viewer-message",
        "viewer-by-id-message",
        "ada-message",
        "nameless-message",
        "blank-message",
        "not-loaded-message",
      ].map((messageId, call) =>
        toolSegment(`react-${String(call)}`, {
          personReaction: { messageId, emoji: "👍" },
        }),
      ),
    },
  ];

  function lineFor(messageId: string, emoji: "👍" | null): string {
    render(
      <CourierReactionsContext value={valueFor(rows)}>
        <CourierBotReactionCallLine messageId={messageId} emoji={emoji} />
      </CourierReactionsContext>,
    );
    return screen.getByTestId("courier-reaction-line").textContent;
  }

  it.each([
    ["viewer-message", "Reacted to your message with👍"],
    ["viewer-by-id-message", "Reacted to your message with👍"],
    ["ada-message", "Reacted to Ada's message with👍"],
    ["nameless-message", "Reacted to a teammate's message with👍"],
    ["blank-message", "Reacted to a teammate's message with👍"],
    ["not-loaded-message", "Reacted to a message with👍"],
  ])("says %s: %s", (messageId, said) => {
    expect(lineFor(messageId, "👍")).toBe(said);
  });

  it.each([
    ["viewer-message", "Took back its reaction to your message"],
    ["ada-message", "Took back its reaction to Ada's message"],
    ["nameless-message", "Took back its reaction to a teammate's message"],
    ["not-loaded-message", "Took back its reaction to a message"],
  ])("says it took back its reaction to %s: %s", (messageId, said) => {
    expect(lineFor(messageId, null)).toBe(said);
  });
});

function openPicker(): void {
  fireEvent.click(screen.getByRole("button", { name: "React" }));
}

function renderPicker(
  current: Parameters<typeof CourierReactionPicker>[0]["current"],
  onPick: Parameters<typeof CourierReactionPicker>[0]["onPick"],
): void {
  render(
    <TooltipProvider>
      <CourierReactionPicker
        blockId="block-1"
        current={current}
        onPick={onPick}
      />
    </TooltipProvider>,
  );
  openPicker();
}

const NAMES = [
  "Thumbs up",
  "Eyes",
  "Check mark",
  "Party popper",
  "Heart",
  "Smile",
];

describe("CourierReactionPicker", () => {
  it("lists the six named reaction keys in order", () => {
    renderPicker(null, vi.fn());
    const items = screen.getAllByTestId("courier-reaction-choice");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(NAMES);
    expect(
      items.map((item) => item.querySelector("span[aria-hidden]")?.textContent),
    ).toEqual([...COURIER_REACTION_EMOJI]);
    expect(screen.getByTestId("courier-reaction-row")).not.toBeNull();
  });

  it("marks only the viewer's reaction pressed with a removal label", () => {
    renderPicker("🎉", vi.fn());
    const pressed = screen
      .getAllByTestId("courier-reaction-choice")
      .filter((item) => item.getAttribute("aria-pressed") === "true");
    expect(pressed.map((item) => item.getAttribute("aria-label"))).toEqual([
      "You reacted with party popper. Remove",
    ]);
  });

  it("picks another reaction", () => {
    const onPick = vi.fn();
    renderPicker("🎉", onPick);
    fireEvent.click(screen.getByRole("button", { name: "Heart" }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith("❤️");
  });

  it("takes back the current reaction when its pressed key is picked", () => {
    const onPick = vi.fn();
    renderPicker("👍", onPick);
    fireEvent.click(
      screen.getByRole("button", {
        name: "You reacted with thumbs up. Remove",
      }),
    );
    expect(onPick).toHaveBeenCalledExactlyOnceWith(null);
  });

  it.each(["picker", "Layout", "composer"] as const)(
    "keeps focus with %s when the message buttons move",
    async (from) => {
      vi.useFakeTimers();
      try {
        const draw = (position: "above" | "below") => (
          <TooltipProvider>
            <button type="button">Layout</button>
            <textarea aria-label="Message" />
            <CourierActionPlacementContext value={position}>
              <CourierReactionPicker
                blockId="block-1"
                current={null}
                onPick={vi.fn()}
              />
            </CourierActionPlacementContext>
          </TooltipProvider>
        );
        const view = render(draw("above"));
        const trigger = screen.getByRole("button", { name: "React" });
        const layout = screen.getByRole("button", { name: "Layout" });
        openPicker();
        const row = screen.getByTestId("courier-reaction-row");
        expect(row.contains(document.activeElement)).toBe(true);
        act(() => {
          if (from === "Layout") layout.focus();
          expect(row.isConnected).toBe(true);
          view.rerender(draw("below"));
        });
        const composer = screen.getByRole("textbox", { name: "Message" });
        if (from === "composer") composer.focus();
        // Radix returns focus on a timer after the popup unmounts.
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        expect(row.isConnected).toBe(false);
        const expected = { picker: trigger, Layout: layout, composer };
        expect(document.activeElement).toBe(expected[from]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("returns focus to React on Escape and after a pick", async () => {
    renderPicker(null, vi.fn());
    fireEvent.keyDown(screen.getByTestId("courier-reaction-row"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "React" }),
      ),
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("CourierReactionPicker on a touch screen", () => {
  function pressReact(offReason: string | null): void {
    render(
      <TooltipProvider>
        <CourierActionLineContext
          value={{ size: "icon-sm-touch", tooltipBoundary: null }}
        >
          <ChatSendOffReasonContext value={offReason}>
            <CourierReactionPicker
              blockId="block-1"
              current={null}
              onPick={vi.fn()}
            />
          </ChatSendOffReasonContext>
        </CourierActionLineContext>
      </TooltipProvider>,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "React" }), {
      button: 0,
    });
  }

  function toastTexts(): string[] {
    return toast
      .getToasts()
      .flatMap((entry) =>
        "title" in entry && typeof entry.title === "string"
          ? [entry.title]
          : [],
      );
  }

  it("opens a menu of the reactions at a press", () => {
    pressReact(null);

    expect(screen.getByRole("menu")).not.toBeNull();
    expect(screen.getAllByTestId("courier-reaction-choice")).toHaveLength(6);
  });

  it("opens no menu while sends are off, and says why at the press", () => {
    const toastsBefore = toastTexts().length;

    pressReact("Preparing Claude Code… 40%");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(toastTexts().slice(toastsBefore)).toEqual([
      "Preparing Claude Code… 40%",
    ]);
  });
});
