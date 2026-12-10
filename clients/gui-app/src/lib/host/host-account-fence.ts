import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";

/** The host client's own answer for which account its next request carries. */
export interface HostAccountReader {
  getRequestContextUserId(): string | null;
}

/**
 * The account one operation started under, checked before each of its
 * requests.
 *
 * The host client attaches the account signed in when a request is queued, so
 * a request an operation queues after an account change goes out as the next
 * account unless something stops it. `admits` reads the client's current
 * request context, the value the client attaches, and must be called
 * synchronously right before the request is queued so the two cannot differ.
 *
 * Once it refuses, it refuses for good: an operation that tried to send while
 * another account was signed in has ended, and does not resume when its own
 * account returns. One that sent nothing during the other account's time
 * carries on as its own account.
 */
export interface HostAccountFence {
  /** `null` when no account was signed in at the start. */
  readonly account: string | null;
  admits(): boolean;
}

export function hostAccountFence(
  client: HostAccountReader,
  account: string | null,
): HostAccountFence {
  let ended = false;
  return {
    account,
    admits: () => {
      if (!ended && client.getRequestContextUserId() !== account) ended = true;
      return !ended;
    },
  };
}

/**
 * The fence of an operation starting now, under the client's current account.
 * With no client the operation has nothing to send, so its fence admits.
 */
export function startHostAccountFence(
  client: HostAccountReader | null,
): HostAccountFence {
  if (client === null) return { account: null, admits: () => true };
  return hostAccountFence(client, client.getRequestContextUserId());
}

/**
 * The refusal of a request whose operation's account is no longer signed in.
 * The same error a request already queued at the change ends with, so every
 * caller handles it as it handles that one.
 */
export function hostAccountChangedError(
  method: string,
): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "The account that started this request is no longer signed in",
    requestId: "authority-aborted",
    method,
    mayHaveDispatched: false,
  });
}
