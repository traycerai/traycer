import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  AgentMessageSend,
  ExternalReplyStamp,
  ToolCallPersonReaction,
  ToolCallQuotedPersonMessage,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # What a bot said to the person
 *
 * A bot's message to the person, and its reaction to one of theirs, are each a
 * tool call block carrying a stamp. This is the one reading of those stamps,
 * for a stored block and for the segment an app draws from it alike. It reads
 * the stamp and nothing else: not the tool's name, nor who wrote the block, so
 * a block the host wrote itself and a harness's own stamped call read the
 * same, and a call to the reply tool without a stamp is an ordinary call.
 */

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

/** The parts of a tool call a message to the person is read from. */
export interface PersonMessageCall extends Pick<
  ToolCallBlock,
  "status" | "error" | "reading"
> {
  /** Absent on a record written before sends were stamped. */
  readonly agentMessageSend?: AgentMessageSend | null;
  readonly quotedPersonMessage?: ToolCallQuotedPersonMessage;
  readonly nextSteps?: readonly string[];
  readonly externalReply?: ExternalReplyStamp;
}

export interface PersonMessage {
  readonly text: string;
  /** The person's message it answers. */
  readonly quote: ToolCallQuotedPersonMessage | undefined;
  readonly nextSteps: readonly string[] | undefined;
  readonly reading: ToolCallBlock["reading"];
  /** Where its copy to a conversation outside Traycer stands. */
  readonly externalReply: ExternalReplyStamp | undefined;
  /**
   * Whether the person got it: the call completed with no error. A refused
   * call ends `errored` and its error text can be null, so the status decides,
   * not the error alone.
   */
  readonly reached: boolean;
}

/** Whether a send is addressed to the person rather than to another agent. */
export function isSendToPerson(send: AgentMessageSend): boolean {
  return send.receiverAgentId === COURIER_PERSON_RECIPIENT;
}

/** The message to the person a tool call holds, or `null` for any other call. */
export function personMessageOf(call: PersonMessageCall): PersonMessage | null {
  const send = call.agentMessageSend ?? null;
  if (send === null || !isSendToPerson(send)) return null;
  const reached = call.status === "completed" && call.error === null;
  return {
    text: send.message,
    quote: call.quotedPersonMessage,
    nextSteps: call.nextSteps,
    reading:
      reached && call.externalReply?.status !== "refused"
        ? call.reading
        : undefined,
    externalReply: call.externalReply,
    reached,
  };
}

/**
 * The reaction to the person's message a tool call holds (`emoji: null` takes
 * one back), or `null` for any other call.
 */
export function personReactionOf(call: {
  readonly personReaction?: ToolCallPersonReaction | null;
}): ToolCallPersonReaction | null {
  return call.personReaction ?? null;
}
