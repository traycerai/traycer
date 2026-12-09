import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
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
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import {
  advanceLegendListFrames,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  listItemShellFor,
  settleLegendList,
} from "./legend-list-test-environment";
import { makeMessageAt } from "./chat-message-fixtures";

/**
 * What the `chat-messages-old-history-*` suites share: a real `ChatMessages`
 * list with real rows under the bubble view's skin and an old chat's recorded
 * history, and the transcript of a bot made before bots in tasks. The suite
 * mocks `@/hooks/pr/use-owner-pr-references` itself, which `vi.mock` hoists.
 */

export const EPIC_ID = "epic-fold";
export const HOST = "host-fold";
export const BOT = "bot-fold";

export function sendTool(id: string, message: string): ToolSegment {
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

export interface SceneProps {
  readonly transcriptWindow: TranscriptWindow | null;
  readonly scrollRequest: ChatMessageScrollRequest | null;
  readonly oldHistory: ChatOldHistory | null;
  readonly messages: readonly ChatMessage[];
}

export function Scene(props: SceneProps): ReactElement {
  const drillIn = useSubagentDrillIn(true);
  // The windowed line reads a host connection these tests do not provide.
  const windowed = props.transcriptWindow !== null;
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
          transcriptWindow={props.transcriptWindow}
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
              hostId={windowed ? null : HOST}
              payerHostId={windowed ? null : HOST}
              messages={props.messages}
              transcriptWindow={props.transcriptWindow}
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

export function userRow(
  index: number,
  content: string,
  createdAt: number,
): ChatMessage {
  return { ...makeMessageAt(index, "user", createdAt), content };
}

export function proseRow(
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

export function bubbleRow(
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
export const HER_MESSAGE = "message-2";
export const CUT_AT = 5_000;
export const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };
export const FOLDED: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_MESSAGE,
  at: CUT_AT,
};

export const OLD_ROWS: readonly ChatMessage[] = [
  userRow(0, "Old question", 100),
  proseRow(1, "Old answer prose", 200, false),
];
export const TRANSCRIPT: readonly ChatMessage[] = [
  ...OLD_ROWS,
  userRow(2, "Her new message", CUT_AT),
  bubbleRow(3, "New bubble reply", 5_100, false),
];

export interface Mounted {
  readonly update: (patch: Partial<SceneProps>) => void;
}

export function mount(initial: SceneProps): Mounted {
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

export function scene(
  oldHistory: ChatOldHistory | null,
  messages: readonly ChatMessage[],
): SceneProps {
  return { oldHistory, messages, scrollRequest: null, transcriptWindow: null };
}

export function rowOf(messageId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"][data-row-key]`,
  );
}

/** The list's own container of a row: the node the list keeps while the row inside it is redrawn. */
export function shellOf(messageId: string): HTMLElement | null {
  const row = rowOf(messageId);
  return row === null ? null : listItemShellFor(row);
}

export function foldToggle(): HTMLElement {
  return within(screen.getByTestId("old-history-fold")).getByRole("button");
}

export async function settle(): Promise<void> {
  await settleLegendList();
}

export async function scrollAwayFromEnd(): Promise<void> {
  const node = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    node.scrollTop = 0;
    fireEvent.scroll(node);
    await advanceLegendListFrames(1);
  });
}

export function newReplyPillShown(): boolean {
  const pill = screen.queryByRole("button", { name: "Scroll to end" });
  return pill !== null && /new reply/i.test(pill.textContent);
}

/** Before each case: the list's test clock and viewport, the stores a list reads, and the host's thread creation. */
export function installOldHistoryEnvironment(): void {
  installLegendListTestClock();
  installLegendListViewportMetrics();
  useKeybindingStore.setState({ bindings: getDefaultBindings() });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsStore.setState({ quoteReplyEnabled: false });
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
}

/** After each case. */
export function cleanUpOldHistoryEnvironment(): void {
  coolAllEpics();
  resetNegotiatedManifests();
}
