import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HarnessId } from "@traycer/protocol/host/agent/shared";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import type { HostRpcRegistry } from "@/lib/host";
import { asGuiHarnessId } from "./use-routing-computer";
import {
  useSignedInHarnesses,
  useTurnedOffHarnesses,
} from "./use-signed-in-harnesses";

/** Why nobody can run a row of a provider, or `null` when nothing says so. */
export type ProviderNotice = (harnessId: HarnessId) => string | null;

/** The notice as the tier cards and Test a model both word it. */
export function useProviderNotice(
  client: HostClient<HostRpcRegistry> | null,
): ProviderNotice {
  const signedIn = useSignedInHarnesses(client);
  const turnedOff = useTurnedOffHarnesses(client);
  return (harnessId) => {
    const id = asGuiHarnessId(harnessId);
    if (id === null) return null;
    if (turnedOff.has(id)) return `${harnessLabel(harnessId)} is turned off`;
    if (signedIn !== null && !signedIn.has(id))
      return `No ${harnessLabel(harnessId)} account signed in`;
    return null;
  };
}
