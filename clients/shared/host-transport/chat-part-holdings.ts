import {
  CHAT_PART_SLOTS,
  type ChatPartDefinition,
  type ChatPartHandle,
  type ChatPartControl,
  type ChatPartServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import { sameDefinition, type PartValue } from "./chat-part-assembly";

type Retired = Extract<ChatPartServerFrame["packet"], { type: "retired" }>;
interface Resident {
  readonly value: PartValue;
  retiring: boolean;
  fence: Retired | null;
}

// A slot is reusable only after both the reducer and the last independent
// range have released the old incarnation. Its tombstone is one number.
export class ChatPartHoldings {
  private readonly slots = new Map<number, Resident>();
  private readonly retired = new Map<number, number>();
  private used = 0;
  constructor(
    private readonly limit: number,
    private readonly send: (control: ChatPartControl) => void,
  ) {}
  get bytes(): number {
    return this.used;
  }
  lookup(def: ChatPartDefinition): PartValue | null {
    const entry = this.slots.get(def.handle.slot);
    return entry && sameDefinition(entry.value.definition, def)
      ? entry.value
      : null;
  }
  // Preflight while the reducer can still be skipped. Publishing the
  // checked additions is synchronous and has no failure path.
  prepare(values: readonly PartValue[]): () => void {
    const additions = new Map<number, PartValue>();
    let total = this.used;
    for (const value of values) {
      const { slot, incarnation } = value.definition.handle;
      const existing = this.slots.get(slot)?.value ?? additions.get(slot);
      if (existing) {
        if (!sameDefinition(existing.definition, value.definition))
          throw new Error("Chat slot is still pinned");
        continue;
      }
      if (
        slot > CHAT_PART_SLOTS ||
        incarnation <= (this.retired.get(slot) ?? 0)
      )
        throw new Error("Retired chat slot");
      additions.set(slot, value);
      total += value.bytes.length;
    }
    if (total > this.limit)
      throw new Error("Chat holdings exceeded reservation");
    return () => {
      for (const [slot, value] of additions) {
        this.used += value.bytes.length;
        this.slots.set(slot, { value, retiring: false, fence: null });
      }
    };
  }
  trim(generation: number, target: number): void {
    let after = this.used;
    let slots = this.slots.size;
    for (const { value, retiring } of this.slots.values())
      if (retiring) {
        after -= value.bytes.length;
        slots--;
      }
    for (const entry of this.slots.values()) {
      if (after <= target && slots <= CHAT_PART_SLOTS / 2) break;
      if (entry.retiring) continue;
      slots--;
      entry.retiring = true;
      after -= entry.value.bytes.length;
      this.send({
        type: "release",
        generation,
        handle: entry.value.definition.handle,
      });
    }
  }
  get owesRelease(): boolean {
    for (const entry of this.slots.values())
      if (entry.retiring && !entry.fence) return true;
    return false;
  }
  retry(generation: number): void {
    for (const entry of this.slots.values()) {
      if (entry.retiring && !entry.fence)
        this.send({
          type: "release",
          generation,
          handle: entry.value.definition.handle,
        });
    }
  }
  fence(generation: number, packet: Retired): void {
    const { slot, incarnation } = packet.handle;
    if (incarnation <= (this.retired.get(slot) ?? 0)) {
      this.release(generation, packet.handle, packet.lastUse);
      return;
    }
    const entry = this.slots.get(slot);
    if (!entry || entry.value.definition.handle.incarnation !== incarnation)
      return;
    if (entry.fence && JSON.stringify(entry.fence) !== JSON.stringify(packet))
      throw new Error("Changed chat release barrier");
    entry.fence = packet;
    entry.retiring = true;
  }
  advance(
    generation: number,
    applied: number | null,
    terminal: (transfer: number) => boolean,
  ): void {
    if (applied === null) return;
    for (const [slot, entry] of this.slots) {
      const fence = entry.fence;
      if (!fence || fence.lastUse > applied || !fence.pending.every(terminal))
        continue;
      this.slots.delete(slot);
      this.used -= entry.value.bytes.length;
      this.retired.set(slot, fence.handle.incarnation);
      this.release(generation, fence.handle, fence.lastUse);
    }
  }
  private release(
    generation: number,
    handle: ChatPartHandle,
    lastUse: number,
  ): void {
    this.send({ type: "released", generation, handle, lastUse });
  }
  dispose(): void {
    this.slots.clear();
    this.retired.clear();
    this.used = 0;
  }
}
