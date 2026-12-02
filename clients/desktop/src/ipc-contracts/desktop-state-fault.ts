import {
  desktopStateFaultMessage,
  readDesktopStateFaultFields,
  type LoggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export {
  desktopStateFaultMessage,
  parseDesktopStateFault,
} from "@traycer-clients/shared/platform/desktop-state-fault";

export interface DesktopStateInvokeFailure {
  readonly desktopStateFault: LoggableError;
}

/** Decode a resolved fault before a preload returns its public result. */
export function rejectDesktopStateFault(answer: unknown): unknown {
  if (
    typeof answer === "object" &&
    answer !== null &&
    "desktopStateFault" in answer
  ) {
    const error = readDesktopStateFaultFields(answer.desktopStateFault);
    throw new Error(desktopStateFaultMessage(error));
  }
  return answer;
}
