import { queryOptions, useQuery } from "@tanstack/react-query";
import { readConfigurationSlackService } from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useCloudReadAllowed } from "@/hooks/environment/use-gitlab-projects";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";

// Under the connector list's key, so whatever reads that list again reads this
// too.
export function slackServiceKey(environmentId: string, viewerId: string) {
  return [...connectorServicesScopeKey(environmentId, viewerId), "slack"];
}

/** What Slack's row says beyond the connectors list. Null while that is nothing. */
export function useSlackServiceQuery(
  environmentId: string | null,
): SlackServiceResponse | null {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  const { data } = useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: slackServiceKey(environmentId ?? "", viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      enabled: source !== null && allowed && environmentId !== null,
      queryFn: () => {
        if (source === null || environmentId === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readConfigurationSlackService(source(), environmentId);
      },
    }),
  );
  return data ?? null;
}
