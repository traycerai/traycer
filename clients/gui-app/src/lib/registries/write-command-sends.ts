import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

/**
 * Main's sends of write commands that have not answered yet, by command id.
 *
 * A send outlives the session that issued it: when a pool replaces the task's
 * session, the send's transport episode goes on resending the same key until
 * the host answers or the episode ends. The replacement reads that answer
 * here, rather than reporting the write as lost while its resend is on the
 * wire.
 */
const sendsInFlight = new Map<string, Promise<WriteCommandOutcome>>();

export function trackWriteCommandSend(
  commandId: string,
  send: Promise<WriteCommandOutcome>,
): Promise<WriteCommandOutcome> {
  sendsInFlight.set(commandId, send);
  void send.finally(() => {
    if (sendsInFlight.get(commandId) === send) sendsInFlight.delete(commandId);
  });
  return send;
}

/** The answer of `commandId`'s send still on its way, or `null` when none is. */
export function writeCommandSendInFlight(
  commandId: string,
): Promise<WriteCommandOutcome> | null {
  return sendsInFlight.get(commandId) ?? null;
}
