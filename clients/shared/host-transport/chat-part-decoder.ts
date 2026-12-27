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
import { chatSubscribeV175 } from "@traycer/protocol/host/agent/gui/subscribe";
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

type SendControl = (control: ChatPartControl) => void;

/** One reservation per attach. The assembler owns the contents and their
 * reducer barrier. Receiving bytes here never advances Applied. */
export interface ChatPartReservation {
  readonly credit: number;
  readonly maxFrameBytes: number;
  readonly receive: (
    frame: ChatPartServerFrame,
    bytes: Uint8Array | null,
  ) => void;
  readonly dispose: () => void;
}

export interface ChatPartReader {
  /** Return null for unsupported views, unproved hops or insufficient space. */
  readonly reserve: (
    attempt: number,
    send: SendControl,
  ) => ChatPartReservation | null;
}

interface Attachment {
  readonly offer: ChatPartOffer;
  readonly reader: ChatPartReservation;
  allowOpening: boolean;
  opening: { readonly generation: number; readonly transfer: number } | null;
  bootstrap: {
    readonly generation: number;
    readonly transfer: number;
    readonly through: number;
  } | null;
}

function fits(
  frame: ChatPartServerFrame,
  bytes: Uint8Array | null,
  limit: number,
): boolean {
  if (
    frame.packet.type === "fragment"
      ? bytes?.byteLength !== frame.packet.length
      : bytes !== null
  )
    return false;
  const size = muxMessageBodySize(frame, bytes);
  const overhead =
    MUX_FRAME_HEADER_LEN +
    NOISE_TRANSPORT_OVERHEAD_BYTES +
    RELAY_HOST_LEG_PREFIX_BYTES;
  return size + Math.ceil(size / BULK_CHUNK_SIZE_BYTES) * overhead <= limit;
}

/** An offer belongs to the parameters sent on this attach, not to the
 * lifetime of the ChatStreamClient or the version seen at construction. */
export class ChatPartDecoder {
  private nextAttempt = 1;
  private active: Attachment | null = null;
  constructor(private readonly send: (frame: StreamFrameEnvelope) => void) {}

  open(
    version: SchemaVersion | null,
    reader: ChatPartReader | undefined,
    allowOpening: boolean,
  ): { parts?: ChatPartOffer } {
    this.reset();
    if (
      version?.major !== 1 ||
      version.minor !== CHAT_SUBSCRIBE_PARTS_MINOR ||
      reader === undefined
    )
      return {};
    const attempt = this.nextAttempt++;
    const reservation = reader.reserve(attempt, (control) =>
      this.control(attempt, control),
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
      offer: result.data,
      reader: reservation,
      allowOpening,
      opening: null,
      bootstrap: null,
    };
    return { parts: result.data };
  }

  reset(): void {
    const current = this.active;
    this.active = null;
    current?.reader.dispose();
  }

  private control(attempt: number, control: ChatPartControl): void {
    const current = this.active;
    if (!current || attempt !== current.offer.attempt) return;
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
    if (parsed.success)
      this.send(guardHostDispatch(parsed.data, () => this.active === current));
  }

  /** A normal snapshot declines the offer. A provisional opening retains
   * its separate withdrawal path and never checks an address pin. */
  route(
    envelope: StreamFrameEnvelope,
    bytes: Uint8Array | null,
    checked: () => void,
  ): "legacy" | "preview" | "consumed" {
    const current = this.active;
    if (envelope.kind === "turnData") {
      if (current) this.receive(current, envelope, bytes, checked);
      return "consumed";
    }
    if (!current) return "legacy";
    if (bytes !== null) return "consumed";
    if (envelope.kind === "openingTranscriptState") {
      if (!chatSubscribeV175.serverFrameSchema.safeParse(envelope).success)
        return "consumed";
      current.allowOpening = false;
      current.opening = null;
      return "preview";
    }
    if (current.bootstrap) return "consumed";
    if (current.allowOpening && envelope.kind === "openingTranscript")
      return "preview";
    if (
      envelope.kind !== "snapshot" ||
      !chatSubscribeV175.serverFrameSchema.safeParse(envelope).success
    )
      return "consumed";
    this.reset();
    return "legacy";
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
    if (!bound && packet.type === "fragment") {
      if (
        current.allowOpening &&
        packet.begin?.purpose.type === "opening" &&
        !current.opening
      ) {
        current.opening = { generation, transfer: packet.transfer };
      }
      if (
        current.opening?.generation === generation &&
        current.opening.transfer === packet.transfer
      ) {
        if (!packet.begin || packet.begin.purpose.type === "opening")
          current.reader.receive(frame, bytes);
        return;
      }
    }
    if (packet.type === "fragment" && packet.begin?.purpose.type === "opening")
      return;
    if (bound && bound.generation !== generation) return;
    if (
      packet.type === "fragment" &&
      packet.begin?.purpose.type === "snapshot"
    ) {
      const { transfer } = packet;
      const { through } = packet.begin.purpose;
      if (bound && (transfer !== bound.transfer || through !== bound.through))
        return;
      if (!bound) {
        current.allowOpening = false;
        current.opening = null;
        current.bootstrap = { generation, transfer, through };
        checked();
      }
      this.control(attempt, { type: "began", generation, bootstrap: transfer });
      if (bound || this.active !== current) return;
    } else if (!bound) {
      // Do not seat or credit any suffix that outruns the initial begin.
      this.control(attempt, { type: "repeatBegin" });
      return;
    }
    current.reader.receive(frame, bytes);
  }
}
