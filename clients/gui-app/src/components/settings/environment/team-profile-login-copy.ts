import { PROFILE_SIGN_OUT_IN_PROGRESS_TEXT } from "@/components/providers/profile-sync-copy";
import type { ProviderLoginTargetRefusal } from "@traycer/protocol/host/provider-schemas";

export function teamSignInRefusalText(
  reason:
    | ProviderLoginTargetRefusal
    | "offer-refused"
    | "profile-sign-out-in-progress",
  teamName: string,
): string {
  switch (reason) {
    case "not-authorized":
      return `Only admins and editors of ${teamName} can sign in for it.`;
    case "target-unavailable":
      return `${teamName} can't take this sign-in right now. Nothing was changed.`;
    case "target-removed":
      return "Was removed";
    case "profile-sign-out-in-progress":
      return PROFILE_SIGN_OUT_IN_PROGRESS_TEXT;
    case "offer-refused":
      return `This account couldn't be added to ${teamName}. Nothing was changed.`;
    default:
      return `This computer can't sign in for ${teamName}. Use another computer.`;
  }
}
