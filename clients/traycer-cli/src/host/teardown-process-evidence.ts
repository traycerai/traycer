import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { HostTeardownProcess } from "@traycer-clients/shared/host-lifecycle";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  observePublishedProcess,
  type ProbeProcessExited,
  type PublishedProcess,
} from "./published-process-exit";

export function incompleteTeardownEvidence(): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: "Could not confirm that the host stopped. Retry the command.",
    details: null,
    exitCode: 1,
  });
}

export function earlierTeardownEvidenceUnavailable(): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message:
      "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.",
    details: null,
    exitCode: 1,
  });
}

export async function exactTeardownProcess(
  published: PublishedProcess,
  probe: ProbeProcessExited,
): Promise<HostTeardownProcess | null> {
  if (isProcessStartIdentity(published.startIdentity)) {
    return { pid: published.pid, startIdentity: published.startIdentity };
  }
  if (
    (await observePublishedProcess(probe, published, () => undefined)) ===
    "gone"
  ) {
    return null;
  }
  throw incompleteTeardownEvidence();
}

export async function requireRecordedTeardownExit(
  retained: readonly HostTeardownProcess[],
  probe: ProbeProcessExited,
): Promise<void> {
  for (const process of retained) {
    if (
      (await observePublishedProcess(probe, process, () => undefined)) !==
      "gone"
    ) {
      throw incompleteTeardownEvidence();
    }
  }
}
