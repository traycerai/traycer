import { isStepUpRequiredError, type StepUpCredential } from "./step-up-flow";

export const STEP_UP_CODE_LENGTH = 6;

/**
 * Which action is being re-authenticated. Only the dialog's copy varies - the
 * challenge/verify round trip is identical - but the copy is what tells the
 * user WHY a code was suddenly demanded.
 */
export type StepUpPromptPurpose = "session-revoke" | "global-revoke";

export interface StepUpPromptRequest {
  readonly id: number;
  readonly purpose: StepUpPromptPurpose;
  readonly resolve: (credential: StepUpCredential) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Raised when the user dismisses the dialog rather than verifying. Distinct
 * from a failure: it is the user's own answer, so nothing reports it.
 */
export class StepUpCanceledError extends Error {
  constructor() {
    super("Verification canceled.");
    this.name = "StepUpCanceledError";
  }
}

export function isStepUpCanceledError(error: unknown): boolean {
  return error instanceof StepUpCanceledError;
}

/**
 * Raised when the person chose to sign in again instead of entering a code.
 * The sign-out is finished on the web Sessions page, so this attempt ends
 * without a failure to report.
 */
export class StepUpSignInAgainError extends Error {
  constructor() {
    super("Signing in again.");
    this.name = "StepUpSignInAgainError";
  }
}

export function normalizeStepUpCodeInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, STEP_UP_CODE_LENGTH);
}

export function messageFromError(error: unknown): string {
  if (isStepUpRequiredError(error)) {
    return "Verification expired. Try again.";
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return "Action failed. Try again.";
}

/**
 * Banner text for an action that ended in `error`, or `null` when there is
 * nothing to report because the user dismissed the dialog or chose to sign in
 * again.
 *
 * A cancel reaches a catch block the same way a transport failure does, but it
 * is the user's own answer - surfacing it in an alert-styled banner tells them
 * their deliberate choice went wrong. Callers that render a failure surface go
 * through this rather than {@link messageFromError} directly, which would
 * otherwise fall through to the `StepUpCanceledError` message text.
 */
export function actionErrorFromStepUpError(error: unknown): string | null {
  return isStepUpCanceledError(error) || error instanceof StepUpSignInAgainError
    ? null
    : messageFromError(error);
}
