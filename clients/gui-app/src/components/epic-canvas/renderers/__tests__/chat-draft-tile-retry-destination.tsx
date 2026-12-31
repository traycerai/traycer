import { useFollowedChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { EPIC, HOST } from "./chat-draft-tile-test-support";

function FollowRetry({ chatId }: { readonly chatId: string }) {
  useFollowedChatSessionHandle(EPIC, chatId, HOST);
  return null;
}

export function RetryDestination() {
  const destination = useChatDrafts(
    (rows) =>
      Array.from(rows.values()).find((draft) => draft.destination)?.destination,
  );
  return destination ? <FollowRetry chatId={destination} /> : null;
}
