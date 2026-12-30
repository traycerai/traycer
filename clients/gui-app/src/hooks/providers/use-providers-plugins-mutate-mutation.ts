import type {
  QueryClient,
  QueryKey,
  QueryState,
  UseMutationResult,
} from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type {
  ProvidersPluginsMutateAction,
  ProviderNativeAccountSelector,
  ProviderNativeScope,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useHostClient } from "@/lib/host";
import {
  isProviderNativeRpcError,
  mapNativeMutateToPluginsMutate,
  type PluginsListData,
  type PluginsMutateData,
} from "@/hooks/providers/native-response-map";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

export type PluginsMutateVariables = {
  /** Captured by the environment surface; fences the write to the edited environment. */
  readonly environmentId: string | null;
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly account?: ProviderNativeAccountSelector | null;
  readonly mutation: ProvidersPluginsMutateAction;
  /**
   * When true, the hook skips the global toast so the caller can render the
   * native error inline. Same escape hatch as `useProvidersMcpMutate`: the
   * plugins tab reports failures in its own error slot, and without this the
   * user gets the toast AND the inline message for one failure. The toast
   * still fires for non-native errors and when this is omitted/false.
   */
  readonly suppressToast: boolean | undefined;
};

interface ListWrites {
  pending: number;
  overlapped: boolean;
  readonly initial: QueryState | undefined;
}

// Different rows and remounted tabs can write the same list. Their replies
// are whole snapshots and reply order says nothing about host commit order.
const writes = new WeakMap<QueryClient, Map<string, ListWrites>>();

interface PluginsMutateContext {
  readonly hostId: string | null;
  readonly queryKey: QueryKey;
  readonly hash: string;
}

export function useProvidersPluginsMutate(): UseMutationResult<
  PluginsMutateData,
  HostRpcError,
  PluginsMutateVariables,
  PluginsMutateContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useMutation<
    PluginsMutateData,
    HostRpcError,
    PluginsMutateVariables,
    PluginsMutateContext
  >({
    mutationKey: providersMutationKeys.pluginsMutate(),
    mutationFn: async (variables) => {
      const environmentId = variables.environmentId;
      if (environmentId !== null)
        cloudVerdictPreflight("providers.nativeMutate")();
      const hasAccount =
        variables.account !== undefined && variables.account !== null;
      const requiresAccountFloor =
        hasAccount || variables.providerId === "antigravity";
      const request = {
        providerId: variables.providerId,
        executableWriteGrant: null,
        expectedEnvironmentId: environmentId,
        ...(hasAccount ? { account: variables.account } : {}),
        mutation: {
          kind: "plugins" as const,
          scope: variables.scope,
          workspaceRoot: variables.workspaceRoot,
          mutation: variables.mutation,
        },
      };
      let requiredVersion:
        | typeof ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION
        | {
            readonly method: "providers.nativeMutate";
            readonly version: { readonly major: 1; readonly minor: 4 };
          }
        | null = null;
      if (requiresAccountFloor) {
        requiredVersion = ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION;
      } else if (environmentId !== null) {
        requiredVersion = {
          method: "providers.nativeMutate",
          version: { major: 1, minor: 4 },
        } as const;
      }
      const response =
        requiredVersion === null
          ? await client.request("providers.nativeMutate", request)
          : await client.requestWithSignalRequiringHostMethodVersion(
              "providers.nativeMutate",
              request,
              undefined,
              requiredVersion,
            );
      return mapNativeMutateToPluginsMutate({ response });
    },
    onMutate: (variables) => {
      const hostId = client.getActiveHostId();
      const queryKey = providersNativeQueryKeys.pluginsList(hostId, variables);
      const hash = queryClient.defaultQueryOptions({ queryKey }).queryHash;
      let lists = writes.get(queryClient);
      if (!lists) {
        lists = new Map();
        writes.set(queryClient, lists);
      }
      const group = lists.get(hash);
      if (group) {
        group.pending++;
        group.overlapped = true;
      } else {
        lists.set(hash, {
          pending: 1,
          overlapped: false,
          initial: queryClient.getQueryState(queryKey),
        });
      }
      return { hostId, queryKey, hash };
    },
    onSettled: (data, _error, _variables, ctx) => {
      if (!ctx) return;
      const lists = writes.get(queryClient);
      const group = lists?.get(ctx.hash);
      if (!lists || !group) return;
      group.pending -= 1;
      if (group.pending === 0) lists.delete(ctx.hash);
      if (ctx.hostId === null) return;
      const { queryKey } = ctx;
      if (group.overlapped) {
        // A finished row is clickable again. Its switch must offer the inverse
        // action even while other writes are still pending.
        if (data) queryClient.setQueryData<PluginsListData>(queryKey, data);
        if (group.pending > 0) return;
      } else if (!data) {
        return;
      } else if (
        group.initial?.status === "success" &&
        group.initial.fetchStatus === "idle" &&
        !group.initial.isInvalidated &&
        // A poll may have picked up a newer change from outside the app.
        queryClient.getQueryState(queryKey) === group.initial
      ) {
        queryClient.setQueryData<PluginsListData>(queryKey, data);
        return;
      }
      const list = { queryKey, exact: true };
      void queryClient.cancelQueries(list, { revert: false, silent: true });
      void queryClient.invalidateQueries(list);
    },
    onSuccess: (_data, _variables, ctx) => {
      if (ctx.hostId === null) return;
      // Writing the list is not enough: icons are cached SEPARATELY, under
      // `staleTime: Infinity` with polling off, keyed by the plugin's reported
      // version. That version is nullable - for a plugin that reports none, a
      // remove-then-add under the same id lands on the identical key, and the
      // previous install's artwork would be served for the rest of the session.
      // Only a mutation can produce that, so the invalidation belongs here.
      const hostId = ctx.hostId;
      void queryClient.invalidateQueries({
        predicate: (query) =>
          providersNativeQueryKeys.isPluginIconKey(hostId, query.queryKey),
      });
    },
    onError: (error, variables) => {
      // A dispatch refusal wrote nothing; the tab names the update remedy.
      if (error instanceof HostMethodVersionUnsatisfiedError) return;
      if (
        isProviderNativeRpcError(error) &&
        error.nativeCode === "environment_mismatch"
      ) {
        // The refusal proves this host no longer serves the edited environment.
        void queryClient.invalidateQueries({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "environment.host.list",
            ),
        });
        return;
      }
      if (variables.suppressToast === true && isProviderNativeRpcError(error)) {
        return;
      }
      toastFromHostError(error, "Couldn't update plugins.");
    },
  });
}
