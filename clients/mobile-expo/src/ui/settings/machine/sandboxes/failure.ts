import {
  SandboxOperationError,
  sandboxCreateFailureMessage,
  sandboxFailureMessageFor,
  sandboxFailureReason,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxCreditShortLine,
  sandboxVerbFailureLine,
} from "@/lib/sandboxes/sandbox-strings";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  sandboxSupportReference,
} from "@traycer/protocol/host/sandbox-control";
import type { Operation } from "./service";

/**
 * Whether a refusal is about credits. `"person"` is one the server words
 * itself, such as a seat waiting on payment, which more credits do not lift.
 */
export function creditShortfall(
  failure: SandboxControlFailure,
): "credits" | "person" | null {
  if (
    failure.kind !== "refused" ||
    failure.code !== SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT ||
    failure.reason === "unverified" ||
    failure.reason === "unsupported-subscription"
  )
    return null;
  return (failure.message ?? "") === "" ? "credits" : "person";
}

/**
 * Why an action failed, or null where there is nothing to add. A conflict has
 * nothing: the change it met is over.
 */
export function failureReason(
  error: Error,
  configuration: SandboxPageConfiguration | null,
  offersAddCredits: boolean,
): string | null {
  if (!(error instanceof SandboxOperationError)) return error.message;
  const { failure } = error;
  if (
    failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT
  )
    return null;
  if (failure.kind === "refused" && creditShortfall(failure) === "credits")
    return sandboxCreditShortLine(
      configuration,
      failure.creditSource ?? null,
      failure.shortfallMc,
      { waking: true, context: "sentence" },
    );
  const reason = sandboxFailureReason(failure);
  return reason === null
    ? null
    : sandboxFailureMessageFor(failure, reason, {
        buysTeamCredits: offersAddCredits,
        teamName:
          configuration?.kind === "team" ? configuration.teamName : null,
      });
}

/** Why a sandbox was not created. */
export function createFailure(
  error: unknown,
  configuration: SandboxPageConfiguration | null,
  offersAddCredits: boolean,
): string {
  if (!(error instanceof SandboxOperationError))
    return error instanceof Error
      ? error.message
      : "Couldn't create the sandbox.";
  const teamName =
    configuration?.kind === "team" ? configuration.teamName : null;
  return sandboxFailureMessageFor(
    error.failure,
    sandboxCreateFailureMessage(error.failure, teamName),
    { buysTeamCredits: offersAddCredits, teamName },
  );
}

/** The server's own code for a refusal, which only the diagnostics show. */
export function refusalCode(error: Error | null): string | null {
  return error instanceof SandboxOperationError &&
    error.failure.kind === "refused"
    ? error.failure.code
    : null;
}

/** What failed, why, and the reference to give to support. */
export function operationFailureLines(
  { verb, error }: Operation,
  name: string,
  configuration: SandboxPageConfiguration | null,
  offersAddCredits: boolean,
): readonly string[] {
  if (error === null) return [];
  const reference =
    sandboxSupportReference(refusalCode(error)) ??
    sandboxSupportReference(verb);
  return [
    sandboxVerbFailureLine(verb, name),
    operationFailureReason(error, configuration, offersAddCredits),
    ...(reference === null ? [] : [`Support reference: ${reference}`]),
  ];
}

/**
 * While nothing says whose sandbox it is, a credits refusal names no amount as
 * the person's own.
 */
function operationFailureReason(
  error: Error,
  configuration: SandboxPageConfiguration | null,
  offersAddCredits: boolean,
): string {
  if (!(error instanceof SandboxOperationError)) return error.message;
  const { failure } = error;
  if (
    configuration === null &&
    failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT &&
    failure.reason !== "unverified" &&
    failure.reason !== "unsupported-subscription" &&
    failure.creditSource !== "team"
  )
    return sandboxCreditShortLine(
      null,
      failure.creditSource ?? null,
      failure.shortfallMc,
      { waking: true, context: "sentence" },
    );
  return sandboxFailureMessageFor(failure, error.message, {
    buysTeamCredits: offersAddCredits,
    teamName: configuration?.kind === "team" ? configuration.teamName : null,
  });
}
