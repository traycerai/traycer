import type { QueryClient } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
  SandboxOperationEvidence,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxRequestNeverReached,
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

export class SandboxUnansweredError extends SandboxOperationError {}

/** Only a dispatched verb can lose its answer. Batch eligibility reads stay outside. */
export async function sendSandboxOperation<T extends SandboxVerbFetchResult>(
  client: QueryClient,
  auth: AuthService,
  {
    sandboxId,
    verb,
    source,
  }: {
    sandboxId: string;
    verb: SandboxOperationEvidence["verb"];
    source: SandboxSummary | null;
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
    rememberSandboxOperation(client, userId, sandboxId, {
      name: row?.displayName ?? sandboxId,
      evidence: { verb, result: "unproved", cause: null },
      after,
      press: row
        ? {
            previousAt: row.operation?.at ?? null,
            source: row.state,
            mayHaveReached: !sandboxRequestNeverReached(result),
          }
        : null,
    });
    throw new SandboxUnansweredError(result);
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
