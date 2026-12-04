import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import type { HostPreviousAccountReadResponse } from "@traycer/protocol/host/previous-account";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  PREVIOUS_ACCOUNT_STILL_HERE,
  previousAccountWords,
  type PreviousAccountHeld,
} from "@traycer-clients/shared/host-client/previous-account-words";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { retryWhileHostNotYet } from "../doctor/host-not-yet";
import { callHostRpcWithDispatch, PLAIN_DISPATCH } from "../internal/host-rpc";

export const REMOVE_PREVIOUS_SUBCOMMAND = "remove-previous";
export const REMOVE_PREVIOUS_COMMAND = `traycer host ${REMOVE_PREVIOUS_SUBCOMMAND}`;
export { PREVIOUS_ACCOUNT_STILL_HERE };

async function requestPreviousAccount(signal: AbortSignal | null) {
  return callHostRpcWithDispatch(
    "host.previousAccount.read",
    {},
    {
      ...PLAIN_DISPATCH,
      failFast: true,
      signal,
    },
  );
}

export function readPreviousAccount(): Promise<HostPreviousAccountReadResponse | null> {
  return requestPreviousAccount(null).catch(() => null);
}

export function isPreviousAccountClearing(error: unknown): boolean {
  if (!(error instanceof HostRpcError)) return false;
  const refusal = hostRefusalOf(error);
  return (
    refusal?.code === HOST_RESTARTING_FATAL_CODE &&
    refusal.restartIntent === undefined &&
    refusal.doorReason !== "local_record_stalled"
  );
}

export async function waitForPreviousAccountPurge(): Promise<boolean> {
  const signal = AbortSignal.timeout(5_000);
  try {
    const answer = await retryWhileHostNotYet(() =>
      requestPreviousAccount(signal),
    );
    return !answer.held;
  } catch {
    return false;
  }
}

export function previousAccountDoctorMessage(
  held: PreviousAccountHeld,
): string {
  const words = previousAccountWords(held, (id) => PROVIDER_DISPLAY_NAMES[id]);
  return `${PREVIOUS_ACCOUNT_STILL_HERE}: ${words.summary}.`;
}

export function previousAccountRemoveLines(held: PreviousAccountHeld): string {
  const words = previousAccountWords(held, (id) => PROVIDER_DISPLAY_NAMES[id]);
  return [
    `Removes: ${words.settings}; ${words.signIns}; changes made only on this computer by the previous account.`,
    "Keeps: your projects and their files.",
  ].join("\n");
}
