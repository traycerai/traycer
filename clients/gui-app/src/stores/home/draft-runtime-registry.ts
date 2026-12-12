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

function notifyWorkSettled(): void {
  for (const listener of workSettledListeners) listener();
}

export interface DraftRuntimeSourceDraft {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
}

export interface DraftRuntimeSource {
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
type PendingDraftWrite =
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

export class DraftRuntime {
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

  constructor(
    readonly draftId: string,
    initial: DraftRuntimeSourceDraft,
    private readonly source: () => DraftRuntimeSource | null,
    private readonly settlementGeneration: () => number,
  ) {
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
    this.flush();
    this.attachmentCount = Math.max(0, this.attachmentCount - 1);
    if (!this.attached())
      this.confirmRecoveryUpgrade(this.store.getState().contentRevision);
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
    const pending = this.pending;
    if (pending?.kind !== "document") return;
    try {
      this.flush();
    } catch (error: unknown) {
      if (!this.closed) {
        if (this.pending === null) this.pending = pending;
        else if (this.pending.kind === "selection")
          this.pending = { ...pending, selection: this.pending.selection };
        if (this.timer === null) this.scheduleFlush();
      }
      throw error;
    }
  }

  /** Retire stale transient state before a committed close can detach us. */
  prepareHostClose(content: JsonContent, takesHostSelection: boolean): void {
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

  hasPendingRecovery(): boolean {
    return this.confirmRecovery !== null;
  }

  applyRecoveryUpgrade(
    previousFingerprint: string,
    content: JsonContent,
    onApplied: () => void,
  ): boolean {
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
    if (this.store.getState().contentRevision !== revision) return;
    const confirm = this.confirmRecovery;
    this.confirmRecovery = null;
    confirm?.();
  }

  private scheduleFlush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = window.setTimeout(
      () => this.flush(),
      DRAFT_CONTENT_DEBOUNCE_MS,
    );
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending === null) return;
    const pending = this.pending;
    this.pending = null;
    if (pending.kind === "document") {
      this.source()?.write(this.draftId, pending.content, pending.selection);
    } else {
      this.source()?.writeSelection(this.draftId, pending.selection);
    }
    notifyWorkSettled();
  }

  startSubmission(
    placement: DraftSubmissionPlacement,
    onSettled: ((createStarted: boolean) => void) | null,
  ): DraftSubmissionAttempt | null {
    if (this.attempt !== null || this.closed) return null;
    this.flush();
    if (this.source()?.read(this.draftId) === null) return null;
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
    this.store.setState({ isSubmitting: false });
    if (!attempt.createStarted) attempt.onSettled?.(false);
    return true;
  }

  close(): void {
    this.flush();
    this.hostProjection = null;
    this.closed = true;
    if (this.attempt !== null) {
      this.attempt.abortController.abort();
      if (!this.attempt.createStarted) this.finishSubmission(this.attempt);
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

  canDispose(): boolean {
    return !this.attached() && this.attempt === null;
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
    this.close();
    return this.attempt !== null;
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

  configure(source: DraftRuntimeSource): void {
    this.source = source;
  }

  getOrHydrate(draftId: string | null): DraftRuntime | null {
    if (draftId === null) return null;
    const existing = this.runtimes.get(draftId);
    if (existing !== undefined) return existing;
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

  detach(draftId: string | null): void {
    if (draftId === null) return;
    const runtime = this.runtimes.get(draftId);
    if (runtime === undefined) return;
    runtime.detach();
    if (runtime.canDispose()) this.runtimes.delete(draftId);
  }

  flush(draftId: string | null): void {
    if (draftId === null) return;
    this.runtimes.get(draftId)?.flush();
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

  hasRuntime(draftId: string): boolean {
    return this.runtimes.has(draftId);
  }

  /** Whether draft `draftId` has work in flight that a close would cut short. */
  workInFlight(draftId: string): boolean {
    return this.runtimes.get(draftId)?.workInFlight() ?? false;
  }

  /** Call `listener` each time a send ends or a pending edit is written. */
  onWorkSettled(listener: () => void): void {
    workSettledListeners.add(listener);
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
    const runtime = this.runtimes.get(draftId);
    if (runtime === undefined) return;
    runtime.close();
    if (runtime.canDispose()) this.runtimes.delete(draftId);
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
    if (runtime === null || !runtime.finishSubmission(attempt)) return;
    notifyWorkSettled();
    if (this.retiredRuntimes.delete(runtime)) return;
    if (
      runtime.canDispose() &&
      this.runtimes.get(attempt.draftId) === runtime
    ) {
      this.runtimes.delete(attempt.draftId);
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
    this.generation += 1;
    for (const runtime of this.runtimes.values()) {
      if (runtime.clearedAway()) this.retiredRuntimes.add(runtime);
    }
    this.runtimes.clear();
  }

  teardown(): void {
    this.generation += 1;
    for (const runtime of this.runtimes.values()) {
      runtime.flush();
      runtime.close();
      if (runtime.canDispose()) continue;
      this.retiredRuntimes.add(runtime);
    }
    this.runtimes.clear();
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
    for (const runtime of this.runtimes.values()) runtime.close();
    for (const runtime of this.retiredRuntimes) runtime.close();
    this.runtimes.clear();
    this.retiredRuntimes.clear();
    this.generation = 0;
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
