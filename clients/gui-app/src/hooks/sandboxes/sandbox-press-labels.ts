import { useMemo, useSyncExternalStore } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxLifecycleVerb } from "@traycer/protocol/host/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStableValue } from "@/hooks/ui/use-stable-value";

type PressVerb = SandboxLifecycleVerb | "destroy";
export type SandboxPresses = ReadonlyMap<string, { readonly verb: PressVerb }>;

const emptyPresses: SandboxPresses = new Map();
const accountPresses = new Map<string, SandboxPresses>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(userId: string, presses: SandboxPresses): void {
  if (presses.size === 0) accountPresses.delete(userId);
  else accountPresses.set(userId, presses);
  for (const listener of listeners) listener();
}

export function readSandboxPresses(userId: string | null): SandboxPresses {
  return userId === null
    ? emptyPresses
    : (accountPresses.get(userId) ?? emptyPresses);
}

export function beginSandboxPress(
  userId: string | null,
  sandboxId: string,
  verb: PressVerb,
): (() => void) | null {
  if (userId === null) return null;
  const press = { verb };
  const next = new Map(readSandboxPresses(userId));
  next.set(sandboxId, press);
  publish(userId, next);
  return () => {
    const current = readSandboxPresses(userId);
    if (current.get(sandboxId) !== press) return;
    const remaining = new Map(current);
    remaining.delete(sandboxId);
    publish(userId, remaining);
  };
}

export async function clearSandboxPressAfter(
  refresh: Promise<void>,
  clear: () => void,
): Promise<void> {
  await refresh.catch(() => undefined);
  clear();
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

export function labelSandboxRows<T>(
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

export function useStableSandboxRead<T>(data: T): T {
  return useStableValue(
    data,
    (held, next) => replaceEqualDeep(held, next) === held,
  );
}
