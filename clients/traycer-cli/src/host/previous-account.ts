import { setTimeout as sleep } from "node:timers/promises";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  PREVIOUS_ACCOUNT_STILL_HERE as STILL_HERE,
  previousAccountCounts,
  previousAccountSummary,
  settingsInAgentsWords,
  signInsCountWords,
  type PreviousAccountCounts,
} from "@traycer-clients/shared/host-client/previous-account-words";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { retryWhileHostNotYet } from "../doctor/host-not-yet";
import {
  callHostRpcWithDispatch,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "../internal/host-rpc";
import { CliError, CLI_ERROR_CODES } from "../runner/errors";
import { defaultSupervisorRelaunchWaitDeps } from "./service-supervisor-relaunch";

/**
 * The command line's words and calls for a computer that still holds the
 * previous account's settings. The command's name, the doctor's issue code
 * and the output's layout are not settled yet, so each lives here once.
 */
export const REMOVE_PREVIOUS_SUBCOMMAND = "remove-previous";
const REMOVE_PREVIOUS_COMMAND = `traycer host ${REMOVE_PREVIOUS_SUBCOMMAND}`;

type PreviousAccountHold =
  | { readonly kind: "held"; readonly counts: PreviousAccountCounts }
  | { readonly kind: "not_held" }
  | { readonly kind: "unsupported"; readonly error: HostRpcError };

type DiagnosticHold =
  | PreviousAccountHold
  | { readonly kind: "unavailable" }
  | { readonly kind: "restarting"; readonly message: string };

export async function readPreviousAccountHold(): Promise<DiagnosticHold> {
  try {
    return await retryWhileHostNotYet(async (): Promise<DiagnosticHold> => {
      try {
        return await requestPreviousAccountHold(null);
      } catch (error) {
        if (isRestartRefusal(error)) throw error;
        return { kind: "unavailable" };
      }
    });
  } catch (error) {
    return error instanceof HostRpcError && isRestartRefusal(error)
      ? { kind: "restarting", message: error.message }
      : { kind: "unavailable" };
  }
}

type RemovalTarget =
  | PreviousAccountHold
  | { readonly kind: "cleared" }
  | { readonly kind: "timed_out" };

export async function readPreviousAccountRemovalTarget(): Promise<RemovalTarget> {
  const first = await toAgentCliError(
    requestPreviousAccountHold(null).catch((err: unknown) => {
      if (isRestartRefusal(err)) return null;
      throw err;
    }),
  );
  if (first !== null) return first;

  const answer = await waitForPreviousAccountHost();
  if (answer === null) return { kind: "timed_out" };
  return answer.kind === "not_held" ? { kind: "cleared" } : answer;
}

async function requestPreviousAccountHold(
  signal: AbortSignal | null,
): Promise<PreviousAccountHold> {
  try {
    const answer = await callHostRpcWithDispatch(
      "host.previousAccount.read",
      {},
      {
        ...PLAIN_DISPATCH,
        failFast: true,
        signal,
      },
    );
    return answer.held
      ? {
          kind: "held",
          counts: previousAccountCounts(
            answer,
            (id) => PROVIDER_DISPLAY_NAMES[id],
          ),
        }
      : { kind: "not_held" };
  } catch (err) {
    if (err instanceof HostRpcError && err.code === "E_HOST_UNSUPPORTED")
      return { kind: "unsupported", error: err };
    throw err;
  }
}

function isRestartRefusal(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    hostRefusalOf(error)?.code === HOST_RESTARTING_FATAL_CODE
  );
}

/** A removal acknowledgement precedes the purge and the host's restart. */
export async function waitForPreviousAccountPurge(): Promise<boolean> {
  const answer = await waitForPreviousAccountHost();
  return answer?.kind === "not_held";
}

async function waitForPreviousAccountHost(): Promise<PreviousAccountHold | null> {
  const { waitMs, pollIntervalMs } = defaultSupervisorRelaunchWaitDeps;
  const deadline = new AbortController();
  try {
    return await toAgentCliError(
      Promise.race([
        readUntilHostAnswers(deadline.signal, pollIntervalMs),
        sleep(waitMs, null, { signal: deadline.signal }),
      ]),
    );
  } finally {
    deadline.abort();
  }
}

async function readUntilHostAnswers(
  signal: AbortSignal,
  pollIntervalMs: number,
): Promise<PreviousAccountHold | null> {
  while (!signal.aborted) {
    try {
      return await requestPreviousAccountHold(signal);
    } catch (error) {
      if (
        !isRestartRefusal(error) &&
        !(
          error instanceof HostTransportFailureError &&
          hostRefusalOf(error) === null
        ) &&
        !(
          error instanceof CliError &&
          error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING
        )
      ) {
        throw error;
      }
    }
    if (!signal.aborted) await sleep(pollIntervalMs, undefined, { signal });
  }
  return null;
}

/** `host ensure`'s failure on a held computer. */
export function previousAccountEnsureLines(): string {
  return [`✗ ${STILL_HERE}.`, `  Remove them: ${REMOVE_PREVIOUS_COMMAND}`].join(
    "\n",
  );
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
