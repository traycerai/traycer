import type { StepUpPurpose } from "@traycer-clients/shared/auth/step-up-holder";
import { isStepUpRequiredError, type StepUpCredential } from "./step-up-flow";

export const STEP_UP_CODE_LENGTH = 6;

/**
 * Which action is being re-authenticated. The dialog's copy tells the user WHY
 * a code was suddenly demanded, and the shell spends the confirm on nothing
 * else (`confirmedPurpose`).
 */
export type StepUpPromptPurpose =
  | { readonly kind: "session-revoke" }
  | { readonly kind: "global-revoke" }
  | { readonly kind: "email-change"; readonly email: string };

/** What the shell is told that the person confirms. */
export function confirmedPurpose(purpose: StepUpPromptPurpose): StepUpPurpose {
  return purpose.kind === "email-change"
    ? purpose
    : { kind: "session-sign-out" };
}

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
 * The action is finished on the website, so this attempt ends without a
 * failure to report.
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
 * Calling messageFromError directly would display a cancellation as a
 * failure even though the user chose it.
 */
export function actionErrorFromStepUpError(error: unknown): string | null {
  return isStepUpCanceledError(error) || error instanceof StepUpSignInAgainError
    ? null
    : messageFromError(error);
}
