import { dirname, join } from "node:path";
import type {
  LandingDraftDeleteTarget,
  LandingSendSettlement,
  LandingSendStamp,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { isRecord } from "../browser-view/guards";
import type {
  DesktopStateClock,
  DesktopStateLogger,
  DesktopStateTimer,
} from "./desktop-state-service";
import {
  confirmLandingDraftHostDelete,
  EMPTY_LANDING_DRAFT_RETIREMENTS,
  migrateLandingDraftRetirements,
  readLandingDraftRetirements,
  retireLandingDraftId,
  trimLandingDraftRetirements,
  type LandingDraftRetiredState,
  type LandingDraftRetirements,
} from "./landing-draft-retirements";
import { loggableError } from "./loggable-error";
import type { UndeliveredSendsFs } from "./undelivered-sends-store";

export const LANDING_SENDS_FILE_NAME = "landing-sends.json";
const TMP_FILE_NAME = `${LANDING_SENDS_FILE_NAME}.tmp`;
/**
 * Files a Clear leaves to this store so delivery evidence survives it.
 */
export const LANDING_SENDS_CLEARED_BY_STORE: ReadonlySet<string> = new Set([
  LANDING_SENDS_FILE_NAME,
  TMP_FILE_NAME,
]);
/** The record envelope `DesktopStateService` writes. */
const FORMAT_VERSION = 2;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** While held, one line in this many retries says so again. */
const STILL_HELD_LOG_EVERY = 10;

/** A confirmed landing and the host row it consumed. */
interface StoredDelivery {
  readonly draftId: string;
  /** The Send it delivered: a settlement of it repeated is answered again. */
  readonly epicId: string;
  readonly deleteTarget: LandingDraftDeleteTarget | null;
  readonly fingerprint: string | null;
  readonly sentAt: number | null;
  /** A Clear took the draft before the create settled. */
  readonly cleared: boolean;
  /** The delivery revision it raised the store to. */
  readonly revision: number;
}

interface LandingSendsState {
  readonly stamps: ReadonlyMap<string, LandingSendStamp>;
  readonly deliveries: readonly StoredDelivery[];
  readonly deliveryRevision: number;
  readonly clearedStampIds: ReadonlySet<string>;
  readonly retirements: LandingDraftRetirements;
}

type StoreStatus =
  /** The ledger is unread: a file cannot be told apart from a cleared one. */
  | { readonly kind: "unread" }
  | { readonly kind: "held"; readonly reason: string }
  | { readonly kind: "ready"; readonly state: LandingSendsState };

/** What the store needs from `DesktopStateService`. */
export interface LandingSendsLedger {
  clearFence(): {
    readonly generation: number;
    readonly cutoff: number;
  } | null;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

/** What a call needs to know of main's copies of the landing drafts. */
export interface LandingDraftCopies {
  /** The content fingerprint of `windowId`'s copy; `null` without one. */
  fingerprint(windowId: string, draftId: string): string | null;
}

export interface LandingSendsAnswer {
  readonly response: LandingSendsResponse;
  /** The view changed: every window is told. */
  readonly changed: boolean;
  /** The draft id consumed by the landing this call confirmed. */
  readonly delivered: string | null;
}

const EMPTY_STATE: LandingSendsState = {
  stamps: new Map(),
  deliveries: [],
  deliveryRevision: 0,
  clearedStampIds: new Set(),
  retirements: EMPTY_LANDING_DRAFT_RETIREMENTS,
};

/**
 * The landing drafts with a Send in flight, and the drafts a Send delivered.
 *
 * Every call runs whole inside one synchronous IPC turn of the main process,
 * so two windows are serialized and each compare-and-set judges the live
 * stamps. A change is answered only once its file is renamed into place and
 * the folder is synced; memory takes it only then, so nothing is answered,
 * shown or filtered from a change the disk does not hold.
 *
 * A delivery can be pruned after the owner confirms deletion and the window
 * file holds the removals. A compact tombstone then fences stale directory
 * heads and delayed local writes across restarts.
 */
export class LandingSendStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private status: StoreStatus = { kind: "unread" };
  private readonly changeListeners = new Set<() => void>();
  private readonly retirementListeners = new Set<() => void>();
  private readonly loadListeners = new Set<() => void>();
  private readonly stopLedger: () => void;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  /**
   * Each renderer's acknowledged delivery revision, by its window: main
   * holds every write it made before it heard of them.
   */
  private readonly acks = new Map<string, number>();
  /** Every delivery up to this revision is gone from the window file. */
  private removalsWrittenUpTo = 0;
  /** Only this main process can have live originating Create callbacks. */
  private readonly createWindows = new Map<string, string>();
  private liveWindows: (() => readonly string[]) | null = null;

  constructor(
    private readonly options: {
      readonly directory: string;
      readonly fs: UndeliveredSendsFs;
      readonly clock: DesktopStateClock;
      readonly logger: DesktopStateLogger;
      readonly ledger: LandingSendsLedger;
    },
  ) {
    this.path = join(options.directory, LANDING_SENDS_FILE_NAME);
    this.tmpPath = join(options.directory, TMP_FILE_NAME);
    this.stopLedger = options.ledger.onChange((change) => {
      if (change.kind === "cleared") this.acceptClear();
      else if (change.kind === "ledger-ready" && this.status.kind !== "ready")
        this.load();
    });
  }

  /** Read the file. Called once the service has loaded, and again until it reads. */
  load(): void {
    const fence = this.options.ledger.clearFence();
    if (fence === null) return;
    let text: string | null;
    try {
      text = this.options.fs.readFile(this.path);
    } catch (error) {
      if (!isMissing(error)) {
        this.hold("could not read the file", error);
        return;
      }
      text = null;
    }
    const parsed = parseFile(text, fence.cutoff, this.options.clock.now());
    if (parsed.kind === "newer") {
      this.hold("a newer build wrote this file", null);
      return;
    }
    if (parsed.kind === "unreadable") {
      this.hold(`unreadable (${parsed.reason})`, null);
      return;
    }
    this.retry?.cancel();
    this.retry = null;
    if (this.status.kind === "held")
      this.options.logger.info("[landing-sends] served again", {
        retries: this.retryAttempt,
      });
    this.retryAttempt = 0;
    this.status = {
      kind: "ready",
      state: parsed.kind === "ok" ? parsed.state : EMPTY_STATE,
    };
    this.prune();
    this.emitRetirementChange();
    for (const listener of [...this.loadListeners]) listener();
    this.emit();
  }

  dispose(): void {
    this.stopLedger();
    this.retry?.cancel();
    this.retry = null;
    this.changeListeners.clear();
    this.loadListeners.clear();
    this.retirementListeners.clear();
  }

  /** A change not made by a window's call: a load or a clear. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** The deliveries became readable: a copy served meanwhile is judged again. */
  onDeliveriesLoaded(listener: () => void): () => void {
    this.loadListeners.add(listener);
    return () => {
      this.loadListeners.delete(listener);
    };
  }

  attachWindows(live: () => readonly string[]): void {
    this.liveWindows = live;
  }

  windowsChanged(): void {
    const live = new Set(this.liveWindows?.() ?? []);
    for (const windowId of this.acks.keys())
      if (!live.has(windowId)) this.acks.delete(windowId);
    for (const [draftId, windowId] of this.createWindows)
      if (!live.has(windowId)) this.createWindows.delete(draftId);
    this.prune();
  }

  retirementReady(): boolean {
    return this.status.kind === "ready";
  }

  /** The admission authority for persisted, mirrored and imported IDs. */
  retiredState(draftId: string): LandingDraftRetiredState {
    if (this.status.kind !== "ready") return "unknown";
    return this.status.state.retirements.entries.has(draftId)
      ? "retired"
      : "live";
  }

  onRetirementChange(listener: () => void): () => void {
    this.retirementListeners.add(listener);
    return () => {
      this.retirementListeners.delete(listener);
    };
  }

  deliveriesAvailable(): boolean {
    return this.retirementReady();
  }

  isDeliveredDraft(draftId: string): boolean {
    return this.retiredState(draftId) === "retired";
  }

  sentFingerprints(draftId: string): ReadonlySet<string> {
    if (this.status.kind !== "ready") return NO_FINGERPRINTS;
    return new Set(
      this.status.state.deliveries.flatMap((delivery) =>
        delivery.draftId === draftId && delivery.fingerprint !== null
          ? [delivery.fingerprint]
          : [],
      ),
    );
  }

  lastSentAt(draftId: string): number | null {
    if (this.status.kind !== "ready") return null;
    return (
      this.status.state.deliveries.findLast(
        (delivery) => delivery.draftId === draftId,
      )?.sentAt ?? null
    );
  }

  deliveryRevision(): number {
    return this.status.kind === "ready"
      ? this.status.state.deliveryRevision
      : 0;
  }

  /** The window file no longer holds a delivered copy up to `revision`. */
  removalsWritten(revision: number): void {
    if (revision <= this.removalsWrittenUpTo) return;
    this.removalsWrittenUpTo = revision;
    this.prune();
  }

  /** What every window hears: the stamps, and the deliveries still kept. */
  view(): LandingSendsView | null {
    if (this.status.kind !== "ready") return null;
    return this.viewOf(this.status.state);
  }

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    // A file that could not be read is tried again on every call.
    if (this.status.kind === "held" && request.kind !== "check-draft")
      this.load();
    const status = this.status;
    if (status.kind !== "ready")
      return unchanged({
        kind: "unavailable",
        reason:
          status.kind === "unread" ? "the ledger is unread" : status.reason,
      });
    const { state } = status;
    switch (request.kind) {
      case "check-draft":
        return unchanged({
          kind: "draft-checked",
          delivered: this.retiredState(request.draftId) === "retired",
        });
      case "list":
        return unchanged({ kind: "listed", view: this.viewOf(state) });
      case "ack":
        if (windowId !== null)
          this.acks.set(
            windowId,
            Math.max(
              this.acks.get(windowId) ?? 0,
              Math.min(request.revision, state.deliveryRevision),
            ),
          );
        this.prune();
        return {
          response: {
            kind: "acknowledged",
            view: this.viewOf(this.readyState()),
          },
          changed: true,
          delivered: null,
        };
      case "resolve-delete-target":
        return this.resolveDeleteTarget(request, state);
      case "confirm-delete":
        return this.confirmDelete(request, state);
      case "stamp":
        return this.stamp(request, windowId, copies, state);
      case "settle":
        return this.settle(request, state);
    }
  }

  private stamp(
    request: Extract<LandingSendsRequest, { readonly kind: "stamp" }>,
    windowId: string | null,
    copies: LandingDraftCopies,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    if (state.stamps.has(request.draftId))
      return unchanged({ kind: "sending", view: this.viewOf(state) });
    if (
      windowId === null ||
      this.retiredState(request.draftId) !== "live" ||
      copies.fingerprint(windowId, request.draftId) !==
        request.stamp.fingerprint
    )
      return unchanged({ kind: "changed", view: this.viewOf(state) });
    const next: LandingSendsState = {
      ...state,
      stamps: new Map([...state.stamps, [request.draftId, request.stamp]]),
    };
    if (!this.commit(next, "stamp"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    this.createWindows.set(request.draftId, windowId);
    return {
      response: { kind: "stamped", view: this.viewOf(next) },
      changed: true,
      delivered: null,
    };
  }

  private settle(
    request: Extract<LandingSendsRequest, { readonly kind: "settle" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    const stamp = state.stamps.get(request.draftId);
    if (
      stamp === undefined ||
      stamp.epicId !== request.epicId ||
      stamp.sentAt !== request.sentAt
    ) {
      // A landing main saved, whose answer was lost, is answered again.
      const repeated =
        request.outcome === "landed" &&
        state.deliveries.some(
          (delivery) =>
            delivery.draftId === request.draftId &&
            delivery.epicId === request.epicId &&
            !delivery.cleared,
        );
      return unchanged({
        kind: repeated ? "settled" : "stale",
        view: this.viewOf(state),
      });
    }
    if (
      state.clearedStampIds.has(request.draftId) &&
      this.deadlineCannotSettleClearedSend(request.draftId, request.outcome)
    )
      return unchanged({ kind: "held-after-clear", view: this.viewOf(state) });
    const rest = new Map(state.stamps);
    rest.delete(request.draftId);
    const clearedStampIds = new Set(state.clearedStampIds);
    const cleared = clearedStampIds.delete(request.draftId);
    const landed = request.outcome === "landed";
    const revision = state.deliveryRevision + (landed ? 1 : 0);
    const next: LandingSendsState = {
      ...state,
      stamps: rest,
      clearedStampIds,
      deliveryRevision: revision,
      retirements: landed
        ? retireLandingDraftId(
            state.retirements,
            request.draftId,
            this.options.clock.now(),
          )
        : state.retirements,
      deliveries: landed
        ? [
            ...state.deliveries,
            {
              draftId: request.draftId,
              epicId: stamp.epicId,
              fingerprint: stamp.fingerprint,
              sentAt: stamp.sentAt,
              deleteTarget: {
                hostId: stamp.draftHostId ?? stamp.hostId,
                accountId: stamp.accountId,
              },
              cleared,
              revision,
            },
          ]
        : state.deliveries,
    };
    if (!this.commit(next, "settle"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    this.createWindows.delete(request.draftId);
    return {
      response: {
        kind: cleared ? "stale" : "settled",
        view: this.viewOf(next),
      },
      changed: true,
      delivered: landed ? request.draftId : null,
    };
  }

  private deadlineCannotSettleClearedSend(
    draftId: string,
    outcome: LandingSendSettlement,
  ): boolean {
    return (
      outcome === "deadline-given-up" ||
      (outcome === "deadline-absent" && this.createWindows.has(draftId))
    );
  }

  private resolveDeleteTarget(
    {
      draftId,
      hostId,
      accountId,
    }: Extract<LandingSendsRequest, { readonly kind: "resolve-delete-target" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    if (
      hostDeleteConfirmed(state, draftId) ||
      !state.deliveries.some(
        (delivery) =>
          delivery.draftId === draftId && delivery.deleteTarget === null,
      )
    )
      return unchanged({ kind: "stale", view: this.viewOf(state) });
    const next = {
      ...state,
      deliveries: state.deliveries.map((delivery) =>
        delivery.draftId === draftId && delivery.deleteTarget === null
          ? { ...delivery, deleteTarget: { hostId, accountId } }
          : delivery,
      ),
    };
    if (!this.commit(next, "resolve-delete-target"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: { kind: "delete-target-resolved", view: this.viewOf(next) },
      changed: true,
      delivered: null,
    };
  }

  private confirmDelete(
    request: Extract<LandingSendsRequest, { readonly kind: "confirm-delete" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    const delivery = state.deliveries.find(
      ({ draftId, revision }) =>
        draftId === request.draftId && revision === request.revision,
    );
    if (
      delivery?.deleteTarget?.hostId !== request.hostId ||
      delivery.deleteTarget.accountId !== request.accountId ||
      !this.final(delivery.revision)
    )
      return unchanged({ kind: "stale", view: this.viewOf(state) });
    const next = {
      ...state,
      retirements: confirmLandingDraftHostDelete(
        state.retirements,
        request.draftId,
      ),
    };
    if (!this.commit(next, "confirm-delete"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    this.prune();
    return {
      response: {
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private final(revision: number): boolean {
    const live = this.liveWindows?.() ?? [];
    return (
      live.length > 0 &&
      live.every((windowId) => (this.acks.get(windowId) ?? 0) >= revision)
    );
  }

  private prune(): void {
    if (this.status.kind !== "ready") return;
    const { state } = this.status;
    const deliveries = state.deliveries.filter(
      ({ draftId, revision }) =>
        revision > this.removalsWrittenUpTo ||
        !hostDeleteConfirmed(state, draftId),
    );
    const retirements = trimLandingDraftRetirements(
      state.retirements,
      this.options.clock.now(),
      new Set(deliveries.map(({ draftId }) => draftId)),
    );
    if (
      deliveries.length !== state.deliveries.length ||
      retirements !== state.retirements
    )
      this.commit({ ...state, deliveries, retirements }, "prune");
  }

  private viewOf(state: LandingSendsState): LandingSendsView {
    const stamps = [...state.stamps];
    return {
      stamps: Object.fromEntries(
        stamps.filter(([id]) => !state.clearedStampIds.has(id)),
      ),
      clearedStamps: Object.fromEntries(
        stamps.filter(([id]) => state.clearedStampIds.has(id)),
      ),
      retiredDraftIds: [...state.retirements.entries]
        .filter(([, entry]) => entry.hostDeleteConfirmed)
        .map(([id]) => id),
      deliveryRevision: state.deliveryRevision,
      deliveries: state.deliveries.map(
        ({ draftId, revision, deleteTarget }) => ({
          draftId,
          revision,
          deleteTarget: hostDeleteConfirmed(state, draftId)
            ? null
            : deleteTarget,
          final: this.final(revision),
        }),
      ),
    };
  }

  private readyState(): LandingSendsState {
    return this.status.kind === "ready" ? this.status.state : EMPTY_STATE;
  }

  /** Clear removes local drafts while their creates can still land. */
  private acceptClear(): void {
    if (this.status.kind !== "ready") {
      this.load();
      return;
    }
    const { state } = this.status;
    const cleared = {
      ...state,
      clearedStampIds: new Set(state.stamps.keys()),
    };
    // The ledger cutoff also marks these stamps on reload if this write fails.
    this.commit(cleared, "clear");
    this.status = { kind: "ready", state: cleared };
    this.emit();
  }

  /** Durable before memory: `false` leaves memory as it was. */
  private commit(next: LandingSendsState, what: string): boolean {
    const fence = this.options.ledger.clearFence();
    if (fence === null) return false;
    try {
      this.options.fs.writeFile(this.tmpPath, fileText(next, fence.generation));
      this.options.fs.rename(this.tmpPath, this.path);
      this.options.fs.syncDirectory(dirname(this.path));
    } catch (error) {
      this.options.logger.warn("[landing-sends] could not save", {
        what,
        error: loggableError(error),
      });
      return false;
    }
    const previous = this.status.kind === "ready" ? this.status.state : null;
    this.status = { kind: "ready", state: next };
    if (next.retirements !== previous?.retirements) this.emitRetirementChange();
    return true;
  }

  /**
   * Serve nothing until the file reads. A window's call reads it again, so
   * only entering the hold is logged, and every so many retries after.
   */
  private hold(reason: string, error: unknown): void {
    if (this.status.kind !== "held")
      this.options.logger.warn("[landing-sends] not served", {
        reason,
        error: loggableError(error),
      });
    this.status = { kind: "held", reason };
    if (this.retry !== null) return;
    if (this.retryAttempt > 0 && this.retryAttempt % STILL_HELD_LOG_EVERY === 0)
      this.options.logger.warn("[landing-sends] still not served", {
        reason,
        retries: this.retryAttempt,
      });
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** this.retryAttempt,
      RETRY_MAX_MS,
    );
    this.retryAttempt += 1;
    this.retry = this.options.clock.schedule(delay, () => {
      this.retry = null;
      if (this.status.kind === "held") this.load();
    });
  }

  private emitRetirementChange(): void {
    for (const listener of [...this.retirementListeners]) listener();
  }

  private emit(): void {
    for (const listener of [...this.changeListeners]) listener();
  }
}

const NO_FINGERPRINTS: ReadonlySet<string> = new Set();

function unchanged(response: LandingSendsResponse): LandingSendsAnswer {
  return { response, changed: false, delivered: null };
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function hostDeleteConfirmed(
  state: LandingSendsState,
  draftId: string,
): boolean {
  return state.retirements.entries.get(draftId)?.hostDeleteConfirmed === true;
}

function fileText(state: LandingSendsState, generation: number): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    body: {
      stamps: Object.fromEntries(state.stamps),
      deliveries: state.deliveries,
      deliveryRevision: state.deliveryRevision,
      clearedStampIds: [...state.clearedStampIds],
      retirements: {
        sequence: state.retirements.sequence,
        entries: Object.fromEntries(state.retirements.entries),
      },
    },
  })}\n`;
}

type ParsedFile =
  | { readonly kind: "ok"; readonly state: LandingSendsState }
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

function parseFile(
  text: string | null,
  cutoff: number,
  now: number,
): ParsedFile {
  if (text === null) return { kind: "ok", state: EMPTY_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "unreadable", reason: "not JSON" };
  }
  if (!isRecord(parsed) || typeof parsed.formatVersion !== "number")
    return { kind: "unreadable", reason: "no format version" };
  if (parsed.formatVersion > FORMAT_VERSION) return { kind: "newer" };
  const body = parsed.body;
  if (
    (parsed.formatVersion !== 1 && parsed.formatVersion !== FORMAT_VERSION) ||
    !isRecord(body) ||
    !isRecord(body.stamps) ||
    !Array.isArray(body.deliveries)
  )
    return { kind: "unreadable", reason: "bad envelope" };
  const generation =
    typeof parsed.generation === "number" &&
    Number.isSafeInteger(parsed.generation)
      ? parsed.generation
      : 0;
  const deliveryRevision =
    typeof body.deliveryRevision === "number" &&
    Number.isSafeInteger(body.deliveryRevision)
      ? body.deliveryRevision
      : 0;
  const stamps = new Map<string, LandingSendStamp>();
  for (const [draftId, value] of Object.entries(body.stamps)) {
    const stamp = parseStamp(value);
    if (stamp !== null) stamps.set(draftId, stamp);
  }
  const deliveries = body.deliveries.flatMap((value: unknown) => {
    const delivery = parseDelivery(value);
    return delivery === null ? [] : [delivery];
  });
  const clearedStampIds =
    generation < cutoff
      ? new Set(stamps.keys())
      : parseIds(body.clearedStampIds);
  const retirements =
    parsed.formatVersion === 1
      ? migrateLandingDraftRetirements(
          deliveries.map(({ draftId, sentAt }) => [draftId, sentAt ?? now]),
          parseIds(body.retiredDraftIds),
          now,
        )
      : readLandingDraftRetirements(body.retirements);
  if (
    retirements === null ||
    deliveries.some(({ draftId }) => !retirements.entries.has(draftId))
  )
    return { kind: "unreadable", reason: "bad draft retirements" };
  return {
    kind: "ok",
    state: {
      stamps,
      deliveries,
      deliveryRevision,
      clearedStampIds,
      retirements,
    },
  };
}

function parseIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value)
      ? value.filter((id: unknown): id is string => typeof id === "string")
      : [],
  );
}

function parseStamp(value: unknown): LandingSendStamp | null {
  if (
    !isRecord(value) ||
    typeof value.epicId !== "string" ||
    typeof value.hostId !== "string" ||
    typeof value.accountId !== "string" ||
    typeof value.sentAt !== "number" ||
    typeof value.fingerprint !== "string"
  )
    return null;
  return {
    epicId: value.epicId,
    hostId: value.hostId,
    accountId: value.accountId,
    sentAt: value.sentAt,
    fingerprint: value.fingerprint,
    draftHostId:
      typeof value.draftHostId === "string" ? value.draftHostId : undefined,
  };
}

function parseDelivery(value: unknown): StoredDelivery | null {
  if (
    !isRecord(value) ||
    typeof value.draftId !== "string" ||
    typeof value.epicId !== "string" ||
    typeof value.revision !== "number"
  )
    return null;
  return {
    draftId: value.draftId,
    epicId: value.epicId,
    revision: value.revision,
    fingerprint:
      typeof value.fingerprint === "string" ? value.fingerprint : null,
    sentAt:
      typeof value.sentAt === "number" && Number.isSafeInteger(value.sentAt)
        ? value.sentAt
        : null,
    cleared: value.cleared === true,
    deleteTarget: parseDeleteTarget(value.deleteTarget),
  };
}

function parseDeleteTarget(value: unknown): LandingDraftDeleteTarget | null {
  return isRecord(value) &&
    typeof value.hostId === "string" &&
    typeof value.accountId === "string"
    ? { hostId: value.hostId, accountId: value.accountId }
    : null;
}
