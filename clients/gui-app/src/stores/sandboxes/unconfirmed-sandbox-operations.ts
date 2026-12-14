import {
  settledNewerOperation,
  wakeBaseline,
} from "@/lib/sandboxes/sandbox-start-evidence";
import { recordListedDestroys } from "./ended-sandbox-hosts-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createStore, useStore, type StoreApi } from "zustand";
import type {
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

export interface SandboxOperationPress {
  /** The server identifies an attempt by its own start, independent of this device's clock. */
  readonly previousAt: number | null;
  readonly source: SandboxSummary["state"];
}

interface Unconfirmed {
  readonly pressId?: string;
  readonly name: string;
  readonly evidence: SandboxOperationEvidence;
  /** A read already on the wire cannot settle a later press. */
  readonly after: number;
  /** A server observation has no local press. An unreadable source has no baseline. */
  readonly press: SandboxOperationPress | null;
  /** The observed operation's start, for a hold the server reported. */
  readonly observedAt?: number;
  /** A row cannot repeat a guarded batch request as an ordinary Destroy. */
  readonly idleOnly?: true;
  /** Check again already asked the server once more for this press. */
  readonly resent?: true;
}

interface Moving {
  readonly evidence: null;
  readonly verb: SandboxOperationEvidence["verb"];
  readonly after: number;
  readonly submittedAt: number;
  readonly previousAt: number | undefined;
}

type Tracked = Unconfirmed | Moving;
type Operations = ReadonlyMap<string, Tracked>;

let readSequence = 0;

/** Order list and per-sandbox dispatches independently of wall-clock ties. */
export function beginSandboxRead(): number {
  return ++readSequence;
}

export function sandboxReadBoundary(): number {
  return readSequence;
}

// A lost answer can outlive its mutation observer and its cache entry. Only
// a subsequent observation can retire it, never a timer or a closed card.
const stores = new WeakMap<QueryClient, StoreApi<Operations>>();

function operations(client: QueryClient): StoreApi<Operations> {
  let store = stores.get(client);
  if (store === undefined) {
    store = createStore<Operations>(() => new Map());
    stores.set(client, store);
  }
  return store;
}

function key(userId: string | null, sandboxId: string): string {
  return JSON.stringify([userId, sandboxId]);
}

export function rememberSandboxOperation(
  client: QueryClient,
  userId: string | null,
  sandboxId: string,
  pending: Tracked,
): void {
  const store = operations(client);
  const id = key(userId, sandboxId);
  const previous = store.getState().get(id);
  // A re-sent press whose reply is lost again stays the same press.
  const next =
    pending.evidence !== null &&
    previous?.evidence &&
    previous.evidence.verb === pending.evidence.verb &&
    previous.resent
      ? { ...pending, resent: true as const }
      : pending;
  store.setState(new Map(store.getState()).set(id, next), true);
}

/**
 * Claim the exact press the person checked, before starting any async work.
 * All open views share the claim, even when the repeat loses its reply.
 */
export function takeSandboxResend(
  client: QueryClient,
  userId: string | null,
  sandboxId: string,
  press: Tracked,
): boolean {
  const store = operations(client);
  const id = key(userId, sandboxId);
  const held = store.getState().get(id);
  if (
    held !== press ||
    held.evidence === null ||
    held.evidence.result !== "unproved" ||
    held.observedAt !== undefined ||
    held.idleOnly ||
    held.resent
  )
    return false;
  store.setState(
    new Map(store.getState()).set(id, { ...held, resent: true }),
    true,
  );
  return true;
}

/** A saved wake can outlive the in-memory row. Restore its claim on a
 * restart, but never replace a different operation observed in this window. */
export function takeWakeResend(
  { client, userId }: { client: QueryClient; userId: string | null },
  row: SandboxSummary,
  wake: {
    readonly evidence?: SandboxOperationEvidence;
    readonly pressId?: string;
    readonly source?: SandboxSummary["state"];
    readonly previousAt?: number;
    readonly resent?: true;
  },
  reserve: (verb: "start" | "resume", press: SandboxOperationPress) => boolean,
): "start" | "resume" | null {
  const { evidence, source } = wake;
  if (
    wake.resent ||
    source === undefined ||
    evidence?.result !== "unproved" ||
    (evidence.verb !== "start" && evidence.verb !== "resume") ||
    wakeBaseline(row, wake) !== "unchanged"
  )
    return null;
  const held = operations(client).getState().get(key(userId, row.id));
  if (held && !sameLostWake(held, evidence.verb, source, wake)) return null;
  // A queue and a composer can check the same loss. Reserve durably before
  // spending the in-memory repeat so a refused save can be checked again.
  const press = { previousAt: wake.previousAt ?? null, source };
  if (!reserve(evidence.verb, press)) return null;
  if (held) {
    if (!takeSandboxResend(client, userId, row.id, held)) return null;
  } else {
    rememberSandboxOperation(client, userId, row.id, {
      name: row.displayName,
      pressId: wake.pressId,
      evidence,
      after: sandboxReadBoundary(),
      press,
      resent: true,
    });
  }
  return evidence.verb;
}

function sameLostWake(
  held: Tracked,
  verb: "start" | "resume",
  source: SandboxSummary["state"],
  wake: { readonly pressId?: string; readonly previousAt?: number },
): boolean {
  return (
    held.evidence !== null &&
    !held.resent &&
    (!held.pressId || !wake.pressId || held.pressId === wake.pressId) &&
    held.evidence.verb === verb &&
    held.press?.source === source &&
    held.press.previousAt === (wake.previousAt ?? null)
  );
}

/**
 * A later operation ends the hold once it settles with no unproved evidence
 * of its own, so the row's own outcome shows. A hold the server reported
 * ends on any other operation that carries none.
 */
function supersededBySettled(held: Tracked, row: SandboxSummary): boolean {
  if (!held.evidence || row.operation?.evidence?.result === "unproved")
    return false;
  if (held.press !== null)
    return settledNewerOperation(row, held.press.previousAt);
  return (
    held.observedAt !== undefined &&
    row.operation !== null &&
    row.operation.at !== held.observedAt
  );
}

function evidencePredatesPress(held: Tracked, row: SandboxSummary): boolean {
  if (!held.evidence || !held.press || !row.operation?.evidence) return false;
  const { previousAt } = held.press;
  return previousAt !== null && row.operation.at <= previousAt;
}

function resolvesAttempt(held: Tracked, row: SandboxSummary): boolean {
  if (!held.evidence) return true;
  const evidence = row.operation?.evidence;
  return (
    hasLanded(held.evidence.verb, row.state) ||
    (evidence?.result === "failed" && evidence.verb === held.evidence.verb)
  );
}

function hasLanded(
  verb: SandboxOperationEvidence["verb"],
  state: SandboxSummary["state"],
): boolean {
  if (state === "destroyed") return true;
  switch (verb) {
    case "start":
    case "resume":
      return state === "awake";
    case "stop":
      return state === "stopped" || state === "released";
    case "suspend":
      return state === "suspended" || state === "stopped";
    case "destroy":
      return false;
  }
}

/** An omission from the list cannot prove deletion. */
export function observeSandboxOperations(
  client: QueryClient,
  userId: string | null,
  rows: readonly SandboxSummary[],
  sequence: number,
): void {
  const store = operations(client);
  const current = store.getState();
  let next: Map<string, Tracked> | undefined;
  for (const row of rows) {
    const evidence = row.operation?.evidence;
    if (!current.size && !evidence) continue;
    const id = key(userId, row.id);
    const held = current.get(id);
    const update = observedOperation(held, row, sequence);
    if (update === held) continue;
    next ??= new Map(current);
    if (update) next.set(id, update);
    else next.delete(id);
  }
  if (next) store.setState(next, true);
}

function observedOperation(
  held: Tracked | undefined,
  row: SandboxSummary,
  sequence: number,
): Tracked | undefined {
  if (held && sequence <= held.after) return held;
  if (held && supersededBySettled(held, row)) return undefined;
  if (held && evidencePredatesPress(held, row)) return held;
  const evidence = row.operation?.evidence;
  if (evidence?.result === "unproved")
    return {
      name: row.displayName,
      evidence,
      after: sequence,
      press: null,
      observedAt: row.operation?.at,
    };
  return held && resolvesAttempt(held, row) ? undefined : held;
}

/** Reconcile the list before using its operations to mark any hosts ended. */
export function observeListedSandboxes(
  client: QueryClient,
  userId: string | null,
  rows: readonly SandboxSummary[],
  sequence: number,
): void {
  observeSandboxOperations(client, userId, rows, sequence);
  const pending = operations(client).getState();
  // A moving row with no new proof must not recreate an optimistic end.
  recordListedDestroys(
    pending.size === 0
      ? rows
      : rows.filter(
          (row) => row.operation?.evidence || !pending.has(key(userId, row.id)),
        ),
  );
}

export function heldSandboxWake(
  client: QueryClient,
  userId: string | null,
  sandboxId: string,
): Tracked | null {
  const held = operations(client).getState().get(key(userId, sandboxId));
  if (!held) return null;
  const verb = held.evidence === null ? held.verb : held.evidence.verb;
  if (verb !== "resume" && verb !== "start") return null;
  return held;
}

export function useTrackedSandboxOperation(sandboxId: string): Tracked | null {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const id = key(userId, sandboxId);
  return useStore(
    operations(useQueryClient()),
    (state) => state.get(id) ?? null,
  );
}

export function useSandboxEvidence(
  sandbox: SandboxSummary | string | null,
): SandboxOperationEvidence | null {
  const pending = useTrackedSandboxOperation(
    typeof sandbox === "string" ? sandbox : (sandbox?.id ?? ""),
  );
  if (pending) return pending.evidence;
  return typeof sandbox === "string"
    ? null
    : (sandbox?.operation?.evidence ?? null);
}

function idleDestroyOffered(
  row: SandboxSummary,
  held: Tracked | undefined,
): boolean {
  if (row.kind === "automation") return false;
  const evidence = row.operation?.evidence;
  if (evidence?.verb === "destroy" && evidence.result === "unproved")
    return false;
  if (held?.evidence === null) return held.verb !== "destroy";
  return held?.evidence.verb !== "destroy";
}

export function useIdleDestroyOffer(): (row: SandboxSummary) => boolean {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const held = useStore(operations(useQueryClient()));
  return (row) => idleDestroyOffered(row, held.get(key(userId, row.id)));
}

export function canSendIdleDestroy(
  client: QueryClient,
  userId: string | null,
  row: SandboxSummary,
): boolean {
  return idleDestroyOffered(
    row,
    operations(client).getState().get(key(userId, row.id)),
  );
}
