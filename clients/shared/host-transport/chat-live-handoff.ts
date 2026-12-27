import {
  chatPartServerFrameSchema,
  type ChatHandoff,
  type ChatPartControl,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import {
  chatReplacementEffectSchema,
  type OpenChatSubscribeWindowedServerFrame,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { IStreamSession, StreamFrameEnvelope } from "./i-stream-session";
import type { TimerHandle } from "./timer-handle";

type Delivery = (
  frame: OpenChatSubscribeWindowedServerFrame,
  processed: () => void,
) => boolean;
type Waiting = {
  frame: ChatSubscribeClientFrame;
  bytes: number;
  withdraw: () => void;
  current: () => boolean;
};
const COMMAND_LIMIT = 4096;
const MAX_BYTES = 4 * 1024 * 1024;
const STOP_BYTES = 66560;

// The old stream and its replacement share custody until the first byte.
// A queued transport copy is invalidated by changing its publisher.
export class ChatSubmissions {
  private readonly pending = new Map<string, Waiting>();
  private bytes = 0;
  private stop: string | null = null;
  add(
    id: string,
    frame: ChatSubscribeClientFrame,
    withdraw: () => void,
    current: () => boolean,
  ) {
    const size =
      new TextEncoder().encode(JSON.stringify(frame)).byteLength + 1024;
    const protectedStop = frame.kind === "stop" && this.stop === null;
    const bytes = protectedStop ? STOP_BYTES : size;
    const reserve = !protectedStop && this.stop === null;
    if (
      this.pending.has(id) ||
      this.pending.size >= COMMAND_LIMIT - Number(reserve) ||
      (protectedStop && size > STOP_BYTES) ||
      this.bytes + bytes + (reserve ? STOP_BYTES : 0) > MAX_BYTES
    ) {
      withdraw();
      return false;
    }
    if (protectedStop) this.stop = id;
    this.bytes += bytes;
    this.pending.set(id, { frame, bytes, withdraw, current });
    return true;
  }
  take(id: string) {
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    this.bytes -= item.bytes;
    if (this.stop === id) this.stop = null;
    return item;
  }
  get(id: string) {
    return this.pending.get(id);
  }
  drain(send: (id: string) => void) {
    const ids = Array.from(this.pending.keys());
    const stop = this.stop;
    if (stop) send(stop);
    for (const id of ids) if (id !== stop) send(id);
  }
  clear() {
    this.pending.clear();
    this.bytes = 0;
    this.stop = null;
  }
}

// The barrier transfers publication only. The same processed prefix owns
// deltas, action outcomes and snapshots for the rest of this subscription.
export class ChatLiveHandoff {
  private phase: "barrier" | "active" | "closed" = "barrier";
  private timer: TimerHandle | null = null;
  private next: IStreamSession | null = null;
  private staged: number;
  private committed: number;
  private high: number;
  private rejected = false;
  private readonly witnesses = new Map<number, string>();
  constructor(
    readonly key: ChatHandoff,
    private old: IStreamSession | null,
    readonly claims: Set<string>,
    readonly submissions: ChatSubmissions,
  ) {
    this.staged = this.committed = this.high = key.through;
  }
  attach(session: IStreamSession) {
    this.next = session;
    this.retry();
  }
  private send(channel: IStreamSession | null, control: ChatPartControl) {
    channel?.sendClientFrame(
      {
        kind: "turnControl",
        hasBinaryPayload: false,
        attempt: this.key.attempt,
        control,
      },
      null,
    );
  }
  private retry() {
    if (this.phase === "closed") return;
    if (this.phase === "active" && this.high <= this.staged) return;
    if (this.timer === null)
      this.timer = setTimeout(() => {
        this.timer = null;
        this.retry();
      }, 30000);
    const { attempt: _, ...fields } = this.key;
    if (this.phase === "barrier")
      this.send(this.old, { ...fields, type: "submissionBarrier" });
    else
      this.send(this.next, {
        type: "repeatState",
        generation: fields.generation,
        bootstrap: fields.bootstrap,
        next: this.staged + 1,
      });
  }
  private proof() {
    const { generation, bootstrap } = this.key;
    this.send(this.next, {
      type: "applied",
      generation,
      bootstrap,
      through: this.committed,
    });
  }
  private matches(frame: StreamFrameEnvelope) {
    const parsed = chatPartServerFrameSchema.safeParse(frame);
    if (!parsed.success) return null;
    const { attempt, generation, packet } = parsed.data;
    if (
      attempt !== this.key.attempt ||
      generation !== this.key.generation ||
      !("cut" in packet) ||
      packet.cut !== this.key.cut ||
      packet.through !== this.key.through ||
      packet.bootstrap !== this.key.bootstrap
    )
      return null;
    if ("watermark" in packet && packet.watermark !== this.key.watermark)
      return null;
    return packet;
  }
  duplicate(frame: StreamFrameEnvelope) {
    if (this.matches(frame)?.type === "capacityExceeded") this.retry();
  }
  consume(
    frame: StreamFrameEnvelope,
    epicId: string,
    chatId: string,
    deliver: Delivery,
  ) {
    if (this.phase === "closed") return false;
    if (frame.kind === "turnData") {
      const signal = this.matches(frame);
      if (
        signal?.type === "barrierConfirmed" &&
        signal.issued >= this.key.through
      ) {
        this.phase = "active";
        this.old?.close();
        this.old = null;
        const { attempt: _, ...fields } = this.key;
        this.send(this.next, { ...fields, type: "poolClosed" });
        this.high = Math.max(this.high, signal.issued);
        this.proof();
        this.retry();
      }
      return true;
    }
    if (frame.kind === "range")
      return (
        this.phase !== "active" ||
        frame.chatId !== chatId ||
        frame.epicId !== epicId
      );
    if (frame.kind !== "replacementEffect" || this.phase !== "active")
      return true;
    const result = chatReplacementEffectSchema.safeParse(frame);
    if (!result.success) return true;
    const { handoff: k, sequence, frame: item } = result.data;
    if (
      k.generation !== this.key.generation ||
      k.attempt !== this.key.attempt ||
      k.bootstrap !== this.key.bootstrap ||
      k.cut !== this.key.cut ||
      k.through !== this.key.through ||
      k.watermark !== this.key.watermark ||
      ("epicId" in item && item.epicId !== epicId) ||
      ("chatId" in item && item.chatId !== chatId) ||
      (item.kind === "snapshot" && item.snapshot.chat.id !== chatId) ||
      item.kind === "range"
    )
      return true;
    this.high = Math.max(this.high, sequence);
    if (sequence > this.staged + 1) {
      this.retry();
      return true;
    }
    const witness = bytesToHex(
      sha256(new TextEncoder().encode(JSON.stringify(item))),
    );
    if (sequence <= this.staged) {
      if (this.witnesses.get(sequence) === witness) this.proof();
      return true;
    }
    if (this.rejected) return true;
    this.witnesses.set(sequence, witness);
    if (this.witnesses.size > 4096) this.witnesses.delete(sequence - 4096);
    this.staged = sequence;
    const accepted = deliver(item, () => {
      if (this.phase !== "active" || sequence <= this.committed) return;
      this.committed = sequence;
      this.proof();
    });
    if (!accepted) this.rejected = true;
    this.retry();
    return true;
  }
  close() {
    this.phase = "closed";
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.old?.close();
    this.old = null;
    this.next = null;
    this.claims.clear();
    this.submissions.clear();
    this.witnesses.clear();
  }
  get active() {
    return this.phase !== "closed";
  }
}
