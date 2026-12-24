import type { SandboxSetupVersionIntent } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";

/** What a setup failure says when nothing is known of why, or of its effect. */
export const setupErrorText = {
  load: "Could not load setup.",
  save: "Could not save setup.",
  cancel: "Could not cancel the build.",
  build: "Could not build the image.",
  goBack: "Could not go back to the previous setup.",
  ask: "Could not ask the bot.",
  addAgain: "The setup changed. Pick the repository again.",
  removeAgain: "The setup changed. Try again.",
  restore: "Could not bring the setup back.",
  send: "Could not send the setup.",
  takeBack: "Could not take the setup back.",
  decline: "Could not decline the setup.",
} as const;

export const setupNotDoneText: Record<SandboxSetupVersionIntent, string> = {
  approve: "Not saved.",
  send: "Not sent.",
  discard: "Not discarded.",
  restore: "Not restored.",
  "take-back": "Not taken back.",
  "decline-version": "Not declined.",
};

const refusalReasons = new Map([
  ["setup_out_of_date", "Another setup was saved first."],
  ["setup_waiting", "Another proposal is already waiting for an editor."],
  ["setup_disabled", "Setup was turned off."],
  ["setup_stale_turn_on_count", "Setup was turned off and on again."],
  ["setup_editor_required", "You cannot edit this setup."],
  ["setup_version_unavailable", "This proposal is no longer available."],
]);

/** Why the service refused, or `null` for a refusal with nothing to add. */
export function setupRefusalReason(code: string): string | null {
  return refusalReasons.get(code) ?? null;
}
