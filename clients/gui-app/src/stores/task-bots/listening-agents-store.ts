import type { ChatServicesOfBot } from "@traycer/protocol/environment/connector-chat-services";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

/** A place whose messages a bot gave to one of its workers or threads. */
export interface GivenPlace {
  readonly provider: string;
  readonly receiverChatId: string;
  readonly place: ConnectorPlaceRow;
}

/**
 * What each bot gave away in each service; a bot and service with nothing
 * given are absent. An open task reads it from the server (`BotPlaces`), and
 * one put in the background keeps what it read last.
 */
export const useListeningAgentsStore = create<{
  readonly given: ReadonlyMap<string, ReadonlyArray<GivenPlace>>;
}>(() => ({ given: new Map() }));

/** A failed service read leaves its last known assignments in place. */
export function pruneGivenPlaces(
  taskId: string,
  bots: readonly ChatServicesOfBot[],
): void {
  const prefix = `${taskId}/`;
  const keep = new Set<string>();
  for (const { botChatId, services, failed } of bots) {
    for (const { provider } of services)
      keep.add(`${prefix}${botChatId}/${provider}`);
    for (const provider of failed ?? [])
      keep.add(`${prefix}${botChatId}/${provider}`);
  }
  useListeningAgentsStore.setState((state) => {
    const given = new Map(state.given);
    for (const key of given.keys()) {
      if (key.startsWith(prefix) && !keep.has(key)) given.delete(key);
    }
    return given.size === state.given.size ? state : { given };
  });
}

export function setGivenPlaces(
  taskId: string,
  botChatId: string,
  provider: string,
  places: ReadonlyArray<GivenPlace>,
): void {
  const key = `${taskId}/${botChatId}/${provider}`;
  useListeningAgentsStore.setState((state) => {
    if (places.length === 0 && !state.given.has(key)) return state;
    const given = new Map(state.given);
    if (places.length === 0) given.delete(key);
    else given.set(key, places);
    return { given };
  });
}

/** What these workers and threads hear for their bots. */
export function useGivenPlaces(
  chatIds: ReadonlyArray<string>,
): ReadonlyArray<GivenPlace> {
  return useListeningAgentsStore(
    useShallow((state) =>
      [...state.given.values()]
        .flat()
        .filter(({ receiverChatId }) => chatIds.includes(receiverChatId)),
    ),
  );
}

/** The service a worker or thread hears for its bot; `null` for none. */
export function useListensIn(chatId: string): string | null {
  return useListeningAgentsStore((state) => {
    for (const places of state.given.values()) {
      const place = places.find((entry) => entry.receiverChatId === chatId);
      if (place !== undefined) return place.provider;
    }
    return null;
  });
}
