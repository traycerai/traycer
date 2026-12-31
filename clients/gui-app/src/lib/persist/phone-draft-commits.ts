import { toast, type ExternalToast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { requireAccountStorageLock } from "./account-storage-lock";
import type { UnsavedBox } from "./phone-draft-journal";
import { phoneDraftLifetimeKey } from "./phone-draft-lifetime";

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

/** Also called when the account or the local data's lifetime changed. */
export function tellUnsavedDraftsChange(): void {
  for (const [id, { lifetime }] of refusedTexts)
    if (lifetime !== storedLifetime()) refusedTexts.delete(id);
  guardUnload();
  updateNotice();
  for (const listener of [...listeners]) listener();
}

function preventLoss(event: BeforeUnloadEvent): void {
  // Room can have come since. Refused texts save at once, so the page may go.
  // A chat's draft waits for its turn: only when the person stays is it certain
  // to come.
  if (isWebApp()) retryUnsavedDrafts();
  if (unsavedForThisPerson()) event.preventDefault();
}
function unsavedForThisPerson(): boolean {
  return pending.size > 0 || textsOfThisPerson().length > 0;
}
function guardUnload(): void {
  if (unsavedForThisPerson())
    window.addEventListener("beforeunload", preventLoss);
  else window.removeEventListener("beforeunload", preventLoss);
}
/** Tries every edit that is not saved again. */
export function retryUnsavedDrafts(): void {
  for (const writes of [...pending]) writes.retry(null);
  saveRefusedTexts();
}

/** Typed text that Local Storage refused, as it would be saved under `key`. */
export interface RefusedText {
  readonly key: string;
  readonly text: string;
  readonly box: UnsavedBox;
}

/** What one store of the website could not save for one person. */
interface RefusedTexts {
  readonly source: "start-page" | "answer";
  readonly owner: string;
  readonly texts: readonly RefusedText[];
  /** Saves them through the store, or `false` when that person has left it. */
  readonly save: () => boolean;
}

const refusedTexts = new Map<
  string,
  RefusedTexts & {
    readonly lifetime: string | null;
    /** What the storage held under each key when it refused the text. */
    readonly before: ReadonlyMap<string, string | null>;
  }
>();

const storedLifetime = (): string | null =>
  window.localStorage.getItem(phoneDraftLifetimeKey);

/**
 * All that `source` now holds of `owner` and storage refused. It stays theirs:
 * when they leave, only the page they leave through shows it, and the next
 * person sees and is asked nothing.
 */
export function setRefusedTexts(refused: RefusedTexts): void {
  const id = `${refused.source}/${refused.owner}`;
  if (refused.texts.length === 0) {
    if (!refusedTexts.delete(id)) return;
  } else {
    refusedTexts.set(id, {
      ...refused,
      lifetime: storedLifetime(),
      before: new Map(
        refused.texts.map(({ key }) => [key, window.localStorage.getItem(key)]),
      ),
    });
    if (noticeWasClosed()) displayed = null;
  }
  tellUnsavedDraftsChange();
}

export function refusedTextsOf(
  theirs: (owner: string) => boolean,
): readonly RefusedText[] {
  return [...refusedTexts.values()].flatMap(({ owner, texts }) =>
    theirs(owner) ? texts : [],
  );
}

export function dropRefusedTexts(owner: string): void {
  for (const [id, refused] of refusedTexts)
    if (refused.owner === owner) refusedTexts.delete(id);
}

function textsOfThisPerson(): readonly RefusedText[] {
  const person = useAuthStore.getState().contextMetadata?.userId ?? null;
  return refusedTextsOf((owner) => person === null || owner === person);
}

function saveRefusedTexts(): void {
  for (const refused of [...refusedTexts.values()]) {
    if (refused.save()) continue;
    // Its store is another person's by now. Another tab's later save stands.
    setRefusedTexts({
      ...refused,
      texts: refused.texts.filter(
        ({ key, text }) =>
          window.localStorage.getItem(key) !== refused.before.get(key) ||
          !saveText(key, text),
      ),
    });
  }
}

/** Writes typed text to Local Storage. Whether it stayed; it never throws. */
export function saveText(key: string, text: string): boolean {
  try {
    window.localStorage.setItem(key, text);
    return window.localStorage.getItem(key) === text;
  } catch (error) {
    appLogger.warn("[drafts] storage refused typed text", {
      error: describeLogError(error),
    });
    return false;
  }
}

/** The most characters a browser keeps in Local Storage for one site. */
const LOCAL_STORAGE_CHARACTERS = 5 * 1024 * 1024;

function reportOfTexts(): readonly DraftSaveFailure[] {
  const texts = textsOfThisPerson();
  if (texts.length === 0) return [];
  return texts.every(({ text }) => text.length > LOCAL_STORAGE_CHARACTERS)
    ? [reportTooLarge]
    : [reportFailure];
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
    action: {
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

/** No Retry: only a computer, or a copy the person makes, can keep it. */
function reportTooLarge(options: ExternalToast): void {
  reportableErrorToast(
    "This draft is too large to save in this browser.",
    {
      ...options,
      action: undefined,
      description:
        "It is lost if you close this tab. Copy it, or connect a computer.",
    },
    {
      title: "A draft is too large to save",
      message: "The draft is larger than the browser's storage.",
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
// until that work clears, even if another writer fails in the meantime. A
// draft that Retry cannot save gives way to work that it can.
function noticeDue(): DraftSaveFailure | null {
  const due = [...failures.values(), ...reportOfTexts()];
  return (
    due.find((show) => show !== reportFailure && show !== reportTooLarge) ??
    due.find((show) => show === reportFailure) ??
    due.at(0) ??
    null
  );
}
function updateNotice(): void {
  const report = noticeHolds > 0 ? null : noticeDue();
  if (report === displayed) return;
  displayed = report;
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
    } catch {
      this.refuse();
    }
    return completion;
  }
  // A direct operation failed under its own grant. Retry only recovery of
  // durable work, then let the mounted caller recheck the live request.
  deferRecovery(commit: () => void, ids: ReadonlySet<string>): void {
    this.hold({ commit, report: reportFailure }, ids);
    this.refuse();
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
  private refuse(): void {
    if (!this.unsaved) return;
    const report = this.work[0]?.report ?? reportFailure;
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
        this.refuse();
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
    void requireAccountStorageLock((turn) => turn("save", commit)).catch(() =>
      this.refuse(),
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
