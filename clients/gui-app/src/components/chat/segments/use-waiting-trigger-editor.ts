import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useMayChangeTeamConfiguration } from "@/hooks/environment/use-may-change-team-configuration";

// On a team host the owned bot is keyed by the environment. Direct task
// access alone says nothing about this person's role in that environment.
export function useWaitingTriggerEditor(
  bot: ConnectorBotKey | null,
  canEdit: boolean,
): boolean {
  const viewer = useCloudChatViewerId();
  const owner = canEdit && viewer !== "" ? bot?.botOwnerKey : undefined;
  const personal = owner === viewer;
  const teamEditor = useMayChangeTeamConfiguration(
    !personal && owner ? owner : null,
  );
  return personal || teamEditor;
}
