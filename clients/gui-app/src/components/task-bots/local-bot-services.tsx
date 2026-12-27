import type { ReactNode } from "react";
import { CONNECTOR_PROVIDER_IDS } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { useMoveProgress } from "@/components/settings/move/use-move-progress";
import { triggerProvider } from "@/hooks/bot-triggers/bot-trigger-model";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useMoveHost } from "@/hooks/environment/use-one-plan-move";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";
import type { ChannelService } from "./bot-channels/channel-row";
import { LocalChannelTiles } from "./bot-channels/add-services";
import { ServiceTitle } from "./bot-triggers/bot-trigger-service";
import {
  TriggerChoices,
  TriggerChoice,
} from "./bot-triggers/trigger-service-list";
import { TriggerServiceMark } from "./bot-triggers/trigger-service-mark";

const LOCAL_TRIGGERS = [
  "webhook",
  ...CONNECTOR_PROVIDER_IDS.filter(triggerProvider),
] as const;

function MoveOwner(props: {
  readonly taskId: string;
  readonly ownerId: string | null;
}) {
  const name = useCollaboratorDisplayName(props.taskId, props.ownerId);
  return (
    <p className="text-ui-sm text-muted-foreground">
      {name === null
        ? "Only the computer’s owner can move it to a team."
        : `Only ${name} can move this computer to a team.`}
    </p>
  );
}

export interface LocalBotMove {
  readonly hostId: string;
  readonly taskId: string;
  readonly disabled: boolean;
}

/** The move is a separate decision. Nothing here starts a connection on its return. */
export function LocalBotServices(
  props: LocalBotMove &
    (
      | {
          readonly tab: "channels";
          readonly listed: ReadonlySet<ChannelService>;
        }
      | { readonly tab: "triggers" }
    ),
): ReactNode {
  const { hostId, taskId } = props;
  const owner = useHostOwner(hostId);
  const viewer = useCloudChatViewerId();
  const ownerId = owner?.kind === "user" ? owner.id : null;
  const mayMove = ownerId === viewer;
  const { hostName } = useMoveHost(hostId);
  const progress = useMoveProgress(hostId, hostName, true);
  const environments = useEnvironmentListQuery(mayMove);
  const disabled = props.disabled || !mayMove || progress !== null;
  const move = (purpose: string): void => {
    const hasTeam = environments.data?.environments.some(
      (env) =>
        env.kind === "team" && mayChangeConfiguration(configurationRoleOf(env)),
    );
    openMoveDialog({
      hostId,
      from: "local",
      to: hasTeam === false ? { kind: "personal" } : null,
      purpose,
    });
  };
  return (
    <div className="flex min-w-0 flex-col gap-3 text-ui-sm">
      {progress ??
        (mayMove ? null : <MoveOwner taskId={taskId} ownerId={ownerId} />)}
      {props.tab === "channels" ? (
        <LocalChannelTiles
          listed={props.listed}
          disabled={disabled}
          onPress={(provider) =>
            move(`To add this bot to ${connectorProviderLabel(provider)}`)
          }
        />
      ) : (
        <TriggerChoices>
          {LOCAL_TRIGGERS.map((provider) => {
            const name = connectorProviderLabel(provider);
            return (
              <li key={provider}>
                <TriggerChoice
                  name={name}
                  disabled={disabled}
                  onPress={() =>
                    move(
                      provider === "webhook"
                        ? "To add a webhook to this bot"
                        : `To add a ${name} trigger to this bot`,
                    )
                  }
                >
                  <TriggerServiceMark provider={provider} />
                  <ServiceTitle provider={name} account="" />
                </TriggerChoice>
              </li>
            );
          })}
        </TriggerChoices>
      )}
    </div>
  );
}
