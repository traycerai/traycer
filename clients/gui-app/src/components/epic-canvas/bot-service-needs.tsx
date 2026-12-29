import { useEffect } from "react";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ChatService,
  ChatServicesOfBot,
} from "@traycer/protocol/environment/connector-chat-services";
import { serviceName } from "@traycer/protocol/environment/custom-connector-form";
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
 * Reads which bots of the task on screen a chat service keeps out until a
 * person goes on: removed there, without the permissions it needs, or approved
 * or turned down by an administrator. The server says so, also while a bot's
 * computer is off, so no notification does. The same answer says whose
 * messages a service holds back, which is forgotten once the task leaves the
 * screen: nothing would read there that the pause has ended.
 */
export function BotServiceNeeds(props: { readonly epicId: string }): null {
  const { epicId } = props;
  const { data } = useTaskChatServicesQuery(epicId);
  useEffect(() => {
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
  if (service.removed) return "removed";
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
