import { useSyncExternalStore } from "react";
import {
  connectorKey,
  returnView,
  subscribeReturns,
  type ReturnView,
} from "./connector-return-broker";

export function useConnectorReturn(
  environmentId: string | null,
  catalogueId: string | null,
  serverId: string | null,
): ReturnView | null {
  const key =
    environmentId === null
      ? null
      : connectorKey(environmentId, catalogueId, serverId);
  return useSyncExternalStore(subscribeReturns, () =>
    key === null ? null : returnView(key),
  );
}
