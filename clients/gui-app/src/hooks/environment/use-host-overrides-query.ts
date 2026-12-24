import {
  queryOptions,
  useQuery,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  listHostOverrides,
  type HostOverrideKind,
  type HostOverrideRow,
} from "@traycer-clients/shared/environment/host-overrides";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** One read of authn on the viewer's sign-in: no host is dialed or woken. */
export interface HostOverrideCloudRead<T, Data> {
  readonly queryKey: (viewerId: string) => QueryKey;
  /** Null while the read has nothing to address. */
  readonly read: ((cloud: EnvironmentCloud) => Promise<T>) | null;
  /** A stable function, or the projection reruns on every render. */
  readonly select: (answer: T) => Data;
  readonly enabled: boolean;
}

export function useHostOverrideCloudRead<T, Data>(
  spec: HostOverrideCloudRead<T, Data>,
): UseQueryResult<Data> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const read = spec.read;
  const run = (): Promise<T> => {
    if (source === null || read === null)
      return Promise.reject(new Error("Signed out."));
    return read(source());
  };
  return useQuery(
    queryOptions({
      queryKey: spec.queryKey(viewerId),
      meta: signInReadMeta(viewerId, null),
      queryFn: run,
      select: spec.select,
      enabled:
        spec.enabled &&
        read !== null &&
        source !== null &&
        viewerId.length > 0 &&
        authorized,
    }),
  );
}

/** For a read shown as authn answered it. */
export function answerAsIs<T>(answer: T): T {
  return answer;
}

/**
 * One host's own values in an environment, as authn holds them: readable and
 * editable while the host is offline or its sandbox is suspended.
 */
export function useHostOverridesQuery(args: {
  readonly environmentId: string | null;
  readonly hostId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideRow[]> {
  const { environmentId, hostId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.host(environmentId ?? "", hostId ?? "", viewerId),
    read:
      environmentId === null || hostId === null
        ? null
        : (cloud) =>
            listHostOverrides(cloud, environmentId, { hostId, kind: null }),
    select: answerAsIs,
    enabled: args.enabled,
  });
}

/** Every host's values of one kind in an environment, in one read of authn. */
export function useEnvironmentHostOverridesOfKindQuery(args: {
  readonly environmentId: string | null;
  readonly kind: HostOverrideKind;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideRow[]> {
  const { environmentId, kind } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.kind(environmentId ?? "", kind, viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) =>
            listHostOverrides(cloud, environmentId, { hostId: null, kind }),
    select: answerAsIs,
    enabled: args.enabled,
  });
}
