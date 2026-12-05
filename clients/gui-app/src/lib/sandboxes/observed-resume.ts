import {
  hashKey,
  type Mutation,
  type QueryClient,
} from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxMutationKeys } from "@/lib/query-keys";

// The mutation is the lifetime of this observation, including across remounts.
const observed = new WeakSet<Mutation>();
const failureCutoffs = new WeakMap<Mutation, number>();

export function resumeObservedAwake(mutation: Mutation): boolean {
  return observed.has(mutation);
}

export function recordOverlappedResumeFailure(
  mutation: Mutation,
  latestId: number,
): void {
  failureCutoffs.set(mutation, latestId);
}

export function resumeFailureCutoff(mutation: Mutation): number | null {
  return failureCutoffs.get(mutation) ?? null;
}

export function observeAwakeResumes(
  client: QueryClient,
  sandboxes: readonly SandboxSummary[],
  sentAt: number,
  userId: string | null,
): void {
  for (const sandbox of sandboxes) {
    if (sandbox.state !== "awake" || sandbox.frozen) continue;
    const key = hashKey(sandboxMutationKeys.verb(sandbox.id));
    for (const mutation of client.getMutationCache().getAll()) {
      const context = mutation.state.context;
      if (
        hashKey(mutation.options.mutationKey ?? []) === key &&
        mutation.state.status === "pending" &&
        mutation.state.variables === "resume" &&
        mutation.state.submittedAt < sentAt &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId
      )
        observed.add(mutation);
    }
  }
}
