/**
 * The desktop side of a marked pending send, faked outside the window: the
 * main process's undelivered-sends store and its landing-return driver proof.
 * The renderer's stores, driver, dispatch and strip are the real ones, on the
 * legacy pending fixture.
 *
 * The bridge is installed before the fixture is imported: the pending stores
 * choose their desktop storage when they load.
 */
import { afterEach, beforeEach, expect, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { v4 as uuidv4 } from "uuid";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  PENDING_SEND_SURFACE_PREFIX,
  pendingSandboxRecoveryDraftId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  dispatchRetryHolds,
  stageRetryHolds,
  undeliveredSendRecordPrefix,
  type UndeliveredSendWrite,
  type UndeliveredSendWriteOutcome,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
  UNDELIVERED_SEND_TOMBSTONE,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { bindPendingLandingWake } from "@traycer-clients/shared/pending-landing-return-operations";
import type {
  PendingLandingConfirmExistingRequest,
  PendingLandingConfirmExistingResult,
  PendingLandingPrepareCommand,
  PendingLandingReturnSync,
  PendingLandingDriverObservationResult,
  PendingLandingDriverProofResult,
} from "@traycer-clients/shared/pending-landing-return-operations";
import {
  installDesktopUndeliveredSends,
  type UndeliveredSendsBridge,
} from "@/lib/persist/undelivered-sends-port";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import type { PreferenceAdmission } from "@/lib/persist/preference-storage";
import type { PendingSandboxSendDispatch } from "@/stores/sandboxes/pending-sandbox-send-store";
import type { StoppedSandboxSendReceipt } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

/** The desktop account seam: who the window is signed in as, and its clear. */
const seam = vi.hoisted(() => ({
  accountId: "user-1",
  clearRevision: 0,
  admitted: true,
}));

/** The promises the real driver handed back from each dispatch runner. */
const runs = vi.hoisted(() => ({
  marked: [] as Promise<void>[],
  legacy: [] as Promise<void>[],
}));

// Account admission and credential custody belong to the desktop's account
// layer. Only these reads are replaced; every other export is the real one.
vi.mock("@/lib/persist/preference-storage", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/persist/preference-storage")
  >()),
  desktopWriteAdmission: (): PreferenceAdmission | null =>
    seam.admitted
      ? {
          admissionId: 1,
          accountId: seam.accountId,
          writeAdmissionId: 1,
          clearRevision: seam.clearRevision,
        }
      : null,
  currentDesktopClearRevision: (): number => seam.clearRevision,
}));

vi.mock(
  "@/lib/sandboxes/pending-landing-return-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/sandboxes/pending-landing-return-client")
    >()),
    captureRecordedReturnAuthority: (
      accountId: string,
      clearRevision: number,
    ): (() => boolean) | null =>
      seam.admitted &&
      accountId === seam.accountId &&
      clearRevision === seam.clearRevision
        ? () => seam.admitted
        : null,
  }),
);

// A call-through spy, attached before the consumer imports the module: it
// keeps the exact promise each runner returned.
vi.mock("@/lib/sandboxes/pending-sandbox-dispatch", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/sandboxes/pending-sandbox-dispatch")
    >();
  return {
    ...original,
    runMarkedPendingDispatch: (
      ...args: Parameters<typeof original.runMarkedPendingDispatch>
    ): Promise<void> => {
      const run = original.runMarkedPendingDispatch(...args);
      runs.marked.push(run);
      return run;
    },
    runPendingDispatch: (
      ...args: Parameters<typeof original.runPendingDispatch>
    ): Promise<void> => {
      const run = original.runPendingDispatch(...args);
      runs.legacy.push(run);
      return run;
    },
  };
});

export type DriverOutcome = "recorded" | "held" | "uncertain";
type OutcomeKind =
  | "record-driver-receipt"
  | "refuse-driver"
  | "uncertain-driver"
  | "retry-driver"
  | "return-driver"
  | "wake-driver"
  | "wake-failed-driver"
  | "stop-driver"
  | "presence-driver";
type DriverRequest = Extract<PendingLandingReturnSync, { kind: OutcomeKind }>;

/** Every token-scoped driver write main answers through `driverWrite`. */
const OUTCOME_KINDS: Readonly<Record<OutcomeKind, true>> = {
  "record-driver-receipt": true,
  "refuse-driver": true,
  "uncertain-driver": true,
  "retry-driver": true,
  "return-driver": true,
  "wake-driver": true,
  "wake-failed-driver": true,
  "stop-driver": true,
  "presence-driver": true,
};

function isDriverRequest(
  request: PendingLandingReturnSync,
): request is DriverRequest {
  return Object.hasOwn(OUTCOME_KINDS, request.kind);
}

/** The record a token-scoped driver write targets. */
interface DriverTarget {
  readonly kind: OutcomeKind;
  readonly pendingId: string;
  readonly token: string;
}

interface ScriptedOutcome {
  readonly answer: DriverOutcome;
  /** Whether main's bytes changed, whatever it answered. */
  readonly applied: boolean;
}

interface Slot {
  readonly token: string;
  readonly pendingRaw: string;
  readonly stageRaw: string;
  readonly state: "unclaimed" | "claimed";
  readonly unissued: boolean;
}

/** The give-back draft main inserted into the Start page for a returned send. */
export interface InsertedDraft {
  readonly draftId: string;
  readonly content: unknown;
  readonly text: unknown;
  readonly destination: unknown;
}

interface DriverWrite {
  readonly stageRaw: string | null;
  readonly pendingRaw: string;
}

/** One request that reached main, in order. */
export interface BridgeCall {
  readonly channel: "call" | "sync" | "prepare";
  readonly kind: string;
  /** The record key, the store name, or the pending id of a sync kind. */
  readonly key: string | null;
  /** The write's own kind, for a `write` call. */
  readonly writeKind: string | null;
}

function recordOf(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected a JSON object");
  }
  return Object.fromEntries(Object.entries(parsed));
}

const PENDING_STORE = persistKey(STORE_KEYS.pendingSandboxSend);
const STAGE_STORE = persistKey(STORE_KEYS.stagedSandboxSend);
const RETRY_PREFIX = "retry-request:";

/** The pending record's key in main's store. */
export function pendingKeyOf(id: string): string {
  return recordMapStorageKey(PENDING_STORE, id);
}

/** The key of the Retry mailbox beside a pending record. */
export function retryKeyOf(id: string): string {
  return recordMapStorageKey(PENDING_STORE, `${RETRY_PREFIX}${id}`);
}

/** The key of the Retry mailbox beside a pending send's stage. */
export function stageRetryKeyOf(id: string): string {
  return recordMapStorageKey(
    STAGE_STORE,
    `${RETRY_PREFIX}${PENDING_SEND_SURFACE_PREFIX}${id}`,
  );
}

/** The key of the stage a pending send's create runs under. */
export function stageKeyOf(id: string): string {
  return recordMapStorageKey(
    STAGE_STORE,
    `${PENDING_SEND_SURFACE_PREFIX}${id}`,
  );
}

/**
 * Main's undelivered-sends store and its driver proof. Each sync kind answers
 * as the bridge's contract lists it. A write main records applies the bytes
 * main writes, and is never announced to the window that asked for it.
 */
class FakeMain {
  private readonly entries = new Map<string, string>();
  private readonly slots = new Map<string, Slot>();
  private readonly scripted = new Map<OutcomeKind, ScriptedOutcome[]>();
  readonly calls: BridgeCall[] = [];
  /** Drafts main inserted for a give-back, by draft id. */
  readonly drafts = new Map<string, InsertedDraft>();
  /** Why each recorded give-back was asked for, in order. */
  readonly returnReasons: string[] = [];
  /** How many give-backs main committed. */
  commits = 0;
  /** How many driver proofs asked for an unissued record. */
  unissuedPrepares = 0;
  /** Sends whose landing source main committed as retired, by pending id. */
  readonly retiredSources = new Set<string>();
  private readonly returns = new Map<string, { token: string; raw: string }>();
  private prepareHolds = 0;
  private readonly syncWaiters: Array<{
    readonly kind: string;
    readonly count: number;
    readonly reached: () => void;
  }> = [];
  private prepareGate: Promise<void> | null = null;

  /** Forget main's records, what a test asked of main and what it scripted. */
  reset(): void {
    this.syncWaiters.length = 0;
    this.entries.clear();
    this.calls.length = 0;
    this.slots.clear();
    this.scripted.clear();
    this.returns.clear();
    this.drafts.clear();
    this.returnReasons.length = 0;
    this.commits = 0;
    this.unissuedPrepares = 0;
    this.retiredSources.clear();
    this.prepareHolds = 0;
    this.prepareGate = null;
  }

  /** Answer the next `count` landing-return prepares held, as a window that went away. */
  holdPrepares(count: number): void {
    this.prepareHolds = count;
  }

  /** Hold every landing-return prepare until the returned release is called. */
  gatePrepares(): () => void {
    let release: () => void = () => undefined;
    this.prepareGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.prepareGate = null;
      release();
    };
  }

  clearCalls(): void {
    this.calls.length = 0;
  }

  setRaw(key: string, value: string): void {
    this.entries.set(key, value);
  }

  raw(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  /** The next answer of `kind`, once; `applied` says whether main writes. */
  script(kind: OutcomeKind, answer: DriverOutcome, applied: boolean): void {
    const queue = this.scripted.get(kind) ?? [];
    queue.push({ answer, applied });
    this.scripted.set(kind, queue);
  }

  call(request: UndeliveredSendsRequest): UndeliveredSendsResponse {
    switch (request.kind) {
      case "list": {
        this.calls.push({
          channel: "call",
          kind: "list",
          key: request.name,
          writeKind: null,
        });
        const prefix = undeliveredSendRecordPrefix(request.name);
        const entries = Object.fromEntries(
          [...this.entries].filter(
            ([key]) => key === request.name || key.startsWith(prefix),
          ),
        );
        return { kind: "list", revision: seam.clearRevision, entries };
      }
      case "get":
        this.calls.push({
          channel: "call",
          kind: "get",
          key: request.key,
          writeKind: null,
        });
        return {
          kind: "value",
          revision: seam.clearRevision,
          value: this.entries.get(request.key) ?? null,
        };
      case "write": {
        const outcomes = request.writes.map((write) => {
          this.calls.push({
            channel: "call",
            kind: "write",
            key: "key" in write ? write.key : write.name,
            writeKind: write.kind,
          });
          return this.applyWrite(write);
        });
        return { kind: "written", revision: seam.clearRevision, outcomes };
      }
    }
  }

  private applyWrite(write: UndeliveredSendWrite): UndeliveredSendWriteOutcome {
    switch (write.kind) {
      case "put": {
        const current = this.entries.get(write.key) ?? null;
        if (current === write.value) return "unchanged";
        if (current !== write.expected) return "conflict";
        this.entries.set(write.key, write.value);
        return "written";
      }
      case "put-retry": {
        const send = this.entries.get(write.guard.sendKey);
        if (send === undefined) return "refused";
        const request = recordOf(write.value);
        let holds: boolean;
        if (write.guard.kind === "dispatch") {
          holds = dispatchRetryHolds(recordOf(send), request);
        } else {
          const stage = this.entries.get(write.guard.stageKey);
          holds =
            stage !== undefined &&
            stageRetryHolds(
              recordOf(send),
              recordOf(stage),
              write.guard.userId,
              write.guard.clientRequestId,
              request,
            );
        }
        if (!holds) return "refused";
        this.entries.set(write.key, write.value);
        return "written";
      }
      case "remove-store":
      case "cap-delivered":
        return "unchanged";
    }
  }

  /** The reply of `finishLandingReturn`, by kind. */
  finish(request: PendingLandingReturnSync): unknown {
    this.recordSync(request);
    if (isDriverRequest(request)) return this.driverWrite(request);
    switch (request.kind) {
      case "source-removal-capability":
        return "source-removal-v1";
      // The landing draft this send came from is gone from main's drafts.
      case "unclaimed-source-absence":
        return "source-absent";
      case "source-retired":
        return this.retiredSources.has(request.pendingId)
          ? "source-retired"
          : "held";
      case "prepare-driver":
        return this.prepare(request);
      case "check-driver":
        return this.live(request.pendingId, request.token) === null
          ? "held"
          : "driver-current";
      case "claim-driver":
        return this.claim(request);
      case "observe-driver":
        return this.observe(
          request.pendingId,
          request.token,
          request.strict === true,
        );
      case "finish":
        return this.commit(request.pendingId, request.token);
      case "cancel":
        return this.cancel(request.pendingId, request.token);
      default:
        return "held";
    }
  }

  private recordSync(request: PendingLandingReturnSync): void {
    this.calls.push({
      channel: "sync",
      kind: request.kind,
      key: "pendingId" in request ? request.pendingId : null,
      writeKind: null,
    });
    for (const waiter of [...this.syncWaiters]) {
      if (this.asked(waiter.kind) < waiter.count) continue;
      this.syncWaiters.splice(this.syncWaiters.indexOf(waiter), 1);
      waiter.reached();
    }
  }

  private asked(kind: string): number {
    return this.calls.filter(
      (call) => call.channel === "sync" && call.kind === kind,
    ).length;
  }

  /** Settles once main has been asked `kind` `count` times. */
  whenAsked(kind: string, count: number): Promise<void> {
    if (this.asked(kind) >= count) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.syncWaiters.push({ kind, count, reached: resolve });
    return promise;
  }

  private claim(
    request: Extract<PendingLandingReturnSync, { kind: "claim-driver" }>,
  ): "held" | "claimed" {
    const slot = this.live(request.pendingId, request.token);
    if (slot === null || slot.state !== "unclaimed" || slot.unissued)
      return "held";
    this.slots.delete(request.pendingId);
    this.entries.set(pendingKeyOf(request.pendingId), request.claimedRaw);
    return "claimed";
  }

  private cancel(pendingId: string, token: string): "cancelled" {
    const slot = this.slots.get(pendingId);
    if (slot?.token === token) this.slots.delete(pendingId);
    if (this.returns.get(pendingId)?.token === token)
      this.returns.delete(pendingId);
    return "cancelled";
  }

  /** The token-scoped driver writes, by kind. */
  private driverWrite(request: DriverRequest): DriverOutcome {
    switch (request.kind) {
      case "record-driver-receipt":
        return this.writeClaimed(request, (raw) =>
          isRecord(raw.dispatch)
            ? {
                stageRaw: null,
                pendingRaw: JSON.stringify({
                  ...raw,
                  dispatch: null,
                  delivery: raw.dispatch.delivery,
                }),
              }
            : null,
        );
      case "refuse-driver":
        return this.writeClaimed(request, (raw, stage) =>
          isRecord(raw.dispatch) &&
          raw.dispatch.status === "sending" &&
          stage.failure === null
            ? {
                stageRaw: JSON.stringify({
                  ...stage,
                  failure: { kind: "not-sent" },
                }),
                pendingRaw: JSON.stringify({ ...raw, dispatch: null }),
              }
            : null,
        );
      case "uncertain-driver":
        return this.writeClaimed(request, (raw) =>
          isRecord(raw.dispatch) && raw.dispatch.status === "sending"
            ? {
                stageRaw: null,
                pendingRaw: JSON.stringify({
                  ...raw,
                  dispatch: { ...raw.dispatch, status: "uncertain" },
                }),
              }
            : null,
        );
      case "retry-driver":
        return this.writeClaimed(request, (raw) =>
          this.retried(raw, request.pendingId, request.requestId),
        );
      case "wake-driver":
        return this.writeClaimed(request, (raw) =>
          this.updateWake(raw, request),
        );
      case "wake-failed-driver":
        return this.writeClaimed(request, (raw) => wakeFailed(raw, request));
      case "return-driver":
        this.returnReasons.push(request.reason);
        return this.writeProof(
          request,
          request.reason === "cancel"
            ? (slot) => slot.state === "unclaimed" && slot.unissued
            : (slot) => slot.state === "claimed" && !slot.unissued,
          (raw) => this.returned(raw, request.returnedRaw),
          (raw) => this.returned(raw, request.returnedRaw),
        );
      case "stop-driver":
        return this.writeProof(
          request,
          (slot) => slot.state === "unclaimed" && slot.unissued,
          (raw, stage) => stopped(raw, stage),
          null,
        );
      case "presence-driver":
        return this.writeProof(
          request,
          (slot) =>
            (slot.state === "claimed" && !slot.unissued) ||
            (slot.state === "unclaimed" && slot.unissued),
          (raw, stage) =>
            presence(raw, stage, request.sandboxId, request.rowSeen),
          null,
        );
    }
  }

  /** The async landing return: main inserts the give-back draft, then a token. */
  async prepareLanding(
    request: PendingLandingPrepareCommand,
  ): Promise<unknown> {
    const id = "pendingId" in request ? request.pendingId : null;
    this.calls.push({
      channel: "prepare",
      kind: "kind" in request ? request.kind : "prepare",
      key: id,
      writeKind: null,
    });
    if ("kind" in request)
      return request.kind === "confirm-existing"
        ? this.confirmExisting(request)
        : { kind: "held" };
    const gate = this.prepareGate;
    if (gate !== null) await gate;
    if (this.prepareHolds > 0) {
      this.prepareHolds -= 1;
      return { kind: "held" };
    }
    const raw = this.entries.get(pendingKeyOf(request.pendingId));
    if (raw === undefined || raw !== request.expectedRaw)
      return { kind: "held" };
    const record = recordOf(raw);
    if (
      record.dispatch !== null ||
      !isRecord(record.landingSource) ||
      !isRecord(record.returnRequested)
    )
      return { kind: "held" };
    const draftId = pendingSandboxRecoveryDraftId(request.pendingId);
    if (!this.drafts.has(draftId))
      this.drafts.set(draftId, {
        draftId,
        content: record.content,
        text: record.text,
        destination: record.returnRequested.destination,
      });
    const token = uuidv4();
    this.returns.set(request.pendingId, { token, raw });
    return { kind: "prepared", token };
  }

  /**
   * Main's confirm by existence, on the served record and stage the caller
   * read: an unconfirmed, unclaimed marked record naming its task host and
   * its source's mirror host, with no proof over it. Its landing has ended,
   * so its source is gone; main writes only the confirmation.
   */
  private confirmExisting(
    request: PendingLandingConfirmExistingRequest,
  ): PendingLandingConfirmExistingResult {
    const key = pendingKeyOf(request.pendingId);
    if (
      this.slots.has(request.pendingId) ||
      this.entries.get(key) !== request.expectedRaw ||
      this.entries.get(stageKeyOf(request.pendingId)) !==
        request.expectedStageRaw
    )
      return { kind: "held" };
    const record = recordOf(request.expectedRaw);
    if (
      record.epicConfirmed !== false ||
      (record.dispatch ?? null) !== null ||
      !isRecord(record.landingSource) ||
      typeof record.taskHostId !== "string" ||
      !Object.hasOwn(record, "sourceMirrorHostId")
    )
      return { kind: "held" };
    const raw = JSON.stringify({ ...record, epicConfirmed: true });
    this.entries.set(key, raw);
    return { kind: "confirmed", raw };
  }

  /** The commit: the pending record is tombstoned over exactly what was prepared. */
  private commit(pendingId: string, token: string): "committed" | "held" {
    const prepared = this.returns.get(pendingId);
    if (prepared?.token !== token) return "held";
    this.returns.delete(pendingId);
    const key = pendingKeyOf(pendingId);
    if (this.entries.get(key) !== prepared.raw) return "held";
    this.entries.set(key, "null");
    this.commits += 1;
    return "committed";
  }

  private prepare(
    request: Extract<PendingLandingReturnSync, { kind: "prepare-driver" }>,
  ): PendingLandingDriverProofResult {
    const pendingRaw = this.entries.get(pendingKeyOf(request.pendingId));
    const stageRaw = this.entries.get(stageKeyOf(request.pendingId));
    if (
      this.slots.has(request.pendingId) ||
      pendingRaw === undefined ||
      stageRaw === undefined ||
      pendingRaw !== request.expectedRaw ||
      stageRaw !== request.expectedStageRaw
    )
      return { kind: "held" };
    const dispatch = recordOf(pendingRaw).dispatch ?? null;
    const state = dispatch === null ? "unclaimed" : "claimed";
    const unissued = request.unissued === true;
    if (unissued) this.unissuedPrepares += 1;
    // An unissued proof is for an unclaimed record; only it may stand on a
    // stage that has failed.
    if (unissued ? state !== "unclaimed" : recordOf(stageRaw).failure !== null)
      return { kind: "held" };
    const token = uuidv4();
    this.slots.set(request.pendingId, {
      token,
      pendingRaw,
      stageRaw,
      state,
      unissued,
    });
    return { kind: "driver-ready", token, state };
  }

  /** The slot of this token while main still serves exactly its bytes. */
  private live(pendingId: string, token: string): Slot | null {
    const slot = this.slots.get(pendingId);
    if (slot?.token !== token) return null;
    if (
      this.entries.get(pendingKeyOf(pendingId)) === slot.pendingRaw &&
      this.entries.get(stageKeyOf(pendingId)) === slot.stageRaw
    )
      return slot;
    this.slots.delete(pendingId);
    return null;
  }

  private observe(
    pendingId: string,
    token: string,
    strict: boolean,
  ): PendingLandingDriverObservationResult {
    const slot = this.live(pendingId, token);
    // A claim's boundary, or an unclaimed record's stage-run boundary on an
    // unissued proof.
    if (slot === null || (slot.state === "claimed") === slot.unissued)
      return "held";
    this.slots.delete(pendingId);
    const original = recordOf(slot.pendingRaw);
    const prior = original.observationRequestedAt;
    const at = Date.now();
    if (strict) {
      // A dispatch-phase wake's boundary: strictly after the last.
      if (typeof prior === "number" && at <= prior) return "held";
    } else if (
      (slot.state === "claimed" && typeof prior !== "number") ||
      (prior !== undefined && (typeof prior !== "number" || at < prior))
    ) {
      // A clock that went back holds; the same millisecond keeps it.
      return "held";
    }
    if (!strict && isRecord(original.dispatch))
      delete original.dispatch.wakeUnconfirmed;
    const raw = JSON.stringify({ ...original, observationRequestedAt: at });
    this.entries.set(pendingKeyOf(pendingId), raw);
    return { kind: "observed", raw };
  }

  private updateWake(
    raw: Record<string, unknown>,
    { change, pendingId }: Extract<DriverRequest, { kind: "wake-driver" }>,
  ): DriverWrite | null {
    const { dispatch } = raw;
    if (!isRecord(dispatch) || dispatch.status !== "sending") return null;
    const held = dispatch.wakeUnconfirmed;
    if (change.kind === "check") {
      const text = this.entries.get(retryKeyOf(pendingId));
      if (text === undefined) return null;
      const request = recordOf(text);
      if (
        request.id !== change.requestId ||
        request.checkWakeAt !== change.requestedAt ||
        !dispatchRetryHolds(raw, request)
      )
        return null;
      return {
        stageRaw: null,
        pendingRaw: JSON.stringify({ ...raw, retryHandledId: request.id }),
      };
    }
    if (
      change.kind === "spend" &&
      (!isRecord(held) ||
        held.resent ||
        held.repeatOwnerId !== undefined ||
        held.requestedAt !== change.requestedAt)
    )
      return null;
    const wakeUnconfirmed =
      change.kind === "hold"
        ? bindPendingLandingWake(this.entries, raw, change.wake)
        : { ...(isRecord(held) ? held : {}), resent: true };
    if (wakeUnconfirmed === null) return null;
    return {
      stageRaw: null,
      pendingRaw: JSON.stringify({
        ...raw,
        dispatch: { ...dispatch, wakeUnconfirmed },
      }),
    };
  }

  /** main's retry: a mailbox that still holds, and a strictly later boundary. */
  private retried(
    raw: Record<string, unknown>,
    pendingId: string,
    requestId: string,
  ): DriverWrite | null {
    const { dispatch, observationRequestedAt: prior } = raw;
    const retryable =
      isRecord(dispatch) &&
      (dispatch.status === "uncertain" ||
        (dispatch.status === "sending" && dispatch.blocker === "wake"));
    if (
      !retryable ||
      typeof prior !== "number" ||
      raw.retryHandledId === requestId
    )
      return null;
    const mailbox = this.entries.get(retryKeyOf(pendingId));
    if (mailbox === undefined) return null;
    const request = recordOf(mailbox);
    if (request.id !== requestId || !dispatchRetryHolds(raw, request))
      return null;
    // Main holds a boundary the clock has not strictly passed.
    const at = Date.now();
    if (at <= prior) return null;
    return {
      stageRaw: null,
      pendingRaw: JSON.stringify({
        ...raw,
        dispatch: {
          input: dispatch.input,
          status: "sending",
          delivery: dispatch.delivery,
        },
        retryHandledId: requestId,
        observationRequestedAt: at,
      }),
    };
  }

  /** One token-scoped write to a claimed record, stage first. */
  private writeClaimed(
    target: DriverTarget,
    next: (
      raw: Record<string, unknown>,
      stage: Record<string, unknown>,
    ) => DriverWrite | null,
  ): DriverOutcome {
    return this.writeProof(
      target,
      (slot) => slot.state === "claimed" && !slot.unissued,
      next,
      null,
    );
  }

  /** The record a give-back writes: nothing changes but its claim and intent. */
  private returned(
    raw: Record<string, unknown>,
    returnedRaw: string,
  ): DriverWrite | null {
    if (Object.hasOwn(raw, "returnRequested")) return null;
    const returned = recordOf(returnedRaw);
    if (
      returned.epicConfirmed !== true ||
      returned.dispatch !== null ||
      !isRecord(returned.returnRequested) ||
      !isRecord(returned.landingSource)
    )
      return null;
    const { dispatch: _before, ...before } = raw;
    const { dispatch: _after, returnRequested: _intent, ...after } = returned;
    return JSON.stringify(before) === JSON.stringify(after)
      ? { stageRaw: null, pendingRaw: returnedRaw }
      : null;
  }

  private writeProof(
    { kind, pendingId, token }: DriverTarget,
    accept: (slot: Slot) => boolean,
    next: (
      raw: Record<string, unknown>,
      stage: Record<string, unknown>,
    ) => DriverWrite | null,
    stageless: ((raw: Record<string, unknown>) => DriverWrite | null) | null,
  ): DriverOutcome {
    const slot = this.live(pendingId, token);
    if (slot === null || !accept(slot)) return "held";
    // As main: on a record whose stage is gone only an unissued return is written.
    const gone = slot.stageRaw === UNDELIVERED_SEND_TOMBSTONE;
    if (gone && (stageless === null || !slot.unissued)) return "held";
    this.slots.delete(pendingId);
    const raw = recordOf(slot.pendingRaw);
    const planned =
      gone && stageless !== null
        ? stageless(raw)
        : next(raw, recordOf(slot.stageRaw));
    if (planned === null) return "held";
    const scripted = this.scripted.get(kind)?.shift() ?? {
      answer: "recorded",
      applied: true,
    };
    if (scripted.applied) {
      if (planned.stageRaw !== null)
        this.entries.set(stageKeyOf(pendingId), planned.stageRaw);
      this.entries.set(pendingKeyOf(pendingId), planned.pendingRaw);
    }
    return scripted.answer;
  }
}

/**
 * Main's Stop intent, as its `stop-driver` writes it: strictly after the last
 * boundary, on a stage that names its created sandbox.
 */
function stopped(
  raw: Record<string, unknown>,
  stage: Record<string, unknown>,
): DriverWrite | null {
  const prior = raw.observationRequestedAt;
  const at = Date.now();
  if (
    (prior !== undefined && (typeof prior !== "number" || at <= prior)) ||
    stage.createdSandboxId === null
  )
    return null;
  return {
    stageRaw: null,
    pendingRaw: JSON.stringify({
      ...raw,
      stopRequested: true,
      stopRequestedAt: at,
      observationRequestedAt: at,
      stopStage: stage,
    }),
  };
}

/**
 * Main's presence, as its `presence-driver` writes it: the stage's own created
 * sandbox once the stage names one, before that only on an unclaimed creating
 * stage; a row seen only for the presence already named or the stage's own.
 */
function presence(
  raw: Record<string, unknown>,
  stage: Record<string, unknown>,
  sandboxId: string,
  rowSeen: boolean,
): DriverWrite | null {
  const prior = isRecord(raw.createdSandbox) ? raw.createdSandbox : null;
  const priorId = typeof prior?.sandboxId === "string" ? prior.sandboxId : null;
  const stageId =
    typeof stage.createdSandboxId === "string" ? stage.createdSandboxId : null;
  const unclaimed = (raw.dispatch ?? null) === null;
  if (
    stageId === null
      ? !unclaimed || stage.phase !== "creating"
      : stageId !== sandboxId
  )
    return null;
  if (
    rowSeen &&
    priorId !== sandboxId &&
    !(priorId === null && stageId === sandboxId)
  )
    return null;
  if (priorId === sandboxId && prior?.rowSeen === rowSeen) return null;
  return {
    stageRaw: null,
    pendingRaw: JSON.stringify({
      ...raw,
      createdSandbox: { sandboxId, rowSeen },
    }),
  };
}

/** main's wake failure: a plain sending dispatch now blocked on the wake. */
function wakeFailed(
  raw: Record<string, unknown>,
  request: Extract<DriverRequest, { kind: "wake-failed-driver" }>,
): DriverWrite | null {
  const dispatch = raw.dispatch;
  if (
    !isRecord(dispatch) ||
    dispatch.status !== "sending" ||
    dispatch.blocker !== undefined
  )
    return null;
  return {
    stageRaw: null,
    pendingRaw: JSON.stringify({
      ...raw,
      dispatch: {
        ...dispatch,
        wakeUnconfirmed: undefined,
        blocker: "wake",
        ...(request.failureCode === null
          ? {}
          : { wakeFailureCode: request.failureCode }),
      },
    }),
  };
}

/**
 * The runtime keeps its published binding in a global state under test.
 * Publishing one is visible to every reader of the snapshot, a legacy staged
 * run included, so only a test whose give-back needs the account's custody
 * publishes it, and the harness takes it down after the test.
 */
function setPublishedBinding(binding: unknown): void {
  const state: unknown = Reflect.get(
    globalThis,
    "__TRAYCER_HOST_RUNTIME_STATE__",
  );
  const snapshot = isRecord(state) ? state.bindingSnapshot : null;
  if (!isRecord(snapshot))
    throw new Error("the host runtime state is not reachable");
  Reflect.set(snapshot, "value", binding);
  // The provider tells its subscribers, as a publish does in the window.
  const listeners = isRecord(state) ? state.bindingSnapshotListeners : null;
  const subscribers: unknown[] = listeners instanceof Set ? [...listeners] : [];
  for (const listener of subscribers)
    if (typeof listener === "function") Reflect.apply(listener, undefined, []);
}

/** The window's host binding, as far as a give-back's authority reads it. */
export function publishAccountBinding(): void {
  setPublishedBinding({
    auth: {
      captureLocalCredentialRemoval: () => ({ pending: null, outcome: "none" }),
      isCommittedLocalIdentityAdmitted: (accountId: string): boolean =>
        seam.admitted && accountId === seam.accountId,
      localCredentialIssueCurrent: (): boolean => seam.admitted,
    },
  });
}

export const main = new FakeMain();

const bridge: UndeliveredSendsBridge = {
  call: (request) => main.call(request),
  // Main never tells the window that wrote: no other window exists here.
  onChange: () => ({ dispose: () => undefined }),
  prepareLandingReturn: (request) => main.prepareLanding(request),
  finishLandingReturn: (request) => main.finish(request),
};

installDesktopUndeliveredSends(bridge);

const fixture = await import("./pending-sandbox-send-fixture");
const preferenceModule = await import("@/lib/persist/preference-storage");
const dispatchModule = await import("@/lib/sandboxes/pending-sandbox-dispatch");
const sendStore = await import("@/stores/sandboxes/pending-sandbox-send-store");
const stageStore = await import("@/stores/composer/staged-sandbox-store");
const ownershipModule =
  await import("@/lib/sandboxes/pending-sandbox-send-ownership");
const sendFixtures =
  await import("@/lib/sandboxes/__tests__/pending-send-fixtures");
const chatSurfaces =
  await import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces");
const sonner = await import("sonner");
const receiptStore =
  await import("@/stores/sandboxes/stopped-sandbox-send-receipt-store");

export const {
  CODEX_READY,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  SEND_ID,
  answerHost,
  answerSandboxRows,
  listAnswers,
  createChatCalls,
  deferred,
  mocks,
  mount,
  mountWithoutTask,
  seed,
  waitForCreateChats,
} = fixture;
const { NEW_TARGET, installImmediateExclusiveLocks, queueBehindForeignHolder } =
  fixture;
export const { pendingDispatchInFlight } = dispatchModule;
export const { AGENT_CHAT_NOTICE } = chatSurfaces;
export const { toast } = sonner;

const receiptsSeen = new Map<string, StoppedSandboxSendReceipt>();
// A receipt may be dismissed as soon as it is shown: keep what was recorded.
receiptStore.useStoppedSandboxSendReceiptStore.subscribe((state) => {
  for (const [id, receipt] of Object.entries(state.receipts))
    if (!receiptsSeen.has(id)) receiptsSeen.set(id, receipt);
});

/** The receipt recorded for a returned send, even once it was dismissed. */
export function receiptRecordedFor(id: string) {
  return receiptsSeen.get(id);
}
export const { MESSAGE_CONTENT } = sendFixtures;

/** The id of the draft main inserts when it gives this send back. */
export function recoveryDraftIdOf(id: string): string {
  return pendingSandboxRecoveryDraftId(id);
}
export const { usePendingSandboxSendStore, pendingSendSurfaceKey } = sendStore;
export const { readStagedSandbox, useStagedSandboxStore } = stageStore;

/** The desktop landing source every marked row carries. */
const LANDING_SOURCE = {
  draftId: "draft-1",
  windowId: "window-1",
  ownershipEpoch: null,
  clearRevision: 0,
};

/** One marked row, as `seedMarkedClaim` placed it in main. */
export interface MarkedRow {
  readonly id: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly clientActionId: string;
  readonly pendingKey: string;
  readonly stageKey: string;
  readonly retryKey: string;
}

// A latch outlives its test in this module, so every row has its own id.
let sequence = 0;

/** The stage a handed send's create runs under: the sandbox is up, nothing failed. */
function seedHandoffStage(id: string): void {
  const surface = pendingSendSurfaceKey(id);
  const stages = useStagedSandboxStore.getState();
  stages.stage(surface, NEW_TARGET);
  stages.begin(surface, false, Date.now() - 24_000, false);
  stages.report(surface, {
    ownerId: null,
    sendTaken: true,
    step: "delivering",
    createdSandboxId: SANDBOX_ID,
    createdHostId: SANDBOX_HOST,
    phase: "handoff",
  });
}

/** A Retry main already consumed: its mailbox is still served. */
const HANDLED_RETRY_ID = "retry-handled";

/**
 * A claimed marked chat row, served by main and loaded into both stores. Its
 * sandbox is awake and the host is ready, unless the test says otherwise.
 * `retryConsumed` leaves main's mailbox holding a request the record's
 * `retryHandledId` already names.
 */
export function seedMarkedClaim(
  status: "sending" | "uncertain",
  retryConsumed: boolean,
): Promise<MarkedRow> {
  return seedPendingClaim("marked", status, retryConsumed);
}

/** An ordinary task chat has the same claim but no landing handoff. */
export async function seedPendingClaim(
  kind: "marked" | "ordinary",
  status: "sending" | "uncertain",
  retryConsumed: boolean,
): Promise<MarkedRow> {
  sequence += 1;
  const id = `marked-send-${sequence}`;
  const row: MarkedRow = {
    id,
    chatId: `marked-chat-${sequence}`,
    messageId: `marked-message-${sequence}`,
    clientActionId: `marked-action-${sequence}`,
    pendingKey: pendingKeyOf(id),
    stageKey: stageKeyOf(id),
    retryKey: retryKeyOf(id),
  };
  const input: PendingSandboxSendDispatch["input"] = {
    epicId: "epic-1",
    hostId: SANDBOX_HOST,
    parentId: null,
    title: "",
    chatId: row.chatId,
    workspaceMode: "folderless",
    worktreeIntent: null,
    settings: sendFixtures.PICKED_SETTINGS,
    initialMessage: {
      messageId: row.messageId,
      clientActionId: row.clientActionId,
      content: sendFixtures.MESSAGE_CONTENT,
      sender: { type: "user", userId: seam.accountId },
      settings: sendFixtures.PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      sentFromHostId: null,
    },
  };
  seedHandoffStage(id);
  const send = sendFixtures.pendingSend({
    id,
    ...(kind === "marked" ? { landingSource: LANDING_SOURCE } : {}),
    dispatch: {
      input,
      status,
      delivery: {
        chatId: row.chatId,
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      },
    },
    // A claim asks for an observation: a row read after it counts.
    observationRequestedAt: 1_000,
    ...(retryConsumed ? { retryHandledId: HANDLED_RETRY_ID } : {}),
  });
  if (retryConsumed)
    main.setRaw(
      row.retryKey,
      JSON.stringify({
        id: HANDLED_RETRY_ID,
        userId: seam.accountId,
        chatId: row.chatId,
        hostId: SANDBOX_HOST,
      }),
    );
  main.setRaw(row.pendingKey, sendStore.pendingSandboxSendRecordText(send));
  await usePendingSandboxSendStore.persist.rehydrate();
  await useStagedSandboxStore.persist.rehydrate();
  const served = sendStore.readPendingSandboxSend(id);
  if (
    served === null ||
    sendStore.pendingSandboxSendRecordText(served) !== main.raw(row.pendingKey)
  )
    throw new Error("the window does not hold the bytes main serves");
  main.clearCalls();
  return row;
}

/**
 * Close the window and open it again on what main serves. The fixture's own
 * reload tombstones main's records, which belong to main here.
 */
export async function reloadFromMain(): Promise<void> {
  cleanup();
  await usePendingSandboxSendStore.persist.rehydrate();
  await useStagedSandboxStore.persist.rehydrate();
}

const landingReleases = new Map<string, () => void>();

/** The seeded landing issued its create, then ended without confirming its task. */
export function endLanding(row: MarkedRow): void {
  ownershipModule.recordPendingSandboxLandingIssue(row.id, "issued");
  landingReleases.get(row.id)?.();
  landingReleases.delete(row.id);
}

/** The seeded landing proved its create never went out, then ended. */
export function endLandingNeverIssued(row: MarkedRow): void {
  ownershipModule.recordPendingSandboxLandingIssue(row.id, "never");
  landingReleases.get(row.id)?.();
  landingReleases.delete(row.id);
}

/**
 * A marked row whose task is not confirmed yet and whose create is not
 * claimed: the landing handoff still holds it unissued.
 */
export function seedUnconfirmedMarked(): Promise<MarkedRow> {
  return seedUnconfirmedMarkedAt(Date.now());
}

/** {@link seedUnconfirmedMarked}, handed at `createdAt`. */
export async function seedUnconfirmedMarkedAt(
  createdAt: number,
): Promise<MarkedRow> {
  sequence += 1;
  const id = `marked-send-${sequence}`;
  const row: MarkedRow = {
    id,
    chatId: `marked-chat-${sequence}`,
    messageId: `marked-message-${sequence}`,
    clientActionId: `marked-action-${sequence}`,
    pendingKey: pendingKeyOf(id),
    stageKey: stageKeyOf(id),
    retryKey: retryKeyOf(id),
  };
  seedHandoffStage(id);
  // A refused stage is where the setup line offers its exits, Cancel included.
  useStagedSandboxStore
    .getState()
    .report(pendingSendSurfaceKey(id), { failure: { kind: "not-sent" } });
  // This window handed the send in: it is the unconfirmed send's origin,
  // and its landing is still finishing the create.
  ownershipModule.markPendingSandboxSendHanded(id);
  landingReleases.set(id, ownershipModule.holdPendingSandboxLanding(id));
  const send = sendFixtures.pendingSend({
    id,
    landingSource: LANDING_SOURCE,
    taskHostId: "task-host",
    sourceMirrorHostId: null,
    createdAt,
    epicConfirmed: false,
    dispatch: null,
  });
  main.setRaw(row.pendingKey, sendStore.pendingSandboxSendRecordText(send));
  await usePendingSandboxSendStore.persist.rehydrate();
  await useStagedSandboxStore.persist.rehydrate();
  main.clearCalls();
  return row;
}

/** A confirmed, unclaimed marked row whose stage main no longer serves. */
export async function seedStagelessConfirmedMarked(): Promise<MarkedRow> {
  sequence += 1;
  const id = `marked-send-${sequence}`;
  const row: MarkedRow = {
    id,
    chatId: `marked-chat-${sequence}`,
    messageId: `marked-message-${sequence}`,
    clientActionId: `marked-action-${sequence}`,
    pendingKey: pendingKeyOf(id),
    stageKey: stageKeyOf(id),
    retryKey: retryKeyOf(id),
  };
  const send = sendFixtures.pendingSend({
    id,
    landingSource: LANDING_SOURCE,
    taskHostId: "task-host",
    dispatch: null,
  });
  main.setRaw(row.pendingKey, sendStore.pendingSandboxSendRecordText(send));
  main.setRaw(row.stageKey, "null");
  await usePendingSandboxSendStore.persist.rehydrate();
  await useStagedSandboxStore.persist.rehydrate();
  main.clearCalls();
  return row;
}

/** A marked claim whose create the host refused: main recorded it, and the line offers its exits. */
export async function seedRefusedMarkedRow(): Promise<MarkedRow> {
  publishAccountBinding();
  const row = await seedMarkedClaim("sending", false);
  mocks.createChatRefusal = {
    kind: "local-store-unavailable",
    message: "The local store is busy.",
    remedy: "Try again after the other window closes.",
  };
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();
  await screen.findByTestId("sandbox-refusal-line");
  await Promise.all(runs.marked);
  expect(syncCount("refuse-driver")).toBe(1);
  expect(createChatCalls()).toHaveLength(1);
  return row;
}

// How far the shared clock runs ahead of wall time in the current test.
let clockSkew = 0;
let restoreClock: (() => void) | null = null;

afterEach(() => {
  restoreClock?.();
  restoreClock = null;
  clockSkew = 0;
});

/**
 * Advance the clock main and the window share strictly past the last boundary
 * main holds for the row: a Retry or a send-again asked sooner would be held.
 */
export function untilBoundaryPassed(row: MarkedRow): Promise<void> {
  const boundary = servedPending(row)?.observationRequestedAt;
  if (typeof boundary !== "number") return Promise.resolve();
  const lag = boundary + 1 - Date.now();
  if (lag <= 0) return Promise.resolve();
  if (restoreClock === null) {
    const wallNow = Date.now;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => wallNow.call(Date) + clockSkew);
    restoreClock = () => clock.mockRestore();
  }
  clockSkew += lag;
  return Promise.resolve();
}

/** Main's pending record for the row, parsed; `null` when none is served. */
export function servedPending(row: MarkedRow): Record<string, unknown> | null {
  const raw = main.raw(row.pendingKey);
  return raw === null ? null : recordOf(raw);
}

/** Main's pending record of any send, parsed; `null` when none is served. */
export function servedPendingOf(id: string): Record<string, unknown> | null {
  const raw = main.raw(pendingKeyOf(id));
  return raw === null ? null : recordOf(raw);
}

/** Main's stage record for the row, parsed; `null` when none is served. */
export function servedStage(row: MarkedRow): Record<string, unknown> | null {
  const raw = main.raw(row.stageKey);
  return raw === null ? null : recordOf(raw);
}

/** The id of the Retry request main's mailbox holds for the row, if any. */
export function servedRetryRequestId(row: MarkedRow): string | null {
  const raw = main.raw(row.retryKey);
  const id = raw === null ? null : recordOf(raw).id;
  return typeof id === "string" ? id : null;
}

/** The sync kinds that reached main, in order. */
export function syncKinds(): string[] {
  return main.calls
    .filter((call) => call.channel === "sync")
    .map((call) => call.kind);
}

/** How many times main was asked this sync kind. */
export function syncCount(kind: string): number {
  return syncKinds().filter((candidate) => candidate === kind).length;
}

/** The kinds of every write that reached `key`, in order. */
export function writesTo(key: string): string[] {
  return main.calls.flatMap((call) =>
    call.channel === "call" && call.kind === "write" && call.key === key
      ? [call.writeKind ?? "write"]
      : [],
  );
}

/**
 * The longest prefix of `expected` found, in order, within `actual`. Equal to
 * `expected` when the whole sequence occurred as a subsequence.
 */
export function subsequencePrefix(
  actual: readonly string[],
  expected: readonly string[],
): string[] {
  const matched: string[] = [];
  for (const kind of actual) {
    if (matched.length < expected.length && kind === expected[matched.length])
      matched.push(kind);
  }
  return matched;
}

/** The promises `runMarkedPendingDispatch` returned to the real driver. */
export function markedRuns(): readonly Promise<void>[] {
  return runs.marked;
}

/** The promises `runPendingDispatch` returned to the real driver. */
export function legacyRuns(): readonly Promise<void>[] {
  return runs.legacy;
}

const restoreLocks: Array<() => void> = [];

/** Another window holds this send's lock: this one queues and drives nothing. */
export function holdLocksAsForeignWindow(): void {
  restoreLocks.push(queueBehindForeignHolder());
}

beforeEach(() => {
  // The window's per-account stores are bound to the signed-in account.
  preferenceModule.bindAccountPreferences({
    accountId: "user-1",
    legacyEmail: null,
  });
  seam.accountId = "user-1";
  seam.clearRevision = 0;
  seam.admitted = true;
  receiptsSeen.clear();
  runs.marked.length = 0;
  runs.legacy.length = 0;
  main.reset();
  restoreLocks.push(installImmediateExclusiveLocks());
});

afterEach(() => {
  setPublishedBinding(null);
  preferenceModule.bindAccountPreferences(null);
  while (restoreLocks.length > 0) restoreLocks.pop()?.();
});
