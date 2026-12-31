import { LOCAL_SIGN_IN_LABEL } from "@traycer/protocol/host/agent/gui/profile-label";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profileDisplayLabel } from "./provider-profile-model";

export const REMOVED_PROFILE_PIN_TEXT = "Was removed";

/** What a pin with no row reads as. */
export function unlistedProfilePinText(
  kind: "terminal" | "removed" | "unknown",
): string {
  if (kind === "terminal") return LOCAL_SIGN_IN_LABEL;
  return kind === "removed" ? REMOVED_PROFILE_PIN_TEXT : "Unavailable";
}

export function otherNamesAccessibleText(
  otherNames: readonly string[],
): string {
  return `Also named ${otherNames.join(", ")}`;
}

export function otherNamesPromptText(nameCount: number): string {
  const names = nameCount === 2 ? "two names" : "more than one name";
  return `This account had ${names}. Pick the one to use on every computer.`;
}

export function keepNameAndHideText(name: string): string {
  return `Keep "${name}" and hide this`;
}

export const PROFILE_SIGN_OUT_IN_PROGRESS_TEXT =
  "This account is still signing out. Try again in a moment.";
export const SIGN_IN_TEXT = "Sign in";
export const ADD_PROFILE_DIALOG_TITLE = "Add a profile";
export const PROFILE_SIGN_IN_DIALOG_DESCRIPTION =
  "Reconnect this profile without changing its name or color.";
export const SWITCH_ACCOUNT_ADDS_PROFILE_TEXT =
  "Sign in with a different account as a new profile.";
export const SIGN_IN_TO_USE_EVERYWHERE_TEXT = "Sign in to use everywhere";
export const AVAILABLE_ON_THIS_COMPUTER_TEXT = "Available on this computer";
export const USE_PROFILE_TEXT = "Use";
export const SIGN_IN_WITH_ANOTHER_TEXT = "Sign in with another";
export const ADD_AS_NEW_PROFILE_TEXT = "Add as a new profile";
export const SIGN_IN_UNPROVEN_TEXT =
  "This sign-in can't be matched to the account this profile uses.";

export function signedInAsText(profileLabel: string): string {
  return `Signed in as ${profileLabel}`;
}

export function alreadySignedInAsText(profileLabel: string): string {
  return `Already signed in as ${profileLabel}`;
}

export function differentAccountText(profileLabel: string): string {
  return `That sign-in is a different account. ${profileLabel} was not changed.`;
}

export function profileNotChangedText(profileLabel: string): string {
  return `${profileLabel} was not changed.`;
}

export function profileSignInTitle(profile: ProviderProfile): string {
  return `Sign in to ${profileDisplayLabel(profile)}`;
}
