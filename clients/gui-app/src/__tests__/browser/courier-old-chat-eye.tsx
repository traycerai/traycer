import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  outsideRow,
  post,
  posted,
  priya,
  reply,
  turn as outsideTurn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { createResetHost, runningTurn } from "./chat-tile-reindex-host";
import { setMessageButtonPositionFromLocation } from "./chat-tree-fixture-session";
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { chatQueueStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OutsideActivityTile } from "@/components/courier/outside-activity-tile";
import { courierLocalDay } from "@/components/courier/courier-transcript-projection";
import { activityId } from "@/components/courier/outside-fold-open";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { SAMPLE_QUEUE } from "@/components/sample-workspace/sample-workspace-scene";
import { SampleSceneProvider } from "@/components/sample-workspace/sample-scene-provider";
import { Toaster } from "@/components/ui/sonner";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { hostQueryKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatHistoryFact,
  ChatOldHistory,
} from "@traycer/protocol/host/epic/chat-records";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  setDefaultDetailedView,
  setCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useTileFindStore } from "@/stores/tile-find";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { rememberSkeletonForResume } from "@/stores/chats/skeleton-resume-cache";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";
import { emitOpeningText } from "@/stores/chats/__tests__/opening-text-frames";
import {
  indexOf,
  pagedSnapshotOf,
  rangeOf,
  rowSkeletonOf,
  type PagedChat,
} from "@/stores/chats/__tests__/paged-chat-frames";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { LOW_USAGE_PROVIDERS } from "./low-usage-providers";
import { createPageQueryClient } from "./page-query-client";
import { placeTask, type ShellTask } from "./shell-task";
import { TaskShell } from "./task-shell";

/**
 * AN OLD BOT CHAT'S TILE, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the stream and the host's RPCs are fakes. The chat is the viewer's own
 * bot, made long ago, holding a few classic exchanges (or a fresh `new` bot).
 * `?history=new|unfolded|folded|none` is what its host states about its
 * history (`oldHistory`; none = absent/pending), `unfolded` by default.
 *
 * `?thread=1` makes the tile a thread of that bot, and `?theme=dark` the dark
 * theme. `?start=person` gives a thread a real person-authored start message.
 * `?uneven=<turns>` makes the chat long, `?held` keeps its host's
 * answer back until `__eyeProbe.answer()`, and `?leftAt=<row key>` is the row
 * the person was reading when they last left the chat. `?ahead=<rows>` is a
 * host that sends the rows a page at a time, the newest `<rows>` first:
 * `__eyeProbe.sendText()` sends those ahead of the answer.
 *
 * `window.__eyeProbe` is the driver: `hostRecordsSend` is the host after her
 * first message or card answer (`?card`) since the migration (the chat folds and the message and a reply
 * join the transcript); `chooseView` is a stored view choice on this device.
 * `browser-tests/courier-old-chat-eye.spec.ts` drives it.
 */

interface EyeProbe {
  readonly ready: boolean;
  readonly finishIndex: () => void;
  readonly sendGap: () => void;
  readonly reads: readonly number[][];
  readonly indexPending: () => boolean;
  readonly gapPending: () => boolean;
  /** The host's answer, kept back by `?held`: the chat's rows arrive. */
  readonly answer: () => void;
  /** The chat ahead of that answer, with `?ahead`. */
  readonly sendText: () => void;
  /** Bring the original computer back independently of the local draft. */
  readonly restoreComputer: () => void;
  readonly saveDraft: (draft: string | JsonContent) => void;
  /** The host's no in place of that answer. */
  readonly refuse: () => void;
  /** What the tile has sent its host, by kind. */
  readonly sent: () => readonly string[];
  readonly setWorking: (turnId: string | null) => void;
  readonly finishResume: () => void;
  readonly resumeCounts: () => {
    snapshots: number;
    resnapshots: number;
    resumed: number;
  };
  readonly hostRecordsSend: (text: string) => void;
  readonly settleHistory: (
    state: "new" | "unfolded" | "folded" | "none",
    reconnect: boolean,
  ) => void;
  readonly setDefaultDetailed: (value: boolean) => void;
  readonly jumpEnd: () => void;
  readonly jumpTo: (messageId: string) => void;
  readonly chooseView: (detailed: boolean) => void;
  readonly beginLayoutSession: () => void;
  readonly endLayoutSession: () => void;
  readonly setTileHidden: (hidden: boolean) => void;
  readonly openFind: () => void;
  readonly closeFind: () => void;
  readonly setMinimapSide: (side: "left" | "right") => void;
  readonly insertLineAbove: () => void;
}

declare global {
  interface Window {
    __eyeProbe?: EyeProbe;
  }
}

const EPIC_ID = "epic-old-chat-eye";
const BOT_ID = "chat-old-chat-eye";
const OWNER_ID = "owner-old-chat-eye";
const HOST_ID = "host-old-chat-eye";

type HistoryParam = "new" | "unfolded" | "folded" | "none";
const HISTORY_PARAM = new URLSearchParams(window.location.search).get(
  "history",
);
const HISTORY: HistoryParam =
  HISTORY_PARAM === "new" ||
  HISTORY_PARAM === "folded" ||
  HISTORY_PARAM === "none"
    ? HISTORY_PARAM
    : "unfolded";

const PARAMS = new URLSearchParams(window.location.search);
const lateRecord = PARAMS.get("lateRecord");
const peer = lateRecord === "peer" ? "synthetic-peer" : null;
/** `?thread=1`: the tile is a thread of the bot, a second chat the task lists. */
const THREAD = PARAMS.get("thread") === "1";
/** `?start=person`: the thread starts from a real person-authored message. */
const PERSON_THREAD_START = PARAMS.get("start") === "person";
const CHAT_ID = THREAD ? "chat-old-chat-eye-thread" : BOT_ID;
/** `?empty`: the chat's host lists no message yet, as for a new bot. */
const EMPTY = PARAMS.has("empty");
/** `?header=bot`: this tile is the one the phone's header is drawn for. */
const HEADER_CHAT = PARAMS.get("header") === "bot" ? CHAT_ID : null;
/** `?menu`: the phone drawer's Detailed view row, drawn open beside the tile. */
const MENU = PARAMS.has("menu");
/** `?host=`: display name for the local host in the footer's host picker. */
const HOST_NAME = PARAMS.get("host") ?? "This computer";
/** `?w=`: fixes the tile's container width in px (e.g. a narrow pane). */
const TILE_WIDTH = PARAMS.get("w") === null ? null : Number(PARAMS.get("w"));
/** `?folders=0`: no attached folders, so the footer shows Add folder. */
const NO_FOLDERS = PARAMS.get("folders") === "0";
/** `?sampleScene=1`: wraps the tile in the real `SampleSceneProvider`. */
const SAMPLE_SCENE = PARAMS.get("sampleScene") === "1";
/** `?find=1`: wraps the tile in the real `TileFindScope` for its instance. */
const FIND = PARAMS.get("find") === "1";
/** `?long=1`: repeats exchanges so both views scroll. */
const LONG = PARAMS.get("long") === "1";
/**
 * `?uneven=<turns>`: a long chat whose rows differ much in height. The first
 * two thirds of its answers run over screens, the rest over a few lines.
 */
const UNEVEN_TURNS = Number(PARAMS.get("uneven") ?? 0);
/** `?held`: the chat's host answers when `__eyeProbe.answer()` says so. */
const HELD = PARAMS.has("held");
const FROM_COPY = PARAMS.has("fromCopy");
/** `?shell`: the tile in the task's own shell, as when a task is opened. */
const SHELL = PARAMS.has("shell");
/** `?leftAt=<row key>`: a saved reading place, whether the chat has that row or not. */
const LEFT_AT = PARAMS.get("leftAt");
/** `?draft=<lines>`: an unsent message in the box, and messages waiting above it. */
const DRAFT_LINES = Number(PARAMS.get("draft") ?? 0);
/** `?late=<turns>`: the first answer lacks the first turns; the second has them. */
const LATE_TURNS = Number(PARAMS.get("late") ?? 0);
/** `?ahead=<rows>`: the host pages the rows; its first page is this long. */
const AHEAD_ROWS = Number(PARAMS.get("ahead") ?? 0);
/** `?detailed`: this device shows the chat in Detailed. */
const DETAILED = PARAMS.has("detailed");
/** `?todo=1`: the chat has a todo list and has used some context, with `?ahead`. */
const TODO = PARAMS.get("todo") === "1";
/** `?subagent=1`: includes a subagent card that can be opened as a chat. */
const SUBAGENT = PARAMS.get("subagent") === "1";
/** `?files`: the chat has changed a file, which stands as a chip. */
const FILES = PARAMS.has("files");
/** `?lowUsage`: the chat's account runs low, which its box warns of in a card. */
const PROVIDERS = PARAMS.has("lowUsage")
  ? LOW_USAGE_PROVIDERS
  : { providers: [], native: null };
const SUBAGENT_BLOCK_ID = "subagent-block-1";
const TILE_INSTANCE_ID = "inst-old-chat-eye";

/** When the new message was accepted: after every old exchange. */
const NEW_AT = Date.UTC(2026, 11, 12, 9, 0);
const CARD = PARAMS.has("card");
const resumeNotices = PARAMS.has("resumeNotices");
let retained = 0;
let resumeIndex: (() => void) | null = null;
const resumeCounts = { snapshots: 0, resnapshots: 0, resumed: 0 };
const NEW_MESSAGE_ID = CARD ? "request-answer:database" : "message-new";

function oldHistoryValueFor(state: HistoryParam): ChatOldHistory | null {
  if (state === "none") return null;
  if (state === "new") return { version: 1, state: "new" };
  if (state === "unfolded") return { version: 1, state: "unfolded" };
  return {
    version: 1,
    state: "folded",
    messageId: NEW_MESSAGE_ID,
    at: NEW_AT,
  };
}

function oldHistoryFor(
  state: HistoryParam,
): { oldHistory: ChatOldHistory } | Record<string, never> {
  const oldHistory = oldHistoryValueFor(state);
  return oldHistory === null ? {} : { oldHistory };
}

function liveHistoryFactFor(state: HistoryParam): ChatHistoryFact {
  return oldHistoryValueFor(state) ?? { version: 1, state: "pending" };
}

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  const worker = PARAMS.has("worker") && messageId === "message-new-extra-1";
  return {
    role: "user",
    messageId,
    sender:
      worker ||
      (CARD && messageId === NEW_MESSAGE_ID) ||
      (resumeNotices && messageId.startsWith("notice-"))
        ? {
            type: "agent",
            harnessId: "claude",
            agentId: worker ? "reader" : TRAYCER_SYSTEM_SENDER_AGENT_ID,
            displayName: worker ? "Release reader" : "Traycer",
            reply: { expectsReply: false },
            inReplyTo: null,
          }
        : { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

function assistantMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `${messageId}-text`,
        status: "completed",
        timestamp,
        text,
        providerNotice: null,
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: `${messageId}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** A reply sent to the person: what the bots view draws as a bubble. */
function bubbleReply(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  const base = assistantMessage(messageId, "", timestamp);
  // Parsed, so the host's tool block is filled in the way the wire fills it.
  return messageSchema.parse({
    ...base,
    blocks: [
      {
        type: "tool_call",
        blockId: `${messageId}-send`,
        status: "completed",
        timestamp,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: text,
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt: null,
        error: null,
      },
    ],
  });
}

const OLD_EXCHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    "How do I rename a branch?",
    "Run `git branch -m old-name new-name`. If it is already pushed, push the new name and delete the old one on the remote.",
  ],
  [
    "And undo my last commit but keep the changes?",
    "Use `git reset --soft HEAD~1`. The changes stay staged, ready to commit again.",
  ],
  [
    "Thanks. Summarise what we did.",
    "We renamed a branch and learned how to undo the last commit while keeping its changes.",
  ],
];

function unevenAnswer(turn: number): string {
  const long = turn < (UNEVEN_TURNS * 2) / 3;
  const paragraphs = long ? 9 + (turn % 5) : 1 + (turn % 2);
  return Array.from({ length: paragraphs }, (_unused, paragraph) => {
    const sentences = ((turn * 7 + paragraph * 3) % 9) + 1;
    return `Part ${String(paragraph)} of answer ${String(turn)}. ${"The quick brown fox jumps over the lazy dog. ".repeat(sentences)}`;
  }).join("\n\n");
}

function unevenMessages(answerAs: typeof assistantMessage): Chat["messages"] {
  return Array.from({ length: UNEVEN_TURNS }, (_unused, turn) => [
    userMessage(
      `message-uneven-user-${String(turn)}`,
      `Question ${String(turn)}: how does this part work?`,
      100 + turn * 10,
    ),
    answerAs(
      `message-uneven-assistant-${String(turn)}`,
      unevenAnswer(turn),
      101 + turn * 10,
    ),
  ]).flat();
}

function oldMessages(): Chat["messages"] {
  if (resumeNotices) {
    // Each turn has two replies separated by a notice. Invalidating the index
    // loses both neighbour relationships and widens both gaps in the list.
    return Array.from({ length: UNEVEN_TURNS }, (_, i) => {
      const id = String(i);
      const at = 100 + i * 10;
      const code =
        "\n\n```ts\nfunction count(items: number[]) {\n  return items.reduce((sum, n) => sum + n, 0)\n}\n```\n\nThe input list stays intact.";
      const last = i === UNEVEN_TURNS - 1;
      return [
        userMessage(
          "question-" + id,
          "Please show me how to count these items.",
          at,
        ),
        assistantMessage("answer-" + id, "Answer " + id + code, at + 1),
        userMessage(
          "notice-" + id,
          "The reader did not see reply " + id + ".",
          at + 2,
        ),
        assistantMessage(
          last ? "message-new-reply" : "retry-" + id,
          (last ? "The final reply after the notice." : "Reply " + id) + code,
          at + 3,
        ),
      ];
    }).flat();
  }

  if (UNEVEN_TURNS > 0)
    return unevenMessages(
      PARAMS.has("replies") ? bubbleReply : assistantMessage,
    );
  const repeats = LONG ? 6 : 1;
  const result: Chat["messages"] = [];
  for (let cycle = 0; cycle < repeats; cycle += 1) {
    for (const [offset, [question, answer]] of OLD_EXCHANGES.entries()) {
      const index = cycle * OLD_EXCHANGES.length + offset;
      result.push(
        userMessage(
          `message-old-user-${String(index)}`,
          question,
          100 + index * 10,
        ),
        assistantMessage(
          `message-old-assistant-${String(index)}`,
          answer,
          101 + index * 10,
        ),
      );
    }
  }
  return result;
}

function sendRows(text: string): Chat["messages"] {
  return [
    userMessage(
      NEW_MESSAGE_ID,
      CARD ? `Asked "Which database?", the person picked: "${text}".` : text,
      NEW_AT,
    ),
    bubbleReply("message-new-reply", `Noted: ${text}`, NEW_AT + 1),
  ];
}

function extraFoldedRows(): Chat["messages"] {
  if (!LONG) return [];
  const result: Chat["messages"] = [];
  const work = PARAMS.get("postCutWork");
  const steps = work ? 24 : 8;
  for (let i = 1; i <= steps; i += 1) {
    const at = NEW_AT + i * 10;
    if (work && i === 12) {
      const draft = assistantMessage(
        "long-work",
        "Checking the newer branch. " + "Only work appears here. ".repeat(520),
        at + 1,
      );
      const reply = bubbleReply(
        "surviving",
        "The newer branch is ready.",
        at + 2,
      );
      if (draft.role !== "assistant" || reply.role !== "assistant")
        throw new Error("Expected assistant blocks");
      result.push(
        userMessage("message-new-extra-12", "Check the newer branch.", at),
        work === "reply"
          ? { ...draft, blocks: [...draft.blocks, ...reply.blocks] }
          : draft,
      );
      continue;
    }
    result.push(
      userMessage(
        `message-new-extra-${String(i)}`,
        `Follow-up step ${String(i)}: verify the tag and branch list.`,
        at,
      ),
      bubbleReply(
        `message-new-extra-reply-${String(i)}`,
        `Checked step ${String(i)}: branch and tag are both in place.`,
        at + 1,
      ),
    );
  }
  return result;
}

function outsideMessage(): Chat["messages"][number] {
  const row = userMessage(
    "incoming",
    "Check the latest release",
    NEW_AT + 1000,
  );
  if (row.role !== "user") throw new Error("Expected a user");
  return messageSchema.parse({
    ...row,
    message: {
      kind: "external",
      content: row.message.content,
      sender: { displayName: "Priya Shah", provider: "slack" },
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: row.messageId,
        asked: true,
        url: null,
        botsInARow: null,
      },
      replyable: true,
      late: false,
      ended: true,
    },
  });
}

function subagentMessage(): Chat["messages"][number] {
  return messageSchema.parse({
    role: "assistant",
    messageId: "message-subagent",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "subagent",
        blockId: SUBAGENT_BLOCK_ID,
        agentType: null,
        name: "Mendel",
        task: "Check the branch history.",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp: NEW_AT + 2,
        startedAt: NEW_AT + 2,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
      {
        type: "text",
        blockId: "subagent-child-text",
        parentBlockId: SUBAGENT_BLOCK_ID,
        text: "Branch history checked.",
        status: "completed",
        timestamp: NEW_AT + 3,
        providerNotice: null,
      },
    ],
    startedAt: NEW_AT + 2,
    timestamp: NEW_AT + 3,
    turnId: "message-subagent-turn",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

let currentHistory: HistoryParam = PARAMS.has("historyPending")
  ? "none"
  : HISTORY;
let currentHistoryRevision = 1;

let transcript: Chat["messages"] = EMPTY
  ? []
  : [
      ...(HISTORY === "new" ? unevenMessages(bubbleReply) : oldMessages()),
      ...(!PARAMS.has("rewound") && (HISTORY === "folded" || HISTORY === "new")
        ? [...sendRows("Now add a tag to it"), ...extraFoldedRows()]
        : []),
      ...(SUBAGENT ? [subagentMessage()] : []),
      ...(PARAMS.has("outside") ? [outsideMessage()] : []),
    ];

const activity = PARAMS.get("activity");
const savedPage = activity === "saved-plain" || activity === "saved-fold";
const reads: number[][] = [];
let finishIndex: (() => void) | null = null;
let sendGap: (() => void) | null = null;
const capped = PARAMS.has("capped");
const prefix = PARAMS.has("prefix") ? 12 : 0;
if (activity === "inline" && !capped) {
  // An older mixed turn, well above the served screen, still needs a
  // body when the reader scrolls to it.
  transcript.unshift(
    ...Array.from({ length: prefix }, (_, i) =>
      outsideRow(priya("earlier-" + String(i), 0)),
    ),
    outsideTurn("old-mixed", 1, [
      posted("post", 2, null),
      reply("send", 3, null),
    ]),
    ...Array.from({ length: 24 }, (_, i) =>
      userMessage("older-" + String(i), "Earlier question " + String(i), 4 + i),
    ),
  );
}
const distance = Number(PARAMS.get("distance"));
if (savedPage) {
  const slots = (start: number) =>
    Array.from({ length: 100 }, (_, i) =>
      userMessage("slot-" + String(start + i), "ok", NEW_AT + start + i),
    );
  transcript = [
    ...slots(0),
    ...(activity === "saved-fold"
      ? Array.from({ length: 899 }, (_, i) =>
          outsideRow(priya("middle-" + String(i), NEW_AT + 100 + i)),
        )
      : [userMessage("middle", "ok", NEW_AT + 100)]),
    ...slots(1000),
  ];
} else if (capped) {
  useSettingsStore.getState().setUiFontSize(10);
  transcript = [];
  for (let i = 0; i < 300; i++)
    transcript.push(outsideRow(priya("first-" + String(i), NEW_AT + i)));
  // The 64 served bodies include 14 exchanges this reader does not see.
  for (let i = 0; i < 65; i++) {
    const row = userMessage("slot-" + String(i), "ok", NEW_AT + 500 + i);
    if (row.role !== "user") throw new Error("Expected a user");
    transcript.push(
      i < 51
        ? row
        : {
            ...row,
            sender: {
              type: "agent",
              harnessId: "claude",
              agentId: "agent-" + String(i),
              displayName: "Helper",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
          },
    );
  }
  for (let i = 0; i < 899; i++)
    transcript.push(outsideRow(priya("last-" + String(i), NEW_AT + 1000 + i)));
} else if (distance) {
  const arrival = priya("event", NEW_AT);
  transcript = [
    outsideRow({
      ...arrival,
      place: {
        ...arrival.place,
        name: "#customer-support-archive-for-the-quarter",
      },
    }),
    ...Array.from({ length: distance }, (_, i) =>
      userMessage(
        "person-" + String(i),
        "Question " + String(i),
        NEW_AT + 1 + i,
      ),
    ),
    outsideTurn("post", NEW_AT + 200, [
      post("pending", NEW_AT + 201, "event", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
      reply("send", NEW_AT + 202, null),
    ]),
    ...Array.from({ length: 100 }, (_, i) =>
      userMessage("later-" + String(i), "Later " + String(i), NEW_AT + 300 + i),
    ),
  ];
} else if (activity) {
  for (let i = 0; i < 11; i++)
    transcript.push(outsideRow(priya("prior-" + String(i), NEW_AT + 1000 + i)));
  transcript.push(
    userMessage("between", "Did we finish the review?", NEW_AT + 2000),
  );
  for (let i = 0; i < 598; i++)
    transcript.push(outsideRow(priya("last-" + String(i), NEW_AT + 3000 + i)));
}

let liveCallbacks: ChatStreamCallbacks | null = null;
/** `__eyeProbe.answer()` was called. */
let answered = false;
const sent: string[] = [];

/** The index the chat's rows are paged in: the one the tile asked for. */
function pagedChat(callbacks: ChatStreamCallbacks): PagedChat {
  const asked = callbacks.readFocusedIndex?.() ?? null;
  const skeleton = rowSkeletonOf(CHAT_ID, transcript);
  if (asked === null || savedPage)
    return { messages: transcript, skeleton, epoch: 1, focused: false };
  const { classes, exchangeAgentIds } = focusedRowClasses(
    projectTranscriptRows({
      messages: transcript,
      events: [],
      activeTurnId: null,
      chatId: CHAT_ID,
    }),
    transcript,
    [],
    HISTORY === "folded" ? NEW_AT : null,
  );
  return {
    messages: transcript,
    skeleton: skeleton.map((entry, at) => ({
      ...entry,
      focusedClass: classes[at],
      focusedExchangeAgentIds: exchangeAgentIds[at]?.slice(),
    })),
    epoch: 7,
    focused: true,
  };
}

const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };
const USAGE = {
  inputTokens: 90_000,
  outputTokens: 10_000,
  totalTokens: 100_000,
  contextTokens: 100_000,
  contextWindow: 200_000,
};
const TODO_ITEMS = ["Read the notes", "Check the dates"].map((text, at) => ({
  id: `todo-${String(at)}`,
  text,
  status: at === 0 ? ("completed" as const) : ("in_progress" as const),
  priority: null,
  activeForm: null,
}));

function pagedAnswer(chat: PagedChat) {
  const { snapshot, ...frame } = pagedSnapshotOf(
    wholeAnswer(transcript),
    chat,
    Math.max(0, chat.skeleton.length - AHEAD_ROWS),
  );
  if (resumeNotices)
    return {
      ...frame,
      snapshot: {
        ...snapshot,
        indexRevision: null,
        tail: {
          ...snapshot.tail,
          rowIds: chat.skeleton
            .slice(snapshot.tail.fromOrdinal)
            .map((row) => row.rowId),
        },
        indexSuffix: {
          base: null,
          indexRevision: chat.skeleton.length,
          fromOrdinal: chat.skeleton.length - 64,
          entries: chat.skeleton.slice(-64),
        },
      },
    };
  return {
    ...frame,
    snapshot: TODO
      ? {
          ...snapshot,
          derived: {
            ...snapshot.derived,
            latestAssistantUsage: USAGE,
            pinnedTodo: { id: "todo", items: TODO_ITEMS },
          },
        }
      : snapshot,
  };
}

function sendSnapshot(
  callbacks: ChatStreamCallbacks,
  messages: Chat["messages"],
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  if (AHEAD_ROWS === 0) {
    callbacks.onSnapshot(wholeAnswer(messages));
    return;
  }
  const chat = pagedChat(callbacks);
  const answer = pagedAnswer(chat);
  if (activity === "suffix" || activity === "inline") {
    const { snapshot } = answer;
    const from = capped ? 301 : prefix;
    const runs = capped
      ? [[from, from + 63]]
      : [
          [prefix + 1, prefix + 42],
          [prefix + 54, prefix + 54],
        ];
    callbacks.onWindowedSnapshot({
      ...answer,
      snapshot: {
        ...snapshot,
        openingRows:
          activity === "inline"
            ? runs.map(([fromOrdinal, toOrdinal]) => {
                const { rowIds, messages, events } = rangeOf(ADDRESS, chat, {
                  fromOrdinal,
                  toOrdinal,
                  epoch: chat.epoch,
                  requestId: "inline",
                  maxBytes: 524288,
                }).range;
                return { fromOrdinal, rowIds, messages, events };
              })
            : undefined,
        indexRevision: null,
        indexSuffix: {
          base: null,
          indexRevision: 1,
          fromOrdinal: from,
          entries: chat.skeleton.slice(from),
        },
      },
    });
  } else callbacks.onWindowedSnapshot(answer);
  const index = indexOf(ADDRESS, chat);
  if (resumeNotices) {
    resumeCounts.snapshots++;
    resumeIndex = () => {
      resumeCounts.resumed++;
      callbacks.onSkeletonChunk({
        ...index,
        retainedRows: retained,
        chunk: {
          ...index.chunk,
          fromOrdinal: retained,
          entries: index.chunk.entries.slice(retained),
        },
      });
    };
    return;
  }
  if (activity === "resumed") {
    callbacks.onSkeletonChunk(index);
    const claim = callbacks.readSkeletonResume();
    if (!claim?.blockDigests.length)
      throw new Error("Expected a retained index");
    const retainedRows = claim.blockSize * claim.blockDigests.length;
    callbacks.onWindowedSnapshot(answer);
    callbacks.onSkeletonChunk({
      ...index,
      retainedRows,
      chunk: {
        ...index.chunk,
        fromOrdinal: retainedRows,
        entries: index.chunk.entries.slice(retainedRows),
      },
    });
    return;
  }
  if (activity === "split" || activity === "suffix" || activity === "inline") {
    const { chunk } = index;
    const cut = 8;
    callbacks.onSkeletonChunk({
      ...index,
      chunk: { ...chunk, entries: chunk.entries.slice(0, cut), isFinal: false },
    });
    finishIndex = () =>
      callbacks.onSkeletonChunk({
        ...index,
        chunk: {
          ...chunk,
          fromOrdinal: cut,
          entries: chunk.entries.slice(cut),
        },
      });
  } else callbacks.onSkeletonChunk(index);
}

function wholeAnswer(
  messages: Chat["messages"],
): Parameters<ChatStreamCallbacks["onSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: peer ?? OWNER_ID,
        hostId: HOST_ID,
        title: "An old bot",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        activeSessionChain: null,
        claudePendingWakes: [],
        messages,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access:
        peer === null
          ? { role: "owner", ownerUserId: OWNER_ID, canAct: true }
          : { role: "viewer", ownerUserId: peer, canAct: false },
      ...accessForAnswer(),
      history: {
        value: liveHistoryFactFor(currentHistory),
        revision: currentHistoryRevision,
      },
      queue: chatQueueStateSchema.parse(
        DRAFT_LINES > 0 ? SAMPLE_QUEUE : { status: "idle", items: [] },
      ),
      runStatus: "idle",
      turnInProgress: false,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: {
        entries: NO_FOLDERS
          ? []
          : [
              {
                workspacePath: "/fixture/project",
                mode: "local",
                worktreePath: null,
                repoIdentifier: null,
                branch: "main",
                isPrimary: true,
                isImported: false,
                setupState: "not_required",
                setupTerminalSessionId: null,
                setupExitCode: null,
                setupFailedAt: null,
                createdAt: 1,
                ownedSubmodules: [],
              },
            ],
      },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: FILES
        ? [
            {
              filePath: "src/filler.ts",
              operation: "edit",
              diffSource: "snapshot",
              beforeContent: "one\n",
              afterContent: "two\n",
              reason: "snapshot",
              undoable: true,
            },
          ]
        : [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  };
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

if (DRAFT_LINES > 0) {
  const content = Array.from({ length: DRAFT_LINES }, (_, line) => ({
    type: "paragraph",
    content: [{ type: "text", text: `Draft line ${String(line + 1)}` }],
  }));
  useComposerDraftStore
    .getState()
    .setSnapshot(
      { epicId: EPIC_ID, chatId: CHAT_ID },
      { type: "doc", content },
      null,
    );
}

// The reset regression drives this same tile through the windowed stream.
const resetHost = PARAMS.has("resetRows")
  ? createResetHost({
      count: Number(PARAMS.get("resetRows")),
      focused: !PARAMS.has("detailed"),
      hostId: HOST_ID,
      chatId: CHAT_ID,
      epicId: EPIC_ID,
      userMessage,
      bubbleReply,
      assistantMessage,
      snapshot: (cb) => sendSnapshot(cb, []),
      show: (value) => showTile?.(value),
      remount: (id) => remountTile?.(id),
    })
  : null;
if (resetHost && !PARAMS.has("parkHistory"))
  setCourierDetailedView(CHAT_ID, PARAMS.has("detailed"));

// The page's connections are fakes, so nothing else tells the app that the
// chat's computer is connected, and the wait would name a computer that starts.
if (HELD && !FROM_COPY)
  transportEvidenceRelay.sessionEstablished(
    HOST_ID,
    "session-old-chat-eye",
    "local-ws",
    null,
  );

__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  // The chat's own subscription, and not one for a page of the other view.
  if (AHEAD_ROWS === 0 || liveCallbacks === null) liveCallbacks = callbacks;
  if (resumeNotices && liveCallbacks === callbacks) {
    const chat = pagedChat(callbacks);
    // The previous session left a complete Detailed index. Only the ordinary
    // stream resumes it. The provisional stream always starts at zero.
    rememberSkeletonForResume(
      { ...ADDRESS, userId: OWNER_ID, hostId: HOST_ID },
      {
        ...emptyTranscriptWindow(),
        skeleton: chat.skeleton,
        rowCount: chat.skeleton.length,
        skeletonComplete: true,
      },
    );
    const claim = callbacks.readSkeletonResume();
    if (!claim?.blockDigests.length)
      throw new Error("No saved index to resume");
    retained = claim.blockSize * claim.blockDigests.length;
    if (retained !== 256) throw new Error("Expected one retained block");
  }
  // Once the host has answered it answers a page of the other view as well;
  // until then it has only taken the connection.
  const answers = !HELD || (AHEAD_ROWS > 0 && answered);
  if (resetHost) resetHost.attach(callbacks);
  else
    setTimeout(() => {
      if (answers) sendSnapshot(callbacks, transcript);
      else callbacks.onConnectionStatus("open", null, null, null);
    }, 0);
  return {
    sendAction: (frame) => {
      sent.push(frame.kind);
      if (frame.kind === "send") resetHost?.sent(frame);
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    focusedIndexProtocolSupported: () => resetHost !== null || AHEAD_ROWS > 0,
    spokenSendProtocolSupported: () => AHEAD_ROWS > 0,
    requestTranscriptRange: (request) => {
      if (resetHost) {
        resetHost.range(callbacks, request);
        return;
      }
      const reply = () =>
        callbacks.onRange(rangeOf(ADDRESS, pagedChat(callbacks), request));
      if (activity) {
        reads.push([request.fromOrdinal, request.toOrdinal]);
        // Answer only the first screen. Further reads must not mask a gap.
        if (savedPage && reads.length > (activity === "saved-fold" ? 2 : 1))
          return;
        const gap = distance ? distance + 1 : transcript.length - 599;
        if (request.fromOrdinal <= gap && request.toOrdinal >= gap) {
          sendGap = reply;
          return;
        }
      }
      setTimeout(reply, 0);
    },
    requestResnapshot: () => {
      resumeCounts.resnapshots++;
      if (resumeNotices) {
        const chat = pagedChat(callbacks);
        resumeIndex = () => {
          resumeCounts.snapshots++;
          callbacks.onWindowedSnapshot(pagedAnswer(chat));
          callbacks.onSkeletonChunk(indexOf(ADDRESS, chat));
        };
      }
      resetHost?.resnapshot();
    },
    heldRecordsLine: () =>
      activity ? CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR : null,
    close: () => resetHost?.detach(callbacks),
  };
});

const SESSION = openStoreForTestAtHost(
  {
    epicId: EPIC_ID,
    userId: OWNER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

let initialKind = PARAMS.get("lateKind");
function accessForAnswer() {
  if (initialKind === "agent" && PARAMS.has("afterKind"))
    return {
      chatRole: { kind: "agent" },
      accessVerdict: { kind: "refused", code: "agent" },
      publication: { kind: "published" },
    } as const;
  if (initialKind === "set-aside")
    return {
      chatRole: { kind: "historical", historical: { state: "set-aside" } },
      accessVerdict: { kind: "refused", code: "set-aside" },
      publication: { kind: "published" },
    } as const;
  if (initialKind === "updating") {
    return {
      chatRole: { kind: "historical", historical: { state: "updating" } },
      accessVerdict: { kind: "refused", code: "updating" },
      publication: {
        kind: "owed",
        reason: "unlabelled",
        disposition: "retryable",
      },
    } as const;
  }
  return {
    chatRole: { kind: roleForAnswer() },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
  } as const;
}
function roleForAnswer() {
  if (initialKind === "missing") return "pending";
  if (initialKind === "agent") return "agent";
  return THREAD ? "thread" : "bot";
}
function botKind() {
  if (
    initialKind === "missing" ||
    initialKind === "set-aside" ||
    initialKind === "updating"
  )
    return {};
  if (initialKind === "agent") return { chatKind: "agent" } as const;
  return { chatKind: "bot" } as const;
}

// The chat as the task lists it: the viewer's own bot.
function chatRecord(
  chatId: string,
  title: string,
  revision: number,
  extra: {
    readonly threadOf?: string;
    readonly oldHistory?: ChatOldHistory;
    readonly anchorMessageId?: string;
    readonly anchorAt?: number;
  },
) {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision,
    visibility: "private" as const,
    origin: "own" as const,
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    ...extra,
  };
}

function listChat(state: HistoryParam, revision: number): void {
  const history = oldHistoryFor(state);
  const records = THREAD
    ? [
        {
          ...chatRecord(BOT_ID, "An old bot", revision, {
            oldHistory: { version: 1, state: "new" },
          }),
          ...botKind(),
        },
        {
          ...chatRecord(CHAT_ID, "A thread", revision, {
            threadOf: BOT_ID,
            ...history,
            ...(PERSON_THREAD_START
              ? { anchorMessageId: "thread-start-anchor", anchorAt: 1 }
              : {}),
          }),
          chatKind: "thread" as const,
        },
      ]
    : [
        {
          ...chatRecord(CHAT_ID, "An old bot", revision, history),
          ...botKind(),
        },
      ];
  SESSION.store.getState().applyChatRecords(records, null);
}
if (!lateRecord) listChat(HISTORY, 1);

function savePlace(focused: boolean, key: string, tileInstanceId: string) {
  saveChatTabState({
    identity: chatViewPersistenceIdentity(
      {
        tileInstanceId,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      },
      focused,
    ),
    mode: "free-scrolling",
    anchorMessageId: key,
    anchorRowKey: key,
    anchorIndex: null,
    offset: 0,
  });
}
const savedFocused = savedPage || PARAMS.has("savedFocused");
if (LEFT_AT !== null) savePlace(savedFocused, LEFT_AT, TILE_INSTANCE_ID);
const otherPlace = PARAMS.get("otherPlace");
if (otherPlace !== null) savePlace(!savedFocused, otherPlace, TILE_INSTANCE_ID);
const secondTile = "second-reader";
if (PARAMS.has("twoViews")) {
  savePlace(false, "row-100", TILE_INSTANCE_ID);
  savePlace(false, "row-300", secondTile);
}

if (DETAILED) setCourierDetailedView(CHAT_ID, true);
if (PARAMS.has("focused")) setCourierDetailedView(CHAT_ID, false);

if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

recordNegotiatedHostMethods(HOST_ID, BRANCH_COMPUTER_METHODS);
useDesktopDialogStore.setState({ reportIssueAvailable: true });
if (AHEAD_ROWS > 0)
  useVoiceSessionStore.setState({
    availability: "live",
    driver: {
      start: () => undefined,
      startLanding: () => undefined,
      end: () => undefined,
      setMuted: () => undefined,
    },
  });

const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
});

const MODEL = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "claude-sonnet-4-5",
  label: "Sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: { supportsImages: !PARAMS.has("noImages") },
});

const queryClient = createPageQueryClient();
function listCloudChat(history: HistoryParam | null): void {
  if (!lateRecord) return;
  // The tab and the task read the same cloud list through different hosts.
  for (const hostId of [HOST_ID, mockLocalHostEntry.hostId])
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId,
        viewerUserId: OWNER_ID,
        taskId: EPIC_ID,
      }),
      {
        chats: [
          {
            identity: {
              ownerUserId: peer ?? OWNER_ID,
              chatId: CHAT_ID,
              taskId: EPIC_ID,
            },
            ownerHostId: HOST_ID,
            title: "Late cloud",
            ...(history === null
              ? {}
              : { chatKind: "bot", ...oldHistoryFor(history) }),
          },
        ],
      },
    );
}
listCloudChat(null);
if (PARAMS.has("workerSteer") && resetHost) {
  const at = resetHost.lastTime;
  queryClient.setQueryData(
    skillStoreQueryKeys.workerChanges(OWNER_ID, EPIC_ID, CHAT_ID),
    [
      ...Array.from({ length: 40 }, (_, i) =>
        workerChange("notes-" + String(i), at - 27950 + i * 500),
      ),
      workerChange("latest", at - 350),
      workerChange("during", at + 5),
    ],
  );
}
if (PARAMS.has("silentWorker") && resetHost) {
  queryClient.setQueryData(
    skillStoreQueryKeys.workerChanges(OWNER_ID, EPIC_ID, CHAT_ID),
    [workerChange("during", resetHost.runningAt + 100)],
  );
}
if (PARAMS.has("workerHistory") && resetHost) {
  // Rows are 100 ms apart. These changes fall halfway through silent
  // turns in the missing middle, and just after the first tail reply.
  const at = resetHost.lastTime;
  queryClient.setQueryData(
    skillStoreQueryKeys.workerChanges(OWNER_ID, EPIC_ID, CHAT_ID),
    [
      ...Array.from({ length: 40 }, (_, i) => {
        const change = workerChange("old-" + String(i), at - 49650 + i * 600);
        return {
          ...change,
          worker: { ...change.worker, chatId: "worker-" + String(i) },
        };
      }),
      workerChange("latest", at - 6250),
    ],
  );
}

// The mock host never reports ready, so the composer's catalog reads stay
// disabled; seed the rows they would fetch, for a model to send with.
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
  { harnesses: [HARNESS] },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "providers.list", { native: null }),
  PROVIDERS,
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listModels", {
    harnessId: "claude",
    workingDirectory: null,
  }),
  { harnessId: "claude", models: [MODEL] },
);

class ChatRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = FROM_COPY
    ? "wss://pool.example.test/v1/session"
    : "";
}
const runnerHost = new ChatRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: HOST_NAME,
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `chat-old-chat-eye-${String(++requestCounter)}`,
    // What an opened model picker asks for again.
    handlers: {
      "agent.gui.listHarnesses": () => ({ harnesses: [HARNESS] }),
      "agent.gui.listModels": () => ({ harnessId: "claude", models: [MODEL] }),
      "providers.list": () => PROVIDERS,
      "epic.readThreadStarts": () => ({
        threads:
          PERSON_THREAD_START && THREAD
            ? [
                {
                  chatId: CHAT_ID,
                  ownerUserId: OWNER_ID,
                  start: "present",
                  message: {
                    from: "person",
                    text: "Can you check the rollout plan?",
                  },
                },
              ]
            : [],
      }),
    },
  });

/** Holds the page back until the host client can send a request. */
export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => {
      if (FROM_COPY)
        transportEvidenceRelay.reportFinalStop(HOST_ID, "previous-session");
      setReady(true);
    });
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

const TASK: ShellTask = {
  epicId: EPIC_ID,
  tabId: "tab-old-chat-eye",
  paneId: "pane-old-chat-eye",
  node: {
    id: CHAT_ID,
    instanceId: TILE_INSTANCE_ID,
    type: "chat",
    name: THREAD ? "A thread" : "An old bot",
    ...(peer || FROM_COPY ? { ownerUserId: peer ?? OWNER_ID } : {}),
    hostId: HOST_ID,
  },
};
if (SHELL) {
  placeTask(TASK);
  SESSION.store.setState({ snapshotLoaded: true });
}

const tile = (instanceId: string) => (
  <ChatTile
    node={{ ...TASK.node, instanceId }}
    viewTabId={TASK.tabId}
    tileId={TASK.paneId}
    isActive
  />
);

let showTile: ((value: boolean) => void) | null = null;
let remountTile: ((id: string | null | undefined) => void) | null = null;
function RemountableTile() {
  const [shown, setShown] = useState(true);
  const [instance, setInstance] = useState<string | null>(TILE_INSTANCE_ID);
  const [mount, setMount] = useState(0);
  useEffect(() => {
    showTile = setShown;
    remountTile = (id) => {
      if (id !== undefined) setInstance(id);
      setMount((value) => value + 1);
    };
    return () => {
      showTile = null;
      remountTile = null;
    };
  }, []);
  return (
    <TabBodySelectedContext value={shown}>
      <div
        key={mount}
        style={{
          display: "contents",
          visibility: shown ? "visible" : "hidden",
        }}
      >
        {instance === null ? null : tile(instance)}
      </div>
    </TabBodySelectedContext>
  );
}

function chatTile() {
  if (PARAMS.has("twoViews"))
    return (
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <RemountableTile />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <ChatTile
            node={{ ...TASK.node, instanceId: secondTile }}
            viewTabId={TASK.tabId}
            tileId="second-pane"
            isActive={false}
          />
        </div>
      </div>
    );
  if (activity === "restored")
    return (
      <OutsideActivityTile
        epicId={EPIC_ID}
        viewTabId={TASK.tabId}
        node={makeOutsideActivityTileRef({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: HOST_ID,
          ownerUserId: undefined,
          courier: true,
          filter: "all",
          name: "Activity",
          lineId: activityId(courierLocalDay(NEW_AT), ""),
          day: courierLocalDay(NEW_AT),
          place: null,
        })}
      />
    );
  return resetHost ? <RemountableTile /> : tile(TILE_INSTANCE_ID);
}
const chatTileElement = chatTile();

let setTileHiddenState: ((hidden: boolean) => void) | null = null;

function RetainedTileShell(props: { readonly children: ReactNode }): ReactNode {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setTileHiddenState = setHidden;
    return () => {
      setTileHiddenState = null;
    };
  }, []);
  if (SHELL)
    return (
      <TaskShell task={TASK} queryClient={queryClient}>
        {props.children}
      </TaskShell>
    );
  const content = (
    <div
      className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground"
      style={{
        ...(TILE_WIDTH === null ? {} : { width: `${String(TILE_WIDTH)}px` }),
        ...(hidden ? { display: "none" } : {}),
      }}
    >
      {props.children}
    </div>
  );
  return SAMPLE_SCENE ? (
    <SampleSceneProvider>{content}</SampleSceneProvider>
  ) : (
    content
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      <RetainedTileShell>
                        <MobileHeaderChatContext value={HEADER_CHAT}>
                          {FIND ? (
                            <TileFindScope
                              node={{
                                id: CHAT_ID,
                                instanceId: TILE_INSTANCE_ID,
                                type: "chat",
                              }}
                              viewTabId={TASK.tabId}
                              tileId={TASK.paneId}
                              epicId={EPIC_ID}
                              isActive
                            >
                              {chatTileElement}
                            </TileFindScope>
                          ) : (
                            chatTileElement
                          )}
                        </MobileHeaderChatContext>
                        {MENU ? (
                          <DropdownMenu open>
                            {/* Anchor the open drawer menu inside the viewport for pointer input. */}
                            <DropdownMenuTrigger
                              className="fixed bottom-4 left-4"
                              aria-label="Chat menu"
                            />
                            <DropdownMenuContent>
                              <DetailedViewMenuItem
                                chat={{
                                  chatId: CHAT_ID,
                                  hostId: HOST_ID,
                                  instanceId: TILE_INSTANCE_ID,
                                }}
                                onSwitched={() => undefined}
                              />
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </RetainedTileShell>
                      <Toaster />
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
setMessageButtonPositionFromLocation();
createRoot(container).render(<RouterProvider router={router} />);

window.__eyeProbe = {
  ready: true,
  reads,
  indexPending: () => finishIndex !== null,
  gapPending: () => sendGap !== null,
  finishIndex: () => finishIndex?.(),
  sendGap: () => sendGap?.(),
  restoreComputer: () => {
    // The live subscription replaces the one that served the copy.
    liveCallbacks = null;
    transportEvidenceRelay.sessionEstablished(
      HOST_ID,
      "restored-session",
      "local-ws",
      null,
    );
  },
  saveDraft: (draft) => {
    useComposerDraftStore
      .getState()
      .replaceDraft(
        ADDRESS,
        typeof draft === "string"
          ? { type: "doc", content: plainTextParagraphs(draft) }
          : draft,
        null,
      );
  },
  sendText: () => {
    if (liveCallbacks === null) throw new Error("the chat asked nothing yet");
    const chat = pagedChat(liveCallbacks);
    const frame = pagedAnswer(chat);
    if (FROM_COPY) {
      liveCallbacks.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          access: { role: "owner", ownerUserId: OWNER_ID, canAct: false },
          accessVerdict: { kind: "refused", code: "read-only-pool" },
        },
      });
    } else emitOpeningText(liveCallbacks, frame, []);
    liveCallbacks.onSkeletonChunk(indexOf(ADDRESS, chat));
  },
  refuse: () => {
    liveCallbacks?.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FORBIDDEN",
          reason: "You no longer have access to this chat.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  },
  finishResume: () => {
    const send = resumeIndex;
    resumeIndex = null;
    send?.();
  },
  resumeCounts: () => resumeCounts,
  sent: () => sent,
  answer: () => {
    if (liveCallbacks === null) throw new Error("the chat asked nothing yet");
    const held = answered ? transcript : transcript.slice(LATE_TURNS * 2);
    // The tile asks for pages while it takes the answer.
    answered = true;
    sendSnapshot(liveCallbacks, held);
  },
  setWorking: (turnId) => {
    const last = transcript.findLast((row) => row.role === "user");
    if (!liveCallbacks || !last) throw new Error("Expected an open chat");
    liveCallbacks.onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: turnId === null ? "idle" : "running",
      activeTurn:
        turnId === null
          ? null
          : runningTurn(turnId, last.messageId, Date.now()),
      turnInProgress: turnId !== null,
      sendWouldQueue: false,
    });
  },
  hostRecordsSend: (text) => {
    transcript = [...transcript, ...sendRows(text)];
    if (currentHistory === "unfolded") currentHistory = "folded";
    currentHistoryRevision += 1;
    listChat(currentHistory, currentHistoryRevision);
    if (liveCallbacks !== null) sendSnapshot(liveCallbacks, transcript);
  },
  settleHistory: (state, reconnect) => {
    if (!liveCallbacks) throw new Error("Expected a subscribed chat");
    currentHistory = state;
    currentHistoryRevision++;
    if (peer) listCloudChat(state);
    if (lateRecord === "own") listChat(state, currentHistoryRevision);
    if (initialKind !== null) {
      const saidAnotherRole =
        initialKind === "updating" || initialKind === "agent";
      initialKind = PARAMS.get("afterKind");
      if (saidAnotherRole) {
        liveCallbacks.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          ...accessForAnswer(),
        });
      }
      listChat(state, currentHistoryRevision);
    } else if (reconnect) {
      liveCallbacks.onConnectionStatus("reconnecting", null, null, null);
      sendSnapshot(liveCallbacks, transcript);
    } else {
      liveCallbacks.onChatHistoryChanged({
        kind: "chatHistoryChanged",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hasBinaryPayload: false,
        history: {
          value: liveHistoryFactFor(state),
          revision: currentHistoryRevision,
        },
      });
    }
  },
  jumpEnd: () =>
    useChatTranscriptJumpStore.getState().requestJump({
      tileInstanceId: TILE_INSTANCE_ID,
      chatId: CHAT_ID,
      publicId: null,
      target: { kind: "end" },
    }),
  jumpTo: (messageId) =>
    useChatTranscriptJumpStore.getState().requestJump({
      tileInstanceId: TILE_INSTANCE_ID,
      chatId: CHAT_ID,
      publicId: null,
      target: {
        kind: "message",
        messageId,
      },
    }),
  setDefaultDetailed: setDefaultDetailedView,
  chooseView: (detailed) => {
    setCourierDetailedView(CHAT_ID, detailed);
  },
  beginLayoutSession: () => {
    useLayoutEditorStore.getState().beginSession({
      entry: "pointer",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
  },
  endLayoutSession: () => {
    useLayoutEditorStore.getState().endSession();
  },
  setTileHidden: (hidden) => {
    setTileHiddenState?.(hidden);
  },
  openFind: () => {
    useTileFindStore.getState().openForTile(TILE_INSTANCE_ID);
  },
  closeFind: () => {
    useTileFindStore.getState().close(TILE_INSTANCE_ID);
  },
  setMinimapSide: (side) => {
    const layout = useLayoutStore.getState();
    layout.setArrangement({ ...layout.arrangement, minimapSide: side });
  },
  insertLineAbove: () => {
    const transcript = document.querySelector("[data-chat-transcript]");
    const parent = transcript?.parentElement;
    if (
      !(transcript instanceof HTMLElement) ||
      !(parent instanceof HTMLElement)
    ) {
      throw new Error("missing transcript container");
    }
    const line = document.createElement("div");
    line.dataset.testid = "line-above-transcript";
    line.style.height = "40px";
    line.style.flexShrink = "0";
    parent.insertBefore(line, transcript);
  },
};
