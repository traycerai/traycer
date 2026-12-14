import { useCallback, useState } from "react";
import { hashKey, type Mutation } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
  type SandboxLifecycleVerb,
  type SandboxOperationEvidence,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { SandboxUnansweredError } from "./sandbox-operation-request";
import { useTrackedSandboxOperation } from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import {
  SandboxDestroySkippedError,
  type SandboxDestroyRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { sandboxRowActions } from "@/lib/sandboxes/sandbox-row-lines";
import { wakeVerbFor } from "@traycer-clients/shared/host-client/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";

export type SandboxRowVerb = SandboxLifecycleVerb | "destroy";

export type SandboxEvidenceOutcome = SandboxOperationEvidence & {
  readonly kind: "evidence";
  readonly retry: SandboxLifecycleVerb | null;
};

export type SandboxRowOperation =
  | SandboxEvidenceOutcome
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
    };

/**
 * The newest operation for one sandbox, shared across rows, confirmations and
 * Details. A mutation key identifies records; it does not share an observer's
 * `isPending`. Read the cache itself, including settled failures, and use the
 * cache's monotonic order so two presses in one millisecond cannot tie.
 */
export function useSandboxOperation(
  sandbox: SandboxSummary | string,
): SandboxRowOperation | null {
  const row = typeof sandbox === "string" ? null : sandbox;
  const sandboxId = typeof sandbox === "string" ? sandbox : sandbox.id;
  const attempt = row?.operation;
  const held = useTrackedSandboxOperation(sandboxId);
  const local = useLocalOperation(sandboxId);
  if (local?.kind === "pending") return local;
  if (held?.evidence === null) {
    return { kind: "pending", verb: held.verb, submittedAt: held.submittedAt };
  }
  const evidence = held?.evidence ?? attempt?.evidence;
  if (!evidence) return local;
  return evidenceOutcome(evidence, row);
}

/** Losing Destroy closes its confirmation and discards any typed name. */
export function useSandboxDestroyConfirmation(offered: boolean) {
  const [open, setOpen] = useState(false);
  if (open && !offered) setOpen(false);
  return [open, setOpen] as const;
}

/**
 * What Retry sends for a failed verb: a failed wake wakes the row from where
 * it landed (a rolled-back Resume rests stopped, so it starts), and any other
 * verb is sent again. `null` when the row's own actions offer no such verb.
 */
function retryVerb(
  verb: SandboxOperationEvidence["verb"],
  row: SandboxSummary | null,
): SandboxLifecycleVerb | null {
  if (verb === "destroy" || row === null) return null;
  if (row.state === "destroying" || row.state === "destroyed") return null;
  const wake = verb === "start" || verb === "resume";
  const retry = wake ? wakeVerbFor(row.state) : verb;
  if (retry === null) return null;
  const { primary, menu } = sandboxRowActions({
    summary: row,
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
  });
  return primary === retry || menu.includes(retry) ? retry : null;
}

function evidenceOutcome(
  evidence: SandboxOperationEvidence,
  row: SandboxSummary | null,
): SandboxEvidenceOutcome {
  const retry =
    evidence.result === "failed" ? retryVerb(evidence.verb, row) : null;
  return {
    ...evidence,
    kind: "evidence",
    retry,
  };
}

function useLocalOperation(
  sandboxId: string,
): Exclude<SandboxRowOperation, SandboxEvidenceOutcome> | null {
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
    (mutation: Mutation) => ({
      order: mutation.mutationId,
      verb:
        hashKey(mutation.options.mutationKey ?? []) === destroyKey
          ? "destroy"
          : mutation.state.variables,
      variables: mutation.state.variables,
      status: mutation.state.status,
      submittedAt: mutation.state.submittedAt,
      error: mutation.state.error,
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
      kind: "pending",
      verb: latest.verb,
      submittedAt: latest.submittedAt,
    };
  }
  if (latest.status !== "error" || latest.error === null) return null;
  if (latest.error instanceof SandboxUnansweredError) return null;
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
  };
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
