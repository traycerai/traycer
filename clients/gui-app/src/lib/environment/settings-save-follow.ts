// A leaf: imports no hook and nothing of `@/lib/host`, whose mutation sends through it.
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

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
    }
  /** Sent nowhere, neither to the service nor to the computer: it ends as `error`. */
  | { readonly kind: "refused"; readonly error: Error };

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
  if (pending.kind === "refused") throw pending.error;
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

/**
 * A press not sent because the sign-in it was made on ended, while its page is
 * still open to the account that pressed it. The page says so in its own
 * words: a toast in its fallback, a line on the page in the text it passes to
 * `reportedSaveFailure`.
 */
export class SettingsSaveSignInEndedError extends HostRpcError {
  constructor(method: string) {
    super({
      code: "RPC_ERROR",
      message: "The sign-in ended before the save was sent",
      requestId: crypto.randomUUID(),
      method,
      fatalDetails: null,
    });
  }
}

/**
 * A computer's answer to an edit made before it has read its configuration.
 * Its own class because the host answers it as an outcome, not a wire code,
 * and a page shows its sentence where any other refusal shows the page's own.
 */
export class ConfigurationNotReadError extends HostRpcError {
  constructor(method: string) {
    super({
      code: "RPC_ERROR",
      message:
        "This computer hasn't read your configuration yet. Try again in a moment.",
      requestId: "",
      method,
      fatalDetails: null,
    });
  }
}

/**
 * What a page shows of a failed save, given its own words for one. Null for a
 * request abandoned before it was sent, with no one left to tell: nothing went
 * out, so the screen says nothing.
 */
export function reportedSaveFailure<E>(
  error: E,
  failedText: string,
): E | Error | null {
  if (error instanceof SettingsSaveSignInEndedError) {
    return new Error(failedText);
  }
  return error instanceof HostRequestAbortedError && !error.mayHaveDispatched
    ? null
    : error;
}
