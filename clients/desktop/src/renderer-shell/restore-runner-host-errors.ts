import {
  readRunnerHostFailure,
  RunnerHostError,
  runnerHostFaultMessage,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export function logUnhandledRunnerHostRejection(
  event: PromiseRejectionEvent,
): void {
  const failure = readRunnerHostFailure(event.reason);
  if (failure === null) return;
  // Chromium reports Error.message for unhandled rejections.
  event.preventDefault();
  console.error(runnerHostFaultMessage(failure.runnerHostFault));
}

/** Restore Error instances on the renderer side of Electron's context bridge. */
export function restoreRunnerHostErrors<T extends object>(bridge: T): T {
  return Object.fromEntries(
    Object.entries(bridge).map(([name, value]: [string, unknown]) => {
      if (typeof value === "function") {
        return [
          name,
          (...args: unknown[]): unknown => {
            const result: unknown = Reflect.apply(value, bridge, args);
            if (!(result instanceof Promise)) return result;
            return result.catch((reason: unknown) => {
              const failure = readRunnerHostFailure(reason);
              throw failure === null ? reason : new RunnerHostError(failure);
            });
          },
        ];
      }
      if (
        typeof value === "object" &&
        value !== null &&
        Object.getPrototypeOf(value) === Object.prototype
      )
        return [name, restoreRunnerHostErrors(value)];
      return [name, value];
    }),
  ) as T;
}
