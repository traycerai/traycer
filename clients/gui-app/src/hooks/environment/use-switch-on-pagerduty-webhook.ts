import { useQueryClient } from "@tanstack/react-query";
import {
  ConnectorRevisionConflictError,
  switchOnPagerDutyWebhook,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  onPressedSignIn,
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";

const SWITCH_ON_FAILED = "Couldn't switch the webhook on. Try again.";

/** What the screen says when Switch on fails. */
export function switchOnFailedLine(error: Error): string {
  return error instanceof ConnectorRevisionConflictError
    ? connectRefusalLine("revision_conflict")
    : SWITCH_ON_FAILED;
}

interface SwitchedOnWebhook {
  readonly environmentId: string;
  /** The connection as the screen showed it. A replaced one is refused. */
  readonly install: NonNullable<ConnectorServiceActionSnapshot["install"]>;
}

/** Has PagerDuty send its events again after its webhook was switched off or deleted. */
export function useSwitchOnPagerDutyWebhook() {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    void,
    Error,
    SwitchedOnWebhook,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: ({ environmentId, install }, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        SWITCH_ON_FAILED,
        (cloud) => {
          if (cloud === null)
            throw new EnvironmentCloudError("no_response", SWITCH_ON_FAILED);
          return switchOnPagerDutyWebhook(cloud, environmentId, install);
        },
      ),
    onSuccess: () => invalidateBotConnectorSettings(queries),
    // Awaited, and after a failure too: a lost answer may still have switched it on.
    onSettled: (_result, _error, { environmentId }) =>
      queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      }),
  });
}
