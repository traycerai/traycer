import {
  browserScreencastServerFrameSchema,
  browserScreencastV214,
  browserScreencastV215,
  browserScreencastV216,
  BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  BROWSER_SCREENCAST_RESIZED_EMBEDS_MINOR,
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  browserScreencastServerFrameV25Schema,
  browserScreencastServerFrameV26Schema,
  browserScreencastServerFrameV27Schema,
  browserScreencastServerFrameV28Schema,
  BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
  BROWSER_SCREENCAST_FIELD_HINTS_MINOR,
  BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
  BROWSER_SCREENCAST_LONG_TYPING_MINOR,
  BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR,
  BROWSER_TOUCH_PICTURE_LIMIT,
  type BrowserTouchPicture,
  type BrowserTypingPicture,
  BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR,
  browserScreencastServerFrameV22Schema,
  projectBrowserScreencastClientFrameToV21,
  type BrowserScreencastClientFrame,
  type BrowserScreencastOpenRequest,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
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
    readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
    readonly callbacks: BrowserScreencastStreamCallbacks;
  };

/**
 * Typed wrapper over one `browser.screencast` subscription - a
 * scope-authorized, tab-addressed media stream for a single viewer.
 *
 * @2.1 reports the logical viewport for padded video capture. The live schema
 * lifts older minors with a null logicalViewport, retaining their original
 * video geometry.
 */
export class BrowserScreencastStreamClient {
  private readonly session: IStreamSession;
  private live = false;
  private readonly callbacks: BrowserScreencastStreamCallbacks;
  private closed: boolean;

  constructor(options: BrowserScreencastStreamClientOptions) {
    const { wsStreamClient, callbacks, ...openRequest } = options;
    this.callbacks = callbacks;
    this.closed = false;
    this.session = openScreencastSubscription(wsStreamClient, openRequest);
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      this.live = status === "open";
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  servesResizedEmbeds(): boolean {
    const v = this.session.getNegotiatedSchemaVersion();
    return (
      v !== null &&
      v.major === 2 &&
      v.minor >= BROWSER_SCREENCAST_RESIZED_EMBEDS_MINOR
    );
  }

  servesTypingPictures(): boolean {
    const v = this.session.getNegotiatedSchemaVersion();
    return (
      !this.closed &&
      v?.major === 2 &&
      v.minor >= BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR
    );
  }
  sendTypingPicture(header: BrowserTypingPicture, bytes: Uint8Array): void {
    if (
      this.live &&
      this.servesTypingPictures() &&
      bytes.length <= BROWSER_TOUCH_PICTURE_LIMIT
    )
      this.session.sendClientFrame(header, bytes);
  }
  servesTouchPictures(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      !this.closed &&
      version?.major === 2 &&
      version.minor >= BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR
    );
  }

  sendTouchPicture(header: BrowserTouchPicture, bytes: Uint8Array): boolean {
    if (
      !this.live ||
      !this.servesTouchPictures() ||
      bytes.length > BROWSER_TOUCH_PICTURE_LIMIT ||
      bytes.length <= header.stripBytes
    )
      return false;
    this.session.sendClientFrame(header, bytes);
    return true;
  }

  sendClientFrame(frame: BrowserScreencastClientFrame): void {
    if (frame.kind === "touchPicture" || frame.kind === "typingPicture") return;
    if (
      frame.kind === "keyboard" &&
      frame.typing &&
      !this.servesTypingPictures()
    )
      return;
    if (this.closed) return;
    const version = this.session.getNegotiatedSchemaVersion();
    if (
      (frame.kind === "relayReady" ||
        frame.kind === "relayPromoted" ||
        frame.kind === "relayCancel") &&
      !this.servesRelayHandoff()
    )
      return;
    if (frame.kind === "composition" && !this.servesComposition()) return;
    if (
      (frame.kind === "touchSelectionHandle" ||
        frame.kind === "touchMenuAction") &&
      !this.servesTouchGestures()
    )
      return;
    if (frame.kind === "arm" && !this.servesPinch()) {
      // An older host's strict `arm` drops the whole frame over a key it does
      // not know.
      const { pinchMinSpan: _pinchMinSpan, ...withoutSpan } = frame;
      if (this.supportsNativeTouch()) {
        this.session.sendClientFrame(withoutSpan, null);
        return;
      }
      const { resumeField: _resumeField, ...legacy } = withoutSpan;
      this.session.sendClientFrame(legacy, null);
      return;
    }
    if (!this.supportsNativeTouch()) {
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
      frame.kind === "pointer" &&
      frame.moreTouches !== undefined &&
      !this.servesPinch()
    ) {
      const { moreTouches: _moreTouches, ...ungrouped } = frame;
      this.session.sendClientFrame(ungrouped, null);
      return;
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

  private servesFieldHints(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_FIELD_HINTS_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.8`: a phone's long-press menu, selection and
   * drag reach the viewer, and the viewer answers them.
   */
  servesTouchGestures(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.9` or later: it reads a touch frame off the
   * video plane's `input-reliable` channel as it reads its stream copy.
   * `false` until a version is negotiated.
   */
  servesChannelTouch(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.10` or later: it reads an arm's `pinchMinSpan`
   * and a touch move's `moreTouches`. `false` until a version is negotiated.
   */
  servesPinch(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_PINCH_SPAN_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.11` or later: it reads a key's `editSeq` and
   * drops a key that is not the next operation it expects. `false` until a
   * version is negotiated.
   */
  servesNumberedKeys(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.14` or later: it queues long typing for every
   * tab. `false` until a version is negotiated, as an older host, which drops
   * what is over 32 waiting steps.
   */
  servesLongTyping(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_LONG_TYPING_MINOR))
    );
  }

  /**
   * Whether the host serves `@2.12` or later: it names each page's first
   * picture (`videoMark`) and answers `videoMarkNeeded`. `false` until a
   * version is negotiated.
   */
  servesVideoMarks(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      (version.major > 2 ||
        (version.major === 2 &&
          version.minor >= BROWSER_SCREENCAST_VIDEO_MARK_MINOR))
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private servesRelayHandoff(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 2 &&
      version.minor >= BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR
    );
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    const negotiated = this.session.getNegotiatedSchemaVersion();
    const schema =
      negotiated !== null &&
      negotiated.major === 2 &&
      negotiated.minor >= BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR
        ? browserScreencastServerFrameSchema
        : this.servesTouchPictures()
          ? browserScreencastV216.serverFrameSchema
          : this.servesRelayHandoff()
            ? browserScreencastV215.serverFrameSchema
            : this.servesVideoMarks()
              ? browserScreencastV214.serverFrameSchema
              : this.servesTouchGestures()
                ? browserScreencastServerFrameV28Schema
                : this.servesFieldHints()
                  ? browserScreencastServerFrameV27Schema
                  : this.supportsNativeTouch()
                    ? browserScreencastServerFrameV26Schema
                    : this.servesComposition()
                      ? browserScreencastServerFrameV25Schema
                      : browserScreencastServerFrameV22Schema;
    const parsed = schema.safeParse(envelope);
    if (!parsed.success) {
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
    const frame = parsed.data;
    // Before 2.7 a tap's answer carries no field's hints.
    this.callbacks.onServerFrame(
      frame.kind === "textFocus" ? { field: null, ...frame } : frame,
      binaryPayload,
    );
  }
}

function openScreencastSubscription(
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
  request: BrowserScreencastOpenRequest,
): IStreamSession {
  return wsStreamClient.subscribeWithParamsProvider(
    "browser.screencast",
    (version) => {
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
