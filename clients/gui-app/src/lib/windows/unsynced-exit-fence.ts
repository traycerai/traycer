// The renderer admits input normally until main requests the final exit snapshot.
const fences = new Set<string>();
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

export function holdUnsyncedExitFence(fenceId: string): void {
  if (fences.size === 0) {
    const pending = Promise.withResolvers<void>();
    released = pending.promise;
    release = pending.resolve;
    for (const event of events)
      window.addEventListener(event, blockInput, true);
  }
  fences.add(fenceId);
}

export function releaseUnsyncedExitFence(fenceId: string): void {
  if (!fences.delete(fenceId) || fences.size > 0) return;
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
