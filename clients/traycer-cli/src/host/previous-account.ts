import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  PREVIOUS_ACCOUNT_STILL_HERE as STILL_HERE,
  previousAccountCounts,
  previousAccountSummary,
  settingsInAgentsWords,
  signInsCountWords,
  type PreviousAccountCounts,
} from "@traycer-clients/shared/host-client/previous-account-words";
import { config } from "../config";
import { callHostRpcWithDispatch, PLAIN_DISPATCH } from "../internal/host-rpc";
import { createCliLogger, errorFromUnknown } from "../logger";

/**
 * The command line's words and calls for a computer that still holds the
 * previous account's settings. The command's name, the doctor's issue code
 * and the output's layout are not settled yet, so each lives here once.
 */
export const REMOVE_PREVIOUS_SUBCOMMAND = "remove-previous";
const REMOVE_PREVIOUS_COMMAND = `traycer host ${REMOVE_PREVIOUS_SUBCOMMAND}`;

/**
 * The hold the running host reports, as counts, or `null` when it holds
 * nothing or cannot say: a host too old for the method, one that is not
 * running, or any failure to ask. Never fails the command that asks.
 */
export async function readPreviousAccountHold(): Promise<PreviousAccountCounts | null> {
  try {
    const answer = await callHostRpcWithDispatch(
      "host.previousAccount.read",
      {},
      { ...PLAIN_DISPATCH, failFast: true },
    );
    return answer.held
      ? previousAccountCounts(answer, (id) => PROVIDER_DISPLAY_NAMES[id])
      : null;
  } catch (err) {
    createCliLogger(config.environment).info(
      "Previous account settings could not be read",
      {
        environment: config.environment,
        errorName: errorFromUnknown(err).name,
      },
    );
    return null;
  }
}

/** `host ensure`'s failure on a held computer. */
export function previousAccountEnsureLines(): string {
  return [
    `✗ ${STILL_HERE}.`,
    `  Remove them: ${REMOVE_PREVIOUS_COMMAND}`,
  ].join("\n");
}

/** The doctor issue for a held computer. */
export function previousAccountDoctorIssue(counts: PreviousAccountCounts): {
  readonly title: string;
  readonly message: string;
  readonly terminalCommand: string;
} {
  return {
    title: STILL_HERE,
    message: `${STILL_HERE}: ${previousAccountSummary(counts)}.`,
    terminalCommand: REMOVE_PREVIOUS_COMMAND,
  };
}

/** The doctor's lines for the held computer's issue, as board a4 lays them out. */
export function previousAccountDoctorLines(issue: {
  readonly code: string;
  readonly message: string;
  readonly terminalCommand: string | null;
}): readonly string[] {
  return issue.terminalCommand === null
    ? [`✗ ${issue.code} ${issue.message}`]
    : [`✗ ${issue.code} ${issue.message}`, `  Fix: ${issue.terminalCommand}`];
}

export type RemovePreviousOutcome =
  | "removed"
  | "failed"
  | "declined"
  | "not_held";

/**
 * What `remove-previous` says after the question. Board a4 ends at the
 * question, so these lines are proposed to the owner and not yet approved.
 */
export function removePreviousOutcomeLine(
  outcome: RemovePreviousOutcome,
): string {
  switch (outcome) {
    case "removed":
      return "✓ Removed.";
    case "failed":
      return `✗ Couldn't remove them. Try again: ${REMOVE_PREVIOUS_COMMAND}`;
    case "declined":
      return "Nothing was removed.";
    case "not_held":
      return "Nothing to remove.";
  }
}

/** What `remove-previous` says before it asks. */
export function previousAccountRemoveLines(
  counts: PreviousAccountCounts,
): string {
  return [
    `Removes: ${settingsInAgentsWords(counts)}; ${signInsCountWords(counts.signIns)}; changes made only on this computer by the previous account.`,
    "Keeps: your projects and their files; settings Traycer didn't add.",
  ].join("\n");
}

export const REMOVE_PREVIOUS_QUESTION = "Remove? [y/N] ";
