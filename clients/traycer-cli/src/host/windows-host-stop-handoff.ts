import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import { isServiceMutationAuthorityError } from "../service/mutation-authority";
import type { WindowsWaitingCaller } from "../service/windows-handoff-record";

export type WindowsHandoffMode = "exit" | "wait";
export type WindowsHostAncestry =
  | "direct"
  | "indirect"
  | "slot-parent"
  | "unknown"
  | "none";

const handedOffWorker = new AsyncLocalStorage<{
  readonly mode: WindowsHandoffMode;
  updateFailureWithoutStatus: boolean;
}>();
const waitingCaller = new AsyncLocalStorage<WindowsWaitingCaller>();
const ensureUntilMutate = new AsyncLocalStorage<boolean>();
// A terminal counts as busy for ten seconds after output. Give the host five
// more seconds to observe the caller finished and answer a subsequent claim.
const HOST_STOP_SETTLE_MS = 15_000;

export function asWindowsHostStopWorker<T>(
  mode: WindowsHandoffMode,
  run: () => T,
): T {
  return handedOffWorker.run({ mode, updateFailureWithoutStatus: false }, run);
}

export function isWindowsHostStopWorker(): boolean {
  return handedOffWorker.getStore() !== undefined;
}

export function isWindowsHostStopExitWorker(): boolean {
  return handedOffWorker.getStore()?.mode === "exit";
}

export function noteUpdateFailureWithoutStatus(): void {
  const worker = handedOffWorker.getStore();
  if (worker?.mode === "exit") worker.updateFailureWithoutStatus = true;
}

export function updateFailureNeedsHandoffStatus(): boolean {
  return handedOffWorker.getStore()?.updateFailureWithoutStatus === true;
}

export function withWindowsWaitingCaller<T>(
  caller: WindowsWaitingCaller,
  run: () => T,
): T {
  return waitingCaller.run(caller, run);
}

export function windowsWaitingCaller(): WindowsWaitingCaller | null {
  return waitingCaller.getStore() ?? null;
}

export function withWindowsEnsureUntilMutate<T>(run: () => T): T {
  return ensureUntilMutate.run(true, run);
}

export function assertWindowsEnsureCanMutate(): void {
  if (ensureUntilMutate.getStore() === true)
    throw windowsHostStopInputRequired();
}

export function windowsHostStopInputRequired(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message:
      "This command needs input and must be run from a terminal outside Traycer.",
    details: null,
    exitCode: 1,
  });
}

export async function retryWindowsHostStopClaim<T>(
  claim: (deadline: number | null) => Promise<T>,
  isBusy: (answer: T) => boolean,
  discardLateGrant: (answer: T) => Promise<boolean>,
): Promise<T> {
  if (!isWindowsHostStopExitWorker()) return claim(null);
  const deadline = performance.now() + HOST_STOP_SETTLE_MS;
  let answer: T = await claim(null);
  while (isBusy(answer) && performance.now() + 500 < deadline) {
    await sleep(500);
    if (performance.now() >= deadline) break;
    let next: T;
    try {
      next = await claim(deadline);
    } catch (error) {
      if (isServiceMutationAuthorityError(error)) throw error;
      // A host that has refused stays refused: a later ask that fails must
      // not turn into the "unreachable" a forced stop proceeds on.
      return answer;
    }
    if (performance.now() >= deadline && (await discardLateGrant(next)))
      return answer;
    answer = next;
  }
  return answer;
}

export async function windowsHostStopHandoffMode(
  platform: NodeJS.Platform,
  probeHost: () => Promise<WindowsHostAncestry | null>,
  probeInRestrictedJob: () => Promise<boolean>,
): Promise<WindowsHandoffMode | null> {
  if (platform !== "win32") return null;
  const ancestry = await probeHost();
  if (ancestry === null || ancestry === "direct") return null;
  if (ancestry === "indirect") return "exit";
  if (!(await probeInRestrictedJob().catch(() => false))) return null;
  return ancestry === "none" ? "wait" : "exit";
}
