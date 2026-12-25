/**
 * Why the account's computers could not be listed or connected to.
 *
 * - `signed-out`: the server refused this sign-in.
 * - `offline`: the server could not be reached.
 * - `unavailable`: the computer is offline, removed or cannot be verified.
 * - `host-too-old`: Traycer on the computer must be updated first.
 */
export type AccountErrorCode =
  | "signed-out"
  | "offline"
  | "unavailable"
  | "host-too-old";

export class AccountError extends Error {
  constructor(
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountError";
  }
}
