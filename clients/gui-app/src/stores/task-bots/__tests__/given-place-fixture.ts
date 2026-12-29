import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { GivenPlace } from "@/stores/task-bots/listening-agents-store";

/** A Slack channel a bot gave to `receiverChatId`. */
export function givenPlace(
  receiverChatId: string,
  place: Pick<ConnectorPlaceRow, "name" | "level" | "posts">,
): GivenPlace {
  return {
    provider: "slack",
    receiverChatId,
    place: {
      place: place.name,
      thread: null,
      kind: "public",
      inPlace: null,
      receiverChatId,
      setBy: null,
      updatedAt: null,
      ...place,
    },
  };
}
