import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  CHAT_SUBSCRIBE_PARTS_MINOR,
  chatPartClientFrameSchema,
  chatPartOfferSchema,
  chatPartServerFrameSchema,
  type ChatPartControl,
  type ChatPartOffer,
  type ChatPartServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import { ChatPartWindow } from "./chat-part-window";
import {
  chatSubscribeV175,
  type ChatOpeningTranscriptState,
  type OpenChatSubscribeWindowedServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  BULK_CHUNK_SIZE_BYTES,
  muxMessageBodySize,
} from "@traycer/protocol/host-transport/chunking";
import {
  MUX_FRAME_HEADER_LEN,
  NOISE_TRANSPORT_OVERHEAD_BYTES,
  RELAY_HOST_LEG_PREFIX_BYTES,
} from "@traycer/protocol/host-transport/mux";
import type { StreamFrameEnvelope } from "./i-stream-session";

export type DeliverChatFrame = (
  frame: OpenChatSubscribeWindowedServerFrame,
) => void;
type SendControl = (control: ChatPartControl) => void;

/** One reservation per attach. The assembler owns the contents and their
 * reducer barrier. Receiving bytes here never advances Applied. */
export interface ChatPartReservation {
  readonly credit: number;
  readonly admit?: (
    packet: Extract<ChatPartServerFrame["packet"], { type: "fragment" }>,
  ) => boolean;
  readonly maxFrameBytes: number;
  readonly receive: (
    frame: ChatPartServerFrame,
    bytes: Uint8Array | null,
  ) => void;
  readonly withdraw: (state: ChatOpeningTranscriptState) => void;
  readonly dispose: () => void;
}

export interface ChatPartReader {
  /** Open a new logical subscription, retaining the last committed view. */
  readonly restart: () => void;
  /** Return null for unsupported views, unproved hops or insufficient space. */
  readonly reserve: (
    attempt: number,
    send: SendControl,
    terminal: (transfer: number) => boolean,
    deliver: DeliverChatFrame,
    fail: () => void,
  ) => ChatPartReservation | null;
}

interface Attachment {
  readonly budget: ChatPartWindow;
  readonly offer: ChatPartOffer;
  readonly reader: ChatPartReservation;
  allowOpening: boolean;
  ordinaryPreview: boolean;
  committed: boolean;
  intent: { cut: number; through: number } | null;
  producerSeen: boolean;
  retired: { readonly generation: number; readonly transfer: number } | null;
  opening: { readonly generation: number; readonly transfer: number } | null;
  bootstrap: {
    readonly generation: number;
    readonly transfer: number;
    readonly through: number;
    readonly identity: string;
  } | null;
}

function fits(
  frame: ChatPartServerFrame,
  bytes: Uint8Array | null,
  limit: number,
): boolean {
  if (
    frame.packet.type === "fragment" || frame.packet.type === "effect"
      ? bytes?.byteLength !== frame.packet.length
      : bytes !== null
  )
    return false;
  return (
    framedSize(frame, bytes) <=
    (frame.packet.type === "effect" ? Math.min(limit, 65536) : limit)
  );
}
export function framedSize(
  frame: ChatPartServerFrame,
  bytes: Uint8Array | null,
): number {
  const size = muxMessageBodySize(frame, bytes);
  const overhead =
    MUX_FRAME_HEADER_LEN +
    NOISE_TRANSPORT_OVERHEAD_BYTES +
    RELAY_HOST_LEG_PREFIX_BYTES;
  return size + Math.ceil(size / BULK_CHUNK_SIZE_BYTES) * overhead;
}

/** An offer belongs to the parameters sent on this attach, not to the
 * lifetime of the ChatStreamClient or the version seen at construction. */
export class ChatPartDecoder {
  private nextAttempt = 1;
  private active: Attachment | null = null;
  private fenced = false;
  constructor(
    private readonly send: (frame: StreamFrameEnvelope) => void,
    private readonly reconnect: () => void,
    private readonly handoff: (
      attempt: number,
      generation: number,
      bootstrap: number,
      cut: number,
      through: number,
    ) => boolean,
  ) {}
  disconnect(): void {
    if (this.active) this.fenced = true;
    this.reset();
  }

  open(
    version: SchemaVersion | null,
    reader: ChatPartReader | undefined,
    allowOpening: boolean,
    deliver: DeliverChatFrame,
  ): { parts?: ChatPartOffer } {
    this.reset();
    this.fenced = false;
    if (
      version?.major !== 1 ||
      version.minor !== CHAT_SUBSCRIBE_PARTS_MINOR ||
      reader === undefined
    )
      return {};
    const attempt = this.nextAttempt++;
    const failed = () => {
      if (this.active?.offer.attempt !== attempt) return;
      this.disconnect();
      this.reconnect();
    };
    const reservation = reader.reserve(
      attempt,
      (control) => this.control(attempt, control),
      (transfer) =>
        this.active?.offer.attempt === attempt &&
        this.active.budget.terminal(transfer) !== null,
      (frame) => {
        if (this.active?.offer.attempt !== attempt)
          throw new Error("Inactive chat generation");
        deliver(frame);
      },
      failed,
    );
    if (!reservation) return {};
    const { credit, maxFrameBytes } = reservation;
    const result = chatPartOfferSchema.safeParse({
      attempt,
      credit,
      maxFrameBytes,
    });
    if (!result.success) {
      reservation.dispose();
      return {};
    }
    this.active = {
      budget: new ChatPartWindow(credit, failed),
      retired: null,
      offer: result.data,
      reader: reservation,
      allowOpening,
      ordinaryPreview: false,
      committed: false,
      intent: null,
      producerSeen: false,
      opening: null,
      bootstrap: null,
    };
    return { parts: result.data };
  }

  reset(): void {
    const current = this.active;
    this.active = null;
    current?.budget.dispose();
    current?.reader.dispose();
  }

  private control(attempt: number, control: ChatPartControl): void {
    const current = this.active;
    if (!current || attempt !== current.offer.attempt) return;
    if (!current.producerSeen) return;
    if (control.type === "repeatBegin") {
      if (current.bootstrap) return;
    } else if (!current.bootstrap) {
      if (
        control.type !== "receipt" ||
        control.generation !== current.opening?.generation ||
        control.transfer !== current.opening.transfer
      )
        return;
    } else {
      if (control.generation !== current.bootstrap?.generation) return;
      if (
        "bootstrap" in control &&
        control.bootstrap !== current.bootstrap.transfer
      )
        return;
      if (
        control.type === "applied" &&
        control.through < current.bootstrap.through
      )
        return;
    }
    const parsed = chatPartClientFrameSchema.safeParse({
      kind: "turnControl",
      hasBinaryPayload: false,
      attempt,
      control,
    });
    if (!parsed.success || !current.budget.control(parsed.data.control)) return;
    if (control.type === "applied") current.committed = true;
    const preview = current.opening;
    this.send(
      guardHostDispatch(
        parsed.data,
        () =>
          this.active === current &&
          (!preview || current.opening === preview) &&
          (control.type !== "repeatBegin" || !current.bootstrap),
      ),
    );
    if (
      control.type === "applied" &&
      this.active === current &&
      current.intent?.through === control.through
    ) {
      if (
        !this.handoff(
          attempt,
          control.generation,
          control.bootstrap,
          current.intent.cut,
          control.through,
        )
      ) {
        this.disconnect();
        this.reconnect();
      }
    }
  }

  get binding() {
    const current = this.active;
    return current?.bootstrap
      ? {
          attempt: current.offer.attempt,
          generation: current.bootstrap.generation,
        }
      : null;
  }
  get frozen() {
    return !!this.active?.intent;
  }
  get offered() {
    return this.active !== null;
  }
  get bound() {
    return !!this.active?.bootstrap;
  }

  /** A normal snapshot declines the offer. A provisional opening retains
   * its separate withdrawal path and never checks an address pin. */
  route(
    envelope: StreamFrameEnvelope,
    bytes: Uint8Array | null,
    checked: () => void,
    epicId: string,
    chatId: string,
  ): "legacy" | "preview" | "consumed" {
    const current = this.active;
    if (this.fenced) return "consumed";
    if (envelope.kind === "turnData") {
      if (current) this.receive(current, envelope, bytes, checked);
      return "consumed";
    }
    if (!current) return "legacy";
    if (
      bytes !== null ||
      envelope.epicId !== epicId ||
      envelope.chatId !== chatId
    )
      return "consumed";
    if (envelope.kind === "openingTranscriptState") {
      const parsed = chatSubscribeV175.serverFrameSchema.safeParse(envelope);
      if (!parsed.success || parsed.data.kind !== "openingTranscriptState")
        return "consumed";
      const { state } = parsed.data;
      this.retireOpening(current);
      current.reader.withdraw(state);
      if (
        !current.committed &&
        state !== "frozen" &&
        state !== "questioned" &&
        this.active === current
      )
        this.disconnect();
      return "preview";
    }
    if (current.bootstrap) return "consumed";
    if (current.allowOpening && envelope.kind === "openingTranscript") {
      const opening = chatSubscribeV175.serverFrameSchema.safeParse(envelope);
      if (
        !opening.success ||
        opening.data.kind !== "openingTranscript" ||
        opening.data.chat.id !== chatId
      )
        return "consumed";
      current.ordinaryPreview = true;
      return "preview";
    }
    if (
      current.ordinaryPreview &&
      (envelope.kind === "skeletonChunk" || envelope.kind === "range")
    )
      return "preview";
    if (envelope.kind !== "snapshot") return "consumed";
    const fallback = chatSubscribeV175.serverFrameSchema.safeParse(envelope);
    if (
      !fallback.success ||
      fallback.data.kind !== "snapshot" ||
      fallback.data.snapshot.chat.id !== chatId
    )
      return "consumed";
    this.reset();
    return "legacy";
  }

  private retireOpening(current: Attachment): void {
    current.ordinaryPreview = false;
    current.allowOpening = false;
    if (current.opening) {
      current.retired = current.opening;
      current.budget.forget(current.opening.transfer);
      current.opening = null;
    }
  }

  private receive(
    current: Attachment,
    envelope: StreamFrameEnvelope,
    bytes: Uint8Array | null,
    checked: () => void,
  ): void {
    const result = chatPartServerFrameSchema.safeParse(envelope);
    if (!result.success) return;
    const frame = result.data;
    const { attempt, generation, packet } = frame;
    if (
      attempt !== current.offer.attempt ||
      !fits(frame, bytes, current.offer.maxFrameBytes)
    )
      return;
    const bound = current.bootstrap;
    if (bound && generation !== bound.generation) return;
    if (
      "transfer" in packet &&
      current.retired?.generation === generation &&
      packet.transfer === current.retired.transfer
    )
      return;
    if (packet.type === "capacityExceeded") {
      if (
        !bound ||
        packet.bootstrap !== bound.transfer ||
        packet.through > packet.cut
      )
        return;
      const prior = current.intent;
      if (
        prior &&
        (prior.through !== packet.through || prior.cut !== packet.cut)
      )
        return;
      current.intent ??= packet;
    }
    if (packet.type === "fenceRead") {
      if (!bound || packet.transfer === bound.transfer) return;
      const { lane, order, transfer } = packet;
      const installed = current.budget.fenceRead(
        generation,
        transfer,
        [generation, lane, order].join("-"),
      );
      if (!installed || this.active !== current) return;
      current.reader.receive(frame, null);
      this.control(attempt, {
        type: "readFenced",
        generation,
        lane,
        order,
        transfer,
        installed,
      });
      return;
    }
    // A bootstrap begin must match its immutable identity before either
    // receipt can be repeated. A suffix needs only the bound generation
    // and transfer. Neither replay carries a reducer acknowledgement.
    if (
      bound &&
      "transfer" in packet &&
      (packet.transfer !== bound.transfer ||
        (packet.type === "fragment" && !packet.begin))
    ) {
      const terminal = current.budget.terminal(packet.transfer);
      if (terminal === "forgotten" && packet.type !== "cancelled") {
        this.disconnect();
        this.reconnect();
        return;
      }
      if (
        terminal === "finished" &&
        packet.type === "fragment" &&
        packet.begin &&
        (!bytes ||
          !current.budget.matchesBegin(
            packet.transfer,
            JSON.stringify(packet) + bytesToHex(sha256(bytes)),
          ))
      ) {
        this.disconnect();
        this.reconnect();
        return;
      }
      if (terminal) {
        this.control(attempt, {
          generation,
          transfer: packet.transfer,
          type:
            terminal === "forgotten"
              ? "unknownTransfer"
              : terminal === "cancel" && packet.type === "cancelled"
                ? "cancelAck"
                : terminal,
        });
        return;
      }
    }
    current.producerSeen = true;
    if (packet.type === "fragment" && bytes) {
      const { transfer, begin } = packet;
      // The parsed schema fixes key order. Keep only a bounded witness.
      const identity = begin
        ? JSON.stringify(packet) + bytesToHex(sha256(bytes))
        : "";
      if (begin?.purpose.type === "opening") {
        if (
          !current.allowOpening ||
          current.ordinaryPreview ||
          bound ||
          (current.opening &&
            (current.opening.generation !== generation ||
              current.opening.transfer !== transfer))
        )
          return;
        if (!current.budget.accept(generation, packet, identity)) return;
        current.opening ??= { generation, transfer };
      } else if (
        current.opening?.generation === generation &&
        current.opening.transfer === transfer
      ) {
        if (begin || !current.budget.accept(generation, packet, identity))
          return;
      } else if (begin?.purpose.type === "snapshot") {
        if (bound) {
          if (bound.identity === identity) {
            this.control(attempt, {
              type: "began",
              generation,
              bootstrap: transfer,
            });
            if (current.budget.terminal(transfer) === "finished")
              this.control(attempt, { type: "finished", generation, transfer });
          }
          return;
        }
        this.retireOpening(current);
        if (!current.budget.accept(generation, packet, identity)) return;
        current.bootstrap = {
          generation,
          transfer,
          through: begin.purpose.through,
          identity,
        };
        checked();
        this.control(attempt, {
          type: "began",
          generation,
          bootstrap: transfer,
        });
      } else if (!bound) {
        this.control(attempt, { type: "repeatBegin" });
        return;
      } else if (
        (begin && transfer === bound.transfer) ||
        (begin && current.reader.admit?.(packet) === false) ||
        !current.budget.accept(generation, packet, identity)
      )
        return;
    } else if (!bound) {
      this.control(attempt, { type: "repeatBegin" });
      return;
    }
    if (this.active === current) current.reader.receive(frame, bytes);
  }
}
