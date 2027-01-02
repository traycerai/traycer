import { vi } from "vitest";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import * as hostRouting from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { UserSettingsChange } from "@traycer/protocol/host/user-settings/contracts";
import type { StandInCloud } from "@/lib/account-settings/__tests__/stand-in-cloud";

export function withPool(present: boolean): void {
  vi.spyOn(hostRouting, "readProcessHostRpcTierPlan").mockReturnValue(
    hostRouting.createHostRpcTierPlan(
      present ? poolHostDirectoryEntry("wss://pool.example.invalid/rpc") : null,
    ),
  );
}

/** A surface client whose pool requester carries `userId` to `cloud`. */
export function surfaceClient(cloud: StandInCloud, userId: string): object {
  return {
    getActiveHostId: () => null,
    createRequesterForHostId: (hostId: string | null) => ({
      getActiveHostId: () => hostId,
      getRequestContextUserId: () => userId,
      requestWithSignal: () => {
        if (hostId !== POOL_HOST_ID) throw new Error("not the pool");
        return cloud.read();
      },
      request: (
        _method: string,
        params: { readonly changes: UserSettingsChange[] },
      ) => cloud.merge(params.changes),
    }),
  };
}
