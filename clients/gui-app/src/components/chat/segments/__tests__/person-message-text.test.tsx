/**
 * A bot's message to the person in the Detailed view is the bot's own words as
 * plain text: no card, header, time or chevron. What the card said besides the
 * words stays as small lines beneath, only when there is something to say.
 * A message to an agent, and the row variant, keep the card.
 */
import {
  cleanup,
  render as rtlRender,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { AgentMessageDelivery } from "@traycer/protocol/persistence/epic/content-blocks";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { chatFindA2ASendBodyUnitId } from "@/components/chat/chat-find-projection";
import { a2aSendDeliveryView } from "@/components/chat/segments/a2a-send-delivery";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { ChatRowSendRecordContext } from "@/components/chat/chat-row-turn-context";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import { CourierReactionsContext } from "@/components/courier/courier-reactions-context";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { SPOKEN_TEXT_ATTR } from "@/lib/speech/spoken-reply-dom";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";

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
  // One entry for each ref asked, as the real selector answers.
  useRegisteredEpicLiveAgents: (refs: ReadonlyArray<unknown>) =>
    refs.map(() => null),
  useRegisteredEpicSessionHostId: () => null,
  useEpicAgentReference: (referenceId: string) =>
    referenceId === "agent-receiver-1"
      ? {
          id: "agent-receiver-1",
          parentId: null,
          title: "Reviewer",
          hostId: "host-1",
        }
      : null,
  useMaybeOpenEpicId: () => "epic-1",
}));

const openTask = vi.hoisted(() => ({
  /** The open task's real session, held by every test. */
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

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "active-host-1",
}));

vi.mock(
  "@/lib/attachments/use-attachment-blob-src",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/attachments/use-attachment-blob-src")
    >()),
    useChatAttachmentBlobSrc: () => ({
      status: "ready",
      src: "blob:http://localhost/plot",
      mediaType: "image/png",
    }),
  }),
);

const SEGMENT_ID = "person-message-1";
const TOOL_NAME = "traycer_a2a/traycer_send_message";
const MESSAGE =
  "I **finished** the change; see [the diff](https://example.com).";
const REFUSAL_SENTENCE =
  "not reachable from this host: host h-1 belongs to someone else";

interface SendOptions {
  readonly image?: string;
  readonly receiver?: string;
  readonly variant?: "card" | "row";
  readonly error?: string | null;
  readonly isStreaming?: boolean;
  readonly endState?: "superseded" | "interrupted" | null;
  readonly expectReply?: boolean;
  readonly delivery?: AgentMessageDelivery | null;
}

function render(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return rtlRender(
    <QueryClientProvider client={queryClient}>
      <ChatExpansionTestProviders tileInstanceId="person-message-test-tile">
        {ui}
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

function sendElement(options: SendOptions): ReactNode {
  const receiver = options.receiver ?? COURIER_PERSON_RECIPIENT;
  const expectReply = options.expectReply ?? false;
  const error = options.error ?? null;
  const settled = error === null ? "completed" : "errored";
  const input = {
    toAgentId: receiver,
    message: MESSAGE,
    responseId: null,
    expectReply,
  };
  return (
    <ToolSegment
      headerFindUnitId={null}
      id={SEGMENT_ID}
      toolName={TOOL_NAME}
      inputSummary={deriveToolInputSummary(TOOL_NAME, input)}
      inputDetail={deriveToolInputDetail(TOOL_NAME, input)}
      assistantImageContext={
        options.image
          ? {
              epicId: "epic-1",
              chatId: "chat-1",
              resolutions: [
                {
                  messageId: "assistant-1",
                  entry: {
                    source: options.image,
                    canonicalSource: "/tmp/plot here.png",
                    state: "resolved",
                    attachmentHash: "a".repeat(64),
                    mediaType: "image/png",
                    width: 1,
                    height: 1,
                  },
                },
              ],
              deduplicatedTargetsBySource: new Map(),
            }
          : undefined
      }
      imageResults={[]}
      status={options.isStreaming === true ? "streaming" : settled}
      error={error}
      agentMessageSend={{
        receiverAgentId: receiver,
        message: options.image ? `![plot](${options.image})` : MESSAGE,
        responseId: null,
        expectReply,
      }}
      managedCommand={null}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      skillChange={null}
      agentMessageReceipt={null}
      agentMessageDelivery={options.delivery ?? null}
      isStreaming={options.isStreaming ?? false}
      endState={options.endState ?? null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={1_700_000_000_000}
      durationMs={null}
      variant={options.variant ?? "card"}
    />
  );
}

function renderSend(options: SendOptions) {
  return render(sendElement(options));
}

function delivery(state: AgentMessageDelivery["state"]): AgentMessageDelivery {
  return {
    targetHostId: "host-2",
    eventId: "evt-1",
    state,
    targetHostOffline: false,
  };
}

/** The children of `element` a sighted reader sees: not the screen-reader-only ones. */
function visibleChildren(element: HTMLElement): HTMLElement[] {
  return [...element.children].filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && !child.classList.contains("sr-only"),
  );
}

function root(): HTMLElement {
  return screen.getByTestId("person-message-text");
}

beforeEach(() => {
  warmEpic("epic-1", []);
  openTask.handle = __getOpenEpicRegistryForTests().peek("epic-1");
});

afterEach(() => {
  useToolOpenStore.getState().reset("default");
  cleanup();
  openTask.handle = null;
  coolAllEpics();
});

describe("a message to the person, in the card variant", () => {
  it("renders a local picture from the reply's saved attachment in Detailed", async () => {
    renderSend({ image: "file:///tmp/plot%20here.png" });
    const picture = await within(root()).findByRole("img", { name: "plot" });
    expect(picture.getAttribute("src")).toBe("blob:http://localhost/plot");
  });

  it("is the message as plain text, with no card, header, time, chevron or copy button", () => {
    renderSend({});

    const text = root();
    expect(within(text).getByText("finished").tagName).toBe("STRONG");
    expect(
      within(text).getByRole("link", { name: "the diff" }).getAttribute("href"),
    ).toBe("https://example.com");
    // What is seen is the message and nothing else; the card's words for a
    // screen reader are there, unseen.
    expect(visibleChildren(text).map((child) => child.textContent)).toEqual([
      "I finished the change; see the diff.",
    ]);
    expect(screen.queryByText("Message to you")).toBeNull();
    expect(screen.queryByRole("button", { name: /Sent message/ })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
    // No card around it: nothing here carries a border, and the sr-only
    // "Sent message" label of the card is not drawn.
    expect(text.className).not.toContain("border");
    expect(text.querySelector('[class*="border"]')).toBeNull();
  });

  it("is read aloud with the turn, found by the chat's find, and quotable", () => {
    renderSend({});

    const spoken = root().querySelector(`[${SPOKEN_TEXT_ATTR}]`);
    if (spoken === null) throw new Error("expected the spoken text wrapper");
    expect(spoken.getAttribute("data-chat-find-unit")).toBe(
      chatFindA2ASendBodyUnitId(SEGMENT_ID),
    );
    expect(spoken.className).toContain("text-ui");
    expect(spoken.className).toContain("leading-7");
    expect(
      spoken.querySelector(".md-prose")?.hasAttribute("data-quotable"),
    ).toBe(true);
  });
});

describe("what a screen reader is told of a message to the person", () => {
  function srLabelOf(): HTMLElement {
    const label = root().querySelector(".sr-only");
    if (!(label instanceof HTMLElement)) throw new Error("expected a label");
    return label;
  }

  it("is that it was sent, in words only a screen reader gets", () => {
    renderSend({ delivery: delivery("delivered") });

    expect(srLabelOf().textContent).toBe("Sent message");
    expect(srLabelOf().classList.contains("sr-only")).toBe(true);
    expect(root().querySelectorAll(".sr-only")).toHaveLength(1);
  });

  it("is that it was sent when the send carries no delivery at all", () => {
    renderSend({});

    expect(srLabelOf().textContent).toBe("Sent message");
  });

  it.each(["expired", "failed"] as const)(
    "is the delivery's own words when it is %s, not that it was sent",
    (state) => {
      renderSend({ delivery: delivery(state) });

      const expected = a2aSendDeliveryView(delivery(state), null)?.srLabel;
      expect(expected).toBe("Undelivered message");
      expect(srLabelOf().textContent).toBe(expected);
      expect(within(root()).queryByText("Sent message")).toBeNull();
    },
  );

  it.each([
    [
      "refused",
      `traycer_send_message failed: ${REFUSAL_SENTENCE}`,
      "Undelivered message",
    ],
    ["failed", "the host dropped the call", "Failed message"],
  ])("is not that it was sent when the send %s", (_name, error, label) => {
    renderSend({ error });

    expect(srLabelOf().textContent).toBe(label);
  });

  it("adds no visible words: the plain text reads as the message alone", () => {
    renderSend({ delivery: delivery("delivered") });

    const [words, ...others] = visibleChildren(root());
    expect(words.textContent).toBe("I finished the change; see the diff.");
    expect(others).toEqual([]);
    expect(root().textContent).toBe(
      "Sent messageI finished the change; see the diff.",
    );
  });
});

describe("what a message to the person says beyond its words", () => {
  it("says nothing for a settled, delivered send", () => {
    renderSend({ delivery: delivery("delivered") });

    // The words, plus the screen-reader label, and nothing else: no status,
    // note, refusal or error line.
    expect(root().children).toHaveLength(2);
    expect(visibleChildren(root())).toHaveLength(1);
  });

  it("shows a live pulse while it is still sending", () => {
    renderSend({ isStreaming: true });

    expect(within(root()).getByLabelText("Tool running")).toBeTruthy();
    expect(within(root()).queryByText(/^error$/i)).toBeNull();
  });

  it("shows the error badge and the error text when the send failed", () => {
    renderSend({ error: "the host dropped the call" });

    expect(within(root()).getByText(/^error$/i)).toBeTruthy();
    expect(within(root()).getByTestId("person-message-error").textContent).toBe(
      "the host dropped the call",
    );
    expect(within(root()).queryByLabelText("Tool running")).toBeNull();
  });

  it("shows a refusal as its sentence, with no error badge and no error text", () => {
    renderSend({ error: `traycer_send_message failed: ${REFUSAL_SENTENCE}` });

    expect(within(root()).getByTestId("a2a-send-refusal").textContent).toBe(
      REFUSAL_SENTENCE,
    );
    expect(within(root()).queryByText(/^error$/i)).toBeNull();
    expect(within(root()).queryByTestId("person-message-error")).toBeNull();
  });

  it.each(["expired", "failed"] as const)(
    "shows the not delivered badge and its note when delivery %s",
    (state) => {
      renderSend({ delivery: delivery(state) });

      expect(within(root()).getByText("not delivered")).toBeTruthy();
      expect(within(root()).getByText(/^Not delivered:/)).toBeTruthy();
    },
  );

  it("shows the badge once, not beside an error badge, when a failed send also carries an error", () => {
    renderSend({
      delivery: delivery("failed"),
      error: "the host dropped the call",
    });

    expect(within(root()).queryByText("not delivered")).toBeNull();
    expect(within(root()).getAllByText(/^error$/i)).toHaveLength(1);
  });

  it("notes that a reply is expected", () => {
    renderSend({ expectReply: true });

    expect(within(root()).getByText("Reply expected")).toBeTruthy();
  });

  it.each([
    ["refused", { error: `traycer_send_message failed: ${REFUSAL_SENTENCE}` }],
    ["failed", { error: "the host dropped the call" }],
    ["not delivered", { delivery: delivery("failed") }],
  ])("expects no reply to a message that was %s", (_name, options) => {
    renderSend({ expectReply: true, ...options });

    expect(within(root()).queryByText("Reply expected")).toBeNull();
  });

  it.each([
    { endState: "superseded", label: "superseded" },
    { endState: "interrupted", label: "stopped" },
  ] as const)(
    "shows the $label badge when the send ended $endState",
    ({ endState, label }) => {
      renderSend({ endState });

      expect(within(root()).getByText(label)).toBeTruthy();
    },
  );
});

describe("what keeps its card", () => {
  it("draws a message to an agent as the card that names its receiver", () => {
    renderSend({ receiver: "agent-receiver-1" });

    expect(screen.queryByTestId("person-message-text")).toBeNull();
    expect(screen.getByText("to")).toBeTruthy();
    expect(screen.getByText("Reviewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sent message/ })).toBeTruthy();
  });

  it("draws a message to the person in a row as the row, not as plain text", () => {
    renderSend({ variant: "row" });

    expect(screen.queryByTestId("person-message-text")).toBeNull();
    expect(screen.getByText("Message to you")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sent message/ })).toBeTruthy();
  });
});

describe("the people's reactions to a message to the person", () => {
  const RECORD_ID = "record-1";
  const SEND_ROW: ChatMessage = {
    ...makeMessage(1, "assistant"),
    persistentMessageId: RECORD_ID,
    segments: [
      {
        id: SEGMENT_ID,
        kind: "tool",
        toolName: TOOL_NAME,
        inputSummary: null,
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: MESSAGE,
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
      },
    ],
  };

  function reaction(
    index: number,
    emoji: "❤️" | "🎉" | "👀",
    senderUserId: string | null,
    senderLabel: string | null,
  ): ChatMessage {
    return {
      ...makeMessage(index, "user"),
      structuredContent: personReactionContent({
        onMessageId: RECORD_ID,
        onBlockId: SEGMENT_ID,
        emoji,
      }),
      senderLabel,
      ...(senderUserId === null ? {} : { senderUserId }),
    };
  }

  function renderWithReactions(rows: ReadonlyArray<ChatMessage>): void {
    render(
      <CourierReactionsContext
        value={{
          reactions: pairCourierReactions([SEND_ROW, ...rows]),
          viewerUserId: "viewer",
          react: null,
        }}
      >
        <ChatRowSendRecordContext value={() => RECORD_ID}>
          {sendElement({})}
        </ChatRowSendRecordContext>
      </CourierReactionsContext>,
    );
  }

  function lines(): ReadonlyArray<string> {
    return screen
      .queryAllByTestId("courier-reaction-line")
      .map((line) => line.textContent);
  }

  it("says each person's reaction on a plain line under the message, the viewer's first", () => {
    renderWithReactions([
      reaction(2, "🎉", "ada", "Ada"),
      reaction(3, "👀", "grace", "Grace"),
      reaction(4, "❤️", null, null),
    ]);

    expect(lines()).toEqual([
      "You reacted with❤️",
      "Ada reacted with🎉",
      "Grace reacted with👀",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says nothing without a reaction", () => {
    renderWithReactions([]);

    expect(lines()).toEqual([]);
  });
});
