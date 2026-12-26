import type {
  NativeCaptureFocusObservation,
  NativeCaptureTouchGestureReport,
  NativeCaptureVideoHelperCdpMethod,
} from "@traycer/protocol/host/browser/native-capture";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import { log } from "../../app/logger";
import type {
  NativeCaptureParams,
  NativeCaptureStoppedReason,
} from "@traycer/protocol/host/browser/contracts";
import type {
  NativeCaptureFailure,
  NativeCaptureSource,
} from "../../browser-view/capture/native-capture-source";
import {
  NativeCaptureProducer,
  type NativeCaptureOutput,
} from "./native-capture-producer";

export interface NativeCaptureBinding {
  readonly sessionId: string;
  readonly tabId: string;
  readonly registrationId: string;
}

export interface NativeCaptureStart extends NativeCaptureBinding {
  readonly captureGeneration: number;
  readonly captureToken: string;
  readonly params: NativeCaptureParams;
}

/**
 * The document and view a capture frame showed, as that frame names them;
 * a `null` view names none.
 */
export interface NativeCaptureFrameDocument {
  readonly captureGeneration: number;
  readonly navigationGeneration: number;
  readonly viewGeneration: number | null;
}

export interface NativeCaptureStop extends NativeCaptureBinding {
  readonly captureGeneration: number;
}

export interface NativeCaptureStreamHandlers {
  /**
   * The stream can carry frames. A frame sent before this is dropped by the
   * transport, and its credit with it, so the producer starts here.
   */
  readonly onOpened: () => void;
  readonly onTextFocusEnabled?: () => void;
  readonly onTextFieldEnabled?: () => void;
  readonly onTouchGesturesEnabled?: () => void;
  readonly onTextFieldObservation?: (
    enabled: boolean,
    observationGeneration: number,
  ) => void;
  readonly onVideoHelperOpen?: (helperId: string, url: string) => void;
  readonly onVideoHelperCdpSend?: (
    helperId: string,
    callId: number,
    method: NativeCaptureVideoHelperCdpMethod,
    params: Record<string, unknown>,
  ) => void;
  readonly onVideoHelperRepaint?: (helperId: string) => void;
  readonly onVideoHelperClose?: (helperId: string) => void;
  readonly onAck: (sequence: number) => void;
  readonly onConfigure: (params: NativeCaptureParams) => void;
  /**
   * The stream ended without this side closing it. `failed` is true when it
   * ended in an error rather than the host's own close.
   */
  readonly onEnded: (failed: boolean) => void;
}

/** One generation's `nativeCapture.open` stream. */
export interface NativeCaptureStream extends NativeCaptureOutput {
  readonly close: () => void;
  readonly sendTextFocusReady?: (supported: boolean) => void;
  readonly sendTextFocus?: (
    observation: NativeCaptureFocusObservation | null,
  ) => void;
  readonly sendTextFieldReady?: (supported: boolean) => void;
  readonly sendTextField?: (
    sample: BrowserFieldReaderSample,
    observationGeneration: number,
  ) => void;
  readonly sendPageScale?: (
    navigationGeneration: number,
    pageScaleFactor: number,
  ) => void;
  readonly sendTouchGesture?: (
    navigationGeneration: number,
    report: NativeCaptureTouchGestureReport,
  ) => void;
  readonly sendTouchGlide?: (
    navigationGeneration: number,
    active: boolean,
  ) => void;
  readonly sendTapSettled?: (navigationGeneration: number) => void;
  readonly sendVideoHelperOpened?: (
    helperId: string,
    ok: boolean,
    error: string | null,
  ) => void;
  readonly sendVideoHelperCdpResult?: (
    helperId: string,
    callId: number,
    ok: boolean,
    result: unknown,
    error: string | null,
  ) => void;
  readonly sendVideoHelperCdpEvent?: (
    helperId: string,
    method: "Runtime.bindingCalled",
    params: { readonly name: string; readonly payload: string },
  ) => void;
  readonly sendVideoHelperClosed?: (helperId: string, reason: string) => void;
}

export interface NativeCaptureCoordinatorDeps {
  /** Whether `binding` is a live accepted birth that declared the capability. */
  readonly canCapture: (binding: NativeCaptureBinding) => boolean;
  readonly createSource: (
    binding: NativeCaptureBinding,
  ) => NativeCaptureSource | null;
  readonly openStream: (
    start: NativeCaptureStart,
    handlers: NativeCaptureStreamHandlers,
  ) => NativeCaptureStream | null;
  /** `nativeCaptureStopped` on the sessions stream. */
  readonly reportStopped: (
    stop: NativeCaptureStop,
    reason: NativeCaptureStoppedReason,
  ) => void;
  readonly maxFrameBytes: number;
  readonly now: () => number;
}

interface ActiveCapture {
  readonly start: NativeCaptureStart;
  readonly source: NativeCaptureSource;
  readonly producer: NativeCaptureProducer;
  stream: NativeCaptureStream | null;
}

/**
 * Every capture producer on one `browser.sessions` stream, at most one per
 * tab, fenced by the binding's `registrationId` and the host's capture
 * generation.
 *
 * The host mints a generation from one counter and never reuses it, so a
 * start naming a generation at or below the newest one this tab was told
 * about is a replay, and is dropped. A start for a newer generation ends
 * whatever ran for the tab before it, whichever binding that was. A stop
 * names the generation it ends and touches nothing else.
 */
export class NativeCaptureCoordinator {
  private readonly deps: NativeCaptureCoordinatorDeps;
  private readonly activeByTab = new Map<string, ActiveCapture>();
  private readonly newestGenerationByTab = new Map<string, number>();
  private disposed = false;

  constructor(deps: NativeCaptureCoordinatorDeps) {
    this.deps = deps;
  }

  isCapturing(binding: NativeCaptureBinding): boolean {
    const active = this.activeByTab.get(binding.tabId);
    return (
      active !== undefined &&
      active.start.registrationId === binding.registrationId &&
      active.start.sessionId === binding.sessionId
    );
  }

  /**
   * What changed since the named frame. `document` unless the tab's running
   * capture is the named generation, which names one capture since the host
   * never reuses one, and its navigation generation is settled at the named
   * value, so no navigation has started or committed since. A touch, a wheel
   * turn or typing goes to the old document until the commit (`untilCommit`),
   * so for one a start does not count. Then `view` if a view is named and the
   * capture's newest frame shows another one.
   */
  changedSince(
    tabId: string,
    frame: NativeCaptureFrameDocument,
    untilCommit: boolean,
  ): "document" | "view" | null {
    const active = this.activeByTab.get(tabId);
    if (
      active === undefined ||
      active.start.captureGeneration !== frame.captureGeneration ||
      (untilCommit
        ? active.source.documentGeneration()
        : active.source.settledNavigationGeneration()) !==
        frame.navigationGeneration
    ) {
      return "document";
    }
    return frame.viewGeneration === null ||
      active.source.newestViewGeneration() === frame.viewGeneration
      ? null
      : "view";
  }

  handleStart(start: NativeCaptureStart): void {
    if (this.disposed) return;
    if (!this.admitGeneration(start.tabId, start.captureGeneration)) return;
    this.end(start.tabId, null, true);
    if (!this.deps.canCapture(start)) {
      this.deps.reportStopped(start, "guest_gone");
      return;
    }
    const source = this.deps.createSource(start);
    if (source === null) {
      this.deps.reportStopped(start, "source_unavailable");
      return;
    }
    let active: ActiveCapture | null = null;
    const current = (): boolean =>
      active !== null && this.activeByTab.get(start.tabId) === active;
    const producer = new NativeCaptureProducer({
      captureGeneration: start.captureGeneration,
      params: start.params,
      maxFrameBytes: this.deps.maxFrameBytes,
      source,
      output: {
        sendFrame: (header, jpeg) => {
          if (current()) active?.stream?.sendFrame(header, jpeg);
        },
        sendDrawState: (report) => {
          if (current()) active?.stream?.sendDrawState(report);
        },
      },
      onFailed: (reason) => {
        if (!current()) return;
        this.end(start.tabId, reason, true);
      },
      now: this.deps.now,
    });
    active = { start, source, producer, stream: null };
    this.activeByTab.set(start.tabId, active);
    const stream = this.deps.openStream(start, {
      onTextFocusEnabled: () => {
        if (!current()) return;
        if (source.enableTextFocus === undefined) {
          active?.stream?.sendTextFocusReady?.(false);
          return;
        }
        source.enableTextFocus(
          (observation) => {
            if (current()) active?.stream?.sendTextFocus?.(observation);
          },
          (supported) => {
            if (current()) active?.stream?.sendTextFocusReady?.(supported);
          },
        );
      },
      onTextFieldEnabled: () => {
        if (!current()) return;
        if (
          source.enableTextField === undefined ||
          source.setTextFieldObservation === undefined
        ) {
          active?.stream?.sendTextFieldReady?.(false);
          return;
        }
        try {
          source.enableTextField(
            (sample, observationGeneration) => {
              if (current())
                active?.stream?.sendTextField?.(sample, observationGeneration);
            },
            (supported) => {
              if (current()) active?.stream?.sendTextFieldReady?.(supported);
            },
          );
        } catch {
          active?.stream?.sendTextFieldReady?.(false);
        }
      },
      onTextFieldObservation: (enabled, observationGeneration) => {
        if (current())
          source.setTextFieldObservation?.(enabled, observationGeneration);
      },
      onTouchGesturesEnabled: () => {
        if (!current()) return;
        source.enableTouchGestures?.({
          pageScale: (navigationGeneration, pageScaleFactor) => {
            if (current())
              active?.stream?.sendPageScale?.(
                navigationGeneration,
                pageScaleFactor,
              );
          },
          touchGesture: (navigationGeneration, report) => {
            if (current())
              active?.stream?.sendTouchGesture?.(navigationGeneration, report);
          },
          touchGlide: (navigationGeneration, activeGlide) => {
            if (current())
              active?.stream?.sendTouchGlide?.(
                navigationGeneration,
                activeGlide,
              );
          },
          tapSettled: (navigationGeneration) => {
            if (current())
              active?.stream?.sendTapSettled?.(navigationGeneration);
          },
        });
      },
      onVideoHelperOpen: (helperId, url) => {
        if (!current()) return;
        if (source.videoHelper === undefined) {
          active?.stream?.sendVideoHelperOpened?.(
            helperId,
            false,
            "Video helper is not supported on this capture source.",
          );
          return;
        }
        source.videoHelper
          .open(helperId, url, {
            onCdpEvent: (id, method, params) => {
              if (current())
                active?.stream?.sendVideoHelperCdpEvent?.(id, method, params);
            },
            onClosed: (id, reason) => {
              if (current())
                active?.stream?.sendVideoHelperClosed?.(id, reason);
            },
          })
          .then(
            () => {
              if (current())
                active?.stream?.sendVideoHelperOpened?.(helperId, true, null);
            },
            (error: unknown) => {
              if (current()) {
                active?.stream?.sendVideoHelperOpened?.(
                  helperId,
                  false,
                  error instanceof Error ? error.message : String(error),
                );
              }
            },
          );
      },
      onVideoHelperCdpSend: (helperId, callId, method, params) => {
        if (!current()) return;
        if (source.videoHelper === undefined) {
          active?.stream?.sendVideoHelperCdpResult?.(
            helperId,
            callId,
            false,
            null,
            "Video helper is not supported on this capture source.",
          );
          return;
        }
        source.videoHelper.sendCdp(helperId, method, params).then(
          (result) => {
            if (current()) {
              active?.stream?.sendVideoHelperCdpResult?.(
                helperId,
                callId,
                true,
                result === undefined ? null : result,
                null,
              );
            }
          },
          (error: unknown) => {
            if (current()) {
              active?.stream?.sendVideoHelperCdpResult?.(
                helperId,
                callId,
                false,
                null,
                error instanceof Error ? error.message : String(error),
              );
            }
          },
        );
      },
      onVideoHelperRepaint: (helperId) => {
        if (current()) source.videoHelper?.repaint(helperId);
      },
      onVideoHelperClose: (helperId) => {
        if (current()) source.videoHelper?.close(helperId);
      },
      onOpened: () => {
        if (current()) producer.start();
      },
      onAck: (sequence) => {
        if (current()) producer.handleAck(sequence);
      },
      onConfigure: (params) => {
        if (current()) producer.configure(params);
      },
      onEnded: (failed) => {
        if (!current() || active === null) return;
        // Already closed from the far side: nothing of ours to close.
        active.stream = null;
        this.end(start.tabId, failed ? "capture_failed" : null, true);
      },
    });
    if (stream === null) {
      this.end(start.tabId, "capture_failed", true);
      return;
    }
    active.stream = stream;
    log.info("[native-capture] generation started", {
      tabId: start.tabId,
      registrationId: start.registrationId,
      captureGeneration: start.captureGeneration,
    });
  }

  handleStop(stop: NativeCaptureStop): void {
    // Admitted even with nothing running, so a start for this generation that
    // arrives after its own stop is a replay too.
    this.admitGeneration(stop.tabId, stop.captureGeneration);
    const active = this.activeByTab.get(stop.tabId);
    if (active === undefined || !sameGeneration(active.start, stop)) return;
    this.end(stop.tabId, null, true);
  }

  /** The binding is gone from this desktop: its capture ends and says so. */
  retireBinding(binding: NativeCaptureBinding): void {
    const active = this.activeByTab.get(binding.tabId);
    if (
      active === undefined ||
      active.start.registrationId !== binding.registrationId
    ) {
      return;
    }
    this.end(binding.tabId, "guest_gone", true);
  }

  /**
   * The sessions stream is gone, so there is nobody to report to: every
   * capture stops silently and the generations are forgotten with the
   * connection, since a new connection's host starts afresh.
   */
  retireAll(): void {
    for (const tabId of Array.from(this.activeByTab.keys())) {
      this.end(tabId, null, false);
    }
    this.newestGenerationByTab.clear();
  }

  dispose(): void {
    this.retireAll();
    this.disposed = true;
  }

  private admitGeneration(tabId: string, generation: number): boolean {
    const newest = this.newestGenerationByTab.get(tabId);
    if (newest !== undefined && generation <= newest) return false;
    this.newestGenerationByTab.set(tabId, generation);
    return true;
  }

  /**
   * Ends the tab's capture. `reason` null is an end the host asked for or
   * already knows about; otherwise the host is told why.
   */
  private end(
    tabId: string,
    reason: NativeCaptureFailure | null,
    report: boolean,
  ): void {
    const active = this.activeByTab.get(tabId);
    if (active === undefined) return;
    this.activeByTab.delete(tabId);
    active.producer.stop();
    const stream = active.stream;
    active.stream = null;
    stream?.close();
    if (reason !== null && report) {
      log.info("[native-capture] generation stopped by the desktop", {
        tabId,
        captureGeneration: active.start.captureGeneration,
        reason,
      });
      this.deps.reportStopped(active.start, reason);
    }
  }
}

function sameGeneration(
  start: NativeCaptureStart,
  stop: NativeCaptureStop,
): boolean {
  return (
    start.registrationId === stop.registrationId &&
    start.sessionId === stop.sessionId &&
    start.captureGeneration === stop.captureGeneration
  );
}
