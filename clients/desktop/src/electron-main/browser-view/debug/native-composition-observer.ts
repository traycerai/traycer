import { randomUUID } from "node:crypto";
import {
  dispatchMarkedComposition,
  MARKED_COMPOSITION_WATCH_POLICY_SOURCE,
} from "@traycer/protocol/host/browser/cdp-dispatch";
import type { BrowserCompositionOperation } from "@traycer/protocol/host/browser/composition";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserViewDebugger,
  BrowserViewWebContents,
} from "../browser-view-port";
import { recordValue } from "../guards";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
} from "./browser-debug-session";

export interface NativeCompositionEnd {
  readonly compositionId: number;
  readonly targetToken: string;
  readonly cdpSessionId: string;
  readonly executionContextId: number;
}

export interface NativeCompositionRelay {
  readonly signal: AbortSignal;
  readonly ready: () => void;
  readonly ended: (report: NativeCompositionEnd) => void;
}

export type NativeCompositionTabAcceptance = BrowserViewNativeTabCapability & {
  readonly compositionRelay?: NativeCompositionRelay;
};

export type NativeCompositionCorrelation = Pick<
  NativeCompositionEnd,
  "compositionId" | "targetToken"
>;

type InjectComposition = (send: () => Promise<boolean>) => Promise<boolean>;

interface ObserverDocument {
  readonly contextId: number;
  readonly token: string;
}

interface CompositionWatch {
  readonly composition: NativeCompositionCorrelation;
  readonly nonce: string;
  paused: boolean;
  readonly receive: (nonce: string) => void;
  readonly release: () => Promise<void>;
}

type ObservedGuest = Pick<
  BrowserViewWebContents,
  "debugger" | "isDestroyed" | "on" | "off"
>;
type ObservedAttachment = Pick<
  BrowserDebugSession,
  "acquireBare" | "attachment" | "claimSession" | "isAttached" | "onRenewed"
>;

const INSTALL_TIMEOUT_MS = 2_000;
const DOCUMENT_STARTED = "document-started:";

/**
 * A registration's document-start observer on a dedicated flattened guest
 * session. Its only output is retirement of an exact bound generation.
 */
export class NativeCompositionObserver {
  private readonly bindingName =
    "__traycerComposition_" + randomUUID().replaceAll("-", "");
  private readonly watchName = this.bindingName + "_watch";
  private readonly stopName = this.bindingName + "_stop";
  private readonly ended = new AbortController();
  private childId: string | null = null;
  private document: ObserverDocument | null = null;
  private report: CompositionWatch | null = null;
  private closingDocument: Promise<void> | null = null;
  private readonly lease: BrowserDebugLease;
  private readonly debuggerPort: BrowserViewDebugger;
  private readonly offRenewed: () => void;
  private readonly installation: Promise<void>;
  private readonly ready: Promise<boolean>;
  private rootAttachment: number | null = null;
  private scriptId: string | null = null;

  constructor(
    private readonly guest: ObservedGuest,
    private readonly debug: ObservedAttachment,
    private readonly relay: NativeCompositionRelay,
  ) {
    this.debuggerPort = guest.debugger;
    this.lease = debug.acquireBare();
    relay.signal.addEventListener("abort", this.close, { once: true });
    guest.on("destroyed", this.close);
    guest.on("render-process-gone", this.close);
    this.debuggerPort.on("detach", this.close);
    this.debuggerPort.on("message", this.onMessage);
    this.offRenewed = debug.onRenewed(this.close);
    this.installation = this.install();
    const budget = AbortSignal.any([
      this.ended.signal,
      AbortSignal.timeout(INSTALL_TIMEOUT_MS),
    ]);
    this.ready = untilAborted(this.installation, budget).then(
      () => true,
      () => {
        this.close();
        return false;
      },
    );
  }

  /** Settles before starting the registration's first real navigation. */
  installed(): Promise<boolean> {
    return this.ready;
  }

  async apply(
    composition: NativeCompositionCorrelation,
    operation: BrowserCompositionOperation,
    withFocus: (
      run: (inject: InjectComposition) => Promise<boolean>,
    ) => Promise<boolean>,
  ): Promise<boolean> {
    const document = this.document;
    const childId = this.childId;
    if (
      document === null ||
      childId === null ||
      this.scriptId === null ||
      !this.isCurrent()
    )
      return false;

    return withFocus(async (inject) => {
      if (this.document !== document || !this.isCurrent()) return false;
      if (
        operation.kind === "update" &&
        !(await this.watchUpdate(
          childId,
          document,
          composition,
          operation.text === "",
        ))
      )
        return false;

      const watch =
        operation.kind === "cancel" ? this.watchFor(composition) : this.report;
      if (operation.kind === "cancel") {
        if (watch === null) return false;
        if (
          !(await this.evaluateWatch(childId, document, watch, null, false))
        ) {
          void watch.release();
          return false;
        }
      }
      try {
        const applied = await inject(async () => {
          if (
            this.document !== document ||
            !this.isCurrent() ||
            (operation.kind === "cancel" && this.report !== watch)
          )
            return false;
          // Chromium picks its focused widget. The isolated watch only
          // reports retirement of the editable seen at the first snapshot.
          await dispatchMarkedComposition(
            (method, params) => this.send(method, params, childId),
            operation,
          );
          return true;
        });
        if (!applied || operation.kind !== "update") void watch?.release();
        return applied;
      } catch (error) {
        void watch?.release();
        throw error;
      }
    });
  }

  private async watchUpdate(
    childId: string,
    document: ObserverDocument,
    composition: NativeCompositionCorrelation,
    paused: boolean,
  ): Promise<boolean> {
    const previous = this.watchFor(composition);
    if (previous?.paused === paused) return true;
    if (previous === null) {
      void this.report?.release();
      if (paused) return true;
    }
    const report = previous ?? this.createWatch(childId, document, composition);
    this.report = report;

    // Chromium emits compositionend when clearing the span. A commanded
    // empty update keeps the same logical generation and original editable.
    report.paused = paused;
    if (
      await this.evaluateWatch(
        childId,
        document,
        report,
        paused,
        previous === null,
      )
    )
      return true;
    void report.release();
    return false;
  }

  private watchFor(
    composition: NativeCompositionCorrelation,
  ): CompositionWatch | null {
    const report = this.report;
    return report?.composition.compositionId === composition.compositionId &&
      report.composition.targetToken === composition.targetToken
      ? report
      : null;
  }

  private async evaluateWatch(
    childId: string,
    document: ObserverDocument,
    report: CompositionWatch,
    paused: boolean | null,
    needsWatch: boolean,
  ): Promise<boolean> {
    // Null asks about the same focused node without mutating the watch.
    try {
      const reply = recordValue(
        await untilAborted(
          this.send(
            "Runtime.evaluate",
            {
              expression: `globalThis[${JSON.stringify(this.watchName)}]?.(...${JSON.stringify([document.token, report.nonce, paused, needsWatch])})`,
              contextId: document.contextId,
              returnByValue: true,
            },
            childId,
          ),
          AbortSignal.any([
            this.ended.signal,
            AbortSignal.timeout(INSTALL_TIMEOUT_MS),
          ]),
        ),
      );
      return (
        recordValue(reply?.result)?.value === true &&
        this.document === document &&
        this.report === report &&
        this.isCurrent()
      );
    } catch {
      // An unknown watch evaluation has not issued the input command.
      return false;
    }
  }

  private createWatch(
    childId: string,
    document: ObserverDocument,
    composition: NativeCompositionCorrelation,
  ): CompositionWatch {
    const nonce = randomUUID();
    let released = false;
    const report: CompositionWatch = {
      composition,
      nonce,
      paused: false,
      receive: (received) => {
        if (
          received !== nonce ||
          this.report !== report ||
          this.document !== document ||
          !this.isCurrent()
        )
          return;
        released = true;
        this.report = null;
        this.relay.ended({
          ...composition,
          cdpSessionId: childId,
          executionContextId: document.contextId,
        });
      },
      release: async () => {
        if (released) return;
        released = true;
        if (this.report === report) this.report = null;
        await this.releaseRendererWatch(childId, document, nonce);
      },
    };
    return report;
  }

  close = (): void => {
    if (this.ended.signal.aborted) return;
    this.ended.abort();
    void this.report?.release();
    if (this.document !== null && this.childId !== null) {
      this.stopClosingDocument(this.childId, this.document);
    }
    this.document = null;
    this.relay.signal.removeEventListener("abort", this.close);
    this.guest.off("destroyed", this.close);
    this.guest.off("render-process-gone", this.close);
    this.debuggerPort.off("detach", this.close);
    this.offRenewed();
    void this.detachChild().catch(() => undefined);
  };

  private onMessage = (
    _event: unknown,
    method: unknown,
    raw: unknown,
    actualSessionId: unknown,
  ): void => {
    const params = recordValue(raw);
    if (params === null || !this.rootStillAttached()) return;
    if (
      method === "Target.detachedFromTarget" &&
      this.childId !== null &&
      params.sessionId === this.childId
    ) {
      this.childId = null;
      this.close();
      return;
    }
    if (this.childId === null || actualSessionId !== this.childId) return;
    if (
      method === "Runtime.executionContextsCleared" ||
      (method === "Runtime.executionContextDestroyed" &&
        params.executionContextId === this.document?.contextId)
    ) {
      this.document = null;
      void this.report?.release();
      return;
    }
    if (method !== "Runtime.bindingCalled" || params.name !== this.bindingName)
      return;
    const contextId = params.executionContextId;
    if (
      typeof contextId !== "number" ||
      !Number.isSafeInteger(contextId) ||
      contextId < 0
    )
      return;
    const payload = params.payload;
    if (typeof payload !== "string") return;
    if (payload.startsWith(DOCUMENT_STARTED)) {
      const token = payload.slice(DOCUMENT_STARTED.length);
      if (!/^[0-9a-f]{32}$/.test(token)) return;
      const document = { contextId, token };
      if (!this.isCurrent()) {
        this.stopClosingDocument(this.childId, document);
        return;
      }
      void this.report?.release();
      this.document = document;
      if (this.scriptId !== null) this.relay.ready();
    } else if (this.isCurrent() && contextId === this.document?.contextId) {
      this.report?.receive(payload);
    }
  };

  private async install(): Promise<void> {
    await this.lease.ready();
    this.rootAttachment = this.debug.attachment();
    const target = recordValue(
      await this.send("Target.getTargetInfo", {}, undefined),
    );
    const targetId = recordValue(target?.targetInfo)?.targetId;
    if (typeof targetId !== "string")
      throw new Error("Guest target unavailable");
    const attachment = recordValue(
      await this.send(
        "Target.attachToTarget",
        { targetId, flatten: true },
        undefined,
      ),
    );
    const childId = attachment?.sessionId;
    if (typeof childId !== "string" || childId === "" || childId.length > 256)
      throw new Error("Guest observer session unavailable");
    if (!this.isCurrent()) {
      if (this.rootStillAttached()) {
        void this.debuggerPort
          .sendCommand(
            "Target.detachFromTarget",
            { sessionId: childId },
            undefined,
          )
          .catch(() => undefined);
      }
      throw new Error("Guest observer ended during child attachment");
    }
    this.childId = childId;
    this.debug.claimSession(childId);
    // Registration can succeed without the Page agent's document-start hook.
    await this.send("Page.enable", {}, childId);
    await this.send("Runtime.enable", {}, childId);
    await this.send(
      "Runtime.addBinding",
      { name: this.bindingName, executionContextName: this.bindingName },
      childId,
    );
    const installed = recordValue(
      await this.send(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source: this.source(),
          worldName: this.bindingName,
          runImmediately: false,
        },
        childId,
      ),
    );
    if (typeof installed?.identifier !== "string")
      throw new Error("Document-start observer unavailable");
    if (
      this.ended.signal.aborted &&
      this.childId === null &&
      this.rootStillAttached()
    ) {
      // A script registration reply may outlast the child teardown budget.
      await this.debuggerPort
        .sendCommand(
          "Page.removeScriptToEvaluateOnNewDocument",
          { identifier: installed.identifier },
          childId,
        )
        .catch(() => undefined);
      return;
    }
    this.scriptId = installed.identifier;
  }

  private source(): string {
    return `(() => {
      if (window !== window.top) return;
      const emit = globalThis[${JSON.stringify(this.bindingName)}];
      if (typeof emit !== "function") return;
      const documentToken = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("");
      const { activeEditable, canResume, observesEnd } = ${MARKED_COMPOSITION_WATCH_POLICY_SOURCE};
      let watch = null;
      const end = (event) => {
        if (!watch || !observesEnd(watch.target, watch.paused, event)) return;
        const { nonce } = watch;
        watch = null;
        emit(nonce);
      };
      Object.defineProperty(globalThis, ${JSON.stringify(this.watchName)}, {
        configurable: true,
        value(token, nonce, paused, needsWatch) {
          if (token !== documentToken) return false;
          if (watch?.nonce === nonce) {
            if (paused === null) return canResume(watch.target);
            if (!paused && !canResume(watch.target)) return false;
            watch.paused = paused;
            return true;
          }
          if (!needsWatch || paused === null) return false;
          const target = activeEditable();
          if (!target) return false;
          watch = { nonce, paused, target };
          return true;
        },
      });
      Object.defineProperty(globalThis, ${JSON.stringify(this.stopName)}, {
        configurable: true,
        value(token, nonce) {
          if (token !== documentToken) return;
          if (nonce !== null) {
            if (watch?.nonce === nonce) watch = null;
            return;
          }
          watch = null;
          window.removeEventListener("compositionend", end, true);
          delete globalThis[${JSON.stringify(this.watchName)}];
          delete globalThis[${JSON.stringify(this.stopName)}];
        },
      });
      window.addEventListener("compositionend", end, true);
      emit(${JSON.stringify(DOCUMENT_STARTED)} + documentToken);
    })();`;
  }

  private async releaseRendererWatch(
    childId: string,
    document: ObserverDocument,
    nonce: string | null,
  ): Promise<void> {
    if (childId !== this.childId || !this.rootStillAttached()) return;
    try {
      await untilAborted(
        this.debuggerPort.sendCommand(
          "Runtime.evaluate",
          {
            expression: `globalThis[${JSON.stringify(this.stopName)}]?.(...${JSON.stringify([document.token, nonce])})`,
            contextId: document.contextId,
          },
          childId,
        ),
        AbortSignal.timeout(INSTALL_TIMEOUT_MS),
      );
    } catch {
      // The exact document or child can already be gone.
    }
  }

  private stopClosingDocument(
    childId: string,
    document: ObserverDocument,
  ): void {
    // Commands can settle out of order even on the same child.
    this.closingDocument = Promise.all([
      this.closingDocument,
      this.releaseRendererWatch(childId, document, null),
    ]).then(() => undefined);
  }

  private async detachChild(): Promise<void> {
    try {
      const deadline = AbortSignal.timeout(INSTALL_TIMEOUT_MS);
      // Let outstanding setup settle before retiring the child. The root
      // attachment owns any command Electron still has after the deadline.
      await untilAborted(this.installation, deadline).catch(() => undefined);
      const sessionId = this.childId;
      if (sessionId === null || !this.rootStillAttached()) return;
      const debuggerPort = this.debuggerPort;
      const cleanup = [
        debuggerPort.sendCommand(
          "Runtime.removeBinding",
          { name: this.bindingName },
          sessionId,
        ),
      ];
      if (this.scriptId !== null) {
        cleanup.push(
          debuggerPort.sendCommand(
            "Page.removeScriptToEvaluateOnNewDocument",
            { identifier: this.scriptId },
            sessionId,
          ),
        );
      }
      await untilAborted(Promise.allSettled(cleanup), deadline).catch(
        () => undefined,
      );
      let drained: Promise<void> | null = null;
      while (!deadline.aborted && this.closingDocument !== drained) {
        drained = this.closingDocument;
        if (drained !== null)
          await untilAborted(drained, deadline).catch(() => undefined);
      }
      if (this.childId === sessionId && this.rootStillAttached()) {
        void debuggerPort
          .sendCommand("Target.detachFromTarget", { sessionId }, undefined)
          .catch(() => undefined);
      }
    } finally {
      this.childId = null;
      this.debuggerPort.off("message", this.onMessage);
      this.lease.release();
    }
  }

  private rootStillAttached(): boolean {
    return (
      !this.guest.isDestroyed() &&
      this.debug.isAttached() &&
      this.debug.attachment() === this.rootAttachment
    );
  }

  private isCurrent(): boolean {
    return (
      !this.ended.signal.aborted &&
      !this.relay.signal.aborted &&
      this.rootStillAttached()
    );
  }

  private send(
    method: string,
    params: Record<string, unknown>,
    childId: string | undefined,
  ): Promise<unknown> {
    if (!this.isCurrent())
      return Promise.reject(new Error("Guest observer ended"));
    return this.debuggerPort.sendCommand(method, params, childId);
  }
}
