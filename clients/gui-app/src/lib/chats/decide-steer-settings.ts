import type {
  ChatActiveTurn,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * Decides whether steering a queued prompt into the running turn can fold in
 * silently or must interrupt and restart the turn under new settings.
 *
 * The comparison set is kept in lockstep with the host's
 * `queuedSettingsMatchActiveExecution`: harness, model, reasoning effort,
 * service tier, and profileId are baked into turn/thread start, so changing
 * any of them can't apply to a turn already in flight - a
 * differently-profiled prompt would otherwise fold into the running turn's
 * provider process and deliver under the wrong account. permissionMode is
 * excluded because it needs no restart to take effect - the host applies an
 * `activePermissionModeUpdate` to the RUNNING execution, so a permission-only
 * change still injects at a safe point. (An earlier wording here said it
 * "applies softly to the next turn", which is not what the host does and is
 * the belief that put a "New mode applies to the next turn" note in the
 * composer toolbar for a change that had already taken effect.) The host
 * derives provider-session fork policy from the accepted settings; this
 * function is renderer-only confirmation policy.
 * Ultracode is excluded too: its request is reconciled at the next fresh
 * prompt, so a change never requires restarting the running turn.
 *
 * `activeTurn.profileId` defaults to `null` (ambient) for a turn received from
 * a host, or read from persisted state, before this field existed. During that
 * skew window this can under-report the turn's real profile, but never
 * over-reports it as a match: a `null` default only compares equal to a
 * currently-ambient selection, so the worst case is an unnecessary restart
 * confirmation for a same-profile continuation, never a silent fold-in under
 * the wrong profile. Same safe-direction tradeoff the other baked-in fields
 * already accept implicitly.
 *
 * `fold_in`: the settings differ only in a model or reasoning effort the
 * turn's harness switches to inside the running turn
 * (`activeTurn.midTurnSettings`), so the host folds the message in and
 * switches the turn - nothing ends, nothing to ask. A reasoning effort going
 * back to the default has no value to switch to and does not fold.
 *
 * `changed` lists human-readable labels for the differing settings, for the
 * confirm dialog copy: "agent" for another harness, "model" for another model
 * on the same one. `agentSwitch` names both harnesses when they differ.
 */
export type SteerSettingsDecision =
  | { readonly kind: "silent_inject" }
  | { readonly kind: "fold_in" }
  | {
      readonly kind: "interrupt_restart";
      readonly newSettings: ChatRunSettings;
      readonly changed: ReadonlyArray<string>;
      readonly agentSwitch: AgentSwitch | null;
    };

/** The running turn's harness and the one the message asks for. */
export interface AgentSwitch {
  readonly from: string;
  readonly to: string;
}

export function decideSteerSettings(
  activeTurn: ChatActiveTurn | null,
  currentSettings: ChatRunSettings | null,
): SteerSettingsDecision {
  if (activeTurn === null || currentSettings === null) {
    return { kind: "silent_inject" };
  }

  const changed: string[] = [];
  const agentSwitch =
    activeTurn.harnessId === currentSettings.harnessId
      ? null
      : { from: activeTurn.harnessId, to: currentSettings.harnessId };
  if (agentSwitch !== null) changed.push("agent");
  else if (activeTurn.model !== currentSettings.model) changed.push("model");
  if (activeTurn.reasoningEffort !== currentSettings.reasoningEffort) {
    changed.push("reasoning effort");
  }
  if (activeTurn.serviceTier !== currentSettings.serviceTier) {
    changed.push("service tier");
  }
  if (activeTurn.profileId !== currentSettings.profileId) {
    changed.push("profile");
  }

  if (changed.length === 0) {
    return { kind: "silent_inject" };
  }
  const midTurn = activeTurn.midTurnSettings;
  if (
    midTurn !== undefined &&
    changed.every(
      (label) =>
        (label === "model" && midTurn.model) ||
        (label === "reasoning effort" &&
          midTurn.reasoningEffort &&
          currentSettings.reasoningEffort !== null),
    )
  ) {
    return { kind: "fold_in" };
  }

  return {
    kind: "interrupt_restart",
    newSettings: currentSettings,
    changed,
    agentSwitch,
  };
}
