import type { TimerHandle } from "./timer-handle";
import {
  CHAT_PART_TRANSFER_LIMIT,
  type ChatPartServerFrame,
  type ChatPartControl,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";

type Fragment = Extract<ChatPartServerFrame["packet"], { type: "fragment" }>;

interface Pending {
  readonly bytes: number;
  readonly objects: number;
  readonly begin: string;
  readonly generation: number;
  high: number;
  contiguous: number;
  timer: TimerHandle;
}

// One admission queue interval and three round trips including repair.
// Only a verified advance of this transfer's prefix renews its own lease.
const REPAIR_MS = 90_000;
const QUEUE_MS = 10_000;

export class ChatPartWindow {
  private readonly pending = new Map<number, Pending>();
  private readonly admission: TimerHandle;
  constructor(
    private readonly credit: number,
    private readonly expired: () => void,
  ) {
    this.admission = setTimeout(expired, QUEUE_MS + REPAIR_MS);
  }

  dispose(): void {
    clearTimeout(this.admission);
    for (const value of this.pending.values()) clearTimeout(value.timer);
    this.pending.clear();
  }

  forget(transfer: number): void {
    const value = this.pending.get(transfer);
    if (value) clearTimeout(value.timer);
    this.pending.delete(transfer);
  }

  accept(generation: number, f: Fragment, identity: string): boolean {
    const held = this.pending.get(f.transfer);
    if (held) {
      if (
        held.generation !== generation ||
        (f.begin && held.begin !== identity)
      )
        return false;
    } else if (!f.begin || this.pending.size >= CHAT_PART_TRANSFER_LIMIT)
      return false;
    const size = held ?? f.begin;
    if (!size) return false;
    const end = f.offset + f.length;
    const remaining = size.bytes - end;
    if (
      f.object >= size.objects ||
      remaining < size.objects - f.object - (f.objectEnd ? 1 : 0) ||
      f.end !== (end === size.bytes) ||
      f.end !== (f.objectEnd && f.object + 1 === size.objects)
    )
      return false;
    if (f.definition) {
      // A split definition commits its entire extent on its first byte.
      // Reserve at least one byte per successor. The last must fit exactly.
      const later = size.objects - f.object - 1;
      const available = size.bytes - f.offset;
      if (
        f.definition.bytes > available - later ||
        (later === 0 && f.definition.bytes !== available)
      )
        return false;
    }
    // Charge holes to the sender too. A suffix ahead of a missing prefix
    // cannot spend the missing prefix's repair capacity.
    let free = this.credit;
    for (const item of this.pending.values())
      free -= item.high - item.contiguous;
    if (end - (held?.high ?? 0) > free) return false;
    if (held) held.high = Math.max(held.high, end);
    else {
      if (f.begin?.purpose.type === "snapshot") clearTimeout(this.admission);
      this.pending.set(f.transfer, {
        bytes: size.bytes,
        objects: size.objects,
        generation,
        begin: identity,
        high: end,
        contiguous: 0,
        timer: setTimeout(this.expired, REPAIR_MS),
      });
    }
    return true;
  }

  // The assembler reports only contiguous, verified bytes. A finished
  // transfer releases admission independently of the reducer's Applied.
  control(control: ChatPartControl): boolean {
    if (control.type === "cancelAck" || control.type === "finished") {
      this.forget(control.transfer);
      return true;
    }
    if (control.type !== "receipt") return true;
    const held = this.pending.get(control.transfer);
    if (
      !held ||
      held.generation !== control.generation ||
      control.credit > this.credit ||
      control.contiguous > held.high ||
      control.contiguous < held.contiguous
    )
      return false;
    if (control.contiguous > held.contiguous) {
      held.contiguous = control.contiguous;
      clearTimeout(held.timer);
      held.timer = setTimeout(this.expired, REPAIR_MS);
    }
    return true;
  }
}
