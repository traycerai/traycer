import type { AuthStatus } from "@/stores/auth/auth-store";

export type LinkLoginDeepLinkRouting = "redeem" | "already-signed-in" | "hold";

/**
 * What a link code delivered by the OS should do, given what this app is
 * currently doing about auth.
 *
 * A QR scanned by the system camera arrives unannounced — the user did not ask
 * this app for anything, and may not even have it open. So unlike the in-app
 * scanner, whose result always belongs to a sign-in already in progress, this
 * has to answer for states where redeeming is wrong.
 *
 * On cold start, hold a scan only while sign-in is in progress.
 */
export function decideDeepLinkRouting(
  status: AuthStatus,
): LinkLoginDeepLinkRouting {
  switch (status) {
    case "signed-out":
      return "redeem";
    case "signed-in":
      // NOT a claim. Redeeming here would attach this phone to a second
      // session and swap the signed-in user underneath whatever they were
      // doing - from a QR they may well have scanned by accident, on a
      // desktop that was linking some other phone.
      return "already-signed-in";
    case "signing-in":
      // A sign-in is already in flight, and `AuthService` supersedes attempts:
      // redeeming now would cancel it in favour of a code whose approval has
      // not been given yet. Wait for it to settle - this same decision runs
      // again on the next status change, and the code is still held.
      return "hold";
    case "unverified":
      // As for signed-in users, an accidental scan could replace the identity
      // in use on disk. Refuse with a status-specific message. Waiting could
      // strand the scan indefinitely while authn is unreachable.
      return "already-signed-in";
  }
}

/**
 * What to tell someone whose scan was refused as `already-signed-in`.
 *
 * Both admitted states refuse the scan, but a stored credential alone
 * cannot justify telling an unverified user they are signed in.
 */
export function linkLoginAlreadySignedInMessage(status: AuthStatus): string {
  return status === "unverified"
    ? "This phone already has a stored session — nothing to approve."
    : "Already signed in on this phone — nothing to approve.";
}
