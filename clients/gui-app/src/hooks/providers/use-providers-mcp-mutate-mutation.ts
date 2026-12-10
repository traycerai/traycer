import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pendingOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  captureSettingsSaveOrigin,
  type SettingsSaveOrigin,
} from "@/lib/environment/settings-save-origin";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { Query, UseMutationResult } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import type {
  HostRpcError,
  RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type {
  ProvidersMcpMutateAction,
  ProviderNativeAccountSelector,
  ProviderNativeScope,
  ProviderMcpServerTransportWrite,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { SettingsSave } from "@traycer/protocol/host/environment/settings-save-mapping";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  useSettingsSave,
  type PrepareSettingsSave,
} from "@/hooks/environment/use-settings-save";
import {
  everyAnswerProposes,
  sendFollowedSave,
} from "@/lib/environment/settings-save-follow";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import {
  isProviderNativeRpcError,
  mapNativeMutateToMcpMutate,
  mapProvidersListToMcpServers,
  type McpListData,
  type McpMutateData,
  type ProvidersNativeMutateWireResponse,
} from "@/hooks/providers/native-response-map";
import { providersMutationKeys } from "@/lib/query-keys";
import {
  nativeMcpListParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

const SAVED_KINDS = ["mcp_server"] as const;

/** The host's own answer, or the list read once a save the service took reached it. */
type McpMutateAnswer =
  | {
      readonly kind: "host";
      readonly response: ProvidersNativeMutateWireResponse;
    }
  | { readonly kind: "service"; readonly data: McpMutateData };

// Count only mutation completions, including writes that structural sharing
// makes referentially identical. Keep this out of shared list data and let the
// record expire with its exact catalog query, independently of polling.
const mcpMutationCompletionRevisions = new WeakMap<Query, number>();

function getMutationCompletionRevision(query: Query | undefined): number {
  return query === undefined
    ? 0
    : (mcpMutationCompletionRevisions.get(query) ?? 0);
}

export type McpMutateVariables = {
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly account?: ProviderNativeAccountSelector | null;
  readonly mutation:
    | Exclude<ProvidersMcpMutateAction, { action: "add" | "update" }>
    | { readonly action: "add"; readonly name: string }
    | { readonly action: "update"; readonly name: string };
  /**
   * When true, the hook skips the global toast so the caller can render a
   * row-local native error. Default toast still fires for non-native errors
   * and when this flag is omitted/false.
   */
  readonly suppressToast: boolean | undefined;
};

interface McpMutateSnapshot {
  readonly listQuery: Query | undefined;
  readonly mutationCompletionRevision: number;
  readonly listData: McpListData | undefined;
  readonly listParams: {
    readonly providerId: ProviderId;
    readonly scope: ProviderNativeScope;
    readonly workspaceRoot: string | null;
    readonly account?: ProviderNativeAccountSelector | null;
  };
}

interface PressedMcpMutation {
  readonly write: WritePress;
  readonly prepare: PrepareSettingsSave;
  readonly origin: SettingsSaveOrigin;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
}

interface McpMutateContext {
  readonly hostId: string | null;
}

interface McpMutateResult {
  readonly data: McpMutateData;
  readonly snapshot: McpMutateSnapshot;
}

function listChangedDuringMutation(
  currentData: McpListData | undefined,
  snapshot: McpMutateSnapshot,
): boolean {
  return (
    currentData?.servers !== snapshot.listData?.servers ||
    currentData?.notices !== snapshot.listData?.notices ||
    currentData?.coverage !== snapshot.listData?.coverage
  );
}

/**
 * Mutates MCP config via `providers.nativeMutate` and writes the
 * returned full server list into the semantic mcp list cache. Response-equals-
 * state: the host always returns the post-mutation list for the scope tuple.
 * Typed native errors (`ok: false`) surface as ProviderNativeRpcError so
 * callers can render row-local error codes.
 * Keep the last confirmed list while the row shows its pending state:
 * optimistic list writes would clear refresh errors, and rolling them back
 * could overwrite a newer full-list response or another server's discovery.
 */
export function useProvidersMcpMutate(
  readTransport: (() => ProviderMcpServerTransportWrite) | null,
  clearTransportInput: (() => void) | null,
): UseMutationResult<
  McpMutateResult,
  HostRpcError,
  McpMutateVariables,
  McpMutateContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  const prepareSave = useSettingsSave(client, SAVED_KINDS);
  const cloudSource = useEnvironmentCloud();
  const press = useWritePress();
  return usePressCapturedMutation<
    McpMutateResult,
    HostRpcError,
    McpMutateVariables,
    PressedMcpMutation,
    McpMutateContext
  >(
    () => ({
      write: press(),
      prepare: prepareSave,
      origin: captureSettingsSaveOrigin(cloudSource),
      client,
      hostId: client.getActiveHostId(),
    }),
    {
      // Settings mounts this hook under a host-keyed subtree with a pinned
      // requester. Keep the observer attached while that host's readiness changes.
      mutationKey: providersMutationKeys.mcpMutate(),
      onMutate: () => ({ hostId: client.getActiveHostId() }),
      mutationFn: (variables, pressed) =>
        failedOnPress(
          pressed.write,
          "providers.nativeMutate",
          null,
          async () => {
            const { write, client: pressedClient, hostId } = pressed;
            const listParams = {
              providerId: variables.providerId,
              scope: variables.scope,
              workspaceRoot: variables.workspaceRoot,
              account: variables.account,
            };
            const listKey = providersNativeQueryKeys.mcpList(
              hostId,
              listParams,
            );
            const listQuery = queryClient.getQueryCache().find({
              queryKey: listKey,
              exact: true,
            });
            // This snapshot only decides whether to reconcile after applying the
            // confirmed response; it must never suppress a successful mutation.
            const snapshot: McpMutateSnapshot = {
              listQuery,
              mutationCompletionRevision:
                getMutationCompletionRevision(listQuery),
              listParams,
              listData: queryClient.getQueryData<McpListData>(listKey),
            };
            const target = variables.mutation;
            let mutation: ProvidersMcpMutateAction;
            if (target.action === "add" || target.action === "update") {
              if (readTransport === null) {
                throw new Error("MCP transport input is unavailable.");
              }
              mutation = { ...target, transport: readTransport() };
            } else {
              mutation = target;
            }
            const hasAccount =
              variables.account !== undefined && variables.account !== null;
            const requiresAccountFloor =
              hasAccount || variables.providerId === "antigravity";
            const request: RequestOfMethod<
              HostRpcRegistry,
              "providers.nativeMutate"
            > = {
              providerId: variables.providerId,
              executableWriteGrant: null,
              expectedEnvironmentId: null,
              ...(hasAccount ? { account: variables.account } : {}),
              mutation: {
                kind: "mcp",
                scope: variables.scope,
                workspaceRoot: variables.workspaceRoot,
                mutation,
              },
            };
            const save: SettingsSave = {
              method: "providers.nativeMutate",
              request,
            };
            const sendToComputer = async (): Promise<McpMutateAnswer> => ({
              kind: "host",
              response: await sendOnPress(
                write,
                "providers.nativeMutate",
                null,
                () =>
                  requiresAccountFloor
                    ? pressedClient.requestWithSignalRequiringHostMethodVersion(
                        "providers.nativeMutate",
                        request,
                        undefined,
                        ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
                      )
                    : pressedClient.request("providers.nativeMutate", request),
              ),
            });
            // The list as this computer holds it once it has the service's value.
            // A server the computer kept through a Remove (a local edit made
            // since) stays listed; its own Remove of it is a later press.
            const savedByService = async (): Promise<McpMutateAnswer> => ({
              kind: "service",
              data: mapProvidersListToMcpServers({
                response: await sendOnPress(
                  write,
                  "providers.list",
                  null,
                  () =>
                    requiresAccountFloor
                      ? pressedClient.requestWithSignalRequiringHostMethodVersion(
                          "providers.list",
                          nativeMcpListParams(listParams),
                          undefined,
                          ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
                        )
                      : pressedClient.request(
                          "providers.list",
                          nativeMcpListParams(listParams),
                        ),
                ),
              }),
            });
            const answer = await sendFollowedSave<McpMutateAnswer>(
              pendingOnPress(
                write,
                await pressed.prepare(save, hostId, pressed.origin),
              ),
              sendToComputer,
              everyAnswerProposes,
              savedByService,
            );
            const data =
              answer.kind === "host"
                ? mapNativeMutateToMcpMutate({ response: answer.response })
                : answer.data;
            return { data, snapshot };
          },
        ),
      onSuccess: ({ data, snapshot }, _variables, ctx) => {
        if (ctx.hostId === null) return;
        const listKey = providersNativeQueryKeys.mcpList(
          ctx.hostId,
          snapshot.listParams,
        );
        const listQuery = queryClient.getQueryCache().find({
          queryKey: listKey,
          exact: true,
        });
        const mutationCompletionRevision =
          getMutationCompletionRevision(listQuery);
        const {
          fetchStatus,
          data: currentData,
          error,
        } = queryClient.getQueryState<McpListData, HostRpcError>(listKey) ?? {};
        const refreshError = error ?? currentData?.refreshError ?? null;
        // Full mutation responses are applied in completion order. A late
        // response can replace newer rows until a complete read reconciles them.
        // A confirmed config write does not clear a failed list-read warning.
        queryClient.setQueryData<McpListData>(listKey, {
          ...data,
          refreshError,
        });
        const writtenQuery = queryClient.getQueryCache().find({
          queryKey: listKey,
          exact: true,
        });
        if (writtenQuery !== undefined) {
          mcpMutationCompletionRevisions.set(
            writtenQuery,
            getMutationCompletionRevision(writtenQuery) + 1,
          );
        }
        if (refreshError !== null) {
          void queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
            refetchType: "none",
          });
        }
        if (
          fetchStatus === "fetching" ||
          data.coverage?.sources.some(
            (source) => source.outcome === "unrefreshed",
          ) === true ||
          listChangedDuringMutation(currentData, snapshot) ||
          listQuery !== snapshot.listQuery ||
          mutationCompletionRevision !== snapshot.mutationCompletionRevision
        ) {
          // The cache now has full data even if an initial read was pending,
          // so default invalidation can replace that read. Do not hold mutation
          // settlement (or the row's pending UI) open for another host round trip.
          void queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
          });
        }
      },
      onSettled: () => clearTransportInput?.(),
      onError: (error, variables, ctx) => {
        if (
          isProviderNativeRpcError(error) &&
          error.nativeCode === "server_not_found" &&
          ctx !== undefined &&
          ctx.hostId !== null
        ) {
          void queryClient.invalidateQueries({
            queryKey: providersNativeQueryKeys.mcpList(ctx.hostId, {
              providerId: variables.providerId,
              scope: variables.scope,
              workspaceRoot: variables.workspaceRoot,
              account: variables.account,
            }),
            exact: true,
          });
        }
        if (
          variables.suppressToast === true &&
          isProviderNativeRpcError(error)
        ) {
          return;
        }
        toastFromHostError(error, "Couldn't update MCP server.");
      },
    },
  );
}

/** Give confirmations their own Query observer and pending state. */
export function useProvidersMcpApplyRemedy(): UseMutationResult<
  McpMutateResult,
  HostRpcError,
  McpMutateVariables,
  McpMutateContext
> {
  return useProvidersMcpMutate(null, null);
}
