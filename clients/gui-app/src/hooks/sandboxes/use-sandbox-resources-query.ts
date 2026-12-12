import { useSyncExternalStore } from "react";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostSandboxResourcesRequest } from "@traycer/protocol/host/usage-analytics/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

export function useSandboxResourcesQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly params: HostSandboxResourcesRequest;
  readonly enabled: boolean;
  readonly rolling: boolean;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const visible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  return useHostQuery<HostRpcRegistry, "host.usage.sandboxResources">({
    client: input.client,
    method: "host.usage.sandboxResources",
    params: input.params,
    cacheKeyIdentity: [viewerId],
    preflight: cloudVerdictPreflight("host.usage.sandboxResources"),
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: {
      enabled: input.enabled && authorized && visible,
      poll: !input.rolling,
      staleTime: 300_000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchIntervalInBackground: false,
      retry: false,
    },
  });
}
