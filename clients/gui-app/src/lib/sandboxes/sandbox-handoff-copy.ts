import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_HANDOFF_ERROR_CODES,
  type SandboxHandoffFailureCode,
  type SandboxHandoffKind,
  type SandboxHandoffPhase,
  type SandboxHandoffQuote,
} from "@traycer/protocol/host/sandbox-handoff";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { awakeHourlyRate, hourlyRate } from "@/lib/sandboxes/sandbox-strings";

/**
 * The two sides of a Give or Return in the person's words: who moves the
 * sandbox away (`from`) and who receives it (`to`). On a Give `from` is the
 * person and `to` is a team; on a Return it is the other way round.
 */
export interface SandboxHandoffParties {
  readonly kind: SandboxHandoffKind;
  readonly sandboxName: string;
  readonly from: string;
  readonly to: string;
}

/** Where a handoff stands, as the dialog and the row show it. */
export type SandboxHandoffStage =
  | "awaiting-approval"
  | "moving"
  | "done"
  | "rolled-back"
  | "held";

const MOVING_PHASES: ReadonlySet<SandboxHandoffPhase> = new Set([
  "accepted",
  "source-held",
  "source-stopped",
  "source-revoked",
  "source-settled",
  "destination-reserved",
  "destination-ready",
  "published",
]);

export function sandboxHandoffStage(
  phase: SandboxHandoffPhase,
): SandboxHandoffStage {
  if (phase === "planned") return "awaiting-approval";
  if (phase === "completed") return "done";
  if (phase === "fenced") return "held";
  if (phase === "rolling-back" || phase === "rolled-back") return "rolled-back";
  return MOVING_PHASES.has(phase) ? "moving" : "held";
}

/** A stage the server does not move on from by itself. */
export function sandboxHandoffSettled(stage: SandboxHandoffStage): boolean {
  return stage === "done" || stage === "rolled-back";
}

export function sandboxHandoffTitle(parties: SandboxHandoffParties): string {
  return parties.kind === "give"
    ? `Give ${parties.sandboxName} to a team`
    : `Return ${parties.sandboxName} to ${parties.to}`;
}

export function sandboxHandoffActionLabel(kind: SandboxHandoffKind): string {
  return kind === "give" ? "Give to a team…" : "Return…";
}

export function sandboxHandoffConfirmLabel(
  parties: SandboxHandoffParties,
): string {
  return parties.kind === "give"
    ? `Give to ${parties.to}`
    : `Return to ${parties.to}`;
}

/** A Return that gives the giver back their own private copy. */
export function sandboxHandoffReopenLine(
  parties: SandboxHandoffParties,
): string {
  return `${parties.sandboxName} goes back to ${parties.to}, who gets their own private copy back. Nothing from ${parties.from}'s workspace goes with it.`;
}

/**
 * What moving does, before any price: one sandbox, a clean private workspace
 * for the receiver, a private copy for the side it leaves.
 */
export function sandboxHandoffWhatHappens(
  parties: SandboxHandoffParties,
  retentionDays: number,
): readonly string[] {
  const lines = [
    `${parties.sandboxName} moves to ${parties.to}, starting from a clean private workspace. No files, settings, sign-ins or chats go with it.`,
    `The current workspace stays as a private copy for ${retentionDays} days, seen only by ${parties.from}.`,
  ];
  return parties.kind === "give"
    ? [...lines, "A Return link takes it back later."]
    : lines;
}

/** Each payer's own charge, said separately: the receiver's new use and the kept copy. */
export function sandboxHandoffQuoteLines(
  parties: SandboxHandoffParties,
  quote: SandboxHandoffQuote,
): readonly string[] {
  const grows =
    quote.destinationCeilingAwakeMcPerHour >
    quote.destinationStartAwakeMcPerHour
      ? {
          startAwakeMc: quote.destinationStartAwakeMcPerHour,
          ceilingAwakeMc: quote.destinationCeilingAwakeMcPerHour,
        }
      : null;
  return [
    `New use, paid by ${parties.to}: ${awakeHourlyRate(quote.destinationStartAwakeMcPerHour, grows)} while awake.`,
    `Private copy left behind, paid by ${parties.from}: ${hourlyRate(quote.sourceRetainedMcPerHour)} for ${quote.retentionDays} days.`,
  ];
}

export function sandboxHandoffStageLine(
  parties: SandboxHandoffParties,
  stage: SandboxHandoffStage,
): string {
  switch (stage) {
    case "awaiting-approval":
      return parties.kind === "give"
        ? `Waiting for a team admin or editor of ${parties.to} to accept.`
        : `Waiting for ${parties.to} to accept.`;
    case "moving":
      return `Moving ${parties.sandboxName} to ${parties.to}…`;
    case "done":
      return `${parties.sandboxName} now belongs to ${parties.to}.`;
    case "rolled-back":
      return `${parties.sandboxName} didn't move and is back as it was.`;
    case "held":
      return `${parties.sandboxName} is paused while the move is checked. Nothing is lost, and it finishes or goes back by itself.`;
  }
}

const FAILURE_COPY: Readonly<Record<SandboxHandoffFailureCode, string>> = {
  expired: "The offer expired before it was accepted. Start again.",
  "consent-refused": "An approval was refused.",
  "seat-changed": "Someone's role in the team changed. Start again.",
  "payer-refused": "The payer's approval no longer holds. Start again.",
  "insufficient-credit":
    "The receiver doesn't have enough credits for an hour of use.",
  "source-busy": "The sandbox is busy. Try again when its work has finished.",
  "source-conflict":
    "The sandbox changed while the move was starting. Start again.",
  "source-gone": "The sandbox no longer exists.",
  "stop-failed": "The sandbox couldn't be stopped, so it didn't move.",
  "revocation-uncertain":
    "Access to the sandbox couldn't be confirmed as ended, so it didn't move.",
  "destination-refused": "The receiving side refused the new workspace.",
  "destination-failed": "The new workspace didn't start.",
  "stale-revision": "The sandbox moved in the meantime. Start again.",
  cancelled: "The move was cancelled.",
};

export function sandboxHandoffFailureLine(
  code: SandboxHandoffFailureCode,
): string {
  return FAILURE_COPY[code];
}

/** Reasons a person who lacks the destination's seat gives, which the dialog turns into waiting. */
const SEAT_REASONS: ReadonlySet<string> = new Set([
  "seat-required",
  "not-authorized",
  "not-original-owner",
]);

/** The other party has to accept: this person can't accept for the receiving side. */
export function sandboxHandoffNeedsOtherParty(
  failure: SandboxControlFailure,
): boolean {
  return (
    failure.kind === "refused" &&
    failure.code === SANDBOX_HANDOFF_ERROR_CODES.refused &&
    SEAT_REASONS.has(failure.reason ?? "")
  );
}

const REFUSAL_REASON_COPY: ReadonlyMap<string, string> = new Map([
  ["not-owner", "Only the sandbox's owner can give it."],
  ["not-team", "Only a team admin or editor can return it."],
  ["same-environment", "The sandbox already belongs there."],
  [
    "nothing-to-return",
    "This sandbox wasn't given by anyone, so there is nothing to return.",
  ],
  ["not-active", "This copy isn't the one in use, so it can't move."],
  ["automation", "Automations sandboxes can't be given or returned."],
  ["destination-mismatch", "That's not where this move is going."],
  ["binding-expired", "The offer expired. Start again."],
  ["seat-changed", "Someone's role in the team changed. Start again."],
  ["payer-changed", "The payer changed. Start again."],
  ["mismatch", "The offer changed. Start again."],
]);

/** A refused step in words: the server's reason when known, the shared copy otherwise. */
export function sandboxHandoffRefusalLine(
  failure: SandboxControlFailure,
): string {
  if (failure.kind === "refused") {
    if (failure.code === SANDBOX_HANDOFF_ERROR_CODES.unavailable) {
      return failure.status === 503
        ? "Couldn't check approvals right now. Try again in a moment."
        : "Giving and returning sandboxes isn't available yet.";
    }
    if (failure.code === SANDBOX_HANDOFF_ERROR_CODES.notFound) {
      return "That move has ended, or it isn't yours to accept.";
    }
    if (failure.code === SANDBOX_HANDOFF_ERROR_CODES.conflict) {
      return "The move is finishing a step. Try again in a moment.";
    }
    if (
      failure.code === SANDBOX_HANDOFF_ERROR_CODES.staleRevision ||
      failure.code === SANDBOX_HANDOFF_ERROR_CODES.bindingMismatch
    ) {
      return "The sandbox changed in the meantime. Start again.";
    }
    if (failure.code === SANDBOX_HANDOFF_ERROR_CODES.busy) {
      return "The sandbox is busy. Try again when its work has finished.";
    }
    const reason = REFUSAL_REASON_COPY.get(failure.reason ?? "");
    if (failure.code === SANDBOX_HANDOFF_ERROR_CODES.refused) {
      return reason ?? "Traycer refused that move.";
    }
  }
  return sandboxFailureMessage(failure);
}

/** The receiving side has accepted; the side it leaves starts the move. */
export function sandboxHandoffAcceptedLine(
  parties: SandboxHandoffParties,
): string {
  return `Accepted. The move starts when ${parties.from} confirms it.`;
}

/**
 * Whether this server serves moves: it sends a row's `handoff` only while its
 * admissions are on, and an older server never does.
 */
export function sandboxHandoffsServed(
  rows: readonly SandboxSummary[] | null,
): boolean {
  return rows !== null && rows.some((row) => row.handoff !== undefined);
}

export const SANDBOX_HANDOFF_PENDING_LABEL = "Move under way";

/** The giver's kept copy, on its own row: private, and kept until a date. */
export function sandboxHandoffKeptLine(until: string): string {
  return `Your private copy, kept until ${until}`;
}

export const SANDBOX_HANDOFF_COPY_CODE = "Copy approval code";
export const SANDBOX_HANDOFF_CODE_COPIED = "Approval code copied";

/** What the person sends the other party, who pastes it under Accept a move. */
export function sandboxHandoffShareLine(
  parties: SandboxHandoffParties,
): string {
  return parties.kind === "give"
    ? `Send this code to a team admin or editor of ${parties.to}. They paste it under Settings › Sandboxes › Accept a move.`
    : `Send this code to ${parties.to}. They paste it under Settings › Sandboxes › Accept a move.`;
}
