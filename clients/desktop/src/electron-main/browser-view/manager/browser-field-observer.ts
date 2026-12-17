import {
  BROWSER_FIELD_READER_BINDING,
  BROWSER_FIELD_READER_SOURCE,
  BROWSER_FIELD_READER_OBSERVE,
  BROWSER_FIELD_READER_START,
  BROWSER_FIELD_READER_STOP,
  BROWSER_FIELD_READER_WORLD,
  browserFieldReaderSampleSchema,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
  BrowserFieldEditResult,
} from "../debug/browser-debug-session";
import type { BrowserCdpTextEditOperation } from "@traycer/protocol/host/browser/cdp-contracts";
import { isRecord } from "../guards";
import {
  type BrowserInputDispatch,
  BrowserInputTurn,
  inheritInputDeadline,
  remainingInputTime,
  waitForInputBudget,
} from "./browser-input-turn";

// One initial observation and one edit can each outlive a superseding
// activation. Allow their replacements without accumulating abandoned CDP calls.
const MAX_PENDING_OBSERVATIONS = 4;
const FINAL_READER_STOP_TIMEOUT_MS = 1_000;

interface FieldSubscriber {
  enabled: boolean;
  readonly sample: (
    sample: BrowserFieldReaderSample,
    observationGeneration: number,
  ) => void;
  readonly ready: (supported: boolean) => void;
  /** `quiet`: not ready until the reader attaches again. */
  readiness: "pending" | "supported" | "quiet" | "unsupported";
  lastDocumentToken: string | null;
  lastSampleSeq: number;
  activation: number;
  observationGeneration: number | null;
  awaitingInitial: boolean;
  held: BrowserFieldReaderSample | null;
}

interface ReaderStart {
  readonly context: number;
  readonly attachment: number;
  stopRequested: boolean;
}

export interface BrowserFieldSubscription {
  setEnabled(enabled: boolean, observationGeneration: number): void;
  release(): void;
}

/** One isolated reader per guest, shared by all of its native captures. */
export class BrowserFieldObserver {
  private readonly subscribers = new Set<FieldSubscriber>();
  private lease: BrowserDebugLease | null = null;
  private unlistenBinding: (() => void) | null = null;
  private unlistenRenewed: (() => void) | null = null;
  private context: number | null = null;
  private contextAttachment: number | null = null;
  private generation = 0;
  private controlGeneration = 0;
  private readonly invalidated = new Set<() => void>();
  private readonly inputTurn = new BrowserInputTurn();
  private work: Promise<void> = Promise.resolve();
  private installed = false;
  /**
   * The reader failed after it worked. Until it attaches again (`reset`), it
   * sends no sample and every field command is refused.
   */
  private quiet = false;
  private running = false;
  private navigating = false;
  private initialObservation: AbortController | null = null;
  private pendingObservations = 0;
  private refreshOnSettlement = false;
  private readonly starts = new Set<ReaderStart>();
  private readonly stops = new Map<string, Promise<void>>();

  constructor(private readonly session: BrowserDebugSession) {}

  subscribe(
    sample: (
      sample: BrowserFieldReaderSample,
      observationGeneration: number,
    ) => void,
    ready: (supported: boolean) => void,
  ): BrowserFieldSubscription {
    const subscriber: FieldSubscriber = {
      enabled: false,
      sample,
      ready,
      readiness: "pending",
      lastDocumentToken: null,
      lastSampleSeq: -1,
      activation: 0,
      observationGeneration: null,
      awaitingInitial: false,
      held: null,
    };
    this.subscribers.add(subscriber);
    if (this.lease === null) {
      try {
        this.lease = this.session.acquire();
      } catch (error) {
        this.subscribers.delete(subscriber);
        throw error;
      }
      this.unlistenBinding = this.session.onBindingCalled((params) =>
        this.onBinding(params),
      );
      this.unlistenRenewed = this.session.onRenewed(() => this.reset());
      this.reset();
    } else if (this.installed) {
      queueMicrotask(() => {
        if (
          this.subscribers.has(subscriber) &&
          this.installed &&
          subscriber.readiness === "pending"
        ) {
          subscriber.readiness = "supported";
          subscriber.ready(true);
        }
      });
    } else {
      this.schedule();
    }
    return {
      setEnabled: (enabled, observationGeneration) => {
        if (!this.subscribers.has(subscriber)) return;
        if (
          subscriber.enabled === enabled &&
          (!enabled ||
            subscriber.observationGeneration === observationGeneration)
        ) {
          if (enabled) this.schedule();
          return;
        }
        const hadEnabled = this.hasEnabledSubscriber();
        if (subscriber.enabled) this.initialObservation?.abort();
        subscriber.enabled = enabled;
        subscriber.observationGeneration = enabled
          ? observationGeneration
          : null;
        subscriber.activation += 1;
        subscriber.awaitingInitial = enabled;
        subscriber.held = null;
        const hasEnabled = this.hasEnabledSubscriber();
        if (hadEnabled !== hasEnabled) {
          this.controlGeneration += 1;
          this.signalInvalidated();
        }
        if (!hasEnabled) this.stopCurrentReader();
        this.schedule();
      },
      release: () => {
        const hadEnabled = this.hasEnabledSubscriber();
        if (!this.subscribers.delete(subscriber)) return;
        if (subscriber.enabled) this.initialObservation?.abort();
        const hasEnabled = this.hasEnabledSubscriber();
        if (hadEnabled !== hasEnabled) {
          this.controlGeneration += 1;
          this.signalInvalidated();
        }
        if (!hasEnabled) this.stopCurrentReader();
        if (this.subscribers.size === 0) {
          // A START can still be awaiting its reply. Its STOP is already sent;
          // do not let that reply hold final teardown indefinitely.
          this.generation += 1;
          this.signalInvalidated();
          this.work = Promise.resolve();
        }
        this.schedule();
      },
    };
  }

  navigationStarted(): void {
    this.stopCurrentReader();
    this.navigating = true;
    this.generation += 1;
    this.signalInvalidated();
    this.context = null;
    this.contextAttachment = null;
    this.running = false;
  }

  navigationSettled(): void {
    this.navigating = false;
    this.reset();
  }

  private reset(): void {
    for (const subscriber of this.subscribers) {
      if (subscriber.enabled) {
        subscriber.awaitingInitial = true;
        subscriber.held = null;
      }
    }
    this.context = null;
    this.contextAttachment = null;
    this.installed = false;
    this.quiet = false;
    this.running = false;
    this.generation += 1;
    this.signalInvalidated();
    this.work = Promise.resolve();
    this.schedule();
  }

  private schedule(): void {
    const generation = this.generation;
    this.work = this.work
      .then(() => this.reconcile(generation))
      .catch(() => {
        if (generation !== this.generation) return;
        let worked = false;
        for (const subscriber of this.subscribers) {
          if (subscriber.readiness === "supported") {
            worked = true;
            subscriber.readiness = "quiet";
            subscriber.ready(false);
          } else if (subscriber.readiness === "pending") {
            subscriber.readiness = "unsupported";
            subscriber.ready(false);
          }
        }
        if (worked) this.quietUntilAttached();
      });
  }

  /**
   * A reader failure is the reader's alone, never the capture's: the reader
   * announces not ready, stops for this document, sends no sample, and every
   * field command is refused, so the host falls back to keys. The next
   * document, or a fresh attachment, attaches it again (`reset`) and announces
   * ready again.
   */
  private quietUntilAttached(): void {
    this.stopCurrentReader();
    this.quiet = true;
    this.context = null;
    this.contextAttachment = null;
    this.installed = false;
    this.running = false;
    this.generation += 1;
    this.signalInvalidated();
  }

  private async reconcile(generation: number): Promise<void> {
    const lease = this.lease;
    if (lease === null || generation !== this.generation) return;
    if (this.subscribers.size === 0) {
      this.stopCurrentReader();
      if (this.stops.size > 0) {
        const timeout = Promise.withResolvers<void>();
        const timer = setTimeout(
          () => timeout.resolve(),
          FINAL_READER_STOP_TIMEOUT_MS,
        );
        try {
          while (this.stops.size > 0) {
            const stopped = await Promise.race([
              Promise.all(this.stops.values()).then(() => true),
              timeout.promise.then(() => false),
            ]);
            if (!stopped) {
              if (generation === this.generation && this.subscribers.size === 0)
                this.session.renewIfSoleLease();
              break;
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
      if (this.subscribers.size !== 0 || generation !== this.generation) return;
      this.running = false;
      this.unlistenBinding?.();
      this.unlistenRenewed?.();
      this.unlistenBinding = null;
      this.unlistenRenewed = null;
      this.lease = null;
      lease.release();
      return;
    }
    if (this.quiet) {
      for (const subscriber of this.subscribers) {
        if (subscriber.readiness !== "pending") continue;
        subscriber.readiness = "quiet";
        subscriber.ready(false);
      }
      return;
    }
    await lease.ready();
    if (
      generation !== this.generation ||
      this.lease !== lease ||
      this.navigating
    )
      return;
    if (this.context === null) {
      await this.session.sendCommand(
        "Runtime.addBinding",
        {
          name: BROWSER_FIELD_READER_BINDING,
          executionContextName: BROWSER_FIELD_READER_WORLD,
        },
        undefined,
      );
      const tree = await this.session.sendCommand(
        "Page.getFrameTree",
        {},
        undefined,
      );
      if (
        !isRecord(tree) ||
        !isRecord(tree.frameTree) ||
        !isRecord(tree.frameTree.frame) ||
        typeof tree.frameTree.frame.id !== "string"
      )
        throw new Error("The top frame is unavailable");
      const world = await this.session.sendCommand(
        "Page.createIsolatedWorld",
        {
          frameId: tree.frameTree.frame.id,
          worldName: BROWSER_FIELD_READER_WORLD,
        },
        undefined,
      );
      if (!isRecord(world) || typeof world.executionContextId !== "number")
        throw new Error("The field reader world is unavailable");
      const context = world.executionContextId;
      const installed = await this.session.sendCommand(
        "Runtime.evaluate",
        {
          contextId: context,
          expression: BROWSER_FIELD_READER_SOURCE,
        },
        undefined,
      );
      if (isRecord(installed) && installed.exceptionDetails !== undefined)
        throw new Error("The field reader could not be installed");
      if (generation !== this.generation || this.lease !== lease) return;
      this.context = context;
      this.contextAttachment = this.session.attachment();
      this.installed = true;
      for (const subscriber of this.subscribers) {
        if (
          subscriber.readiness !== "pending" &&
          subscriber.readiness !== "quiet"
        )
          continue;
        subscriber.readiness = "supported";
        subscriber.ready(true);
      }
    }
    const enabled = [...this.subscribers].some(
      (subscriber) => subscriber.enabled,
    );
    if (this.context === null) return;
    if (enabled && this.running) {
      await this.publishCurrent(this.context, generation);
      return;
    }
    const context = this.context;
    const attachment = this.contextAttachment;
    if (attachment === null) return;
    if (!enabled && !this.running) {
      const pending = this.stops.get(this.readerKey(context));
      if (pending !== undefined) await pending;
      return;
    }
    if (!enabled) {
      await this.stopReader(context, attachment);
      if (generation === this.generation && this.context === context)
        this.running = false;
      return;
    }
    const priorStop = this.stops.get(this.readerKey(context));
    if (priorStop !== undefined) await priorStop;
    if (
      generation !== this.generation ||
      this.context !== context ||
      this.contextAttachment !== attachment ||
      !this.hasEnabledSubscriber()
    )
      return;
    const start: ReaderStart = { context, attachment, stopRequested: false };
    this.starts.add(start);
    let transition: unknown;
    try {
      transition = await this.session.sendCommand(
        "Runtime.evaluate",
        {
          contextId: context,
          expression: BROWSER_FIELD_READER_START,
        },
        undefined,
      );
    } catch (error) {
      if (start.stopRequested || generation !== this.generation) return;
      throw error;
    } finally {
      this.starts.delete(start);
    }
    if (start.stopRequested || generation !== this.generation) return;
    if (isRecord(transition) && transition.exceptionDetails !== undefined)
      throw new Error("The field reader could not change observation");
    this.running = true;
    if (this.hasEnabledSubscriber())
      await this.publishCurrent(context, generation);
  }

  private readerKey(context: number): string {
    // An externally owned debugger can survive our lease release, which
    // changes the session generation without retiring its isolated world.
    return `${context}`;
  }

  private stopCurrentReader(): void {
    const context = this.context;
    const attachment = this.contextAttachment;
    if (context === null || attachment === null) return;
    const starting = [...this.starts].some(
      (start) => start.context === context && start.attachment === attachment,
    );
    if (!this.running && !starting) return;
    void this.stopReader(context, attachment);
    this.running = false;
  }

  private stopReader(context: number, attachment: number): Promise<void> {
    for (const start of this.starts) {
      if (start.context === context && start.attachment === attachment)
        start.stopRequested = true;
    }
    const key = this.readerKey(context);
    const existing = this.stops.get(key);
    if (existing !== undefined) return existing;
    if (this.session.attachment() !== attachment) return Promise.resolve();
    const stopped = this.session.stopFieldReader(
      context,
      BROWSER_FIELD_READER_STOP,
    );
    this.stops.set(key, stopped);
    void stopped.then(() => {
      if (this.stops.get(key) === stopped) this.stops.delete(key);
    });
    return stopped;
  }

  private async observe(
    context: number,
  ): Promise<BrowserFieldReaderSample | null> {
    if (this.pendingObservations >= MAX_PENDING_OBSERVATIONS) return null;
    this.pendingObservations += 1;
    try {
      // Logical lease renewal can abandon a live debugger command. Count it
      // until its actual reply or physical retirement, even after our deadline.
      const response = await this.session.sendMutatingCommand(
        "Runtime.evaluate",
        {
          contextId: context,
          expression: BROWSER_FIELD_READER_OBSERVE,
          awaitPromise: true,
          returnByValue: true,
        },
        undefined,
      );
      if (
        !isRecord(response) ||
        response.exceptionDetails !== undefined ||
        !isRecord(response.result)
      )
        return null;
      const sample = browserFieldReaderSampleSchema.safeParse(
        response.result.value,
      );
      if (!sample.success)
        throw new Error("The field reader returned an invalid sample");
      return sample.data;
    } finally {
      this.pendingObservations -= 1;
      if (this.refreshOnSettlement) {
        this.refreshOnSettlement = false;
        if (this.hasEnabledSubscriber()) this.schedule();
      }
    }
  }

  private async publishCurrent(
    context: number,
    generation: number,
  ): Promise<void> {
    // A superseded activation can still have a promise inside Chromium.
    // Coalesce backpressure into one fresh observation for the current recipients.
    this.refreshOnSettlement =
      this.pendingObservations >= MAX_PENDING_OBSERVATIONS;
    if (this.refreshOnSettlement) return;
    const recipients = [...this.subscribers]
      .filter((subscriber) => subscriber.enabled)
      .map((subscriber) => ({ subscriber, activation: subscriber.activation }));
    const observation = new AbortController();
    this.initialObservation = observation;
    let sample: BrowserFieldReaderSample;
    try {
      const result = await waitForInputBudget(
        observation,
        observation.signal,
        () => this.observe(context),
      );
      if (
        generation !== this.generation ||
        this.context !== context ||
        observation.signal.aborted
      )
        return;
      if (result.kind === "expired") {
        // A single unanswered command must not strand a working reader.
        // The next pass waits for the next tick or parks at the raw-call cap.
        this.schedule();
        return;
      }
      if (result.value === null)
        throw new Error("The initial field observation is unavailable");
      sample = result.value;
    } finally {
      if (this.initialObservation === observation)
        this.initialObservation = null;
    }
    for (const { subscriber, activation } of recipients) {
      if (
        this.subscribers.has(subscriber) &&
        subscriber.activation === activation
      )
        this.deliverRead(subscriber, sample);
    }
  }

  async apply(
    operation: BrowserCdpTextEditOperation,
    ensureAllowed: () => void,
    withFocus: BrowserInputDispatch,
  ): Promise<BrowserFieldEditResult> {
    const guard = (): void => {
      if (remainingInputTime(guard) <= 0)
        throw new Error("The input expired before it was sent.");
      ensureAllowed();
    };
    inheritInputDeadline(ensureAllowed, guard);
    const generation = this.generation;
    const controlGeneration = this.controlGeneration;
    const waiting = new AbortController();
    const cancel = (): void => waiting.abort();
    this.invalidated.add(cancel);
    let release: (() => void) | null;
    try {
      release = await this.inputTurn.acquire(
        {},
        remainingInputTime(guard),
        waiting.signal,
      );
    } finally {
      this.invalidated.delete(cancel);
    }
    if (release === null) return { outcome: "target-changed", sample: null };
    try {
      if (
        remainingInputTime(guard) <= 0 ||
        generation !== this.generation ||
        controlGeneration !== this.controlGeneration
      )
        return { outcome: "target-changed", sample: null };
      return await this.applyInTurn(operation, guard, withFocus);
    } finally {
      release();
    }
  }

  private async applyInTurn(
    operation: BrowserCdpTextEditOperation,
    ensureAllowed: () => void,
    withFocus: BrowserInputDispatch,
  ): Promise<BrowserFieldEditResult> {
    const beforeGeneration = this.generation;
    const beforeControl = this.controlGeneration;
    const waiting = new AbortController();
    const cancel = (): void => waiting.abort();
    this.invalidated.add(cancel);
    let ready: { kind: "completed"; value: void } | { kind: "expired" };
    try {
      ready = await waitForInputBudget(
        ensureAllowed,
        waiting.signal,
        () => this.work,
      );
    } finally {
      this.invalidated.delete(cancel);
    }
    if (
      ready.kind === "expired" ||
      beforeGeneration !== this.generation ||
      beforeControl !== this.controlGeneration
    )
      return { outcome: "target-changed", sample: null };
    const context = this.context;
    const attachment = this.contextAttachment;
    const generation = this.generation;
    const controlGeneration = this.controlGeneration;
    const cancelling =
      operation.kind === "edit" &&
      operation.replaceComposing &&
      operation.composing &&
      operation.text === "" &&
      operation.deleteBefore === 0 &&
      operation.deleteAfter === 0;
    if (
      context === null ||
      attachment === null ||
      this.session.attachment() !== attachment ||
      (!cancelling && !this.hasEnabledSubscriber())
    )
      return { outcome: "target-changed", sample: null };
    const current = (): boolean =>
      this.context === context &&
      this.generation === generation &&
      this.session.attachment() === attachment &&
      this.controlGeneration === controlGeneration &&
      (cancelling || this.hasEnabledSubscriber());
    const identity = {
      documentToken: operation.documentToken,
      targetToken: operation.targetToken,
    };
    const matches = async (
      requirePrepared: boolean,
    ): Promise<boolean | null> => {
      const match = await this.session.sendMutatingCommand(
        "Runtime.evaluate",
        {
          contextId: context,
          expression: `globalThis.traycerFieldReader?.matches(${JSON.stringify(requirePrepared ? { ...identity, requirePrepared: true } : identity)})`,
          returnByValue: true,
        },
        undefined,
      );
      if (
        !current() ||
        !isRecord(match) ||
        match.exceptionDetails !== undefined ||
        !isRecord(match.result) ||
        typeof match.result.value !== "boolean"
      )
        return null;
      return match.result.value;
    };
    const result = async (
      outcome: "applied" | "target-changed",
    ): Promise<BrowserFieldEditResult> => {
      const unavailable = {
        outcome: operation.kind === "read" ? "target-changed" : outcome,
        sample: null,
      } as const;
      if (!current() || !this.hasEnabledSubscriber()) return unavailable;
      const observation = new AbortController();
      const invalidate = (): void => observation.abort();
      this.invalidated.add(invalidate);
      try {
        ensureAllowed();
        const result = await waitForInputBudget(
          ensureAllowed,
          observation.signal,
          () => this.observe(context),
        );
        if (!current() || result.kind === "expired" || result.value === null)
          return unavailable;
        ensureAllowed();
        return { outcome, sample: result.value };
      } catch (error) {
        // Input has settled. A missing observation cannot undo its effect.
        if (operation.kind !== "read" && outcome === "applied")
          return unavailable;
        throw error;
      } finally {
        this.invalidated.delete(invalidate);
      }
    };
    if (operation.kind === "read") {
      // The next full observation classifies the field and supplies its
      // identity in one frame. A separate matches() could change reader
      // state even after an abandoned evaluation finally runs.
      const snapshot = await result("applied");
      if (
        snapshot.sample !== null &&
        (snapshot.sample.documentToken !== identity.documentToken ||
          snapshot.sample.targetToken !== identity.targetToken ||
          snapshot.sample.mode !== "mirrored")
      )
        return { ...snapshot, outcome: "target-changed" };
      return snapshot;
    }
    // The observer turn orders edits in this guest. Only selection, final
    // target validation and native input need to borrow the window's focus.
    const outcome = await withFocus(
      async (): Promise<"applied" | "target-changed" | "refused"> => {
        if (!current()) return "target-changed";
        if (cancelling) {
          const matched = await matches(false);
          if (matched === false) return "refused";
          if (matched === null) return "target-changed";
          ensureAllowed();
          await this.session.sendMutatingCommand(
            "Input.imeSetComposition",
            {
              text: "",
              selectionStart: 0,
              selectionEnd: 0,
            },
            undefined,
          );
          return current() ? "applied" : "target-changed";
        }
        if (operation.kind === "select") {
          ensureAllowed();
          const selected = await this.session.sendMutatingCommand(
            "Runtime.evaluate",
            {
              contextId: context,
              expression: `globalThis.traycerFieldReader?.setSelection(${JSON.stringify(operation)})`,
              returnByValue: true,
            },
            undefined,
          );
          return current() &&
            isRecord(selected) &&
            isRecord(selected.result) &&
            selected.result.value === true
            ? "applied"
            : "target-changed";
        }
        const selection = {
          documentToken: operation.documentToken,
          targetToken: operation.targetToken,
          deleteBefore: operation.deleteBefore,
          deleteAfter: operation.deleteAfter,
          replaceComposing: operation.replaceComposing,
          expectedSelection: operation.expectedSelection,
        };
        ensureAllowed();
        const prepared = await this.session.sendMutatingCommand(
          "Runtime.evaluate",
          {
            contextId: context,
            expression: `globalThis.traycerFieldReader?.prepareEdit(${JSON.stringify(selection)})`,
            returnByValue: true,
          },
          undefined,
        );
        if (
          !current() ||
          !isRecord(prepared) ||
          prepared.exceptionDetails !== undefined ||
          !isRecord(prepared.result) ||
          typeof prepared.result.value !== "boolean"
        )
          return "target-changed";
        if (!prepared.result.value) return "refused";
        const matched = await matches(true);
        if (matched === false) return "refused";
        if (matched === null) return "target-changed";
        if (operation.composing) {
          ensureAllowed();
          await this.session.sendMutatingCommand(
            "Input.imeSetComposition",
            {
              text: operation.text,
              selectionStart: operation.text.length,
              selectionEnd: operation.text.length,
            },
            undefined,
          );
        } else if (
          operation.text !== "" ||
          operation.deleteBefore !== 0 ||
          operation.deleteAfter !== 0 ||
          operation.replaceComposing
        ) {
          ensureAllowed();
          await this.session.sendMutatingCommand(
            "Input.insertText",
            { text: operation.text },
            undefined,
          );
        }
        return current() ? "applied" : "target-changed";
      },
    );
    if (outcome !== "refused") return result(outcome);
    const refused = await result("target-changed");
    if (
      current() &&
      operation.kind === "edit" &&
      (refused.sample !== null || (cancelling && !this.hasEnabledSubscriber()))
    )
      return { ...refused, compositionNotSent: true };
    return refused;
  }

  private hasEnabledSubscriber(): boolean {
    return [...this.subscribers].some((subscriber) => subscriber.enabled);
  }

  private signalInvalidated(): void {
    this.refreshOnSettlement = false;
    this.initialObservation?.abort();
    for (const resolve of this.invalidated) resolve();
    this.invalidated.clear();
  }

  private onBinding(params: Record<string, unknown>): void {
    if (
      params.name !== BROWSER_FIELD_READER_BINDING ||
      this.context === null ||
      params.executionContextId !== this.context ||
      typeof params.payload !== "string" ||
      params.payload.length > 65536
    )
      return;
    try {
      const parsed = browserFieldReaderSampleSchema.safeParse(
        JSON.parse(params.payload),
      );
      if (!parsed.success) return;
      for (const subscriber of this.subscribers)
        this.deliverBinding(subscriber, parsed.data);
    } catch {
      // Invalid binding payloads do not become field observations.
    }
  }

  private deliverRead(
    subscriber: FieldSubscriber,
    sample: BrowserFieldReaderSample,
  ): void {
    const held = subscriber.held;
    subscriber.held = null;
    if (held !== null && held.documentToken !== sample.documentToken) {
      // The order of samples from different documents is not comparable.
      this.schedule();
      return;
    }
    subscriber.awaitingInitial = false;
    this.deliver(subscriber, sample);
    if (held !== null && held.sampleSeq > sample.sampleSeq)
      this.deliver(subscriber, held);
  }

  private deliverBinding(
    subscriber: FieldSubscriber,
    sample: BrowserFieldReaderSample,
  ): void {
    if (!subscriber.enabled) return;
    if (
      !subscriber.awaitingInitial &&
      subscriber.lastDocumentToken !== null &&
      subscriber.lastDocumentToken !== sample.documentToken
    ) {
      subscriber.awaitingInitial = true;
      subscriber.held = sample;
      this.schedule();
      return;
    }
    if (subscriber.awaitingInitial) {
      const held = subscriber.held;
      if (
        held === null ||
        held.documentToken !== sample.documentToken ||
        sample.sampleSeq > held.sampleSeq
      )
        subscriber.held = sample;
      return;
    }
    this.deliver(subscriber, sample);
  }

  private deliver(
    subscriber: FieldSubscriber,
    sample: BrowserFieldReaderSample,
  ): void {
    if (!subscriber.enabled) return;
    if (
      subscriber.lastDocumentToken === sample.documentToken &&
      sample.sampleSeq <= subscriber.lastSampleSeq
    )
      return;
    subscriber.lastDocumentToken = sample.documentToken;
    subscriber.lastSampleSeq = sample.sampleSeq;
    if (subscriber.observationGeneration !== null)
      subscriber.sample(sample, subscriber.observationGeneration);
  }
}
