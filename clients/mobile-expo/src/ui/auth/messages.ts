import {
  AUTH_ERROR_ACCOUNT_UNAVAILABLE,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
  AUTH_ERROR_STORE_UNAVAILABLE,
  type LinkLoginFailureKind,
} from "@/lib/auth/auth-service";
import { signInAttemptMessage } from "@/lib/auth/sign-in-attempt-message";
import type { ShellAdmissionRefusal } from "@/hooks/auth/use-shell-local-plane-admission";
import { otherDesktop, ownDesktop } from "./environment";

export type CodeNotice =
  | LinkLoginFailureKind
  | "not-a-code"
  | "other-app"
  | "camera-failed";

export function codeNotice(notice: CodeNotice): string {
  switch (notice) {
    case "not-a-code":
      return "That doesn’t look like a link code. Scan the QR, or copy the code shown under it.";
    case "other-app":
      return `This code is from ${otherDesktop.name}, not ${ownDesktop.name}. Use a code from ${ownDesktop.name} on your computer.`;
    case "invalid-code":
      return `That code has expired or isn’t valid. Use the one ${ownDesktop.name} shows on your computer now. It changes every minute.`;
    case "denied":
      return "The sign-in was rejected on your computer.";
    case "timed-out":
      return "No approval arrived in time. Scan a fresh code and confirm on your computer.";
    case "rate-limited":
      return "Too many attempts from this network. Wait a minute and try again.";
    case "network-error":
      return "Couldn’t reach the sign-in service. Check your connection and try again.";
    case "camera-failed":
      return "The camera couldn’t be started — enter the code manually.";
  }
}

export function signInError(error: string): string {
  switch (error) {
    case AUTH_ERROR_SESSION_EXPIRED:
      return "Session expired - sign in again.";
    case AUTH_ERROR_SIGNED_OUT_EVERYWHERE:
      return "You signed out everywhere - sign in again to continue.";
    // Signing in again as the same account can’t succeed, so it isn’t offered.
    case AUTH_ERROR_ACCOUNT_UNAVAILABLE:
      return "This account is no longer available.";
    case AUTH_ERROR_STORE_UNAVAILABLE:
      return "Could not read saved credentials. Please try again.";
    default:
      return signInAttemptMessage(error) ?? "Sign in failed. Please try again.";
  }
}

export const UNANSWERED =
  "Couldn’t reach Traycer to check your sign-in. It’s still saved on this phone. Check your connection and try again.";

export const refusals: Record<ShellAdmissionRefusal, string> = {
  "unverified-relay-only":
    "Your sign-in couldn’t be confirmed. Sign in again to reconnect.",
  "unverified-host-refused": "Your session has ended.",
};
