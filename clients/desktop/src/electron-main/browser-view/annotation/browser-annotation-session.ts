import { randomUUID } from "node:crypto";
import type {
  BrowserAnnotationAttachPayload,
  BrowserAnnotationAttachRequest,
  BrowserAnnotationEndReason,
  BrowserAnnotationSessionEvent,
  BrowserAnnotationStartResult,
  BrowserAnnotationTargetOption,
  BrowserAnnotationTheme,
} from "../../../ipc-contracts/browser-annotation-types";
import { describeLogError, log } from "../../app/logger";
import {
  cropAnnotationPng,
  deliveredAnnotationCounts,
  originFromPageUrl,
} from "./browser-annotation-crop";
import { ANNOTATION_OVERLAY_GUEST_SOURCE } from "./browser-annotation-overlay-guest.generated";
import {
  BrowserDebugSession,
  type BrowserDebugLease,
} from "../debug/browser-debug-session";
import { dispatchCuratedCdp } from "@traycer/protocol/host/browser/cdp-dispatch";
import type {
  BrowserCdpCommand,
  BrowserCdpResult,
} from "@traycer/protocol/host/browser/contracts";
import { isRecord } from "../guards";
import {
  ANNOTATION_BINDING_NAME,
  ANNOTATION_VIEWPORT_SIZE_EXPRESSION,
  ANNOTATION_WAIT_FOR_PAINT_EXPRESSION,
  ANNOTATION_WORLD_NAME,
  callGuestHook,
  sanitizeAttachRequest,
  sanitizeAnnotationBindingPayload,
} from "./browser-annotation-overlay-script";
import type { BrowserViewCapturedImage } from "../browser-view-port";

interface BrowserAnnotationWebContents {
  readonly id: number;
  capturePage(): Promise<BrowserViewCapturedImage>;
  getURL(): string;
  getTitle(): string;
}

interface BrowserAnnotationSessionIdentity {
  readonly tabId: string;
  readonly sessionId: string;
}

interface BrowserAnnotationAttachedResult {
  readonly targetChatId: string;
  readonly payload: BrowserAnnotationAttachPayload;
  readonly pngBytes: Uint8Array;
}

interface BrowserAnnotationSessionOptions {
  readonly webContents: BrowserAnnotationWebContents;
  readonly debugSession: BrowserDebugSession;
  readonly theme: BrowserAnnotationTheme;
  readonly identity: BrowserAnnotationSessionIdentity;
  readonly onEvent: (event: BrowserAnnotationSessionEvent) => void;
  readonly onAttached: (
    result: BrowserAnnotationAttachedResult,
  ) => Promise<boolean>;
}

/**
 * Long-lived guest overlay connection. One CDP binding carries events up;
 * named evaluates carry commands down. Unlike the one-shot picker, start()
 * resolves once the overlay is injected and the session stays open until
 * cancel / navigation / crash / tile close / a replacement start.
 */
export class BrowserAnnotationSession {
  private readonly webContents: BrowserAnnotationWebContents;
  private readonly debugSession: BrowserDebugSession;
  private readonly theme: BrowserAnnotationTheme;
  private readonly identity: BrowserAnnotationSessionIdentity;
  private readonly onEvent: (event: BrowserAnnotationSessionEvent) => void;
  private readonly onAttached: (
    result: BrowserAnnotationAttachedResult,
  ) => Promise<boolean>;
  private lease: BrowserDebugLease | null = null;
  private removeBindingListener: (() => void) | null = null;
  private contextId: number | null = null;
  private ended = false;
  private started = false;
  private captureInFlight: Promise<boolean> | null = null;
  private markCount = 0;

  constructor(options: BrowserAnnotationSessionOptions) {
    this.webContents = options.webContents;
    this.debugSession = options.debugSession;
    this.theme = options.theme;
    this.identity = options.identity;
    this.onEvent = options.onEvent;
    this.onAttached = options.onAttached;
  }

  isActive(): boolean {
    return this.started && !this.ended;
  }

  zoomLocked(): boolean {
    return this.isActive() && this.markCount > 0;
  }

  /** Wait for an already-started attach capture to finish without starting a new one. */
  async awaitInFlightCapture(): Promise<void> {
    const current = this.captureInFlight;
    if (current === null) return;
    await racePreserveTimeout(current.then(() => undefined));
  }

  async preserveBeforeViewportChange(): Promise<void> {
    if (!this.isActive()) return;
    await racePreserveTimeout(this.preserveMarks());
  }

  private async preserveMarks(): Promise<void> {
    const current = this.captureInFlight;
    if (current !== null) {
      if (await current) return;
      throw new Error(
        "Couldn't save the annotation to an agent draft. Try again before resizing.",
      );
    }
    if (this.markCount === 0) return;
    const evaluation = await this.evaluateRaw(
      "globalThis.__traycerAnnotationPrepareAttach?.()",
      false,
    );
    const request = sanitizeAttachRequest(readEvaluateValue(evaluation));
    if (request === null && this.captureInFlight === null && this.isActive()) {
      await this.captureFailed();
    }
    if (request === null || !(await this.captureAttach(request))) {
      throw new Error(
        "Couldn't save the annotation to an agent draft. Choose an agent and check the marks before resizing.",
      );
    }
  }

  async start(): Promise<BrowserAnnotationStartResult> {
    if (this.ended) return { ok: false, reason: "inject-failed" };
    try {
      // The overlay is a CDP consumer for as long as it is on the page: an
      // isolated world, a Runtime binding, and evaluates in both directions.
      this.lease = this.debugSession.acquire();
      await this.lease.ready();
      if (this.ended) return this.abortStart("inject-failed");
      await this.debugSession.sendCommand(
        "Runtime.addBinding",
        {
          name: ANNOTATION_BINDING_NAME,
          executionContextName: ANNOTATION_WORLD_NAME,
        },
        undefined,
      );
      if (this.ended) return this.abortStart("inject-failed");
      const frameId = await this.readMainFrameId();
      if (this.ended) return this.abortStart("inject-failed");
      if (frameId === null) {
        return this.abortStart("no-main-frame");
      }
      const contextId = await this.readIsolatedWorldContextId(frameId);
      if (contextId === null) {
        return this.abortStart("no-isolated-world");
      }
      this.contextId = contextId;
      if (this.ended) return this.abortStart("inject-failed");
      this.attachMessageListener();
      const guestExpression =
        "(function(){if(!(" +
        ANNOTATION_OVERLAY_GUEST_SOURCE +
        "))return false;return " +
        callGuestHook("__traycerAnnotationSetTheme", [this.theme]) +
        ";})()";
      const evaluation = await this.debugSession.sendCommand(
        "Runtime.evaluate",
        {
          expression: guestExpression,
          contextId,
          awaitPromise: false,
          returnByValue: true,
          userGesture: true,
        },
        undefined,
      );
      if (this.ended) return this.abortStart("inject-failed");
      if (evaluateFailed(evaluation)) {
        return this.abortStart("inject-failed");
      }
      this.started = true;
      return { ok: true };
    } catch (err) {
      if (!this.ended) {
        log.warn("[browser-view] annotation overlay inject failed", {
          error: describeLogError(err),
          webContentsId: this.webContents.id,
        });
      }
      return this.abortStart(
        this.debugSession.isAttached()
          ? "inject-failed"
          : "debugger-not-attached",
      );
    }
  }

  cancel(): void {
    this.end("cancelled");
  }

  dispose(reason: BrowserAnnotationEndReason): void {
    this.end(reason);
  }

  hideChromeForCapture(): Promise<void> {
    return this.evaluateRequired(
      callGuestHook("__traycerAnnotationHideChromeForCapture", []),
      false,
    );
  }

  resetAfterAttach(): Promise<void> {
    return this.evaluateRequired(
      callGuestHook("__traycerAnnotationResetAfterAttach", []),
      false,
    ).then(() => {
      this.markCount = 0;
    });
  }

  captureFailed(): Promise<void> {
    return this.evaluateBestEffort(
      callGuestHook("__traycerAnnotationCaptureFailed", []),
      false,
    );
  }

  setTargetChatLabel(
    targets: readonly BrowserAnnotationTargetOption[],
    defaultChatId: string | null,
  ): Promise<void> {
    return this.evaluateBestEffort(
      callGuestHook("__traycerAnnotationSetTargetChatLabel", [
        targets,
        defaultChatId,
      ]),
      false,
    );
  }

  private abortStart(
    reason:
      | "debugger-not-attached"
      | "inject-failed"
      | "no-main-frame"
      | "no-isolated-world",
  ): BrowserAnnotationStartResult {
    const cancelled = this.sendCancel();
    this.teardownListeners();
    const bindingRemoved = this.removeBinding();
    this.releaseLease(Promise.all([cancelled, bindingRemoved]));
    this.contextId = null;
    return { ok: false, reason };
  }

  private end(reason: BrowserAnnotationEndReason): void {
    if (this.ended) return;
    this.ended = true;
    this.markCount = 0;
    const cancelled = this.sendCancel();
    this.teardownListeners();
    const bindingRemoved = this.removeBinding();
    this.releaseLease(Promise.all([cancelled, bindingRemoved]));
    if (!this.started) return;
    if (reason === "cancelled") {
      this.onEvent({ type: "cancelled" });
      return;
    }
    this.onEvent({ type: "ended", reason });
  }

  /**
   * The lease is dropped the moment the session ends, but the DEBUGGER must
   * not be: on a solo-lease tab the last release detaches in the same tick,
   * which rejects the cancel evaluate that takes the overlay off the page and
   * leaves the marks painted with no channel left to clear them. So the
   * release rides the commands already in flight.
   */
  private releaseLease(pending: Promise<unknown>): void {
    const lease = this.lease;
    if (lease === null) return;
    this.lease = null;
    const release = (): void => {
      lease.release();
    };
    void pending.then(release, release);
  }

  private attachMessageListener(): void {
    if (this.removeBindingListener !== null) return;
    this.removeBindingListener = this.debugSession.onBindingCalled((params) => {
      this.handleBindingCalled(params);
    });
  }

  private teardownListeners(): void {
    this.removeBindingListener?.();
    this.removeBindingListener = null;
  }

  private handleBindingCalled(params: Record<string, unknown>): void {
    if (this.ended) return;
    if (params.name !== ANNOTATION_BINDING_NAME) return;
    if (
      this.contextId !== null &&
      typeof params.executionContextId === "number" &&
      params.executionContextId !== this.contextId
    ) {
      return;
    }
    const sanitized = sanitizeAnnotationBindingPayload(params.payload);
    if (sanitized === null) return;
    if (sanitized.type === "cancelled") {
      this.end("cancelled");
      return;
    }
    if (sanitized.type === "attachRequested") {
      void this.captureAttach(sanitized.payload);
      return;
    }
    if (sanitized.type === "stateChanged") {
      this.markCount = sanitized.markCount;
    }
    this.onEvent(sanitized);
  }

  private sendCancel(): Promise<void> {
    return this.evaluateBestEffort(
      callGuestHook("__traycerAnnotationCancel", []),
      false,
    );
  }

  private removeBinding(): Promise<void> {
    if (!this.debugSession.isAttached()) return Promise.resolve();
    return this.debugSession
      .sendCommand(
        "Runtime.removeBinding",
        { name: ANNOTATION_BINDING_NAME },
        undefined,
      )
      .then(
        () => undefined,
        () => undefined,
      );
  }

  private captureAttach(
    request: BrowserAnnotationAttachRequest,
  ): Promise<boolean> {
    if (!this.isActive()) return Promise.resolve(false);
    if (this.captureInFlight !== null) return this.captureInFlight;
    const capture = this.captureAndAttach(request).finally(() => {
      if (this.captureInFlight === capture) this.captureInFlight = null;
    });
    this.captureInFlight = capture;
    return capture;
  }

  private async captureAndAttach(
    request: BrowserAnnotationAttachRequest,
  ): Promise<boolean> {
    try {
      await this.hideChromeForCapture();
      await this.evaluateRequired(ANNOTATION_WAIT_FOR_PAINT_EXPRESSION, true);
      const viewport = await this.readViewportCssSize();
      const image = await this.webContents.capturePage();
      if (!this.isActive()) return false;
      const pngBytes =
        viewport === null
          ? null
          : cropAnnotationPng(image, request.unionRect, viewport);
      if (pngBytes === null) {
        if (this.isActive()) await this.captureFailed();
        return false;
      }
      const pageUrl = this.webContents.getURL();
      const { counts, droppedElementCount } = deliveredAnnotationCounts(
        request.marks,
        request.elements,
      );
      const payload: BrowserAnnotationAttachPayload = {
        annotationId: `ann-${randomUUID()}`,
        tabId: this.identity.tabId,
        sessionId: this.identity.sessionId,
        origin: originFromPageUrl(pageUrl),
        pageUrl,
        pageTitle: this.webContents.getTitle(),
        capturedAt: Date.now(),
        comment: request.comment,
        counts,
        droppedElementCount,
        elements: [...request.elements],
      };
      const delivered = await this.onAttached({
        targetChatId: request.targetChatId,
        payload,
        pngBytes,
      });
      if (!this.isActive()) return false;
      if (!delivered) {
        await this.captureFailed();
        return false;
      }
      await this.resetAfterAttach();
      return true;
    } catch (err) {
      log.warn("[browser-view] annotation capture failed", {
        error: describeLogError(err),
        webContentsId: this.webContents.id,
      });
      if (this.isActive()) {
        await this.captureFailed();
      }
      return false;
    }
  }

  private async readViewportCssSize(): Promise<{
    readonly width: number;
    readonly height: number;
  } | null> {
    const evaluation = await this.evaluateRaw(
      ANNOTATION_VIEWPORT_SIZE_EXPRESSION,
      false,
    );
    const value = readEvaluateValue(evaluation);
    if (!isRecord(value)) return null;
    const width = value.width;
    const height = value.height;
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) {
      return null;
    }
    if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) {
      return null;
    }
    return { width, height };
  }

  /** Fire-and-forget: a gone world, a detached debugger or a throw is fine. */
  private async evaluateBestEffort(
    expression: string,
    awaitPromise: boolean,
  ): Promise<void> {
    if (this.contextId === null || !this.debugSession.isAttached()) return;
    await this.evaluateRaw(expression, awaitPromise).catch(() => undefined);
  }

  /** Throws unless the overlay confirmed the command with `true`. */
  private async evaluateRequired(
    expression: string,
    awaitPromise: boolean,
  ): Promise<void> {
    const evaluation = await this.evaluateRaw(expression, awaitPromise);
    if (evaluateFailed(evaluation)) {
      throw new Error("annotation overlay command did not confirm");
    }
  }

  /**
   * The two start-up reads go through the curated CDP table so the annotation
   * session decodes `Page.getFrameTree` / `Page.createIsolatedWorld` exactly
   * the way every other consumer does. A malformed reply while the debugger is
   * still attached is reported as the absent-frame / absent-world outcome the
   * caller already handles; losing the debugger keeps rejecting. Only these
   * two reads: they go out as raw commands, past the answers
   * `BrowserDebugSession.dispatchAround` gives itself (a reload).
   */
  private async dispatchCurated(
    command: Extract<
      BrowserCdpCommand,
      { readonly kind: "cdpGetFrameTree" | "cdpCreateIsolatedWorld" }
    >,
  ): Promise<BrowserCdpResult | null> {
    try {
      return await dispatchCuratedCdp(
        (method, params) =>
          this.debugSession.sendCommand(method, params, undefined),
        command,
      );
    } catch (err) {
      if (!this.debugSession.isAttached()) throw err;
      return null;
    }
  }

  private async readMainFrameId(): Promise<string | null> {
    const result = await this.dispatchCurated({ kind: "cdpGetFrameTree" });
    if (result === null || result.kind !== "cdpGetFrameTree" || !result.ok) {
      return null;
    }
    return (
      result.frames.find((frame) => frame.parentFrameId === null)?.frameId ??
      null
    );
  }

  private async readIsolatedWorldContextId(
    frameId: string,
  ): Promise<number | null> {
    const result = await this.dispatchCurated({
      kind: "cdpCreateIsolatedWorld",
      frameId,
      worldName: ANNOTATION_WORLD_NAME,
      grantUniversalAccess: false,
    });
    if (
      result === null ||
      result.kind !== "cdpCreateIsolatedWorld" ||
      !result.ok
    ) {
      return null;
    }
    return result.executionContextId;
  }

  private async evaluateRaw(
    expression: string,
    awaitPromise: boolean,
  ): Promise<unknown> {
    if (this.contextId === null) {
      throw new Error("annotation isolated world is gone");
    }
    if (!this.debugSession.isAttached()) {
      throw new Error("annotation debugger is not attached");
    }
    return this.debugSession.sendCommand(
      "Runtime.evaluate",
      {
        expression,
        contextId: this.contextId,
        returnByValue: true,
        awaitPromise,
      },
      undefined,
    );
  }
}

function racePreserveTimeout(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              "Saving the annotation took too long. The viewport was not changed.",
            ),
          ),
        10_000,
      );
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function evaluateFailed(value: unknown): boolean {
  if (!isRecord(value)) return true;
  if (isRecord(value.exceptionDetails)) return true;
  const result = value.result;
  if (!isRecord(result)) return true;
  return result.value !== true;
}

function readEvaluateValue(value: unknown): unknown {
  if (!isRecord(value)) return null;
  if (isRecord(value.exceptionDetails)) return null;
  const result = value.result;
  if (!isRecord(result)) return null;
  return result.value;
}
