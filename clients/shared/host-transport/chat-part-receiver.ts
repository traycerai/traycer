import {
  CHAT_PART_FRAME_BYTES,
  CHAT_PART_MAX_CREDIT,
  CHAT_PART_TRANSFER_LIMIT,
  type ChatPartControl,
  type ChatPartFragment,
  type ChatPartPurpose,
  type ChatPartServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import type { OpenChatSubscribeWindowedServerFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { framedSize } from "./chat-part-decoder";
import {
  validateEffect,
  ChatPartAssembly,
  type SealedChatFrame,
} from "./chat-part-assembly";
import { ChatPartHoldings } from "./chat-part-holdings";
import type {
  ChatPartReader,
  ChatPartReservation,
  DeliverChatFrame,
} from "./chat-part-decoder";
import type { TimerHandle } from "./timer-handle";

export interface ChatPartDestination {
  readonly epicId: string;
  readonly chatId: string;
  readonly capacity: number;
  // Separate from encoded holdings. The grant must cover temporary parse
  // and schema copies for the full projected size, including held pieces.
  readonly reserveDecode: (projectedBytes: number) => (() => void) | null;
  readonly afterCommit?: (ack: () => void) => void;
  readonly lane?: (id: string) => boolean | undefined;
  readonly obsolete?: (requestId: string) => boolean;
  readonly cancelled?: (requestId: string) => void;
  readonly outcome?: (requestId: string, reason: "moved" | "refused") => void;
  readonly bind?: (
    requestId: string,
    transfer: number,
    cancel: () => void,
  ) => boolean;
  readonly progress?: (purpose: ChatPartPurpose) => void;
  // Returning true acknowledges the store transaction, not just byte receipt.
  readonly commit: (
    frame: OpenChatSubscribeWindowedServerFrame,
    purpose: ChatPartPurpose,
    apply: () => void,
  ) => boolean;
  readonly close: () => void;
}
interface Transfer {
  readonly assembly: ChatPartAssembly;
  sealed: SealedChatFrame | null;
}
type Send = (control: ChatPartControl) => void;
const LANE = 6 * 1024 * 1024;
const SETTLEMENT = 65536 + 1024;
const ORDERED = LANE - SETTLEMENT;
const POOL = 12 * 1024 * 1024;
const PROBE_MS = 30000;

// reserve() is called anew on every actual subscription, never on continued.
export function chatPartReader(
  reserve: () => ChatPartDestination | null,
  restart: () => void,
): ChatPartReader {
  return {
    restart,
    reserve: (attempt, send, terminal, deliver, fail) => {
      const store = reserve();
      if (!store) return null;
      return new ChatPartReceiver(
        attempt,
        store,
        send,
        terminal,
        fail,
        deliver,
      );
    },
  };
}

// Include the manifest in both bounds. An explicit install bound can be
// larger than the actual definitions, so verify the projection again when
// the descriptor arrives, before allocating any of those definitions.
function extentOf(begin: NonNullable<ChatPartFragment["begin"]>) {
  const expanded =
    (begin.projectedBytes ?? begin.bytes) +
    begin.bytes -
    (begin.installBytes ?? begin.bytes);
  return Math.max(begin.bytes, expanded) + (begin.framingBytes ?? 65536);
}
function smallWitness(bytes: Uint8Array, settlement: boolean) {
  return (settlement ? "settlement/" : "effect/") + bytesToHex(sha256(bytes));
}
class ChatPartReceiver implements ChatPartReservation {
  readonly maxFrameBytes = CHAT_PART_FRAME_BYTES;
  readonly credit = CHAT_PART_MAX_CREDIT;
  private readonly transfers = new Map<number, Transfer>();
  private readonly holdings: ChatPartHoldings;
  private bootstrap: number | null = null;
  private generation: number | null = null;
  private committed: number | null = null;
  private staged: number | null = null;
  private openingDone = false;
  private dead = false;
  private draining = false;
  private timer: TimerHandle | null = null;
  private missing: { next: number; timer: TimerHandle } | null = null;
  private issued = 0;
  private readonly small = new Map<
    number,
    { bytes: Uint8Array; size: number; settlement: boolean }
  >();
  private readonly seen = new Map<number, string>();
  private heldSmall = 0;
  private poolLimit: number;
  constructor(
    private readonly attempt: number,
    private readonly destination: ChatPartDestination,
    private readonly send: Send,
    private readonly terminal: (id: number) => boolean,
    private readonly restart: () => void,
    private readonly deliver: DeliverChatFrame,
  ) {
    this.poolLimit = Math.min(POOL, destination.capacity);
    this.holdings = new ChatPartHoldings(this.poolLimit, send);
  }
  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.missing) clearTimeout(this.missing.timer);
    this.transfers.clear();
    this.small.clear();
    this.seen.clear();
    this.holdings.dispose();
    this.destination.close();
  }
  withdraw(): void {
    for (const [id, t] of this.transfers)
      if (t.assembly.begin.purpose.type === "opening")
        this.transfers.delete(id);
  }
  receive(frame: ChatPartServerFrame, bytes: Uint8Array | null): void {
    if (this.dead || frame.attempt !== this.attempt) return;
    try {
      this.route(frame, bytes);
    } catch {
      this.dispose();
      this.restart();
    }
  }
  private route(frame: ChatPartServerFrame, bytes: Uint8Array | null): void {
    const { generation, packet } = frame;
    if (this.generation !== null && generation !== this.generation) return;
    switch (packet.type) {
      case "effect":
        if (bytes)
          this.receiveEffect(
            generation,
            packet.through,
            bytes,
            framedSize(frame, bytes),
            packet.settlement === true,
          );
        break;
      case "fragment":
        if (bytes) this.fragment(generation, packet, bytes);
        break;
      case "capacityExceeded":
        if (packet.bootstrap === this.bootstrap)
          throw new Error("Chat transfer exceeded grant");
        return;
      case "probe":
        if (packet.bootstrap === this.bootstrap) {
          this.issued = Math.max(this.issued, packet.through);
          this.acknowledge(generation);
        }
        break;
      case "retired":
        this.holdings.fence(generation, packet);
        break;
      case "rangeOutcome":
        this.destination.outcome?.(packet.requestId, packet.reason);
        if (!this.dead) this.retireObsolete(generation);
        break;
      case "cancelled": {
        const pending = this.transfers.get(packet.transfer);
        const kind = pending?.assembly.begin.purpose.type;
        if (kind === "state" || kind === "snapshot" || kind === "resnapshot")
          throw new Error("Missing chat state");
        this.transfers.delete(packet.transfer);
        this.send({ type: "cancelAck", generation, transfer: packet.transfer });
        const purpose = pending?.assembly.begin.purpose;
        if (!this.dead && purpose && "requestId" in purpose)
          this.destination.cancelled?.(purpose.requestId);
        break;
      }
    }
    if (this.dead) return;
    this.holdings.advance(generation, this.committed, this.terminal);
    this.checkGap();
    this.probe();
  }
  private checkGap(): void {
    if (this.staged === null) return;
    const next = this.staged + 1;
    const missing =
      next <= this.issued &&
      !Array.from(this.transfers.values()).some((t) => {
        const p = t.assembly.begin.purpose;
        return "through" in p && p.through === next;
      });
    if (missing && this.missing?.next === next) return;
    if (this.missing) clearTimeout(this.missing.timer);
    this.missing = missing
      ? { next, timer: setTimeout(this.restart, 100_000) }
      : null;
    if (missing && this.generation !== null && this.bootstrap !== null)
      this.send({
        type: "repeatState",
        generation: this.generation,
        bootstrap: this.bootstrap,
        next,
      });
  }
  private probe(): void {
    if (
      this.dead ||
      this.timer !== null ||
      !(this.transfers.size || this.holdings.owesRelease || this.missing)
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.dead || this.generation === null) return;
      this.holdings.retry(this.generation);
      if (this.missing && this.bootstrap !== null)
        this.send({
          type: "repeatState",
          generation: this.generation,
          bootstrap: this.bootstrap,
          next: this.missing.next,
        });
      for (const [transfer, t] of this.transfers) {
        if (!t.sealed)
          this.send({
            type: "repeatTransfer",
            generation: this.generation,
            transfer,
          });
      }
      this.probe();
    }, PROBE_MS);
  }
  private remember(seq: number, witness: string) {
    this.seen.set(seq, witness);
    if (this.seen.size > 64) {
      const first = this.seen.keys().next();
      if (!first.done) this.seen.delete(first.value);
    }
  }
  private orderedUsage() {
    let count = 0,
      bytes = this.heldSmall,
      ownsNext = false;
    for (const t of this.transfers.values()) {
      const { purpose } = t.assembly.begin;
      if (!("through" in purpose)) continue;
      if (this.staged !== null && purpose.through === this.staged + 1)
        ownsNext = true;
      count++;
      bytes += extentOf(t.assembly.begin);
    }
    return { count, room: LANE - bytes, ownsNext };
  }
  // Admission happens before the decoder starts a byte lease. Rejected
  // successors still establish an issued watermark, never a receipt.
  admit(packet: ChatPartFragment): boolean {
    const begin = packet.begin;
    if (!begin || this.transfers.has(packet.transfer)) return true;
    const p = begin.purpose;
    const extent = extentOf(begin);
    if (extent > ("through" in p ? ORDERED : LANE)) {
      this.restart();
      return false;
    }
    if ("requestId" in p) {
      const lane = this.destination.lane;
      if (!lane) return true;
      const value = lane(p.requestId);
      if (value === undefined || this.destination.obsolete?.(p.requestId)) {
        if (this.generation !== null)
          this.send({
            type: "cancel",
            generation: this.generation,
            transfer: packet.transfer,
          });
        return false;
      }
      for (const t of this.transfers.values()) {
        const active = t.assembly.begin.purpose;
        if ("requestId" in active && lane(active.requestId) === value)
          return false;
      }
      return true;
    }
    if (!("through" in p)) return false;
    if (
      this.small.has(p.through) ||
      (this.seen.has(p.through) && this.seen.get(p.through) !== "fragment")
    ) {
      this.restart();
      return false;
    }
    this.issued = Math.max(this.issued, p.through);
    const usage = this.orderedUsage();
    const head = this.staged !== null && p.through === this.staged + 1;
    if (head && usage.room < extent + SETTLEMENT) {
      this.small.clear();
      this.heldSmall = 0;
    }
    const protect = !head && !usage.ownsNext;
    if (
      usage.count >= (protect ? 5 : 6) ||
      extent + SETTLEMENT + (protect ? 65536 : 0) > this.orderedUsage().room
    ) {
      this.checkGap();
      this.probe();
      return false;
    }
    return true;
  }
  private hasFragment(seq: number): boolean {
    for (const t of this.transfers.values()) {
      const p = t.assembly.begin.purpose;
      if ("through" in p && p.through === seq) return true;
    }
    return false;
  }
  private receiveEffect(
    generation: number,
    seq: number,
    bytes: Uint8Array,
    size: number,
    settlement: boolean,
  ) {
    this.issued = Math.max(this.issued, seq);
    const prior = this.seen.get(seq);
    if (this.staged !== null && seq <= this.staged) {
      if (prior && prior !== smallWitness(bytes, settlement))
        throw new Error("Changed chat replay");
      this.acknowledge(generation);
      return;
    }
    if (this.hasFragment(seq))
      throw new Error("Duplicate effect representation");
    const queued = this.small.get(seq);
    if (queued) {
      if (
        queued.settlement !== settlement ||
        queued.bytes.length !== bytes.length ||
        !bytes.every((b, i) => b === queued.bytes[i])
      )
        throw new Error("Changed queued effect");
      return;
    }
    const head = this.staged !== null && seq === this.staged + 1;
    const usage = this.orderedUsage();
    const reserve = settlement || !usage.count ? 0 : SETTLEMENT;
    if (
      !head &&
      (this.small.size >= (reserve ? 63 : 64) ||
        this.heldSmall + size + reserve > 1024 * 1024 ||
        size + reserve + (usage.ownsNext ? 0 : 65536) > usage.room)
    )
      return;
    if (size > usage.room) throw new Error("Insufficient ordered capacity");
    this.small.set(seq, { bytes: bytes.slice(), settlement, size });
    this.heldSmall += size;
    this.drain(generation);
  }
  private publishSmall(generation: number, seq: number): boolean {
    const item = this.small.get(seq);
    if (!item) return false;
    const purpose = { type: "state", first: seq, through: seq } as const;
    const sealed: SealedChatFrame = {
      projectedBytes: item.bytes.byteLength,
      definitions: [],
      decode: () => {
        const frame = validateEffect(
          this.destination,
          purpose,
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(item.bytes),
          ),
        );
        if (item.settlement && frame.kind !== "actionAck")
          throw new Error("Invalid settlement");
        return frame;
      },
    };
    if (!this.commit(sealed, purpose))
      throw new Error("Uncommitted chat effect");
    if (this.dead) return false;
    this.staged = seq;
    this.remember(seq, smallWitness(item.bytes, item.settlement));
    this.small.delete(seq);
    this.heldSmall -= item.size;
    this.confirm(generation, false);
    return true;
  }
  private fragment(
    generation: number,
    p: ChatPartFragment,
    bytes: Uint8Array,
  ): void {
    const { transfer, begin } = p;
    // The provisional generation may have used the very same transfer id.
    if (begin?.purpose.type === "snapshot") this.withdraw();
    let t = this.transfers.get(transfer);
    if (!t) {
      if (
        this.openingDone &&
        this.bootstrap === null &&
        begin?.purpose.type !== "snapshot"
      )
        return;
      if (!begin || this.transfers.size >= CHAT_PART_TRANSFER_LIMIT)
        throw new Error("Missing transfer admission");
      if (begin.purpose.type === "snapshot") {
        this.bootstrap = transfer;
        this.generation = generation;
      }
      const p = begin.purpose;
      if (
        "requestId" in p &&
        (this.destination.obsolete?.(p.requestId) ||
          this.destination.bind?.(p.requestId, transfer, () => {
            if (this.dead || !this.transfers.delete(transfer)) return;
            this.send({ type: "cancel", generation, transfer });
            this.holdings.advance(generation, this.committed, this.terminal);
            this.checkGap();
            this.probe();
          }) === false)
      ) {
        this.send({ type: "cancel", generation, transfer });
        return;
      }
      if ("through" in p) this.verifyOwner(p);
      if (p.type === "snapshot") this.issued = p.through;
      else if (p.type !== "opening")
        this.issued = Math.max(this.issued, "through" in p ? p.through : p.at);
      let free = this.destination.capacity - this.holdings.bytes;
      for (const active of this.transfers.values())
        free -= active.assembly.begin.bytes;
      const cap = "through" in p ? ORDERED : LANE;
      if (begin.bytes > free || extentOf(begin) > cap)
        throw new Error("Chat destination full");
      let promised = this.holdings.bytes + (begin.installBytes ?? begin.bytes);
      for (const item of this.transfers.values())
        promised +=
          item.assembly.begin.installBytes ?? item.assembly.begin.bytes;
      if (promised > this.poolLimit)
        throw new Error("No chat definition capacity");
      t = {
        assembly: new ChatPartAssembly(
          {
            epicId: this.destination.epicId,
            chatId: this.destination.chatId,
            limit: Math.min(
              extentOf(begin) - (begin.framingBytes ?? 65536),
              this.destination.capacity,
            ),
            framing: (packet, body) =>
              framedSize(
                {
                  kind: "turnData",
                  attempt: this.attempt,
                  generation,
                  hasBinaryPayload: true,
                  packet,
                },
                body,
              ) - body.length,
            held: (def) => this.holdings.lookup(def),
          },
          begin,
        ),
        sealed: null,
      };
      this.transfers.set(transfer, t);
    }
    const previous = t.assembly.contiguous;
    if (!t.sealed) t.sealed = t.assembly.accept(p, bytes);
    if (t.sealed && t.sealed.projectedBytes > LANE)
      throw new Error("Chat effect exceeds lane");
    const purpose = t.assembly.begin.purpose;
    if (
      t.assembly.contiguous > previous &&
      (!("through" in purpose) ||
        this.staged === null ||
        purpose.through > this.staged)
    )
      this.destination.progress?.(purpose);
    this.send({
      type: "receipt",
      generation,
      transfer,
      contiguous: t.assembly.contiguous,
      credit: this.credit,
      holes: t.assembly.hole,
    });
    if (this.dead || !t.sealed) return;
    if (t.assembly.begin.purpose.type === "opening") {
      this.openingDone = true;
      // Provisional definitions never populate the live table.
      if (!this.commit(t.sealed, t.assembly.begin.purpose))
        throw new Error("Opening refused");
      this.transfers.delete(transfer);
      return;
    }
    this.drain(generation);
  }
  private verifyOwner(p: Extract<ChatPartPurpose, { through: number }>): void {
    for (const t of this.transfers.values()) {
      const active = t.assembly.begin.purpose;
      if (!("through" in active) || active.through !== p.through) continue;
      // An admitted rebuild or continuation owns a channel until consumed.
      // A different effect cannot make its sequence disappear.
      if (
        (active.type === "resnapshot" && active.rebuild) ||
        (p.type === "resnapshot" && p.rebuild) ||
        (active.type === "state" && active.continuation) ||
        (p.type === "state" && p.continuation)
      )
        throw new Error("Conflicting chat sequence");
    }
  }

  private retireObsolete(generation: number): void {
    for (const [transfer, t] of this.transfers) {
      const p = t.assembly.begin.purpose;
      if (!("requestId" in p) || !this.destination.obsolete?.(p.requestId))
        continue;
      this.transfers.delete(transfer);
      this.send({ type: "cancel", generation, transfer });
    }
  }
  private drain(generation: number): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        if (this.dead) break;
        if (
          this.staged !== null &&
          this.publishSmall(generation, this.staged + 1)
        ) {
          if (!this.dead) this.retireObsolete(generation);
          continue;
        }
        const next = Array.from(this.transfers.entries()).find(
          ([, t]) => t.sealed && this.ready(t.assembly.begin.purpose),
        );
        if (!next || this.dead) break;
        this.publish(generation, next[0], next[1]);
        if (!this.dead) this.retireObsolete(generation);
      }
    } finally {
      this.draining = false;
    }
  }
  private ready(p: ChatPartPurpose): boolean {
    if (p.type === "snapshot") return this.staged === null;
    if (this.staged === null) return false;
    if ("at" in p) return p.at <= this.staged;
    return p.through <= this.staged + 1;
  }
  private publish(generation: number, transfer: number, t: Transfer): void {
    if (!t.sealed) throw new Error("Incomplete chat");
    const { definitions } = t.sealed;
    const p = t.assembly.begin.purpose;
    const duplicate =
      "through" in p && this.staged !== null && p.through <= this.staged;
    if (!duplicate) {
      // A single projected frame cannot witness intervening state changes.
      if (p.type === "state" && p.first !== p.through)
        throw new Error("Unproved interval");
      const install = this.holdings.prepare(definitions);
      if (!this.commit(t.sealed, p)) throw new Error("Chat admission refused");
      if (this.dead) return;
      install();
      if ("through" in p) {
        this.staged = p.through;
        this.remember(p.through, "fragment");
      }
    }
    this.transfers.delete(transfer);
    this.send({ type: "finished", generation, transfer });
    if ("through" in p) this.confirm(generation, duplicate);
    this.holdings.trim(generation, Math.floor(this.poolLimit / 2));
  }
  private confirm(generation: number, duplicate: boolean) {
    const through = this.staged;
    const confirm = () => {
      if (
        this.dead ||
        through === null ||
        (this.committed !== null && through < this.committed)
      )
        return;
      this.committed = through;
      this.acknowledge(generation);
      this.holdings.advance(generation, through, this.terminal);
    };
    if (duplicate) this.acknowledge(generation);
    else if (this.destination.afterCommit)
      this.destination.afterCommit(confirm);
    else confirm();
  }
  // One entry to the same guarded reducer as an ordinary windowed frame.
  // Every independent action result, including a refusal with no further
  // effect, occupies its own state sequence and traverses this boundary.
  private commit(sealed: SealedChatFrame, purpose: ChatPartPurpose): boolean {
    const release = this.destination.reserveDecode(sealed.projectedBytes);
    if (!release) return false;
    let called = false,
      open = true;
    try {
      const frame = sealed.decode();
      const accepted = this.destination.commit(frame, purpose, () => {
        if (!open || called || this.dead)
          throw new Error("Expired chat commit");
        called = true;
        this.deliver(frame);
      });
      return called && accepted;
    } finally {
      open = false;
      release();
    }
  }
  private acknowledge(generation: number): void {
    if (this.bootstrap !== null && this.committed !== null)
      this.send({
        type: "applied",
        generation,
        bootstrap: this.bootstrap,
        through: this.committed,
      });
  }
}
