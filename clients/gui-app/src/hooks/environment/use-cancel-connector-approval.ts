import { useQueryClient } from "@tanstack/react-query";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  onPressedSignIn,
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { environmentMutationKeys } from "@/lib/query-keys";

export const CANCEL_APPROVAL_FAILED = "Couldn't cancel. Try again.";

interface CancelledApproval {
  readonly environmentId: string;
  readonly catalogueId: string;
  readonly cancel: (
    cloud: EnvironmentCloud,
    environmentId: string,
  ) => Promise<void>;
}

/**
 * Withdraws the request to a service's own admin, and nothing else: tools that
 * are signed in, and a connection that still works, stay.
 */
export function useCancelConnectorApproval() {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    void,
    Error,
    CancelledApproval,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.connectorServiceWrite(),
    mutationFn: ({ cancel, environmentId }, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        CANCEL_APPROVAL_FAILED,
        (cloud) => {
          if (cloud === null)
            throw new EnvironmentCloudError(
              "no_response",
              CANCEL_APPROVAL_FAILED,
            );
          return cancel(cloud, environmentId);
        },
      ),
    onSuccess: () => invalidateBotConnectorSettings(queries),
    // Awaited: the row is held until the list says what is left of it.
    onSettled: (_result, _error, { environmentId }) =>
      queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      }),
  });
}
