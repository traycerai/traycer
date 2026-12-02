import {
  runnerHostFaultMessage,
  readLoggableError,
  type LoggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export interface RunnerHostInvokeFailure {
  readonly runnerHostFault: LoggableError;
}

/** Decode a resolved fault before a preload returns its public result. */
export function rejectRunnerHostFault(answer: unknown): unknown {
  if (
    typeof answer === "object" &&
    answer !== null &&
    "runnerHostFault" in answer
  ) {
    throw runnerHostError(readLoggableError(answer.runnerHostFault));
  }
  return answer;
}

export function runnerHostError(fault: LoggableError): Error {
  const error = new Error(runnerHostFaultMessage(fault));
  error.stack = undefined;
  return error;
}
