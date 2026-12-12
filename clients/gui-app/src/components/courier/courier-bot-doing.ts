import { activityToolKind } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * What a bot is doing in its running turn, as its working line names it: the
 * step its turn is in, or `working` when no step is in flight (between steps,
 * before the first token, a queued message starting).
 */
export type CourierBotDoing =
  | "thinking"
  | "writingToYou"
  | "messagingWorker"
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
  | "working";

/**
 * Read off the rows the Detailed view draws: the running turn's rows, the
 * last assistant row still running and, where a steer split the turn, its
 * earlier slices (matched by their turn key, as the pinned todo matches them).
 * The step is the latest top-level segment still in flight across them, so a
 * command still running in an earlier slice is not lost behind a later one
 * that has nothing in flight. A subagent's own steps are folded into its
 * segment, so a native subagent counts as one step of the bot's.
 */
export function courierBotDoing(
  messages: ReadonlyArray<ChatMessage>,
  activeTurnId: string | null,
): CourierBotDoing {
  let running: ChatMessage | null = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    if (row.role !== "assistant") continue;
    if (running === null && row.runState !== null) running = row;
    if (running === null) continue;
    if (!inRunningTurn(row, activeTurnId)) break;
    const doing = rowDoing(row);
    if (doing !== null) {
      return running.runState === "stopping" ? "stopping" : doing;
    }
  }
  if (running === null) return "working";
  return running.runState === "stopping" ? "stopping" : "working";
}

function inRunningTurn(row: ChatMessage, activeTurnId: string | null): boolean {
  if (row.runState !== null) return true;
  return activeTurnId !== null && assistantRowTurnKey(row.id) === activeTurnId;
}

/** The latest step still in flight in one row, or `null`. */
function rowDoing(row: ChatMessage): CourierBotDoing | null {
  for (let index = row.segments.length - 1; index >= 0; index--) {
    const doing = segmentDoing(row.segments[index]);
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
  error: null,
  autonomous_resume: null,
  "forked-chat-link": null,
  "auto-judge-unattended-denial": null,
  "auto-judge-notice": null,
  "imported-chat-marker": null,
  "setup-card": null,
};

/** The step a segment still in flight stands for, or `null` for one that is not. */
function segmentDoing(segment: MessageSegment): CourierBotDoing | null {
  if (!inFlight(segment)) return null;
  if (segment.kind === "tool") return toolCallDoing(segment);
  if (segment.kind === "provider_notice") {
    return segment.presentation === "retry" ? "retrying" : null;
  }
  return STEP_OF_KIND[segment.kind];
}

function inFlight(segment: MessageSegment): boolean {
  if (segment.kind === "file_change_group") {
    return segment.files.some((file) => file.isStreaming);
  }
  if (segment.kind === "compaction" || segment.kind === "provider_notice") {
    return segment.status === "streaming";
  }
  return "isStreaming" in segment && segment.isStreaming;
}

function toolCallDoing(segment: ToolSegment): CourierBotDoing {
  const send = segment.agentMessageSend;
  if (send === null) return toolDoing(segment.toolName);
  return send.receiverAgentId === COURIER_PERSON_RECIPIENT
    ? "writingToYou"
    : "messagingWorker";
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
  thinking: "Thinking…",
  writingToYou: "Writing to you…",
  messagingWorker: "Messaging a worker…",
  reading: "Reading files…",
  searching: "Searching…",
  editing: "Editing files…",
  runningCommand: "Running a command…",
  browsing: "Browsing…",
  usingTool: "Using a tool…",
  runningSubagent: "Running a subagent…",
  compacting: "Compacting…",
  retrying: "Retrying…",
  stopping: "Stopping…",
  working: "Working…",
};

/**
 * The working line: the bot's own step while its turn runs, else, while only
 * workers it started run, that it is waiting on them.
 */
export type CourierWorkingLineState =
  | { readonly kind: "bot"; readonly doing: CourierBotDoing }
  | { readonly kind: "waiting"; readonly workers: number };

export function courierWorkingLineState(input: {
  readonly working: boolean;
  readonly doing: CourierBotDoing;
  readonly workers: number;
}): CourierWorkingLineState {
  if (!input.working && input.workers > 0) {
    return { kind: "waiting", workers: input.workers };
  }
  return { kind: "bot", doing: input.doing };
}

export function courierWorkingLineText(state: CourierWorkingLineState): string {
  if (state.kind === "bot") return DOING_TEXT[state.doing];
  return `Waiting on ${workersPhrase(state.workers)}…`;
}

/** "1 worker", "13 workers". */
export function workersPhrase(count: number): string {
  return `${count} ${count === 1 ? "worker" : "workers"}`;
}
