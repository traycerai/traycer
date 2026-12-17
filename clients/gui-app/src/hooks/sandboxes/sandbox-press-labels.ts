import { useMemo, useSyncExternalStore } from "react";
import { CancelledError, type QueryClient } from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxLifecycleVerb } from "@traycer/protocol/host/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";

type PressVerb = SandboxLifecycleVerb | "destroy";
interface SandboxPress {
  readonly verb: PressVerb;
  readonly hostId: string | null;
}

export interface SandboxPressLifetime {
  readonly clear: () => void;
  readonly signal: AbortSignal;
}

export type SandboxPresses = ReadonlyMap<string, SandboxPress>;

const emptyPresses: SandboxPresses = new Map();
const accountPresses = new Map<
  string,
  ReadonlyMap<string, SandboxPress & SandboxPressLifetime>
>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(
  userId: string,
  presses: ReadonlyMap<string, SandboxPress & SandboxPressLifetime>,
): void {
  if (presses.size === 0) accountPresses.delete(userId);
  else accountPresses.set(userId, presses);
  for (const listener of listeners) listener();
}

function readSandboxPresses(userId: string | null): SandboxPresses {
  return userId === null
    ? emptyPresses
    : (accountPresses.get(userId) ?? emptyPresses);
}

export function beginSandboxPress(
  userId: string | null,
  { id, hostId }: { readonly id: string; readonly hostId: string | null },
  verb: PressVerb,
): SandboxPressLifetime | null {
  if (userId === null) return null;
  const lifetime = new AbortController();
  const clear = (): void => {
    unsubscribe();
    lifetime.abort();
    const current = accountPresses.get(userId);
    if (current === undefined || current.get(id) !== press) return;
    const remaining = new Map(current);
    remaining.delete(id);
    publish(userId, remaining);
  };
  const unsubscribe = useAuthStore.subscribe((state) => {
    if (state.contextMetadata?.userId !== userId) clear();
  });
  const press = { verb, hostId, clear, signal: lifetime.signal };
  const next = new Map(accountPresses.get(userId));
  const previous = next.get(id);
  next.delete(id);
  next.set(id, press);
  publish(userId, next);
  previous?.clear();
  return press;
}

export function sandboxPressForHost(
  presses: SandboxPresses,
  sandboxId: string | undefined,
  hostId: string,
): PressVerb | undefined {
  if (sandboxId !== undefined) return presses.get(sandboxId)?.verb;
  return Array.from(presses.values()).findLast(
    (press) => press.hostId === hostId,
  )?.verb;
}

export function refreshSandboxPressLists(
  client: QueryClient,
  scope: { readonly auth: object | null; readonly userId: string | null },
  presses: Iterable<SandboxPressLifetime>,
): void {
  void client.invalidateQueries({
    queryKey: authQueryKeys.registeredHostsAll(),
  });
  const activePresses = Array.from(presses).filter(
    (press) => !press.signal.aborted,
  );
  if (activePresses.length === 0) return;

  // A list that has data and an active observer holds the press until it
  // reports any new result (a success or an error) after the settle. A cancel,
  // a revert, a replaced read or a pause leaves the cache on its pre-press
  // rows, so none of them is an ending. A list with no data draws no row to
  // label, so it is not watched.
  const cache = client.getQueryCache();
  const pending = new Map<
    string,
    {
      readonly queryKey: readonly unknown[];
      readonly dataUpdateCount: number;
      readonly errorUpdateCount: number;
    }
  >();
  if (scope.auth !== null) {
    const keys = [
      sandboxQueryKeys.list(scope.auth, scope.userId),
      authQueryKeys.registeredHosts(scope.auth, scope.userId),
    ];
    for (const queryKey of keys) {
      const query = cache.find({ queryKey, exact: true, type: "active" });
      if (query === undefined || query.state.data === undefined) continue;
      pending.set(query.queryHash, {
        queryKey,
        dataUpdateCount: query.state.dataUpdateCount,
        errorUpdateCount: query.state.errorUpdateCount,
      });
    }
  }

  const stop = (): void => {
    unsubscribe();
    for (const press of activePresses)
      press.signal.removeEventListener("abort", stopIfCleared);
  };
  const finish = (): void => {
    stop();
    for (const press of activePresses) press.clear();
  };
  const stopIfCleared = (): void => {
    if (activePresses.every((press) => press.signal.aborted)) stop();
  };
  const unsubscribe = cache.subscribe(({ query, type }) => {
    const watched = pending.get(query.queryHash);
    if (watched === undefined) return;
    const { state } = query;
    // A cancel without revert counts as an error dispatch, but it is no answer.
    const landed =
      state.dataUpdateCount !== watched.dataUpdateCount ||
      (state.errorUpdateCount !== watched.errorUpdateCount &&
        !(state.error instanceof CancelledError));
    const lostObserver =
      (type === "observerRemoved" || type === "observerOptionsUpdated") &&
      cache.find({
        queryKey: watched.queryKey,
        exact: true,
        type: "active",
      }) === undefined;
    if (type === "removed" || landed || lostObserver) {
      pending.delete(query.queryHash);
      if (pending.size === 0) finish();
    }
  });
  if (pending.size === 0) {
    finish();
    return;
  }
  for (const press of activePresses)
    press.signal.addEventListener("abort", stopIfCleared);
}

const transitions = {
  destroy: ["destroying", "destroyed"],
  suspend: ["suspending", "suspended"],
  stop: ["stopping", "stopped"],
  resume: ["resuming", "awake"],
  start: ["starting", "awake"],
} as const satisfies Record<
  PressVerb,
  readonly [HostSandboxState, HostSandboxState]
>;

type SandboxDisplayState = (typeof transitions)[PressVerb][0];

function pressedState(
  state: HostSandboxState | null,
  verb: PressVerb | undefined,
): SandboxDisplayState | undefined {
  if (verb === undefined) return undefined;
  const [moving, destination] = transitions[verb];
  if (state === destination) return undefined;
  switch (state) {
    case "awake":
    case "suspended":
    case "stopped":
    case "failed":
    case "released":
      return moving;
    default:
      return undefined;
  }
}

const displayState = Symbol("displayState");
interface DisplayAnnotation {
  readonly [displayState]: SandboxDisplayState;
}
const annotations = new WeakMap<object, Map<SandboxDisplayState, object>>();

function hasDisplayState(row: object): row is DisplayAnnotation {
  return displayState in row;
}

export function sandboxDisplayState(
  row: object,
): SandboxDisplayState | undefined {
  return hasDisplayState(row) ? row[displayState] : undefined;
}

export function withSandboxDisplayState<T extends object>(
  row: T,
  state: HostSandboxState | null,
  verb: PressVerb | undefined,
): T {
  const display = pressedState(state, verb);
  if (display === undefined) return row;
  let views = annotations.get(row);
  if (views === undefined) {
    views = new Map();
    annotations.set(row, views);
  }
  const cached = views.get(display);
  if (cached !== undefined) return cached as T;
  const labelled = { ...row, [displayState]: display };
  views.set(display, labelled);
  return labelled;
}

export function useSandboxPress(
  sandboxId: string | undefined,
): PressVerb | undefined {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return useSyncExternalStore(subscribe, () =>
    sandboxId === undefined
      ? undefined
      : readSandboxPresses(userId).get(sandboxId)?.verb,
  );
}

function labelSandboxRows<T>(
  rows: readonly T[],
  presses: SandboxPresses,
  label: (row: T, presses: SandboxPresses) => T,
): readonly T[] {
  if (presses.size === 0) return rows;
  let labelled: T[] | undefined;
  for (const [index, row] of rows.entries()) {
    const next = label(row, presses);
    if (next === row) continue;
    labelled ??= [...rows];
    labelled[index] = next;
  }
  return labelled ?? rows;
}

export function useSandboxPressLabels<T>(
  rows: readonly T[],
  label: (row: T, presses: SandboxPresses) => T,
): readonly T[] {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const snapshot = useMemo(
    () => sandboxLabelSnapshot(rows, label, userId),
    [rows, label, userId],
  );
  return useSyncExternalStore(subscribe, snapshot);
}

function sandboxLabelSnapshot<T>(
  rows: readonly T[],
  label: (row: T, presses: SandboxPresses) => T,
  userId: string | null,
): () => readonly T[] {
  let previous = emptyPresses;
  let labelled = rows;
  return () => {
    const current = readSandboxPresses(userId);
    if (current === previous) return labelled;
    previous = current;
    const next = labelSandboxRows(rows, current, label);
    if (!next.every((row, index) => row === labelled[index])) labelled = next;
    return labelled;
  };
}

export function labelSandboxSummary<
  T extends { readonly id: string; readonly state: HostSandboxState },
>(row: T, presses: SandboxPresses): T {
  return withSandboxDisplayState(row, row.state, presses.get(row.id)?.verb);
}
