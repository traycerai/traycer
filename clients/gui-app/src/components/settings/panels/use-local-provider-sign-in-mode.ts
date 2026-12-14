import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  providerCanStartProfileOauth,
  providerSupportsTerminalLogin,
  providerTerminalLoginHostBlock,
} from "@/components/providers/provider-signin-availability";
import { useIndependentProviderTerminalLoginSupport } from "@/hooks/providers/use-provider-terminal-login-scope-support";

export type LocalProviderSignInMode = "browser" | "terminal";

export function useLocalProviderSignInMode(
  state: ProviderCliState | undefined,
  hostId: string | null,
  isLocalHost: boolean,
): LocalProviderSignInMode | null {
  const terminalSupport = useIndependentProviderTerminalLoginSupport(hostId);
  if (state === undefined || hostId === null) return null;
  if (providerSupportsTerminalLogin(state.loginCapability)) {
    return terminalSupport === "supported" &&
      providerTerminalLoginHostBlock(state) === null
      ? "terminal"
      : null;
  }
  return providerCanStartProfileOauth(state, isLocalHost) ? "browser" : null;
}
