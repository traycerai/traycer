// A leaf: imports no hook and nothing of `@/lib/host`, whose mutation sends through it.
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";

/** A Personal setting the service saved: where, and at which revision (null when it answered none). */
export interface ServiceSave {
  readonly environmentId: string;
  readonly revision: number | null;
}

export type PendingSettingsSave =
  | {
      readonly kind: "send";
      readonly answered: () => void;
      readonly failed: () => void;
    }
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

/**
 * An answer that proposes nothing settles the save as not proposed, so nothing
 * is applied. A save the service took answers as `answerSaved` says, in the
 * shape the host's own answer has.
 */
export async function sendFollowedSave<T>(
  pending: PendingSettingsSave,
  send: () => Promise<T>,
  proposes: (answer: T) => boolean,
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
  let answer: T;
  try {
    answer = await send();
  } catch (cause) {
    pending.failed();
    throw cause;
  }
  if (proposes(answer)) pending.answered();
  else pending.failed();
  return answer;
}

export function everyAnswerProposes(): boolean {
  return true;
}

/** Null for a request abandoned before it was sent: nothing went out, so the screen says nothing. */
export function reportedSaveFailure<E>(error: E): E | null {
  return error instanceof HostRequestAbortedError && !error.mayHaveDispatched
    ? null
    : error;
}
