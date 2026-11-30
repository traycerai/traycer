import type {
  BrowserScreencastMetadata,
  NativeCaptureParams,
  NativeCaptureStoppedReason,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";

export interface NativeCaptureSourceFrame {
  readonly jpeg: Uint8Array;
  readonly metadata: BrowserScreencastMetadata;
  readonly logicalViewport: BrowserViewportGeometry;
}

/**
 * `drawing`: the guest can paint, so silence means an idle page. `blocked`:
 * it cannot (a suspended machine, an open dialog only the desktop can
 * answer), so silence means a stall
 * and the host refuses input until a fresh frame arrives.
 */
export type NativeCaptureDrawState = "drawing" | "blocked";

/** A stop the desktop decides on its own; `stopped` is never one. */
export type NativeCaptureFailure = Exclude<
  NativeCaptureStoppedReason,
  "stopped"
>;

export interface NativeCaptureSourceSink {
  readonly frame: (frame: NativeCaptureSourceFrame) => void;
  readonly drawState: (state: NativeCaptureDrawState) => void;
  /** The source cannot go on; the producer stops and reports why. */
  readonly failed: (reason: NativeCaptureFailure) => void;
}

/** One way of reading a guest's pixels. Started once, stopped once. */
export interface NativeCaptureSource {
  start(params: NativeCaptureParams, sink: NativeCaptureSourceSink): void;
  /** New parameters, and one fresh frame as soon as the guest can draw. */
  configure(params: NativeCaptureParams): void;
  stop(): void;
}
