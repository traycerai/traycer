import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  CHAT_ANCHOR_SETTLE_FALLBACK_MS,
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import {
  CourierOldHistoryContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  listItemShellFor,
  settleLegendList,
} from "./legend-list-test-environment";
import { makeMessageAt } from "./chat-message-fixtures";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

const EPIC_ID = "epic-fold";
const HOST = "host-fold";
const BOT = "bot-fold";

function sendTool(id: string, message: string): ToolSegment {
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
      message,
      responseId: `${id}-response`,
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

/**
 * An old chat's conversation in the bubble view's list: the real `ChatMessages`
 * with its real rows, under the courier skin and the chat's recorded old
 * history. Unfolded, the whole old conversation is drawn classic; once the
 * person writes again it folds into one block, and every row from her message
 * down is a bubble.
 */

interface SceneProps {
  readonly scrollRequest: ChatMessageScrollRequest | null;
  readonly oldHistory: ChatOldHistory | null;
  readonly messages: readonly ChatMessage[];
}

function Scene(props: SceneProps): ReactElement {
  const drillIn = useSubagentDrillIn(true);
  return (
    <CourierSkinContext value>
      <CourierOldHistoryContext value={props.oldHistory}>
        <CourierConversationScope
          taskId={EPIC_ID}
          chatId={BOT}
          sessionHostId={HOST}
          messageInput
          loaded
          messages={props.messages}
          transcriptWindow={null}
        >
          <div
            data-chat-keyboard-scroll-scope
            data-active="true"
            data-group-id="pane-fold"
            style={{ height: 700, width: 800 }}
          >
            <ChatMessages
              taskTitle="Old bot"
              taskId={BOT}
              epicId={EPIC_ID}
              hostId={HOST}
              payerHostId={HOST}
              messages={props.messages}
              transcriptWindow={null}
              onVisibleOrdinalRangeChange={() => undefined}
              onFindReadOrdinalChange={() => undefined}
              baselineEpoch={0}
              hydrationSequence={0}
              coldRewrittenMessageIds={new Set()}
              backgroundItems={undefined}
              getMessageActions={() => null}
              nextStepActions={null}
              instanceId="instance-fold"
              visible
              systemOverlayActive={false}
              scrollRequest={props.scrollRequest}
              onScrollRequestSettled={null}
              onReaderMoved={null}
              layoutHandleRef={null}
              composerOverlayHeight={80}
              subagentDrillIn={drillIn}
            />
          </div>
        </CourierConversationScope>
      </CourierOldHistoryContext>
    </CourierSkinContext>
  );
}

function userRow(
  index: number,
  content: string,
  createdAt: number,
): ChatMessage {
  return { ...makeMessageAt(index, "user", createdAt), content };
}

function proseRow(
  index: number,
  prose: string,
  createdAt: number,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    completedAt: running ? null : createdAt + 1,
    runState: running ? "running" : null,
    segments: [
      {
        id: `prose-${String(index)}`,
        kind: "text",
        markdown: prose,
        isStreaming: running,
      },
    ],
  };
}

function bubbleRow(
  index: number,
  text: string,
  createdAt: number,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    completedAt: running ? null : createdAt + 1,
    runState: running ? "running" : null,
    segments: [sendTool(`send-${String(index)}`, text)],
  };
}

/** Her first message since the update is `message-2`; every row before it is old. */
const HER_MESSAGE = "message-2";
const CUT_AT = 5_000;
const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };
const FOLDED: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_MESSAGE,
  at: CUT_AT,
};

const OLD_ROWS: readonly ChatMessage[] = [
  userRow(0, "Old question", 100),
  proseRow(1, "Old answer prose", 200, false),
];
const TRANSCRIPT: readonly ChatMessage[] = [
  ...OLD_ROWS,
  userRow(2, "Her new message", CUT_AT),
  bubbleRow(3, "New bubble reply", 5_100, false),
];

interface Mounted {
  readonly update: (patch: Partial<SceneProps>) => void;
}

function mount(initial: SceneProps): Mounted {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "Old bot",
      userId: "me",
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  const client = new QueryClient();
  const jsx = (props: SceneProps): ReactNode => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <Scene {...props} />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
  let current = initial;
  const result = render(jsx(current));
  return {
    update: (patch) => {
      current = { ...current, ...patch };
      result.rerender(jsx(current));
    },
  };
}

function scene(
  oldHistory: ChatOldHistory | null,
  messages: readonly ChatMessage[],
): SceneProps {
  return { oldHistory, messages, scrollRequest: null };
}

function rowOf(messageId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"][data-row-key]`,
  );
}

/** The list's own container of a row: the node the list keeps while the row inside it is redrawn. */
function shellOf(messageId: string): HTMLElement | null {
  const row = rowOf(messageId);
  return row === null ? null : listItemShellFor(row);
}

function foldToggle(): HTMLElement {
  return within(screen.getByTestId("old-history-fold")).getByRole("button");
}

async function settle(): Promise<void> {
  await settleLegendList();
}

async function scrollAwayFromEnd(): Promise<void> {
  const node = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    node.scrollTop = 0;
    fireEvent.scroll(node);
    await advanceLegendListFrames(1);
  });
}

function newReplyPillShown(): boolean {
  const pill = screen.queryByRole("button", { name: "Scroll to end" });
  return pill !== null && /new reply/i.test(pill.textContent);
}

beforeEach(() => {
  installLegendListTestClock();
  installLegendListViewportMetrics();
  useKeybindingStore.setState({ bindings: getDefaultBindings() });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsStore.setState({ quoteReplyEnabled: false });
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
});

describe("an old chat with nothing sent since", () => {
  it("draws every row classic: the bot's prose answers are present and nothing is folded", async () => {
    mount(scene(UNFOLDED, OLD_ROWS));
    await settle();

    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });

  it("is what the conversation would otherwise project away: with no old history the prose is not drawn", async () => {
    mount(scene(null, OLD_ROWS));
    await settle();

    expect(screen.queryByText("Old answer prose")).toBeNull();
  });

  it("shows the turn rail, as the classic view does", async () => {
    mount(scene(UNFOLDED, OLD_ROWS));
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();
  });

  it("shows no turn rail for a chat drawn as a conversation", async () => {
    mount(scene(null, TRANSCRIPT));
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();
  });
});

describe("an old chat once the person writes again", () => {
  it("replaces the old rows with one fold, without remounting the list", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();
    const scroller = screen.getByTestId("chat-messages-scroll");
    const content = scroller.firstElementChild;
    expect(screen.queryByText("Old answer prose")).not.toBeNull();

    view.update({ oldHistory: FOLDED });
    await settle();

    expect(screen.getByTestId("chat-messages-scroll")).toBe(scroller);
    expect(scroller.firstElementChild).toBe(content);
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(screen.getByTestId("old-history-fold").textContent).toContain(
      "Earlier conversation",
    );
    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.queryByText("Old question")).toBeNull();
    expect(screen.queryByText("New bubble reply")).not.toBeNull();
  });

  it("keeps the rows below the cut in the DOM they have when the fold opens and closes", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    const belowCut = shellOf("message-3");
    expect(belowCut).not.toBeNull();

    fireEvent.click(foldToggle());
    await settle();
    expect(shellOf("message-3")).toBe(belowCut);

    fireEvent.click(foldToggle());
    await settle();
    expect(shellOf("message-3")).toBe(belowCut);
  });

  it("opens the old rows, classic, when the fold is pressed, and closes them when it is pressed again", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();

    fireEvent.click(foldToggle());
    await settle();
    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(screen.queryByText("Old question")).not.toBeNull();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);

    fireEvent.click(foldToggle());
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
  });

  it("draws the rows from her message down as bubbles", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    expect(screen.queryByText("New bubble reply")).not.toBeNull();
    const bubbleRowNode = rowOf("message-3");
    expect(bubbleRowNode).not.toBeNull();
    if (bubbleRowNode === null) return;
    expect(
      within(bubbleRowNode).queryAllByTestId("courier-bubble-line").length,
    ).toBeGreaterThan(0);
  });

  it("draws the old rows classic when opened: no bubble, and no thread action on them, while a bubble below offers one", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    fireEvent.click(foldToggle());
    await settle();

    const oldAnswer = rowOf("message-1");
    const oldQuestion = rowOf("message-0");
    const bubble = rowOf("message-3");
    if (oldAnswer === null || oldQuestion === null || bubble === null) {
      throw new Error("a row is not drawn");
    }
    for (const row of [oldAnswer, oldQuestion]) {
      expect(within(row).queryAllByTestId("courier-bubble-line")).toHaveLength(
        0,
      );
      expect(
        within(row).queryByRole("button", { name: "Create thread" }),
      ).toBeNull();
    }
    expect(
      within(bubble).queryByRole("button", { name: "Create thread" }),
    ).not.toBeNull();
  });

  it("never folds a send still on its way, whatever its own clock says", async () => {
    const pending: ChatMessage = {
      ...userRow(4, "Sending now", 1),
      statusLabel: "Pending",
    };
    mount(scene(FOLDED, [...TRANSCRIPT, pending]));
    await settle();

    expect(screen.queryByText("Sending now")).not.toBeNull();
    expect(screen.queryByText("Old answer prose")).toBeNull();
  });

  it("opens the fold when a cross-tile jump names a message it holds, and then lands on it", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old answer prose")).toBeNull();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-1",
        blockId: null,
        requestId: 7,
      },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old answer prose")).not.toBeNull();
    expect(rowOf("message-1")).not.toBeNull();
  });

  it("opens the fold when a jump to a boundary names a row it holds", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(screen.queryByText("Old question")).toBeNull();

    view.update({
      scrollRequest: { kind: "boundary", rowId: "message-0", requestId: 8 },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old question")).not.toBeNull();
  });

  it("leaves the fold closed for a jump to a row below the cut", async () => {
    const view = mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-3",
        blockId: null,
        requestId: 9,
      },
    });
    await settle();
    await act(async () => {
      await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
    });

    expect(screen.queryByText("Old answer prose")).toBeNull();
    expect(screen.queryByText("New bubble reply")).not.toBeNull();
  });
});

describe("the scroll-to-end pill with an old turn finishing inside a closed fold", () => {
  const RUNNING_OLD: readonly ChatMessage[] = [
    userRow(0, "Old question", 100),
    proseRow(1, "Old answer prose", 200, true),
    userRow(2, "Her new message", CUT_AT),
  ];
  const FINISHED_OLD: readonly ChatMessage[] = [
    userRow(0, "Old question", 100),
    proseRow(1, "Old answer prose", 200, false),
    userRow(2, "Her new message", CUT_AT),
  ];

  it("gives no 'New reply' for a turn that completes in the closed fold", async () => {
    const view = mount(scene(FOLDED, RUNNING_OLD));
    await settle();
    await scrollAwayFromEnd();

    view.update({ messages: FINISHED_OLD });
    await settle();

    expect(newReplyPillShown()).toBe(false);
  });

  it("gives 'New reply' for the same completion once the fold is open and the turn is on screen", async () => {
    const view = mount(scene(FOLDED, RUNNING_OLD));
    await settle();
    fireEvent.click(foldToggle());
    await settle();
    await scrollAwayFromEnd();

    view.update({ messages: FINISHED_OLD });
    await settle();

    expect(newReplyPillShown()).toBe(true);
  });
});
