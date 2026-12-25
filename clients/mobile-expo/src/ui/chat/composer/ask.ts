import {
  keepPreviousData,
  queryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  type Answer,
  call,
  type HostMethod,
  type Params,
  type Remote,
} from "../../../live/directory/rpc";

/**
 * One cached read for a menu, under the reference's own key. While the next
 * question is asked the last answer stays, and closing the menu cancels it.
 */
export function ask<M extends HostMethod>(
  remote: Remote,
  method: M,
  params: Params<M>,
  staleTime: number,
) {
  return queryOptions<Answer<M>>({
    queryKey: hostQueryKeys.method<HostRpcRegistry, M>(
      remote.hostId,
      method,
      params,
    ),
    queryFn: ({ signal }) => call(remote, method, params, signal),
    staleTime,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

export type Asked<M extends HostMethod> = UseQueryResult<Answer<M>>;
