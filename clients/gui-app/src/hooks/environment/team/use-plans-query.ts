import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readConfigurationPlanUnlinkPreview,
  type ConfigurationPlanUnlinkPreview,
} from "@traycer-clients/shared/environment/configuration-settings";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useEnvironmentCloud,
  useEnvironmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const UNLINK_PREVIEW_OPERATION = "environment.plans.unlinkPreview";

export function useConfigurationPlansQuery(): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "environment.plans.list">,
  HostRpcError
> {
  const source = useConfigurationSource();
  return useEnvironmentCloudQuery({
    method: "environment.plans.list",
    params: {
      environmentId: source.kind === "pool" ? source.environmentId : "",
    },
    cacheKeyIdentity: [],
    mapResponse: (response) => response,
    enabled: source.kind === "pool",
    poll: true,
  });
}
