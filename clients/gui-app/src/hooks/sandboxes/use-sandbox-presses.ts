import { useCallback, useMemo } from "react";
import {
  matchMutation,
  type Mutation,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxListReadBoundary,
  sandboxListReadSentAt,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { SandboxRowVerb } from "@/hooks/sandboxes/use-sandbox-operation";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface SandboxPressTiming {
  readonly submittedAt: number;
  readonly readBoundary: number;
  /** The latest dispatched read when the server acknowledged the press. */
  settledReadBoundary: number | null;
}

export function captureSandboxPressTiming(): SandboxPressTiming {
  return {
    submittedAt: Date.now(),
    readBoundary: sandboxListReadBoundary(),
    settledReadBoundary: null,
  };
}

interface SandboxPress extends SandboxPressTiming {
  readonly sandboxId: string;
  readonly hostId: string | null;
  readonly verb: SandboxRowVerb;
  readonly order: number;
  readonly status: Mutation["state"]["status"];
}

export type SandboxPresses = ReadonlyMap<string, SandboxPress>;

const verbFilter = { mutationKey: sandboxMutationKeys.verbs() };
const destroyFilter = { mutationKey: sandboxMutationKeys.destroys() };

export function isSandboxPressMutation(mutation: Mutation): boolean {
  return (
    matchMutation(verbFilter, mutation) ||
    matchMutation(destroyFilter, mutation)
  );
}

const pressFilters = { predicate: isSandboxPressMutation };

const pressStates: Readonly<
  Record<SandboxRowVerb, readonly [HostSandboxState, HostSandboxState]>
> = {
  destroy: ["destroying", "destroyed"],
  suspend: ["suspending", "suspended"],
  stop: ["stopping", "stopped"],
  resume: ["resuming", "awake"],
  start: ["starting", "awake"],
};

/** A response arriving after a press can still belong to a read sent before it. */
export function sandboxListFollowsPress(
  list: SandboxListResponse | null | undefined,
  press: Pick<SandboxPressTiming, "submittedAt" | "readBoundary">,
): boolean {
  if (list === null || list === undefined) return false;
  const sentAt = sandboxListReadSentAt(list);
  return (
    sentAt !== null &&
    sentAt >= press.submittedAt &&
    (sandboxListReadSequence(list) ?? 0) > press.readBoundary
  );
}

export function pressedSandboxRow(
  row: SandboxSummary,
  list: SandboxListResponse | null | undefined,
  press: SandboxPress | undefined,
): SandboxSummary {
  if (press === undefined) return row;
  const [moving] = pressStates[press.verb];
  if (row.state === moving || row.state === "destroyed") return row;
  if (sandboxListShowsPressDestination(row, list, press)) return row;
  if (list !== null && list !== undefined) {
    const sequence = sandboxListReadSequence(list);
    if (
      press.settledReadBoundary !== null &&
      sequence !== null &&
      sequence > press.settledReadBoundary
    ) {
      return row;
    }
  }
  return { ...row, state: moving };
}

export function sandboxListShowsPressDestination(
  row: SandboxSummary,
  list: SandboxListResponse | null | undefined,
  press: Pick<SandboxPress, "verb" | "submittedAt" | "readBoundary">,
): boolean {
  return (
    row.state === pressStates[press.verb][1] &&
    sandboxListFollowsPress(list, press)
  );
}

export function pressedSandboxRows(
  rows: readonly SandboxSummary[],
  list: SandboxListResponse | null | undefined,
  presses: SandboxPresses,
): readonly SandboxSummary[] {
  if (presses.size === 0) return rows;
  return rows.map((row) => pressedSandboxRow(row, list, presses.get(row.id)));
}

export function readSandboxPresses(client: QueryClient): SandboxPresses {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return pressesOf(
    client
      .getMutationCache()
      .findAll(pressFilters)
      .map((mutation) => sandboxPressOf(mutation, userId)),
  );
}

export function useSandboxPresses(): SandboxPresses {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const select = useCallback(
    (mutation: Mutation) => sandboxPressOf(mutation, userId),
    [userId],
  );
  const selected = useMutationStateOf(pressFilters, select);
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
  // A failed newer press also supersedes any older press on that row.
  for (const [sandboxId, press] of newest) {
    if (press.status !== "pending" && press.status !== "success") {
      newest.delete(sandboxId);
    }
  }
  return newest;
}

function pressContextOf(context: unknown, userId: string | null) {
  if (
    typeof context !== "object" ||
    context === null ||
    !("userId" in context) ||
    context.userId !== userId ||
    !("submittedAt" in context) ||
    typeof context.submittedAt !== "number" ||
    !("readBoundary" in context) ||
    typeof context.readBoundary !== "number"
  ) {
    return null;
  }
  return {
    submittedAt: context.submittedAt,
    readBoundary: context.readBoundary,
    settledReadBoundary:
      "settledReadBoundary" in context &&
      typeof context.settledReadBoundary === "number"
        ? context.settledReadBoundary
        : null,
    hostId:
      "hostId" in context && typeof context.hostId === "string"
        ? context.hostId
        : null,
  };
}

export function sandboxPressOf(
  mutation: Mutation,
  userId: string | null,
): SandboxPress | null {
  const context = pressContextOf(mutation.state.context, userId);
  if (context === null) return null;
  const sandboxId = mutation.options.mutationKey?.at(-1);
  const verb = matchMutation(destroyFilter, mutation)
    ? "destroy"
    : mutation.state.variables;
  if (typeof sandboxId !== "string" || !isRowVerb(verb)) return null;
  const { status } = mutation.state;
  return {
    ...context,
    sandboxId,
    verb,
    order: mutation.mutationId,
    status,
    settledReadBoundary:
      status === "success" ? context.settledReadBoundary : null,
  };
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
