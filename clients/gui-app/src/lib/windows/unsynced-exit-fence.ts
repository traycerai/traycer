import type { UnsyncedExitRow } from "@/stores/epics/open-epic/session-registry";

// The renderer admits input normally until main requests the final exit snapshot.
interface ExitFence {
  snapshot: readonly UnsyncedExitRow[] | null;
  subscription: { dispose(): void } | null;
}

const fences = new Map<string, ExitFence>();
const events = [
  "beforeinput",
  "keydown",
  "pointerdown",
  "click",
  "paste",
  "cut",
  "drop",
] as const;
let release: (() => void) | undefined;
let released: Promise<void> | undefined;
let rollingBackAdmittedBodyWrite = false;

function blockInput(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

export function holdUnsyncedExitFence(fenceId: string): ExitFence {
  const held = fences.get(fenceId);
  if (held) return held;
  if (fences.size === 0) {
    const pending = Promise.withResolvers<void>();
    released = pending.promise;
    release = pending.resolve;
    for (const event of events)
      window.addEventListener(event, blockInput, true);
  }
  const fence: ExitFence = { snapshot: null, subscription: null };
  fences.set(fenceId, fence);
  return fence;
}

export function releaseUnsyncedExitFence(fenceId: string): void {
  const fence = fences.get(fenceId);
  if (!fence) return;
  fences.delete(fenceId);
  fence.subscription?.dispose();
  fence.subscription = null;
  if (fences.size > 0) return;
  for (const event of events)
    window.removeEventListener(event, blockInput, true);
  const unblock = release;
  release = undefined;
  released = undefined;
  unblock?.();
}

export function isUnsyncedExitFenceHeld(): boolean {
  return released !== undefined;
}

export function canApplyBodyEdit(): boolean {
  return !isUnsyncedExitFenceHeld() || rollingBackAdmittedBodyWrite;
}

/** Rollback is synchronous and part of the admitted write the seal awaits. */
export function rollbackAdmittedBodyWrite(rollback: () => void): void {
  const wasRollingBack = rollingBackAdmittedBodyWrite;
  rollingBackAdmittedBodyWrite = true;
  try {
    rollback();
  } finally {
    rollingBackAdmittedBodyWrite = wasRollingBack;
  }
}

/** A body update or demote may resume if the exit attempt releases its seal. */
export function deferUntilUnsyncedExitFenceReleased(
  resume: () => void,
): boolean {
  if (released === undefined) return false;
  void released.then(resume);
  return true;
}

const writes = new Set<Promise<unknown>>();

export async function runEpicWrite<T>(operation: () => Promise<T>): Promise<T> {
  while (released !== undefined) await released;
  const write = operation();
  writes.add(write);
  try {
    return await write;
  } finally {
    writes.delete(write);
  }
}

export function settleAdmittedEpicWrites(): Promise<
  readonly PromiseSettledResult<unknown>[]
> {
  return Promise.allSettled(writes);
}
