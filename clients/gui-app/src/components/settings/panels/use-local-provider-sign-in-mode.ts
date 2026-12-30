import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { computerNameFromLabel } from "@/lib/host/host-name";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  providerCanStartProfileOauth,
  providerSupportsTerminalLogin,
  providerTerminalLoginHostBlock,
} from "@/components/providers/provider-signin-availability";
import {
  readIndependentProviderTerminalLoginSupport,
  useIndependentProviderTerminalLoginSupport,
  type ProviderTerminalLoginScopeSupport,
} from "@/hooks/providers/use-provider-terminal-login-scope-support";

export function useProviderSignInComputerName(hostId: string | null): string {
  const pick = useEnvironmentPick();
  const personalName = usePersonalHostName();
  return computerNameFromLabel(
    pick.kind === "local" && pick.hostId === hostId
      ? pick.hostName
      : personalName,
    hostId ?? "",
  );
}

export type LocalProviderSignInMode = "browser" | "terminal";

export function useLocalProviderSignInMode(
  state: ProviderCliState | undefined,
  hostId: string | null,
  isLocalHost: boolean,
): LocalProviderSignInMode | null {
  const terminalSupport = useIndependentProviderTerminalLoginSupport(hostId);
  if (state === undefined || hostId === null) return null;
  return localProviderSignInMode(state, isLocalHost, terminalSupport);
}

export function readLocalProviderSignInMode(
  state: ProviderCliState,
  hostId: string,
  isLocalHost: boolean,
): LocalProviderSignInMode | null {
  return localProviderSignInMode(
    state,
    isLocalHost,
    readIndependentProviderTerminalLoginSupport(hostId),
  );
}

function localProviderSignInMode(
  state: ProviderCliState,
  isLocalHost: boolean,
  terminalSupport: ProviderTerminalLoginScopeSupport,
): LocalProviderSignInMode | null {
  if (providerSupportsTerminalLogin(state.loginCapability)) {
    return terminalSupport === "supported" &&
      providerTerminalLoginHostBlock(state) === null
      ? "terminal"
      : null;
  }
  return providerCanStartProfileOauth(state, isLocalHost) ? "browser" : null;
}
