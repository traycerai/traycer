import type {
  MintedVoiceSelection,
  VoiceSelectionCapability,
  VoiceSelectionPolicy,
} from "@traycer-clients/shared/host-client/voice-sessions";

/**
 * What one call asks for its voice, settled as it starts and frozen at its
 * first confirmed session, so a renewal never changes how the call sounds:
 * - `legacy`: the connection offers no choice of voice. Its mints name none,
 *   and nothing is promised about which voice speaks.
 * - `initial`: the first session names none either, and must answer with the
 *   default of `capability`.
 * - `frozen`: every renewal asks for exactly this voice, refused rather than
 *   replaced when it is no longer offered.
 */
export type CallVoicePlan =
  | { readonly kind: "legacy" }
  | {
      readonly kind: "initial";
      readonly capability: VoiceSelectionCapability;
    }
  | { readonly kind: "frozen"; readonly voice: string };

/** The voice fields of a mint made under `plan`. */
export function callVoiceRequest(plan: CallVoicePlan): {
  readonly voice: string | null;
  readonly voicePolicy: VoiceSelectionPolicy | null;
} {
  return plan.kind === "frozen"
    ? { voice: plan.voice, voicePolicy: "exact" }
    : { voice: null, voicePolicy: null };
}

/**
 * What a minted session's answer says about the voice a mint under `plan`
 * asked for: nothing to check on a `legacy` call; the voice that speaks; or
 * `unconfirmed` when the answer names no voice, one this build cannot read,
 * or not the one asked for.
 */
export type CallVoiceConfirmation =
  | { readonly kind: "legacy" }
  | { readonly kind: "confirmed"; readonly voice: string }
  | { readonly kind: "unconfirmed" };

export function confirmCallVoice(
  plan: CallVoicePlan,
  selection: MintedVoiceSelection,
): CallVoiceConfirmation {
  if (plan.kind === "legacy") return { kind: "legacy" };
  if (selection.kind !== "valid") return { kind: "unconfirmed" };
  const asked =
    plan.kind === "frozen"
      ? { requested: plan.voice, voice: plan.voice, reason: "selected" }
      : {
          requested: null,
          voice: plan.capability.defaultVoice,
          reason: "default",
        };
  return selection.requestedVoice === asked.requested &&
    selection.effectiveVoice === asked.voice &&
    selection.reason === asked.reason
    ? { kind: "confirmed", voice: asked.voice }
    : { kind: "unconfirmed" };
}
