import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { OpenViewBinding } from "@traycer/protocol/host/open-view";
import {
  browserScreencastServerFrameV27Schema,
  BROWSER_SCREENCAST_FRAME_MINOR,
  browserScreencastServerFrameSchema,
  browserScreencastServerFrameV25Schema,
  BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
  browserScreencastServerFrameV22Schema,
  projectBrowserScreencastClientFrameToV21,
  type BrowserScreencastClientFrame,
  type BrowserScreencastOpenRequest,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { projectBrowserScreencastOpenRequestToV10 } from "./browser-contracts-v1-bridge";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

export interface BrowserScreencastStreamCallbacks {
  /**
   * `jpegBytes` is the paired binary WS frame for a `frame` kind and null for
   * every text kind. Delivered as a separate parameter for the same reason
   * `TerminalStreamClient` does it: the payload arrives out-of-band, not as a
   * field on the envelope.
   *
   * Acking is deliberately the consumer's job - the host gates the next frame
   * on it, and a tile acks after paint while a PiP mirror acks on arrival.
   */
  readonly onServerFrame: (
    frame: BrowserScreencastServerFrame,
    jpegBytes: Uint8Array | null,
  ) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export type BrowserScreencastStreamClientOptions =
  BrowserScreencastOpenRequest & {
    readonly opening?: { binding: OpenViewBinding; canAct: () => boolean };
    readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
    readonly callbacks: BrowserScreencastStreamCallbacks;
  };

/**
 * Typed wrapper over one `browser.screencast` subscription - a
 * scope-authorized, tab-addressed media stream for a single viewer.
 *
 * The frozen @1 and @2.0 lines share frames; @2.1 also reports the logical
 * viewport for padded video capture. The live schema lifts older epochs with
 * a null logicalViewport, retaining their original video geometry.
 *
 * Epic requests are projected per negotiated session. Independent requests
 * negotiate the newest scope-addressed minor; a @1 host refuses their strict
 * scope-shaped params rather than serving another inventory.
 */
export class BrowserScreencastStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: BrowserScreencastStreamCallbacks;
  private closed: boolean;
  private inputGeneration = 0;
  private readonly canAct: (() => boolean) | undefined;

  constructor(options: BrowserScreencastStreamClientOptions) {
    const { wsStreamClient, callbacks, opening, ...openRequest } = options;
    this.callbacks = callbacks;
    this.canAct = opening?.canAct;
    this.closed = false;
    if (opening === undefined) {
      this.session = openScreencastSubscription(wsStreamClient, openRequest);
    } else {
      if (wsStreamClient.subscribeAtVersion === undefined)
        throw new Error("This connection cannot bind the viewer.");
      const params = { ...openRequest, opening: opening.binding };
      this.session = wsStreamClient.subscribeAtVersion(
        "browser.screencast",
        { major: 2, minor: BROWSER_SCREENCAST_FRAME_MINOR },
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

  sendClientFrame(frame: BrowserScreencastClientFrame): void {
    if (this.closed) return;
    const action =
      frame.kind !== "ack" &&
      frame.kind !== "ping" &&
      frame.kind !== "rttProbeAck";
    if (this.canAct !== undefined && action) {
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
    const version = this.session.getNegotiatedSchemaVersion();
    if (frame.kind === "composition" && !this.servesComposition()) return;
    if (!this.supportsNativeTouch()) {
      if (frame.kind === "arm") {
        const { resumeField: _resumeField, ...legacy } = frame;
        this.session.sendClientFrame(legacy, null);
        return;
      }
      if (
        frame.kind === "textEdit" ||
        frame.kind === "textSelect" ||
        frame.kind === "textRead"
      )
        return;
      if (
        frame.kind === "pointer" &&
        (frame.type === "touchStart" ||
          frame.type === "touchMove" ||
          frame.type === "touchEnd" ||
          frame.type === "touchCancel")
      )
        return;
      if (frame.kind === "pointer") {
        const {
          touchId: _touchId,
          clientTimeMs: _clientTimeMs,
          ...legacy
        } = frame;
        this.session.sendClientFrame(legacy, null);
        return;
      }
    }
    if (
      frame.kind === "viewport" &&
      version !== null &&
      (version.major > 2 || (version.major === 2 && version.minor >= 1))
    )
      return;
    this.session.sendClientFrame(
      this.servesPresentedInput()
        ? frame
        : projectBrowserScreencastClientFrameToV21(frame),
      null,
    );
  }

  /**
   * Whether the host serves `@2.2` or later: it judges typed input against the
   * JPEG the viewer presented, and refuses a press naming a frame or epoch it
   * no longer presents. `false` until a version is negotiated.
   */
  supportsNativeTouch(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_NATIVE_INPUT_MINOR))
    );
  }

  servesPresentedInput(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 || (version.major === 2 && version.minor >= 2))
    );
  }

  private servesComposition(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 2 && version.minor >= 3;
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
      version?.major === 2 && version.minor >= BROWSER_SCREENCAST_FRAME_MINOR;
    if (
      this.canAct !== undefined &&
      (!sourced ||
        version.minor !== BROWSER_SCREENCAST_FRAME_MINOR ||
        envelope.hasBinaryPayload !== (binaryPayload !== null))
    ) {
      this.callbacks.onServerFrame(
        { kind: "frameInvalidated", hasBinaryPayload: false },
        null,
      );
      return;
    }
    const schema = sourced
      ? browserScreencastServerFrameV27Schema
      : this.supportsNativeTouch()
        ? browserScreencastServerFrameSchema
        : this.servesComposition()
          ? browserScreencastServerFrameV25Schema
          : browserScreencastServerFrameV22Schema;
    const parsed = schema.safeParse(envelope);
    if (!parsed.success) {
      if (this.canAct !== undefined)
        this.callbacks.onServerFrame(
          { kind: "frameInvalidated", hasBinaryPayload: false },
          null,
        );
      // Issue paths only - a `dialogOpened` frame carries page-authored text
      // and `navState` carries the visited URL.
      const issuePaths = parsed.error.issues
        .map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : "(root)",
        )
        .join(", ");
      console.warn(
        `[stream] browser.screencast frame failed schema validation (kind=${envelope.kind}, issues=[${issuePaths}]); dropping frame`,
      );
      return;
    }
    if (parsed.data.kind === "frameInvalidated") this.inputGeneration++;
    this.callbacks.onServerFrame(parsed.data, binaryPayload);
  }
}

function openScreencastSubscription(
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
  request: BrowserScreencastOpenRequest,
): IStreamSession {
  return wsStreamClient.subscribeWithParamsProvider(
    "browser.screencast",
    (version) => {
      if (version?.major === 1 && request.scope.kind === "epic")
        return projectBrowserScreencastOpenRequestToV10(
          request,
          request.scope.epicId,
        );
      if (
        version !== null &&
        (version.major > 2 ||
          (version.major === 2 &&
            version.minor >= BROWSER_SCREENCAST_NATIVE_INPUT_MINOR))
      )
        return request;
      const { viewerId: _viewerId, ...legacy } = request;
      return legacy;
    },
  );
}
