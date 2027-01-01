import {
  clearTaskReservations,
  PendingTask,
  pendingTasks,
} from "./pending-task";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { createStore, type StoreApi } from "zustand/vanilla";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  sameDraftHostContent,
} from "./landing-draft-content";

const DRAFT_CONTENT_DEBOUNCE_MS = 300;

const workSettledListeners = new Set<() => void>();
const beforeCloseListeners = new Set<(draftId: string) => void>();

function notifyWorkSettled(): void {
  for (const listener of workSettledListeners) listener();
}

export interface DraftRuntimeSourceDraft {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
}

export interface DraftRuntimeSource {
  readonly sendHeld?: (draftId: string) => boolean;
  readonly read: (draftId: string) => DraftRuntimeSourceDraft | null;
  readonly write: (
    draftId: string,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  /**
   * Durably persists a caret move alone. Kept separate from `write` so a
   * selection-only debounced flush never reaches a content-comparing writer
   * (`setDraftContent`'s `sameJsonContent`) - it must stay O(1), never
   * O(document-size), even for a multi-megabyte inline-image draft.
   */
  readonly writeSelection: (
    draftId: string,
    selection: DraftSelection | null,
  ) => void;
}

export interface DraftSubmissionAttempt {
  readonly id: string;
  readonly draftId: string;
  readonly content: JsonContent;
  readonly contentRevision: number;
  readonly placement: DraftSubmissionPlacement;
  readonly attachmentRoots: ReadonlySet<string>;
  readonly abortController: AbortController;
  /** Identity/window lifetime at intent. Teardown retires this generation. */
  readonly settlementGeneration: number;
  /**
   * Told once whether this attempt reached its create: `true` as the create
   * starts, `false` as the attempt finishes without one.
   */
  readonly onSettled: ((createStarted: boolean) => void) | null;
  createStarted: boolean;
}

/** Intent-time routing evidence; final placement intentionally re-reads state. */
export interface DraftSubmissionPlacement {
  readonly refKey: string;
  readonly activeItemId: string | null;
  readonly focusedRefKey: string | null;
  readonly layoutRevision: string;
}

export interface DraftRuntimeState {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly contentRevision: number;
  readonly recoveryRevision?: number;
  readonly attachmentRoots: ReadonlySet<string>;
  readonly isSubmitting: boolean;
}

/**
 * A started create may settle after the draft has been closed, but never after
 * the renderer identity/window that started it has been torn down. Keep those
 * cases distinct: the former needs one discoverable background result, while
 * the latter must be invisible to the next identity.
 */
export type DraftSubmissionSettlement =
  | { readonly kind: "current" }
  | { readonly kind: "closed" }
  | { readonly kind: "content-changed" }
  | { readonly kind: "retired" };

/**
 * A pending durable write is either a document mutation (content + the
 * selection alongside it) or a pure selection move. Keeping them distinct
 * lets `flush()` route each to the correct source capability - a selection
 * move following a still-unflushed document write coalesces into that same
 * document operation's selection (one `write` call lands both, and the
 * pending content is never dropped); a selection move with nothing else
 * pending stays a standalone selection-only operation through to
 * `writeSelection`.
 */
export class DraftRuntimeGuardedFlushHeld extends Error {
  constructor() {
    super("Draft runtime write is held by an in-flight guarded flush");
  }
}

export type PendingDraftWrite =
  | {
      readonly kind: "document";
      readonly content: JsonContent;
      readonly selection: DraftSelection | null;
    }
  | {
      readonly kind: "selection";
      readonly selection: DraftSelection | null;
    };

interface PendingHostProjection {
  readonly bodyChanged: boolean;
}

export interface DraftRuntimeConsumeClaim {
  readonly draftId: string;
  readonly current: () => boolean;
  readonly consume: () => boolean;
}

export class DraftRuntime {
  readonly pendingTask: PendingTask;
  readonly store: StoreApi<DraftRuntimeState>;
  private pending: PendingDraftWrite | null = null;
  private timer: number | null = null;
  private attempt: DraftSubmissionAttempt | null = null;
  private workHolds = 0;
  private attachmentCount = 0;
  private confirmRecovery: (() => void) | null = null;
  private applyingHostDocument = false;
  private hostProjection: PendingHostProjection | null = null;
  private closed = false;
  private consumed = false;
  private writerDisarmed = false;
  private transferred = false;
  private moveHeld = false;
  private guardedFlush = false;
  private ordinaryFlushDepth = 0;
  private readonly creationGeneration: number;
  private displacedSurfaceReleases: Set<() => void> | null = null;

  constructor(
    readonly draftId: string,
    initial: DraftRuntimeSourceDraft,
    private readonly source: () => DraftRuntimeSource | null,
    private readonly settlementGeneration: () => number,
  ) {
    this.pendingTask = new PendingTask(draftId, (paragraphs) => {
      const { content } = this.store.getState();
      this.recoverContent({
        ...content,
        content: [...(content.content ?? []), ...paragraphs],
      });
    });
    this.creationGeneration = this.settlementGeneration();
    this.store = createStore<DraftRuntimeState>(() => ({
      content: initial.content,
      selection: initial.selection,
      contentRevision: 0,
      attachmentRoots: imageHashes(initial.content),
      isSubmitting: false,
    }));
  }

  attach(): void {
    this.attachmentCount += 1;
  }

  detach(): void {
    if (!this.guardedFlush && !this.hasInvalidatedSource()) this.flush();
    this.attachmentCount = Math.max(0, this.attachmentCount - 1);
    if (!this.attached()) {
      const releases = this.displacedSurfaceReleases;
      this.displacedSurfaceReleases = null;
      if (releases !== null) for (const release of releases) release();
      if (!this.hasInvalidatedSource() && !this.guardedFlush)
        this.confirmRecoveryUpgrade(this.store.getState().contentRevision);
    }
  }

  attached(): boolean {
    return this.attachmentCount > 0;
  }

  /**
   * Records a real document mutation. Callers must only invoke this from the
   * editor boundary's document-change signal (Tiptap's own `docChanged`-gated
   * `update` event) - never a selection-only echo - so every call
   * unconditionally bumps `contentRevision` without comparing content.
   * `contentRevision` answers "did the user change what was sent?", so a
   * caret move must go through `setSelection` instead and leave it alone.
   */
  setSnapshot(content: JsonContent, selection: DraftSelection | null): void {
    if (!this.acceptsEdits()) return;
    const current = this.store.getState();
    this.confirmRecovery = null;
    this.hostProjection = null;
    this.pending = { kind: "document", content, selection };
    this.scheduleFlush();
    this.store.setState({
      content,
      selection,
      contentRevision: current.contentRevision + 1,
      attachmentRoots: imageHashes(content),
    });
  }

  /** Writes text that comes from outside the editor, which a mounted one takes in. */
  recoverContent(content: JsonContent): void {
    if (!this.acceptsEdits()) return;
    this.setSnapshot(content, null);
    this.store.setState({
      recoveryRevision: this.store.getState().contentRevision,
    });
    this.flush();
  }

  /**
   * Persists a caret move alone. Never touches `contentRevision` or compares
   * /serializes `content`. A document write already pending (not yet
   * flushed) absorbs this selection instead of being replaced - the flush
   * still lands the newer content, just with the latest caret alongside it.
   * With nothing else pending, this schedules a standalone selection-only
   * flush through `writeSelection`, never a content-comparing writer, so a
   * (possibly multi-megabyte inline-image) document is never walked.
   */
  setSelection(selection: DraftSelection | null): void {
    if (!this.acceptsEdits()) return;
    const current = this.store.getState();
    if (sameSelection(current.selection, selection)) return;
    this.hostProjection = null;
    this.pending =
      this.pending?.kind === "document"
        ? { ...this.pending, selection }
        : { kind: "selection", selection };
    this.scheduleFlush();
    this.store.setState({ selection });
  }

  /** Drain a real local edit before deciding whether a host body may land. */
  prepareHostDocument(): void {
    if (this.guardedFlush || this.writerDisarmed)
      throw new DraftRuntimeGuardedFlushHeld();
    const pending = this.pending;
    if (pending?.kind !== "document") return;
    try {
      this.flush();
    } catch (error: unknown) {
      if (!this.closed) {
        if (this.pending === null) this.pending = pending;
        else if (this.pending.kind === "selection")
          this.pending = { ...pending, selection: this.pending.selection };
        if (!this.isWriterDisarmed() && this.timer === null)
          this.scheduleFlush();
      }
      throw error;
    }
  }

  /** Retire stale transient state before a committed close can detach us. */
  prepareHostClose(content: JsonContent, takesHostSelection: boolean): void {
    if (this.guardedFlush || this.writerDisarmed)
      throw new DraftRuntimeGuardedFlushHeld();
    if (this.pending?.kind === "document") return;
    this.hostProjection = null;
    const sameBody = sameDraftHostContent(
      this.store.getState().content,
      content,
    );
    if (!sameBody) this.confirmRecovery = null;
    if (!sameBody || takesHostSelection) {
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
      this.pending = null;
    }
  }

  isApplyingHostDocument(): boolean {
    return this.applyingHostDocument;
  }

  pendingHostProjection(): PendingHostProjection | null {
    return this.hostProjection;
  }

  queueHostProjection(bodyChanged: boolean): void {
    this.hostProjection = {
      bodyChanged: this.hostProjection?.bodyChanged === true || bodyChanged,
    };
  }

  consumeHostProjection(projection: PendingHostProjection): boolean {
    if (this.hostProjection !== projection) return false;
    this.hostProjection = null;
    return true;
  }

  /** Refresh the editor from the row the host actually installed. */
  applyHostDocument(
    content: JsonContent,
    selection: DraftSelection | null,
    takesHostSelection: boolean,
  ): void {
    if (this.guardedFlush || this.writerDisarmed)
      throw new DraftRuntimeGuardedFlushHeld();
    if (this.pending?.kind === "document") {
      this.prepareHostDocument();
      return;
    }
    const current = this.store.getState();
    const sameBody = sameDraftHostContent(current.content, content);
    if (!takesHostSelection && sameBody) return;
    if (!sameBody) this.confirmRecovery = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.queueHostProjection(!sameBody);
    const wasApplyingHostDocument = this.applyingHostDocument;
    this.applyingHostDocument = true;
    try {
      this.store.setState(
        sameBody
          ? { selection }
          : {
              content,
              selection,
              contentRevision: current.contentRevision + 1,
              attachmentRoots: imageHashes(content),
            },
      );
    } finally {
      this.applyingHostDocument = wasApplyingHostDocument;
    }
  }

  /**
   * Whether another tab's text must wait: a send, an unwritten edit, or work
   * whose result is not in the document yet. A file still uploading does not
   * hold it: its node is found again by id in whatever text is there.
   */
  holdsDocument(): boolean {
    return (
      this.workHolds > 0 ||
      this.attempt !== null ||
      this.pending !== null ||
      containsPendingInlineImageNode(this.store.getState().content)
    );
  }

  /** The body typed here that is not in the draft's row yet. */
  unsavedDocument(): DraftRuntimeSourceDraft | null {
    return this.pending?.kind === "document" ? this.pending : null;
  }

  hasPendingRecovery(): boolean {
    return this.confirmRecovery !== null;
  }

  applyRecoveryUpgrade(
    previousFingerprint: string,
    content: JsonContent,
    onApplied: () => void,
  ): boolean {
    if (this.guardedFlush || this.writerDisarmed) return false;
    const current = this.store.getState();
    if (
      this.pending?.kind === "document" ||
      landingDraftContentFingerprint(current.content) !== previousFingerprint
    )
      return false;
    const revision = current.contentRevision + 1;
    this.confirmRecovery = onApplied;
    this.hostProjection = null;
    this.store.setState({
      content,
      contentRevision: revision,
      recoveryRevision: revision,
      attachmentRoots: imageHashes(content),
    });
    if (!this.attached()) this.confirmRecoveryUpgrade(revision);
    return true;
  }

  confirmRecoveryUpgrade(revision: number): void {
    if (
      this.guardedFlush ||
      this.hasInvalidatedSource() ||
      this.store.getState().contentRevision !== revision
    )
      return;
    const confirm = this.confirmRecovery;
    this.confirmRecovery = null;
    confirm?.();
  }

  private scheduleFlush(): void {
    if (this.guardedFlush || this.writerDisarmed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = window.setTimeout(
      () => this.flush(),
      DRAFT_CONTENT_DEBOUNCE_MS,
    );
  }

  /** A held flush owns the pending write until its own boundary exits. */
  flushForSurfaceCleanup(): void {
    if (this.guardedFlush || this.hasInvalidatedSource()) return;
    this.flush();
  }

  flush(): void {
    if (this.hasInvalidatedSource()) return;
    this.flushPending();
  }

  unwritten(): PendingDraftWrite | null {
    return this.pending;
  }

  /** Takes no edit any more, unless a send under way still reports to it. */
  endEdits(): boolean {
    this.takePendingWrite();
    if (this.attempt !== null) return false;
    this.disarmWriter();
    return true;
  }

  /** Teardown explicitly drains the outgoing generation before closing it. */
  flushForTeardown(): void {
    if (this.consumed || this.writerDisarmed) return;
    this.flushPending();
  }

  private flushPending(): void {
    if (this.guardedFlush) throw new DraftRuntimeGuardedFlushHeld();
    if (this.writerDisarmed) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending === null) return;
    const pending = this.pending;
    this.pending = null;
    this.ordinaryFlushDepth += 1;
    try {
      if (pending.kind === "document") {
        this.source()?.write(this.draftId, pending.content, pending.selection);
      } else {
        this.source()?.writeSelection(this.draftId, pending.selection);
      }
      notifyWorkSettled();
    } finally {
      this.ordinaryFlushDepth -= 1;
    }
  }

  /**
   * Flush a captured writer before a guarded handoff. The writer owns a
   * call-local row witness and must check the captured account/Clear scope.
   */
  flushForGuardedConsume(
    write: (pending: PendingDraftWrite | null) => boolean,
    sourceCurrent: () => boolean,
  ): "ready" | "changed" | "source-lost" | "retired" {
    if (this.guardedConsumeBlocked()) return "changed";
    if (!sourceCurrent()) {
      this.disarmWriter();
      return "source-lost";
    }
    const generation = this.settlementGeneration();
    const before = this.store.getState();
    const pending = this.takePendingWrite();
    this.guardedFlush = true;
    const sameGeneration = (): boolean =>
      generation === this.settlementGeneration() && !this.closed;
    try {
      const written = write(pending);
      if (written && pending !== null) notifyWorkSettled();
      if (!sameGeneration()) return "retired";
      if (!written) this.restorePending(pending);
      if (!sourceCurrent()) {
        this.disarmWriter();
        return "source-lost";
      }
      return written && this.unchangedSince(before) ? "ready" : "changed";
    } catch (error) {
      if (sameGeneration()) {
        this.restorePending(pending);
        if (!sourceCurrent()) this.disarmWriter();
      }
      throw error;
    } finally {
      this.guardedFlush = false;
      if (sameGeneration()) this.rescheduleQueuedWrite();
    }
  }

  /** Work in flight, or a projection still landing, makes a guarded consume wait. */
  private guardedConsumeBlocked(): boolean {
    return (
      this.closed ||
      this.hasInvalidatedSource() ||
      this.guardedFlush ||
      this.ordinaryFlushDepth > 0 ||
      this.attempt !== null ||
      this.workHolds > 0 ||
      this.applyingHostDocument ||
      this.hostProjection !== null ||
      this.confirmRecovery !== null
    );
  }

  /** Restart the flush timer for a write still queued on an armed writer. */
  private rescheduleQueuedWrite(): void {
    if (!this.writerDisarmed && this.pending !== null && this.timer === null)
      this.scheduleFlush();
  }

  /** Stop the flush timer and take the queued write. */
  private takePendingWrite(): PendingDraftWrite | null {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const pending = this.pending;
    this.pending = null;
    return pending;
  }

  /** Nothing queued, and neither the body nor the selection moved since `before`. */
  private unchangedSince(before: DraftRuntimeState): boolean {
    const after = this.store.getState();
    return (
      this.pending === null &&
      after.contentRevision === before.contentRevision &&
      sameSelection(after.selection, before.selection)
    );
  }

  private restorePending(previous: PendingDraftWrite | null): void {
    if (previous === null) return;
    if (this.pending === null) this.pending = previous;
    else if (previous.kind === "document" && this.pending.kind === "selection")
      this.pending = { ...previous, selection: this.pending.selection };
  }

  sourceWasTransferred(): boolean {
    return this.transferred;
  }

  /** The old writer cannot target a rollback with the same ID. No publication here. */
  sealTransfer(snapshot: DraftRuntimeState): boolean {
    if (
      !this.moveHeld ||
      this.hasInvalidatedSource() ||
      this.guardedFlush ||
      this.ordinaryFlushDepth !== 0 ||
      this.applyingHostDocument ||
      this.store.getState() !== snapshot
    )
      return false;
    this.transferred = true;
    this.disarmWriter();
    this.pending = null;
    this.hostProjection = null;
    this.closed = true;
    return true;
  }

  private disarmWriter(): void {
    this.writerDisarmed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  isWriterDisarmed(): boolean {
    return this.writerDisarmed;
  }

  bindDisplacedSurfaceRelease(release: () => void): boolean {
    if (!this.writerDisarmed || !this.attached()) return false;
    this.displacedSurfaceReleases ??= new Set();
    this.displacedSurfaceReleases.add(release);
    return true;
  }

  clearDisplacedSurfaceRelease(release: () => void): void {
    this.displacedSurfaceReleases?.delete(release);
    if (this.displacedSurfaceReleases?.size === 0)
      this.displacedSurfaceReleases = null;
  }

  hasInvalidatedSource(): boolean {
    return (
      this.consumed ||
      this.writerDisarmed ||
      this.creationGeneration !== this.settlementGeneration()
    );
  }

  creationGenerationForLease(): number {
    return this.creationGeneration;
  }

  canReattachAfterIdleDetach(): boolean {
    return (
      !this.closed &&
      !this.hasInvalidatedSource() &&
      this.creationGeneration === this.settlementGeneration()
    );
  }

  notifyInvalidatedSource(): void {
    this.store.setState((state) => ({ ...state }));
  }

  private canBeginSubmission(): boolean {
    return (
      this.attempt === null &&
      !this.closed &&
      !this.source()?.sendHeld?.(this.draftId) &&
      !this.hasInvalidatedSource() &&
      !this.guardedFlush
    );
  }

  startSubmission(
    placement: DraftSubmissionPlacement,
    onSettled: ((createStarted: boolean) => void) | null,
  ): DraftSubmissionAttempt | null {
    if (!this.canBeginSubmission()) return null;
    this.flush();
    if (!this.canBeginSubmission()) return null;
    const source = this.source()?.read(this.draftId);
    if (source === null || source === undefined || !this.canBeginSubmission())
      return null;
    const snapshot = this.store.getState();
    const attempt: DraftSubmissionAttempt = {
      id: uuidv4(),
      draftId: this.draftId,
      content: snapshot.content,
      contentRevision: snapshot.contentRevision,
      placement,
      attachmentRoots: new Set(snapshot.attachmentRoots),
      abortController: new AbortController(),
      settlementGeneration: this.settlementGeneration(),
      onSettled,
      createStarted: false,
    };
    this.attempt = attempt;
    this.store.setState({ isSubmitting: true });
    return attempt;
  }

  canStartCreate(attempt: DraftSubmissionAttempt): boolean {
    const current = this.store.getState();
    return (
      this.attempt?.id === attempt.id &&
      !this.source()?.sendHeld?.(this.draftId) &&
      !this.hasInvalidatedSource() &&
      !attempt.abortController.signal.aborted &&
      !this.closed &&
      current.contentRevision === attempt.contentRevision &&
      this.source()?.read(this.draftId) !== null
    );
  }

  markCreateStarted(attempt: DraftSubmissionAttempt): boolean {
    if (!this.canStartCreate(attempt)) return false;
    if (!attempt.createStarted) {
      attempt.createStarted = true;
      attempt.onSettled?.(true);
    }
    return true;
  }

  settlement(attempt: DraftSubmissionAttempt): DraftSubmissionSettlement {
    if (this.transferred) return { kind: "retired" };
    if (this.attempt?.id !== attempt.id) return { kind: "closed" };
    if (this.store.getState().contentRevision !== attempt.contentRevision) {
      return { kind: "content-changed" };
    }
    // Close no longer destroys the row; `this.closed` is the signal. Row
    // absence still counts (explicit delete / out-of-band drop).
    if (this.closed || this.source()?.read(this.draftId) === null) {
      return { kind: "closed" };
    }
    return { kind: "current" };
  }

  ownsAttempt(attempt: DraftSubmissionAttempt): boolean {
    return this.draftId === attempt.draftId && this.attempt?.id === attempt.id;
  }

  finishSubmission(attempt: DraftSubmissionAttempt): boolean {
    if (!this.ownsAttempt(attempt)) return false;
    this.attempt = null;
    this.pendingTask.finish(attempt);
    this.store.setState({ isSubmitting: false });
    if (!attempt.createStarted) attempt.onSettled?.(false);
    return true;
  }

  close(): void {
    if (this.attempt === null) this.pendingTask.edit();
    this.flush();
    this.hostProjection = null;
    this.closed = true;
    const attempt = this.attempt;
    if (attempt !== null) {
      attempt.abortController.abort();
      if (!attempt.createStarted) this.finishSubmission(attempt);
      // The create is out: its answer still lands, but the closed tab no
      // longer shows the task, and reopening it shows the draft.
      else this.pendingTask.detach(attempt);
    }
  }

  /**
   * Undo `close()` on a runtime that outlived unmount (an in-flight create
   * is not disposable). The open-from-history path reopens a retained
   * draft; without this, `startSubmission` stays blocked and settlement
   * still reports `"closed"` → `deleteDraft` of the draft the user just
   * restored.
   */
  reopen(): void {
    this.closed = false;
  }

  /** Keep the source mapped across a detach until its move answers. */
  holdForMove(): boolean {
    if (this.moveHeld || this.hasInvalidatedSource() || this.closed)
      return false;
    this.moveHeld = true;
    return true;
  }

  releaseMove(): void {
    this.moveHeld = false;
  }

  canDispose(): boolean {
    return (
      !this.moveHeld &&
      !this.attached() &&
      this.attempt === null &&
      // A failure can arrive after close. Retry still belongs to this
      // runtime when the draft opens again.
      this.pendingTask.view.getState() === null &&
      !this.guardedFlush
    );
  }

  /**
   * Holds the draft as busy for work that will land in it but is not in its
   * document yet (an attachment being read or stored, a dictation): until the
   * returned release runs, `workInFlight` is true. The last release tells the
   * work-settled listeners. Releasing twice is a no-op.
   */
  beginWork(): () => void {
    this.workHolds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.workHolds -= 1;
      if (this.workHolds === 0) notifyWorkSettled();
    };
  }

  /**
   * Whether closing this draft now would cut work short: a send, an edit not
   * yet written, or a pasted image or file still being stored in the live
   * editor's snapshot, which can be ahead of the stored draft.
   */
  workInFlight(): boolean {
    const { content } = this.store.getState();
    return (
      this.workHolds > 0 ||
      this.attempt !== null ||
      this.pending !== null ||
      containsPendingInlineImageNode(content) ||
      containsPendingFileAttachment(content)
    );
  }

  /** A consumed runtime must not route a late editor event to a successor. */
  acceptsEdits(): boolean {
    return !this.hasInvalidatedSource();
  }

  /** Seal the submitted writer without publishing a change inside the row update. */
  sealConfirmedAttempt(attempt: DraftSubmissionAttempt): boolean {
    if (
      !this.ownsAttempt(attempt) ||
      !attempt.createStarted ||
      this.hasInvalidatedSource() ||
      this.guardedFlush ||
      this.ordinaryFlushDepth !== 0 ||
      this.applyingHostDocument ||
      this.store.getState().contentRevision !== attempt.contentRevision
    )
      return false;
    this.disarmWriter();
    this.pending = null;
    this.closed = true;
    this.hostProjection = null;
    return true;
  }

  /** Only an idle, fully projected runtime can be consumed without callbacks. */
  canConsume(): boolean {
    return (
      !this.closed &&
      !this.hasInvalidatedSource() &&
      !this.guardedFlush &&
      this.ordinaryFlushDepth === 0 &&
      !this.workInFlight() &&
      this.confirmRecovery === null &&
      this.hostProjection === null &&
      !this.applyingHostDocument
    );
  }

  consumeIfIdle(): boolean {
    if (!this.canConsume()) return false;
    this.consumed = true;
    this.close();
    return true;
  }

  /**
   * Ends this runtime for a clear that removed its draft: the write it was
   * waiting to make is dropped, not made, and a send that had not begun
   * creating is ended as `close()` ends one. Answers whether a send that
   * began creating still holds it, until that send settles.
   */
  clearedAway(): boolean {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = null;
    if (this.retireGuardedWriter()) return false;
    this.close();
    return this.attempt !== null;
  }

  /** Clear/teardown may retire a held idle writer but never restore its edits. */
  retireGuardedWriter(): boolean {
    if (!this.guardedFlush) return false;
    this.pending = null;
    this.disarmWriter();
    this.closed = true;
    this.hostProjection = null;
    return true;
  }

  roots(): ReadonlySet<string> {
    const roots = new Set(this.store.getState().attachmentRoots);
    // A pending selection-only write carries no content of its own - the
    // store's current `attachmentRoots` above already covers it.
    if (this.pending?.kind === "document") {
      for (const hash of imageHashes(this.pending.content)) roots.add(hash);
    }
    if (this.attempt !== null) {
      for (const hash of this.attempt.attachmentRoots) roots.add(hash);
    }
    return roots;
  }

  contents(): ReadonlyArray<JsonContent> {
    const contents: JsonContent[] = [this.store.getState().content];
    if (this.pending?.kind === "document") contents.push(this.pending.content);
    if (this.attempt !== null) contents.push(this.attempt.content);
    return contents;
  }
}

/**
 * Renderer-local runtime owner. It is deliberately module-local rather than
 * persisted: recovery hydrates only this window's durable drafts and can never
 * pull a mirror, pending writer, or submission from another renderer window.
 */
export class DraftRuntimeRegistry {
  private source: DraftRuntimeSource | null = null;
  private readonly runtimes = new Map<string, DraftRuntime>();
  /** Retired runtimes keep committed-attempt image roots until settlement. */
  private readonly retiredRuntimes = new Set<DraftRuntime>();
  private generation = 0;
  private displacedLeaseController: AbortController | null = null;

  private readonly editorWaiters = new Set<() => void>();

  private removeRuntime(id: string): void {
    this.runtimes.delete(id);
    for (const check of this.editorWaiters) check();
  }

  /**
   * A mirror may change editor identity only after local work lands. A layout
   * cleanup can release the last hold while the inline node is still pending.
   * Check again on passive detach, removal and retirement. Resume outside
   * the writer, and check the current runtime in case the tab reopened.
   */
  async afterEditorWork<T>(
    id: string,
    signal: AbortSignal,
    run: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (signal.aborted) return;
    if (!this.workInFlight(id)) return run();
    const ready = Promise.withResolvers<void>();
    const check = () => {
      if (!signal.aborted && this.workInFlight(id)) return;
      this.editorWaiters.delete(check);
      stop();
      signal.removeEventListener("abort", check);
      ready.resolve();
    };
    const stop = this.onWorkSettled(check);
    this.editorWaiters.add(check);
    signal.addEventListener("abort", check);
    await ready.promise;
    return this.afterEditorWork(id, signal, run);
  }

  configure(source: DraftRuntimeSource): void {
    this.source = source;
  }

  getOrHydrate(draftId: string | null): DraftRuntime | null {
    if (draftId === null) return null;
    const existing = this.runtimes.get(draftId);
    if (existing !== undefined)
      return existing.hasInvalidatedSource() ? null : existing;
    const durable = this.source?.read(draftId);
    if (durable === null || durable === undefined) return null;
    const runtime = new DraftRuntime(
      draftId,
      durable,
      () => this.source,
      () => this.generation,
    );
    this.runtimes.set(draftId, runtime);
    return runtime;
  }

  attach(draftId: string | null): DraftRuntime | null {
    const runtime = this.getOrHydrate(draftId);
    runtime?.attach();
    return runtime;
  }

  attachRuntime(
    runtime: DraftRuntime | null,
    sameSource: () => boolean,
  ): boolean {
    if (runtime === null || runtime.hasInvalidatedSource()) return false;
    const existing = this.runtimes.get(runtime.draftId);
    if (existing !== runtime) {
      if (
        existing !== undefined ||
        !runtime.canReattachAfterIdleDetach() ||
        !sameSource()
      )
        return false;
      this.runtimes.set(runtime.draftId, runtime);
    }
    runtime.attach();
    return true;
  }

  detach(draftId: string | null): void {
    if (draftId === null) return;
    const runtime = this.runtimes.get(draftId);
    if (runtime === undefined) return;
    this.detachRuntime(runtime);
  }

  /** Detach only the runtime this surface actually attached. */
  detachRuntime(runtime: DraftRuntime | null): void {
    if (runtime === null) return;
    if (
      this.runtimes.get(runtime.draftId) !== runtime &&
      !runtime.hasInvalidatedSource()
    )
      return;
    runtime.detach();
    if (runtime.canDispose() && this.runtimes.get(runtime.draftId) === runtime)
      this.removeRuntime(runtime.draftId);
    else for (const check of this.editorWaiters) check();
  }

  /** The caller captures revision and selection before the earlier guarded flush. */
  captureIdleConsume(
    runtime: DraftRuntime,
    revision: number,
    selection: DraftSelection | null,
  ): DraftRuntimeConsumeClaim | null {
    const current = (): boolean => {
      const snapshot = runtime.store.getState();
      return (
        this.runtimes.get(runtime.draftId) === runtime &&
        runtime.canConsume() &&
        snapshot.contentRevision === revision &&
        sameSelection(snapshot.selection, selection)
      );
    };
    if (!current()) return null;
    return {
      draftId: runtime.draftId,
      current,
      consume: () => {
        if (!current() || !runtime.consumeIfIdle()) return false;
        // canConsume requires an idle runtime, so consumeIfIdle has no callback.
        if (this.runtimes.get(runtime.draftId) !== runtime) return false;
        this.removeRuntime(runtime.draftId);
        return true;
      },
    };
  }

  /** A lease exists only for an actual displaced snapshot under this generation. */
  displacedLeaseSignal(
    runtime: DraftRuntime,
    operationOwns: boolean,
  ): AbortSignal | null {
    if (
      !runtime.isWriterDisarmed() ||
      this.runtimes.get(runtime.draftId) !== runtime ||
      runtime.creationGenerationForLease() !== this.generation ||
      (!operationOwns && !runtime.attached())
    )
      return null;
    return this.operationLifetime();
  }

  /** Clear, teardown or a registry replacement ends work even after a detach. */
  operationLifetime(): AbortSignal {
    this.displacedLeaseController ??= new AbortController();
    return this.displacedLeaseController.signal;
  }

  forgetDisarmedRuntime(
    runtime: DraftRuntime,
    witness: { unmapped: boolean },
  ): boolean {
    if (
      !runtime.isWriterDisarmed() ||
      this.runtimes.get(runtime.draftId) !== runtime
    )
      return false;
    this.removeRuntime(runtime.draftId);
    witness.unmapped = true;
    runtime.notifyInvalidatedSource();
    return true;
  }

  /** Flush only the runtime captured by the unmounting surface. */
  flushRuntime(runtime: DraftRuntime | null): void {
    if (runtime === null || this.runtimes.get(runtime.draftId) !== runtime)
      return;
    runtime.flushForSurfaceCleanup();
  }

  flush(draftId: string | null): void {
    if (draftId === null) return;
    this.runtimes.get(draftId)?.flush();
  }

  /** The edit of `draftId` that waits to be written, which it goes on doing. */
  unwritten(draftId: string): PendingDraftWrite | null {
    return this.runtimes.get(draftId)?.unwritten() ?? null;
  }

  /** What an editor of `draftId` still holds or sends is not written any more. */
  endEditsOf(draftId: string): void {
    if (this.runtimes.get(draftId)?.endEdits() === true)
      this.runtimes.delete(draftId);
  }

  prepareHostDocument(draftId: string): void {
    this.runtimes.get(draftId)?.prepareHostDocument();
  }

  prepareHostClose(
    draftId: string,
    content: JsonContent,
    takesHostSelection: boolean,
  ): void {
    this.runtimes.get(draftId)?.prepareHostClose(content, takesHostSelection);
  }

  releaseMove(runtime: DraftRuntime): void {
    runtime.releaseMove();
    if (this.runtimes.get(runtime.draftId) === runtime && runtime.canDispose())
      this.removeRuntime(runtime.draftId);
  }

  transferSource(runtime: DraftRuntime, snapshot: DraftRuntimeState): boolean {
    if (!this.isCurrentRuntime(runtime) || !runtime.sealTransfer(snapshot))
      return false;
    this.removeRuntime(runtime.draftId);
    if (snapshot.isSubmitting) this.retiredRuntimes.add(runtime);
    return true;
  }

  finishTransfer(runtime: DraftRuntime): void {
    try {
      runtime.close();
    } finally {
      if (!runtime.store.getState().isSubmitting)
        this.retiredRuntimes.delete(runtime);
      runtime.notifyInvalidatedSource();
    }
  }

  isCurrentRuntime(runtime: DraftRuntime): boolean {
    return (
      this.runtimes.get(runtime.draftId) === runtime &&
      !runtime.hasInvalidatedSource()
    );
  }

  /** Keep the committed attempt's roots until its own completion, even across a same-ID remount. */
  consumeConfirmed(
    runtime: DraftRuntime,
    attempt: DraftSubmissionAttempt,
  ): boolean {
    if (
      !this.isCurrentRuntime(runtime) ||
      !runtime.sealConfirmedAttempt(attempt)
    )
      return false;
    this.retiredRuntimes.add(runtime);
    this.removeRuntime(runtime.draftId);
    return true;
  }

  hasRuntime(draftId: string): boolean {
    return this.runtimes.has(draftId);
  }

  /** Whether draft `draftId` has work in flight that a close would cut short. */
  workInFlight(draftId: string): boolean {
    return this.runtimes.get(draftId)?.workInFlight() ?? false;
  }

  holdsDocument(draftId: string): boolean {
    return this.runtimes.get(draftId)?.holdsDocument() ?? false;
  }

  unsavedDocument(draftId: string): DraftRuntimeSourceDraft | null {
    return this.runtimes.get(draftId)?.unsavedDocument() ?? null;
  }

  /** Whether draft `draftId` has a send in flight, a create awaiting its answer included. */
  isSubmitting(draftId: string): boolean {
    return this.runtimes.get(draftId)?.store.getState().isSubmitting ?? false;
  }

  /**
   * Call `listener` each time a send ends or a pending edit is written, until
   * the returned stop.
   */
  onWorkSettled(listener: () => void): () => void {
    workSettledListeners.add(listener);
    return () => workSettledListeners.delete(listener);
  }

  /** Call `listener` before a draft closes, while it still takes edits. */
  onBeforeClose(listener: (draftId: string) => void): () => void {
    beforeCloseListeners.add(listener);
    return () => beforeCloseListeners.delete(listener);
  }

  applyHostDocument(
    draftId: string,
    content: JsonContent,
    selection: DraftSelection | null,
    takesHostSelection: boolean,
  ): void {
    this.runtimes
      .get(draftId)
      ?.applyHostDocument(content, selection, takesHostSelection);
  }

  close(draftId: string): void {
    for (const listener of beforeCloseListeners) listener(draftId);
    const runtime = this.runtimes.get(draftId);
    if (runtime === undefined) return;
    runtime.close();
    if (runtime.canDispose()) this.removeRuntime(draftId);
  }

  /** Writes every draft's debounced edit now, as a close does for its own. */
  flushAll(): void {
    for (const runtime of this.runtimes.values()) runtime.flush();
  }

  applyRecoveryUpgrade(
    draftId: string,
    previousFingerprint: string,
    content: JsonContent,
    onApplied: () => void,
  ): boolean {
    const runtime = this.runtimes.get(draftId);
    if (runtime !== undefined)
      return runtime.applyRecoveryUpgrade(
        previousFingerprint,
        content,
        onApplied,
      );
    onApplied();
    return true;
  }

  reopen(draftId: string): void {
    this.runtimes.get(draftId)?.reopen();
  }

  complete(attempt: DraftSubmissionAttempt): void {
    const runtime = this.runtimeOwning(attempt);
    if (runtime === null) return;
    try {
      if (runtime.finishSubmission(attempt)) notifyWorkSettled();
    } finally {
      if (
        !runtime.ownsAttempt(attempt) &&
        !this.retiredRuntimes.delete(runtime) &&
        runtime.canDispose() &&
        this.runtimes.get(attempt.draftId) === runtime
      )
        this.removeRuntime(attempt.draftId);
    }
  }

  settlement(attempt: DraftSubmissionAttempt): DraftSubmissionSettlement {
    if (attempt.settlementGeneration !== this.generation) {
      return { kind: "retired" };
    }
    const runtime = this.runtimeOwning(attempt);
    if (runtime === null) return { kind: "closed" };
    return runtime.settlement(attempt);
  }

  private runtimeOwning(attempt: DraftSubmissionAttempt): DraftRuntime | null {
    const current = this.runtimes.get(attempt.draftId);
    if (current !== undefined && current.ownsAttempt(attempt)) return current;
    return (
      Array.from(this.retiredRuntimes).find((candidate) =>
        candidate.ownsAttempt(attempt),
      ) ?? null
    );
  }

  /**
   * A clear in any window removed every landing draft: each runtime goes with
   * its draft, writing nothing it held, so the next mount reads the emptied
   * store afresh and no image it held stays a live root. Only a send already
   * creating is kept, retired, until it settles. Called where the landing
   * store empties for a clear, once per clear, whether its projection or its
   * notice reaches the window first.
   */
  clearAll(): void {
    pendingTasks.setState(new Map(), true);
    clearTaskReservations();
    const previousRuntimes = [...this.runtimes.entries()];
    const previousLeaseController = this.displacedLeaseController;
    this.displacedLeaseController = null;
    this.generation += 1;
    previousLeaseController?.abort();
    for (const [id, runtime] of previousRuntimes) {
      if (this.runtimes.get(id) !== runtime) continue;
      if (runtime.clearedAway()) this.retiredRuntimes.add(runtime);
      if (this.runtimes.get(id) === runtime) this.removeRuntime(id);
    }
  }

  teardown(): void {
    pendingTasks.setState(new Map(), true);
    clearTaskReservations();
    const previousRuntimes = [...this.runtimes.entries()];
    const previousLeaseController = this.displacedLeaseController;
    this.displacedLeaseController = null;
    this.generation += 1;
    previousLeaseController?.abort();
    for (const [id, runtime] of previousRuntimes) {
      if (this.runtimes.get(id) !== runtime) continue;
      if (runtime.isWriterDisarmed()) {
        if (runtime.clearedAway()) this.retiredRuntimes.add(runtime);
      } else if (!runtime.retireGuardedWriter()) {
        runtime.flushForTeardown();
        runtime.close();
        if (!runtime.canDispose()) this.retiredRuntimes.add(runtime);
      }
      if (this.runtimes.get(id) === runtime) this.removeRuntime(id);
    }
  }

  liveImageRoots(): ReadonlySet<string> {
    const roots = new Set<string>();
    for (const runtime of this.runtimes.values()) {
      for (const hash of runtime.roots()) roots.add(hash);
    }
    for (const runtime of this.retiredRuntimes) {
      for (const hash of runtime.roots()) roots.add(hash);
    }
    return roots;
  }

  liveContents(): ReadonlyArray<JsonContent> {
    return [...this.runtimes.values(), ...this.retiredRuntimes].flatMap(
      (runtime) => runtime.contents(),
    );
  }

  resetForTesting(): void {
    pendingTasks.setState(new Map(), true);
    clearTaskReservations();
    const previousRuntimes = [...this.runtimes.entries()];
    const previousRetired = [...this.retiredRuntimes];
    const previousLeaseController = this.displacedLeaseController;
    this.displacedLeaseController = null;
    this.generation += 1;
    previousLeaseController?.abort();
    for (const [id, runtime] of previousRuntimes) {
      if (this.runtimes.get(id) !== runtime) continue;
      runtime.clearedAway();
      if (this.runtimes.get(id) === runtime) this.removeRuntime(id);
    }
    for (const runtime of previousRetired) {
      runtime.clearedAway();
      this.retiredRuntimes.delete(runtime);
    }
  }
}

export const draftRuntimeRegistry = new DraftRuntimeRegistry();

// A reload or a closing window inside the write debounce keeps the last typed
// text: every draft's pending edit is written before the page goes, as closing
// its tab writes it. Installed with the registry, so it runs before the
// persistence flushes the window installs later (the desktop projection, the
// draft mirror), which then carry what it wrote.
if (typeof window !== "undefined") {
  const drain = (): void => {
    draftRuntimeRegistry.flushAll();
  };
  window.addEventListener("pagehide", drain);
  window.addEventListener("beforeunload", drain);
}

export function imageHashes(content: JsonContent): Set<string> {
  const hashes = new Set<string>();
  for (const atom of collectImageAtoms(content)) {
    if (atom.hash !== null) hashes.add(atom.hash);
  }
  return hashes;
}

export const EMPTY_DRAFT_RUNTIME_CONTENT: JsonContent =
  EMPTY_LANDING_DRAFT_CONTENT;

function sameSelection(
  left: DraftSelection | null,
  right: DraftSelection | null,
): boolean {
  return left?.from === right?.from && left?.to === right?.to;
}
