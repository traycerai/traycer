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

/** A lifecycle verb or Destroy this window sent and has no answer for yet. */
interface SandboxPress {
  readonly sandboxId: string;
  readonly verb: SandboxRowVerb;
  readonly order: number;
}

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
      .findAll({ status: "pending" })
      .map((mutation) => pressOf(mutation, userId)),
  );
}

/** The signed-in person's unanswered presses, following the mutation cache. */
export function useSandboxPresses(): SandboxPresses {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const select = useCallback(
    (mutation: Mutation) => pressOf(mutation, userId),
    [userId],
  );
  // The selection keeps its identity while it is equal, so the map does too.
  const selected = useMutationStateOf({ status: "pending" }, select);
  return useMemo(() => pressesOf(selected), [selected]);
}

function pressesOf(presses: readonly (SandboxPress | null)[]): SandboxPresses {
  const newest = new Map<string, SandboxPress>();
  for (const press of presses) {
    if (press === null) continue;
    const held = newest.get(press.sandboxId);
    if (held === undefined || press.order > held.order) {
      newest.set(press.sandboxId, press);
    }
  }
  return new Map(
    [...newest].map(([sandboxId, press]) => [sandboxId, press.verb]),
  );
}

/** A press under the account that sent it, as `useSandboxOperation` fences. */
function pressOf(
  mutation: Mutation,
  userId: string | null,
): SandboxPress | null {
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
  const context = mutation.state.context;
  if (
    typeof context !== "object" ||
    context === null ||
    !("userId" in context) ||
    context.userId !== userId
  ) {
    return null;
  }
  const sandboxId = mutation.options.mutationKey?.at(-1);
  const verb = destroy ? "destroy" : mutation.state.variables;
  if (typeof sandboxId !== "string" || !isPressVerb(verb)) return null;
  return { sandboxId, verb, order: mutation.mutationId };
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
