import {
  chatPartReader,
  type ChatPartDestination,
} from "@traycer-clients/shared/host-transport/chat-part-receiver";
import type { ChatPartReader } from "@traycer-clients/shared/host-transport/chat-part-decoder";

export interface ChatPartLease {
  readonly capacity: number;
  readonly reserveDecode: ChatPartDestination["reserveDecode"];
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
  readonly afterCommit: (ack: () => void) => void;
  readonly continuation: (
    epoch: number,
    kind: "skeletonChunk" | "accumulatedChanges",
  ) => void;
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
      (purpose.type !== "snapshot" && purpose.type !== "resnapshot") ||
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
      reserveDecode: lease.reserveDecode,
      commit,
      afterCommit: owner.afterCommit,
      progress: (p) => {
        if (!owner.current()) return;
        if (p.type === "state" && p.continuation)
          owner.continuation(p.continuation.epoch, p.continuation.kind);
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

// Reattach to the existing host transfer. Once a prefix arrives the decoder
// owns repairs. Closing the lease also cancels unadmitted requests.
export class ChatReadRetries {
  private readonly timers = new Map<string, number>();
  watch(id: string, valid: () => boolean, send: () => void): void {
    let attempts = 0;
    const retry = () => {
      this.timers.delete(id);
      if (!valid()) return;
      if (++attempts < 2) this.timers.set(id, window.setTimeout(retry, 30_000));
      send();
    };
    this.done(id);
    this.timers.set(id, window.setTimeout(retry, 30_000));
  }
  done(id: string): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    this.timers.delete(id);
  }
  close(): void {
    for (const timer of this.timers.values()) window.clearTimeout(timer);
    this.timers.clear();
  }
}
