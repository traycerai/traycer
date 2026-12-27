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
function sameKey(a: ChatHandoff | null, b: ChatHandoff | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.generation === b.generation &&
      a.attempt === b.attempt &&
      a.bootstrap === b.bootstrap &&
      a.watermark === b.watermark &&
      a.cut === b.cut &&
      a.through === b.through)
  );
}
export class ChatSubmissions {
  // Unpulled offers and irreversible departures spend the same grant.
  // A new physical attachment inherits both logical sequence counters.
  private oldHigh = 0;
  private newHigh = 0;
  private readonly offered = new Map<string, boolean>();
  private readonly flights = new Map<
    string,
    {
      key: ChatHandoff | null;
      position: number;
      digest: string;
      kind: string;
      withdraw: () => void;
      source: string;
      reserved: boolean;
      refused: boolean;
      retained: boolean;
    }
  >();
  private readonly retired = new Set<string>();
  private spent = { count: 0, bytes: 0, stop: 0 };
  private returned = { count: 0, bytes: 0, stop: 0 };
  private occupied = { count: 0, bytes: 0, stop: 0 };
  private cost(item: Waiting) {
    return new TextEncoder().encode(JSON.stringify(item.frame)).length + 256;
  }
  reserve(id: string) {
    const item = this.get(id);
    if (!item || this.offered.has(id) || this.flights.has(id)) return false;
    const useStop = item.frame.kind === "stop" && this.occupied.stop === 0;
    if (
      this.retired.size + this.offered.size + this.flights.size >=
      8192 - Number(!useStop)
    )
      return false;
    if (useStop) this.occupied.stop++;
    else {
      const cost = this.cost(item);
      if (
        this.occupied.count >= COMMAND_LIMIT - 1 ||
        this.occupied.bytes + cost > MAX_BYTES - STOP_BYTES
      )
        return false;
      this.occupied.count++;
      this.occupied.bytes += cost;
    }
    this.offered.set(id, useStop);
    return true;
  }
  cancelOffers() {
    for (const id of this.offered.keys()) this.releaseOffer(id);
  }
  private releaseOffer(id: string) {
    const reserved = this.offered.get(id);
    const item = this.get(id);
    if (reserved === undefined || !item) return;
    this.offered.delete(id);
    if (reserved) this.occupied.stop--;
    else {
      this.occupied.count--;
      this.occupied.bytes -= this.cost(item);
    }
  }
  depart(id: string, key: ChatHandoff | null, projection: object) {
    const reserved = this.offered.get(id);
    if (reserved === undefined) return false;
    this.offered.delete(id);
    const item = this.take(id);
    if (!item) return false;
    const position = key ? ++this.newHigh : ++this.oldHigh;
    const digest = bytesToHex(
      sha256(new TextEncoder().encode(JSON.stringify(projection))),
    );
    this.flights.set(id, {
      key,
      position,
      digest,
      kind: item.frame.kind,
      withdraw: item.withdraw,
      source: JSON.stringify(projection),
      reserved,
      refused: false,
      retained: false,
    });
    if (reserved) this.spent.stop++;
    else {
      this.spent.count++;
      this.spent.bytes += this.cost(item);
    }
    return true;
  }
  matches(id: string, kind: unknown) {
    const slot = this.flights.get(id);
    return !!slot && !slot.refused && slot.kind === kind;
  }
  settle(id: string) {
    this.flights.delete(id);
    this.retired.add(id);
  }
  credit(update: { count: number; bytes: number; stop: number }) {
    const dimensions = ["count", "bytes", "stop"] as const;
    if (
      dimensions.some(
        (k) =>
          !Number.isSafeInteger(update[k]) ||
          update[k] < this.returned[k] ||
          update[k] > this.spent[k],
      )
    )
      return false;
    for (const k of dimensions) {
      this.occupied[k] -= update[k] - this.returned[k];
      this.returned[k] = update[k];
    }
    return true;
  }
  receipt(proof: {
    key: ChatHandoff | null;
    position: number;
    digest: string;
    status: "retained" | "refused";
  }) {
    for (const [id, f] of this.flights) {
      if (
        f.position !== proof.position ||
        f.digest !== proof.digest ||
        !sameKey(f.key, proof.key)
      )
        continue;
      if (f.refused && proof.status !== "refused") return false;
      f.retained = true;
      f.source = "";
      if (!f.refused && proof.status === "refused") {
        f.refused = true;
        this.rejections.set(id, {
          position: f.position,
          key: f.key,
          digest: f.digest,
        });
        this.settle(id);
        f.withdraw();
      }
      return true;
    }
    return (
      proof.status === "refused" &&
      Array.from(this.rejections.values()).some(
        (f) =>
          f.position === proof.position &&
          proof.digest === f.digest &&
          sameKey(f.key, proof.key),
      )
    );
  }
  private readonly rejections = new Map<
    string,
    { position: number; key: ChatHandoff | null; digest: string }
  >();
  private repairTimer: TimerHandle | null = null;
  private channel: IStreamSession | null = null;
  private binding: { generation: number; attempt: number } | null = null;
  route(
    channel: IStreamSession | null,
    binding: { generation: number; attempt: number } | null,
  ) {
    this.channel = channel;
    this.binding = binding;
    this.arm();
  }
  private arm() {
    if (
      !this.channel ||
      !this.binding ||
      this.repairTimer !== null ||
      !Array.from(this.flights.values()).some((f) => !f.retained)
    )
      return;
    this.repairTimer = setTimeout(() => {
      this.repairTimer = null;
      const owner = this.binding;
      if (!owner || !this.channel) return;
      let sent = 0;
      for (const f of this.flights.values()) {
        if (f.retained) continue;
        const control: ChatPartControl = {
          type: "repairCommand",
          generation: owner.generation,
          key: f.key,
          position: f.position,
          digest: f.digest,
          source: f.source,
          protectedStop: f.reserved,
        };
        this.channel.sendClientFrame(
          {
            kind: "turnControl",
            attempt: owner.attempt,
            hasBinaryPayload: false,
            control,
          },
          null,
        );
        if (++sent === 64) break;
      }
      this.arm();
    }, 30000);
  }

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
      this.retired.has(id) ||
      this.flights.has(id) ||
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
    this.releaseOffer(id);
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
    this.cancelOffers();
    this.channel = null;
    this.binding = null;
    if (this.repairTimer !== null) clearTimeout(this.repairTimer);
    this.repairTimer = null;
    this.rejections.clear();
    this.flights.clear();
    this.retired.clear();
    this.oldHigh = this.newHigh = 0;
    this.spent = { count: 0, bytes: 0, stop: 0 };
    this.returned = { ...this.spent };
    this.occupied = { ...this.spent };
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
  private coverage: { epoch: number; revision: number; digest: string } | null =
    null;
  private failure: TimerHandle | null = null;
  private failed = false;
  private failureHandler: (() => void) | undefined;
  private block() {
    if (this.failure !== null || this.failed) return;
    this.failure = setTimeout(() => {
      this.failed = true;
      this.cancelTimer();
      this.submissions.cancelOffers();
      this.submissions.route(null, null);
      this.failureHandler?.();
    }, 90000);
  }
  private resumed() {
    if (this.failure !== null) clearTimeout(this.failure);
    this.failure = null;
  }
  lost(session: IStreamSession) {
    if (session === this.old) {
      this.old = null;
      if (this.phase === "barrier") this.retry(false);
    } else if (!this.next || session === this.next) {
      this.submissions.cancelOffers();
      this.next = null;
      this.submissions.route(null, null);
      this.phase = "barrier";
      this.block();
    }
  }
  get usable() {
    return !this.failed && this.phase !== "closed";
  }
  private refused = false;
  private discarded = 0;
  private requestedThrough = 0;
  private cancelTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
  private readonly witnesses = new Map<number, string>();
  constructor(
    readonly key: ChatHandoff,
    private old: IStreamSession | null,
    readonly claims: Set<string>,
    readonly submissions: ChatSubmissions,
  ) {
    this.staged = this.committed = this.high = key.through;
  }
  attach(failure: (() => void) | undefined) {
    this.failureHandler = failure;
    this.next = null;
    this.retry(false);
  }
  opened(session: IStreamSession) {
    this.next = session;
    if (!this.old) this.retry(false);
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
  private retry(silent: boolean) {
    if (!this.usable) return;
    if (this.phase === "active" && this.high <= this.staged) {
      this.cancelTimer();
      return;
    }
    if (this.timer === null)
      this.timer = setTimeout(() => {
        this.timer = null;
        this.retry(true);
      }, 30000);
    const { attempt: _, ...fields } = this.key;
    if (this.phase === "barrier") {
      this.send(this.old ?? this.next, {
        ...fields,
        type: "submissionBarrier",
      });
      return;
    }
    // Issued can lead a healthy stream. Only a discarded successor or a
    // full interval without progress establishes a hole.
    if (
      !silent &&
      (this.staged >= this.discarded || this.staged < this.requestedThrough)
    )
      return;
    this.requestedThrough = Math.min(
      this.staged + 64,
      silent ? this.high : this.discarded,
    );
    this.send(this.next, {
      type: "repeatState",
      generation: fields.generation,
      bootstrap: fields.bootstrap,
      next: this.staged + 1,
    });
  }
  private rejectSnapshot(sequence: number) {
    this.refused = true;
    this.block();
    this.send(this.next, {
      type: "snapshotRefused",
      generation: this.key.generation,
      key: this.key,
      sequence,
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
    if (this.matches(frame)?.type === "capacityExceeded") this.retry(false);
  }
  consume(
    frame: StreamFrameEnvelope,
    epicId: string,
    chatId: string,
    deliver: Delivery,
  ) {
    if (this.phase === "closed") return false;
    if (this.failed) return true;
    if (frame.kind === "turnData") {
      const signal = this.matches(frame);
      if (
        signal?.type === "barrierConfirmed" &&
        signal.issued >= this.key.through
      ) {
        if (this.phase === "barrier") this.cancelTimer();
        this.phase = "active";
        if (!this.refused) this.resumed();
        const old = this.old;
        this.old = null;
        old?.close();
        const { attempt: _, ...fields } = this.key;
        this.send(this.next, { ...fields, type: "poolClosed" });
        this.high = Math.max(this.high, signal.issued);
        this.proof();
        this.retry(false);
      }
      return true;
    }
    if (frame.kind === "range")
      return (
        this.phase !== "active" ||
        frame.chatId !== chatId ||
        frame.epicId !== epicId
      );
    if (frame.kind !== "replacementEffect") return true;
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
    if (this.phase !== "active" || sequence > this.staged + 1) {
      this.discarded = Math.max(this.discarded, sequence);
      if (this.phase !== "active") return true;
      this.retry(false);
      return true;
    }
    const witness = bytesToHex(
      sha256(new TextEncoder().encode(JSON.stringify(item))),
    );
    if (sequence <= this.staged) {
      if (this.witnesses.get(sequence) === witness) this.proof();
      return true;
    }
    // A prior committed snapshot may cover the entire projection. An
    // older transcript alone says nothing about the queue or approvals.
    let coverage: typeof this.coverage = null;
    if (item.kind === "snapshot") {
      const { transcriptEpoch, indexRevision, ...projection } = item.snapshot;
      const digest = bytesToHex(
        sha256(new TextEncoder().encode(JSON.stringify(projection))),
      );
      const prior = this.coverage;
      if (
        prior &&
        indexRevision != null &&
        (transcriptEpoch < prior.epoch ||
          (transcriptEpoch === prior.epoch && indexRevision < prior.revision))
      ) {
        if (digest !== prior.digest) {
          this.rejectSnapshot(sequence);
          this.retry(false);
          return true;
        }
        coverage = prior;
      } else {
        coverage = {
          epoch: transcriptEpoch,
          revision: indexRevision ?? 0,
          digest,
        };
      }
    }
    const covered = coverage !== null && coverage === this.coverage;
    this.witnesses.set(sequence, witness);
    if (this.witnesses.size > 4096) this.witnesses.delete(sequence - 4096);
    this.cancelTimer();
    this.staged = sequence;
    const processed = () => {
      if (this.phase !== "active" || sequence <= this.committed) return;
      this.committed = sequence;
      this.coverage = coverage;
      this.proof();
    };
    if (covered) {
      this.refused = false;
      this.resumed();
      processed();
    } else if (!deliver(item, processed)) {
      if (this.committed < sequence) {
        this.staged = sequence - 1;
        this.witnesses.delete(sequence);
        if (item.kind === "snapshot") this.rejectSnapshot(sequence);
        else {
          this.refused = true;
          this.block();
        }
      }
    } else if (this.refused) {
      this.refused = false;
      this.resumed();
    }
    this.retry(false);
    return true;
  }
  close() {
    this.phase = "closed";
    this.resumed();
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
