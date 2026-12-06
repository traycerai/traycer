import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";

export type WindowsHandoffMode = "exit" | "wait";
export type WindowsHostAncestry =
  | "direct"
  | "indirect"
  | "slot-parent"
  | "unknown"
  | "none";

const handedOffWorker = new AsyncLocalStorage<WindowsHandoffMode>();
// A terminal counts as busy for ten seconds after output. Give the host five
// more seconds to observe the caller finished and answer a subsequent claim.
const HOST_STOP_SETTLE_MS = 15_000;

export function asWindowsHostStopWorker<T>(
  mode: WindowsHandoffMode,
  run: () => T,
): T {
  return handedOffWorker.run(mode, run);
}

export function isWindowsHostStopWorker(): boolean {
  return handedOffWorker.getStore() !== undefined;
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
  claim: () => Promise<T>,
  denied: (answer: T) => boolean,
): Promise<T> {
  if (handedOffWorker.getStore() !== "exit") return claim();
  const deadline = performance.now() + HOST_STOP_SETTLE_MS;
  let answer = await claim();
  while (denied(answer) && performance.now() + 500 < deadline) {
    await sleep(500);
    answer = await claim();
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
