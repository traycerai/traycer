/**
 * Why a share did not go out. The sheet decides by `code` what it offers, and
 * shows `message` as it is.
 *
 * - `sign-in`: signed out, or another account than the sheet opened with.
 * - `tracy-off`: Tracy is off on this phone, or no longer there.
 * - `no-access`: the chat is gone, moved, or takes no messages from this person.
 * - `offline`: the chat's computer, or the network, can't be reached.
 * - `refused`: the chat's computer refused this message.
 * - `unconfirmed`: it was sent and no answer came. Sending it again with the
 *   same ids adds it at most once.
 */
export type ShareFailureCode =
  | "sign-in"
  | "tracy-off"
  | "no-access"
  | "offline"
  | "refused"
  | "unconfirmed";

export class ShareFailure extends Error {
  constructor(
    readonly code: ShareFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ShareFailure";
  }
}

export const signedOut = (): ShareFailure =>
  new ShareFailure("sign-in", "Open Traycer and sign in to share.");

export const accountChanged = (): ShareFailure =>
  new ShareFailure(
    "sign-in",
    "You switched accounts in Traycer. Close this and share again.",
  );

export const billingChanged = (): ShareFailure =>
  new ShareFailure(
    "no-access",
    "The account your messages are billed to changed in Traycer. Change it back, or share this again.",
  );

export const tracyOff = (): ShareFailure =>
  new ShareFailure("tracy-off", "Tracy is turned off in Traycer's settings.");

export const noNetwork = (): ShareFailure =>
  new ShareFailure(
    "offline",
    "Couldn't reach Traycer. Check your connection and try again.",
  );

export const computerOffline = (name: string): ShareFailure =>
  new ShareFailure(
    "offline",
    `${name} is offline. Turn it on, then try again.`,
  );

export const noAccess = (): ShareFailure =>
  new ShareFailure("no-access", "You can't send messages to this chat.");
