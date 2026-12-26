import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";

let installed: IRunnerHost | null = null;

/** Set by `RunnerHostProvider`, for a reader outside React. */
export function installRunnerHostSnapshot(runnerHost: IRunnerHost | null) {
  installed = runnerHost;
}

export function getRunnerHostSnapshot(): IRunnerHost | null {
  return installed;
}
