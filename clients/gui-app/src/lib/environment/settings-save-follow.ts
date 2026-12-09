// A leaf: imports no hook and nothing of `@/lib/host`, whose mutation sends through it.
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";

/** A Personal setting the service saved: where, and at which revision (null when it answered none). */
export interface ServiceSave {
  readonly environmentId: string;
  readonly revision: number | null;
}

export type PendingSettingsSave =
  /** Sent to the computer as it is. */
  | { readonly kind: "send" }
  /** Ends as an aborted request, which no notice reports. */
  | { readonly kind: "abandoned"; readonly method: string }
  /**
   * A Personal setting on a computer running Personal: written to the service
   * on the press's own sign-in, and the computer has it once `write` resolves.
   * The computer is never sent the save, which it would refuse.
   */
  | {
      readonly kind: "service";
      readonly write: () => Promise<ServiceSave>;
    };

/**
 * The `answerSaved` of a save whose item only the computer names: the app never
 * writes it to the service, so it is always sent to the computer.
 */
export function answeredByTheComputer(): Promise<never> {
  return Promise.reject(new Error("This save is answered by the computer."));
}

/** A save the service took answers as `answerSaved` says, in the shape the host's own answer has. */
export async function sendFollowedSave<T>(
  pending: PendingSettingsSave,
  send: () => Promise<T>,
  answerSaved: (saved: ServiceSave) => Promise<T>,
): Promise<T> {
  if (pending.kind === "abandoned") {
    throw new HostRequestAbortedError({
      message: "The account changed before the save was sent",
      requestId: crypto.randomUUID(),
      method: pending.method,
      mayHaveDispatched: false,
    });
  }
  if (pending.kind === "service") return answerSaved(await pending.write());
  return send();
}

/** Null for a request abandoned before it was sent: nothing went out, so the screen says nothing. */
export function reportedSaveFailure<E>(error: E): E | null {
  return error instanceof HostRequestAbortedError && !error.mayHaveDispatched
    ? null
    : error;
}
