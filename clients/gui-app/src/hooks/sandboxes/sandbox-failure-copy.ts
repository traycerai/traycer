import {
  SANDBOX_OUT_OF_CREDITS,
  sandboxWakeRefusalMessage,
  type SandboxControlFailure,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_FROZEN,
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_RENAME_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  SANDBOX_REFUSAL_CODE_TEAM_HOST_EXISTS,
  SANDBOX_REFUSAL_CODE_TEAM_PODS_FULL,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  SANDBOX_REFUSAL_CODE_VERB_NOT_AVAILABLE,
  sandboxSuspendUnansweredMessage,
} from "@traycer/protocol/host/sandbox-control";
import { formatCreditsRequired } from "@/lib/sandboxes/sandbox-pricing";
import {
  TEAM_CREDITS_DONT_COVER_AN_HOUR,
  ownSandboxOutOfCreditsLine,
  teamSandboxOutOfCreditsLine,
} from "@/lib/sandboxes/sandbox-strings";
import {
  SANDBOX_CREATE_ENVIRONMENT_UNAVAILABLE_LINE,
  sandboxNotAMemberLine,
} from "@/components/hosts/sandbox-create-model";
import {
  creditLine,
  currentBuyingOffer,
  type BuyingOffer,
} from "@/lib/buying/buying-offer";
import { ownValue } from "@/lib/own-value";

/** Keep the control-plane refusal available to the row and its diagnostics. */
export class SandboxOperationError extends Error {
  constructor(readonly failure: SandboxControlFailure) {
    super(sandboxFailureMessage(failure));
    this.name = "SandboxOperationError";
  }
}

const SHAPE_REASON_COPY: Record<string, string> = {
  "os-not-offered": "That operating system isn't offered yet.",
  "region-not-offered": "That region isn't offered for this size.",
  "cpus-out-of-range": "That vCPU count is outside what's offered.",
  "memory-out-of-range": "That memory size is outside what's offered.",
  "memory-per-cpu-out-of-range":
    "That much memory per vCPU is outside what's offered.",
  "disk-out-of-range": "That disk size is outside what's offered.",
  "provider-plan-too-small":
    "This account's sandbox plan can't run a sandbox yet.",
  "provider-withdrawn":
    "That operating system isn't offered for new sandboxes any more.",
};

function insufficientCreditCopy(
  failure: Extract<SandboxControlFailure, { kind: "refused" }>,
  offer: BuyingOffer,
): string {
  // A refusal the server words itself (a team seat waiting on payment) is
  // about the person, not the sandbox's cost.
  if (failure.message !== null && failure.message.length > 0) {
    return failure.message;
  }
  if (failure.reason === "unverified") {
    return "Traycer couldn't confirm your credit balance. Try again in a moment.";
  }
  if (failure.reason === "unsupported-subscription") {
    return "Your plan doesn't include sandboxes.";
  }
  // Create, resume and start share one gate (an hour of the new rate on top
  // of what is already awake), so the sentence names no verb.
  let pot = "Your credits";
  if (failure.creditSource === "team-allowance") pot = "Your team allowance";
  if (failure.creditSource === "team") pot = "The team's credits";
  const cover = failure.creditSource === "team-allowance" ? "doesn't" : "don't";
  const sentence = `${pot} ${cover} cover an hour of this sandbox.`;
  // An admin raises an allowance; nobody adds credit to one.
  if (offer === "words" && failure.creditSource === "team-allowance")
    return sentence;
  return creditLine(
    sentence,
    failure.shortfallMc === null
      ? null
      : `Add $${formatCreditsRequired(failure.shortfallMc)} and try again.`,
    offer,
  );
}

/** The refusals whose sentence depends on nothing but the code. */
const REFUSAL_COPY: ReadonlyMap<string, string> = new Map([
  [
    "create_principal_mismatch",
    "This sandbox can't be created for the selected owner. Choose another owner and try again.",
  ],
  [
    "pod_add_admin_only",
    "Only a team admin can add an Automations sandbox for this team.",
  ],
  [
    SANDBOX_REFUSAL_CODE_RENAME_UNAVAILABLE,
    "Couldn't rename the sandbox. Try again in a moment.",
  ],
  [
    SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
    "Sandboxes aren't available right now. Try again later.",
  ],
  [
    SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
    "This sandbox is changing state. Try again in a moment.",
  ],
  [
    SANDBOX_REFUSAL_CODE_BUSY,
    "It's in use (an agent turn or a running shell), so it stays awake.",
  ],
  [SANDBOX_REFUSAL_CODE_NOT_FOUND, "This sandbox no longer exists."],
  [SANDBOX_REFUSAL_CODE_VERB_NOT_AVAILABLE, "This action isn't available yet."],
  [SANDBOX_REFUSAL_CODE_TEAM_HOST_EXISTS, "The team already has a host."],
  // A 503 from the Auto-update write: the outcome is unknown, so the
  // sentence must not say nothing changed.
  ["update_policy_unavailable", "Couldn't confirm that change."],
]);

export function sandboxCapacityFailureMessage(
  failureCode: string | null | undefined,
): string | null {
  return failureCode === "firecracker-no-capacity" ||
    failureCode === "no_capacity"
    ? "No room for this sandbox right now."
    : null;
}

/**
 * The user-facing sentence for a control-plane failure. Every known code gets
 * this build's copy; an unknown one says the server refused, never the raw
 * code. What it says of credits is for this moment: a place that stays on
 * screen words them with {@link sandboxFailureMessageFor}.
 */
export function sandboxFailureMessage(failure: SandboxControlFailure): string {
  return (
    sandboxFailureReason(failure, currentBuyingOffer()) ??
    (failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_PROVIDER_FAILED
      ? "Couldn't complete the sandbox action."
      : "Traycer refused that request.")
  );
}

/**
 * Why a change of who pays did not go through. The server says whose account
 * was refused and why, so its sentence comes first. An answer that did not
 * confirm the change leaves it unknown.
 */
export function sandboxPayerChangeFailureMessage(
  failure: SandboxControlFailure,
): string {
  if (failure.kind === "network-error")
    return "Couldn't confirm the change. Check who pays, then try again.";
  return (
    (failure.kind === "refused" ? serverSentence(failure) : null) ??
    sandboxFailureMessage(failure)
  );
}

/** {@link sandboxFailureMessage}, or `null` where it could not say why. */
export function sandboxFailureReason(
  failure: SandboxControlFailure,
  offer: BuyingOffer,
): string | null {
  if (failure.kind === "unauthorized") {
    return "Sign in again to try that.";
  }
  if (failure.kind === "network-error") {
    return "Couldn't reach Traycer. Try again in a moment.";
  }
  switch (failure.code) {
    case SANDBOX_REFUSAL_CODE_PROVIDER_FAILED:
      return (
        sandboxWakeRefusalMessage(
          failure.failureCode,
          failure.filesStillSaving === true,
        ) ??
        sandboxCapacityFailureMessage(failure.failureCode) ??
        sandboxSuspendUnansweredMessage(failure.failureCode)
      );
    case SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT:
      return insufficientCreditCopy(failure, offer);
    case SANDBOX_REFUSAL_CODE_FROZEN:
      return creditLine(
        SANDBOX_OUT_OF_CREDITS,
        "Add credits to wake it.",
        offer,
      );
    case SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED:
      return (
        ownValue(SHAPE_REASON_COPY, failure.reason ?? "") ??
        "That size is outside what's offered."
      );
    // The server names the team and its admins; its sentence is the copy.
    case SANDBOX_REFUSAL_CODE_TEAM_PODS_FULL:
      return failure.message !== null && failure.message.length > 0
        ? failure.message
        : "Every team sandbox is full; ask an admin to add one.";
    // A code this build has no sentence for can come with the server's own.
    default:
      return REFUSAL_COPY.get(failure.code) ?? serverSentence(failure);
  }
}

function serverSentence(
  failure: Extract<SandboxControlFailure, { readonly kind: "refused" }>,
): string | null {
  return failure.message === null || failure.message.length === 0
    ? null
    : failure.message;
}

/** Where ownership is unknown, nobody can buy and there is no name. */
export interface SandboxFailureReader {
  readonly buysTeamCredits: boolean;
  readonly teamName: string | null;
  /** The team pays for the reader's own sandbox. */
  readonly paysForOwn: boolean;
  /** What this app may say about buying. */
  readonly offer: BuyingOffer;
}

/**
 * `message`, a failure's sentence, as `reader` may see it. Someone who cannot
 * buy the credits is never told to add them, and nobody is told more about
 * buying than this app may say. A refusal the server words itself (a spending
 * limit, a seat waiting on payment) names no purchase, so its sentence stays.
 */
export function sandboxFailureMessageFor(
  failure: SandboxControlFailure,
  message: string,
  reader: SandboxFailureReader,
): string {
  if (failure.kind !== "refused") return message;
  const frozen = failure.code === SANDBOX_REFUSAL_CODE_FROZEN;
  const named = reader.teamName !== null && reader.teamName.length > 0;
  if (frozen && reader.paysForOwn && named)
    return ownSandboxOutOfCreditsLine(reader.teamName);
  const overCredits =
    frozen || failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT;
  const sentence = overCredits
    ? (sandboxFailureReason(failure, reader.offer) ?? message)
    : message;
  if (reader.buysTeamCredits) return sentence;
  if (frozen) {
    return named
      ? teamSandboxOutOfCreditsLine(reader.teamName)
      : SANDBOX_OUT_OF_CREDITS;
  }
  return isTeamCreditRefusal(failure)
    ? TEAM_CREDITS_DONT_COVER_AN_HOUR
    : sentence;
}

/** The team's credits are too few, and the server adds no words of its own. */
function isTeamCreditRefusal(
  failure: Extract<SandboxControlFailure, { kind: "refused" }>,
): boolean {
  return (
    failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT &&
    failure.creditSource === "team" &&
    (failure.message === null || failure.message.length === 0) &&
    failure.reason !== "unverified" &&
    failure.reason !== "unsupported-subscription"
  );
}

/**
 * A create's failure in words. A team create the
 * server refuses as `environment_not_found` names the team the person picked
 * (`teamName`), since the server names none; `environment_unavailable` says
 * where the check failed. Everything else is {@link sandboxFailureMessage}.
 */
export function sandboxCreateFailureMessage(
  failure: SandboxControlFailure,
  teamName: string | null,
): string {
  if (failure.kind === "refused") {
    if (
      failure.code === SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND &&
      teamName !== null
    ) {
      return sandboxNotAMemberLine(teamName);
    }
    if (failure.code === SANDBOX_REFUSAL_CODE_ENVIRONMENT_UNAVAILABLE) {
      return SANDBOX_CREATE_ENVIRONMENT_UNAVAILABLE_LINE;
    }
  }
  return sandboxFailureMessage(failure);
}
