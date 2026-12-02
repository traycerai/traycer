import { dirname, join } from "node:path";
import type {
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
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import type { UndeliveredSendsFs } from "./undelivered-sends-store";

export const LANDING_SENDS_FILE_NAME = "landing-sends.json";
const TMP_FILE_NAME = `${LANDING_SENDS_FILE_NAME}.tmp`;
/**
 * Files a clear leaves to this store: it empties its file itself under the
 * new generation, and an older one reads as cleared.
 */
export const LANDING_SENDS_CLEARED_BY_STORE: ReadonlySet<string> = new Set([
  LANDING_SENDS_FILE_NAME,
  TMP_FILE_NAME,
]);
/** The record envelope `DesktopStateService` writes. */
const FORMAT_VERSION = 1;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

type LandingSendWrite = "stamp" | "settle" | "retire" | "prune" | "clear";

/** A confirmed landing: copies still holding `fingerprint` are delivered. */
interface StoredDelivery {
  readonly draftId: string;
  /** The Send it delivered: a settlement of it repeated is answered again. */
  readonly epicId: string;
  readonly fingerprint: string;
  /** The delivery revision it raised the store to. */
  readonly revision: number;
}

interface LandingSendsState {
  readonly stamps: ReadonlyMap<string, LandingSendStamp>;
  readonly deliveries: readonly StoredDelivery[];
  readonly deliveryRevision: number;
  /**
   * Each draft id main decided to retire. No copy of it is admitted while
   * its deliveries are kept.
   */
  readonly retiring: ReadonlyMap<string, RetirementDecision>;
}

interface RetirementDecision {
  /** The id's latest delivery, decided on. */
  readonly revision: number;
  /**
   * The delivery revision the decision raised main to: once every live
   * window acknowledged it, each heard it and retired the id, so none
   * writes a copy again.
   */
  readonly decidedAt: number;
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
  /** Whether any window still holds a copy of `draftId`. */
  kept(draftId: string): boolean;
}

export interface LandingSendsAnswer {
  readonly response: LandingSendsResponse;
  /** The view changed: every window is told. */
  readonly changed: boolean;
  /** A landing this call confirmed: every copy still as sent goes. */
  readonly delivered: {
    readonly draftId: string;
    readonly fingerprint: string;
  } | null;
}

const EMPTY_STATE: LandingSendsState = {
  stamps: new Map(),
  deliveries: [],
  deliveryRevision: 0,
  retiring: new Map(),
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
 * A delivery is kept as long as a write from before it could still arrive:
 * until main's window file no longer holds a copy as sent, and every live
 * window has acknowledged it after sending main all it had. It is then
 * final: whether a copy is kept is settled, and one no window keeps goes
 * once a window has stored its retirement. A file this store cannot read is
 * retried, never served as empty.
 */
export class LandingSendStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private status: StoreStatus = { kind: "unread" };
  private readonly changeListeners = new Set<() => void>();
  private readonly loadListeners = new Set<() => void>();
  private readonly stopLedger: () => void;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  private readonly writeFailures = new Map<LandingSendWrite, number>();
  /**
   * Each renderer's acknowledged delivery revision, by its window: main
   * holds every write it made before it heard of them.
   */
  private readonly acks = new Map<string, number>();
  /** Every delivery up to this revision is gone from the window file. */
  private removalsWrittenUpTo = 0;
  /**
   * Each draft id a window stored the decided retirement of, at the
   * revision decided.
   */
  private readonly retired = new Map<string, number>();
  private windows: {
    readonly live: () => readonly string[];
    readonly copies: LandingDraftCopies;
  } | null = null;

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
    const parsed = parseFile(text, fence.cutoff);
    if (parsed.kind === "newer") {
      this.hold("a newer build wrote this file", null);
      return;
    }
    if (parsed.kind === "unreadable") {
      // Set aside, never served as empty while it is still the file.
      try {
        this.options.fs.rename(
          this.path,
          `${this.path}.unreadable-${this.options.clock.now()}`,
        );
        this.options.fs.syncDirectory(dirname(this.path));
      } catch (error) {
        this.hold(
          `unreadable (${parsed.reason}); could not set it aside`,
          error,
        );
        return;
      }
      this.options.logger.warn("[landing-sends] set an unreadable file aside", {
        reason: parsed.reason,
      });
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
    for (const listener of [...this.loadListeners]) listener();
    this.emit();
  }

  dispose(): void {
    this.stopLedger();
    this.retry?.cancel();
    this.retry = null;
    this.changeListeners.clear();
    this.loadListeners.clear();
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

  /**
   * The windows whose renderers can still write, and main's copies of their
   * drafts; until attached, no delivery is final.
   */
  attachWindows(
    live: () => readonly string[],
    copies: LandingDraftCopies,
  ): void {
    this.windows = { live, copies };
  }

  /**
   * A live window opened or closed, or a window's copies changed: a delivery
   * may now be final, or no longer kept.
   */
  windowsChanged(): void {
    this.prune();
  }

  /** The content fingerprints of `draftId` a confirmed landing delivered. */
  deliveredFingerprints(draftId: string): ReadonlySet<string> {
    if (this.status.kind !== "ready") return NO_FINGERPRINTS;
    const found = this.status.state.deliveries.filter(
      (delivery) => delivery.draftId === draftId,
    );
    return found.length === 0
      ? NO_FINGERPRINTS
      : new Set(found.map(({ fingerprint }) => fingerprint));
  }

  /** Whether main decided to retire `draftId`: no copy of it is admitted. */
  retiringDraft(draftId: string): boolean {
    return (
      this.status.kind === "ready" && this.status.state.retiring.has(draftId)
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
  view(copies: LandingDraftCopies): LandingSendsView | null {
    if (this.status.kind !== "ready") return null;
    return this.viewOf(this.status.state, copies);
  }

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    // A file that could not be read is tried again on every call.
    if (this.status.kind === "held") this.load();
    const status = this.status;
    if (status.kind !== "ready")
      return unchanged({
        kind: "unavailable",
        reason:
          status.kind === "unread" ? "the ledger is unread" : status.reason,
      });
    const { state } = status;
    switch (request.kind) {
      case "list":
        return unchanged({ kind: "listed", view: this.viewOf(state, copies) });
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
        return unchanged({
          kind: "acknowledged",
          view: this.viewOf(this.readyState(), copies),
        });
      case "retire":
        return this.retire(request, copies, state);
      case "retired":
        this.retired.set(
          request.draftId,
          Math.max(
            this.retired.get(request.draftId) ?? 0,
            Math.min(request.revision, state.deliveryRevision),
          ),
        );
        this.prune();
        return unchanged({
          kind: "retired",
          view: this.viewOf(this.readyState(), copies),
        });
      case "stamp":
        return this.stamp(request, windowId, copies, state);
      case "settle":
        return this.settle(request, copies, state);
    }
  }

  private stamp(
    request: Extract<LandingSendsRequest, { readonly kind: "stamp" }>,
    windowId: string | null,
    copies: LandingDraftCopies,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    if (state.stamps.has(request.draftId))
      return unchanged({ kind: "sending", view: this.viewOf(state, copies) });
    if (
      windowId === null ||
      copies.fingerprint(windowId, request.draftId) !==
        request.stamp.fingerprint
    )
      return unchanged({ kind: "changed", view: this.viewOf(state, copies) });
    const next: LandingSendsState = {
      ...state,
      stamps: new Map([...state.stamps, [request.draftId, request.stamp]]),
    };
    if (!this.commit(next, "stamp"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: { kind: "stamped", view: this.viewOf(next, copies) },
      changed: true,
      delivered: null,
    };
  }

  private settle(
    request: Extract<LandingSendsRequest, { readonly kind: "settle" }>,
    copies: LandingDraftCopies,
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
            delivery.epicId === request.epicId,
        );
      return unchanged({
        kind: repeated ? "settled" : "stale",
        view: this.viewOf(state, copies),
      });
    }
    const rest = new Map(state.stamps);
    rest.delete(request.draftId);
    const landed = request.outcome === "landed";
    const revision = state.deliveryRevision + (landed ? 1 : 0);
    const next: LandingSendsState = {
      ...state,
      stamps: rest,
      deliveryRevision: revision,
      deliveries: landed
        ? [
            ...state.deliveries,
            {
              draftId: request.draftId,
              epicId: stamp.epicId,
              fingerprint: stamp.fingerprint,
              revision,
            },
          ]
        : state.deliveries,
    };
    if (!this.commit(next, "settle"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: { kind: "settled", view: this.viewOf(next, copies) },
      changed: true,
      delivered: landed
        ? { draftId: request.draftId, fingerprint: stamp.fingerprint }
        : null,
    };
  }

  /**
   * Decide `draftId`'s retirement against main's live copies, in this one
   * synchronous turn: only while its latest delivery is final, with no Send
   * in flight and no copy in any window. Saved before it is
   * answered; from then on no copy of the id is admitted, so a copy main
   * took first keeps the id, and one after is refused.
   */
  private retire(
    request: Extract<LandingSendsRequest, { readonly kind: "retire" }>,
    copies: LandingDraftCopies,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    const { draftId, revision } = request;
    if (
      (state.retiring.get(draftId)?.revision ?? 0) >= revision &&
      revision > 0
    )
      return unchanged({ kind: "retiring", view: this.viewOf(state, copies) });
    const latest = Math.max(
      0,
      ...state.deliveries
        .filter((delivery) => delivery.draftId === draftId)
        .map((delivery) => delivery.revision),
    );
    if (
      latest === 0 ||
      !this.final(latest) ||
      state.stamps.has(draftId) ||
      copies.kept(draftId)
    )
      return unchanged({ kind: "kept", view: this.viewOf(state, copies) });
    const decidedAt = state.deliveryRevision + 1;
    const next: LandingSendsState = {
      ...state,
      deliveryRevision: decidedAt,
      retiring: new Map([
        ...state.retiring,
        [draftId, { revision: latest, decidedAt }],
      ]),
    };
    if (!this.commit(next, "retire"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: { kind: "retiring", view: this.viewOf(next, copies) },
      changed: true,
      delivered: null,
    };
  }

  /**
   * Whether every live window has acknowledged deliveries up to `revision`.
   * A live window that has not, whatever it read, holds every delivery open.
   */
  private final(revision: number): boolean {
    if (this.windows === null) return false;
    const live = this.windows.live();
    return (
      live.length > 0 &&
      live.every((windowId) => (this.acks.get(windowId) ?? 0) >= revision)
    );
  }

  /**
   * Drop the deliveries no write can still undo and nothing still needs:
   * their copies are gone from the window file; main decided their draft
   * id's retirement at or after them, and every live window has heard the
   * decision, so none writes a copy of the id again; and a window stored
   * the receipt, so a host that offers the draft back has it deleted. Main
   * decides only while no window keeps a copy, so while one is kept the
   * delivery stays: the id lives on, and only its content as sent is fenced.
   */
  private prune(): void {
    if (this.status.kind !== "ready" || this.windows === null) return;
    const { state } = this.status;
    const deliveries = state.deliveries.filter(({ draftId, revision }) => {
      const decided = state.retiring.get(draftId);
      return (
        revision > this.removalsWrittenUpTo ||
        decided === undefined ||
        revision > decided.revision ||
        !this.final(decided.decidedAt) ||
        revision > (this.retired.get(draftId) ?? 0)
      );
    });
    if (deliveries.length === state.deliveries.length) return;
    // An id's decision goes with its last delivery: renderers' receipts keep
    // it retired from then on.
    const remaining = new Set(deliveries.map(({ draftId }) => draftId));
    const retiring = new Map(
      [...state.retiring].filter(([draftId]) => remaining.has(draftId)),
    );
    if (!this.commit({ ...state, deliveries, retiring }, "prune")) return;
    for (const draftId of this.retired.keys())
      if (!remaining.has(draftId)) this.retired.delete(draftId);
  }

  private viewOf(
    state: LandingSendsState,
    copies: LandingDraftCopies,
  ): LandingSendsView {
    return {
      stamps: Object.fromEntries(state.stamps),
      deliveryRevision: state.deliveryRevision,
      deliveries: state.deliveries.map(
        ({ draftId, fingerprint, revision }) => ({
          draftId,
          fingerprint,
          revision,
          kept: copies.kept(draftId),
          final: this.final(revision),
        }),
      ),
    };
  }

  private readyState(): LandingSendsState {
    return this.status.kind === "ready" ? this.status.state : EMPTY_STATE;
  }

  /**
   * An accepted clear took every unsent draft, so every stamp and delivery
   * goes. The older file reads as cleared even if this rewrite fails.
   */
  private acceptClear(): void {
    if (this.status.kind !== "ready") {
      this.load();
      return;
    }
    const cleared: LandingSendsState = {
      ...EMPTY_STATE,
      deliveryRevision: this.status.state.deliveryRevision,
    };
    this.commit(cleared, "clear");
    this.status = { kind: "ready", state: cleared };
    this.emit();
  }

  /** Durable before memory: `false` leaves memory as it was. */
  private commit(next: LandingSendsState, what: LandingSendWrite): boolean {
    const fence = this.options.ledger.clearFence();
    if (fence === null) return false;
    try {
      this.options.fs.writeFile(this.tmpPath, fileText(next, fence.generation));
      this.options.fs.rename(this.tmpPath, this.path);
      this.options.fs.syncDirectory(dirname(this.path));
    } catch (error) {
      const retries = this.writeFailures.get(what);
      if (retries === undefined) {
        this.options.logger.warn("[landing-sends] could not save", {
          what,
          error: loggableError(error),
        });
      } else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
        this.options.logger.warn("[landing-sends] still could not save", {
          what,
          retries,
          error: loggableError(error),
        });
      }
      this.writeFailures.set(what, (retries ?? 0) + 1);
      return false;
    }
    if (this.writeFailures.delete(what)) {
      this.options.logger.info("[landing-sends] saved again", { what });
    }
    this.status = { kind: "ready", state: next };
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
    if (
      this.retryAttempt > 0 &&
      this.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0
    )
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

function fileText(state: LandingSendsState, generation: number): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    body: {
      stamps: Object.fromEntries(state.stamps),
      deliveries: state.deliveries,
      deliveryRevision: state.deliveryRevision,
      retiring: Object.fromEntries(state.retiring),
    },
  })}\n`;
}

type ParsedFile =
  | { readonly kind: "ok"; readonly state: LandingSendsState }
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

function parseFile(text: string | null, cutoff: number): ParsedFile {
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
    parsed.formatVersion !== FORMAT_VERSION ||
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
  // Written before an accepted clear: every draft it names is gone.
  if (generation < cutoff)
    return { kind: "ok", state: { ...EMPTY_STATE, deliveryRevision } };
  const stamps = new Map<string, LandingSendStamp>();
  for (const [draftId, value] of Object.entries(body.stamps)) {
    const stamp = parseStamp(value);
    if (stamp !== null) stamps.set(draftId, stamp);
  }
  const deliveries = body.deliveries.flatMap((value: unknown) => {
    const delivery = parseDelivery(value);
    return delivery === null ? [] : [delivery];
  });
  const retiring = new Map<string, RetirementDecision>();
  if (isRecord(body.retiring))
    for (const [draftId, value] of Object.entries(body.retiring)) {
      const decision = parseDecision(value);
      if (decision !== null) retiring.set(draftId, decision);
    }
  return {
    kind: "ok",
    state: { stamps, deliveries, deliveryRevision, retiring },
  };
}

function parseDecision(value: unknown): RetirementDecision | null {
  if (!isRecord(value)) return null;
  const { revision, decidedAt } = value;
  return typeof revision === "number" &&
    Number.isSafeInteger(revision) &&
    revision > 0 &&
    typeof decidedAt === "number" &&
    Number.isSafeInteger(decidedAt) &&
    decidedAt > revision
    ? { revision, decidedAt }
    : null;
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
  };
}

function parseDelivery(value: unknown): StoredDelivery | null {
  if (
    !isRecord(value) ||
    typeof value.draftId !== "string" ||
    typeof value.epicId !== "string" ||
    typeof value.fingerprint !== "string" ||
    typeof value.revision !== "number"
  )
    return null;
  return {
    draftId: value.draftId,
    epicId: value.epicId,
    fingerprint: value.fingerprint,
    revision: value.revision,
  };
}
