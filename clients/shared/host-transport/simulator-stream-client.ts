import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { OpenViewBinding } from "@traycer/protocol/host/open-view";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  simulatorStreamServerFrameSchemaV11,
  SIMULATOR_STREAM_FRAME_MINOR,
  simulatorStreamServerFrameSchemaV10,
  type SimulatorStreamClientFrame,
  type SimulatorStreamOpenRequest,
  type SimulatorStreamServerFrame,
} from "@traycer/protocol/host/simulator/stream-contracts";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

export interface SimulatorStreamCallbacks {
  /**
   * `videoBytes` is the paired binary WS frame for a `video` kind and null
   * for every text kind: one AVCC envelope's payload, one SEMU packet or one
   * JPEG, as `frame.unit` says. Delivered as a separate parameter for the
   * same reason the browser screencast does it: the payload arrives
   * out-of-band, not as a field on the envelope.
   */
  readonly onServerFrame: (
    frame: SimulatorStreamServerFrame,
    videoBytes: Uint8Array | null,
  ) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export type SimulatorStreamClientOptions = SimulatorStreamOpenRequest & {
  readonly opening?: { binding: OpenViewBinding; canAct: () => boolean };
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: SimulatorStreamCallbacks;
};

/**
 * Typed wrapper over one `simulator.stream` subscription: one viewer's video
 * from, and input to, one simulator on the connection's host. The host
 * reconnects its own upstream after a hub restart, so a viewer keeps this one
 * session through it; a transport drop re-declares the subscription like any
 * other stream.
 *
 * Bound viewers pin the provenance-aware line. Ordinary viewers negotiate
 * independently and continue to parse released 1.0 frames.
 */
export class SimulatorStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: SimulatorStreamCallbacks;
  private closed: boolean;
  private readonly canAct: (() => boolean) | undefined;
  private inputGeneration = 0;

  constructor(options: SimulatorStreamClientOptions) {
    const { wsStreamClient, callbacks, opening, ...openRequest } = options;
    this.callbacks = callbacks;
    this.canAct = opening?.canAct;
    this.closed = false;
    if (opening === undefined) {
      this.session = wsStreamClient.subscribe("simulator.stream", openRequest);
    } else {
      if (wsStreamClient.subscribeAtVersion === undefined)
        throw new Error("This connection cannot bind the viewer.");
      const params = { ...openRequest, opening: opening.binding };
      this.session = wsStreamClient.subscribeAtVersion(
        "simulator.stream",
        { major: 1, minor: SIMULATOR_STREAM_FRAME_MINOR },
        params,
      );
    }
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  /**
   * Input and stream control, fire-and-forget. A viewer without owner rights
   * may send these; the host answers with `inputState { connected: false }`
   * and forwards nothing.
   */
  sendClientFrame(frame: SimulatorStreamClientFrame): void {
    if (this.closed) return;
    if (
      this.canAct !== undefined &&
      frame.kind !== "preferMjpeg" &&
      frame.kind !== "requestKeyframe"
    ) {
      if (!this.canAct()) return;
      const generation = this.inputGeneration;
      guardHostDispatch(
        frame,
        () =>
          generation === this.inputGeneration &&
          !this.closed &&
          this.canAct?.() === true,
      );
    }
    this.session.sendClientFrame(frame, null);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.closed) return;
    const version = this.session.getNegotiatedSchemaVersion();
    const sourced =
      version?.major === 1 && version.minor >= SIMULATOR_STREAM_FRAME_MINOR;
    if (
      this.canAct !== undefined &&
      (!sourced ||
        version.minor !== SIMULATOR_STREAM_FRAME_MINOR ||
        envelope.hasBinaryPayload !== (binaryPayload !== null))
    ) {
      this.callbacks.onServerFrame(
        { kind: "frameInvalidated", hasBinaryPayload: false },
        null,
      );
      return;
    }
    const schema = sourced
      ? simulatorStreamServerFrameSchemaV11
      : simulatorStreamServerFrameSchemaV10;
    const parsed = schema.safeParse(envelope);
    if (!parsed.success) {
      if (this.canAct !== undefined)
        this.callbacks.onServerFrame(
          { kind: "frameInvalidated", hasBinaryPayload: false },
          null,
        );
      const issuePaths = parsed.error.issues
        .map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : "(root)",
        )
        .join(", ");
      console.warn(
        `[stream] simulator.stream frame failed schema validation (kind=${envelope.kind}, issues=[${issuePaths}]); dropping frame`,
      );
      return;
    }
    const frame = parsed.data;
    if (
      frame.kind === "frameInvalidated" ||
      frame.kind === "streamConfig" ||
      (frame.kind === "inputState" && !frame.connected)
    )
      this.inputGeneration++;
    this.callbacks.onServerFrame(frame, binaryPayload);
  }
}
