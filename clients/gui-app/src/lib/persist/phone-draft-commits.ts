import { toast, type ExternalToast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { isWebApp } from "@/lib/mobile-app";
import { requireAccountStorageLock } from "./account-storage-lock";
import { storageIsFull } from "./setting-storage";

// A grant can begin and end inside an asynchronous mirror read. Keep the
// affected IDs only for collections still preparing or sending a snapshot.
const readers = new Set<Set<string>>();
export function observePhoneDraftCommits() {
  const changed = new Set<string>();
  readers.add(changed);
  return { changed, close: () => readers.delete(changed) };
}

const pending = new Set<PhoneDraftCommits>();
const failures = new Map<PhoneDraftCommits, DraftSaveFailure>();
let displayed: DraftSaveFailure | null = null;
let offersRetry = false;
const failureToast = "phone-draft-save-failed";
const listeners = new Set<() => void>();
let noticeHolds = 0;

/** Hears a queue of edits get work, save it or be refused. */
export function onUnsavedDraftsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For a screen that says itself what is not saved. A notice still due comes back after. */
export function holdUnsavedNotice(): () => void {
  noticeHolds += 1;
  updateNotice();
  return () => {
    noticeHolds -= 1;
    updateNotice();
  };
}

export function tellUnsavedDraftsChange(): void {
  for (const listener of [...listeners]) listener();
}

function preventLoss(event: BeforeUnloadEvent): void {
  event.preventDefault();
}
function guardUnload(): void {
  if (pending.size > 0 || refusedKeys.size > 0)
    window.addEventListener("beforeunload", preventLoss);
  else window.removeEventListener("beforeunload", preventLoss);
}

/** By store of the website, the keys whose typed text Local Storage refused. */
const refusedKeys = new Map<string, ReadonlySet<string>>();
/**
 * Replaces what `store` could not save and no computer has. Only the names: the
 * text is in the store, which saves it with its next change.
 */
export function setRefusedKeys(store: string, keys: ReadonlySet<string>): void {
  if (keys.size > 0) refusedKeys.set(store, keys);
  else if (!refusedKeys.delete(store)) return;
  if (keys.size > 0 && noticeWasClosed()) displayed = null;
  guardUnload();
  updateNotice();
}
/** After a clear of the local data, whose reload must ask the person nothing. */
export function endUnsavedDrafts(): void {
  for (const writes of [...pending]) writes.cancel();
  refusedKeys.clear();
  guardUnload();
  updateNotice();
}
/** Tries every edit that is not saved again. */
export function retryUnsavedDrafts(): void {
  for (const writes of [...pending]) writes.retry(null);
}

export type DraftSaveFailure = (options: ExternalToast) => void;
interface Work {
  readonly commit: () => void;
  readonly report: DraftSaveFailure;
}

function retryOptions(): ExternalToast {
  return {
    id: failureToast,
    duration: Infinity,
    // What is refused outside a queue is saved with the next change instead.
    action:
      failures.size === 0
        ? undefined
        : {
            label: "Retry",
            onClick: (event) => {
              event.preventDefault();
              retryUnsavedDrafts();
            },
          },
  };
}

function reportFailure(options: ExternalToast): void {
  reportableErrorToast(
    "Your draft hasn't been saved.",
    {
      ...options,
      description: "Keep this tab open and try saving again.",
    },
    {
      title: "Could not save a draft",
      message: "Draft storage was unavailable.",
      code: null,
      source: "Composer",
    },
  );
}

/** The website's one notice for every box, with the words of its Settings. */
function reportNoRoom(options: ExternalToast): void {
  reportableErrorToast(
    "This browser is out of room.",
    {
      ...options,
      description:
        "What you typed may be lost if you close this page. Copy what you need, then use Clear local app state in Settings. It deletes all drafts and settings kept in this browser.",
    },
    {
      title: "This browser is out of room",
      message: "Draft storage was full.",
      code: null,
      source: "Composer",
    },
  );
}

/** By the person, or by a change of account. */
function noticeWasClosed(): boolean {
  const isNotice = (shown: { readonly id: string | number }): boolean =>
    shown.id === failureToast;
  return toast.getHistory().some(isNotice) && !toast.getToasts().some(isNotice);
}

// All writers share one Retry action. A specific warning stays visible
// until that work clears, even if another writer fails in the meantime.
function noticeDue(): DraftSaveFailure | null {
  const due = [...failures.values()];
  if (refusedKeys.size > 0) due.push(reportNoRoom);
  return (
    due.find((show) => show !== reportFailure && show !== reportNoRoom) ??
    due.find((show) => show === reportNoRoom) ??
    due.at(0) ??
    null
  );
}
function updateNotice(): void {
  const report = noticeHolds > 0 ? null : noticeDue();
  const retry = failures.size > 0;
  if (report === displayed && retry === offersRetry) return;
  displayed = report;
  offersRetry = retry;
  if (report === null) toast.dismiss(failureToast);
  else report(retryOptions());
}

/** An unsaved edit stays in this document until the account grant. Never
 * acknowledge queued work, or let it outlive a Clear. On the website it goes
 * on without its sign-in ({@link PhoneDraftCommits.goOnAlone}). */
export class PhoneDraftCommits {
  private readonly work: Work[] = [];
  // Durable work leaves the queue immediately. IDs stay held until the
  // matching view has been installed, even if a later append or read fails.
  private readonly heldIds = new Set<string>();
  private needsRefresh = false;
  private running = false;
  private granted = false;
  private failed = false;
  private readonly continuations = new Set<(saved: boolean) => void>();
  private readonly waiters = new Set<(saved: boolean) => void>();
  constructor(
    private readonly current: () => boolean,
    private readonly drained: () => void,
  ) {}
  holds(id: string): boolean {
    return this.heldIds.has(id);
  }
  get unsaved(): boolean {
    return this.work.length > 0 || this.needsRefresh;
  }
  get refused(): boolean {
    return this.failed;
  }
  afterRetry(): Promise<boolean> {
    return new Promise((resolve) => this.continuations.add(resolve));
  }
  wait(): Promise<boolean> {
    if (this.failed) return Promise.resolve(false);
    return new Promise((resolve) => this.waiters.add(resolve));
  }
  enqueue(commit: (() => void) | Work, ids: ReadonlySet<string>): void {
    const item =
      typeof commit === "function" ? { commit, report: reportFailure } : commit;
    this.hold(item, ids);
    this.retry(item);
  }
  // The append is already durable and we hold the grant. Retry can
  // finish replay and refresh, but must never append the deletion again.
  finishAppended(
    commit: () => void,
    ids: ReadonlySet<string>,
  ): Promise<boolean> {
    const completion = this.afterRetry();
    this.hold({ commit, report: reportFailure }, ids);
    try {
      this.commitGranted();
    } catch (error) {
      this.refuse(error);
    }
    return completion;
  }
  // A direct operation failed under its own grant. Retry only recovery of
  // durable work, then let the mounted caller recheck the live request.
  deferRecovery(commit: () => void, ids: ReadonlySet<string>): void {
    this.hold({ commit, report: reportFailure }, ids);
    this.refuse(null);
  }
  private hold(item: Work, ids: ReadonlySet<string>): void {
    this.work.push(item);
    for (const id of ids) this.heldIds.add(id);
    pending.add(this);
    guardUnload();
    tellUnsavedDraftsChange();
  }
  private finish(saved: boolean): void {
    this.running = false;
    for (const resolve of this.waiters) resolve(saved);
    this.waiters.clear();
    if (this.unsaved) return;
    for (const changed of readers) {
      for (const id of this.heldIds) changed.add(id);
    }
    this.heldIds.clear();
    for (const resolve of this.continuations) resolve(saved);
    this.continuations.clear();
    pending.delete(this);
    guardUnload();
    if (failures.delete(this)) updateNotice();
    this.failed = false;
    tellUnsavedDraftsChange();
  }
  /** The sign-in ended and the work is still saved, as cancelled work to
   * whoever waits for it: they would go on as the person who left. */
  goOnAlone(): void {
    for (const resolve of [...this.waiters, ...this.continuations])
      resolve(false);
    this.waiters.clear();
    this.continuations.clear();
    // The change of account also takes down the notice. Another refusal, once
    // everybody has heard of the change, shows it again.
    if (this.failed) void Promise.resolve().then(() => this.retry(null));
  }
  cancel(): void {
    this.work.length = 0;
    this.needsRefresh = false;
    this.finish(false);
  }
  private refuse(error: unknown): void {
    if (!this.unsaved) return;
    const asked = this.work[0]?.report ?? reportFailure;
    const full = isWebApp() && storageIsFull(error);
    const report = asked === reportFailure && full ? reportNoRoom : asked;
    this.failed = true;
    failures.set(this, report);
    this.finish(false);
    if (noticeWasClosed()) displayed = null;
    updateNotice();
    tellUnsavedDraftsChange();
  }
  commitGranted(): void {
    if (this.granted) return;
    this.granted = true;
    try {
      while (this.unsaved) {
        if (!this.current()) {
          this.cancel();
          return;
        }
        const next = this.work[0];
        if (this.work.length === 0) {
          this.drained();
          this.needsRefresh = false;
          continue;
        }
        next.commit();
        this.work.shift();
        this.needsRefresh = true;
      }
      this.finish(true);
    } finally {
      this.granted = false;
    }
  }
  retry(initiator: Work | null): void {
    if (this.running || !this.unsaved) return;
    this.running = true;
    let inline = true;
    let refused: Error | undefined;
    const commit = () => {
      try {
        this.commitGranted();
      } catch (error) {
        this.refuse(error);
        // Only a caller whose own write failed inline can catch the error.
        // A later enqueue or a Retry may be draining some earlier work.
        if (
          inline &&
          initiator !== null &&
          this.work[0] === initiator &&
          initiator.report === reportFailure
        )
          refused =
            error instanceof Error || error instanceof DOMException
              ? error
              : new Error("Draft write failed", { cause: error });
      }
    };
    void requireAccountStorageLock((turn) => turn("save", commit)).catch(
      (error: unknown) => this.refuse(error),
    );
    inline = false;
    if (refused !== undefined) throw refused;
  }
}

export function pendingPhoneDraftWrite(
  draftId: string,
): Promise<boolean> | null {
  const writes = [...pending].filter((writer) => writer.holds(draftId));
  return writes.length === 0
    ? null
    : Promise.all(writes.map((writer) => writer.wait())).then((results) =>
        results.every(Boolean),
      );
}

/** Unlike a flush, a deferred mirror operation survives a refused grant.
 * Cancellation discards it. Release the storage grant before any RPC. */
export function afterPhoneDraftSave(draftId: string, resume: () => void): void {
  const writers = [...pending].filter((writer) => writer.holds(draftId));
  if (!writers.length) {
    resume();
    return;
  }
  void Promise.all(writers.map((writer) => writer.afterRetry())).then(
    (results) => {
      if (results.every(Boolean)) afterPhoneDraftSave(draftId, resume);
    },
  );
}
