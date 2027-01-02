import type { ChatAttachmentReadClient } from "@/components/chat/chat-attachment-scope-context";
import {
  localSendHiddenPromptIds,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import {
  transcriptQueue,
  transcriptPendingRows,
} from "@/components/chat/transcript-queue";
import { paintStream, attachmentClient } from "./chat-record-host";
import { recordProjection } from "@/stores/chats/rendered-messages";
import { moveJumpHold } from "@/stores/chats/__tests__/jump-hydration-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ran } from "@/components/courier/__tests__/courier-webhook-folds-support";
import { PendingInterviewCard } from "@/components/chat/segments/pending-interview/pending-interview-card";
import {
  issueRow,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useFocusedLocate } from "@/hooks/chats/use-chat-locate-row";
import type {
  ChatUnreadRepliesRequest,
  ChatUnreadRepliesResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { unreadSource } from "@/components/courier/unread-reply";
import { ChatUnreadScope } from "@/components/courier/courier-thread-provider";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { requestScrollToTop } from "@/lib/dom/scroll-to-top-request";
import { appLogger } from "@/lib/logger";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { fetchRemoteHosts } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createAppQueryClient } from "@/lib/query-client";
import { currentWindowCanProveRow } from "@/components/chat/chat-follow-window-proof";
import { renderedRowStamp } from "@/components/chat/chat-rendered-tail-proof";
import {
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useStore, type StoreApi } from "zustand";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import type {
  ChatRequestInput,
  ChatRequestSecret,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
  settlement,
  stampOf,
  type InputRequest,
} from "@/stores/chats/__tests__/request-test-support";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatActiveTurn,
  ChatRequest,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
  type ChatScrollRequestOutcome,
} from "@/components/chat/chat-messages";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import { ElementHeightCapOverrideContext } from "@/components/chat/element-height-cap";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { buildPinnedTodoRenderState } from "@/components/chat/chat-pinned-todos";
import { queuedPromptMessageIds } from "@/components/chat/chat-queue-utils";
import { withholdUnpaintedRows } from "@/components/chat/chat-special-segment";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { foldBackgroundEventRows } from "@/stores/chats/background-event-fold";
import { foldTraycerNoticeRows } from "@/stores/chats/traycer-notice-fold";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  createChatSessionStore,
  isWindowedTranscript,
  type ChatSessionStoreHandle,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { pendingHydrationRestore } from "@/stores/chats/chat-tab-pending-hydration-restore";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import {
  peekSavedChatTabState,
  saveChatTabState,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type {
  OrdinalRange,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BROWSER_STREAM_FLUSH_TIMERS,
  createStreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { useTileMinimapStore } from "@/stores/tile-minimap";
import {
  EPIC_ID,
  readGeometry,
  readPillShown,
  scrollNode,
  setInstanceLive,
  TASK_ID,
  type ChatScrollGeometry,
  type HideKind,
} from "./chat-scroll-model-support";
import { BotsViewProviders } from "./chat-scroll-model-bots";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * THE WINDOWED LINE of `chat-scroll-model.tsx` (`?line=windowed`): the line
 * production renders. The REAL chat session store - production's runtime
 * environment, stream-flush coordinator and memory accountant - is fed by a
 * host double, and its state is projected to `ChatMessages` the way
 * `ChatTileSessionViewBody` does it (`useRenderedMessages` →
 * `withholdUnpaintedRows` → `foldBackgroundEventRows` → `foldTraycerNoticeRows` →
 * `buildPinnedTodoRenderState`), with the props `ChatSessionMessagesSurface`
 * passes: the window, the viewport and find reports wired to the store, its
 * baseline epoch, hydration sequence and cold-rewritten ids.
 *
 * The host double serves what the host serves from the protocol's own
 * functions: the row projection, `buildRowSkeleton`, `sliceTranscriptTail`
 * for the bounded snapshot, `sliceTranscriptRange` for a `loadRange` (sliced
 * when it answers, after `latencyMs`), and `accumulateEvent` for a streaming
 * record. It broadcasts an append in the order the host's append republish
 * does (`windowed-append-republish.test.ts`): the shared frame, the bounded
 * snapshot at the new `rowCount` and the HELD index revision, then the
 * `indexChanged` delta.
 */

const OWNER_ID = "owner-scroll";
const HOST_ID = "host-scroll";
/** One skeleton chunk per this many rows, as the host streams the index. */
const SKELETON_CHUNK_ROWS = 64;

const pictures = new Map<string, Promise<string>>();
const pictureClient: ChatAttachmentReadClient = {
  requestWithSignal() {
    return Promise.reject(new Error("Unexpected artifact read"));
  },
  async requestWithOptions(_, { hash }) {
    if (Reflect.get(window, "chatPictureMissing"))
      return { ok: false, reason: "missing" };
    const bytesBase64 = await pictures.get(hash);
    if (!bytesBase64) throw new Error("Missing picture");
    return { ok: true, bytesBase64, mediaType: "image/png" };
  },
};

const params = new URLSearchParams(window.location.search);
const paint = params.has("paint");
let edits = 0;
const paired = paint && params.has("paired");
/**
 * `?shape=longTail`: a long chat whose replies are several parts each, mostly
 * one-liners with a tail of tall ones, so a row's height says little about its
 * byte size and the list's running averages see hydrated and cold rows of
 * very different heights. `?turns=` sets the length (300 for this shape).
 */
const LONG_TAIL = params.get("shape") === "longTail";
const TURNS = Number(params.get("turns") ?? (LONG_TAIL ? 300 : 160));
/**
 * The bounded snapshot's tail budget. Production's is 256 KiB, which over
 * these text-only records would hydrate most of the chat; 16 KiB leaves the
 * last few turns hot and everything above cold, which is what a tool-heavy
 * chat of this length looks like at production's budget.
 */
const TAIL_BYTES = Number(params.get("tailBytes") ?? 16 * 1024);
/** The gap between two skeleton chunks; `?skeletonChunkMs=` slows the index
 *  stream down the way a slow link does. */
const SKELETON_CHUNK_MS = Number(params.get("skeletonChunkMs") ?? 0);
/**
 * `?heightCap=`: the tallest element the transcript may assume, in px, in
 * place of the browser's measured cap (about 16.7 million px). A cap of a few
 * thousand px makes this fixture's few hundred rows a chat taller than it, so
 * the list holds a slice of the chat (`transcript-row-slice.ts`).
 */
const HEIGHT_CAP_PARAM = params.get("heightCap");
const HEIGHT_CAP = HEIGHT_CAP_PARAM === null ? null : Number(HEIGHT_CAP_PARAM);

/**
 * The composer dock the transcript scrolls under (`composerOverlayHeight`,
 * which the tile measures off the lower surfaces). It grows with the draft,
 * 130px for one line to 173px at eight, as the real dock does, and returns to
 * one line once the composer clears on send.
 */
const DOCK_ONE_LINE_PX = 130;
const DOCK_EIGHT_LINES_PX = 173;

function dockHeightFor(lines: number): number {
  const extra = Math.min(Math.max(lines, 1), 8) - 1;
  return (
    DOCK_ONE_LINE_PX +
    Math.round((extra * (DOCK_EIGHT_LINES_PX - DOCK_ONE_LINE_PX)) / 7)
  );
}

/**
 * `?dock=none`: the list is drawn with no composer dock under it
 * (`composerOverlayHeight` 0), the page a read-only transcript, such as a bot
 * chat's, shows.
 */
const NO_DOCK = params.get("dock") === "none";

/**
 * `?view=bots`: the chat is drawn in the bots view of a bot's chat (the
 * courier skin), which shows only what the bot sent the person and what the
 * person wrote. Without it every row is drawn. The probe's `setView` switches
 * it live, as the eye toggle does.
 */
type FixtureView = "bots" | "detailed";
const INITIAL_VIEW: FixtureView =
  params.get("view") === "bots" ? "bots" : "detailed";

/** How many times the list has reported that the reader moved it. A module
 *  counter with one stable reporter, so counting re-renders nothing. */
let readerMovedReports = 0;
function noteReaderMoved(): void {
  readerMovedReports += 1;
}

/** The message id of the person's message steered into a running turn. */
const STEERED_MESSAGE_ID = "steered-person-message";

const APPEND_SNAPSHOT = params.get("appendSnapshot") !== "none";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

/**
 * `?question=text`, `=choice`, `=two` or `=picks`: the probe's `askQuestion` puts an
 * open question card at the end of the last reply, with a typed answer, with
 * choices and "Something else…", two typed questions on two pages, or two choice pages. What streams
 * next lands below it, in its own block. The host accepts its answer at once.
 * `?question=permission` asks to run a command and records the decision.
 */
const QUESTION = params.get("question");
// Question cards already register their session. Connect the list to it
// when testing passive follow with the bots view providers.
const LIST_HOST_ID =
  params.has("questionSession") ||
  params.has("passiveFollow") ||
  params.has("proofSession")
    ? HOST_ID
    : null;

function questionFor(requestId: string): ChatRequestInput {
  const typed = { pick: null, type: "text" as const, options: [] };
  const first = choiceField("first", {
    label: "What should the release note say?",
    ...(QUESTION === "choice" || QUESTION === "picks" ? { pick: null } : typed),
  });
  const second = choiceField("second", {
    label: "Who signs it off?",
    ...(QUESTION === "picks" ? { pick: null } : typed),
  });
  return questionInput(
    `Question ${requestId}`,
    QUESTION === "two" || QUESTION === "picks" ? [first, second] : [first],
  );
}

/** `?edit=1`: the person's last message is open in its inline editor. */
const EDIT_LAST = params.get("edit") === "1";

type UserRecord = Extract<Message, { role: "user" }>;
type AssistantRecord = Extract<Message, { role: "assistant" }>;
type AcceptedMessage = Parameters<
  ChatStreamCallbacks["onMessageAccepted"]
>[0]["message"];

function promptContent(text: string): JsonContent {
  const paragraphs = text.split("\n\n").map((paragraph) => ({
    type: "paragraph",
    content: [{ type: "text", text: paragraph }],
  }));
  return { type: "doc", content: paragraphs };
}

function userRecord(
  messageId: string,
  content: JsonContent,
  timestamp: number,
): UserRecord {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function acceptedCopy(record: UserRecord): AcceptedMessage {
  return {
    role: "user",
    messageId: record.messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: record.message.content,
      browserAnnotations: [],
    },
    timestamp: record.timestamp,
    sessionAnchor: null,
  };
}

function textDelta(blockId: string, delta: string, timestamp: number) {
  return { type: "text.delta" as const, blockId, timestamp, delta };
}

function reasoningDelta(blockId: string, delta: string, timestamp: number) {
  return { type: "reasoning.delta" as const, blockId, timestamp, delta };
}

function textCompleted(blockId: string, timestamp: number) {
  return { type: "text.completed" as const, blockId, timestamp };
}

function assistantRecord(
  messageId: string,
  turnId: string,
  timestamp: number,
): AssistantRecord {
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
    blocks: [],
    startedAt: timestamp,
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function replyText(index: number, paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_unused, paragraph) =>
      `Reply ${String(index)}, paragraph ${String(paragraph + 1)}. ` +
      "The quick brown fox jumps over the lazy dog. ".repeat(6),
  ).join("\n\n");
}

/** A finished reply, written the way the host's accumulator writes one. */
function completedReply(
  messageId: string,
  turnId: string,
  text: string,
  timestamp: number,
): AssistantRecord {
  const blockId = `${messageId}:text`;
  const blocks = accumulateEvent(
    accumulateEvent([], textDelta(blockId, text, timestamp)),
    textCompleted(blockId, timestamp),
  );
  return { ...assistantRecord(messageId, turnId, timestamp), blocks };
}

/**
 * `?splitTurn=` names a turn whose reply is four text blocks, which the list
 * draws as four parts (`assistant:<turn>#<segment>`): a reading position saved
 * inside it names a part, which a cold mount cannot resolve until the turn
 * hydrates. `?inflate=` gives the turn before it that many one-word
 * paragraphs: a row far taller than the byte estimate its placeholder takes.
 */
const SPLIT_TURN = params.has("splitTurn")
  ? Number(params.get("splitTurn"))
  : null;
const INFLATE_PARAGRAPHS = Number(params.get("inflate") ?? 0);
/** `?shortAfterSplit=1`: every turn after the split one is a one-line
 *  question and a one-line reply, so the split turn sits in the last
 *  screenful even while it is a placeholder. */
const SHORT_AFTER_SPLIT = params.get("shortAfterSplit") === "1";
const DAY_BOUNDARY_TURN = params.has("dayBoundaryTurn")
  ? Number(params.get("dayBoundaryTurn"))
  : null;
const DAY_MS = 24 * 60 * 60_000;

function isShortTurn(turn: number): boolean {
  return SHORT_AFTER_SPLIT && SPLIT_TURN !== null && turn > SPLIT_TURN;
}
/** `?mountLater=1`: the store subscribes at load but the tab opens only when
 *  the probe says so (`mountNow`), the way a tab reopened in a new renderer
 *  session mounts over a window that holds only the bootstrap tail. */
const MOUNT_LATER = params.get("mountLater") === "1";
/** `?incompleteRow=<rowId>`: every range answer lists that row in
 *  `incompleteRowIds`, as a host that cannot serve its whole record set does. */
const INCOMPLETE_ROW = params.get("incompleteRow");

function splitReply(
  messageId: string,
  turnId: string,
  timestamp: number,
): AssistantRecord {
  let blocks: AssistantRecord["blocks"] = [];
  for (let part = 1; part <= 4; part += 1) {
    const blockId = `${messageId}:text-${String(part)}`;
    const text = Array.from(
      { length: 4 },
      (_unused, paragraph) =>
        `Part ${String(part)}, paragraph ${String(paragraph + 1)}. ` +
        "The quick brown fox jumps over the lazy dog. ".repeat(6),
    ).join("\n\n");
    blocks = accumulateEvent(
      accumulateEvent(blocks, textDelta(blockId, text, timestamp)),
      textCompleted(blockId, timestamp),
    );
  }
  return { ...assistantRecord(messageId, turnId, timestamp), blocks };
}

function replyFor(turn: number, timestamp: number): AssistantRecord {
  const messageId = `message-${String(turn * 2 + 1)}`;
  const turnId = `turn-${String(turn)}`;
  if (params.has("passiveFollow") && turn === TURNS - 1) {
    return completedReply(
      messageId,
      turnId,
      replyText(turn * 2 + 1, 40),
      timestamp,
    );
  }
  if (turn === SPLIT_TURN) return splitReply(messageId, turnId, timestamp);
  if (
    SPLIT_TURN !== null &&
    turn === SPLIT_TURN - 1 &&
    INFLATE_PARAGRAPHS > 0
  ) {
    const text = Array.from(
      { length: INFLATE_PARAGRAPHS },
      (_unused, line) => `w${String(line)}`,
    ).join("\n\n");
    return completedReply(messageId, turnId, text, timestamp);
  }
  if (isShortTurn(turn)) {
    return completedReply(messageId, turnId, "Short reply.", timestamp);
  }
  const paragraphs = turn % 9 === 4 ? 14 : 1 + ((turn * 7) % 6);
  return completedReply(
    messageId,
    turnId,
    replyText(turn * 2 + 1, paragraphs),
    timestamp,
  );
}

function seeded(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

function longTailSegment(
  rand: () => number,
  turn: number,
  segment: number,
): string {
  const r = rand();
  if (r < 0.6) return `Step ${String(turn)}.${String(segment)}: checked it.`;
  if (r < 0.85) {
    return Array.from(
      { length: 2 + Math.floor(rand() * 3) },
      (_unused, paragraph) =>
        `Turn ${String(turn)} part ${String(segment)} paragraph ${String(paragraph + 1)}. ` +
        "The quick brown fox jumps over the lazy dog. ".repeat(
          3 + Math.floor(rand() * 5),
        ),
    ).join("\n\n");
  }
  if (r < 0.95) {
    return Array.from(
      { length: 8 + Math.floor(rand() * 7) },
      (_unused, paragraph) =>
        `Long ${String(turn)}.${String(segment)} paragraph ${String(paragraph + 1)}. ` +
        "The quick brown fox jumps over the lazy dog. ".repeat(6),
    ).join("\n\n");
  }
  return Array.from(
    { length: 30 },
    (_unused, item) => `- item ${String(item)}`,
  ).join("\n");
}

/** A `?shape=longTail` reply: up to eight text parts, each after a short
 *  reasoning block, drawn from a fixed per-turn seed. */
function longTailReply(turn: number, timestamp: number): AssistantRecord {
  const messageId = `message-${String(turn * 2 + 1)}`;
  const turnId = `turn-${String(turn)}`;
  const rand = seeded(turn * 7919 + 17);
  const segments = 1 + Math.floor(Math.pow(rand(), 2) * 8);
  let blocks: AssistantRecord["blocks"] = [];
  for (let segment = 0; segment < segments; segment += 1) {
    const reasoningId = `${messageId}:reasoning-${String(segment)}`;
    blocks = accumulateEvent(
      accumulateEvent(
        blocks,
        reasoningDelta(
          reasoningId,
          `Thinking about step ${String(segment)}.`,
          timestamp,
        ),
      ),
      { type: "reasoning.completed" as const, blockId: reasoningId, timestamp },
    );
    const textId = `${messageId}:text-${String(segment)}`;
    blocks = accumulateEvent(
      accumulateEvent(
        blocks,
        textDelta(textId, longTailSegment(rand, turn, segment), timestamp),
      ),
      textCompleted(textId, timestamp),
    );
  }
  return { ...assistantRecord(messageId, turnId, timestamp), blocks };
}

/** A finished tool call: with `sendToPerson`, a message to the person;
 *  without, a plain command. */
function toolBlocks(
  messageId: string,
  timestamp: number,
  sendToPerson: string | null,
) {
  const blockId = `${messageId}:tool`;
  const toolName =
    sendToPerson === null ? "Bash" : "mcp__traycer_a2a__traycer_send_message";
  const agentMessageSend =
    sendToPerson === null
      ? null
      : {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: sendToPerson,
          responseId: null,
          expectReply: false,
        };
  return accumulateEvent(
    accumulateEvent([], {
      type: "tool_call.started" as const,
      blockId,
      timestamp,
      toolName,
      input:
        sendToPerson === null
          ? { command: "ls -la" }
          : {
              receiverAgentId: COURIER_PERSON_RECIPIENT,
              message: sendToPerson,
            },
      agentMessageSend,
    }),
    {
      type: "tool_call.completed" as const,
      blockId,
      timestamp: timestamp + 1,
      toolName,
      agentMessageSend,
      imageResults: [],
    },
  );
}

/**
 * `?botSends=N`: N finished bot turns after the last turn, each one message
 * to the person of `?botSendLines=` paragraphs, which the bots view draws as
 * a bubble. `?unseenSends=K`: the person has last seen the chat just before
 * the last K of them, and the chat was last written after the newest, so a
 * `?view=bots` page opens with K new replies.
 */
const ARRIVALS = Number(params.get("arrivals") ?? 0);
const BOT_SENDS = Number(params.get("botSends") ?? 0);
const BOT_SEND_LINES = Number(params.get("botSendLines") ?? 1);
const UNSEEN_SENDS = params.has("unseenSends")
  ? Number(params.get("unseenSends"))
  : null;

/** `?botWork=N`: N paragraphs of the bot's own work before each of its sends. */
const BOT_WORK = Number(params.get("botWork") ?? 0);
/** `?nestedSends=1`: each send is made by a subagent of the bot's, inside its
 * card. */
const NESTED_SENDS = params.get("nestedSends") === "1";
/** `?botTurnSends=N`: N such sends in each of the bot's turns, for one. */
const BOT_TURN_SENDS = Number(params.get("botTurnSends") ?? 1);

// Mix runs of skill updates with uneven replies and day boundaries so a
// page can join a lone skill to the run on the previous page.
const MIXED_SENDS = params.has("mixedSends");

// In the recount cases the loaded tail consists of sends made after opening.
// Put those sends beyond the opening clock too. A lagging list alone does
// not imply a send arrived after the reader.
const laterSends = Date.now() + DAY_MS;
function botSendAt(index: number): number {
  if (
    params.has("unreadThrough") &&
    index > Number(params.get("unreadThrough"))
  )
    return laterSends + index * 10;
  const days = MIXED_SENDS ? Math.floor(index / 16) : 0;
  // `?sameSendTime=1`: every unread send is stamped with one time.
  const place = params.has("sameSendTime")
    ? Math.min(index, BOT_SENDS - (UNSEEN_SENDS ?? 1))
    : index;
  return 1_000_000 + place * 10 + days * DAY_MS;
}

// `?staggerUnreadTurn=1`: the first unread turn opens with a send the person
// has read.
function botSubSendAt(index: number, send: number): number {
  const readBefore =
    params.has("staggerUnreadTurn") &&
    send === 0 &&
    index === BOT_SENDS - (UNSEEN_SENDS ?? 1);
  return botSendAt(index) - (readBefore ? 6 : 0);
}

const BOT_SEND_READING =
  UNSEEN_SENDS === null
    ? null
    : {
        lastSeenAt: botSendAt(BOT_SENDS - UNSEEN_SENDS) - 5,
        // Later sends can fill the entire loaded tail without belonging
        // to the unread interval captured on opening.
        updatedAt:
          botSendAt(
            Number(
              params.get("listThrough") ??
                params.get("unreadThrough") ??
                BOT_SENDS + ARRIVALS - 1,
            ),
          ) + 5,
      };

function sendBlocks(
  sendId: string,
  timestamp: number,
  text: string,
): AssistantRecord["blocks"] {
  const blocks = toolBlocks(sendId, timestamp, text);
  if (!NESTED_SENDS) return blocks;
  const cardId = `${sendId}:subagent`;
  return [
    {
      type: "subagent",
      agentType: null,
      blockId: cardId,
      name: "worker",
      task: "Send the update.",
      progressUpdates: [],
      result: null,
      status: "completed",
      timestamp,
      startedAt: timestamp,
      spawnToolCallId: null,
      stopped: false,
      workflowMeta: null,
      parentBlockId: null,
    },
    ...blocks.map((block) => ({ ...block, parentBlockId: cardId })),
  ];
}

function botSendBlocks(
  sendId: string,
  name: string,
  timestamp: number,
): AssistantRecord["blocks"] {
  const index = Number.parseInt(name, 10);
  if (MIXED_SENDS && index % 12 < 5) {
    const [tool] = toolBlocks(sendId, timestamp, null);
    if (tool.type !== "tool_call") throw new Error("Expected a tool call");
    return [
      {
        ...tool,
        toolName: "traycer_save_skill",
        skillChange: {
          operation: "update",
          environmentId: "env-1",
          skillId: `skill-${name}`,
          version: "v2",
          name: `notes-${name}`,
          waiting: false,
        },
      },
    ];
  }
  const lines = MIXED_SENDS
    ? [1, 3, 1, 9, 2, 1, 6, 2, 5, 1, 1, 4, 2][index % 13]
    : BOT_SEND_LINES;
  const text = Array.from(
    { length: lines },
    (_line, line) => `Update ${name}, line ${String(line + 1)}.`,
  ).join("\n\n");
  return [
    ...Array.from({ length: BOT_WORK }, (_work, part) => ({
      ...replyFor(part, timestamp).blocks[0],
      blockId: `${sendId}-work-${String(part)}`,
    })),
    ...sendBlocks(sendId, timestamp, text),
  ];
}

const foldFirstUnread = params.get("foldFirstUnread");
const unreadIssues =
  foldFirstUnread === null || UNSEEN_SENDS === null
    ? []
    : [BOT_SENDS - UNSEEN_SENDS - 1, BOT_SENDS - UNSEEN_SENDS];

function channelMessage(index: number): Message {
  return outsideRow(
    priya(`arrival-${String(index)}`, botSendAt(BOT_SENDS + index)),
  );
}

function botSendRecords(): Message[] {
  const sends = Array.from({ length: BOT_SENDS }, (_unused, index) => {
    const messageId = `bot-send-${String(index)}`;
    const timestamp = botSendAt(index);
    return {
      ...assistantRecord(messageId, `turn-${messageId}`, timestamp),
      blocks: Array.from({ length: BOT_TURN_SENDS }, (_send, send) =>
        send === 0
          ? botSendBlocks(messageId, String(index), botSubSendAt(index, send))
          : botSendBlocks(
              `${messageId}-${String(send)}`,
              `${String(index)}.${String(send)}`,
              botSubSendAt(index, send),
            ),
      ).flat(),
    };
  });
  if (!unreadIssues.length) return sends;
  return sends.flatMap((send, index): Message[] => {
    if (!unreadIssues.includes(index)) return [send];
    const id = `issue-${String(index)}`;
    return [
      issueRow(id, botSendAt(index) - 1, "CHECKOUT-1"),
      {
        ...send,
        blocks: send.blocks.map((block): AssistantRecord["blocks"][number] => {
          if (block.type !== "tool_call" || !block.agentMessageSend)
            return block;
          return {
            ...block,
            answersEvent: { messageId: id },
            ...(foldFirstUnread === "1" ? { reading: "skippable" } : {}),
          };
        }),
      },
    ];
  });
}

/** Varied heights: one to six paragraphs, and every ninth reply a long one. */
function initialRecords(): Message[] {
  return Array.from({ length: TURNS }, (_unused, turn) => {
    const dayOffset =
      DAY_BOUNDARY_TURN !== null && turn >= DAY_BOUNDARY_TURN ? DAY_MS : 0;
    const timestamp = dayOffset + 1_000 + turn * 10;
    return [
      userRecord(
        `message-${String(turn * 2)}`,
        promptContent(
          isShortTurn(turn)
            ? `Question ${String(turn)}`
            : `Question ${String(turn)}: ${"what about this? ".repeat(1 + (turn % (LONG_TAIL ? 3 : 5)))}`,
        ),
        timestamp,
      ),
      LONG_TAIL
        ? longTailReply(turn, timestamp + 1)
        : replyFor(turn, timestamp + 1),
    ];
  }).flat();
}

function sameEntry(a: RowSkeletonEntry, b: RowSkeletonEntry): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface PendingSend {
  readonly messageId: string;
  readonly clientActionId: string;
  readonly content: JsonContent;
}

/**
 * The host's side of one chat on the windowed line. Its records are the
 * transcript; every frame it sends is derived from them at send time.
 */
class WindowedHostDouble {
  private records: Message[] = [
    ...initialRecords(),
    ...botSendRecords(),
    ...Array.from({ length: ARRIVALS }, (_, i) => channelMessage(i)),
  ];
  private readonly events: ChatEvent[] = unreadIssues.flatMap((index) =>
    ran(
      `turn-bot-send-${String(index)}`,
      `issue-${String(index)}`,
      botSendAt(index),
    ),
  );
  private digestReviewChanged = false;
  private unavailableTailActive = false;
  private callbacks: ChatStreamCallbacks | null = null;
  private epoch = 1;
  /** This subscriber's index revision: `null` until the bootstrap stream. */
  private indexRevision: number | null = null;
  private skeleton: readonly RowSkeletonEntry[] = [];
  private activeTurnId: string | null = null;
  private steerCount = 0;
  private activeUserMessageId: string | null = null;
  /** The running turn's reply while only its deltas have been sent. */
  private unwritten: AssistantRecord | null = null;
  private latencyMs = 120;
  private pendingRanges = 0;

  get rangeInFlight(): boolean {
    return this.pendingRanges > 0;
  }
  private clock = (DAY_BOUNDARY_TURN !== null ? DAY_MS : 0) + 2_000_000;
  private readonly unaccepted: PendingSend[] = [];
  private readonly startedAt = performance.now();
  readonly log: string[] = [];

  attach(callbacks: ChatStreamCallbacks): void {
    this.callbacks = callbacks;
  }

  setLatency(ms: number): void {
    this.latencyMs = ms;
  }

  private cb(): ChatStreamCallbacks {
    if (this.callbacks === null) throw new Error("the store has no stream");
    return this.callbacks;
  }

  private note(line: string): void {
    this.log.push(
      `${(performance.now() - this.startedAt).toFixed(0)}ms ${line}`,
    );
  }

  private now(): number {
    this.clock += 1;
    return this.clock;
  }

  private readonly questions: InputRequest[] = [];
  private readonly permissions: ChatRequest[] = [];
  private readonly secrets: Extract<ChatRequest, { kind: "secret" }>[] = [];

  /** The last reply's agent asks a question: an open card at its end. */
  askQuestion(requestId: string): void {
    if (QUESTION === "secret") {
      this.askSecret(requestId);
      return;
    }
    const last = this.records.at(-1);
    if (last?.role !== "assistant") throw new Error("no reply to ask from");
    if (QUESTION === "permission") {
      const request = permissionRequest(requestId, {
        allowScopes: ["once", "chat"],
      });
      this.records[this.records.length - 1] = {
        ...last,
        blocks: [
          ...last.blocks,
          {
            type: "approval",
            blockId: request.blockId,
            status: "streaming",
            timestamp: this.now(),
            toolName: "bash",
            description: null,
            inputSummary: "psql -f 0042.sql",
            inputDetail: null,
            decision: null,
            request: stampOf(requestId, null, null),
          },
        ],
      };
      this.permissions.push(request);
      this.broadcastAppend();
      return;
    }
    const input = questionFor(requestId);
    const request = inputRequest(requestId, input, {});
    const asked = accumulateEvent(last.blocks, {
      type: "tool_call.started" as const,
      blockId: request.blockId,
      timestamp: this.now(),
      toolName: "mcp__traycer_a2a__traycer_request_input",
      input: {},
      agentMessageSend: null,
    });
    this.records[this.records.length - 1] = {
      ...last,
      blocks: accumulateEvent(asked, {
        type: "request.stamped" as const,
        blockType: "tool_call" as const,
        blockId: request.blockId,
        timestamp: this.now(),
        request: stampOf(requestId, input, null),
      }),
    };
    this.questions.push(request);
    this.broadcastAppend();
  }

  private askSecret(requestId: string): void {
    const last = this.records.at(-1);
    if (last?.role !== "assistant") throw new Error("no reply to ask from");
    const secret: ChatRequestSecret = {
      name: "BROWSER_TEST_SECRET",
      reason: "Needed for this test request",
    };
    const request: Extract<ChatRequest, { kind: "secret" }> = {
      id: requestId,
      blockId: `block-${requestId}`,
      kind: "secret",
      responders: "owner",
      settlement: null,
      payload: { name: secret.name },
    };
    const asked = accumulateEvent(last.blocks, {
      type: "tool_call.started" as const,
      blockId: request.blockId,
      timestamp: this.now(),
      toolName: "mcp__traycer_a2a__traycer_request_secret",
      input: {},
      agentMessageSend: null,
    });
    this.records[this.records.length - 1] = {
      ...last,
      blocks: accumulateEvent(asked, {
        type: "request.stamped" as const,
        blockType: "tool_call" as const,
        blockId: request.blockId,
        timestamp: this.now(),
        request: {
          requestId,
          input: null,
          secret,
          settlement: null,
        },
      }),
    };
    this.secrets.push(request);
    this.broadcastAppend();
  }

  answerSecret(requestId: string): void {
    const at = this.secrets.findIndex(({ id }) => id === requestId);
    if (at === -1) throw new Error(`no open secret request ${requestId}`);
    const [request] = this.secrets.splice(at, 1);
    const settled = settlement({ outcome: "provided", at: this.now() });
    const event = {
      type: "request.stamped" as const,
      blockType: "tool_call" as const,
      blockId: request.blockId,
      timestamp: this.now(),
      request: {
        requestId,
        input: null,
        secret: {
          name: request.payload.name,
          reason: "Needed for this test request",
        },
        settlement: settled,
      },
    };
    this.records = this.records.map((record) =>
      record.role === "assistant"
        ? { ...record, blocks: accumulateEvent(record.blocks, event) }
        : record,
    );
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
    this.broadcastAppend();
  }

  /** The host accepts an answer: the card settles where it stands. */
  answerQuestion(
    requestId: string,
    answers: ChatRequestSettlement["answers"],
  ): void {
    this.note(`requestAnswer ${requestId}`);
    const at = this.questions.findIndex(({ id }) => id === requestId);
    if (at === -1) throw new Error(`no open question ${requestId}`);
    const [request] = this.questions.splice(at, 1);
    const settled = settlement({ answers, at: this.now() });
    const event = {
      type: "request.stamped" as const,
      blockType: "tool_call" as const,
      blockId: request.blockId,
      timestamp: this.now(),
      request: stampOf(requestId, request.payload, settled),
    };
    this.records = this.records.map((record) =>
      record.role === "assistant"
        ? { ...record, blocks: accumulateEvent(record.blocks, event) }
        : record,
    );
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
    this.broadcastAppend();
  }

  appendArrival(): void {
    this.records.push(channelMessage(ARRIVALS));
    this.broadcastAppend();
  }

  appendUnavailableTail(): void {
    this.unavailableTailActive = true;
    this.records.push(
      completedReply(
        "message-unavailable",
        "turn-unavailable",
        "Unavailable reply",
        this.now(),
      ),
    );
    this.broadcastAppend();
  }

  private rows(): readonly TranscriptRowDescriptor[] {
    return projectTranscriptRows({
      messages: this.records,
      events: this.events,
      activeTurnId: this.activeTurnId,
      chatId: TASK_ID,
    });
  }

  private buildSkeleton(): readonly RowSkeletonEntry[] {
    const skeleton = buildRowSkeleton(
      {
        messages: this.records,
        events: this.events,
        activeTurnId: this.activeTurnId,
        chatId: TASK_ID,
      },
      transcriptPreviewProjection,
      null,
    );
    if (!params.has("focusedIndex")) return skeleton;
    const { classes, exchangeAgentIds } = focusedRowClasses(
      this.rows(),
      this.records,
      this.events,
      null,
    );
    return skeleton.map((row, index) => ({
      ...row,
      focusedClass: classes[index],
      focusedExchangeAgentIds: exchangeAgentIds[index]?.slice(),
    }));
  }

  private activeTurn(): ChatActiveTurn | null {
    if (this.activeTurnId === null || this.activeUserMessageId === null) {
      return null;
    }
    return {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: this.activeTurnId,
      status: "running",
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      profileId: null,
      userMessageId: this.activeUserMessageId,
      startedAt: this.clock,
      updatedAt: this.clock,
      reasoningEffort: null,
      serviceTier: null,
    };
  }

  /** The bounded snapshot, at the subscriber's CURRENT revision. */
  private sendSnapshot(): void {
    const rows = this.rows();
    const lookup = buildTranscriptRecordLookup(this.records, this.events);
    const tail = sliceTranscriptTail(
      rows,
      lookup,
      this.spanReviewOmitTail ? 0 : TAIL_BYTES,
      null,
    );
    const activeTurn = this.activeTurn();
    this.note(
      `snapshot rowCount=${String(rows.length)} rev=${String(this.indexRevision)} tail=[${String(tail.fromOrdinal)},${String(rows.length)})`,
    );
    this.cb().onWindowedSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      snapshot: {
        chat: {
          id: TASK_ID,
          parentId: null,
          userId: OWNER_ID,
          hostId: HOST_ID,
          title: "Chat scroll model",
          createdAt: 1,
          updatedAt: 1,
          isTitleEditedByUser: false,
          settings: null,
          archivedAt: null,
          activeSessionChain: null,
          claudePendingWakes: [],
          pinnedUserProviderHandle: null,
        },
        access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
        chatRole:
          params.get("view") === "worker" ? { kind: "agent" } : { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        queue: { status: "idle", items: [] },
        runStatus: activeTurn === null ? "idle" : "running",
        activeTurn,
        pendingApprovals: [],
        pendingInterviews: [],
        pendingRequests: [
          ...this.questions,
          ...this.secrets,
          ...this.permissions,
        ],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChangeCount: 0,
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
        ...(params.has("focusedIndex")
          ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
          : {}),
        transcriptEpoch: this.epoch,
        rowCount: rows.length,
        indexRevision: this.indexRevision,
        tail: {
          fromOrdinal: tail.fromOrdinal,
          rowIds: [...tail.rowIds],
          incompleteRowIds: this.unavailableTailActive
            ? [...tail.incompleteRowIds, ...tail.rowIds.slice(-1)]
            : [...tail.incompleteRowIds],
          messages: [...tail.messages],
          events: [...tail.events],
          rowContext: tail.rowContext,
        },
        derived: {
          latestAssistantUsage: null,
          pinnedTodo: null,
          pinnedTaskTodoItems: [],
          latestForkableAssistantMessageId: null,
          restorableSetupInterruption: null,
          interviewAnswerability: [],
          latestAssistantAuthFailureTurnKey: null,
          setupCardWindows: [],
        },
      },
    });
  }

  showPicture(record: AssistantRecord): void {
    const existing = this.records.find(
      (row) => row.messageId === record.messageId,
    );
    const entry = record.imageResolutions.at(0);
    if (existing && entry) {
      this.cb().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: TASK_ID,
        event: {
          type: "image_resolution.updated",
          timestamp: this.now(),
          messageId: record.messageId,
          turnId: record.turnId,
          blockId: record.messageId,
          entry,
        },
      });
      return;
    }
    this.records = [
      userRecord("before", promptContent("Before"), 1),
      record,
      userRecord("after", promptContent("After"), 3),
    ];
    this.epoch++;
    this.restream();
  }

  bootstrap(): void {
    this.cb().onConnectionStatus("open", null, null, null);
    this.restream();
  }

  private pauseFinalChunk = params.has("parkedBeforeIndex");
  private pendingFinalChunk: (() => void) | null = null;

  holdFinalChunk(): void {
    this.pauseFinalChunk = true;
  }

  hasPendingFinalChunk(): boolean {
    return this.pendingFinalChunk !== null;
  }

  startPassiveFollowRestream(): void {
    this.holdFinalChunk();
    this.restream();
  }

  finishPassiveFollowRestream(): void {
    const deliver = this.pendingFinalChunk;
    if (deliver === null) throw new Error("expected a pending final chunk");
    this.pendingFinalChunk = null;
    deliver();
  }

  stageDigestReviewChange(): void {
    const messageId = `message-${String(TURNS * 2 - 1)}`;
    const turnId = `turn-${String(TURNS - 1)}`;
    this.records = this.records.map((record) =>
      record.messageId === messageId
        ? completedReply(
            messageId,
            turnId,
            `${replyText(TURNS * 2 - 1, 40)}\n\nUpdated after the snapshot.`,
            record.timestamp,
          )
        : record,
    );
    this.digestReviewChanged = true;
  }

  replayDigestReviewChange(): void {
    this.sendSnapshot();
    this.sendIndexDelta();
  }

  /** The bounded snapshot, then the skeleton in chunks. */
  private restream(): void {
    this.indexRevision = null;
    this.sendSnapshot();
    this.skeleton = this.buildSkeleton();
    const skeleton = this.skeleton;
    const epoch = this.epoch;
    const chunk = (fromOrdinal: number): void => {
      // A later re-index superseded this stream; its own restream follows.
      if (epoch !== this.epoch) return;
      const toOrdinal = Math.min(
        skeleton.length,
        fromOrdinal + SKELETON_CHUNK_ROWS,
      );
      const isFinal = toOrdinal >= skeleton.length;
      this.note(
        `skeletonChunk [${String(fromOrdinal)},${String(toOrdinal)}) final=${String(isFinal)}`,
      );
      const deliver = (): void => {
        if (epoch !== this.epoch) return;
        this.cb().onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: TASK_ID,
          chunk: {
            epoch,
            fromOrdinal,
            entries: (isFinal && this.digestReviewChanged
              ? this.buildSkeleton()
              : skeleton
            ).slice(fromOrdinal, toOrdinal),
            isFinal,
          },
        });
        if (isFinal) this.indexRevision = 0;
      };
      if (isFinal && this.pauseFinalChunk) {
        this.pauseFinalChunk = false;
        this.pendingFinalChunk = deliver;
        return;
      }
      deliver();
      if (isFinal) return;
      window.setTimeout(() => chunk(toOrdinal), SKELETON_CHUNK_MS);
    };
    chunk(0);
  }

  /** A `loadRange`, answered `latencyMs` later from the records as they are
   *  THEN - the host slices at answer time. */
  loadRange(request: ChatLoadRangeRequest): void {
    this.note(
      `loadRange ${request.requestId} [${String(request.fromOrdinal)},${String(request.toOrdinal)}]`,
    );
    this.pendingRanges += 1;
    const answer = (): void => {
      try {
        this.answerRange(request);
      } finally {
        this.pendingRanges -= 1;
      }
    };
    this.scheduleRange(request.fromOrdinal, answer);
  }

  private scheduleRange(from: number, answer: () => void): void {
    if (from < this.holdBefore) {
      this.heldRanges.push({ from, answer });
      return;
    }
    window.setTimeout(answer, this.latencyMs);
  }

  /** Ranges requested from now on wait for `answerHeldRanges`. */
  holdRanges(): void {
    this.holdBefore = Infinity;
  }

  /** Let a later page arrive first, including requests already in flight. */
  resumeRangesFrom(ordinal: number): void {
    this.holdBefore = ordinal;
    for (const { from, answer } of this.heldRanges.splice(0)) {
      this.scheduleRange(from, answer);
    }
  }

  answerHeldRanges(followUps: "hold" | "release"): void {
    const held = this.heldRanges.splice(0);
    // Answering a range can synchronously request the page beside it.
    // Install its queue before invoking any of the answers.
    this.holdBefore = followUps === "hold" ? Infinity : 0;
    this.note(`release ${String(held.length)} held ranges`);
    for (const { answer } of held) answer();
  }

  private holdBefore = 0;
  private readonly heldRanges: { from: number; answer: () => void }[] = [];
  private spanReviewOmitTail = false;

  startSpanReview(): void {
    this.spanReviewOmitTail = true;
    this.holdRanges();
    this.reindex();
  }

  private answerRange(requested: ChatLoadRangeRequest): void {
    const rows = this.rows();
    const request = this.siblingFirst
      ? {
          ...requested,
          fromOrdinal: rows.length - 1,
          toOrdinal: rows.length - 1,
        }
      : requested;
    if (this.siblingFirst === "then-hold") this.holdRanges();
    this.siblingFirst = null;
    const slice = sliceTranscriptRange(
      rows,
      buildTranscriptRecordLookup(
        this.records.filter(
          (record) => record.messageId !== params.get("missingRecordId"),
        ),
        this.events,
      ),
      {
        fromOrdinal: request.fromOrdinal,
        toOrdinal: request.toOrdinal,
        maxBytes: request.maxBytes,
      },
      null,
    );
    const lastRowId = this.skeleton.at(-1)?.rowId;
    const incomplete =
      this.unavailableTailActive &&
      lastRowId !== undefined &&
      slice.rowIds.includes(lastRowId)
        ? [...slice.incompleteRowIds, lastRowId]
        : [...slice.incompleteRowIds];
    this.note(
      `range ${request.requestId} [${String(slice.fromOrdinal)},${String(slice.fromOrdinal + slice.rowIds.length)})`,
    );
    this.cb().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      range: {
        requestId: request.requestId,
        epoch: this.epoch,
        fromOrdinal: slice.fromOrdinal,
        rowIds: [...slice.rowIds],
        incompleteRowIds: [
          ...incomplete,
          ...(INCOMPLETE_ROW !== null && slice.rowIds.includes(INCOMPLETE_ROW)
            ? [INCOMPLETE_ROW]
            : []),
        ],
        messages: [...slice.messages],
        events: [...slice.events],
        rowContext: slice.rowContext,
        reachedStart: slice.reachedStart,
        reachedEnd: slice.reachedEnd,
        ...(slice.truncatedAtOrdinal === undefined
          ? {}
          : { truncatedAtOrdinal: slice.truncatedAtOrdinal }),
      },
    });
  }

  resnapshot(): void {
    this.note("resnapshot requested");
    const answer = (): void => this.restream();
    if (this.heldResnapshots !== null) {
      this.heldResnapshots.push(answer);
      return;
    }
    window.setTimeout(answer, this.latencyMs);
  }

  /** Resnapshots requested from now on wait for `releaseResnapshots`, so the
   *  client's index stays void for as long as a caller wants. */
  holdResnapshots(): void {
    this.heldResnapshots ??= [];
  }

  releaseResnapshots(): void {
    const held = this.heldResnapshots ?? [];
    this.heldResnapshots = null;
    this.note(`release ${String(held.length)} held resnapshots`);
    for (const answer of held) answer();
  }

  private heldResnapshots: Array<() => void> | null = null;

  /**
   * The host's `reindexed`: an ordinal stopped naming its row, so the view
   * takes a new epoch whose revision restarts, and the subscriber is told its
   * index is void. The client answers with a resnapshot.
   */
  reindex(): void {
    this.epoch += 1;
    this.indexRevision = 0;
    this.skeleton = this.buildSkeleton();
    const rowCount = this.rows().length;
    this.note(
      `indexChanged rowCount=${String(rowCount)} epoch=${String(this.epoch)} reindexed`,
    );
    this.cb().onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      epoch: this.epoch,
      rowCount,
      indexRevision: 0,
      changes: [{ type: "reindexed" }],
    });
  }

  /** A turn leaves the transcript, and the re-index that follows names every
   *  row but its two. */
  dropTurn(turn: number): void {
    const dropped = new Set([
      `message-${String(turn * 2)}`,
      `message-${String(turn * 2 + 1)}`,
    ]);
    this.records = this.records.filter(
      (record) => !dropped.has(record.messageId),
    );
    this.reindex();
  }

  /**
   * A turn this client did not send: the double accepts a user message,
   * marks the turn running, and publishes a re-index.
   */
  startForeignTurn(): void {
    const user = userRecord(
      `message-${String(this.records.length)}`,
      promptContent("A message from another agent."),
      this.now(),
    );
    this.records.push(user);
    this.activeTurnId = `turn-foreign-${user.messageId}`;
    this.activeUserMessageId = user.messageId;
    this.note(`messageAccepted ${user.messageId}`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: acceptedCopy(user),
    });
    this.sendTurnState();
    this.reindex();
  }

  /**
   * The index delta for what changed since the last one: rows past the old
   * length are `appended`, rewritten rows below it `updated`.
   */
  private sendIndexDelta(): void {
    const next = this.buildSkeleton();
    const previous = this.skeleton;
    const updated = next.slice(0, previous.length).flatMap((entry, ordinal) => {
      const before = previous[ordinal];
      if (before.rowId !== entry.rowId) {
        throw new Error(
          `row ${String(ordinal)} moved (${before.rowId} → ${entry.rowId}); this double sends no reindex`,
        );
      }
      return sameEntry(before, entry) ? [] : [{ ordinal, entry }];
    });
    const appended = next.slice(previous.length);
    this.skeleton = next;
    if (updated.length === 0 && appended.length === 0) return;
    const revision = (this.indexRevision ?? 0) + 1;
    this.indexRevision = revision;
    this.note(
      `indexChanged rowCount=${String(next.length)} rev=${String(revision)} appended=[${appended.map((entry) => entry.rowId).join(",")}] updated=[${updated.map((change) => String(change.ordinal)).join(",")}]`,
    );
    this.cb().onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      epoch: this.epoch,
      rowCount: next.length,
      indexRevision: revision,
      changes: [
        ...(appended.length === 0
          ? []
          : [{ type: "appended" as const, entries: [...appended] }]),
        ...(updated.length === 0
          ? []
          : [{ type: "updated" as const, entries: updated }]),
      ],
    });
  }

  /** The append republish: snapshot at the held revision, then the delta.
   *  `?appendSnapshot=none` sends the delta alone, as an append whose rows the
   *  bounded tail does not reach: every appended row is then in the index
   *  before its body. */
  private broadcastAppend(): void {
    if (APPEND_SNAPSHOT) this.sendSnapshot();
    this.sendIndexDelta();
  }

  private sendTurnState(): void {
    const activeTurn = this.activeTurn();
    this.note(`turnStateChanged active=${String(activeTurn?.turnId ?? null)}`);
    this.cb().onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      runStatus: activeTurn === null ? "idle" : "running",
      activeTurn,
      turnInProgress: activeTurn !== null,
      sendWouldQueue: false,
    });
  }

  /** The client's own send, as `sendAction` hands it over. */
  recordSend(send: PendingSend): void {
    this.note(`client send ${send.messageId}`);
    this.unaccepted.push(send);
  }

  /** Ack, accept and append the oldest send, then start its turn. */
  accept(): void {
    const send = this.unaccepted.shift();
    if (send === undefined) throw new Error("no send to accept");
    this.note(`actionAck ${send.clientActionId}`);
    this.cb().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      clientActionId: send.clientActionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    const record = userRecord(send.messageId, send.content, this.now());
    this.records.push(record);
    this.note(`messageAccepted ${record.messageId}`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: acceptedCopy(record),
    });
    this.broadcastAppend();
    this.activeTurnId = `turn-send-${send.messageId}`;
    this.activeUserMessageId = send.messageId;
    this.sendTurnState();
  }

  private activeRecord(): AssistantRecord | null {
    const last = this.records.at(-1);
    if (last?.role !== "assistant" || last.turnId !== this.activeTurnId) {
      return null;
    }
    return last;
  }

  private activeTurnRecord(): {
    readonly record: AssistantRecord;
    readonly index: number;
  } | null {
    if (this.activeTurnId === null) return null;
    const index = this.records.findLastIndex(
      (record) =>
        record.role === "assistant" && record.turnId === this.activeTurnId,
    );
    const record = this.records[index];
    if (index < 0 || record.role !== "assistant") return null;
    return { record, index };
  }

  activeTurnForTest(): string | null {
    return this.activeTurnId;
  }

  /**
   * The running turn's assistant record is written to the transcript, with
   * whatever has streamed into it so far, as an append.
   */
  assistantStarts(): void {
    if (this.activeTurnId === null) throw new Error("no running turn");
    if (this.activeRecord() !== null) return;
    this.records.push(
      this.unwritten ??
        assistantRecord(
          `assistant-${this.activeTurnId}`,
          this.activeTurnId,
          this.now(),
        ),
    );
    this.unwritten = null;
    this.broadcastAppend();
  }

  /**
   * One delta into the running turn's reply. Before `assistantStarts` writes
   * the record, the deltas reach only the live reply. With no turn running,
   * the last reply's turn is reopened first (`turnStateChanged`), so a stream
   * on an idle chat grows the last reply, as the legacy line's does.
   */
  stream(delta: string): void {
    if (this.activeTurnId === null) {
      const last = this.records.at(-1);
      if (last?.role !== "assistant" || last.turnId === null) {
        throw new Error("the last record is not a reply");
      }
      const user = this.records.findLast((record) => record.role === "user");
      this.activeTurnId = last.turnId;
      this.activeUserMessageId = user?.messageId ?? null;
      this.sendTurnState();
    }
    const written = this.activeRecord();
    const record =
      written ??
      this.unwritten ??
      assistantRecord(
        `assistant-${this.activeTurnId}`,
        this.activeTurnId,
        this.now(),
      );
    const lastBlock = record.blocks.at(-1);
    const textBlock =
      lastBlock?.type === "tool_call"
        ? undefined
        : record.blocks.findLast((block) => block.type === "text");
    const blockId =
      textBlock?.blockId ??
      (lastBlock === undefined
        ? `${record.messageId}:text`
        : `${lastBlock.blockId}:text-after`);
    const event = textDelta(blockId, delta, this.now());
    const grown = { ...record, blocks: accumulateEvent(record.blocks, event) };
    if (written === null) {
      this.unwritten = grown;
    } else {
      this.records[this.records.length - 1] = grown;
    }
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
  }

  /** The turn completes: its blocks close, it goes idle, and its row's final
   *  size reaches the index with the completion snapshot. */
  finishTurn(reindexes: boolean): void {
    const turnId = this.activeTurnId;
    if (turnId === null) return;
    if (this.unwritten !== null) this.assistantStarts();
    const record = this.activeRecord();
    const timestamp = this.now();
    if (record !== null) {
      const textBlock = record.blocks.findLast(
        (block) => block.type === "text",
      );
      if (textBlock !== undefined) {
        const event = textCompleted(textBlock.blockId, timestamp);
        this.records[this.records.length - 1] = {
          ...record,
          blocks: accumulateEvent(record.blocks, event),
        };
        this.cb().onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: TASK_ID,
          event,
        });
      }
    }
    this.note(`turn.completed ${turnId}`);
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event: { type: "turn.completed", blockId: turnId, timestamp, turnId },
    });
    this.activeTurnId = null;
    this.activeUserMessageId = null;
    this.sendTurnState();
    if (reindexes) {
      this.reindex();
    } else {
      this.broadcastAppend();
    }
  }

  /** A whole turn the host writes with no send from this client; with
   *  `card`, its reply opens with a reasoning card. */
  appendTurn(card: boolean, tall: boolean): void {
    const turn = this.records.length / 2;
    const user = userRecord(
      `message-${String(this.records.length)}`,
      promptContent(`Question ${String(turn)}`),
      this.now(),
    );
    this.records.push(user);
    this.note(`messageAccepted ${user.messageId}`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: acceptedCopy(user),
    });
    this.broadcastAppend();
    const messageId = `message-${String(this.records.length)}`;
    const timestamp = this.now();
    const reply = card
      ? completedReply(
          messageId,
          `turn-appended-${String(turn)}`,
          "The answer after the thinking.",
          timestamp,
        )
      : completedReply(
          messageId,
          `turn-appended-${String(turn)}`,
          replyText(this.records.length, 1),
          timestamp,
        );
    const reasoningId = `${messageId}:reasoning`;
    const reasoning = accumulateEvent(
      accumulateEvent(
        [],
        reasoningDelta(
          reasoningId,
          Array.from(
            { length: 8 },
            (_unused, line) =>
              `Thinking step ${String(line + 1)}. ${"Weighing the options one more time. ".repeat(6)}`,
          ).join("\n\n"),
          timestamp,
        ),
      ),
      { type: "reasoning.completed" as const, blockId: reasoningId, timestamp },
    );
    // `tall`: five paragraphs of lead text above the card, as the legacy
    // line's `appendTallCardTurn`.
    const lead = tall
      ? completedReply(
          `${messageId}-lead`,
          `turn-appended-${String(turn)}`,
          Array.from(
            { length: 5 },
            (_unused, paragraph) =>
              `Lead paragraph ${String(paragraph + 1)}. ${"The quick brown fox jumps over the lazy dog. ".repeat(6)}`,
          ).join("\n\n"),
          timestamp,
        ).blocks
      : [];
    this.records.push(
      card
        ? { ...reply, blocks: [...lead, ...reasoning, ...reply.blocks] }
        : reply,
    );
    this.broadcastAppend();
  }

  /** The rows the burst appended that the bots view never draws, by row id. */
  readonly hiddenAgentRowIds: string[] = [];
  readonly hiddenToolRowIds: string[] = [];

  /** The next id of a row the burst appends. */
  private burstCount = 0;
  private activityToolCount = 0;

  private nextBurstId(): { messageId: string; turnId: string } {
    this.burstCount += 1;
    const n = String(this.burstCount);
    return { messageId: `burst-${n}`, turnId: `turn-burst-${n}` };
  }

  /**
   * A message another agent sends to this chat's bot: a user record whose
   * sender is an agent. The host accepts it (`messageAccepted`, so the client
   * holds the record at once) and then republishes the append.
   */
  appendAgentMessage(text: string, answer: boolean): void {
    const messageId = answer
      ? requestAnswerMessageId("interview-1")
      : this.nextBurstId().messageId;
    const sender = answer ? TRAYCER_SYSTEM_SENDER_AGENT_ID : "other-agent";
    const record: UserRecord = {
      role: "user",
      messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: sender,
        displayName: "Other agent",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: promptContent(text),
        fromAgentId: sender,
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp: this.now(),
      sessionAnchor: null,
    };
    this.records.push(record);
    if (!answer) this.hiddenAgentRowIds.push(record.messageId);
    this.note(`messageAccepted ${record.messageId} (agent)`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: record,
    });
    this.broadcastAppend();
  }

  /**
   * A finished bot turn that holds one tool call: with `sendToPerson`, a
   * message to the person, which the bots view draws; without, a plain tool
   * call, which it leaves out.
   */
  appendToolTurn(sendToPerson: string | null): void {
    const { messageId, turnId } = this.nextBurstId();
    this.appendToolTurnRecord(messageId, turnId, sendToPerson);
  }

  private appendToolTurnRecord(
    messageId: string,
    turnId: string,
    sendToPerson: string | null,
  ): void {
    const timestamp = this.now();
    const blocks = toolBlocks(messageId, timestamp, sendToPerson);
    this.records.push({
      ...assistantRecord(messageId, turnId, timestamp),
      blocks,
    });
    if (sendToPerson === null) {
      this.hiddenToolRowIds.push(`assistant:${turnId}`);
    }
    this.note(
      `append ${messageId} (${sendToPerson === null ? "tool" : "send to person"})`,
    );
    this.broadcastAppend();
  }

  /**
   * A bot turn that starts running: its reply holds one tool call, a message
   * to the person with `sendToPerson` (which the bots view draws) or a plain
   * tool call (which it hides). `finishTurn` ends it, as the host's
   * `turn.completed` does.
   */
  beginBotTurn(sendToPerson: string | null): void {
    const { messageId, turnId } = this.nextBurstId();
    const user = this.records.findLast((record) => record.role === "user");
    this.activeTurnId = turnId;
    this.activeUserMessageId = user?.messageId ?? null;
    this.sendTurnState();
    this.appendToolTurnRecord(messageId, turnId, sendToPerson);
  }

  /** A running command added to the same assistant record as the active turn. */
  startActiveTool(command: string): string {
    const active = this.activeTurnRecord();
    if (active === null) throw new Error("no running turn for tool start");
    this.activityToolCount += 1;
    const blockId = `activity-tool-${String(this.activityToolCount)}`;
    const event = {
      type: "tool_call.started" as const,
      blockId,
      timestamp: this.now(),
      toolName: "Bash",
      input: { command },
      agentMessageSend: null,
    };
    this.records[active.index] = {
      ...active.record,
      blocks: accumulateEvent(active.record.blocks, event),
    };
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
    return blockId;
  }

  /** Completes one of the active turn's real tool calls. */
  completeActiveTool(blockId: string): void {
    const active = this.activeTurnRecord();
    if (active === null) throw new Error("no running turn for tool completion");
    const event = {
      type: "tool_call.completed" as const,
      blockId,
      timestamp: this.now(),
      toolName: "Bash",
      agentMessageSend: null,
      imageResults: [],
    };
    this.records[active.index] = {
      ...active.record,
      blocks: accumulateEvent(active.record.blocks, event),
    };
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
  }

  private nextSteerId(): string {
    this.steerCount++;
    return this.steerCount === 1
      ? STEERED_MESSAGE_ID
      : `${STEERED_MESSAGE_ID}-${this.steerCount}`;
  }

  /** Submits the person's steer into the currently running turn. */
  steerActiveTurn(text: string): void {
    if (this.activeTurnId === null)
      throw new Error("no running turn for steer");
    const active = this.activeTurnRecord();
    if (active === null)
      throw new Error("the active turn has no assistant record");
    const timestamp = this.now();
    const messageId = this.nextSteerId();
    const user = userRecord(messageId, promptContent(text), timestamp + 1);
    const event = {
      type: "steer.submitted" as const,
      blockId: `${active.record.messageId}:steer-${String(timestamp)}`,
      timestamp,
      queueItemId: `queue-${String(timestamp)}`,
      messageId,
      content: promptContent(text),
      mode: "safe_point" as const,
      sender: { type: "user" as const, userId: OWNER_ID },
    };
    this.records[active.index] = {
      ...active.record,
      blocks: accumulateEvent(active.record.blocks, event),
    };
    this.records.push(user);
    this.cb().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      event,
    });
    this.note(`messageAccepted ${messageId} (steered in active turn)`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: acceptedCopy(user),
    });
    this.reindex();
    this.siblingFirst = "once";
  }

  /**
   * A message the person sends while the bot's turn runs, steered into the
   * turn: the turn's reply is a slice before the message, the message's own
   * row, and a slice after it. The host accepts the message (the client holds
   * it as a live record) and publishes the index delta; the first range the
   * client then asks for is answered for the slice AFTER the steer alone,
   * which carries the steered record without drawing its row. The message's
   * own row is served by the range the client asks for next.
   */
  appendSteeredTurn(text: string, afterSend: boolean): void {
    const { messageId, turnId } = this.nextBurstId();
    const timestamp = this.now();
    const completedText = (blockId: string, body: string) =>
      accumulateEvent(
        accumulateEvent([], textDelta(blockId, body, timestamp)),
        textCompleted(blockId, timestamp),
      );
    const user: UserRecord = userRecord(
      this.nextSteerId(),
      promptContent(text),
      timestamp + 1,
    );
    if (afterSend) {
      this.activeTurnId = turnId;
      this.activeUserMessageId =
        this.records.findLast((record) => record.role === "user")?.messageId ??
        null;
      this.sendTurnState();
    }
    const reply = assistantRecord(messageId, turnId, timestamp);
    this.records.push({
      ...reply,
      blocks: [
        ...(afterSend
          ? toolBlocks(messageId, timestamp, "Earlier bot reply")
          : completedText(`${messageId}:before`, "Working on it.")),
        {
          type: "steer" as const,
          blockId: `${messageId}:steer`,
          status: "completed" as const,
          timestamp: timestamp + 1,
          queueItemId: `${messageId}:queue`,
          messageId: user.messageId,
          content: promptContent(text),
          mode: "safe_point" as const,
          sender: null,
        },
        ...completedText(`${messageId}:after`, "Taking that into account."),
      ],
    });
    this.records.push(user);
    this.note(`messageAccepted ${user.messageId} (steered)`);
    this.cb().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: TASK_ID,
      message: acceptedCopy(user),
    });
    this.sendIndexDelta();
    this.siblingFirst = afterSend ? "then-hold" : "once";
  }

  /** The next range request is answered for the last row alone. */
  private siblingFirst: "then-hold" | "once" | null = null;

  /**
   * The stream drops and resumes: the connection reports `reconnecting`, and
   * `afterMs` later opens again with a fresh bounded snapshot and the index
   * streamed over, as a host that resubscribes serves.
   */
  dropAndResume(afterMs: number): void {
    this.note("stream dropped");
    this.cb().onConnectionStatus("reconnecting", null, null, null);
    window.setTimeout(() => {
      this.note("stream resumed");
      this.cb().onConnectionStatus("open", null, null, null);
      this.restream();
    }, afterMs);
  }
}

const host = new WindowedHostDouble();
const handle: ChatSessionStoreHandle = createChatSessionStore({
  ...(paired
    ? {
        transcriptViews: {
          opensIn: INITIAL_VIEW === "bots" ? "focused" : "detailed",
          streamClientFactory: (_epicId, _chatId, callbacks) =>
            paintStream(callbacks, sendFromComposer, "beside"),
        },
      }
    : {}),
  environment: createRendererRuntimeEnvironment(),
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: TASK_ID,
  userId: OWNER_ID,
  onAuthError: null,
  onProviderAuthError: null,
  wakeTransport: null,
  streamFlushCoordinator: createStreamFlushCoordinator(
    BROWSER_STREAM_FLUSH_TIMERS,
  ),
  streamClientFactory: (_epicId, _chatId, callbacks) => {
    if (paint) return paintStream(callbacks, sendFromComposer, "primary");
    host.attach(callbacks);
    return {
      sendAction: (frame) => {
        if (frame.kind === "requestDecide") {
          host.log.push(`requestDecide ${frame.requestId} ${frame.decision}`);
          return;
        }
        if (frame.kind === "requestAnswer") {
          host.answerQuestion(frame.requestId, frame.answers ?? []);
          return;
        }
        if (frame.kind === "requestProvideSecret") {
          host.answerSecret(frame.requestId);
          return;
        }
        if (frame.kind !== "send") return;
        host.recordSend({
          messageId: frame.messageId,
          clientActionId: frame.clientActionId,
          content: frame.content,
        });
      },
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestsProtocolSupported: () => QUESTION !== null,
      requestTranscriptRange: (request) => host.loadRange(request),
      requestResnapshot: () => host.resnapshot(),
      heldRecordsLine: () => null,
      close: () => undefined,
    };
  },
});
if (!paint) host.bootstrap();
else {
  const input = questionFor("q");
  Reflect.set(window, "__paintQuestion", inputRequest("q", input, {}));
}
if (paired) {
  Reflect.set(
    window,
    "__independentViews",
    () =>
      handle.transcripts?.storeOf("focused") !==
      handle.transcripts?.storeOf("detailed"),
  );
  handle.transcripts?.openHeld("focused");
  handle.transcripts?.openHeld("detailed");
}
if (params.has("pictures")) {
  Reflect.set(
    window,
    "showChatPicture",
    (message: AssistantRecord, hash: string, bytes: string) => {
      const pending = Promise.withResolvers<string>();
      pictures.set(hash, pending.promise);
      Reflect.set(window, "releaseChatPicture", () => pending.resolve(bytes));
      host.showPicture(message);
    },
  );
}
if (params.has("parkedBeforeIndex")) {
  Reflect.set(window, "__parkedBeforeIndex", {
    finish: () => host.finishPassiveFollowRestream(),
    absence: (rowId: string, ordinal: number) => {
      const current = handle.store.getState().transcriptWindow;
      return {
        complete: current.skeletonComplete,
        invalidated: current.invalidated,
        indexed: current.skeleton[ordinal]?.rowId === rowId,
        declared: current.unavailableRowOrdinals.some(
          (value, index) =>
            value === ordinal && current.unavailableRowIds[index] === rowId,
        ),
        withheld: current.unavailableRowProofWithheld.get(ordinal) === rowId,
      };
    },
  });
}
if (QUESTION !== null || paint) {
  __getChatSessionRegistryForTests().acquire(
    {
      epicId: EPIC_ID,
      chatId: TASK_ID,
      hostId: HOST_ID,
      scopeKey: "browser-question",
    },
    () => handle,
  );
}
if (params.has("passiveFollow") || params.has("proofSession")) {
  Reflect.set(window, "__digestReview", {
    change: () => host.stageDigestReviewChange(),
    holdRanges: () => host.holdRanges(),
    replay: () => {
      host.replayDigestReviewChange();
      host.answerHeldRanges("release");
    },
    snapshot: () => {
      const windowState = handle.store.getState().transcriptWindow;
      const ordinal = windowState.rowCount - 1;
      const key = windowState.skeleton[ordinal]?.rowId;
      return {
        ordinal,
        key,
        digest: windowState.skeleton[ordinal]?.bodyDigest,
        complete: windowState.skeletonComplete,
        covered: windowState.skeletonStreamCoveredThrough,
        spans: windowState.spans.map((span) => span.rowIds),
        stale: windowState.staleSpans.map((span) => span.rowIds),
      };
    },
  });
  Reflect.set(window, "__spanReview", {
    start: () => host.startSpanReview(),
    finish: () => host.answerHeldRanges("release"),
    snapshot: (key: string) => {
      const state = handle.store.getState();
      const windowState = state.transcriptWindow;
      const ordinal = windowState.skeleton.findIndex(
        (entry) => entry?.rowId === key,
      );
      const entry = windowState.skeleton[ordinal];
      return {
        epoch: windowState.epoch,
        complete: windowState.skeletonComplete,
        invalidated: windowState.invalidated,
        covered: windowState.skeletonStreamCoveredThrough,
        carried: windowState.carriedSkeleton.length,
        spans: windowState.spans.map((span) => span.rowIds),
        stale: windowState.staleSpans.map((span) => span.rowIds),
        baseline:
          state.connectionEpoch === state.transcriptBaselineEpoch &&
          state.snapshotLoaded,
        current:
          entry !== undefined &&
          currentWindowCanProveRow(windowState, windowState, {
            key,
            ordinal,
            model: { id: entry.rowId },
          }),
      };
    },
  });
  Reflect.set(
    window,
    "__passiveUnavailableTail",
    (mode: "exact" | "loading" | "wrong-id") => {
      const current = handle.store.getState().transcriptWindow;
      const ordinal = current.rowCount - 1;
      const id = current.skeleton[ordinal]?.rowId;
      if (id === undefined) throw new Error("tail index is incomplete");
      if (mode !== "exact") {
        host.holdRanges();
        handle.store.setState({
          transcriptWindow: {
            ...current,
            unavailableRowOrdinals: mode === "loading" ? [] : [ordinal],
            unavailableRowIds: mode === "loading" ? [] : [`${id}-wrong`],
          },
        });
      }
      return {
        ordinal,
        id,
        complete: current.skeletonComplete,
        covered: current.skeletonStreamCoveredThrough,
        rowCount: current.rowCount,
        declared: current.unavailableRowOrdinals.some(
          (value, index) =>
            value === ordinal && current.unavailableRowIds[index] === id,
        ),
      };
    },
  );
  Reflect.set(window, "__passiveBaseline", () => {
    const current = handle.store.getState();
    return {
      loaded: current.snapshotLoaded,
      connection: current.connectionStatus,
      connectionEpoch: current.connectionEpoch,
      baselineEpoch: current.transcriptBaselineEpoch,
    };
  });
  Reflect.set(window, "__appendPassiveUnavailable", () =>
    host.appendUnavailableTail(),
  );
  Reflect.set(window, "__passiveFollowRestream", {
    start: () => host.startPassiveFollowRestream(),
    finish: () => host.finishPassiveFollowRestream(),
    coverage: () => {
      const windowState = handle.store.getState().transcriptWindow;
      return {
        covered: windowState.skeletonStreamCoveredThrough,
        complete: windowState.skeletonComplete,
        invalidated: windowState.invalidated,
        carried: windowState.carriedSkeleton.length,
      };
    },
  });
  __getChatSessionRegistryForTests().acquire(
    {
      epicId: EPIC_ID,
      chatId: TASK_ID,
      hostId: HOST_ID,
      scopeKey: "browser-passive-follow",
    },
    () => handle,
  );
}

/** One host-side event of a burst: `agent` a message another agent sends, `tool`
 *  a bot turn of one plain tool call, `bot-send` a bot turn whose tool call
 *  messages the person, `person` a send from this device, `steer` a person's
 *  message steered into a running bot turn, `drop` a stream drop
 *  that resumes `text` ms later. */
interface BurstStep {
  readonly atMs: number;
  readonly op:
    | "agent"
    | "answer"
    | "tool"
    | "bot-send"
    | "person"
    | "steer"
    | "steer-after-send"
    | "drop"
    | "reindex"
    | "turn-start"
    | "turn-end";
  readonly text: string;
}

function runBurstStep(step: BurstStep): void {
  switch (step.op) {
    case "answer":
    case "agent":
      host.appendAgentMessage(step.text, step.op === "answer");
      return;
    case "tool":
      host.appendToolTurn(null);
      return;
    case "bot-send":
      host.appendToolTurn(step.text);
      return;
    case "person":
      sendFromComposer(step.text);
      window.setTimeout(() => host.accept(), 80);
      window.setTimeout(() => host.finishTurn(false), 300);
      return;
    case "steer-after-send":
    case "steer":
      host.appendSteeredTurn(step.text, step.op === "steer-after-send");
      return;
    case "reindex":
      host.reindex();
      return;
    case "turn-start":
      host.beginBotTurn(step.text === "" ? null : step.text);
      return;
    case "turn-end":
      host.finishTurn(false);
      return;
    case "drop":
      host.dropAndResume(Number(step.text));
      return;
  }
}

/** What the tile's `dispatchUserSend` does with a composer submit. */
function sendFromComposer(text: string): string {
  const sent = handle.store.getState().sendMessage({
    content: sendable(promptContent(text)),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: promptContent(text), browserAnnotations: [] },
  });
  if (sent === null) throw new Error("the send was refused");
  return sent.messageId;
}

function noMessageActions(): null {
  return null;
}

function editLastMessage(
  message: ChatMessage,
  isActive: boolean,
  closeEditor: () => void,
): ChatMessageActions | null {
  if (message.persistentMessageId !== `message-${String(TURNS * 2 - 2)}`) {
    return null;
  }
  const content = promptContent(message.content);
  return {
    type: "user",
    deliveryPhase: null,
    enabled: true,
    confirmingDelete: false,
    editing: paint
      ? null
      : {
          isActive,
          initialContent: content,
          currentContent: content,
          pending: false,
          canSubmit: true,
          slashProviderId: "claude",
          slashProfileId: null,
          mentionRoots: [],
          fallbackToGlobalMentionRoots: true,
          currentEpicId: EPIC_ID,
          currentChatId: TASK_ID,
          clearsLaterMessages: true,
          comments: null,
          onCommentsChange: () => undefined,
          onSnapshot: () => undefined,
          onSubmit: () => undefined,
          onCancel: closeEditor,
        },
    onEdit: paint
      ? () => Reflect.set(window, "__editDispatched", ++edits)
      : null,
    onDeleteRequest: null,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
  };
}

const DISPLAY_CONTEXT = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: "Sonnet",
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

/** Skeleton ordinal of a row id, or `null`. */
function ordinalOf(rowId: string): number | null {
  const ordinal = handle.store
    .getState()
    .transcriptWindow.skeleton.findIndex((entry) => entry?.rowId === rowId);
  return ordinal === -1 ? null : ordinal;
}

const PLACEHOLDER = '[data-testid="chat-transcript-placeholder-row"]';

/** A row's element: its hydrated item, else its placeholder. */
function rowElement(
  node: HTMLElement,
  rowId: string,
): { element: HTMLElement; placeholder: boolean } | null {
  const hydrated = node.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(rowId)}"]`,
  );
  if (hydrated !== null) return { element: hydrated, placeholder: false };
  const ordinal = ordinalOf(rowId);
  if (ordinal === null) return null;
  const placeholder = node.querySelector<HTMLElement>(
    `${PLACEHOLDER}[data-ordinal="${String(ordinal)}"]`,
  );
  return placeholder === null
    ? null
    : { element: placeholder, placeholder: true };
}

const STREAM_TOKEN = " More streamed text arrives here.";
const STREAM_PARAGRAPH = `\n\n${"A whole new streamed paragraph arrives here. ".repeat(8)}`;

interface SliceIntegrityState {
  readonly fold: {
    tracking: boolean;
    adjusting: boolean;
    reserve: number;
    committedReserve: number;
  };
  readonly rows: readonly unknown[];
  readonly sizes: ReadonlyMap<string, number>;
  readonly elementByKey: (key: string) => HTMLElement | undefined;
}

declare global {
  interface Window {
    __registerChatSliceIntegrity?: (
      node: HTMLElement | null,
      read: () => SliceIntegrityState,
    ) => void;
  }
}

const sliceReaders = new WeakMap<HTMLElement, () => SliceIntegrityState>();

/** Whether the slice the list holds ends in the chat's last row. */
function listHoldsLastRow(): boolean {
  const node = scrollNode();
  const state = node === null ? undefined : sliceReaders.get(node)?.();
  const last = state?.rows.at(-1);
  const { skeleton } = handle.store.getState().transcriptWindow;
  return isRecord(last) && last.key === skeleton.at(-1)?.rowId;
}

if (
  ["sliceIntegrity", "passiveFollow", "proofSession"].some((key) =>
    params.has(key),
  )
) {
  window.__registerChatSliceIntegrity = (node, read) => {
    if (node !== null) sliceReaders.set(node, read);
  };
}

/** Reads the real list state once per painted frame and at the follow grant. */
function watchSliceIntegrity() {
  const emptyHydratedRows = new Set<string>();
  const followWithZeroRows = new Set<string>();
  const followAwayFromEnd = new Set<string>();
  const originalInfo = appLogger.info.bind(appLogger);
  let frames = 0;
  const inspect = (cause: string | null): void => {
    const node = scrollNode();
    const state = node === null ? undefined : sliceReaders.get(node)?.();
    if (node === null || !state) return;
    if (cause === null) {
      frames += 1;
    } else {
      const { scrollHeight, clientHeight, scrollTop } = node;
      const fromEnd = scrollHeight - clientHeight - scrollTop;
      // A screen of room: rows can still grow between the wheel that asked for
      // the end and the view's arrival there.
      if (!listHoldsLastRow() || fromEnd >= clientHeight) {
        followAwayFromEnd.add(`${cause}: ${String(fromEnd)}px from the bottom`);
      }
    }
    for (const row of state.rows) {
      if (
        !isRecord(row) ||
        row.kind !== "hydrated" ||
        typeof row.key !== "string" ||
        state.sizes.get(row.key) !== 0
      )
        continue;
      if (cause !== null) followWithZeroRows.add(`${cause}: ${row.key}`);
      const slot = state.elementByKey(row.key);
      if (slot instanceof HTMLElement && slot.childNodes.length === 0) {
        emptyHydratedRows.add(row.key);
      }
    }
  };
  appLogger.info = (message, fields) => {
    if (message === "[transcript] follow granted") {
      inspect(typeof fields.cause === "string" ? fields.cause : "follow");
    }
    originalInfo(message, fields);
  };
  const tick = (): void => {
    inspect(null);
    frame = requestAnimationFrame(tick);
  };
  let frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
    appLogger.info = originalInfo;
    return {
      frames,
      emptyHydratedRows: [...emptyHydratedRows],
      followWithZeroRows: [...followWithZeroRows],
      followAwayFromEnd: [...followAwayFromEnd],
    };
  };
}

const passiveQueryClient = createAppQueryClient();
class ScrollRunner extends MockRunnerHost {
  override readonly poolBaseUrl = params.has("poolUnread")
    ? "wss://pool.test.invalid/v1/session"
    : "";
}
const passiveRunner = new ScrollRunner({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/chat",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const exactUnread = params.has("exactUnread");
const poolStream = params.has("poolUnread")
  ? {
      tileInstanceId: "pool-chat",
      subscriptionId: "chat-stream",
      readCurrent: () => "chat-stream",
    }
  : undefined;
if (exactUnread)
  recordNegotiatedHostManifest(poolStream ? POOL_HOST_ID : HOST_ID, {
    "chat.unreadReplies": { major: 1, minor: 0 },
  });

const unreadAnswers: Array<(offset: number) => void> = [];

const unreadProbe = {
  appendArrival: () => host.appendArrival(),
  holdFinalChunk: () => host.holdFinalChunk(),
  pendingFinalChunk: () => host.hasPendingFinalChunk(),
  finishIndex: () => host.finishPassiveFollowRestream(),
  reconnect: () => host.dropAndResume(200),
  queued: () => unreadAnswers.length,
  answer: (offset: number) => {
    const resolve = unreadAnswers.shift();
    if (!resolve) throw new Error("No unread request");
    resolve(offset);
  },
  held: () => handle.store.getState().heldReadOrdinals,
  unavailable: () => handle.store.getState().transcriptWindow.unavailableRowIds,
};
if (exactUnread) Object.assign(window, { __unreadProbe: unreadProbe });

async function firstUnread(
  request: ChatUnreadRepliesRequest,
): Promise<ChatUnreadRepliesResponse> {
  host.log.push("unreadReplies");
  const offset = params.has("holdUnread")
    ? await new Promise<number>((resolve) => unreadAnswers.push(resolve))
    : 0;
  if (params.has("unknownUnread"))
    return { count: null, firstRowId: null, firstBlockId: null };
  const sends = Array.from(
    { length: BOT_SENDS * BOT_TURN_SENDS },
    (_unused, ordinal) => {
      const turn = Math.floor(ordinal / BOT_TURN_SENDS);
      const send = ordinal % BOT_TURN_SENDS;
      const messageId = `bot-send-${String(turn)}${send === 0 ? "" : `-${String(send)}`}`;
      return {
        turn,
        at: botSubSendAt(turn, send),
        blockId: `${messageId}:tool`,
      };
    },
  );
  const times = sends.map((send) => send.at);
  const start = times.findIndex((at) => at > request.after);
  const end = times.findLastIndex((at) => at <= request.upTo);
  const first = start + offset;
  if (start === -1 || first > end)
    return { count: 0, firstRowId: null, firstBlockId: null };
  const firstSend = sends[first];
  return {
    count: end - first + 1,
    firstRowId: `assistant:turn-bot-send-${String(firstSend.turn)}`,
    firstBlockId: firstSend.blockId,
  };
}

function UnreadFixture({ children }: { readonly children: ReactNode }) {
  const { store } = useOpenEpicHandle();
  useLayoutEffect(() => {
    Object.assign(unreadProbe, {
      finishList() {
        store.setState(({ chats }) => ({
          chatRecordListAuthoritative: true,
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [TASK_ID]: {
                ...chats.byId[TASK_ID],
                updatedAt: botSendAt(BOT_SENDS - 1) + 5,
              },
            },
          },
        }));
      },
    });
  }, [store]);
  const binding = useHostBinding();
  useLayoutEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({
        identity: {
          userId: "owner-scroll",
          username: "Owner",
          providerHandle: null,
        },
      }),
    );
  }, [binding]);
  const client = useHostClientForHostId(HOST_ID);
  const transcript = useStore(handle.store, (s) => s.transcriptWindow);
  const stream = useStore(handle.store, (s) => s.transcriptBaselineEpoch);
  const focused = useFocusedLocate(transcript, stream);
  const currentSnapshot = useStore(
    handle.store,
    (state) =>
      state.snapshotLoaded &&
      state.connectionStatus === "open" &&
      state.connectionEpoch === state.transcriptBaselineEpoch,
  );
  return (
    <ChatUnreadScope
      chatId={TASK_ID}
      bot
      source={unreadSource({
        bot: true,
        live: true,
        peer: poolStream ? { poolStream } : {},
        currentSnapshot,
        canAskHost: currentSnapshot,
        transcript,
        client,
        epicId: EPIC_ID,
        chatId: TASK_ID,
        stream,
        focused,
      })}
    >
      {children}
    </ChatUnreadScope>
  );
}

/** The chat a question card reads its live request from. */
const fixtureClient = params.has("pictures") ? pictureClient : null;
const QUESTION_SCOPE = {
  epicId: EPIC_ID,
  chatId: TASK_ID,
  hostId: HOST_ID,
  servingHostId: HOST_ID,
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: paint ? attachmentClient : fixtureClient,
};

if (QUESTION === "secret") recordNegotiatedHostManifest(HOST_ID, {});

export function WindowedFixture(): ReactElement {
  const body = useMemo(
    () =>
      QUESTION === null && !EDIT_LAST && !paint && !params.has("pictures") ? (
        <WindowedFixtureBody initial={INITIAL_VIEW} reader={handle.store} />
      ) : (
        <TooltipProvider>
          <ChatAttachmentScopeContext value={QUESTION_SCOPE}>
            {QUESTION === "permission" ? (
              <TabHostContext value={HOST_ID}>
                <WindowedFixtureBody
                  initial={INITIAL_VIEW}
                  reader={handle.store}
                />
              </TabHostContext>
            ) : (
              <PaintBody />
            )}
          </ChatAttachmentScopeContext>
        </TooltipProvider>
      ),
    [],
  );
  if (
    params.has("passiveFollow") ||
    params.has("proofSession") ||
    QUESTION === "secret" ||
    QUESTION === "permission"
  )
    return (
      <QueryClientProvider client={passiveQueryClient}>
        <RunnerHostProvider runnerHost={passiveRunner}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={({ registry }) =>
              new MockHostMessenger({
                registry,
                requestId: () => "passive-probe",
                handlers: {},
              })
            }
            invalidator={null}
            requestId={null}
            remoteFetcher={fetchRemoteHosts}
            fallback={<div>Waiting for host</div>}
          >
            {body}
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );
  return params.has("view") ? (
    <BotsViewProviders
      epicId={EPIC_ID}
      chatId={TASK_ID}
      hostId={HOST_ID}
      reading={BOT_SEND_READING}
      {...(exactUnread ? { runner: passiveRunner, lookup: firstUnread } : {})}
    >
      {exactUnread ? (
        <UnreadFixture>{body}</UnreadFixture>
      ) : (
        <ChatUnreadScope chatId={TASK_ID} bot>
          {body}
        </ChatUnreadScope>
      )}
    </BotsViewProviders>
  ) : (
    body
  );
}

/** The bot conversation's scope, around the transcript in the bots view only. */
function BotsScope(props: {
  readonly bots: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.bots) return props.children;
  return (
    <CourierConversationScope
      taskId={EPIC_ID}
      chatId={TASK_ID}
      sessionHostId={HOST_ID}
      messageInput
      loaded
      messages={props.messages}
      transcriptWindow={props.transcriptWindow}
    >
      {props.children}
    </CourierConversationScope>
  );
}

const REVIEW_JUMP_REQUEST_ID = 701;

interface ReviewJumpIssue {
  readonly targetTop: number;
  readonly geometry: ChatScrollGeometry;
}

interface ReviewJumpPlacement {
  readonly messageId: string;
  readonly native: (options: ScrollToOptions) => void;
  readonly node: HTMLElement;
  pending: ScrollToOptions | null;
  issued: ReviewJumpIssue | null;
  resumeSettlement: (() => void) | null;
}

/**
 * The list settled its command while the fixture was withholding the native
 * write. Start the quiet window on delivery of that scroll. A range answer
 * can resize earlier rows, invalidating the first frame even when the end
 * stays put. A stationary miss must still reach the app's validator.
 */
function applyJumpPlacement(placement: ReviewJumpPlacement): void {
  const { node, messageId, pending, resumeSettlement: resume } = placement;
  if (pending === null || resume === null)
    throw new Error("Jump must hold both the write and its settlement");
  const sample = (): void => {
    if (host.rangeInFlight) {
      requestAnimationFrame(sample);
      return;
    }
    const hydration = handle.store.getState().transcriptHydrationSequence;
    const scroll = node.scrollTop;
    const extent = node.scrollHeight;
    const top = rowElement(node, messageId)?.element.getBoundingClientRect()
      .top;
    requestAnimationFrame(() => {
      if (
        host.rangeInFlight ||
        hydration !== handle.store.getState().transcriptHydrationSequence ||
        scroll !== node.scrollTop ||
        extent !== node.scrollHeight ||
        top !== rowElement(node, messageId)?.element.getBoundingClientRect().top
      ) {
        sample();
        return;
      }
      resume();
    });
  };
  const before = node.scrollTop;
  placement.native(pending);
  // A smaller range can clamp the held write to the current end. There
  // is no scroll event in that case, but the same quiet window still applies.
  if (node.scrollTop === before) {
    requestAnimationFrame(sample);
    return;
  }
  node.addEventListener("scroll", () => requestAnimationFrame(sample), {
    once: true,
  });
}

function fixtureRenderedRowIsCurrent(
  key: string,
  node: HTMLElement | null,
): boolean {
  const scroller = scrollNode();
  const list = scroller === null ? undefined : sliceReaders.get(scroller)?.();
  const row = list?.rows.find((item) => isRecord(item) && item.key === key);
  if (!isRecord(row) || row.kind !== "hydrated" || !isRecord(row.model))
    return false;
  const slot = list?.elementByKey(key);
  const body = slot?.querySelector<HTMLElement>(
    `[data-row-key="${CSS.escape(key)}"]`,
  );
  return (
    body === node &&
    body?.getAttribute("data-follow-stamp") === renderedRowStamp(row.model)
  );
}

/** A waiting question with a text field below the transcript (`?interview`). */
function FixtureInterviewCard(): ReactElement | null {
  if (!params.has("interview")) return null;
  return (
    <PendingInterviewCard
      chatId={TASK_ID}
      epicId={EPIC_ID}
      blockId="interview"
      questions={[
        {
          questionId: "notes",
          question: "What else should we include?",
          header: null,
          options: [],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ]}
      isActive
      isBusy={false}
      onSubmit={null}
      onSkip={null}
      navigationHighlighted={false}
    />
  );
}

function PaintBody(): ReactElement {
  if (paired && handle.transcripts)
    return <PaintPair views={handle.transcripts} />;
  return <WindowedFixtureBody initial={INITIAL_VIEW} reader={handle.store} />;
}
function PaintPair(props: {
  views: NonNullable<ChatSessionStoreHandle["transcripts"]>;
}): ReactElement {
  const { views } = props;
  const focused = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.storeOf("focused"),
  );
  const detailed = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.storeOf("detailed"),
  );
  return (
    <div className="grid h-full grid-cols-2">
      <div className="min-h-0 min-w-0" data-pane="focused">
        <WindowedFixtureBody initial="bots" reader={focused} />
      </div>
      <div className="min-h-0 min-w-0" data-pane="detailed">
        <WindowedFixtureBody initial="detailed" reader={detailed} />
      </div>
    </div>
  );
}
function fixtureProjection(state: ChatSessionState, view: FixtureView) {
  const projection = paint
    ? recordProjection(state.transcriptWindow, view === "bots")
    : {};
  if (!paired)
    return {
      ...projection,
      pendingUserMessages: state.pendingUserMessages,
      queuedPromptMessageIds: queuedPromptMessageIds(state.queue.items),
    };
  const queue = transcriptQueue(state, state.messages);
  return {
    ...projection,
    pendingUserMessages: transcriptPendingRows(state),
    queuedPromptMessageIds: localSendHiddenPromptIds(state),
    queueItems: queue.items,
    waitingPersonSends: splitWaitingPersonSends(queue, view === "bots").waiting,
    skeleton: state.transcriptWindow.skeleton,
  };
}
function fixtureFoldTurn(
  state: ChatSessionState,
  view: FixtureView,
  working: boolean,
) {
  return view === "detailed" &&
    working &&
    state.activeTurn?.status === "running" &&
    state.connectionStatus !== "closed"
    ? state.activeTurn.turnId
    : null;
}

function DockStrip({
  draftLines,
  setStripHeight,
}: {
  draftLines: number;
  setStripHeight: (height: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setStripHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [setStripHeight]);
  return params.has("foldStrip") ? (
    <div
      className="fixed inset-x-0 bg-white"
      style={{ bottom: dockHeightFor(draftLines), height: 26 }}
      ref={strip}
      data-testid="fold-dock-strip"
    >
      Queued message
    </div>
  ) : null;
}

function WindowedFixtureBody({
  reader,
  initial,
}: {
  initial: FixtureView;
  reader: StoreApi<ChatSessionState>;
}): ReactElement {
  const state = useStore(reader);
  const reportVisibleRange = useCallback(
    (range: OrdinalRange | null) =>
      reader.getState().reportVisibleTranscriptRange(range),
    [reader],
  );
  const reportFindReadOrdinal = useCallback(
    (ordinal: number | null) =>
      reader.getState().requestFindReadOrdinal(ordinal),
    [reader],
  );
  const [hideKind, setHideKind] = useState<HideKind>("none");
  const [editLast, setEditLast] = useState<"active" | "inactive" | null>(
    EDIT_LAST ? "inactive" : null,
  );
  const [instance, setInstance] = useState({
    id: paired ? initial : "tile-1",
    mount: 1,
  });
  const [blank, setBlank] = useState(MOUNT_LATER);
  const [stripHeight, setStripHeight] = useState(0);
  const [draftLines, setDraftLines] = useState(1);
  const [reviewRequest, setReviewRequest] =
    useState<ChatMessageScrollRequest | null>(null);
  const [reviewConsumed, setReviewConsumed] = useState(false);
  const reviewResults = useRef<
    {
      requestId: number;
      outcome: ChatScrollRequestOutcome;
      heldOrdinal: number | null;
    }[]
  >([]);
  const reviewPlacement = useRef<ReviewJumpPlacement | null>(null);
  const reviewIndexCommitted = useRef(false);

  const [view, setView] = useState<FixtureView>(initial);
  const streamTimer = useRef<number | null>(null);
  const subagentDrillIn = useSubagentDrillIn(state.snapshotLoaded);
  const turnStatus = composerTurnStatus(state.runStatus);
  const workingRowStatus = resolvedTurnStatus(
    { ...state, queueTurnContinuity: false },
    turnStatus,
  );
  const rendered = useRenderedMessages(
    {
      ...fixtureProjection(state, view),
      messages: state.messages,
      events: state.events,
      rowContext: state.transcriptRowContext,
      setupCardWindows: state.transcriptDerived?.setupCardWindows ?? [],
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      withdrawnMessageId: null,
      liveAssistantMessage: state.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingRequests: state.pendingRequests,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      runStatus: workingRowStatus ?? "idle",
      chatWorking: state.runStatus !== "idle",
      epicId: EPIC_ID,
      ownerId: TASK_ID,
      ownerKind: "chat",
      viewTabId: "view-tab",
    },
    DISPLAY_CONTEXT,
  );
  const transcriptWindow = isWindowedTranscript(state)
    ? state.transcriptWindow
    : null;
  useLayoutEffect(() => {
    if (!params.has("passiveFollow") && !params.has("proofSession")) return;
    Reflect.set(window, "__passiveFixtureWitness", (key: string) => {
      const current = reader.getState();
      const windowState = current.transcriptWindow;
      const ordinal = windowState.skeleton.findIndex(
        (entry) =>
          entry !== undefined &&
          (key === entry.rowId || key.startsWith(`${entry.rowId}#`)),
      );
      const entry = windowState.skeleton[ordinal];
      const node = document.querySelector<HTMLElement>(
        `[data-row-key="${CSS.escape(key)}"]`,
      );
      const style = node === null ? null : getComputedStyle(node);
      return {
        registered:
          __getChatSessionRegistryForTests().peek(EPIC_ID, TASK_ID, HOST_ID) ===
          handle,
        baseline:
          current.connectionStatus === "open" &&
          current.snapshotLoaded &&
          current.connectionEpoch === current.transcriptBaselineEpoch,
        storeCurrent:
          entry !== undefined &&
          currentWindowCanProveRow(windowState, windowState, {
            key,
            ordinal,
            model: { id: entry.rowId },
          }),
        renderedCurrent:
          state === current && fixtureRenderedRowIsCurrent(key, node),
        rendered:
          node !== null &&
          node.isConnected &&
          node.getBoundingClientRect().height > 0 &&
          style?.visibility !== "hidden" &&
          style?.display !== "none",
        stamp: node?.getAttribute("data-follow-stamp") ?? null,
      };
    });
  }, [reader, state]);
  const unfolded = useMemo(() => withholdUnpaintedRows(rendered), [rendered]);
  const painted = useMemo(
    () =>
      foldTraycerNoticeRows(
        foldBackgroundEventRows(unfolded, transcriptWindow),
        transcriptWindow,
      ),
    [unfolded, transcriptWindow],
  );
  const activeTurnId = state.activeTurn?.turnId ?? null;
  const derived = state.transcriptDerived;
  const messages = useMemo(
    () =>
      buildPinnedTodoRenderState(
        painted,
        derived === null
          ? { kind: "derive" }
          : {
              kind: "host",
              todo: derived.pinnedTodo,
              taskItems: derived.pinnedTaskTodoItems,
              activeTurnId,
            },
      ).messages,
    [painted, derived, activeTurnId],
  );

  const indexComplete = state.transcriptWindow.skeletonComplete;
  useLayoutEffect(() => {
    reviewIndexCommitted.current = indexComplete;
  }, [indexComplete]);

  useLayoutEffect(() => {
    setInstanceLive(instance.id, true);
  }, [instance.id]);

  useLayoutEffect(() => {
    const stopStream = (): void => {
      if (streamTimer.current !== null) {
        window.clearInterval(streamTimer.current);
        streamTimer.current = null;
      }
    };
    const startEvery = (intervalMs: number, delta: string): void => {
      if (streamTimer.current !== null) return;
      streamTimer.current = window.setInterval(
        () => host.stream(delta),
        intervalMs,
      );
    };
    const rowIdAt = (ordinal: number) =>
      reader.getState().transcriptWindow.skeleton[ordinal]?.rowId ?? null;
    const windowSummary = () => {
      const current = reader.getState().transcriptWindow;
      const spanRange = (span: {
        readonly fromOrdinal: number;
        readonly rowIds: readonly string[];
      }) => ({
        fromOrdinal: span.fromOrdinal,
        toOrdinal: span.fromOrdinal + span.rowIds.length,
      });
      return {
        current,
        rowCount: current.rowCount,
        spans: current.spans.map(spanRange),
        staleSpans: current.staleSpans.map(spanRange),
        liveMessageIds: current.liveMessages.map(
          (message) => message.messageId,
        ),
      };
    };
    Reflect.set(
      window,
      "__holdChatJumpSettlement",
      (node: HTMLElement, requestId: number, resume: () => void): boolean => {
        const placement = reviewPlacement.current;
        if (
          placement === null ||
          node !== placement.node ||
          requestId !== REVIEW_JUMP_REQUEST_ID
        ) {
          return false;
        }
        placement.resumeSettlement = resume;
        return true;
      },
    );
    Reflect.set(window, "__jumpLandingReview", {
      requestOrdinal: (ordinal: number): string => {
        const key = rowIdAt(ordinal);
        if (key === null) throw new Error("Jump ordinal was not indexed");
        moveJumpHold(reader.getState(), ordinal);
        setReviewConsumed(true);
        setReviewRequest({
          kind: "message",
          messageId: key,
          blockId: null,
          requestId: 703,
        });
        return key;
      },
      canIssue: (messageId: string) =>
        reader
          .getState()
          .messages.some((record) => record.messageId === messageId),
      issue: (messageId: string): void => {
        const node = scrollNode();
        if (node === null) throw new Error("Missing transcript scroll node");
        const placement: ReviewJumpPlacement = {
          messageId,
          node,
          native: node.scrollTo.bind(node),
          pending: null,
          issued: null,
          resumeSettlement: null,
        };
        reviewPlacement.current = placement;
        Object.defineProperty(node, "scrollTo", {
          configurable: true,
          value: (options: ScrollToOptions): void => {
            if (
              options.top !== undefined &&
              node.scrollTop - options.top > 10_000
            ) {
              if (placement.issued === null) {
                const geometry = readGeometry();
                if (geometry === null) throw new Error("Missing jump geometry");
                placement.issued = { targetTop: options.top, geometry };
              }
              placement.pending = options;
            } else {
              placement.native(options);
            }
          },
        });
        setReviewConsumed(true);
        queueMicrotask(() =>
          setReviewRequest({
            kind: "message",
            messageId,
            blockId: null,
            requestId: REVIEW_JUMP_REQUEST_ID,
          }),
        );
      },
      finishPlacement: (apply: boolean): void => {
        const placement = reviewPlacement.current;
        if (placement === null) throw new Error("No placement to release");
        Reflect.deleteProperty(placement.node, "scrollTo");
        reviewPlacement.current = null;
        if (!apply) {
          const resume = placement.resumeSettlement;
          if (resume !== null)
            requestAnimationFrame(() => requestAnimationFrame(resume));
          return;
        }
        applyJumpPlacement(placement);
      },
      follow: (): void => {
        setReviewRequest({ kind: "end", animated: false, requestId: 702 });
      },
      state: () => ({
        issued: reviewPlacement.current?.issued ?? null,
        settlementHeld:
          (reviewPlacement.current?.resumeSettlement ?? null) !== null,
        indexCommitted: reviewIndexCommitted.current,
        reports: reviewResults.current.slice(),
        heldOrdinal: reader.getState().heldJumpOrdinals[0] ?? null,
        readerMoves: readerMovedReports,
        geometry: readGeometry(),
      }),
    });
    window.__chatScrollProbe = {
      line: () => "windowed",
      watchSliceIntegrity,
      listHoldsLastRow,
      grow: () => host.stream(STREAM_TOKEN),
      startStream: (intervalMs) => startEvery(intervalMs, STREAM_TOKEN),
      startParagraphStream: (intervalMs) =>
        startEvery(intervalMs, STREAM_PARAGRAPH),
      stopStream,
      appendTurn: () => host.appendTurn(false, false),
      appendCardTurn: () => host.appendTurn(true, false),
      appendTallCardTurn: () => host.appendTurn(true, true),
      scrollUpThenCommit: () => {
        throw new Error("scrollUpThenCommit is legacy line only");
      },
      insertAboveInRow: () => {
        throw new Error("legacy line only");
      },
      // Commit in the oracle's live-read task: a later commit lets a pending
      // wheel move the transcript between that reading and the actual hide.
      hide: (kind) => flushSync(() => setHideKind(kind)),
      show: () => setHideKind("none"),
      remount: (sameInstance) => {
        setInstance((current) => {
          if (sameInstance) return { id: current.id, mount: current.mount + 1 };
          setInstanceLive(current.id, false);
          return { id: `tile-${current.mount + 1}`, mount: current.mount + 1 };
        });
      },
      pickItems: () => {
        const target =
          useTileMinimapStore.getState().targetsByTileInstanceId[instance.id];
        return (
          target?.adapter.getSnapshot().items.map((item) => item.key) ?? []
        );
      },
      pick: (index) => {
        const target =
          useTileMinimapStore.getState().targetsByTileInstanceId[instance.id];
        if (target === undefined) throw new Error("no minimap target");
        target.adapter.select(index);
      },
      geometry: readGeometry,
      mode: () => scrollNode()?.dataset.scrollMode ?? null,
      pillShown: readPillShown,
      rowTop: (messageId) => {
        const node = scrollNode();
        if (node === null) return null;
        const row = rowElement(node, messageId);
        if (row === null) return null;
        return (
          row.element.getBoundingClientRect().top -
          node.getBoundingClientRect().top
        );
      },
      readingRow: () => {
        const node = scrollNode();
        if (node === null) return null;
        const top = node.getBoundingClientRect().top;
        const rows = Array.from(
          node.querySelectorAll<HTMLElement>(
            `[data-message-id], ${PLACEHOLDER}`,
          ),
        ).filter((row) => row.getBoundingClientRect().bottom > top + 1);
        rows.sort(
          (a, b) =>
            a.getBoundingClientRect().top - b.getBoundingClientRect().top,
        );
        const first = rows.at(0);
        if (first === undefined) return null;
        const placeholder = first.matches(PLACEHOLDER);
        return {
          messageId: placeholder
            ? rowIdAt(Number(first.dataset.ordinal))
            : (first.dataset.messageId ?? null),
          offset: first.getBoundingClientRect().top - top,
          placeholder,
        };
      },
      saved: () =>
        peekSavedChatTabState({
          tileInstanceId: instance.id,
          epicId: EPIC_ID,
          chatId: TASK_ID,
          hostId: params.has("proofSession") ? HOST_ID : null,
        }),
      instanceId: () => instance.id,
      isPlaceholder: (messageId) => {
        const node = scrollNode();
        if (node === null) return null;
        return rowElement(node, messageId)?.placeholder ?? null;
      },
      hydratedRange: () => {
        const { rowCount, spans, liveMessageIds } = windowSummary();
        return { rowCount, spans, liveMessageIds };
      },
      ordinalOf,
      setHydrationLatency: (ms) => host.setLatency(ms),
      evictCold: () => {
        getProcessMemoryRuntime().chatWindows.evict(Number.MAX_SAFE_INTEGER);
      },
      windowState: () => {
        const summary = windowSummary();
        const store = reader.getState();
        return {
          rowCount: summary.rowCount,
          spans: summary.spans,
          liveMessageIds: summary.liveMessageIds,
          staleSpans: summary.staleSpans,
          epoch: summary.current.epoch,
          indexRevision: summary.current.indexRevision,
          skeletonLength: summary.current.skeleton.length,
          skeletonComplete: summary.current.skeletonComplete,
          skeletonStreamCoveredThrough:
            summary.current.skeletonStreamCoveredThrough,
          invalidated: summary.current.invalidated,
          pendingUserMessageIds: store.pendingUserMessages.map(
            (message) => message.messageId,
          ),
          activeTurnId: store.activeTurn?.turnId ?? null,
          runStatus: store.runStatus,
        };
      },
      frameLog: () => [...host.log],
      typeDraft: (lines) => setDraftLines(lines),
      send: (text) => {
        const messageId = sendFromComposer(text);
        // The composer clears in the submit; its new height reaches the
        // transcript through the dock's measurement, a frame later.
        requestAnimationFrame(() => setDraftLines(1));
        return messageId;
      },
      hostAccept: () => host.accept(),
      assistantStarts: () => host.assistantStarts(),
      finishTurn: () => {
        stopStream();
        host.finishTurn(false);
      },
    };
    // The bots view's burst: the host appends the steps' rows on the page's
    // own clock, `atMs` after the call, so what a frame sampler sees is not
    // paced by a round trip to the test. Resolves after the last step.
    Object.assign(window, {
      __burstProbe: {
        setView: (next: FixtureView): void => {
          setCourierDetailedView(TASK_ID, next === "detailed");
          setView(next);
        },
        hiddenRows: () => ({
          agent: [...host.hiddenAgentRowIds],
          tool: [...host.hiddenToolRowIds],
        }),
        runBurst: (steps: readonly BurstStep[]): Promise<void> =>
          new Promise((resolve) => {
            let remaining = steps.length;
            const done = (): void => {
              remaining -= 1;
              if (remaining === 0) resolve();
            };
            for (const step of steps) {
              window.setTimeout(() => {
                runBurstStep(step);
                done();
              }, step.atMs);
            }
          }),
      },
      __activityProbe: {
        startTurn: (): string => {
          host.beginBotTurn(null);
          const activeTurnId = host.activeTurnForTest();
          if (activeTurnId === null) throw new Error("turn did not start");
          return activeTurnId;
        },
        startTool: (command: string): string => host.startActiveTool(command),
        completeTool: (blockId: string): void =>
          host.completeActiveTool(blockId),
        steer: (text: string): void => host.steerActiveTurn(text),
      },
    });
    // Production's other remount paths, as the legacy line has them: the tile
    // unmounts in one commit and mounts in a later one (eviction, close and
    // reopen), or a structural move flushes the live capture first.
    Object.assign(window.__chatScrollProbe, {
      remountLater: (sameInstance: boolean): void => {
        setBlank(true);
        if (!sameInstance) setInstanceLive(instance.id, false);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            setInstance((current) =>
              sameInstance
                ? { id: current.id, mount: current.mount + 1 }
                : { id: `tile-${current.mount + 1}`, mount: current.mount + 1 },
            );
            setBlank(false);
          }),
        );
      },
      remountMoved: (): void => {
        flushChatTabViewportHandoff([instance.id]);
        setInstance((current) => ({
          id: current.id,
          mount: current.mount + 1,
        }));
      },
      // The same tab instance unmounts, memory pressure evicts everything
      // but `[keepFromOrdinal, rowCount)` while it is gone, and it mounts
      // again over the cold rows: a saved reading position above that edge
      // then names a row that is not hydrated.
      remountEvicted: (keepFromOrdinal: number): void => {
        setBlank(true);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const { rowCount } = reader.getState().transcriptWindow;
            reportVisibleRange({
              fromOrdinal: keepFromOrdinal,
              toOrdinal: rowCount,
            });
            getProcessMemoryRuntime().chatWindows.evict(
              Number.MAX_SAFE_INTEGER,
            );
            setInstance((current) => ({
              id: current.id,
              mount: current.mount + 1,
            }));
            setBlank(false);
          }),
        );
      },
      // The module registry the hydration retry keeps its unresolved saved
      // anchor in; `null` once that restore validated or a reader superseded
      // it.
      pendingRestore: () =>
        pendingHydrationRestore(
          chatViewPersistenceIdentity(
            {
              tileInstanceId: instance.id,
              epicId: EPIC_ID,
              chatId: TASK_ID,
              hostId:
                params.has("proofSession") || params.has("passiveFollow")
                  ? HOST_ID
                  : null,
            },
            view === "bots",
          ),
        ),
      // A reading position this tab saved in an earlier renderer session,
      // as durable storage hands it back (the fixture has no signed-in
      // account, so nothing reaches localStorage itself).
      seedSaved: (saved: SavedChatTabScrollState): void => {
        saveChatTabState({
          identity: chatViewPersistenceIdentity(
            {
              tileInstanceId: instance.id,
              epicId: EPIC_ID,
              chatId: TASK_ID,
              hostId: params.has("proofSession") ? HOST_ID : null,
            },
            INITIAL_VIEW === "bots",
          ),
          ...saved,
        });
      },
      mountNow: (): void => setBlank(false),
      openLastEditor: (): void => flushSync(() => setEditLast("active")),
      askQuestion: (requestId: string): void => host.askQuestion(requestId),
      tapStatusBar: (): void => {
        const node = scrollNode();
        if (!node) throw new Error("missing transcript scroller");
        requestScrollToTop(node, true);
      },
      sendToPerson: (text: string): void => host.appendToolTurn(text),
      reportVisibleRange,
      // Ranges requested from now on wait; `releaseRangesIn` answers them all
      // on the page's own clock, so a caller outside the page can time input
      // against the commit they cause.
      holdRanges: (): void => host.holdRanges(),
      resumeRangesFrom: (ordinal: number): void =>
        host.resumeRangesFrom(ordinal),
      releaseRangeBatch: (): void => host.answerHeldRanges("hold"),
      releaseRangesIn: (ms: number): void => {
        window.setTimeout(() => host.answerHeldRanges("release"), ms);
      },
      // Answers every held range in the caller's own task: the store has the
      // rows before this returns, so a caller that sampled the list in the
      // same task knows what it looked like at delivery.
      releaseRanges: (): void => host.answerHeldRanges("release"),
      // What a surface holding a pending jump does: name the ordinal it
      // waits on, so the store plans its hydration, and clear it with `null`.
      holdOrdinal: (ordinal: number | null): void =>
        moveJumpHold(reader.getState(), ordinal),
      readerMovedReports: (): number => readerMovedReports,
      reindex: (): void => host.reindex(),
      dropTurn: (turn: number): void => host.dropTurn(turn),
      startForeignTurn: (): void => host.startForeignTurn(),
      finishTurnReindexed: (): void => {
        stopStream();
        host.finishTurn(true);
      },
      holdResnapshots: (): void => host.holdResnapshots(),
      releaseResnapshots: (): void => host.releaseResnapshots(),
      foldState: () => {
        const node = scrollNode();
        return node && sliceReaders.get(node)?.().fold;
      },
      measuredSize: (key: string) => {
        const node = scrollNode();
        return node === null
          ? undefined
          : sliceReaders.get(node)?.().sizes.get(key);
      },
      // A row's drawn height, and whether a placeholder drew it.
      rowHeight: (rowId: string) => {
        const node = scrollNode();
        if (node === null) return null;
        const row = rowElement(node, rowId);
        if (row === null) return null;
        return {
          height: row.element.getBoundingClientRect().height,
          placeholder: row.placeholder,
        };
      },
    });
  }, [instance.id, reader, reportVisibleRange, view]);

  const hidden = hideKind !== "none";
  return (
    <div className="flex h-full w-full flex-col">
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-chat-keyboard-scroll-scope=""
        data-active="true"
        style={{
          visibility: hideKind === "intact" ? "hidden" : undefined,
          display: hideKind === "collapse" ? "none" : undefined,
        }}
      >
        {blank ? null : (
          <TileMinimapScope tileInstanceId={instance.id}>
            <ElementHeightCapOverrideContext value={HEIGHT_CAP}>
              <CourierSkinContext value={view === "bots"}>
                <BotsScope
                  bots={view === "bots"}
                  messages={messages}
                  transcriptWindow={transcriptWindow}
                >
                  <ChatMessages
                    key={`${instance.id}:${String(instance.mount)}:${view}`}
                    {...(NO_DOCK ? {} : { canSwitchView: true })}
                    taskTitle="Chat scroll model"
                    foldTurnId={fixtureFoldTurn(
                      state,
                      view,
                      workingRowStatus === "running",
                    )}
                    taskId={TASK_ID}
                    epicId={EPIC_ID}
                    hostId={LIST_HOST_ID}
                    payerHostId={null}
                    messages={messages}
                    transcriptWindow={transcriptWindow}
                    holdTranscriptOrdinal={state.holdTranscriptOrdinal}
                    transcriptJumpPending={
                      state.heldJumpOrdinals.length !== 0 && !reviewConsumed
                    }
                    onVisibleOrdinalRangeChange={reportVisibleRange}
                    onFindReadOrdinalChange={reportFindReadOrdinal}
                    baselineEpoch={state.transcriptBaselineEpoch}
                    hydrationSequence={state.transcriptHydrationSequence}
                    coldRewrittenMessageIds={state.coldRewrittenMessageIds}
                    backgroundItems={state.backgroundItems}
                    getMessageActions={
                      editLast !== null
                        ? (message) =>
                            editLastMessage(
                              message,
                              editLast === "active",
                              () => setEditLast(null),
                            )
                        : noMessageActions
                    }
                    nextStepActions={null}
                    instanceId={instance.id}
                    visible={!hidden}
                    systemOverlayActive={false}
                    scrollRequest={reviewRequest}
                    onScrollRequestSettled={(requestId, outcome) => {
                      const current = reader.getState();
                      reviewResults.current.push({
                        requestId,
                        outcome,
                        heldOrdinal: current.heldJumpOrdinals[0] ?? null,
                      });
                      moveJumpHold(current, null);
                      setReviewRequest((request) =>
                        request?.requestId === requestId ? null : request,
                      );
                    }}
                    layoutHandleRef={null}
                    composerOverlayHeight={
                      NO_DOCK ? 0 : dockHeightFor(draftLines) + stripHeight
                    }
                    onReaderMoved={noteReaderMoved}
                    subagentDrillIn={subagentDrillIn}
                  />
                </BotsScope>
              </CourierSkinContext>
            </ElementHeightCapOverrideContext>
          </TileMinimapScope>
        )}
        <DockStrip draftLines={draftLines} setStripHeight={setStripHeight} />
        <FixtureInterviewCard />
      </div>
    </div>
  );
}
