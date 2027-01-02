import {
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxCapacityWait,
  sandboxImageVerificationMessage,
  sandboxImageVerificationStoppedMessage,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSessionNotice } from "@/components/hosts/sandbox-card-model";
import { creditLine, type BuyingOffer } from "@/lib/buying/buying-offer";
import { countWord } from "@/lib/count-word";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import {
  sandboxCreateFailureReason,
  sandboxGiveAnotherLabel,
  sandboxPayerChangeDue,
  sandboxPublicState,
  sandboxRemovalDay,
  sandboxStateMoving,
  type SandboxPageConfiguration,
  type SandboxRowMenuEntry,
  type SandboxRowMenuGroup,
  type SandboxRowMenuItem,
  type SandboxRowOutcome,
  type SandboxRowStatusInput,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  TEAM_NO_LONGER_PAYS,
  ownSandboxOutOfCreditsLine,
  sentenceCase,
  teamPossessive,
} from "@/lib/sandboxes/sandbox-strings";

/**
 * What a row that needs the person says when it folds out, or `null` for a
 * row that needs nothing. It looks for a problem in the order
 * `sandboxRowStatus` does, so the row and its fold-out name the same one.
 * `offer` is what may be said of buying to this person.
 */
export function sandboxRowNeed(
  input: SandboxRowStatusInput,
  offer: BuyingOffer,
): string | null {
  const { summary, outcome } = input;
  if (outcome?.kind === "failed") {
    return outcome.reason ?? unfinishedSentence(outcome.verb, summary.state);
  }
  if (sandboxCapacityWait(summary) !== null) {
    const verb = summary.state === "starting" ? "starts" : "resumes";
    return `No machine of this size is free right now. It ${verb} by itself when one is.`;
  }
  if (sandboxPayerChangeDue(summary, input.payerLost))
    return payerLostSentence(summary, input.now);
  if (sandboxPublicState(summary) === "frozen")
    return creditLine(frozenSentence(input), null, offer);
  if (summary.updating || sandboxStateMoving(summary.state)) return null;
  if (summary.state === "failed") {
    return (
      sandboxImageVerificationMessage(summary.failureCode) ??
      sandboxCreateFailureReason(summary.failureCode) ??
      "This sandbox did not start."
    );
  }
  return summary.state === "awake"
    ? awakeSentence(input)
    : restingSentence(summary, input.now);
}

function unfinishedSentence(
  verb: Extract<SandboxRowOutcome, { kind: "failed" }>["verb"],
  state: HostSandboxState,
): string {
  const still =
    verb === "destroy" ? "here" : hostSandboxStateWord(state).toLowerCase();
  return `${sentenceCase(verb)} did not finish, so this sandbox is still ${still}.`;
}

function payerLostSentence(summary: SandboxSummary, now: number): string {
  return summary.frozenAt === null
    ? TEAM_NO_LONGER_PAYS
    : `${TEAM_NO_LONGER_PAYS} It is removed ${sandboxRemovalDay(frozenDestroyAt(summary.frozenAt), now)} if it stays that way.`;
}

function frozenSentence(input: SandboxRowStatusInput): string {
  const { summary, now } = input;
  const [lead, subject] = frozenLead(input);
  return summary.frozenAt === null
    ? lead
    : `${lead} ${subject} is removed ${sandboxRemovalDay(frozenDestroyAt(summary.frozenAt), now)} if it stays that way.`;
}

function frozenLead(
  input: SandboxRowStatusInput,
): readonly [lead: string, subject: string] {
  const { credits, summary } = input;
  if (credits?.kind === "team" && credits.paysForOwn)
    return [ownSandboxOutOfCreditsLine(credits.teamName), "It"];
  const cause = `${creditsOf(credits)} ran out`;
  // It can still be awake, or on its way to rest.
  return summary.state === "suspended"
    ? [`${cause}, so this sandbox is suspended.`, "It"]
    : [`${cause}.`, "This sandbox"];
}

function creditsOf(credits: SandboxPageConfiguration | null): string {
  if (credits === null) return "The credits";
  return credits.kind === "team"
    ? `${teamPossessive(credits.teamName)} credits`
    : "Your credits";
}

function awakeSentence(input: SandboxRowStatusInput): string | null {
  if (input.unreachable && input.summary.kind !== "automation") {
    return "This sandbox is running, but Traycer can't connect to it.";
  }
  if (input.setupFailed === null) return null;
  const { applied, total } = input.setupFailed;
  const missing = total - applied;
  // A person's own sandbox has their settings, whoever pays for it.
  const whose =
    input.credits?.kind === "team" && !input.summary.payerTeamId
      ? "the team's"
      : "your";
  // A host that reports no settings gives no count.
  const some = missing === 0 ? "Some" : countWord(missing);
  return `${some} of ${whose} settings did not reach this sandbox. It is awake, and work on it may be missing ${missing === 1 ? "it" : "them"}.`;
}

function restingSentence(summary: SandboxSummary, now: number): string | null {
  if (
    summary.destroyAt !== null &&
    sandboxGiveAnotherLabel(summary, now) !== null
  ) {
    return `This sandbox and the files on it are removed ${sandboxRemovalDay(summary.destroyAt, now)}.`;
  }
  return (
    (summary.state === "stopped"
      ? sandboxImageVerificationStoppedMessage(summary.failureCode)
      : null) ?? sandboxSessionNotice(summary, summary.state, now, false)
  );
}

/** What puts right a row that needs the person. */
const FIXES: ReadonlySet<SandboxRowMenuItem> = new Set([
  "add-credits",
  "cancel-wait",
  "change-payer",
  "give-another",
  "repair-setup",
  "resume",
  "retry",
  "retry-applying",
  "retry-failed",
  "start",
  "stop",
]);

/**
 * The menu's first item, where that is the fix. It is not where the viewer has
 * none, such as on an older host that cannot apply settings again.
 */
export function sandboxRowFix(
  groups: readonly SandboxRowMenuGroup[],
): SandboxRowMenuEntry | null {
  const first = groups.at(0)?.at(0);
  return first !== undefined && FIXES.has(first.item) ? first : null;
}
