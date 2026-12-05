import {
  readRunnerHostFailure,
  runnerHostFaultMessage,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export function readErrorMessage(error: unknown): string | null {
  const failure = readRunnerHostFailure(error);
  if (failure !== null)
    return (
      failure.displayMessage ?? runnerHostFaultMessage(failure.runnerHostFault)
    );
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return null;
}
