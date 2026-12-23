import type {
  NativeCaptureFocusObservation,
  NativeCaptureTouchGestureReport,
  NativeCaptureVideoHelperCdpMethod,
} from "@traycer/protocol/host/browser/native-capture";
import type {
  BrowserScreencastMetadata,
  NativeCaptureParams,
  NativeCaptureStoppedReason,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";

export interface NativeCaptureSourceFrame {
  readonly jpeg: Uint8Array;
  readonly metadata: BrowserScreencastMetadata;
  readonly logicalViewport: BrowserViewportGeometry;
  /** Two frames with the same value show the same top-level document. */
  readonly navigationGeneration: number;
  /** Two frames with the same value map input the same way. */
  readonly viewGeneration: number;
}

/**
 * The guest's top frame changing documents, as the browser sees it: `start`
 * for a cross-document navigation beginning, `ready` for one about to commit,
 * which has replaced all that began before it, `commit` for a document (or an
 * error page) committing, `stop` for the guest's loading stopping.
 */
export type NativeCaptureNavigationEvent =
  | "start"
  | "ready"
  | "commit"
  | "stop";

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
export interface NativeCaptureTouchGestureSink {
  readonly pageScale: (
    navigationGeneration: number,
    pageScaleFactor: number,
  ) => void;
  readonly touchGesture: (
    navigationGeneration: number,
    report: NativeCaptureTouchGestureReport,
  ) => void;
  readonly touchGlide: (navigationGeneration: number, active: boolean) => void;
  readonly tapSettled: (navigationGeneration: number) => void;
}

export interface NativeCaptureVideoHelperCallbacks {
  readonly onCdpEvent: (
    helperId: string,
    method: "Runtime.bindingCalled",
    params: { readonly name: string; readonly payload: string },
  ) => void;
  readonly onClosed: (helperId: string, reason: string) => void;
}

export interface NativeCaptureVideoHelperController {
  open(
    helperId: string,
    url: string,
    callbacks: NativeCaptureVideoHelperCallbacks,
  ): Promise<void>;
  sendCdp(
    helperId: string,
    method: NativeCaptureVideoHelperCdpMethod,
    params: Record<string, unknown>,
  ): Promise<unknown>;
  repaint(helperId: string): void;
  close(helperId: string): void;
}

export interface NativeCaptureSource {
  enableTouchGestures?(sink: NativeCaptureTouchGestureSink): void;
  readonly videoHelper?: NativeCaptureVideoHelperController;
  enableTextFocus?(
    report: (observation: NativeCaptureFocusObservation | null) => void,
    ready: (supported: boolean) => void,
  ): void;
  enableTextField?(
    report: (
      sample: BrowserFieldReaderSample,
      observationGeneration: number,
    ) => void,
    ready: (supported: boolean) => void,
  ): void;
  setTextFieldObservation?(
    enabled: boolean,
    observationGeneration: number,
  ): void;
  start(params: NativeCaptureParams, sink: NativeCaptureSourceSink): void;
  /** New parameters, and one fresh frame as soon as the guest can draw. */
  configure(params: NativeCaptureParams): void;
  stop(): void;
  /**
   * The navigation generation of the document on screen, which every frame
   * carries until a navigation; `null` while one could change the document
   * (from its start until a frame shows the settled one) and once stopped.
   */
  settledNavigationGeneration(): number | null;
  /**
   * The same, but only `null` from a commit on: until then the document on
   * screen is still the one in use.
   */
  documentGeneration(): number | null;
  /**
   * The newest frame's view generation; `null` before one, while the page may
   * have moved since it (a zoom, a scroll), and once stopped.
   */
  newestViewGeneration(): number | null;
}
