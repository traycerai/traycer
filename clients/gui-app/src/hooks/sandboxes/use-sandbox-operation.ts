import { useCallback } from "react";
import { hashKey, type Mutation } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
  type SandboxLifecycleVerb,
} from "@traycer/protocol/host/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxPressOf } from "@/hooks/sandboxes/use-sandbox-presses";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import {
  SandboxDestroySkippedError,
  type SandboxDestroyRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export type SandboxRowVerb = SandboxLifecycleVerb | "destroy";

export type SandboxRowOperation =
  | {
      readonly kind: "pending";
      readonly verb: SandboxRowVerb;
      readonly mutationId: number;
      readonly readBoundary: number;
    }
  | { readonly kind: "skipped"; readonly message: string }
  | {
      readonly kind: "failed";
      readonly verb: SandboxRowVerb;
      readonly error: Error;
      readonly code: string | null;
      readonly reference: string;
      readonly destroyRequest: SandboxDestroyRequest;
    };

/**
 * The newest operation for one sandbox, shared across rows, confirmations and
 * Details. A mutation key identifies records; it does not share an observer's
 * `isPending`. Read the cache itself, including settled failures, and use the
 * cache's monotonic order so two presses in one millisecond cannot tie.
 */
export function useSandboxOperation(
  sandboxId: string,
): SandboxRowOperation | null {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const verbKey = hashKey(sandboxMutationKeys.verb(sandboxId));
  const destroyKey = hashKey(sandboxMutationKeys.destroy(sandboxId));
  const predicate = useCallback(
    (mutation: Mutation) => {
      const key = hashKey(mutation.options.mutationKey ?? []);
      return key === verbKey || key === destroyKey;
    },
    [verbKey, destroyKey],
  );
  const select = useCallback(
    (mutation: Mutation) => {
      const press = sandboxPressOf(mutation, userId);
      return press === null
        ? null
        : {
            press,
            variables: mutation.state.variables,
            error: mutation.state.error,
          };
    },
    [userId],
  );
  const operations = useMutationStateOf({ predicate }, select);
  const latest = operations.reduce<(typeof operations)[number]>(
    (newest, entry) =>
      entry !== null &&
      (newest === null || entry.press.order > newest.press.order)
        ? entry
        : newest,
    null,
  );
  if (latest === null) return null;
  const { press, error } = latest;
  if (press.status === "pending") {
    return {
      kind: "pending",
      verb: press.verb,
      mutationId: press.order,
      readBoundary: press.readBoundary,
    };
  }
  if (press.status !== "error" || error === null) return null;
  if (error instanceof SandboxDestroySkippedError) {
    return { kind: "skipped", message: error.message };
  }
  const failure = error instanceof SandboxOperationError ? error.failure : null;
  const code = failure?.kind === "refused" ? failure.code : null;
  const reference =
    sandboxSupportReference(code) ?? sandboxSupportReference(press.verb);
  if (reference === null) {
    throw new Error(`Missing sandbox support reference for ${press.verb}`);
  }
  return {
    kind: "failed",
    verb: press.verb,
    error,
    code,
    reference,
    destroyRequest: destroyRetryRequest(latest.variables),
  };
}

export function sandboxPendingVerb(
  operation: SandboxRowOperation | null,
  retainedVerb: SandboxRowVerb | null | undefined,
): SandboxRowVerb | null {
  return operation?.kind === "pending"
    ? operation.verb
    : (retainedVerb ?? null);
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
