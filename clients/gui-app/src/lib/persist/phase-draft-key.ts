import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
} from "@traycer-clients/shared/chat-draft-address";
import {
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";

// Only the chat segment changes. Preserve a stamped owner and an encoded
// interview block, and derive any missing composer ID from the original chat.
export function movedDraftKey(key: string, interview: boolean) {
  const stamp = parseStampedDraftKey(key);
  const raw = stamp?.key ?? key;
  const end = interview ? raw.lastIndexOf(":") : raw.length;
  const address = chatDraftAddressFromKey(raw.slice(0, end));
  if (!address) return null;
  const chatId = cloudChatIdOf(address.chatId);
  if (chatId === address.chatId) return null;
  const next = chatDraftKey({ ...address, chatId }) + raw.slice(end);
  return {
    target: stamp ? stampDraftKey(stamp.owner, next) : next,
    original: address.chatId,
  };
}
