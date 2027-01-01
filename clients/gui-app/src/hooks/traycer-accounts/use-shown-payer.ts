import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useTraycerAccounts } from "@/hooks/traycer-accounts/use-traycer-accounts";
import type { HostRpcRegistry } from "@/lib/host";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  shownPayer,
  type ShownPayer,
} from "@/lib/traycer-accounts/shown-payer";

/** {@link ShownPayer} for a chat on `hostId`. */
export function useShownPayer(place: {
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly resting: StageConfiguration | undefined;
  /** Whether a Traycer message can go into it from here. */
  readonly active: boolean;
}): ShownPayer {
  const { hostId, client, resting, active } = place;
  const { data: list } = useProvidersListForClient(client, {
    enabled: active,
    subscribed: active,
  });
  const accounts = useTraycerAccounts({
    hostId,
    list,
    staged: undefined,
    resting,
  });
  return useMemo(() => shownPayer(accounts), [accounts]);
}
