import type { AssistantMarkdownImageResolution } from "@/stores/composer/chat-store";
import type { LiveAssistantMessage } from "./chat-session-store";

export interface MessageImages {
  readonly current: readonly AssistantMarkdownImageResolution[];
  readonly beforeSteer?: readonly (readonly AssistantMarkdownImageResolution[])[];
}

// Local to the temporary row. The host replaces it with individual messages.
export const transientMessageImages = Symbol("transientMessageImages");

export function liveMessageImages(
  live: LiveAssistantMessage,
  fallbackOwner: string | null,
): MessageImages {
  const groups = Map.groupBy(
    live.imageResolutions,
    (resolution) => resolution.messageId,
  );
  const forOwner = (id: string | null) =>
    id === null ? [] : (groups.get(id) ?? []);
  let owner = live.imageResolutionOwnerMessageId;
  if (owner === undefined) {
    const [only] = groups.keys();
    owner = fallbackOwner ?? (groups.size === 1 ? only : null);
  }
  return {
    current: forOwner(owner),
    beforeSteer: live.imageOwnersBeforeSteer?.map(forOwner),
  };
}
