import { useCallback, useLayoutEffect } from "react";
import {
  hashKey,
  useQueryClient,
  type Mutation,
  type MutationStatus,
} from "@tanstack/react-query";
import {
  HOST_SANDBOX_STATES,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
  type SandboxLifecycleVerb,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  useIsMutatingOf,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { SandboxDestroySkippedError } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { sandboxStateMoving } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  dropSandboxActions,
  useDroppedSandboxActions,
} from "@/stores/sandboxes/sandboxes-page-store";

export type SandboxRowVerb = SandboxLifecycleVerb | "destroy";

export type SandboxRowOperation =
  | {
      readonly kind: "pending";
      readonly verb: SandboxRowVerb;
      /** When the verb was sent; a list answer from before it predates it. */
      readonly submittedAt: number;
    }
  | { readonly kind: "skipped"; readonly message: string }
  | {
      readonly kind: "failed";
      /** Its own for each press. */
      readonly record: number;
      readonly verb: SandboxRowVerb;
      readonly error: Error;
      readonly code: string | null;
      readonly reference: string;
      /** Identifies the one ordinary refusal the confirmation belongs to. */
      readonly busySuspend?: number;
    };

/** One verb or Destroy of a sandbox, as the mutation cache keeps it. */
interface SandboxOperationRecord {
  readonly order: number;
  readonly verb: unknown;
  readonly variables: unknown;
  readonly status: MutationStatus;
  readonly submittedAt: number;
  readonly error: Error | null;
  /** The state at rest it was pressed from; `null` if that is not known. */
  readonly pressedFrom: HostSandboxState | null;
  readonly macStopAt: number | null;
}

/** The state at rest a sandbox is in, or is headed for while it moves. */
function restOf(state: HostSandboxState): HostSandboxState | null {
  switch (state) {
    case "creating":
    case "resuming":
    case "starting":
      return "awake";
    case "suspending":
      return "suspended";
    case "stopping":
      return "stopped";
    case "destroying":
      return null;
    default:
      return state;
  }
}

function pressedFromOf(context: unknown): HostSandboxState | null {
  if (
    typeof context !== "object" ||
    context === null ||
    !("pressedFrom" in context)
  ) {
    return null;
  }
  const from = HOST_SANDBOX_STATES.find(
    (state) => state === context.pressedFrom,
  );
  return from === undefined ? null : restOf(from);
}

function macStopAtOf(context: unknown): number | null {
  return typeof context === "object" &&
    context !== null &&
    "macStopAt" in context &&
    typeof context.macStopAt === "number"
    ? context.macStopAt
    : null;
}

/** What this account did to one sandbox, for as long as the cache keeps it. */
function useSandboxOperationRecords(
  sandboxId: string,
): readonly SandboxOperationRecord[] {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const verbKey = hashKey(sandboxMutationKeys.verb(sandboxId));
  const destroyKey = hashKey(sandboxMutationKeys.destroy(sandboxId));
  const predicate = useCallback(
    (mutation: Mutation) => {
      const { mutationKey } = mutation.options;
      // Every row asks this of every record, and a hash costs far more.
      if (mutationKey?.includes(sandboxId) !== true) return false;
      const key = hashKey(mutationKey);
      const context = mutation.state.context;
      return (
        (key === verbKey || key === destroyKey) &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId
      );
    },
    [sandboxId, verbKey, destroyKey, userId],
  );
  const select = useCallback(
    (mutation: Mutation): SandboxOperationRecord => ({
      order: mutation.mutationId,
      verb:
        hashKey(mutation.options.mutationKey ?? []) === destroyKey
          ? "destroy"
          : displayVerb(mutation.state.variables),
      variables: mutation.state.variables,
      status: mutation.state.status,
      submittedAt: mutation.state.submittedAt,
      error: mutation.state.error,
      pressedFrom: pressedFromOf(mutation.state.context),
      macStopAt: macStopAtOf(mutation.state.context),
    }),
    [destroyKey],
  );
  return useMutationStateOf({ predicate }, select);
}

function latestOf(
  records: readonly SandboxOperationRecord[],
): SandboxOperationRecord | null {
  return records.reduce<SandboxOperationRecord | null>(
    (newest, record) =>
      newest === null || record.order > newest.order ? record : newest,
    null,
  );
}

function operationOf(
  latest: SandboxOperationRecord | null,
): SandboxRowOperation | null {
  if (latest === null || !isRowVerb(latest.verb)) return null;
  if (latest.status === "pending") {
    return {
      kind: "pending",
      verb: latest.verb,
      submittedAt: latest.submittedAt,
    };
  }
  if (latest.status !== "error" || latest.error === null) return null;
  if (latest.error instanceof SandboxDestroySkippedError) {
    return { kind: "skipped", message: latest.error.message };
  }
  const failure =
    latest.error instanceof SandboxOperationError ? latest.error.failure : null;
  const code = failure?.kind === "refused" ? failure.code : null;
  const reference =
    sandboxSupportReference(code) ?? sandboxSupportReference(latest.verb);
  if (reference === null) {
    throw new Error(`Missing sandbox support reference for ${latest.verb}`);
  }
  return {
    kind: "failed",
    record: latest.order,
    verb: latest.verb,
    error: latest.error,
    code,
    reference,
    ...(confirmedSuspendOffered(latest.variables, latest.error)
      ? { busySuspend: latest.order }
      : {}),
  };
}

/**
 * The newest operation for one sandbox, shared across rows, confirmations and
 * Details. A mutation key identifies records; it does not share an observer's
 * `isPending`. Read the cache itself, including settled failures, and use the
 * cache's monotonic order so two presses in one millisecond cannot tie.
 */
export function useSandboxOperation(
  sandboxId: string,
): SandboxRowOperation | null {
  return operationOf(latestOf(useSandboxOperationRecords(sandboxId)));
}

/** Where a sandbox stands against the state a failed action was pressed from. */
function failureStanding(
  summary: SandboxSummary,
  record: SandboxOperationRecord,
): "waiting" | "shown" | "left" {
  const { state, updating, lastTransitionAt } = summary;
  if (updating || sandboxStateMoving(state)) return "waiting";
  if (isMacStart(summary, record.verb)) {
    // Two stopped snapshots may straddle a wake. The server transition
    // identifies the stop even when we missed the awake snapshot.
    if (state !== "stopped") return "left";
    if (record.macStopAt !== null && record.macStopAt !== lastTransitionAt)
      return lastTransitionAt > record.macStopAt ? "left" : "waiting";
    return "shown";
  }
  return record.pressedFrom === null || record.pressedFrom === state
    ? "shown"
    : "left";
}

function isMacStart(summary: SandboxSummary, verb: unknown): boolean {
  return summary.os === "macos" && verb === "start";
}

/**
 * Whether the row is done with a refused action for good. A failure goes once
 * the sandbox rests in another state than it was pressed from, or a later
 * action went through; a skip, once there is any later action.
 */
function leftBehind(
  record: SandboxOperationRecord,
  records: readonly SandboxOperationRecord[],
  summary: SandboxSummary,
): boolean {
  if (record.status !== "error") return false;
  const later = records.filter(({ order }) => order > record.order);
  if (record.error instanceof SandboxDestroySkippedError)
    return later.length > 0;
  return (
    later.some(({ status }) => status === "success") ||
    failureStanding(summary, record) === "left"
  );
}

/**
 * `useSandboxOperation` for a surface that follows the sandbox. A failure
 * belongs to the state the action was pressed from: while the sandbox moves it
 * waits, back at rest there it shows, and once it is left behind this surface
 * drops it, so it cannot return with a later state. Each is judged on its own,
 * so an older one that still holds shows once a newer one is dropped. The
 * card shares this history only for Mac Starts. For every other action it
 * still shows the newest mutation, even if Settings dropped it.
 */
export function useSandboxRowOperation(
  summary: SandboxSummary,
  surface: "settings" | "card",
): SandboxRowOperation | null {
  const cache = useQueryClient().getMutationCache();
  const records = useSandboxOperationRecords(summary.id);
  const tracked =
    surface === "settings"
      ? records
      : records.filter((record) => isMacStart(summary, record.verb));
  const dropped = useDroppedSandboxActions(tracked.map(({ order }) => order));
  const left = tracked.filter(
    (record) =>
      !dropped.includes(record.order) && leftBehind(record, records, summary),
  );
  useLayoutEffect(() => {
    if (left.length === 0) return;
    dropSandboxActions(
      left.map(({ order }) => order),
      new Set(cache.getAll().map(({ mutationId }) => mutationId)),
    );
  }, [cache, left]);
  const current = (record: SandboxOperationRecord): boolean =>
    !dropped.includes(record.order) && !left.includes(record);
  const latest = latestOf(
    surface === "card" ? records : records.filter(current),
  );
  if (surface === "card") {
    if (latest === null || !current(latest)) return null;
    if (!tracked.includes(latest)) return operationOf(latest);
  }
  const operation = operationOf(latest);
  return latest !== null &&
    operation?.kind === "failed" &&
    failureStanding(summary, latest) === "waiting"
    ? null
    : operation;
}

/**
 * Whether a verb or a Destroy of this sandbox is unsettled, from the press on.
 * `useSandboxOperation` answers a moment later, once the mutation carries the
 * account that pressed.
 */
export function useSandboxOperationInFlight(sandboxId: string): boolean {
  const verbs = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.verb(sandboxId),
  });
  const destroys = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.destroy(sandboxId),
  });
  return verbs + destroys > 0;
}

/**
 * The operation a surface shows, by what it offers now. Failures follow a
 * sandbox across surfaces, and a pod's Retry may act only where that surface
 * offers the action now, so a pod's failure shows only there. Ordinarily a
 * conflict stops applying when the surface stops offering that verb.
 * A busy Suspend no longer applies after the sandbox comes to rest.
 * A failed Destroy's Retry opens a confirmation that stays open only
 * where Destroy is offered. Other failures can still be retried.
 */
export function sandboxOperationShown(
  kind: SandboxSummary["kind"],
  operation: SandboxRowOperation | null,
  offers: (verb: SandboxRowVerb) => boolean,
): SandboxRowOperation | null {
  return operation?.kind === "failed" &&
    (kind === "automation" ||
      operation.verb === "destroy" ||
      operation.busySuspend !== undefined ||
      operation.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT) &&
    !offers(operation.verb)
    ? null
    : operation;
}

/**
 * On the card and Settings row a Mac can lose permission to retry Start
 * while still stopped. Keep that failure until the Mac moves or a later
 * operation replaces it. Booking evidence only controls the retry.
 */
export function sandboxLifecycleOperationShown(
  summary: SandboxSummary,
  operation: SandboxRowOperation | null,
  offers: (verb: SandboxRowVerb) => boolean,
): SandboxRowOperation | null {
  if (operation?.kind === "failed" && isMacStart(summary, operation.verb))
    return summary.state === "stopped" ? operation : null;
  return sandboxOperationShown(summary.kind, operation, offers);
}

/**
 * What a Retry does: reopens the confirmation `asks` names, or with none, runs
 * its verb at once. A Destroy and a pod's Stop cannot be taken back, and the
 * sandbox may have woken or been renamed since the press that failed, so they
 * ask again, on what the surface shows now.
 */
export function sandboxRetryConfirmation(
  kind: SandboxSummary["kind"],
  verb: SandboxRowVerb,
):
  | { readonly asks: "stop" | "destroy" }
  | { readonly asks: null; readonly run: SandboxLifecycleVerb } {
  if (verb === "destroy" || (verb === "stop" && kind === "automation"))
    return { asks: verb };
  return { asks: null, run: verb };
}

function displayVerb(value: unknown): unknown {
  return value === "force-suspend" || isAskedSuspend(value) ? "suspend" : value;
}

function isAskedSuspend(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && "askedSessions" in value
  );
}

function confirmedSuspendOffered(action: unknown, error: Error): boolean {
  if (
    (action !== "suspend" && !isAskedSuspend(action)) ||
    !(error instanceof SandboxOperationError)
  )
    return false;
  const { failure } = error;
  return (
    failure.kind === "refused" &&
    failure.status === 409 &&
    failure.code === SANDBOX_REFUSAL_CODE_BUSY &&
    failure.forceSuspendSupported === true
  );
}

export function suspendTarget(
  summary: SandboxSummary,
  offered: boolean,
): SandboxSummary | null {
  return offered &&
    summary.state === "awake" &&
    !summary.frozen &&
    !summary.updating &&
    summary.os === "linux" &&
    summary.kind !== "automation"
    ? summary
    : null;
}

/**
 * What "Suspend anyway" may act on, on every surface that offers it: a sandbox
 * its Suspend may act on, from a list whose last read answered. `key` names
 * the one stretch awake, so a confirmation opened on another is out of date.
 */
export function suspendAnywayTarget(input: {
  readonly summary: SandboxSummary | undefined;
  readonly offered: boolean;
  readonly listFailed: boolean;
}): { readonly sandbox: SandboxSummary; readonly key: string } | null {
  const { summary } = input;
  if (summary === undefined || input.listFailed) return null;
  const sandbox = suspendTarget(summary, input.offered);
  if (sandbox === null) return null;
  return {
    sandbox,
    key: JSON.stringify([
      sandbox.id,
      sandbox.hostId,
      sandbox.environmentId,
      sandbox.lastTransitionAt,
    ]),
  };
}

function isRowVerb(value: unknown): value is SandboxRowVerb {
  return (
    value === "start" ||
    value === "resume" ||
    value === "suspend" ||
    value === "stop" ||
    value === "destroy"
  );
}
