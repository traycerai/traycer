import type {
  MintedVoiceSelection,
  VoiceSelectionCapability,
  VoiceSelectionPolicy,
} from "@traycer-clients/shared/host-client/voice-sessions";

/** A voice as the person reads it: the server's name, capitalised. */
export function callVoiceLabel(voice: string): string {
  return voice.charAt(0).toUpperCase() + voice.slice(1);
}

/**
 * What one call asks for its voice, settled as it starts and frozen at its
 * first confirmed session, so a renewal never changes how the call sounds:
 * - `legacy`: the connection offers no choice of voice. Its mints name none,
 *   and nothing is promised about which voice speaks.
 * - `initial`: the first session asks for the `chosen` voice, or for none, and
 *   must answer with it or with the default of `capability`.
 * - `frozen`: every renewal asks for exactly this voice, refused rather than
 *   replaced when it is no longer offered.
 */
export type CallVoicePlan =
  | { readonly kind: "legacy" }
  | {
      readonly kind: "initial";
      readonly chosen: string | null;
      readonly capability: VoiceSelectionCapability;
    }
  | { readonly kind: "frozen"; readonly voice: string };

/** The voice fields of a mint made under `plan`. */
export function callVoiceRequest(plan: CallVoicePlan): {
  readonly voice: string | null;
  readonly voicePolicy: VoiceSelectionPolicy | null;
} {
  switch (plan.kind) {
    case "legacy":
      return { voice: null, voicePolicy: null };
    case "initial":
      return {
        voice: plan.chosen,
        voicePolicy: plan.chosen === null ? null : "fallback",
      };
    case "frozen":
      return { voice: plan.voice, voicePolicy: "exact" };
  }
}

/**
 * What a minted session's answer says about the voice a mint under `plan`
 * asked for: nothing to check on a `legacy` call; the voice that speaks, with
 * the chosen one it `replaced` when that is not offered now; or `unconfirmed`
 * when the answer names no voice, one this build cannot read, or not the one
 * asked for.
 */
export type CallVoiceConfirmation =
  | { readonly kind: "legacy" }
  | {
      readonly kind: "confirmed";
      readonly voice: string;
      readonly replaced: string | null;
    }
  | { readonly kind: "unconfirmed" };

export function confirmCallVoice(
  plan: CallVoicePlan,
  selection: MintedVoiceSelection,
): CallVoiceConfirmation {
  if (plan.kind === "legacy") return { kind: "legacy" };
  if (selection.kind !== "valid") return { kind: "unconfirmed" };
  const { requestedVoice, effectiveVoice: voice, reason } = selection;
  const asked = plan.kind === "frozen" ? plan.voice : plan.chosen;
  if (requestedVoice !== asked) return { kind: "unconfirmed" };
  if (asked !== null && voice === asked && reason === "selected") {
    return { kind: "confirmed", voice, replaced: null };
  }
  // Only a call's first session may answer with the default, and it says why.
  return plan.kind === "initial" &&
    voice === plan.capability.defaultVoice &&
    reason === (asked === null ? "default" : "unavailable")
    ? { kind: "confirmed", voice, replaced: asked }
    : { kind: "unconfirmed" };
}
