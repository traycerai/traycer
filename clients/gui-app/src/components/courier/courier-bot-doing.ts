import { activityToolKind } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { RETRY_IN_PROGRESS_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { isSendToPerson } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isPersonReplyToolName } from "@/lib/chat/traycer-tool-name";
import type {
  ChatMessage,
  MessageSegment,
  ProviderNoticeSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * What a bot is doing in its running turn, as its working line names it: the
 * step its turn is in, or, when no step is in flight (between steps, before
 * the first token, a queued message starting), the worktree step a send is
 * held behind, else `working`.
 */
export type CourierBotDoing =
  | "creatingWorktree"
  | "settingUpWorktree"
  | "thinking"
  | "writingToYou"
  | "messagingWorker"
  | "messagingBot"
  | "messagingThread"
  | "sendingMessage"
  | "reading"
  | "searching"
  | "editing"
  | "runningCommand"
  | "browsing"
  | "usingTool"
  | "runningSubagent"
  | "compacting"
  | "retrying"
  | "stopping"
  | "waiting"
  | "working";

/**
 * Read off the rows the Detailed view draws: the running turn's rows, the
 * last assistant row still running and, where a steer split the turn, its
 * earlier slices (matched by their turn key, as the pinned todo matches them).
 * The step is the latest top-level segment still in flight across them, so a
 * command still running in an earlier slice is not lost behind a later one
 * that has nothing in flight. A subagent's own steps are folded into its
 * segment, so a native subagent counts as one step of the bot's.
 *
 * `receiverKind` names the chat a message is being sent to, so the step says
 * a worker only of a worker; a chat it does not know reads `chat`.
 */
export function courierBotDoing(
  messages: ReadonlyArray<ChatMessage>,
  activeTurnId: string | null,
  receiverKind: (chatId: string) => ChatTitleKind,
): CourierBotDoing {
  let running: ChatMessage | null = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    if (row.role !== "assistant") continue;
    if (running === null && row.runState !== null) running = row;
    if (running === null) continue;
    if (!inRunningTurn(row, activeTurnId)) break;
    const doing = rowDoing(row, receiverKind);
    if (doing !== null) {
      return running.runState === "stopping" ? "stopping" : doing;
    }
  }
  if (running?.runState === "stopping") return "stopping";
  return worktreeDoing(messages) ?? "working";
}

/**
 * The step of the live worktree setup, or `null` when none is in flight. The
 * bots view draws the setup line only from a failure until it settles, so the
 * working line names the step. Read per workspace of the live window, as the pre-turn
 * row's gate reads it (`useRenderedMessages`): a window closed mid-setup
 * keeps its last state, and the rolled-up state ranks a failed repository
 * above one still running.
 */
function worktreeDoing(
  messages: ReadonlyArray<ChatMessage>,
): CourierBotDoing | null {
  let doing: CourierBotDoing | null = null;
  for (const row of messages) {
    if (row.role !== "system") continue;
    for (const segment of row.segments) {
      if (segment.kind !== "setup-card" || !segment.model.isActive) continue;
      for (const workspace of segment.model.workspaces) {
        if (workspace.state === "creating") return "creatingWorktree";
        if (workspace.state === "setting-up") doing = "settingUpWorktree";
      }
    }
  }
  return doing;
}

function inRunningTurn(row: ChatMessage, activeTurnId: string | null): boolean {
  if (row.runState !== null) return true;
  return activeTurnId !== null && assistantRowTurnKey(row.id) === activeTurnId;
}

/** The latest step still in flight in one row, or `null`. */
function rowDoing(
  row: ChatMessage,
  receiverKind: (chatId: string) => ChatTitleKind,
): CourierBotDoing | null {
  for (let index = row.segments.length - 1; index >= 0; index--) {
    const doing = segmentDoing(row.segments[index], receiverKind);
    if (doing !== null) return doing;
  }
  return null;
}

/**
 * The step each kind of segment stands for while it is in flight, `null` for
 * one that is never the bot's step: a request waiting on the person (the
 * line gives way to its card then), a record of something done, or chrome.
 * Every kind the rows carry is named, so a new kind is a type error here
 * until it is given a step or none. Tool calls and provider notices read more
 * than their kind, in {@link segmentDoing}.
 */
const STEP_OF_KIND: Readonly<
  Record<
    Exclude<MessageSegment["kind"], "tool" | "provider_notice">,
    CourierBotDoing | null
  >
> = {
  // The bot's own prose and plans are never shown in the bots view, so
  // writing them is part of its thinking as far as the person can see.
  text: "thinking",
  reasoning: "thinking",
  plan: "thinking",
  // An edit's tool call gives way to its file change in the rows.
  file_change: "editing",
  file_change_group: "editing",
  command: "runningCommand",
  subagent: "runningSubagent",
  compaction: "compacting",
  approval: null,
  interview: null,
  artifact_operation: null,
  todo: null,
  error: "retrying",
  autonomous_resume: null,
  "forked-chat-link": null,
  "auto-judge-unattended-denial": null,
  "auto-judge-notice": null,
  "imported-chat-marker": null,
  "setup-card": null,
};

/** The step a segment still in flight stands for, or `null` for one that is not. */
function segmentDoing(
  segment: MessageSegment,
  receiverKind: (chatId: string) => ChatTitleKind,
): CourierBotDoing | null {
  if (!inFlight(segment)) return null;
  if (segment.kind === "tool") return toolCallDoing(segment, receiverKind);
  if (segment.kind === "provider_notice") {
    return isRetryNotice(segment) ? "retrying" : null;
  }
  return STEP_OF_KIND[segment.kind];
}

// OpenCode and Claude update a single notice by block id. Its presentation
// stays an ordinary notice in the detailed view.
function isRetryNotice(segment: ProviderNoticeSegment): boolean {
  return (
    segment.presentation === "retry" ||
    (segment.noticeKind === "harness_message" &&
      (segment.id.startsWith("opencode-retry:") ||
        segment.id.startsWith("claude-api-retry:")))
  );
}

function inFlight(segment: MessageSegment): boolean {
  // Pi and OMP update the error code on the same block when a retry settles.
  if (segment.kind === "error") {
    return segment.code === RETRY_IN_PROGRESS_ERROR_CODE;
  }
  if (segment.kind === "file_change_group") {
    return segment.files.some((file) => file.isStreaming);
  }
  if (segment.kind === "compaction" || segment.kind === "provider_notice") {
    return segment.status === "streaming";
  }
  return "isStreaming" in segment && segment.isStreaming;
}

function toolCallDoing(
  segment: ToolSegment,
  receiverKind: (chatId: string) => ChatTitleKind,
): CourierBotDoing {
  const send = segment.agentMessageSend;
  // The host may write the message as a block of its own once it accepts the
  // call, so an open call is known by its name. Older hosts stamp the call.
  if (isPersonReplyToolName(segment.toolName)) return "writingToYou";
  if (send === null) return toolDoing(segment.toolName);
  if (isSendToPerson(send)) return "writingToYou";
  switch (receiverKind(send.receiverAgentId)) {
    case "agent":
      return "messagingWorker";
    case "bot":
      return "messagingBot";
    case "thread":
      return "messagingThread";
    case "chat":
      return "sendingMessage";
  }
}

/** A tool call's step, by the kind the Detailed view's labels give its tool. */
function toolDoing(toolName: string): CourierBotDoing {
  switch (activityToolKind(toolName)) {
    case "read":
    case "explore":
      return "reading";
    case "search":
      return "searching";
    case "edit":
      return "editing";
    case "run":
      return "runningCommand";
    case "browser":
      return "browsing";
    case "hook":
    case "tool":
      return "usingTool";
  }
}

const DOING_TEXT: Readonly<Record<CourierBotDoing, string>> = {
  creatingWorktree: "Creating worktree",
  settingUpWorktree: "Setting up worktree",
  thinking: "Thinking",
  writingToYou: "Writing to you",
  messagingWorker: "Messaging a worker",
  messagingBot: "Messaging a bot",
  messagingThread: "Messaging a thread",
  sendingMessage: "Sending a message",
  reading: "Reading files",
  searching: "Searching",
  editing: "Editing files",
  runningCommand: "Running a command",
  browsing: "Browsing",
  usingTool: "Using a tool",
  runningSubagent: "Running a subagent",
  compacting: "Compacting",
  retrying: "Retrying",
  stopping: "Stopping",
  waiting: "Waiting",
  working: "Working",
};

/**
 * The working line: the chat's own step while its turn runs, else, while
 * workers it started work, that it is waiting on them, else nothing (the
 * row may still hold its failed workers' chip).
 */
export type CourierWorkingLineState =
  | { readonly kind: "bot"; readonly doing: CourierBotDoing }
  | { readonly kind: "waiting" }
  | { readonly kind: "none" };

export function courierWorkingLineState(input: {
  readonly working: boolean;
  readonly doing: CourierBotDoing;
  readonly workers: number;
}): CourierWorkingLineState {
  if (input.working) return { kind: "bot", doing: input.doing };
  if (input.workers > 0) return { kind: "waiting" };
  return { kind: "none" };
}

const WAITING_TEXT = "Waiting on workers";

/** The line's words; `null` for none. The count is the chip's to show. */
export function courierWorkingLineText(
  state: CourierWorkingLineState,
): string | null {
  switch (state.kind) {
    case "bot":
      return DOING_TEXT[state.doing];
    case "waiting":
      return WAITING_TEXT;
    case "none":
      return null;
  }
}

/** "1 worker", "13 workers". */
export function workersPhrase(count: number): string {
  return `${count} ${count === 1 ? "worker" : "workers"}`;
}
