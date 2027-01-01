import { useEffect } from "react";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ChatService,
  ChatServicesOfBot,
} from "@traycer/protocol/environment/connector-chat-services";
import { serviceName } from "@traycer/protocol/environment/custom-connector-form";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useTaskChatServicesQuery } from "@/hooks/bot-connectors/use-task-chat-services-query";
import {
  setBotServiceNeeds,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";
import {
  setPausedServices,
  type PausedServices,
} from "@/stores/task-bots/paused-services-store";

const NONE_PAUSED: PausedServices = new Map();

/**
 * Permission and approval needs stay with the task even when its computer
 * is offline. Only the visible task keeps service pauses up to date.
 */
export function BotServiceNeeds(props: { readonly epicId: string }): null {
  const { epicId } = props;
  const query = useTaskChatServicesQuery(epicId);
  const data = botConnectorRefusal(query.error) === null ? query.data : null;
  useEffect(() => {
    if (data === undefined) return;
    setBotServiceNeeds(epicId, data ? needsOf(epicId, data) : []);
  }, [data, epicId]);
  useEffect(() => {
    setPausedServices(epicId, data ? pausedOf(data) : NONE_PAUSED);
    return () => {
      setPausedServices(epicId, NONE_PAUSED);
    };
  }, [data, epicId]);
  return null;
}

function pausedOf(bots: ReadonlyArray<ChatServicesOfBot>): PausedServices {
  return new Map(
    bots.flatMap(({ botChatId, services }) => {
      const paused = services.find(({ pausedSince }) => pausedSince !== null);
      return paused === undefined
        ? []
        : [[botChatId, serviceName(paused.provider)] as const];
    }),
  );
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
  // Nobody is asked for what the server would refuse them.
  if (service.canEdit === false) return null;
  if (
    service.permissions === "refused" ||
    service.permissions === "needs_request"
  )
    return "permissions";
  if (service.waiting?.turnedDown === true) return "turned_down";
  return (service.approved ?? null) === null ? null : "approved";
}
