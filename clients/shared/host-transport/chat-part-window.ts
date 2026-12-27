import type { TimerHandle } from "./timer-handle";
import {
  CHAT_PART_TRANSFER_LIMIT,
  type ChatPartServerFrame,
  type ChatPartControl,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";

type Fragment = Extract<ChatPartServerFrame["packet"], { type: "fragment" }>;

interface Pending {
  readonly bytes: number;
  readonly read: boolean;
  readonly requestId: string | null;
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
  // Transfer ids after bootstrap are consecutive in allocation order. A
  // paused transfer may leave a gap while many newer transfers finish.
  private readonly spans: { start: number; end: number }[] = [];
  private bootstrap: number | null = null;
  private readonly completedBegins = new Map<number, string>();
  matchesBegin(transfer: number, identity: string): boolean {
    return this.completedBegins.get(transfer) === identity;
  }
  private readonly outcomes = new Map<
    number,
    "finished" | "cancel" | "cancelAck"
  >();
  terminal(
    transfer: number,
  ): "finished" | "cancel" | "cancelAck" | "forgotten" | null {
    if (!this.spans.some((s) => s.start <= transfer && transfer <= s.end))
      return null;
    return transfer === this.bootstrap
      ? "finished"
      : (this.outcomes.get(transfer) ?? "forgotten");
  }

  private readonly readOwners = new Map<
    number,
    { generation: number; requestId: string }
  >();
  fenceRead(generation: number, transfer: number, requestId: string) {
    const prior = this.terminal(transfer);
    const owner = this.readOwners.get(transfer);
    if (
      owner &&
      (owner.generation !== generation || owner.requestId !== requestId)
    )
      return null;
    if (prior === "finished") return owner ? "installed" : null;
    if (prior === "forgotten") return "unknown";
    const active = this.pending.get(transfer);
    if (
      active &&
      (active.generation !== generation || active.requestId !== requestId)
    )
      return null;
    if (!prior && !active)
      this.readOwners.set(transfer, { generation, requestId });
    if (!this.complete(transfer, "cancelAck")) return null;
    return "absent";
  }
  private complete(
    transfer: number,
    outcome: "finished" | "cancel" | "cancelAck",
  ): boolean {
    const prior = this.terminal(transfer);
    if (prior) {
      if (outcome === "cancelAck" && prior === "cancel")
        this.outcomes.set(transfer, outcome);
      return outcome === "cancelAck" || prior === outcome;
    }
    if (transfer !== this.bootstrap) {
      this.outcomes.set(transfer, outcome);
      const current = this.pending.get(transfer);
      if (current?.requestId)
        this.readOwners.set(transfer, {
          generation: current.generation,
          requestId: current.requestId,
        });
      const identity = current?.begin;
      if (identity) this.completedBegins.set(transfer, identity);
      if (this.outcomes.size > 64) {
        const oldest = this.outcomes.keys().next();
        if (!oldest.done) {
          this.outcomes.delete(oldest.value);
          this.completedBegins.delete(oldest.value);
          this.readOwners.delete(oldest.value);
        }
      }
    }
    this.forget(transfer);
    const left = this.spans.find((s) => s.end === transfer - 1);
    const right = this.spans.find((s) => s.start === transfer + 1);
    if (left && right) {
      left.end = right.end;
      this.spans.splice(this.spans.indexOf(right), 1);
    } else if (left) left.end = transfer;
    else if (right) right.start = transfer;
    else if (this.spans.length <= CHAT_PART_TRANSFER_LIMIT)
      this.spans.push({ start: transfer, end: transfer });
    else {
      // Too many unexplained holes to retain a bounded replay fence.
      this.expired();
      return false;
    }
    return true;
  }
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
    if (this.terminal(f.transfer)) return false;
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
    const read =
      held?.read ?? (f.begin !== null && "requestId" in f.begin.purpose);
    const perRead = Math.min(600000, Math.floor(this.credit / 3));
    if (
      this.credit >= 3 * 600000 &&
      read &&
      end - (held?.contiguous ?? 0) > perRead
    )
      return false;
    let free = this.credit;
    for (const item of this.pending.values())
      free -= item.high - item.contiguous;
    if (end - (held?.high ?? 0) > free) return false;
    if (held) held.high = Math.max(held.high, end);
    else {
      if (f.begin?.purpose.type === "snapshot") {
        this.bootstrap = f.transfer;
        clearTimeout(this.admission);
      }
      this.pending.set(f.transfer, {
        read,
        requestId:
          f.begin && "requestId" in f.begin.purpose
            ? f.begin.purpose.requestId
            : null,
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
    // Local cancellation relinquishes the transfer immediately. Delayed
    // data or the peer's cancellation is answered from the replay fence.
    if (
      control.type === "cancel" ||
      control.type === "cancelAck" ||
      control.type === "finished"
    ) {
      return this.complete(control.transfer, control.type);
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
      // At seal a predecessor may still be in flight. Keep this slot charged,
      // but let the predecessor or the missing-sequence watchdog own recovery.
      if (held.contiguous < held.bytes)
        held.timer = setTimeout(this.expired, REPAIR_MS);
    }
    return true;
  }
}
