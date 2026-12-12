import type { Query, QueryClient } from "@tanstack/react-query";
import type { TaskLossEntry } from "@/stores/epics/task-loss-register-store";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";

// The list needs the raw latest answer. Pin controls can retain their prior
// reading across a transient failure. The projection follows the lifetime of
// the shared query data.
const pinReadings = new WeakMap<
  GetTaskContextsResponse,
  GetTaskContextsResponse
>();

export function pinContextReading(data: GetTaskContextsResponse | undefined) {
  return data === undefined ? undefined : (pinReadings.get(data) ?? data);
}

export function retainPinReading(
  data: GetTaskContextsResponse,
  reading: GetTaskContextsResponse,
): void {
  pinReadings.set(data, reading);
}

/** Give a retained pin write a new query value, leaving the list's raw answer intact. */
export function patchPinReading(
  data: GetTaskContextsResponse,
  patch: (value: GetTaskContextsResponse) => GetTaskContextsResponse,
): GetTaskContextsResponse {
  const retained = pinReadings.get(data);
  if (retained === undefined) return patch(data);
  const next = patch(retained);
  if (next === retained) return data;
  const updated = { ...data };
  retainPinReading(updated, next);
  return updated;
}

// A later found reading can restore access for this presentation query.
// Explicit negative answers can also settle a recheck, without granting
// access. The chip and the destructive reconciler need their own proof.
// Do not make a subsequent loss, another host or a deletion disappear.
const answered = new WeakMap<object, TaskLossEntry>();

export function noteAnsweredLoss(data: object, loss: TaskLossEntry): void {
  answered.set(data, loss);
}

export function unansweredLoss(
  data: unknown,
  loss: TaskLossEntry | null,
): TaskLossEntry | null {
  if (
    loss === null ||
    loss.loss === "gone" ||
    data === null ||
    typeof data !== "object"
  )
    return loss;
  return answered.get(data) === loss ? null : loss;
}

export function carriesAnsweredLoss(data: unknown): boolean {
  return typeof data === "object" && data !== null && answered.has(data);
}

export function copyAnsweredLoss(from: unknown, to: unknown): void {
  if (
    typeof from !== "object" ||
    from === null ||
    typeof to !== "object" ||
    to === null
  )
    return;
  const loss = answered.get(from);
  if (loss !== undefined) answered.set(to, loss);
}

// Only the replacement read for a cancelled refresh on a different
// computer is reconciling fields around a committed pin. Capture that
// intent during dispatch. An ordinary later read can change the bit again.
const resuming = new WeakMap<readonly unknown[], boolean>();

export function resumeInterruptedTaskReads(
  client: QueryClient,
  queries: ReadonlySet<Query>,
  committed: { readonly hostId: string; readonly pinned: boolean } | null,
): void {
  for (const query of queries) {
    if (committed !== null && committed.hostId !== query.queryKey[1]) {
      // A transient unknown on this computer may have no prior bit to patch.
      resuming.set(query.queryKey, committed.pinned);
    }
  }
  try {
    void client.invalidateQueries(
      { predicate: (query) => queries.has(query) },
      { cancelRefetch: false },
    );
  } finally {
    for (const query of queries) resuming.delete(query.queryKey);
  }
}

export function committedPinForRefresh(
  key: readonly unknown[],
): boolean | undefined {
  return resuming.get(key);
}
