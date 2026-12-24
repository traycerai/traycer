import { useCallback, useLayoutEffect, useState } from "react";
import { hashKey, useQueryClient, type Mutation } from "@tanstack/react-query";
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
      readonly destroyRequest: SandboxDestroyRequest;
    };

interface LatestSandboxOperation {
  readonly order: number;
  /** The state at rest it was pressed from; `null` if it was moving or unlisted. */
  readonly pressedFrom: HostSandboxState | null;
  readonly operation: SandboxRowOperation;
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
  return from === undefined || sandboxStateMoving(from) ? null : from;
}

function useSandboxMutationPredicate(
  sandboxId: string,
): (mutation: Mutation) => boolean {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const verbKey = hashKey(sandboxMutationKeys.verb(sandboxId));
  const destroyKey = hashKey(sandboxMutationKeys.destroy(sandboxId));
  return useCallback(
    (mutation: Mutation) => {
      const key = hashKey(mutation.options.mutationKey ?? []);
      const context = mutation.state.context;
      return (
        (key === verbKey || key === destroyKey) &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId
      );
    },
    [verbKey, destroyKey, userId],
  );
}

function useLatestSandboxOperation(
  sandboxId: string,
): LatestSandboxOperation | null {
  const destroyKey = hashKey(sandboxMutationKeys.destroy(sandboxId));
  const predicate = useSandboxMutationPredicate(sandboxId);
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
      record: latest.order,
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
  return useLatestSandboxOperation(sandboxId)?.operation ?? null;
}

type FailureStanding = "waiting" | "shown" | "left";

/** Where the sandbox stands against the state a failed action was pressed from. */
function useFailureStanding(
  summary: SandboxSummary,
  failure: LatestSandboxOperation | null,
): FailureStanding | null {
  // Stands in for a state pressed from that was not one at rest.
  const [firstRest, setFirstRest] = useState<{
    readonly order: number;
    readonly state: HostSandboxState;
  } | null>(null);
  if (failure === null) return null;
  const { order, pressedFrom } = failure;
  const { state } = summary;
  if (summary.updating || sandboxStateMoving(state)) return "waiting";
  const origin =
    pressedFrom ?? (firstRest?.order === order ? firstRest.state : null);
  if (origin === null) {
    setFirstRest({ order, state });
    return "shown";
  }
  return origin === state ? "shown" : "left";
}

/**
 * `useSandboxOperation` for a surface that follows the sandbox. A failure
 * belongs to the state the action was pressed from: while the sandbox moves it
 * waits, back at rest there it shows, and once the sandbox rests in any other
 * state its record is removed, so it cannot return with a later state.
 */
export function useSandboxRowOperation(
  summary: SandboxSummary,
): SandboxRowOperation | null {
  const cache = useQueryClient().getMutationCache();
  const predicate = useSandboxMutationPredicate(summary.id);
  const latest = useLatestSandboxOperation(summary.id);
  const failure = latest?.operation.kind === "failed" ? latest : null;
  const standing = useFailureStanding(summary, failure);
  const leftOrder =
    failure !== null && standing === "left" ? failure.order : null;
  useLayoutEffect(() => {
    if (leftOrder === null) return;
    // Older ones too, or the next one down would show in its place.
    for (const mutation of cache.findAll({ predicate, status: "error" })) {
      if (mutation.mutationId <= leftOrder) cache.remove(mutation);
    }
  }, [cache, leftOrder, predicate]);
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
