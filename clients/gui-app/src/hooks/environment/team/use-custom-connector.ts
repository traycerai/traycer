import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  checkCustomConnector,
  readCustomConnectorSignIn,
  saveCustomConnector,
  type CustomConnectorSave,
  type McpServerEnableOutcome,
} from "@traycer-clients/shared/environment/configuration-custom-connectors";
import type { McpServerWriteResult } from "@traycer-clients/shared/environment/configuration-settings";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  CustomConnectorCheckAnswer,
  CustomConnectorCheckBody,
  CustomConnectorSignInAnswer,
} from "@traycer/protocol/environment/custom-connector-requests";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloudOwnRead,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  MCP_SERVER_READS,
  SAVE_FAILED,
  SAVE_METHOD,
  refreshGuardedServices,
  spentRenderedSnapshot,
  useServicesViewerId,
  type GuardedConnectorFence,
} from "./use-mcp-servers";

/** How a saved connector signs in, for its edit form: names, never a value. */
export function useCustomConnectorSignIn(
  serverId: string | null,
): UseQueryResult<CustomConnectorSignInAnswer, HostRpcError> {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : "";
  return useEnvironmentCloudOwnRead({
    method: "environment.configuration.mcpServers.list",
    params: { environmentId },
    cacheKeyIdentity: ["sign-in", serverId],
    enabled: serverId !== null && source.kind === "pool",
    staleTime: 0,
    read: (cloud) =>
      readCustomConnectorSignIn(cloud, environmentId, serverId ?? ""),
  });
}

/**
 * Asks how an address signs in, or tries a key on it. `readBody` hands the
 * body over once, when it is sent: an address can hold a key, so neither is
 * ever the mutation's variables.
 */
export function useCustomConnectorCheck(
  readBody: () => CustomConnectorCheckBody,
): UseMutationResult<
  CustomConnectorCheckAnswer,
  HostRpcError,
  { readonly environmentId: string }
> {
  const press = useCloudSavePress();
  return usePressCapturedMutation<
    CustomConnectorCheckAnswer,
    HostRpcError,
    { readonly environmentId: string },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersCheck(),
    mutationFn: ({ environmentId }, { cloud }) =>
      withHostQueryErrorBoundary(SAVE_METHOD, async () => {
        cloudVerdictPreflight(SAVE_METHOD)();
        const body = readBody();
        if (cloud === null) throw hostClientUnavailableError(SAVE_METHOD);
        try {
          return await checkCustomConnector(cloud, environmentId, body);
        } catch (error) {
          throw environmentCloudHostError(SAVE_METHOD, error);
        }
      }),
  });
}

export type CustomConnectorSubmission = Pick<
  CustomConnectorSave,
  "seen" | "definition" | "credential" | "awaitsSignIn" | "switchOn"
>;

/** Never its address, its key or its headers. */
export interface CustomConnectorSaveRequest {
  readonly environmentId: string;
  readonly serverId: string | null;
  readonly fence: GuardedConnectorFence | null;
}

export type CustomConnectorSaveAnswer = McpServerWriteResult & {
  readonly switchedOn: McpServerEnableOutcome;
};

const FORBIDDEN: CustomConnectorSaveAnswer = {
  outcome: "forbidden",
  reason: null,
  server: null,
  switchedOn: null,
};

/**
 * Saves the custom connector form. `readSubmission` hands over what it sends
 * once, and `mayWrite` is asked again right before the send. The form shows
 * how it ended, so nothing here does.
 */
export function useCustomConnectorSave(
  readSubmission: () => CustomConnectorSubmission,
  mayWrite: () => boolean,
): UseMutationResult<
  CustomConnectorSaveAnswer,
  HostRpcError,
  CustomConnectorSaveRequest
> {
  const queries = useQueryClient();
  const viewerId = useServicesViewerId();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  return usePressCapturedMutation<
    CustomConnectorSaveAnswer,
    HostRpcError,
    CustomConnectorSaveRequest,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersPut(),
    mutationFn: ({ environmentId, serverId, fence }, pressed) =>
      onPressedSignIn(pressed, SAVE_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SAVE_METHOD, async () => {
          cloudVerdictPreflight(SAVE_METHOD)();
          const submission = readSubmission();
          if (!mayWrite()) return FORBIDDEN;
          if (cloud === null) throw hostClientUnavailableError(SAVE_METHOD);
          try {
            const saved = await saveCustomConnector(cloud, {
              ...submission,
              environmentId,
              serverId,
              fence: fence?.stamp ?? null,
            });
            await handOver(environmentId);
            return saved;
          } catch (error) {
            if (
              error instanceof EnvironmentCloudError &&
              error.kind === "forbidden"
            )
              return FORBIDDEN;
            throw environmentCloudHostError(SAVE_METHOD, error);
          }
        }),
      ),
    onSettled: async (result, error, { environmentId, fence }) => {
      invalidateConfigurationReads(queries, environmentId, MCP_SERVER_READS);
      await refreshGuardedServices({
        queries,
        environmentId,
        viewerId: viewerId.current,
        fence,
        spent: spentRenderedSnapshot(
          result !== undefined && result.outcome !== "saved",
          error,
        ),
      });
    },
  });
}
