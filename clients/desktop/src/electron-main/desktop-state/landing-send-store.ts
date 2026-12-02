import { dirname, join } from "node:path";
import type {
  LandingSendStamp,
  LandingSendStamps,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { isRecord } from "../browser-view/guards";
import type {
  DesktopStateClock,
  DesktopStateLogger,
} from "./desktop-state-service";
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
/**
 * Deliveries kept to fence a late write of a delivered draft. A window
 * writes its copy within moments; the oldest go first past this many.
 */
const MAX_DELIVERIES = 256;

/** A confirmed landing: copies still holding `fingerprint` are delivered. */
interface LandingDelivery {
  readonly draftId: string;
  readonly epicId: string;
  readonly fingerprint: string;
  readonly deliveredAt: number;
}

interface LandingSendsState {
  readonly stamps: ReadonlyMap<string, LandingSendStamp>;
  readonly deliveries: readonly LandingDelivery[];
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

/** The content fingerprint of a window's copy of a draft in main; `null` without one. */
export type LandingDraftCopyFingerprint = (
  windowId: string,
  draftId: string,
) => string | null;

export interface LandingSendsAnswer {
  readonly response: LandingSendsResponse;
  /** The stamps changed: every window is told. */
  readonly changed: boolean;
  /** A landing this call confirmed: every copy still as sent goes. */
  readonly delivered: {
    readonly draftId: string;
    readonly fingerprint: string;
  } | null;
}

const EMPTY_STATE: LandingSendsState = { stamps: new Map(), deliveries: [] };

/**
 * The landing drafts with a Send in flight, and the drafts a Send delivered.
 *
 * Every call runs whole inside one synchronous IPC turn of the main process,
 * so two windows are serialized and each compare-and-set judges the live
 * stamps. A change is answered only once its file is renamed into place and
 * the folder is synced; memory takes it only then, so nothing is answered,
 * shown or filtered from a change the disk does not hold.
 */
export class LandingSendStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private status: StoreStatus = { kind: "unread" };
  private readonly changeListeners = new Set<
    (stamps: LandingSendStamps) => void
  >();
  private readonly stopLedger: () => void;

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
      else if (change.kind === "ledger-ready" && this.status.kind === "unread")
        this.load();
    });
  }

  /** Read the file. Called once the service has loaded, before any window exists. */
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
    this.status = {
      kind: "ready",
      state: parsed.kind === "ok" ? parsed.state : EMPTY_STATE,
    };
    this.emit();
  }

  dispose(): void {
    this.stopLedger();
    this.changeListeners.clear();
  }

  /** Every window hears each change; the caller tells the writer itself. */
  onChange(listener: (stamps: LandingSendStamps) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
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

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copyFingerprint: LandingDraftCopyFingerprint,
  ): LandingSendsAnswer {
    const status = this.status;
    if (status.kind !== "ready")
      return unchanged({
        kind: "unavailable",
        reason:
          status.kind === "unread" ? "the ledger is unread" : status.reason,
      });
    const { state } = status;
    const stamps = stampRecord(state);
    switch (request.kind) {
      case "list":
        return unchanged({ kind: "listed", stamps });
      case "stamp": {
        if (state.stamps.has(request.draftId))
          return unchanged({ kind: "sending", stamps });
        if (
          windowId === null ||
          copyFingerprint(windowId, request.draftId) !==
            request.stamp.fingerprint
        )
          return unchanged({ kind: "changed", stamps });
        const next: LandingSendsState = {
          ...state,
          stamps: new Map([...state.stamps, [request.draftId, request.stamp]]),
        };
        if (!this.commit(next, "stamp"))
          return unchanged({ kind: "unavailable", reason: "not saved" });
        return {
          response: { kind: "stamped", stamps: stampRecord(next) },
          changed: true,
          delivered: null,
        };
      }
      case "settle": {
        const stamp = state.stamps.get(request.draftId);
        if (
          stamp === undefined ||
          stamp.epicId !== request.epicId ||
          stamp.sentAt !== request.sentAt
        )
          return unchanged({ kind: "stale", stamps });
        const rest = new Map(state.stamps);
        rest.delete(request.draftId);
        const landed = request.outcome === "landed";
        const next: LandingSendsState = {
          stamps: rest,
          deliveries: landed
            ? [
                ...state.deliveries,
                {
                  draftId: request.draftId,
                  epicId: stamp.epicId,
                  fingerprint: stamp.fingerprint,
                  deliveredAt: this.options.clock.now(),
                },
              ].slice(-MAX_DELIVERIES)
            : state.deliveries,
        };
        if (!this.commit(next, "settle"))
          return unchanged({ kind: "unavailable", reason: "not saved" });
        return {
          response: { kind: "settled", stamps: stampRecord(next) },
          changed: true,
          delivered: landed
            ? { draftId: request.draftId, fingerprint: stamp.fingerprint }
            : null,
        };
      }
    }
  }

  /**
   * An accepted clear took every unsent draft, so every stamp and delivery
   * goes. The older file reads as cleared even if this rewrite fails.
   */
  private acceptClear(): void {
    if (this.status.kind === "held") this.status = { kind: "unread" };
    if (this.status.kind === "unread") {
      this.load();
      return;
    }
    this.commit(EMPTY_STATE, "clear");
    this.status = { kind: "ready", state: EMPTY_STATE };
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
        error,
      });
      return false;
    }
    this.status = { kind: "ready", state: next };
    return true;
  }

  private hold(reason: string, error: unknown): void {
    this.status = { kind: "held", reason };
    this.options.logger.warn("[landing-sends] not served", { reason, error });
  }

  private emit(): void {
    if (this.status.kind !== "ready") return;
    const stamps = stampRecord(this.status.state);
    for (const listener of [...this.changeListeners]) listener(stamps);
  }
}

const NO_FINGERPRINTS: ReadonlySet<string> = new Set();

function unchanged(response: LandingSendsResponse): LandingSendsAnswer {
  return { response, changed: false, delivered: null };
}

function stampRecord(state: LandingSendsState): LandingSendStamps {
  return Object.fromEntries(state.stamps);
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
  // Written before an accepted clear: every draft it names is gone.
  if (generation < cutoff) return { kind: "ok", state: EMPTY_STATE };
  const stamps = new Map<string, LandingSendStamp>();
  for (const [draftId, value] of Object.entries(body.stamps)) {
    const stamp = parseStamp(value);
    if (stamp !== null) stamps.set(draftId, stamp);
  }
  const deliveries = body.deliveries.flatMap((value: unknown) => {
    const delivery = parseDelivery(value);
    return delivery === null ? [] : [delivery];
  });
  return { kind: "ok", state: { stamps, deliveries } };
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

function parseDelivery(value: unknown): LandingDelivery | null {
  if (
    !isRecord(value) ||
    typeof value.draftId !== "string" ||
    typeof value.epicId !== "string" ||
    typeof value.fingerprint !== "string" ||
    typeof value.deliveredAt !== "number"
  )
    return null;
  return {
    draftId: value.draftId,
    epicId: value.epicId,
    fingerprint: value.fingerprint,
    deliveredAt: value.deliveredAt,
  };
}
