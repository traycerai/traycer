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
import { caretAfterKeys, type TextPlace } from "../debug/typed-word";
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
/** How long a question sent just before a load started may still take. */
const LATE_ANSWER_MS = 50;
/**
 * How long after it was sent a question may still act on the page's
 * selection. A question that waited for a load reaches the old page once the
 * load is cancelled, long after it was given up. It is given up
 * `LATE_ANSWER_MS` after it was sent at the earliest; the rest is for the
 * answer's way back.
 */
const QUESTION_ACTS_FOR_MS = LATE_ANSWER_MS / 2;
/** A page stops counting as busy at its first answer in time this long after its last late one. */
const PAGE_RUNS_LATE_FOR_MS = 1_000;

type TextEdit = Extract<BrowserCdpTextEditOperation, { readonly kind: "edit" }>;

interface FieldIdentity {
  readonly documentToken: string;
  readonly targetToken: string | null;
}

/** Text for the caret: it replaces and deletes nothing. */
function insertsOnly(edit: TextEdit): boolean {
  return (
    !edit.replaceComposing &&
    edit.deleteBefore === 0 &&
    edit.deleteAfter === 0 &&
    edit.expectedSelection?.start === edit.expectedSelection?.end
  );
}

/** Ends the open composition and leaves nothing of it. */
function cancelsComposition(edit: TextEdit): boolean {
  return (
    edit.replaceComposing &&
    edit.composing &&
    edit.text === "" &&
    edit.deleteBefore === 0 &&
    edit.deleteAfter === 0
  );
}

/** Where an edit goes once the page has prepared it. */
function preparedPlace(edit: TextEdit): TextPlace {
  if (edit.replaceComposing) return "open word";
  if (edit.deleteBefore > 0) return { selected: "Backspace" };
  return edit.deleteAfter > 0 ? { selected: "Delete" } : "caret";
}

/**
 * Where an edit goes with the page unasked: over what `field` has selected, or
 * over the text before its caret. The edit counts from the selection's end, as
 * the page's own reader does, and names the selection only where the viewer
 * sees part of it. `null` where the field does not show what the edit was made
 * against.
 */
function placeIn(
  field: BrowserFieldReaderSample,
  edit: TextEdit,
): TextPlace | null {
  const { expectedSelection: expected, deleteBefore } = edit;
  const { selectionStart: start, selectionEnd: end, windowStart } = field;
  const from = end - deleteBefore;
  if (
    edit.deleteAfter !== 0 ||
    (expected !== null && (expected.start !== start || expected.end !== end))
  )
    return null;
  if (start !== end) return from === start ? { selected: "Backspace" } : null;
  if (deleteBefore === 0) return "caret";
  return from >= windowStart
    ? { typedOver: field.text.slice(from - windowStart, end - windowStart) }
    : null;
}

function isIn(
  edit: BrowserCdpTextEditOperation,
  field: FieldIdentity | null,
): boolean {
  return (
    field?.documentToken === edit.documentToken &&
    field.targetToken === edit.targetToken
  );
}

/** What the reader returned, or `undefined` for anything but a plain answer. */
function readerValue(response: unknown): unknown {
  return isRecord(response) &&
    response.exceptionDetails === undefined &&
    isRecord(response.result)
    ? response.result.value
    : undefined;
}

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
  /** Counts each start and end of a load. The page stays through them. */
  private loadEdges = 0;
  private readonly loadStarts = new Set<() => void>();
  private committedDocuments = 0;
  /** The field the page on screen last reported. */
  private reported: FieldIdentity | null = null;
  /** The field whose composition an edit opened and none has ended. */
  private openComposition: FieldIdentity | null = null;
  /** When a busy page last took longer than `QUESTION_ACTS_FOR_MS` to answer. */
  private pageLateAt: number | null = null;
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

  /**
   * The page answers no question from here on. Its reader goes on reporting
   * by itself until the next document is there.
   */
  navigationStarted(): void {
    this.navigating = true;
    this.loadEdges += 1;
    this.generation += 1;
    this.signalInvalidated();
    for (const started of this.loadStarts) started();
    for (const subscriber of this.subscribers) {
      const { held } = subscriber;
      subscriber.held = null;
      if (held !== null) this.deliver(subscriber, held);
    }
  }

  /** Another page is there, while a further load may still run. */
  documentCommitted(): void {
    this.committedDocuments += 1;
    this.context = null;
    this.contextAttachment = null;
    this.running = false;
    this.reported = null;
    this.openComposition = null;
    this.session.fieldReports.clear();
  }

  navigationSettled(): void {
    this.navigating = false;
    this.loadEdges += 1;
    this.reset();
  }

  private reset(): void {
    for (const subscriber of this.subscribers) {
      if (subscriber.enabled) {
        subscriber.awaitingInitial = true;
        subscriber.held = null;
      }
    }
    this.session.fieldReports.clear();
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
    if (
      start.stopRequested ||
      this.context !== context ||
      this.contextAttachment !== attachment
    )
      return;
    const started =
      !isRecord(transition) || transition.exceptionDetails === undefined;
    // It runs on through a load that started meanwhile.
    this.running = started;
    if (generation !== this.generation) return;
    if (!started)
      throw new Error("The field reader could not change observation");
    if (this.hasEnabledSubscriber())
      await this.publishCurrent(context, generation);
  }

  private readerKey(context: number): string {
    // An externally owned debugger can survive our lease release, which
    // changes the session generation without retiring its isolated world.
    return `${context}`;
  }

  private isReading(): boolean {
    return (
      this.running ||
      [...this.starts].some(
        (start) =>
          !start.stopRequested &&
          start.context === this.context &&
          start.attachment === this.contextAttachment,
      )
    );
  }

  private stopCurrentReader(): void {
    this.session.fieldReports.clear();
    const context = this.context;
    const attachment = this.contextAttachment;
    if (context === null || attachment === null || !this.isReading()) return;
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
      this.noteReport(sample);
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
    const documents = this.committedDocuments;
    const loadEdges = this.loadEdges;
    let edgesSeen: number;
    let release: (() => void) | null;
    do {
      // A load that starts or ends breaks the wait, and the page stays.
      edgesSeen = this.loadEdges;
      release = await this.takeTurn(guard);
    } while (release === null && edgesSeen !== this.loadEdges);
    if (release === null) return { outcome: "target-changed", sample: null };
    try {
      if (
        remainingInputTime(guard) <= 0 ||
        documents !== this.committedDocuments ||
        controlGeneration !== this.controlGeneration ||
        (generation !== this.generation && loadEdges === this.loadEdges)
      )
        return { outcome: "target-changed", sample: null };
      return await this.applyInTurn(operation, guard, withFocus);
    } finally {
      release();
    }
  }

  private async takeTurn(guard: () => void): Promise<(() => void) | null> {
    const waiting = new AbortController();
    const cancel = (): void => waiting.abort();
    this.invalidated.add(cancel);
    try {
      return await this.inputTurn.acquire(
        {},
        remainingInputTime(guard),
        waiting.signal,
      );
    } finally {
      this.invalidated.delete(cancel);
    }
  }

  /**
   * The page's answer, or `null` when a load holds it back. Nothing is asked
   * while one runs: the question would wait, and reach the old page if the load
   * is cancelled.
   */
  private async ask(
    context: number,
    expression: string,
  ): Promise<{ readonly answer: unknown } | null> {
    if (this.navigating) return null;
    const asked = this.session
      .sendMutatingCommand(
        "Runtime.evaluate",
        { contextId: context, expression, returnByValue: true },
        undefined,
      )
      .then((answer) => ({ answer }));
    const heldBack = Promise.withResolvers<null>();
    let timer: NodeJS.Timeout | null = null;
    const loadStarted = (): void => {
      timer ??= setTimeout(() => {
        // An app that stood still may have the answer waiting behind this turn.
        setImmediate(() => heldBack.resolve(null));
      }, LATE_ANSWER_MS);
    };
    this.loadStarts.add(loadStarted);
    try {
      return await Promise.race([asked, heldBack.promise]);
    } finally {
      this.loadStarts.delete(loadStarted);
      if (timer !== null) clearTimeout(timer);
    }
  }

  /** Asks the reader, and notes by its answer whether the page is busy. */
  private async askReader(
    context: number,
    expression: string,
  ): Promise<{ readonly answer: unknown } | null> {
    const sentAt = Date.now();
    const asked = await this.ask(context, expression);
    if (asked === null) return null;
    const now = Date.now();
    if (now - sentAt > QUESTION_ACTS_FOR_MS) this.pageLateAt = now;
    else if (
      this.pageLateAt !== null &&
      now - this.pageLateAt > PAGE_RUNS_LATE_FOR_MS
    )
      this.pageLateAt = null;
    return asked;
  }

  /**
   * Asks the reader to select something. A page that comes to it past its
   * limit does nothing, and is asked again if it was only busy. One known to
   * be busy is asked without the limit, to spare it that second question.
   */
  private async askToSelect(
    context: number,
    call: string,
  ): Promise<{ readonly answer: unknown } | null> {
    if (this.pageLateAt !== null) return this.askReader(context, call);
    const limited = await this.askReader(
      context,
      `Date.now() > ${Date.now() + QUESTION_ACTS_FOR_MS} ? "late" : ${call}`,
    );
    return limited !== null && readerValue(limited.answer) === "late"
      ? this.askReader(context, call)
      : limited;
  }

  /**
   * Whether an edit may go to the page unasked while a load holds its answers
   * back: only in the field the page last reported.
   */
  private goesUnasked(edit: TextEdit): boolean {
    return (
      isIn(edit, this.reported) &&
      (cancelsComposition(edit) || this.hasEnabledSubscriber())
    );
  }

  private replacesOpenWord(edit: TextEdit): boolean {
    return edit.replaceComposing && isIn(edit, this.openComposition);
  }

  private async applyUnasked(
    operation: BrowserCdpTextEditOperation,
    ensureAllowed: () => void,
    withFocus: BrowserInputDispatch,
  ): Promise<BrowserFieldEditResult> {
    if (operation.kind !== "edit")
      return this.answerFromReports(
        operation,
        operation.kind === "read" ? "applied" : "target-changed",
      );
    const sent =
      this.goesUnasked(operation) &&
      (await withFocus(() => this.sendUnasked(operation, ensureAllowed)));
    return sent
      ? this.answerFromReports(operation, "applied")
      : { outcome: "target-changed", sample: null, compositionNotSent: true };
  }

  /**
   * Text for the caret or for the open word goes where a plain key's would.
   * An edit that replaces anything else goes by what the page last reported,
   * and so does a letter where that shows a selection: a key would replace it.
   */
  private async sendUnasked(
    edit: TextEdit,
    ensureAllowed: () => void,
  ): Promise<boolean> {
    const { fieldReports } = this.session;
    const last = fieldReports.now();
    if (
      edit.replaceComposing ||
      (insertsOnly(edit) && last?.selectionStart === last?.selectionEnd)
    )
      return (
        this.goesUnasked(edit) &&
        (!edit.replaceComposing || this.replacesOpenWord(edit)) &&
        this.sendText(edit, preparedPlace(edit), ensureAllowed)
      );
    const field = await fieldReports.onceTyped();
    if (field === null || !this.goesUnasked(edit)) return false;
    const place = placeIn(field, edit);
    return place !== null && this.sendText(edit, place, ensureAllowed);
  }

  /**
   * The answer to `operation` while a load holds the page's own back: what the
   * page last reported, once that shows what was typed.
   */
  private async answerFromReports(
    operation: BrowserCdpTextEditOperation,
    outcome: "applied" | "target-changed",
  ): Promise<BrowserFieldEditResult> {
    const sample =
      operation.kind === "select"
        ? null
        : await this.session.fieldReports.onceTyped();
    if (sample === null || !this.hasEnabledSubscriber())
      return this.unavailable(operation, outcome);
    return this.shown(operation, outcome, sample);
  }

  private unavailable(
    operation: BrowserCdpTextEditOperation,
    outcome: "applied" | "target-changed",
  ): BrowserFieldEditResult {
    return {
      outcome:
        operation.kind === "read" && !this.navigating
          ? "target-changed"
          : outcome,
      sample: null,
    };
  }

  /** `sample` as the viewer has it, and for a read whether it is still its field. */
  private shown(
    operation: BrowserCdpTextEditOperation,
    outcome: "applied" | "target-changed",
    sample: BrowserFieldReaderSample,
  ): BrowserFieldEditResult {
    const isOther =
      operation.kind === "read" &&
      (!isIn(operation, sample) || sample.mode !== "mirrored");
    return {
      outcome: isOther ? "target-changed" : outcome,
      sample: this.session.typedWord.shownOpen(sample),
    };
  }

  /** False when it can't be put where it belongs: then nothing was sent. */
  private async sendText(
    edit: TextEdit,
    place: TextPlace,
    ensureAllowed: () => void,
  ): Promise<boolean> {
    const { documentToken, targetToken, text, composing } = edit;
    if (
      !composing &&
      text === "" &&
      edit.deleteBefore === 0 &&
      edit.deleteAfter === 0 &&
      !edit.replaceComposing
    )
      return true;
    ensureAllowed();
    const { typedWord, fieldReports } = this.session;
    // Focus left the word's field, which ended it.
    if (!isIn(edit, this.openComposition)) typedWord.over();
    // Nothing may wait from here until it is sent: once a load runs, only
    // keys may go.
    const keys = typedWord.replace(text, place, composing, this.navigating);
    if (keys === null) return false;
    this.openComposition =
      composing && text !== "" ? { documentToken, targetToken } : null;
    // With no key to send, the page changes nothing and reports nothing.
    if (keys === "command" || keys.length > 0)
      fieldReports.typing(text, (field) => {
        // What the page selected for it may not be reported yet.
        if (edit.deleteAfter > 0) return null;
        if (!edit.replaceComposing)
          return field.selectionEnd - edit.deleteBefore + text.length;
        return keys !== "command" && place === "open word"
          ? caretAfterKeys(keys, field)
          : null;
      });
    if (keys !== "command") await this.session.pressKeys(keys, undefined);
    else if (composing)
      await this.session.sendMutatingCommand(
        "Input.imeSetComposition",
        { text, selectionStart: text.length, selectionEnd: text.length },
        undefined,
      );
    else
      await this.session.sendMutatingCommand(
        "Input.insertText",
        { text },
        undefined,
      );
    return true;
  }

  private async applyInTurn(
    operation: BrowserCdpTextEditOperation,
    ensureAllowed: () => void,
    withFocus: BrowserInputDispatch,
  ): Promise<BrowserFieldEditResult> {
    if (this.navigating)
      return this.applyUnasked(operation, ensureAllowed, withFocus);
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
    if (this.navigating)
      return this.applyUnasked(operation, ensureAllowed, withFocus);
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
    const loadEdges = this.loadEdges;
    const documents = this.committedDocuments;
    const cancelling =
      operation.kind === "edit" && cancelsComposition(operation);
    if (
      context === null ||
      attachment === null ||
      this.session.attachment() !== attachment ||
      (!cancelling && !this.hasEnabledSubscriber())
    )
      return { outcome: "target-changed", sample: null };
    const mayEdit = (): boolean =>
      this.session.attachment() === attachment &&
      this.controlGeneration === controlGeneration &&
      (cancelling || this.hasEnabledSubscriber());
    const current = (): boolean =>
      this.context === context && this.generation === generation && mayEdit();
    /** The page is still the one asked, whatever a load did to its reader. */
    const samePage = (): boolean =>
      current() ||
      (loadEdges !== this.loadEdges &&
        documents === this.committedDocuments &&
        mayEdit());
    const identity = {
      documentToken: operation.documentToken,
      targetToken: operation.targetToken,
    };
    const matches = (requirePrepared: boolean): string =>
      `globalThis.traycerFieldReader?.matches(${JSON.stringify(requirePrepared ? { ...identity, requirePrepared: true } : identity)})`;
    const result = async (
      outcome: "applied" | "target-changed",
    ): Promise<BrowserFieldEditResult> => {
      // Where a load came in between, the page reports what it can't answer.
      const unanswered = (): Promise<BrowserFieldEditResult> =>
        !current() && samePage()
          ? this.answerFromReports(operation, outcome)
          : Promise.resolve(this.unavailable(operation, outcome));
      if (!current() || !this.hasEnabledSubscriber()) return unanswered();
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
          return await unanswered();
        ensureAllowed();
        const sample = result.value;
        this.session.fieldReports.answered(sample);
        this.session.typedWord.answered(sample.composingStart !== null);
        return this.shown(operation, outcome, sample);
      } catch (error) {
        // Input has settled. A missing observation cannot undo its effect.
        if (operation.kind !== "read" && outcome === "applied")
          return this.unavailable(operation, outcome);
        throw error;
      } finally {
        this.invalidated.delete(invalidate);
      }
    };
    // The next full observation classifies the field and supplies its
    // identity in one frame. A separate matches() could change reader
    // state even after an abandoned evaluation finally runs.
    if (operation.kind === "read") return result("applied");
    // The observer turn orders edits in this guest. Only selection, final
    // target validation and native input need to borrow the window's focus.
    const outcome = await withFocus(
      async (): Promise<
        "applied" | "target-changed" | "refused" | "unsent"
      > => {
        if (!samePage()) return "target-changed";
        const { typedWord } = this.session;
        if (operation.kind === "select") {
          ensureAllowed();
          typedWord.touched();
          const selected = await this.askToSelect(
            context,
            `globalThis.traycerFieldReader?.setSelection(${JSON.stringify(operation)})`,
          );
          return current() && readerValue(selected?.answer) === true
            ? "applied"
            : "target-changed";
        }
        // A word typed as letters is plain text to the page, which has to
        // select it before the edit can take its place.
        const letters = this.replacesOpenWord(operation)
          ? typedWord.letters()
          : null;
        if (letters?.sure === false) return "refused";
        const unasked = async (): Promise<
          "applied" | "target-changed" | "unsent"
        > => {
          if (!samePage()) return "target-changed";
          return (await this.sendUnasked(operation, ensureAllowed))
            ? "applied"
            : "unsent";
        };
        const send = async (): Promise<
          "applied" | "target-changed" | "refused" | "unsent"
        > => {
          const place: TextPlace =
            letters === null
              ? preparedPlace(operation)
              : { selected: "Backspace" };
          if (!(await this.sendText(operation, place, ensureAllowed)))
            return this.navigating ? "unsent" : "refused";
          return samePage() ? "applied" : "target-changed";
        };
        if (cancelling && letters === null) {
          const check = await this.askReader(context, matches(false));
          if (check === null) return unasked();
          const matched = readerValue(check.answer);
          if (!samePage() || typeof matched !== "boolean")
            return "target-changed";
          return matched ? send() : "refused";
        }
        const selection = {
          documentToken: operation.documentToken,
          targetToken: operation.targetToken,
          deleteBefore: letters?.length ?? operation.deleteBefore,
          deleteAfter: letters === null ? operation.deleteAfter : 0,
          replaceComposing: operation.replaceComposing && letters === null,
          expectedSelection: operation.expectedSelection,
        };
        const prepare = `globalThis.traycerFieldReader?.prepareEdit(${JSON.stringify(selection)})`;
        ensureAllowed();
        // To insert at the caret nothing is selected, so that may come late.
        const preparation = await (insertsOnly(operation) &&
        operation.expectedSelection === null
          ? this.askReader(context, prepare)
          : this.askToSelect(context, prepare));
        if (preparation === null) {
          if (letters === null) return unasked();
          // The page may have selected the word: keys would delete too much.
          typedWord.over();
          return "unsent";
        }
        const prepared = readerValue(preparation.answer);
        if (!samePage() || typeof prepared !== "boolean")
          return "target-changed";
        if (!prepared) return "refused";
        const check = await this.askReader(context, matches(true));
        // What the edit replaces is selected by now. Without the edit it would
        // stay selected, and the next letter would replace it.
        const matched = check === null || readerValue(check.answer);
        if (!samePage() || typeof matched !== "boolean")
          return "target-changed";
        return matched ? send() : "refused";
      },
    );
    if (outcome === "unsent")
      return {
        outcome: "target-changed",
        sample: null,
        compositionNotSent: true,
      };
    if (outcome !== "refused") return result(outcome);
    const refused = await result("target-changed");
    if (
      samePage() &&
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
      if (this.isReading()) this.noteReport(parsed.data);
      for (const subscriber of this.subscribers)
        this.deliverBinding(subscriber, parsed.data);
    } catch {
      // Invalid binding payloads do not become field observations.
    }
  }

  /** What the page says without being asked after the last text. */
  private noteReport(sample: BrowserFieldReaderSample): void {
    this.session.fieldReports.reported(sample);
    this.session.typedWord.reported(sample.composingStart !== null);
    this.reported = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };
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
    // No observation comes while a load runs, so there is none to wait for.
    if (this.navigating) {
      this.deliver(subscriber, sample);
      return;
    }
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
      subscriber.sample(
        this.session.typedWord.shownOpen(sample),
        subscriber.observationGeneration,
      );
  }
}
