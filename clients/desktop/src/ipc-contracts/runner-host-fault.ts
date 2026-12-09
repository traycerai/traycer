import {
  loggableIpcError,
  readRunnerHostFailure,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export type { RunnerHostInvokeFailure } from "@traycer-clients/shared/platform/desktop-state-fault";

/** A plain rejection survives Electron's context bridge with all its fields. */
export function rejectRunnerHostFault(answer: unknown): unknown {
  const failure = readRunnerHostFailure(answer);
  if (failure !== null) throw failure;
  return answer;
}

export function rejectRunnerHostTransport(error: unknown): never {
  throw { runnerHostFault: loggableIpcError(error) };
}
