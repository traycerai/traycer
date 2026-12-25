import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";

/** Where a post went, as its line names it: the service, for a place it gave no name. */
export function postPlaceName({ place, provider }: ConnectorPostStamp): string {
  return place.name.length === 0
    ? connectorProviderLabel(provider)
    : place.name;
}

/** Why a post did not go out, as its line says it. */
export function postFailureText(
  post: ConnectorPostStamp,
  botName: string,
): string {
  const service = connectorProviderLabel(post.provider);
  const { name } = post.place;
  switch (post.cause) {
    case "not_in_place":
      return `Not in ${name || "that channel"}. Add ${botName} there in ${service}.`;
    case "place_archived":
      return `${name || "That channel"} is archived`;
    case "refused":
      return post.reason ?? `${service} refused it`;
    case "no_answer":
    case null:
      return `${service} didn’t answer`;
  }
}

/** Whether sending the same post again can help. */
export function canRetryPost(post: ConnectorPostStamp): boolean {
  return post.cause === "no_answer" || post.cause === "not_in_place";
}
