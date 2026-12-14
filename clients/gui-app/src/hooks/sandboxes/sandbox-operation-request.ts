import { v4 as uuidv4 } from "uuid";
import type { QueryClient } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
  SandboxOperationEvidence,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxVerbUnanswered,
  type SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SandboxDestroySignInError,
  type AuthService,
} from "@/lib/auth/auth-service";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  rememberSandboxOperation,
  sandboxReadBoundary,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { SandboxOperationError } from "./sandbox-failure-copy";

export class SandboxUnansweredError extends SandboxOperationError {
  /** All followers of this lost reply share one press, even on an unchanged row. */
  readonly pressId = uuidv4();
}

/** Only a dispatched verb can lose its answer. Batch eligibility reads stay outside. */
export async function sendSandboxOperation<T extends SandboxVerbFetchResult>(
  client: QueryClient,
  auth: AuthService,
  {
    sandboxId,
    verb,
    source,
    idleOnly,
  }: {
    sandboxId: string;
    verb: SandboxOperationEvidence["verb"];
    source: SandboxSummary | null;
    idleOnly?: true;
  },
  send: () => Promise<T>,
): Promise<T> {
  const userId = signedInUserId();
  const listKey = sandboxQueryKeys.list(auth, userId);
  const list = client.getQueryData<SandboxListResponse | null>(listKey);
  const cached = list?.sandboxes.find(
    (candidate) => candidate.id === sandboxId,
  );
  const row = source ?? (await readSource(auth, sandboxId)) ?? cached;
  if (userId !== signedInUserId()) throw new SandboxDestroySignInError();
  const submittedAt = Date.now();
  const result = await send().catch(unanswered);
  const after = sandboxReadBoundary();
  if (result.kind === "network-error") {
    if (!sandboxVerbUnanswered(result)) throw new SandboxOperationError(result);
    const error = new SandboxUnansweredError(result);
    rememberSandboxOperation(client, userId, sandboxId, {
      pressId: error.pressId,
      name: row?.displayName ?? sandboxId,
      evidence: { verb, result: "unproved", cause: null },
      after,
      idleOnly,
      press: row
        ? { previousAt: row.operation?.at ?? null, source: row.state }
        : null,
    });
    throw error;
  }
  if (
    result.kind === "ok" &&
    [row, cached].some((value) => value?.operation?.evidence)
  ) {
    rememberSandboxOperation(client, userId, sandboxId, {
      evidence: null,
      after,
      verb,
      submittedAt,
      previousAt: row?.operation?.at,
    });
  }
  return result;
}

function unanswered(error: unknown) {
  if (error instanceof SandboxDestroySignInError) throw error;
  return {
    kind: "network-error",
    detail: "the request never completed",
  } as const;
}

/** A failed pre-read cannot establish whether an earlier operation was replaced. */
async function readSource(
  auth: AuthService,
  sandboxId: string,
): Promise<SandboxSummary | null> {
  const chosen = auth.chosenSignIn();
  const result = await auth.getSandbox(sandboxId).catch(() => null);
  if (!auth.signInCurrent(chosen)) throw new SandboxDestroySignInError();
  return result?.kind === "ok" ? result.sandbox : null;
}
