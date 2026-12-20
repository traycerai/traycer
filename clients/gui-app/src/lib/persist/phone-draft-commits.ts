import { toast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { requireAccountStorageLock } from "./account-storage-lock";

// A grant can begin and end inside an asynchronous mirror read. Keep the
// affected IDs only for collections still preparing or sending a snapshot.
const readers = new Set<Set<string>>();
export function observePhoneDraftCommits() {
  const changed = new Set<string>();
  readers.add(changed);
  return { changed, close: () => readers.delete(changed) };
}

const pending = new Set<PhoneDraftCommits>();
const failures = new Set<PhoneDraftCommits>();
const failureToast = "phone-draft-save-failed";
function preventLoss(event: BeforeUnloadEvent): void {
  if (pending.size > 0) event.preventDefault();
}
function retry(): void {
  for (const writes of [...pending]) writes.retry();
}

function reportFailure(): void {
  reportableErrorToast(
    "Your draft hasn't been saved.",
    {
      id: failureToast,
      description: "Keep this tab open and try saving again.",
      duration: Infinity,
      action: {
        label: "Retry",
        onClick: (event) => {
          event.preventDefault();
          retry();
        },
      },
    },
    {
      title: "Could not save a draft",
      message: "Draft storage was unavailable.",
      code: null,
      source: "Composer",
    },
  );
}

/** An unsaved edit stays in this document until the account grant. Never
 * acknowledge queued work, or let it outlive its sign-in or a Clear. */
export class PhoneDraftCommits {
  private readonly work: Array<() => void> = [];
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
  afterRetry(): Promise<boolean> {
    return new Promise((resolve) => this.continuations.add(resolve));
  }
  wait(): Promise<boolean> {
    if (this.failed) return Promise.resolve(false);
    return new Promise((resolve) => this.waiters.add(resolve));
  }
  enqueue(commit: () => void, ids: ReadonlySet<string>): void {
    this.work.push(commit);
    for (const id of ids) this.heldIds.add(id);
    if (pending.size === 0)
      window.addEventListener("beforeunload", preventLoss);
    pending.add(this);
    this.retry();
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
    if (!pending.size) {
      window.removeEventListener("beforeunload", preventLoss);
    }
    if (failures.delete(this) && failures.size === 0)
      toast.dismiss(failureToast);
    this.failed = false;
  }
  cancel(): void {
    this.work.length = 0;
    this.needsRefresh = false;
    this.finish(false);
  }
  private refuse(): void {
    if (!this.unsaved) return;
    const first = !this.failed;
    this.failed = true;
    failures.add(this);
    this.finish(false);
    if (first) reportFailure();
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
        next();
        this.work.shift();
        this.needsRefresh = true;
      }
      this.finish(true);
    } finally {
      this.granted = false;
    }
  }
  retry(): void {
    if (this.running || !this.unsaved) return;
    this.running = true;
    let inline = true;
    let refused: Error | undefined;
    void requireAccountStorageLock(() => {
      try {
        this.commitGranted();
      } catch (error) {
        this.refuse();
        if (inline)
          refused =
            error instanceof Error || error instanceof DOMException
              ? error
              : new Error("Draft write failed", { cause: error });
      }
    }).catch(() => this.refuse());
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
