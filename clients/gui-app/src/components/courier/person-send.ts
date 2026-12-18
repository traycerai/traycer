import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";

/**
 * Only a completed call with no error reached its receiver. A refused send ends
 * `errored`, and its error text can be null, so `status` decides, not `error`
 * alone. Read alike from a stored tool block and from the segment drawn for it.
 */
export function finishedCleanly(call: {
  readonly status: string;
  readonly error: string | null;
}): boolean {
  return call.status === "completed" && call.error === null;
}

/** Whether a tool call is one of the bot's sends to the person. */
export function isPersonSend(call: {
  readonly agentMessageSend: { readonly receiverAgentId: string } | null;
}): boolean {
  return call.agentMessageSend?.receiverAgentId === COURIER_PERSON_RECIPIENT;
}
