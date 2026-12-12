import { activityToolKind } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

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
 * Read off the rows the Detailed view draws: the turn's row is the last
 * assistant row still running, as that view's working indicator finds it, and
 * the step is its latest top-level segment still in flight. A subagent's own
 * steps are its own, so a native subagent counts as one step of the bot's.
 */
export function courierBotDoing(
  messages: ReadonlyArray<ChatMessage>,
): CourierBotDoing {
  const row = messages.findLast(
    (message) => message.role === "assistant" && message.runState !== null,
  );
  if (row === undefined) return "working";
  if (row.runState === "stopping") return "stopping";
  for (let index = row.segments.length - 1; index >= 0; index--) {
    const segment = row.segments[index];
    if (segment === undefined) continue;
    const doing = segmentDoing(segment);
    if (doing !== null) return doing;
  }
  return "working";
}

/** The step a segment still in flight stands for, or `null` for one that is not. */
function segmentDoing(segment: MessageSegment): CourierBotDoing | null {
  switch (segment.kind) {
    // The bot's own prose is never shown in the bots view, so writing it is
    // part of its thinking as far as the person can see.
    case "reasoning":
    case "text":
      return segment.isStreaming ? "thinking" : null;
    case "command":
      return segment.isStreaming ? "runningCommand" : null;
    case "subagent":
      return segment.isStreaming ? "runningSubagent" : null;
    case "compaction":
      return segment.status === "streaming" ? "compacting" : null;
    case "provider_notice":
      return segment.status === "streaming" && segment.presentation === "retry"
        ? "retrying"
        : null;
    case "tool": {
      if (!segment.isStreaming) return null;
      const send = segment.agentMessageSend;
      if (send !== null) {
        return send.receiverAgentId === COURIER_PERSON_RECIPIENT
          ? "writingToYou"
          : "messagingWorker";
      }
      return toolDoing(segment.toolName);
    }
    default:
      return null;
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
