import { HOST_START_STAMP_WRITER_FLOOR } from "@traycer-clients/shared/host-update";
import { isHostVersionBelow } from "@traycer/protocol/host/minimum-host-version";
import { updateShutdownDeferred } from "../service/platforms/required-cooperative-stop";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type { Environment } from "../runner/environment";
import { reportBoundedWait } from "../runner/bounded-wait-progress";
import { serviceLabelFor } from "../service/label";
import { findLaunchdHostProcess } from "../service/platforms/macos";
import { hostHomeDir, hostInstallDir } from "../store/paths";
import { assertHostNotBusy } from "./busy-check";
import {
  refuseForegroundHostRun,
  type ForegroundRunRefusingVerb,
} from "./foreground-host-run";
import type { HostStartOrigin } from "./lifecycle-origin";
import {
  hostHolderProcessGone,
  hostHolderRecordPathIn,
  readHostHolderEvidenceAt,
} from "./holder-record";
import {
  publishedHostProcessGoneAsync,
  readHostPidMetadataEvidence,
} from "./pid-metadata";

/** How long one host process may take to publish its endpoint. */
const STARTING_HOST_LIMIT_MS = 5 * 60_000;
const STARTING_HOST_POLL_MS = 1_000;

/** A host process exists but has published no endpoint yet. */
class HostStillStartingError extends Error {
  constructor(readonly process: string) {
    super("The host is still starting.");
    this.name = "HostStillStartingError";
  }
}

/**
 * Decides, under the update lock, whether the app may replace the host's files
 * on a Mac. Supervisors from 1.3.0 start a host only under that lock, so none
 * can appear behind the answer.
 */
export interface MacSwapAdmission {
  /**
   * Stop the identified idle host, or request a start when none runs.
   * Leave an idle host without a start identity on 1.1.8 or older running. It
   * can't be stopped safely and doesn't count terminals as work, so it runs on
   * until the computer restarts. Throws `E_HOST_BUSY` for a host that works or
   * doesn't answer.
   */
  readonly admit: () => Promise<
    RestartTargetHost | "leave-running" | "start-installed"
  >;
  /**
   * Runs `attempt` again once a host that `admit` found starting has
   * published, ended or used up its time. The locks of `attempt` are released
   * during the wait.
   */
  readonly retryWhileStarting: <T>(attempt: () => Promise<T>) => Promise<T>;
}

/**
 * `null` for every install but the app's own on a Mac. A typed one changes
 * only the files, and a forced one leaves the host to the app's restart.
 */
export function macSwapAdmissionFor(
  command: ForegroundRunRefusingVerb,
  environment: Environment,
  install: {
    readonly changesOnlyFiles: boolean;
    readonly force: boolean;
    readonly origin: HostStartOrigin;
  },
): MacSwapAdmission | null {
  return process.platform === "darwin" &&
    install.changesOnlyFiles &&
    !install.force &&
    install.origin === "desktop"
    ? createMacSwapAdmission(command, environment)
    : null;
}

/** Runs `attempt`, and again after each wait for a starting host. */
export function retryWhileHostStarts<T>(
  admission: MacSwapAdmission | null,
  attempt: () => Promise<T>,
): Promise<T> {
  return admission === null ? attempt() : admission.retryWhileStarting(attempt);
}

function createMacSwapAdmission(
  command: ForegroundRunRefusingVerb,
  environment: Environment,
): MacSwapAdmission {
  const deadlines = new Map<string, number>();

  const admit = async (): Promise<
    RestartTargetHost | "leave-running" | "start-installed"
  > => {
    await refuseForegroundHostRun(command, environment, "desktop");
    const published = await readHostPidMetadataEvidence(environment);
    if (
      published.kind === "read" &&
      !(await publishedHostProcessGoneAsync(published.metadata))
    ) {
      await assertHostNotBusy(environment);
      const { pid, processStartIdentity: startIdentity } = published.metadata;
      if (startIdentity !== null) return { pid, startIdentity };
      if (
        isHostVersionBelow(
          published.metadata.version,
          HOST_START_STAMP_WRITER_FLOOR,
        )
      )
        return "leave-running";
      throw updateShutdownDeferred();
    }
    // A record that can't be read may be a working host's.
    if (published.kind === "unreadable") await assertHostNotBusy(environment);
    const starting = await findUnpublishedHost(environment);
    if (starting === null) return "start-installed";
    const deadline = deadlines.get(starting);
    if (deadline !== undefined && performance.now() >= deadline)
      return "start-installed";
    throw new HostStillStartingError(starting);
  };

  const waitFor = async (starting: string): Promise<void> => {
    const deadline =
      deadlines.get(starting) ?? performance.now() + STARTING_HOST_LIMIT_MS;
    deadlines.set(starting, deadline);
    reportBoundedWait("waiting for the host to finish starting");
    while (performance.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, STARTING_HOST_POLL_MS);
      });
      const published = await readHostPidMetadataEvidence(environment);
      if (
        (published.kind === "read" &&
          !(await publishedHostProcessGoneAsync(published.metadata))) ||
        (await findUnpublishedHost(environment)) !== starting
      ) {
        return;
      }
    }
  };

  return {
    admit,
    retryWhileStarting: async (attempt) => {
      for (;;) {
        try {
          return await attempt();
        } catch (error) {
          if (!(error instanceof HostStillStartingError)) throw error;
          await waitFor(error.process);
        }
      }
    },
  };
}

/** Names the process, or `unknown` when this computer's processes can't be read. */
async function findUnpublishedHost(
  environment: Environment,
): Promise<string | null> {
  const held = await readHostHolderEvidenceAt(
    hostHolderRecordPathIn(hostHomeDir(environment)),
    environment,
  );
  // Without a start identity the pid may long be another program's.
  if (
    held.kind === "read" &&
    held.holder.processStartIdentity !== null &&
    !hostHolderProcessGone(held.holder)
  ) {
    return String(held.holder.pid);
  }
  const child = await findLaunchdHostProcess(
    serviceLabelFor(environment),
    hostInstallDir(environment),
  );
  return child === null ? null : String(child);
}
