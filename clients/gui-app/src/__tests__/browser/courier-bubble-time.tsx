import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { deliveringUserMessageActionsFor } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import type {
  ApprovalSegment,
  ChatMessage,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A BOT'S CONVERSATION WITH THE TIME ON EVERY BUBBLE, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, over a short
 * conversation of today: the person's run of two messages, the bot's bubbles
 * ending on a short line, a wrapped paragraph, a list, a code block, a
 * table, a quote and a list nested three deep, the person's long message, and last the person's message the host
 * has not accepted yet. `?timestamps=hidden` is the Layout setting that hides
 * message times. `window.__bubbleTime.accept()` is the host accepting the last
 * message, and `setLastText` gives that message another text, for a sweep
 * over lengths; `?status=Sent` or `?status=Setting%20up` is the last message in
 * those states, `?text=` is the message's text from the first paint, `?block` makes that message a structured one that ends
 * directly on a short code block (`setLastAt` then gives it another send time,
 * for a new minute), and `?cardRun` puts a bot run that ends on a card before it,
 * whose time is drawn under the card; `browser-tests/courier-bubble-time.spec.ts` drives it.
 */

interface BubbleTimeProbe {
  readonly ready: true;
  readonly accept: () => void;
  /** Replaces the text of the person's last message, sent or not. */
  readonly setLastText: (text: string) => void;
  /** Replaces the send time of the person's last message, in ms. */
  readonly setLastAt: (at: number) => void;
}

declare global {
  interface Window {
    __bubbleTime?: BubbleTimeProbe;
  }
}

const EPIC_ID = "bubble-time-epic";
const CHAT_ID = "bubble-time-chat";
const HOST_ID = "bubble-time-host";
const VIEW_TAB_ID = "bubble-time-tab";
const INSTANCE_ID = "bubble-time-instance";
const PARAMS = new URLSearchParams(window.location.search);
const TIMESTAMPS_HIDDEN = PARAMS.get("timestamps") === "hidden";
/**
 * The last message's status until accepted: `Sending` (a local copy, the row's
 * own label), `Sent` (the host has it, the bot has not taken it: the row's
 * label too) or `Setting up`, which a row never carries as a label: the host's
 * delivery phase `preparing` names it through the row's actions.
 */
const STATUS = PARAMS.get("status") ?? "Sending";
const SETTING_UP = STATUS === "Setting up";

/** Ten in the morning today, so every time reads as a clock and no date. */
const START = new Date().setHours(10, 0, 0, 0);
const MINUTE = 60_000;

function bubbleSend(id: string, message: string, at: number): ToolSegment {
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
    startedAt: at,
    durationMs: null,
    parentId: null,
  };
}

function person(index: number, at: number, content: string): ChatMessage {
  return { ...makeMessageAt(index, "user", at), content };
}

function bot(
  index: number,
  at: number,
  sends: ReadonlyArray<readonly [string, string]>,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + sends.length * MINUTE,
    segments: sends.map(([id, message], offset) =>
      bubbleSend(id, message, at + offset * MINUTE),
    ),
  };
}

// The second fence signals that the same turn's deferred highlight pass has
// run, even though its first fence has no grammar and stays plain.
const CODE_REPLY = PARAMS.has("unsupported")
  ? {
      ...bot(4, START + 7 * MINUTE, [
        [
          "code",
          "Here it is:\n\n```haskell\nx = 1\n```\n\n```ts\nconst x = 1;\n```",
        ],
      ]),
      turnId: "turn:code",
    }
  : null;

const SETTLED_ROWS: ReadonlyArray<ChatMessage> = [
  person(0, START, "Can you look at the build settings?"),
  person(1, START + MINUTE, "Also the test timeouts."),
  bot(2, START + 2 * MINUTE, [
    ["short", "Sure, on it."],
    [
      "wrapped",
      "I read the build settings and the test runner settings. The timeouts are set per suite, and two suites set their own, longer than the default, so they wait the longest when something hangs.",
    ],
    [
      "list",
      "Two changes would help:\n\n- use one default timeout\n- drop the two overrides",
    ],
  ]),
  person(3, START + 6 * MINUTE, "Show me the change."),
  CODE_REPLY ??
    bot(4, START + 7 * MINUTE, [
      ["code", "Here it is:\n\n```ts\nexport const timeoutMs = 30_000;\n```"],
      [
        "table",
        "| Suite | Before | After |\n| --- | --- | --- |\n| unit | 60s | 30s |\n| browser | 90s | 30s |",
      ],
      ["quote", "The report says:\n\n> Nothing runs slower than before."],
      [
        "nested",
        "The steps are:\n\n- First step\n  - Second step\n    - Third level of the list",
      ],
    ]),
  person(
    5,
    START + 10 * MINUTE,
    "Looks good. Please apply it to both suites, run them once each, and tell me if anything takes longer than it used to before you open the pull request.",
  ),
];

const CARD_RUN = PARAMS.has("cardRun");
const BLOCK_ENDING = PARAMS.has("block");

const COMMAND_CARD: ApprovalSegment = {
  id: "card-run-approval",
  kind: "approval",
  toolName: "bash",
  description: "bun run test",
  inputSummary: "bun run test",
  inputDetail: deriveToolInputDetail("bash", { command: "bun run test" }),
  decision: { approved: true, reason: null },
};

/** A bot turn that says one thing, then ends on a decided approval card. */
const CARD_RUN_ROWS: ReadonlyArray<ChatMessage> = CARD_RUN
  ? [
      {
        ...bot(8, START + 10 * MINUTE + 10_000, [
          ["card-lead", "Running both suites now."],
        ]),
        segments: [
          bubbleSend(
            "card-lead",
            "Running both suites now.",
            START + 10 * MINUTE + 10_000,
          ),
          COMMAND_CARD,
        ],
      },
    ]
  : [];

const LAST_ROW_ID = person(6, START + 11 * MINUTE, "").id;

/** A structured message that ends directly on a short code block. */
const BLOCK_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "codeBlock",
      attrs: { language: "" },
      content: [{ type: "text", text: "x" }],
    },
  ],
};

/** The person's last message, before or after the host accepts it. */
function lastRow(
  text: string,
  accepted: boolean,
  at: number | null,
): ChatMessage {
  const commandName = PARAMS.get("command");
  const base = person(
    6,
    START + 11 * MINUTE,
    commandName === null ? text : `/${commandName}`,
  );
  const command: JsonContent | null =
    commandName === null
      ? null
      : {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "slashCommand", attrs: { commandName } }],
            },
          ],
        };
  const row = {
    ...base,
    ...(at === null ? {} : { sentAt: at }),
    ...(BLOCK_ENDING ? { structuredContent: BLOCK_CONTENT } : {}),
    ...(command === null ? {} : { structuredContent: command }),
  };
  if (accepted) return row;
  return { ...row, statusLabel: SETTING_UP ? null : STATUS };
}

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-bubble-time",
  extra: {},
});

/** The bot's own chat, so every bubble has its Reply and Copy actions. */
const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: HOST_ID,
  botChatId: CHAT_ID,
  botName: "A bot",
  botTitle: "A bot",
  canCreateThread: false,
};

const LAYOUT = TIMESTAMPS_HIDDEN
  ? { values: { timestamps: { shown: "hidden" as const } } }
  : {};

function Transcript(): ReactNode {
  const [accepted, setAccepted] = useState(false);
  const [lastText, setLastText] = useState(
    PARAMS.get("text") ?? "A short note",
  );
  const [lastAt, setLastAt] = useState<number | null>(null);
  const messages = useMemo(
    () => [
      ...SETTLED_ROWS,
      ...CARD_RUN_ROWS,
      lastRow(lastText, accepted, lastAt),
    ],
    [accepted, lastText, lastAt],
  );
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
    window.__bubbleTime = {
      ready: true,
      accept: () => {
        setAccepted(true);
      },
      setLastText,
      setLastAt,
    };
    return () => {
      window.__bubbleTime = undefined;
    };
  }, []);
  return (
    <LayoutOverrideContext value={LAYOUT}>
      <CourierSkinContext value>
        <CourierChatScopeContext value={SCOPE}>
          <div
            className="flex min-h-0 flex-1 flex-col"
            data-chat-keyboard-scroll-scope=""
            data-active="true"
          >
            <TileMinimapScope tileInstanceId={INSTANCE_ID}>
              <ChatMessages
                taskTitle="A bot"
                taskId={CHAT_ID}
                epicId={EPIC_ID}
                hostId={null}
                payerHostId={null}
                messages={messages}
                transcriptWindow={null}
                onVisibleOrdinalRangeChange={() => undefined}
                onFindReadOrdinalChange={() => undefined}
                baselineEpoch={0}
                hydrationSequence={0}
                coldRewrittenMessageIds={new Set()}
                backgroundItems={undefined}
                getMessageActions={(message) =>
                  SETTING_UP && !accepted && message.id === LAST_ROW_ID
                    ? deliveringUserMessageActionsFor("preparing", false, false)
                    : null
                }
                nextStepActions={null}
                instanceId={INSTANCE_ID}
                visible
                systemOverlayActive={false}
                scrollRequest={null}
                onScrollRequestSettled={null}
                onReaderMoved={null}
                layoutHandleRef={null}
                composerOverlayHeight={0}
                subagentDrillIn={subagentDrillIn}
              />
            </TileMinimapScope>
          </div>
        </CourierChatScopeContext>
      </CourierSkinContext>
    </LayoutOverrideContext>
  );
}

export function CourierBubbleTimeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
              <Transcript />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierBubbleTimeFixture />);
