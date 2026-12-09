import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import {
  providerHostBlockLabel,
  providerSignInUnavailableReason,
} from "@/components/providers/provider-signin-availability";

/**
 * What holds a provider's profile controls, read once for all of them.
 *
 * `signInUnavailableHint` is why a sign-in (Add profile, Sign in, Switch
 * account, Retry) cannot start, or null. `cliSetupNeeded` says the reason is
 * a CLI that is missing, not the selected one, still being looked for, or
 * still downloading, which the CLI & Args tab is where to fix; a provider
 * that is off is turned on by the switch in the header instead, so that
 * reason does not link.
 *
 * `managementHeldReason` holds every profile control while the provider is
 * off, whether or not the host could run its CLI: the sign-in controls fold
 * it into `canAddProfile`, and the ones that need no CLI (Manage profile,
 * usage) hold on this alone.
 */
export function profileControlsHold(
  state: ProviderCliState,
  isSelectedHostLocal: boolean,
  credentialRefusal: string | null,
): {
  readonly signInUnavailableHint: string | null;
  readonly cliSetupNeeded: boolean;
  readonly managementHeldReason: string | null;
} {
  const providerLabel = PROVIDER_DISPLAY_NAMES[state.providerId];
  const reason = providerSignInUnavailableReason(
    state,
    isSelectedHostLocal,
    "sign-in",
  );
  let signInUnavailableHint: string | null = null;
  if (credentialRefusal !== null) {
    signInUnavailableHint = credentialRefusal;
  } else if (reason?.kind === "host") {
    signInUnavailableHint =
      reason.block.kind === "pack"
        ? "Sign-in is unavailable until CLI setup is complete."
        : providerHostBlockLabel(reason.block, providerLabel);
  } else if (reason !== null) {
    signInUnavailableHint = reason.hint;
  }
  return {
    signInUnavailableHint,
    cliSetupNeeded:
      credentialRefusal === null &&
      reason?.kind === "host" &&
      reason.block.kind !== "disabled",
    managementHeldReason: state.enabled
      ? null
      : providerHostBlockLabel({ kind: "disabled" }, providerLabel),
  };
}
