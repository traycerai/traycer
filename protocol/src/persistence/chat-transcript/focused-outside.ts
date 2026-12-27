/**
 * What the focused view keeps beyond the ordinary copy for a turn that a
 * message from outside started or was steered into. The app decides from the
 * whole transcript whether such a turn folds, which of the bot's words nobody
 * got, who starts a run of messages and who opened the chat
 * (`finishedWebhookTurns`, `unpostedOutsideTexts`, `courierThreadMarks`,
 * `threadOpenerOf`), so these facts have to reach it:
 *
 * - the outside messages' own records, whole;
 * - the message the turn started on, in its `turn.started` event;
 * - of a command or subagent that still runs: its id and status;
 * - of a call that still runs, whose shell still runs, or that sent a message:
 *   its id and status, that the shell runs, that the send failed or was
 *   stopped, and the outside message it names - never what it ran or sent;
 * - the last words of each slice.
 *
 * A slice with no line of its own still decorates the outside message.
 * It loads with its events even when the viewer sees none of its exchanges.
 * Every other turn is reduced as ever.
 */
import type {
  CommandBlock,
  SubAgentBlock,
  ToolCallBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  OpenContentBlock,
  OpenMessage,
  OpenTextBlock,
} from "@traycer/protocol/persistence/epic/open-harness-records";

type UserRecord = Extract<OpenMessage, { role: "user" }>;

export function isOutsideRecord(record: UserRecord): boolean {
  return record.message.kind === "external";
}

export function isOutsideProse(
  block: OpenContentBlock,
): block is OpenTextBlock {
  return (
    block.type === "text" &&
    block.providerNotice === null &&
    block.browserSession === undefined &&
    (block.parentBlockId ?? null) === null &&
    block.text.trim() !== ""
  );
}

/**
 * The last words among a slice's blocks, `null` for none: the bot's own, not a
 * provider's notice and not a subagent's.
 */
export function lastWords(
  blocks: readonly OpenContentBlock[],
): OpenTextBlock | null {
  return blocks.findLast(isOutsideProse) ?? null;
}

export function lastWordsCopy(block: OpenTextBlock): OpenTextBlock {
  return {
    blockId: block.blockId,
    status: block.status,
    timestamp: block.timestamp,
    parentBlockId: null,
    type: "text",
    text: block.text,
    providerNotice: null,
    ...(block.answersEvent === undefined
      ? {}
      : { answersEvent: { messageId: block.answersEvent.messageId } }),
  };
}

/** A send on another request does not keep this webhook open.
 * A Focused copy keeps the evidence for every request (null). */
export function leavesRequestOpen(
  block: OpenContentBlock,
  request: string | null,
): block is CommandBlock | SubAgentBlock | ToolCallBlock {
  switch (block.type) {
    case "command":
    case "subagent":
      return block.status === "streaming";
    case "tool_call":
      return (
        block.status === "streaming" ||
        shellStillRuns(block) ||
        (block.agentMessageSend != null &&
          (request === null ||
            (block.answersEvent?.messageId ?? request) === request))
      );
    default:
      return false;
  }
}

export function shellStillRuns({ managedCommand }: ToolCallBlock): boolean {
  return (
    managedCommand?.event === "started" &&
    managedCommand.deleted !== true &&
    managedCommand.lastStatus?.state === "running"
  );
}
