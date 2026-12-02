import { realpathSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { resolve } from "node:path";
import {
  publishedHostProcessGone,
  readHostPidMetadataEvidence,
} from "../host/pid-metadata";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import type { ServiceController, StopServiceOptions } from "./index";
import type { ServiceLabel } from "./label";
import { forceStopHostProcessReporting } from "./platforms/desktop-agent-shutdown";

/** The two homes the proof compares, injectable for tests. */
export interface HomeProbe {
  readonly platform: NodeJS.Platform;
  /** The home this CLI acts for: HOME, or USERPROFILE on Windows. */
  readonly processHome: () => string;
  /** The account record's home; throws when the OS has no record. */
  readonly accountHome: () => string;
  readonly realpath: (path: string) => string;
}

export const OS_HOME_PROBE: HomeProbe = {
  platform: platform(),
  processHome: homedir,
  accountHome: () => userInfo().homedir,
  realpath: realpathSync,
};

/**
 * Whether the OS service manager runs the host of the home this CLI acts for.
 *
 * A service label names one service per environment (`serviceLabelFor`), not
 * one per home, and every manager starts the host with the account's own
 * home: systemd --user and launchd from the account record, Task Scheduler
 * from the account profile. The CLI's host home comes from `homedir()`, which
 * reads HOME / USERPROFILE first. So a CLI run with that variable pointed
 * elsewhere - a second home of the same environment - shares the label of a
 * service that runs a different home, and acting on the label acts on that
 * home's host.
 *
 * An account with no record (`userInfo()` throws) has no user service manager
 * either, so no label can reach another home's host from it: that is this
 * home.
 */
export function serviceManagerRunsThisHome(probe: HomeProbe): boolean {
  let accountHome: string;
  try {
    accountHome = probe.accountHome();
  } catch {
    return true;
  }
  const processHome = canonical(probe, probe.processHome());
  const account = canonical(probe, accountHome);
  return probe.platform === "win32"
    ? processHome.toLowerCase() === account.toLowerCase()
    : processHome === account;
}

function canonical(probe: HomeProbe, path: string): string {
  try {
    return probe.realpath(path);
  } catch {
    return resolve(path);
  }
}

/**
 * What a home the service does not run is told by every route that would
 * register, replace, start or restart that service. One sentence for all of
 * them, so changing it is changing this constant.
 */
export const SERVICE_RUNS_ANOTHER_HOME =
  "the Traycer host service on this computer runs another home.";

function runsAnotherHome(verb: string, label: ServiceLabel): CliError {
  return cliError({
    code: CLI_ERROR_CODES.SERVICE_RUNS_ANOTHER_HOME,
    message: `${verb}: ${SERVICE_RUNS_ANOTHER_HOME}`,
    details: { label: label.id },
    exitCode: 1,
  });
}

/**
 * Outermost: the routes that write, remove, replace or launch through the
 * service, refused (or, for a removal, skipped) for a home the service does
 * not run before anything is written - no invocation record, no stop intent,
 * no registration.
 *
 * A launch (`start`, `restart`, the restart halves) would start or restart the
 * other home's host, and stopping this home's host for a restart that cannot
 * relaunch it would leave it down; so they are refused with the same sentence
 * as a registration. `retireCompetingRegistration` keeps
 * its never-throws contract and answers `not-applicable`: from this home there
 * is no registration of its own to repair.
 */
export function withHomeBoundRegistration(
  controller: ServiceController,
  runsThisHome: () => boolean,
): ServiceController {
  return {
    ...controller,
    install: async (options) => {
      if (!runsThisHome())
        throw runsAnotherHome("service install", options.label);
      return controller.install(options);
    },
    takeoverDesktopRegistration: async (label) => {
      if (!runsThisHome()) {
        throw runsAnotherHome("service install --takeover", label);
      }
      return controller.takeoverDesktopRegistration(label);
    },
    // Nothing to remove: the registration under the label is the other
    // home's. Skipped here, before the stop intent and the record
    // transaction, so a removal that touches nothing writes nothing either.
    uninstall: async (options) => {
      if (runsThisHome()) return controller.uninstall(options);
    },
    retireCompetingRegistration: async (label) => {
      if (!runsThisHome()) return { kind: "not-applicable" };
      return controller.retireCompetingRegistration(label);
    },
    start: async (label) => {
      if (!runsThisHome()) throw runsAnotherHome("service start", label);
      return controller.start(label);
    },
    restart: async (label) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.restart(label);
    },
    stopForRestart: async (label, options) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.stopForRestart(label, options);
    },
    relaunchAfterRestart: async (label, stop) => {
      if (!runsThisHome()) throw runsAnotherHome("service restart", label);
      return controller.relaunchAfterRestart(label, stop);
    },
  };
}

/**
 * Innermost, beneath the stop intent: a stop for a home the service does not
 * run never reaches the service manager.
 *
 * It keeps this home's own pid path: a forced stop signals the host this
 * home published, as the forced routes do once the unit is down, after the
 * stop intent its supervisor reads; a plain stop asks nothing of anyone and
 * reports what is published, so it says stopped only when no host of this
 * home runs.
 */
export function withHomeBoundStop(
  controller: ServiceController,
  runsThisHome: () => boolean,
): ServiceController {
  return {
    ...controller,
    stop: async (label, options) => {
      if (runsThisHome()) return controller.stop(label, options);
      return options.force
        ? forceStopThisHomesHost(label, options)
        : confirmNoHostOfThisHome(label);
    },
  };
}

async function forceStopThisHomesHost(
  label: ServiceLabel,
  options: StopServiceOptions,
): Promise<void> {
  const outcome = await forceStopHostProcessReporting(
    label.environment,
    "stop",
    options.onHostAddressed ?? null,
  );
  switch (outcome.kind) {
    case "stopped":
    case "no-host":
    case "no-metadata":
      return;
    case "identity-unverified":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: could not verify that pid=${outcome.pid} is still the host process pid.json describes (the pid may have been recycled), so refusing to signal it. Retry in a moment.`,
        details: { label: label.id, pid: outcome.pid },
        exitCode: 1,
      });
    case "hung":
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `host stop --force: pid=${outcome.pid} survived SIGKILL through the exit grace; stop did not take effect.`,
        details: { label: label.id, pid: outcome.pid },
        exitCode: 1,
      });
  }
}

async function confirmNoHostOfThisHome(label: ServiceLabel): Promise<void> {
  const published = await readHostPidMetadataEvidence(label.environment);
  if (published.kind === "absent") return;
  if (published.kind === "unreadable") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message:
        "host stop: could not confirm the host stopped, because its pid record is unreadable. Run 'traycer host status' to check, or re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).",
      details: { label: label.id, pid: null },
      exitCode: 1,
    });
  }
  if (publishedHostProcessGone(published.metadata)) return;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    message: `host stop: the host (pid=${published.metadata.pid}) is still running after the stop request; stop did not take effect. Re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`,
    details: { label: label.id, pid: published.metadata.pid },
    exitCode: 1,
  });
}
