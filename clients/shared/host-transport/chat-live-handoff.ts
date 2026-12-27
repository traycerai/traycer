import {
  chatPartServerFrameSchema,
  type ChatHandoff,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import type { IStreamSession, StreamFrameEnvelope } from "./i-stream-session";
import type { TimerHandle } from "./timer-handle";

// Retain the original submission channel until the host has reconciled
// its prefix. Opening the replacement in parallel avoids a second RTT.
// Later commands use the replacement in FIFO order after its open request.
export class ChatLiveHandoff {
  private phase: "barrier" | "snapshot" | "accept" | "closed" = "barrier";
  private timer: TimerHandle | null = null;
  private next: IStreamSession | null = null;
  constructor(
    readonly key: ChatHandoff,
    private old: IStreamSession | null,
    readonly claims: Set<string>,
  ) {}
  attach(session: IStreamSession) {
    this.next = session;
    this.repeat();
  }
  private repeat() {
    if (this.phase === "closed" || this.phase === "snapshot") return;
    if (this.timer === null)
      this.timer = setTimeout(() => {
        this.timer = null;
        this.repeat();
      }, 30000);
    const { attempt, ...fields } = this.key;
    const accepting = this.phase === "accept";
    const channel = accepting ? this.next : this.old;
    channel?.sendClientFrame(
      {
        kind: "turnControl",
        hasBinaryPayload: false,
        attempt,
        control: {
          ...fields,
          type: accepting ? "handoffAccepted" : "submissionBarrier",
        },
      },
      null,
    );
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
    return packet.type;
  }
  duplicate(frame: StreamFrameEnvelope) {
    if (this.matches(frame) === "capacityExceeded") this.repeat();
  }
  // The host must first confirm the barrier on the replacement. Until
  // then the prefix has no new publisher. Replay controls use the same key.
  consume(frame: StreamFrameEnvelope) {
    if (this.phase === "closed") return false;
    if (frame.kind !== "turnData") return this.phase === "barrier";
    const type = this.matches(frame);
    if (type === "barrierConfirmed") {
      if (this.phase === "barrier") this.phase = "snapshot";
      if (this.phase === "accept") this.repeat();
    }
    if (type === "handoffComplete" && this.phase === "accept") this.close();
    return true;
  }
  accepted() {
    if (this.phase !== "snapshot") return;
    this.phase = "accept";
    this.old?.close();
    this.old = null;
    this.repeat();
  }
  close() {
    this.phase = "closed";
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.old?.close();
    this.old = null;
    this.next = null;
    this.claims.clear();
  }
  get active() {
    return this.phase !== "closed";
  }
}
