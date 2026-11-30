import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import {
  HostTeardownProcessEvidenceError,
  rememberHostTeardownProcesses,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import { createCliLogger } from "../logger";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  observePublishedProcess,
  type ProbeProcessExited,
  type PublishedProcess,
} from "./published-process-exit";

export const HOST_STOP_NOT_CONFIRMED_MESSAGE =
  "Could not confirm that the host stopped. Retry the command.";

export function incompleteTeardownEvidence(): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: HOST_STOP_NOT_CONFIRMED_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

const EARLIER_TEARDOWN_EVIDENCE_UNAVAILABLE =
  "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.";

export function earlierTeardownEvidenceUnavailable(): Error {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: EARLIER_TEARDOWN_EVIDENCE_UNAVAILABLE,
    details: null,
    exitCode: 1,
  });
}

export class TeardownSuccessorEvidenceError extends HostTeardownProcessEvidenceError {
  constructor(cause: HostTeardownProcessEvidenceError | null) {
    super(EARLIER_TEARDOWN_EVIDENCE_UNAVAILABLE, cause);
    this.name = "TeardownSuccessorEvidenceError";
  }
}

function refuseUnrecordedSuccessor(
  environment: Environment,
  cause: HostTeardownProcessEvidenceError | null,
): never {
  createCliLogger(environment).warn(EARLIER_TEARDOWN_EVIDENCE_UNAVAILABLE, {
    slot: environment,
    errorClass: cause?.name ?? "TeardownSuccessorIdentityUnavailable",
  });
  throw new TeardownSuccessorEvidenceError(cause);
}

/** A refused teardown may be retried after this publisher unlinks pid.json. */
export async function rememberTeardownSuccessor(
  environment: Environment,
  hostHome: string,
  published: PublishedProcess,
  verify: () => Promise<void>,
): Promise<void> {
  if (!isProcessStartIdentity(published.startIdentity)) {
    refuseUnrecordedSuccessor(environment, null);
  }
  try {
    await rememberHostTeardownProcesses(
      hostHome,
      [{ pid: published.pid, startIdentity: published.startIdentity }],
      verify,
    );
  } catch (cause) {
    if (!(cause instanceof HostTeardownProcessEvidenceError)) throw cause;
    refuseUnrecordedSuccessor(environment, cause);
  }
}

export async function exactTeardownProcess(
  published: PublishedProcess,
  probe: ProbeProcessExited,
  unconfirmed: () => Error,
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
  throw unconfirmed();
}

export async function requireRecordedTeardownExit(
  retained: readonly HostTeardownProcess[],
  probe: ProbeProcessExited,
  unconfirmed: () => Error,
): Promise<void> {
  for (const process of retained) {
    if (
      (await observePublishedProcess(probe, process, () => undefined)) !==
      "gone"
    ) {
      throw unconfirmed();
    }
  }
}
