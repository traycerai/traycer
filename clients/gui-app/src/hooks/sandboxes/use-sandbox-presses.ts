import { useCallback, useMemo } from "react";
import {
  matchMutation,
  type Mutation,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxRowVerb } from "@/hooks/sandboxes/use-sandbox-operation";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What the mutation cache says of presses: a lifecycle verb or Destroy this
 * window sent whose lists are not yet read again (`press`), a row a batch
 * destroyed (`batch-row`), and a batch whose lists are not yet read again
 * (`batch`).
 */
type PressEntry =
  | {
      readonly kind: "press";
      readonly sandboxId: string;
      readonly verb: SandboxRowVerb;
      readonly order: number;
    }
  | {
      readonly kind: "batch-row";
      readonly sandboxId: string;
      readonly order: number;
      readonly submittedAt: number;
    }
  | { readonly kind: "batch"; readonly submittedAt: number };

/** The newest unanswered press per sandbox id. */
export type SandboxPresses = ReadonlyMap<string, SandboxRowVerb>;

/**
 * The state the server records for a row as it takes each verb, before the
 * work it then waits on: a Destroy answers only once the machine is gone,
 * seconds after the row reads `destroying`.
 */
const PRESSED_STATE: Readonly<Record<SandboxRowVerb, HostSandboxState>> = {
  destroy: "destroying",
  suspend: "suspending",
  stop: "stopping",
  resume: "resuming",
  start: "starting",
};

/**
 * A sandbox read at rest while this window's press on it is unanswered reads
 * as the press moved it, the way the Settings row that pressed it does; one
 * already read moving keeps the server's word. The press's answer refreshes
 * the lists, which then have the last word.
 */
export function pressedSandboxState(
  state: HostSandboxState,
  verb: SandboxRowVerb | undefined,
): HostSandboxState {
  if (verb === undefined) return state;
  switch (state) {
    case "awake":
    case "suspended":
    case "stopped":
    case "failed":
    case "released":
      return PRESSED_STATE[verb];
    case "creating":
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
    case "destroying":
    case "destroyed":
      return state;
  }
}

/** A listed row as {@link pressedSandboxState} reads it. */
export function pressedSandboxRow(
  row: SandboxSummary,
  presses: SandboxPresses,
): SandboxSummary {
  const state = pressedSandboxState(row.state, presses.get(row.id));
  return state === row.state ? row : { ...row, state };
}

/** {@link pressedSandboxRow} over a whole list answer. */
export function pressedSandboxRows(
  rows: readonly SandboxSummary[] | null,
  presses: SandboxPresses,
): readonly SandboxSummary[] | null {
  if (rows === null || presses.size === 0) return rows;
  return rows.map((row) => pressedSandboxRow(row, presses));
}

/** The signed-in person's unanswered presses, read now (outside render). */
export function readSandboxPresses(client: QueryClient): SandboxPresses {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return pressesOf(
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => pressEntryOf(mutation, userId)),
  );
}

/** The signed-in person's unanswered presses, following the mutation cache. */
export function useSandboxPresses(): SandboxPresses {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const select = useCallback(
    (mutation: Mutation) => pressEntryOf(mutation, userId),
    [userId],
  );
  // The selection keeps its identity while it is equal, so the map does too.
  const selected = useMutationStateOf({}, select);
  return useMemo(() => pressesOf(selected), [selected]);
}

/**
 * The newest press per sandbox. A row a batch destroyed answers before the
 * batch reads the lists again, so it counts as a Destroy until then.
 */
function pressesOf(entries: readonly (PressEntry | null)[]): SandboxPresses {
  const batchSince = entries.reduce<number | null>(
    (since, entry) =>
      entry?.kind === "batch" && (since === null || entry.submittedAt < since)
        ? entry.submittedAt
        : since,
    null,
  );
  const newest = new Map<
    string,
    { readonly verb: SandboxRowVerb; readonly order: number }
  >();
  for (const entry of entries) {
    if (entry === null || entry.kind === "batch") continue;
    if (
      entry.kind === "batch-row" &&
      (batchSince === null || entry.submittedAt < batchSince)
    ) {
      continue;
    }
    const verb = entry.kind === "press" ? entry.verb : "destroy";
    const held = newest.get(entry.sandboxId);
    if (held === undefined || entry.order > held.order) {
      newest.set(entry.sandboxId, { verb, order: entry.order });
    }
  }
  return new Map(
    [...newest].map(([sandboxId, press]) => [sandboxId, press.verb]),
  );
}

/** A press under the account that sent it, as `useSandboxOperation` fences. */
function pressEntryOf(
  mutation: Mutation,
  userId: string | null,
): PressEntry | null {
  if (!startedBy(mutation, userId)) return null;
  const { status, submittedAt, variables } = mutation.state;
  if (
    matchMutation(
      { mutationKey: sandboxMutationKeys.destroyBatch(userId) },
      mutation,
    )
  ) {
    return status === "pending" ? { kind: "batch", submittedAt } : null;
  }
  const destroy = matchMutation(
    { mutationKey: sandboxMutationKeys.destroys() },
    mutation,
  );
  if (
    !destroy &&
    !matchMutation({ mutationKey: sandboxMutationKeys.verbs() }, mutation)
  ) {
    return null;
  }
  const sandboxId = mutation.options.mutationKey?.at(-1);
  if (typeof sandboxId !== "string") return null;
  const order = mutation.mutationId;
  if (status === "pending") {
    const verb = destroy ? "destroy" : variables;
    return isPressVerb(verb) ? { kind: "press", sandboxId, verb, order } : null;
  }
  return destroy && status === "success" && isBatchRowRequest(variables)
    ? { kind: "batch-row", sandboxId, order, submittedAt }
    : null;
}

/** Whether the account that started a mutation is `userId`. */
function startedBy(mutation: Mutation, userId: string | null): boolean {
  const context = mutation.state.context;
  return (
    typeof context === "object" &&
    context !== null &&
    "userId" in context &&
    context.userId === userId
  );
}

/** A batch's row: its request names the confirming account. */
function isBatchRowRequest(variables: unknown): boolean {
  return (
    typeof variables === "object" &&
    variables !== null &&
    "idleOnly" in variables
  );
}
function isPressVerb(value: unknown): value is SandboxRowVerb {
  return (
    value === "start" ||
    value === "resume" ||
    value === "suspend" ||
    value === "stop" ||
    value === "destroy"
  );
}
