import { useQueryClient } from "@tanstack/react-query";
import type { ConnectorApproval } from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { environmentMutationKeys } from "@/lib/query-keys";

export const RENEW_APPROVAL_FAILED = "Couldn't make a new link. Try again.";

/** A new link for the admin a connector waits for. The one before it ends. */
export function useRenewConnectorApproval(
  request: {
    readonly renew: (
      cloud: EnvironmentCloud,
      environmentId: string,
    ) => Promise<ConnectorApproval>;
  },
  environmentId: string | null,
) {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    ConnectorApproval,
    Error,
    void,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.connectorServiceWrite(),
    mutationFn: (_, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        RENEW_APPROVAL_FAILED,
        (cloud) => {
          if (cloud === null || environmentId === null)
            throw new EnvironmentCloudError(
              "no_response",
              RENEW_APPROVAL_FAILED,
            );
          return request.renew(cloud, environmentId);
        },
      ),
    onSettled: () => {
      if (environmentId === null) return;
      // Not awaited: the message is copied as soon as the link is here.
      void queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      });
    },
  });
}
