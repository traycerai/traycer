import { useCallback } from "react";
import { hashKey, type Mutation } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
  type SandboxLifecycleVerb,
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  resumeFailureCutoff,
  resumeObservedAwake,
} from "@/lib/sandboxes/observed-resume";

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
      readonly destroyRequest: SandboxDestroyRequest;
      readonly superseded?: boolean;
    };

export function usePendingSandboxResume(sandboxId: string): boolean {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const predicate = useCallback(
    (mutation: Mutation) => {
      const context = mutation.state.context;
      return (
        mutation.state.variables === "resume" &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId
      );
    },
    [userId],
  );
  return (
    useIsMutatingOf({
      mutationKey: sandboxMutationKeys.verb(sandboxId),
      exact: true,
      status: "pending",
      predicate,
    }) > 0
  );
}

export function resumeActionBlocked(
  action: string | null,
  pendingResume: boolean,
): boolean {
  return action === "resume" && pendingResume;
}

export function controlActionBusy(
  pendingVerb: SandboxRowVerb | null,
  action: string | null,
  pendingResume: boolean,
): boolean {
  return pendingVerb !== null || resumeActionBlocked(action, pendingResume);
}

export function canRetrySandboxOperation(
  operation: SandboxRowOperation | null,
  offered: (verb: SandboxRowVerb) => boolean,
): boolean {
  return operation?.kind === "failed" && offered(operation.verb);
}

export function sandboxFailureBusy(
  busy: boolean,
  operation: SandboxRowOperation | null,
  pendingResume: boolean,
): boolean {
  return (
    busy ||
    (operation?.kind === "failed" &&
      resumeActionBlocked(operation.verb, pendingResume))
  );
}

export function sandboxRetryHandler(
  operation: SandboxRowOperation | null,
  offered: (verb: SandboxRowVerb) => boolean,
  retry: (verb: SandboxRowVerb) => void,
): ((verb: SandboxRowVerb) => void) | null {
  return canRetrySandboxOperation(operation, offered) ? retry : null;
}

interface OperationEntry {
  readonly order: number;
  readonly verb: unknown;
  readonly status: string;
  readonly failureCutoff: number | null;
  readonly variables: unknown;
  readonly submittedAt: number;
  readonly error: Error | null;
  readonly observedAwake: boolean;
}

function retainedFailure<T extends OperationEntry>(
  operations: T[],
  latest: T,
): T {
  if (latest.status !== "success") return latest;
  return operations
    .filter(
      (entry) =>
        entry.failureCutoff !== null &&
        entry.failureCutoff >= latest.order &&
        entry.verb === "resume" &&
        entry.status === "error",
    )
    .reduce<T>(
      (newest, entry) =>
        newest === latest || entry.order > newest.order ? entry : newest,
      latest,
    );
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
  return useOperation(sandboxId, false, null);
}

function useOperation(
  sandboxId: string,
  control: boolean,
  observation: object | null,
): SandboxRowOperation | null {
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
        context.userId === userId
      );
    },
    [verbKey, destroyKey, userId],
  );
  const select = useCallback(
    (mutation: Mutation) => {
      // A list answer can mark the mutation without changing its cache state.
      void observation;
      return {
        order: mutation.mutationId,
        verb:
          hashKey(mutation.options.mutationKey ?? []) === destroyKey
            ? "destroy"
            : mutation.state.variables,
        variables: mutation.state.variables,
        status: mutation.state.status,
        submittedAt: mutation.state.submittedAt,
        error: mutation.state.error,
        observedAwake: resumeObservedAwake(mutation),
        failureCutoff: resumeFailureCutoff(mutation),
      };
    },
    [destroyKey, observation],
  );
  const operations = useMutationStateOf({ predicate }, select);
  return selectOperation(operations, control);
}

function newestOperation(operations: OperationEntry[]): OperationEntry | null {
  return operations.reduce<OperationEntry | null>(
    (newest, entry) =>
      newest === null || entry.order > newest.order ? entry : newest,
    null,
  );
}

function operationWithRetainedFailure(
  operations: OperationEntry[],
): [OperationEntry | null, number | undefined] {
  const newest = newestOperation(operations);
  return [
    newest === null ? null : retainedFailure(operations, newest),
    newest?.order,
  ];
}

function selectOperation(
  operations: OperationEntry[],
  control: boolean,
): SandboxRowOperation | null {
  const [latest, newestOrder] = operationWithRetainedFailure(operations);
  if (latest === null || !isRowVerb(latest.verb)) return null;
  if (latest.status === "pending") {
    if (control && latest.verb === "resume" && latest.observedAwake)
      return null;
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
    verb: latest.verb,
    error: latest.error,
    code,
    reference,
    destroyRequest: destroyRetryRequest(latest.variables),
    superseded: latest.order !== newestOrder,
  };
}

/** A fresh awake list answer completes the Resume control, not the request. */
export function useSandboxControlOperation(
  sandboxId: string,
): SandboxRowOperation | null {
  const list = useSandboxList();
  return useOperation(sandboxId, true, list.data ?? null);
}

/**
 * The operation a surface shows, by what it offers now. A transition refused
 * as a conflict only says the sandbox moved; once the surface no longer
 * offers that verb, its state line says where, and a Retry would ask the same
 * question again. Every other failure stays: its Retry can still succeed.
 */
export function sandboxOperationShown(
  operation: SandboxRowOperation | null,
  offers: (verb: SandboxRowVerb) => boolean,
): SandboxRowOperation | null {
  return operation?.kind === "failed" &&
    operation.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT &&
    !offers(operation.verb)
    ? null
    : operation;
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
    return { idleOnly: true, startedBy: value.startedBy };
  }
  return undefined;
}
