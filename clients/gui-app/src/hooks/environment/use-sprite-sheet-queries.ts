import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentSpriteSheetsListResponse } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

export const SPRITE_SHEETS_LIST_METHOD =
  "environment.configuration.spriteSheets.list";

/**
 * The sheets environment `environmentId` holds on `client`'s computer.
 * `environmentId` is null only while the caller knows none, when the read is
 * off; the empty id is never sent.
 */
export function useSpriteSheetsListQuery(
  client: HostClient<HostRpcRegistry> | null,
  environmentId: string | null,
  enabled: boolean,
): SingleHostQueryResult<EnvironmentSpriteSheetsListResponse> {
  const params = useMemo(
    () => ({ environmentId: environmentId ?? "" }),
    [environmentId],
  );
  return useHostQuery<HostRpcRegistry, typeof SPRITE_SHEETS_LIST_METHOD>({
    client,
    method: SPRITE_SHEETS_LIST_METHOD,
    params,
    cacheKeyIdentity: undefined,
    options: { enabled: enabled && environmentId !== null },
  });
}
