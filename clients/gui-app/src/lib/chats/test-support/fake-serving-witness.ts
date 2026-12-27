import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";

/** A witness that says whatever it was last told, of any chat asked about. */
export class FakeServingWitness implements RetainingChatServingWitness {
  private serving: ChatServing | null = null;
  private readonly listeners = new Set<() => void>();

  set(serving: ChatServing | null): void {
    this.serving = serving;
    for (const listener of this.listeners) listener();
  }

  servingFor(_chat: ChatServingKey): ChatServing | null {
    return this.serving;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  retain(_chat: ChatServingKey): () => void {
    return () => undefined;
  }

  reopen(_chat: ChatServingKey): void {}
}
