import type {
  HostLifecycleMode,
  HostLifecycleSetFailure,
  HostLifecycleStopRefusal,
  HostLifecycleView,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostBusyBreakdownV2 } from "@traycer/protocol/host/status/index";
import { busyWorkPhrase } from "@/components/host/host-restart-copy";
import { isForegroundHostRun } from "@/lib/host/host-foreground-run";
import { isMac, isWindows } from "@/lib/keybindings/platform";

/*
 * Share lifecycle copy so Settings, quit, Overview and host cards agree.
 */

/**
 * The five modes in the order the card lists them. Restated rather than
 * imported: `@traycer/protocol/config/host-lifecycle-policy` also imports
 * `node:path`, so the renderer may only import its TYPES. `satisfies` keeps
 * the list honest against the protocol's union.
 */
export const HOST_LIFECYCLE_MODE_ORDER = [
  "background",
  "ask",
  "stop-if-idle",
  "linked",
  "none",
] as const satisfies readonly HostLifecycleMode[];

/**
 * What this computer is called in host copy: "Mac", "PC", or "computer"
 * on Linux. Never "device" - that noun is reserved for UI chrome, and the host
 * identity is its `hostId`.
 */
export function hostMachineNoun(): string {
  if (isMac()) return "Mac";
  if (isWindows()) return "PC";
  return "computer";
}

export function finishRemovingTraycer(): string {
  if (isMac())
    return "To finish, quit Traycer and drag it from Applications to the Trash.";
  if (isWindows())
    return "To finish, quit Traycer and uninstall it from Settings › Apps › Installed apps.";
  return "To finish, quit Traycer, then remove the package with apt or dnf, or delete the AppImage.";
}

export interface HostLifecycleOptionCopy {
  readonly mode: HostLifecycleMode;
  readonly label: string;
  readonly description: string;
}

export function hostLifecycleOptionCopy(
  machine: string,
): readonly HostLifecycleOptionCopy[] {
  return [
    {
      mode: "background",
      label: "Keep the host running in the background",
      description: `Agents keep working after you quit Traycer. You can still connect to this ${machine} from your other devices. The host starts when you log in.`,
    },
    {
      mode: "ask",
      label: "Ask me each time",
      description:
        "The host starts when you open Traycer. When you quit, choose whether to keep work running or stop it. A host you started in a terminal keeps running.",
    },
    {
      mode: "stop-if-idle",
      label: "Stop the host if nothing is running, otherwise ask",
      description:
        "The host starts when you open Traycer. When you quit, it stops if nothing is running; otherwise, you choose whether to keep work running or stop it. A host you started in a terminal keeps running.",
    },
    {
      mode: "linked",
      label: "Stop the host with the app",
      description:
        "The host starts when you open Traycer and stops when you quit, ending work running on it. A host you started in a terminal keeps running.",
    },
    {
      mode: "none",
      label: `Don't run a host on this ${machine}`,
      description:
        "Traycer connects only to remote hosts, where your agents and terminals run. No host starts when you open Traycer on this computer.",
    },
  ];
}

export function hostLifecycleCardSubtitle(machine: string): string {
  return `Choose what happens to the host on this ${machine}. Agents, terminals and shells run on the host.`;
}

/** Why the `none` option is disabled while signed out. */
export const HOST_LIFECYCLE_NONE_SIGNED_OUT_REASON =
  "Sign in to use remote hosts. Until then, Traycer needs a host on this computer.";

/**
 * Both foreign and unconfirmed Scheduled Task ownership prevent this account
 * from running a background host. Only the notice names the cause.
 */
export const HOST_LIFECYCLE_TASK_NOT_OWNED_REASON =
  "Unavailable while the Traycer Host task on this PC isn't confirmed as yours.";

/** Short name of a mode, for the "Set to X" desired/applied line. */
export function hostLifecycleModeName(mode: HostLifecycleMode): string {
  switch (mode) {
    case "background":
      return "Background";
    case "ask":
      return "Ask";
    case "stop-if-idle":
      return "Stop if idle";
    case "linked":
      return "Linked";
    case "none":
      return "No local host";
  }
}

export const HOST_LIFECYCLE_PENDING_RESTART_HOST = "restart the host to apply";
export const HOST_LIFECYCLE_PENDING_RESTART_APP = "takes effect at next launch";

/**
 * How long this computer's host stays on, for the Overview's row. A host a
 * person started in a terminal is governed by no mode, so it says that
 * instead, `none` included. `null` where no host runs here.
 */
export function hostStaysOnLine(view: HostLifecycleView): string | null {
  if (isForegroundHostRun(view)) return "Started in a terminal";
  switch (view.desired.mode) {
    case "background":
      return "After you quit Traycer";
    case "linked":
      return "Until you quit Traycer";
    case "ask":
      return "Asks when you quit Traycer";
    case "stop-if-idle":
      return "Until you quit Traycer, if nothing is running";
    case "none":
      return null;
  }
}

/**
 * Why a Restart is disabled during a foreground run: the app never restarts
 * a host it did not start. `…_TO_APPLY` is the restart-to-apply line's.
 */
export const HOST_FOREGROUND_RESTART_TO_APPLY_REASON =
  "A host started in a terminal is running; restart it yourself to apply.";
export const HOST_FOREGROUND_RESTART_REASON =
  "A host started in a terminal is running; restart it yourself.";

/**
 * The CLI refuses apply, install and activation restart over a foreground run
 * (E_HOST_NOT_SERVICE_RUN). Main refreshes the view when the run ends.
 */
export const HOST_FOREGROUND_UPDATE_READY =
  "Update ready. A host you started in a terminal is running; stop it to finish the update.";

/**
 * In none mode the person running the host also updates it, even after
 * switching to none this session.
 */
export const HOST_FOREGROUND_UPDATE_READY_UNMANAGED =
  "Update ready. A host you started in a terminal is running; update it yourself.";

/**
 * The CLI refuses local host updates from the app during a foreground run.
 * Stopping the run lets the app finish the update only if it manages the
 * host and has no pending restart to switch to none.
 */
export function hostForegroundUpdateLine(
  view: HostLifecycleView | undefined,
): string | null {
  if (view === undefined || !isForegroundHostRun(view)) return null;
  return view.applied.localHostCapability === "managed" &&
    view.pending !== "restart-app"
    ? HOST_FOREGROUND_UPDATE_READY
    : HOST_FOREGROUND_UPDATE_READY_UNMANAGED;
}

/**
 * The CLI refuses desktop service registration during a foreground run.
 */
export const HOST_FOREGROUND_REGISTER_SERVICE_REASON =
  "A host you started in a terminal is running; stop it, then register the service.";

/**
 * Removal would stop a run the app did not start, so the CLI refuses with
 * E_HOST_NOT_SERVICE_RUN.
 */
export const HOST_FOREGROUND_REMOVE_TRAYCER_REASON =
  "A host you started in a terminal is running; stop it, then remove Traycer.";

/**
 * Split the desktop none-mode message around the command to render it as code.
 */
export const NO_LOCAL_HOST_DESKTOP_LEAD =
  "This computer runs without a local host. Add a remote host, or run";
export const NO_LOCAL_HOST_INSTALL_COMMAND = "traycer host install";
export const NO_LOCAL_HOST_DESKTOP_TAIL =
  "on the computer that should host your work (for WSL, inside the distro).";
export const NO_LOCAL_HOST_RUN_HERE_LABEL = "Run a host here instead";
export const NO_LOCAL_HOST_RUN_HERE_APPLIED =
  "A host will run on this computer from the next launch. Quit and reopen Traycer to start it.";

// ---------------------------------------------------------------------------
// Quit modal
// ---------------------------------------------------------------------------

export const HOST_QUIT_TITLE_BUSY = "The host is still working";
export const HOST_QUIT_TITLE_IDLE = "Keep the host running?";
export const HOST_QUIT_TITLE_UNKNOWN = "Can't tell what's running on the host";
export const HOST_QUIT_TITLE_CHECKING = "Checking the host…";
export const HOST_QUIT_TITLE_STOPPING = "Stopping the host";

export const HOST_QUIT_DESCRIPTION_BUSY =
  "Quitting Traycer can keep the host running so this work continues, or stop it now.";
export const HOST_QUIT_DESCRIPTION_BUSY_RETRY =
  "Something started on the host while it was stopping, so it was left running. Keep it running, or stop it now and end this work.";
export const HOST_QUIT_DESCRIPTION_IDLE =
  "Quitting Traycer can keep the host running so your phone can still reach it, or stop it now.";
/**
 * An idle host cannot distinguish a silent command from a prompt, so ask before
 * stopping live shells with prior input. Show the count because the window list
 * also includes dead or unused terminals.
 */
export function hostQuitTerminalsInUseTitle(count: number): string {
  return count === 1
    ? "1 terminal is still in use"
    : `${count} terminals are still in use`;
}

export function hostQuitTerminalsInUseDescription(count: number): string {
  return count === 1
    ? "Stopping the host ends it. Quitting Traycer can keep the host running so it carries on, or stop it now."
    : "Stopping the host ends them. Quitting Traycer can keep the host running so they carry on, or stop it now.";
}

/**
 * Promise only that Traycer quits. The service can stop its own host but cannot
 * stop a terminal-started one (not-service-run).
 */
export const HOST_QUIT_DESCRIPTION_STOPPING =
  "Traycer quits once the stop has run.";
export const HOST_QUIT_DESCRIPTION_CHECKING =
  "Traycer is asking this computer's host what it is running.";

/** Why the modal could not read the host, one sentence per cause. */
export type HostQuitUnknownReason = "unreachable" | "no-connection";

export function hostQuitUnknownDescription(
  reason: HostQuitUnknownReason,
): string {
  switch (reason) {
    case "unreachable":
      return "The host didn't answer, so Traycer can't list what it is running. Stopping it may end work in progress.";
    case "no-connection":
      return "Traycer couldn't open a connection to this computer's host - you may be signed out, or its credentials may be refreshing. Stopping it may end work in progress.";
  }
}

export const HOST_QUIT_HOST_CHANGED_TITLE = "Host changed";
export const HOST_QUIT_HOST_CHANGED_DESCRIPTION =
  "This computer's host was replaced while this dialog was open, so nothing was stopped. Check the new host's list and choose again.";

export const HOST_QUIT_KEEP_LABEL = "Keep running and quit";
export const HOST_QUIT_STOP_LABEL = "Stop host and quit";
export const HOST_QUIT_STOP_UNKNOWN_LABEL = "Stop host anyway and quit";
export const HOST_QUIT_CANCEL_LABEL = "Cancel";
export const HOST_QUIT_REMEMBER_LABEL =
  "Remember my choice (change it later in Settings → General)";

/** The `→ none` confirm: the same modal with Stop as its only action. */
export const HOST_NONE_CONFIRM_TITLE_BUSY = "The host is still working";
export const HOST_NONE_CONFIRM_TITLE_IDLE = "Stop the host on this computer?";
export const HOST_NONE_CONFIRM_DESCRIPTION =
  "Traycer will stop this computer's host and connect only to remote hosts from the next launch.";
export const HOST_NONE_CONFIRM_STOP_LABEL = "Stop host";
/**
 * The `→ none` confirm during a foreground run. Main commits `none` then and
 * refuses the stop (`not-service-run`), so this form offers no Stop and says
 * the terminal host is left alone.
 */
export const HOST_NONE_CONFIRM_TITLE_FOREGROUND = "Switch to No local host?";
export const HOST_NONE_CONFIRM_DESCRIPTION_FOREGROUND =
  "A host started in a terminal is running. Traycer won't stop it: it keeps running until you stop it there. From the next launch, Traycer connects only to remote hosts.";
export const HOST_NONE_CONFIRM_SWITCH_LABEL = "Switch";
export const HOST_LIFECYCLE_SUPERSEDED_TITLE = "Nothing was changed";
export const HOST_LIFECYCLE_SUPERSEDED_DESCRIPTION =
  "The setting was changed from the command line while this was open, so that choice stands and the host was not stopped.";

export const HOST_LIFECYCLE_READ_FAILED =
  "Couldn't read this setting. Try again, or change it from the command line with `traycer host lifecycle set <mode>`.";

/**
 * What a surface says when main did not apply a lifecycle change, chosen by
 * the reason alone. The result's `message` is never shown: it is often the
 * CLI's instruction to its own caller ("Re-run with --force", a lock file's
 * path) or an error string that can carry a home path, and main logs it.
 *
 * `write-failed` does not say "nothing was changed": on the `→ none` path it
 * follows a stop that already ran.
 */
export function hostLifecycleSetRefusalCopy(
  reason: HostLifecycleStopRefusal | HostLifecycleSetFailure,
): string {
  switch (reason) {
    case "host-busy":
      return "The host has work in progress, so it was left running. Stop host again to end that work.";
    case "lock-busy":
      return "Another Traycer process is managing the host right now, so nothing was changed. Try again in a moment.";
    case "update-active":
      return "The host is installing an update, so nothing was changed. Try again once it finishes.";
    case "stop-failed":
      return "The host couldn't be stopped, so nothing was changed. If you started it from a terminal, stop it there, then try again.";
    case "write-failed":
      return "Couldn't save this setting. Try again, or change it from the command line with `traycer host lifecycle set <mode>`.";
    case "confirmation-required":
      return "Turning off the local host stops Traycer Host. Confirm the stop to continue.";
  }
}
export const HOST_LIFECYCLE_RESTART_HOST_LABEL = "Restart host";

/** The card's footnote, split so the two commands render as code. */
export const HOST_LIFECYCLE_FOOTNOTE_START_COMMAND = "traycer host start";
export const HOST_LIFECYCLE_FOOTNOTE_SET_COMMAND =
  "traycer host lifecycle set <mode>";

/**
 * The progress line while main stops the host. `null` work means the modal
 * never read a list (Linked, or an unreadable host), so it names no subject.
 */
export function hostQuitStoppingLine(
  breakdown: HostBusyBreakdownV2 | null,
): string {
  const work = breakdown === null ? null : busyWorkPhrase(breakdown);
  return work === null ? "Stopping host…" : `Stopping host… ending ${work}`;
}

export interface HostQuitCountsInput {
  /** The host's own verdict (`host.status.busy`). */
  readonly busy: boolean;
  readonly busySessionCount: number | null;
  readonly breakdown: HostBusyBreakdownV2 | null;
  /**
   * The `host.status` minor the host negotiated, or `null` when unknown.
   * Separates "this host version cannot count them" from "this host did not
   * report them" - both arrive as `null` counts.
   */
  readonly statusMinor: number | null;
}

/**
 * The modal's counts line: what the host says is working, then the two
 * informational counts `host.status` @1.6 adds. Those two never change the
 * verdict, and a `null` is never rendered as zero.
 */
export function hostQuitCountsLine(input: HostQuitCountsInput): string {
  const lead = input.busy
    ? busyLead(input.breakdown, input.busySessionCount)
    : idleLead(input.breakdown);
  const extras = extrasSentence(input.breakdown, input.statusMinor);
  return extras === null ? lead : `${lead} ${extras}`;
}

function busyLead(
  breakdown: HostBusyBreakdownV2 | null,
  busySessionCount: number | null,
): string {
  const work = breakdown === null ? null : busyWorkPhrase(breakdown);
  if (work !== null) return `${capitalize(work)} working.`;
  if (busySessionCount !== null && busySessionCount > 0) {
    return busySessionCount === 1
      ? "1 session working."
      : `${busySessionCount} sessions working.`;
  }
  return "The host reports it is busy.";
}

function idleLead(breakdown: HostBusyBreakdownV2 | null): string {
  // "Nothing is running" is a claim about the shells and wakes too, so it is
  // made only when the host counted both and both are zero. Any other idle
  // host - shells or wakes running, or a count it did not report - says what
  // its idle verdict does cover, and the sentence after it says the rest.
  const nothingRunning =
    breakdown !== null &&
    breakdown.shells === 0 &&
    breakdown.scheduledWakes === 0;
  return nothingRunning
    ? "Nothing is running on this host right now."
    : "No agents or terminals are working on this host right now.";
}

function extrasSentence(
  breakdown: HostBusyBreakdownV2 | null,
  statusMinor: number | null,
): string | null {
  const shells = breakdown === null ? null : breakdown.shells;
  const wakes = breakdown === null ? null : breakdown.scheduledWakes;
  if (shells === null && wakes === null) {
    return statusMinor !== null && statusMinor >= 6
      ? "Shells and scheduled wakes: not reported by this host."
      : "Shells and scheduled wakes: unknown on this host version.";
  }
  const known = [
    countPhrase(shells, "shell", "shells"),
    countPhrase(wakes, "scheduled wake", "scheduled wakes"),
  ].filter((phrase): phrase is string => phrase !== null);
  const parts: string[] = [];
  if (known.length > 0) parts.push(`Also on this host: ${known.join(", ")}.`);
  if (shells === null) parts.push("Shells: not reported by this host.");
  if (wakes === null) parts.push("Scheduled wakes: not reported by this host.");
  return parts.length === 0 ? null : parts.join(" ");
}

/** "2 shells", or `null` for a zero or unreported count. */
function countPhrase(
  count: number | null,
  singular: string,
  plural: string,
): string | null {
  if (count === null || count <= 0) return null;
  return count === 1 ? `1 ${singular}` : `${count} ${plural}`;
}

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
