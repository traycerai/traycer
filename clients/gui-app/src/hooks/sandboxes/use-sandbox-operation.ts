import { useCallback, useLayoutEffect } from "react";
import { hashKey, type Mutation } from "@tanstack/react-query";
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
import {
  SandboxDestroySkippedError,
  type SandboxDestroyRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { sandboxStateMoving } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  dropSandboxRowFailure,
  useDroppedSandboxRowFailure,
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
      readonly verb: SandboxRowVerb;
      readonly error: Error;
      readonly code: string | null;
      readonly reference: string;
      /** Identifies the one ordinary refusal the confirmation belongs to. */
      readonly busySuspend?: number;
      readonly destroyRequest: SandboxDestroyRequest;
    };

interface LatestSandboxOperation {
  readonly order: number;
  /** The state at rest it was pressed from; `null` if that is not known. */
  readonly pressedFrom: HostSandboxState | null;
  readonly operation: SandboxRowOperation;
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

/** `droppedFailure` leaves out the failures up to and including that order. */
function useLatestSandboxOperation(
  sandboxId: string,
  droppedFailure: number | null,
): LatestSandboxOperation | null {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const verbKey = hashKey(sandboxMutationKeys.verb(sandboxId));
  const destroyKey = hashKey(sandboxMutationKeys.destroy(sandboxId));
  const predicate = useCallback(
    (mutation: Mutation) => {
      const key = hashKey(mutation.options.mutationKey ?? []);
      const context = mutation.state.context;
      return (
        (key === verbKey || key === destroyKey) &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId &&
        (droppedFailure === null ||
          mutation.state.status !== "error" ||
          mutation.mutationId > droppedFailure)
      );
    },
    [verbKey, destroyKey, userId, droppedFailure],
  );
  const select = useCallback(
    (mutation: Mutation) => ({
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
    }),
    [destroyKey],
  );
  const operations = useMutationStateOf({ predicate }, select);
  const latest = operations.reduce<(typeof operations)[number] | null>(
    (newest, entry) =>
      newest === null || entry.order > newest.order ? entry : newest,
    null,
  );
  if (latest === null || !isRowVerb(latest.verb)) return null;
  if (latest.status === "pending") {
    return {
      order: latest.order,
      pressedFrom: latest.pressedFrom,
      operation: {
        kind: "pending",
        verb: latest.verb,
        submittedAt: latest.submittedAt,
      },
    };
  }
  if (latest.status !== "error" || latest.error === null) return null;
  if (latest.error instanceof SandboxDestroySkippedError) {
    return {
      order: latest.order,
      pressedFrom: latest.pressedFrom,
      operation: { kind: "skipped", message: latest.error.message },
    };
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
    order: latest.order,
    pressedFrom: latest.pressedFrom,
    operation: {
      kind: "failed",
      verb: latest.verb,
      error: latest.error,
      code,
      reference,
      ...(confirmedSuspendOffered(latest.variables, latest.error)
        ? { busySuspend: latest.order }
        : {}),
      destroyRequest: destroyRetryRequest(latest.variables),
    },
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
  return useLatestSandboxOperation(sandboxId, null)?.operation ?? null;
}

/** Where a sandbox stands against the state a failed action was pressed from. */
function failureStanding(
  { state, updating }: SandboxSummary,
  pressedFrom: HostSandboxState | null,
): "waiting" | "shown" | "left" {
  if (updating || sandboxStateMoving(state)) return "waiting";
  return pressedFrom === null || pressedFrom === state ? "shown" : "left";
}

/**
 * `useSandboxOperation` for a surface that follows the sandbox. A failure
 * belongs to the state the action was pressed from: while the sandbox moves it
 * waits, back at rest there it shows, and once the sandbox rests in any other
 * state this surface drops it, so it cannot return with a later state. The
 * record stays, since the surfaces of `useSandboxOperation` still show it.
 */
export function useSandboxRowOperation(
  summary: SandboxSummary,
): SandboxRowOperation | null {
  const { id } = summary;
  const latest = useLatestSandboxOperation(id, useDroppedSandboxRowFailure(id));
  const standing =
    latest?.operation.kind === "failed"
      ? failureStanding(summary, latest.pressedFrom)
      : null;
  const left = latest !== null && standing === "left" ? latest.order : null;
  useLayoutEffect(() => {
    if (left !== null) dropSandboxRowFailure(id, left);
  }, [id, left]);
  if (standing === "waiting" || standing === "left") return null;
  return latest?.operation ?? null;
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
 * offers the action now, so a pod's failure shows only there. For any other
 * sandbox, a transition refused as a conflict only says the sandbox moved;
 * once the surface no longer offers that verb, its state line says where,
 * and a Retry would ask the same question again. A busy Suspend no longer
 * applies after the sandbox comes to rest. Every other failure stays:
 * its Retry can still succeed.
 */
export function sandboxOperationShown(
  kind: SandboxSummary["kind"],
  operation: SandboxRowOperation | null,
  offers: (verb: SandboxRowVerb) => boolean,
): SandboxRowOperation | null {
  return operation?.kind === "failed" &&
    (kind === "automation" ||
      operation.busySuspend !== undefined ||
      operation.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT) &&
    !offers(operation.verb)
    ? null
    : operation;
}

/**
 * The confirmation a Retry reopens instead of acting, or `null` when it acts
 * at once. A pod's Stop and Destroy end its running shells, and it may have
 * woken or been renamed since the press that failed, so its Retry asks again,
 * on what the surface shows now.
 */
export function sandboxRetryConfirmation(
  kind: SandboxSummary["kind"],
  verb: SandboxRowVerb,
): "stop" | "destroy" | null {
  if (kind !== "automation") return null;
  return verb === "stop" || verb === "destroy" ? verb : null;
}

function displayVerb(value: unknown): unknown {
  return value === "force-suspend" ? "suspend" : value;
}

function confirmedSuspendOffered(action: unknown, error: Error): boolean {
  if (action !== "suspend" || !(error instanceof SandboxOperationError))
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

function destroyRetryRequest(value: unknown): SandboxDestroyRequest {
  if (
    typeof value === "object" &&
    value !== null &&
    "idleOnly" in value &&
    value.idleOnly === true &&
    "startedBy" in value &&
    (typeof value.startedBy === "string" || value.startedBy === null)
  ) {
    if (
      "guard" in value &&
      (value.guard === "offline" || value.guard === "idle")
    ) {
      return {
        idleOnly: true,
        startedBy: value.startedBy,
        guard: value.guard,
      };
    }
    return { idleOnly: true, startedBy: value.startedBy };
  }
  return undefined;
}
