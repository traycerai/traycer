import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  MISSING_PROFILE_MESSAGE,
  PROFILE_NOT_READY_MESSAGE,
  PROFILE_REMOVED_LABEL,
} from "@traycer/protocol/host/profile-lifecycle-rejection";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { SFSymbol } from "expo-symbols";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import type { Navigator } from "../../shell/navigator";
import type { Picker, ProviderTab } from "./use-picker";

/** Why a provider lists no models, and the one thing that fixes it. */
export interface Problem {
  readonly symbol: SFSymbol;
  readonly title: string;
  readonly detail: string | undefined;
  readonly fix:
    | { readonly kind: "retry"; readonly run: () => void }
    | {
        readonly kind: "settings";
        readonly label: string;
        readonly tab: string;
        readonly signIn: boolean;
      }
    | undefined;
}

const signIn: Problem["fix"] = {
  kind: "settings",
  label: "Sign in",
  tab: "usage",
  signIn: true,
};

/** The provider itself cannot run, before any question of its models. */
export function tabProblem(
  tab: ProviderTab | null,
  picker: Pick<Picker, "loading" | "failed">,
  retry: () => void,
): Problem | null {
  if (picker.failed)
    return {
      symbol: "exclamationmark.triangle",
      title: "Couldn’t load providers",
      detail: undefined,
      fix: { kind: "retry", run: retry },
    };
  if (tab === null) return null;
  const { harness } = tab;
  if (harness.available)
    return tab.degraded
      ? {
          symbol: "person.crop.circle.badge.exclamationmark",
          title: `${harness.label} is signed out`,
          detail: undefined,
          fix: signIn,
        }
      : null;
  switch (harness.unavailableReason ?? null) {
    case "missing-binary":
      return {
        symbol: "terminal",
        title: `${harness.label} CLI not found`,
        detail: undefined,
        fix: {
          kind: "settings",
          label: "Set up CLI",
          tab: "general",
          signIn: false,
        },
      };
    case "external-cli-required":
    case "other":
      return unavailable(harness.label, harness.error);
    default:
      return harness.requiresApiKey
        ? {
            symbol: "key",
            title: `${harness.label} needs an API key`,
            detail: undefined,
            fix: {
              kind: "settings",
              label: "Add API key",
              tab: "usage",
              signIn: false,
            },
          }
        : tab.degraded
          ? {
              symbol: "person.crop.circle.badge.exclamationmark",
              title: `${harness.label} is signed out`,
              detail: undefined,
              fix: signIn,
            }
          : unavailable(harness.label, harness.error);
  }
}

function unavailable(label: string, reason: string | null): Problem {
  return {
    symbol: "exclamationmark.triangle",
    title: `${label} unavailable`,
    detail: reason?.trim() || undefined,
    fix: undefined,
  };
}

/** A computer's refusal to list models names its own next step. */
export function modelsProblem(error: Error, retry: () => void): Problem {
  const again = { kind: "retry", run: retry } as const;
  const problem = (title: string, fix: Problem["fix"]): Problem => ({
    symbol: "exclamationmark.triangle",
    title,
    detail: undefined,
    fix,
  });
  if (error instanceof HostMethodVersionUnsatisfiedError)
    return problem(
      "Update this host to load models for this account.",
      undefined,
    );
  const said = error.message.trim();
  if (error instanceof HostRpcError) {
    if (error.code === "signed-out-by-person") return problem(said, signIn);
    if (
      error.code === "PROFILE_NOT_READY" ||
      error.message === PROFILE_NOT_READY_MESSAGE
    )
      return problem(said, again);
    // The account row above this message is where another one is chosen.
    if (
      error.code === "removed-by-person" ||
      error.code === "PROFILE_NOT_FOUND" ||
      error.code === "PROFILE_DISABLED" ||
      error.code === "PROFILE_NOT_INHERITED" ||
      error.message === MISSING_PROFILE_MESSAGE ||
      error.message === PROFILE_REMOVED_LABEL
    )
      return { ...problem(said, undefined), detail: "Choose another account." };
  }
  return problem("Couldn’t load models", again);
}

/** Opens Settings › Providers on this provider and account. */
export function openProviderSettings(
  go: Navigator,
  at: {
    readonly hostId: string | null;
    readonly harnessId: GuiHarnessId;
    readonly profileId: string | null;
    readonly tab: string;
    readonly signIn: boolean;
  },
): void {
  const focus = useProvidersFocusStore.getState();
  focus.setProfileFocus({
    harnessId: at.harnessId,
    hostId: at.hostId,
    profileId: at.profileId ?? "ambient",
    startSignIn: at.signIn,
  });
  focus.setFocusTab(at.tab);
  go.openSettings("providers");
}
