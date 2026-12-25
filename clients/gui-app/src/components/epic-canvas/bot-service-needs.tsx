import { useEffect } from "react";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ChatService,
  ChatServicesOfBot,
} from "@traycer/protocol/environment/connector-chat-services";
import { useTaskChatServicesQuery } from "@/hooks/bot-connectors/use-task-chat-services-query";
import {
  setBotServiceNeeds,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";

/**
 * Reads which bots of the task on screen a chat service keeps out: removed
 * there, or without the permissions it needs. The server says so, also while
 * a bot's computer is off, so no notification does.
 */
export function BotServiceNeeds(props: { readonly epicId: string }): null {
  const { epicId } = props;
  const { data } = useTaskChatServicesQuery(epicId);
  useEffect(() => {
    setBotServiceNeeds(epicId, data ? needsOf(epicId, data) : []);
  }, [data, epicId]);
  return null;
}

function needsOf(
  epicId: string,
  bots: ReadonlyArray<ChatServicesOfBot>,
): ReadonlyArray<BotServiceNeed> {
  return bots.flatMap(({ botChatId, services }) =>
    services.flatMap((service) => {
      const reason = needOf(service);
      // The lines and their rows go by the service's id in the catalogue.
      const provider =
        connectorCatalogueIdForProvider(service.provider) ?? service.provider;
      return reason === null
        ? []
        : [{ epicId, chatId: botChatId, provider, reason }];
    }),
  );
}

function needOf(service: ChatService): BotServiceNeed["reason"] | null {
  if (service.removed) return "removed";
  return service.permissions === "refused" ||
    service.permissions === "needs_request"
    ? "permissions"
    : null;
}
