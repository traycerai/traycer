import {
  chatPartReader,
  type ChatPartDestination,
} from "@traycer-clients/shared/host-transport/chat-part-receiver";
import type { ChatPartReader } from "@traycer-clients/shared/host-transport/chat-part-decoder";

export interface ChatPartLease {
  readonly capacity: number;
  readonly close: () => void;
}
interface Owner {
  readonly epicId: string;
  readonly chatId: string;
  readonly current: () => boolean;
  readonly restart: () => void;
  readonly reserve: () => ChatPartLease | null;
  readonly accepted: () => number;
  readonly opened: (lease: ChatPartLease) => void;
  readonly closed: (lease: ChatPartLease) => void;
  readonly progress: (requestId: string) => void;
  readonly continuation: (epoch: number) => void;
}

// Keep the store's normal write marks, request retirement and planning.
// Physical continuations are never independent rows on this boundary.
function admit(owner: Owner): ChatPartDestination["commit"] {
  return (frame, purpose, apply) => {
    if (!owner.current()) return false;
    const before = owner.accepted();
    apply();
    if (!owner.current()) return false;
    return (
      purpose.type !== "snapshot" ||
      (frame.kind === "snapshot" && owner.accepted() !== before)
    );
  };
}
export function bindChatPartDelivery(owner: Owner): ChatPartReader {
  const commit = admit(owner);
  return chatPartReader(() => {
    const lease = owner.reserve();
    if (!lease) return null;
    owner.opened(lease);
    return {
      epicId: owner.epicId,
      chatId: owner.chatId,
      capacity: lease.capacity,
      commit,
      progress: (p) => {
        if (!owner.current()) return;
        if (p.type === "state" && p.continuation)
          owner.continuation(p.continuation.epoch);
        if (p.type === "range" || p.type === "repair")
          owner.progress(p.requestId);
      },
      close: () => {
        owner.closed(lease);
        lease.close();
      },
    };
  }, owner.restart);
}
