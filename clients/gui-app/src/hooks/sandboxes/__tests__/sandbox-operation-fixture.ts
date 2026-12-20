import { act } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxMutationKeys } from "@/lib/query-keys";

/**
 * A Stop or Destroy that another surface left failed in the shared mutation
 * cache, recorded for `userId` as the operation hook reads it.
 */
export async function leaveFailedSandboxOperation(
  client: QueryClient,
  sandboxId: string,
  operation: "destroy" | "stop",
  userId: string,
): Promise<void> {
  const mutation = client.getMutationCache().build(client, {
    mutationKey:
      operation === "destroy"
        ? sandboxMutationKeys.destroy(sandboxId)
        : sandboxMutationKeys.verb(sandboxId),
    mutationFn: () =>
      Promise.reject(
        new SandboxOperationError(refusal(500, "provider_unavailable")),
      ),
    onMutate: () => ({ userId }),
    retry: false,
  });
  await act(async () => {
    await mutation
      .execute(operation === "destroy" ? undefined : "stop")
      .catch(() => undefined);
  });
}
