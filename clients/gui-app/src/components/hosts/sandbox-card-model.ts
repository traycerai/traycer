import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import {
  parseSandboxHeartbeatPhase,
  sandboxFilesStillSavingMessage,
  sandboxSupportReference,
  sandboxWakeUnansweredMessage,
  type SandboxCost,
  type SandboxLifecycleVerb,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxSettingsEvidence,
  sandboxSettingsSteps,
  type SandboxSettingsSteps,
} from "@traycer/protocol/host/sandbox-settings";
import {
  sandboxImageVerificationStoppedMessage,
  sandboxWakeRefusalMessage,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import {
  SANDBOX_DEFAULT_IDLE_MINUTES,
  formatSandboxDate,
  formatSandboxUtcDay,
  macStartEligible,
  sandboxIdleKind,
  type SandboxIdleKind,
  sandboxFailedToStart,
  sandboxFrozenClock,
  sandboxKeepOffered,
  sandboxPeriodLabel,
  sandboxRestingUnreported,
  sandboxRetentionIsWithdrawn,
  sandboxWakeCancelled,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  KEPT_UNTIL_YOU_DESTROY_IT,
  NODE_DELETED_STOPPED_LINE,
  PROVIDER_LOST_STOPPED_LINE,
  SANDBOX_NODE_DELETED_CODE,
  SETUP_BUILD_REMOVAL_LINE,
  sandboxStoppedUnexpectedly,
  teamPossessive,
  teamPaysForIt,
} from "@/lib/sandboxes/sandbox-strings";

/**
 * The sandbox card's per-state copy and actions, kept free of React so the
 * table is read (and tested) in one place. Copy says what each state means to
 * the user; actions are the verbs the control plane accepts from that state.
 */

/** An action the card offers. `destroy` always asks for confirmation. */
export type SandboxCardAction =
  | "suspend"
  | "resume"
  | "stop"
  | "start"
  | "destroy";

const NO_ACTIONS: readonly SandboxCardAction[] = [];
const FROZEN_ACTIONS: readonly SandboxCardAction[] = ["destroy"];

/**
 * Creation can be cancelled with Destroy at any point. A stuck suspend or
 * stop also offers Destroy, which the server accepts once the attempt ends.
 * A frozen row offers only Destroy wherever its state allows it, including
 * while still awake before the freeze-suspend succeeds.
 */
const ACTIONS_BY_STATE: Record<HostSandboxState, readonly SandboxCardAction[]> =
  {
    creating: ["destroy"],
    awake: ["suspend", "stop", "destroy"],
    suspending: ["destroy"],
    suspended: ["resume", "destroy"],
    resuming: NO_ACTIONS,
    stopping: ["destroy"],
    stopped: ["start", "destroy"],
    starting: NO_ACTIONS,
    destroying: NO_ACTIONS,
    destroyed: NO_ACTIONS,
    failed: ["destroy"],
    // Only an Automations row rests here; a team pod's own table covers it.
    released: NO_ACTIONS,
  };

/**
 * A team pod's verbs (`kind: "automation"` on a team's row): it is `released`
 * or `awake`, never suspended. `stop` releases it (scaled to zero, disk kept),
 * `start` opens it, and a suspend would answer `409`, so it is never offered.
 * The server destroys it like any row.
 */
const TEAM_POD_ACTIONS_BY_STATE: Record<
  HostSandboxState,
  readonly SandboxCardAction[]
> = {
  ...ACTIONS_BY_STATE,
  awake: ["stop", "destroy"],
  released: ["start", "destroy"],
};

/**
 * The person's own Automations host (`kind: "automation"`, not a team's)
 * offers no lifecycle verb: its actions are Open terminal and Rename, and the
 * next shell starts it.
 */
export function sandboxCardActions(
  {
    state,
    frozen,
    teamOwned,
  }: Pick<HostScopeSandbox, "state" | "frozen" | "teamOwned">,
  summary: SandboxSummary,
  now: number | void,
  cost: SandboxCost | null | void,
): readonly SandboxCardAction[] {
  const { kind, os } = summary;
  if (state === null) return NO_ACTIONS;
  if (kind === "automation" && !teamOwned) return NO_ACTIONS;
  const actions =
    kind === "automation"
      ? TEAM_POD_ACTIONS_BY_STATE[state]
      : ACTIONS_BY_STATE[state];
  if (frozen) {
    return actions.includes("destroy") ? FROZEN_ACTIONS : NO_ACTIONS;
  }
  return os === "macos"
    ? actions.filter(
        (action) =>
          action !== "suspend" &&
          action !== "resume" &&
          (action !== "start" ||
            (typeof now === "number" &&
              macStartEligible(summary, now, { cost: cost ?? null }))),
      )
    : actions;
}

/** The verb that brings the sandbox back; all other verbs stay in the menu. */
export function sandboxHeaderPrimaryAction(
  actions: readonly SandboxCardAction[],
): SandboxCardAction | null {
  return (
    actions.find((action) => action === "resume" || action === "start") ?? null
  );
}

export const SANDBOX_CARD_ACTION_LABEL: Record<SandboxCardAction, string> = {
  suspend: "Suspend",
  resume: "Resume",
  stop: "Stop",
  start: "Start",
  destroy: "Destroy",
};

/** "Nov 7, 2026", in the reader's own zone: for an instant that happened. */
export function formatSandboxDay(at: number): string {
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * The frozen banner's sentence. The removal date shows only when the server
 * says when the row froze (`frozenAt`); a server from before that field gets
 * the sentence without it.
 */
export function sandboxFrozenLine(frozenAt: number | null): string {
  const base = `${HOST_FROZEN_WORD}. Top up to resume.`;
  const clock = sandboxFrozenClock(frozenAt);
  // The clock is the removal clause. This banner is a sentence, so it
  // closes that clause with a period the clause itself does not carry.
  return clock === null ? base : `${base} ${clock}.`;
}

/**
 * The withdrawal notice: when this sandbox stops running, and what the person
 * keeps when it does. `null` until a withdrawal is announced for the row's
 * kind of sandbox, which is every row today.
 *
 * What survives the withdrawal is what the person can act on, so the sentence
 * always carries it. The DATE is carried only when nothing else decides when
 * this row ends: `destroyAt` wins wherever it is set, because the row then
 * ends on that day rather than on the announced one. A frozen withdrawn row
 * is the case that makes the difference: while its `frozenAt` is known it
 * carries a day-30 `destroyAt`, which can fall well before the announced
 * day, so naming the announced day here would tell the person the row lasts
 * longer than it does. A frozen row whose `frozenAt` is absent is NOT that
 * case — `sandbox-day-30.ts` skips such a record, so it has no day-30
 * deadline to contradict, `destroyAt` is null, and the announced day is
 * named like any unfrozen row's.
 *
 * The day, where it is named, is the announced one read in UTC: no clock
 * time, because nothing ends the row at an instant — the date is what was
 * announced, and the drain is operational.
 */
export function sandboxWithdrawalLine(
  endsAt: number | null,
  destroyAt: number | null,
): string | null {
  if (endsAt === null) return null;
  const rebuilt =
    "is rebuilt from your environment. Files outside the repository are lost.";
  return destroyAt === null
    ? `This sandbox stops running on ${formatSandboxUtcDay(endsAt)} and ${rebuilt}`
    : `This sandbox stops running and ${rebuilt}`;
}

/** A frozen team sandbox: the team's bundle ran out, whoever woke it last. */
export function sandboxTeamFrozenLine(teamName: string): string {
  return `${HOST_FROZEN_WORD}: ${teamPossessive(teamName)} bundle is out.`;
}

/** A team pod's room, from the pod list's `headroom` and `liveShells`. */
export function sandboxPodRoomLine(
  headroom: number,
  liveShells: number,
): string {
  const room =
    headroom === 0
      ? "No room for another shell"
      : `Room for ${headroom} more ${headroom === 1 ? "shell" : "shells"}`;
  const live =
    liveShells === 0
      ? "no live shells"
      : `${liveShells} live ${liveShells === 1 ? "shell" : "shells"}`;
  return `${room} · ${live}`;
}

/**
 * Whether the card mounts the personal cost view. The cost read lists only
 * the person's own sandboxes, so a team card (pods included) has no entry in
 * it; its payer line says whose bundle the wake is on instead.
 */
export function sandboxCardShowsCostView(teamOwned: boolean): boolean {
  return !teamOwned;
}

/** Whether there is a cost to show: a team's unpriced sandbox has none. */
export function sandboxHasCost(sandbox: HostScopeSandbox): boolean {
  const { summary, teamOwned } = sandbox;
  return (
    summary !== null &&
    (sandboxCardShowsCostView(teamOwned) || summary.priceMcPerHour !== null)
  );
}

/** An agent's sandbox has its idle rule only from a list that answered. */
export function sandboxIdleRuleKnown(sandbox: HostScopeSandbox): boolean {
  const { summary, state } = sandbox;
  if (summary === null || summary.os === "macos") return false;
  return (
    !summary.burst ||
    summary.setupBuild === true ||
    (state !== null && sandbox.cachedListOnly !== true)
  );
}

/** The control plane's code for a host that refused a newer `chat.db`. */
const CHAT_STORE_NEWER_CODE = "chat-store-newer";

/** Why a stopped sandbox's last start did not complete, in the person's terms. */
function stoppedFailureLine(
  failureCode: string,
  filesStillSaving: boolean,
): string {
  const refusal =
    sandboxImageVerificationStoppedMessage(failureCode) ??
    sandboxWakeRefusalMessage(failureCode, filesStillSaving);
  if (refusal !== null) return refusal;
  if (failureCode === CHAT_STORE_NEWER_CODE) {
    return "This sandbox's data was saved by a newer version of Traycer, so it can't start yet. Start it again after the next Traycer update.";
  }
  if (failureCode === SANDBOX_NODE_DELETED_CODE)
    return NODE_DELETED_STOPPED_LINE;
  if (sandboxStoppedUnexpectedly(failureCode))
    return PROVIDER_LOST_STOPPED_LINE;
  const reference = sandboxSupportReference(failureCode);
  return reference === null
    ? "The last start didn't finish. Start tries again."
    : `The last start didn't finish (${reference}). Start tries again.`;
}

/** Why nothing runs on a sandbox that is not awake; `null` when it is. */
export function sandboxRestingTitle(
  state: HostSandboxState | null,
): string | null {
  switch (state) {
    case null:
    case "awake":
      return null;
    case "suspending":
    case "suspended":
      return "Nothing runs while this sandbox is suspended";
    case "stopping":
    case "stopped":
    case "released":
      return "Nothing runs while this sandbox is stopped";
    case "creating":
    case "starting":
    case "resuming":
      return "Nothing runs until this sandbox has started";
    case "failed":
      return "Nothing runs until this sandbox starts again";
    case "destroying":
    case "destroyed":
      return "Nothing runs on a destroyed sandbox";
  }
}

/** What a sandbox that is not awake does next, under Running. */
export function sandboxOperationalLine(
  state: HostSandboxState | null,
  frozen: boolean,
): string | null {
  if (frozen || state === null) return null;
  switch (state) {
    case "awake":
    case "suspending":
    case "resuming":
    case "starting":
    case "failed":
      return null;
    case "creating":
      return "This takes about 10 seconds once there is room.";
    case "stopping":
      return "Its disk is kept; running processes end.";
    case "stopped":
      return "Disk kept, processes ended. Start boots it again; shells marked relaunch-on-restart come back.";
    case "suspended":
      return "Resumes on your next action.";
    case "released":
      return "Files kept. The next shell starts it.";
    case "destroying":
      return "Its disk is being deleted.";
    case "destroyed":
      return "Its disk is gone.";
  }
}

/** A stable state's list price: compute or one of the two storage rates. */
export type SandboxPriceField = "awakeMc" | "suspendedMc" | "stoppedMc";

/**
 * A stable state's price field. A transition's billed entry state is absent
 * from the summary, so its rate must come from the ledger instead.
 */
export function sandboxBilledPriceField(
  state: HostSandboxState,
): SandboxPriceField | null {
  switch (state) {
    case "awake":
      return "awakeMc";
    case "suspended":
      return "suspendedMc";
    case "stopped":
      return "stoppedMc";
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
    case "creating":
    case "released":
    case "destroying":
    case "destroyed":
    case "failed":
      return null;
  }
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} h` : `${hours.toFixed(1)} h`;
}

/** A failed refresh can leave the summary one lifecycle behind the registry. */
export function sandboxCardIdleKind(
  summary: SandboxSummary,
  state: HostSandboxState | null,
): SandboxIdleKind {
  return sandboxIdleKind(
    state === null || state === summary.state ? summary : { ...summary, state },
  );
}

/**
 * How long the sandbox is kept once suspended or stopped, as a rule. `null`
 * where something else decides: an Automations row is never suspended, a failed
 * agent's sandbox and a setup build's end by their idle rule, a withdrawn one on
 * its announced day and one out of credits on its credit deadline; and where the
 * server does not report the rule.
 */
function sandboxAsleepLine(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  frozen: boolean,
): string | null {
  if (
    frozen ||
    summary.frozen ||
    summary.kind === "automation" ||
    sandboxCardIdleKind(summary, state) !== "suspends" ||
    sandboxRetentionIsWithdrawn(summary) ||
    sandboxRestingUnreported(summary)
  )
    return null;
  const period = summary.destroyAfterRestingMinutes;
  // `0` is never, as the server spells it.
  return period === null || period === 0
    ? KEPT_UNTIL_YOU_DESTROY_IT
    : `destroyed after ${sandboxPeriodLabel(period)} asleep`;
}

/** Whether the idle settings can be changed: on a sandbox that suspends when idle, once it is awake or at rest. */
export function sandboxCardIdleSettingsOffered(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  frozen: boolean,
): boolean {
  return (
    summary.kind !== "automation" &&
    summary.os !== "macos" &&
    !frozen &&
    sandboxCardIdleKind(summary, state) === "suspends" &&
    (state === "awake" || state === "suspended" || state === "stopped")
  );
}

/** Keep claims an agent's sandbox that can still be used, so not one out of credits, failed or ending. */
export function sandboxCardKeepOffered(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  frozen: boolean,
): boolean {
  return (
    sandboxKeepOffered(summary) &&
    !frozen &&
    state !== null &&
    state !== "failed" &&
    state !== "destroying" &&
    state !== "destroyed"
  );
}

/**
 * How long a sandbox stays on, and what ends it. At rest, the day it is
 * destroyed, where one is set and `destroyedOn` still vouches for it.
 */
export function sandboxStaysOnLine(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  frozen: boolean,
  destroyedOn: string | null,
): string {
  if (destroyedOn !== null) return `Destroyed on ${destroyedOn}`;
  const idle = `Until ${formatMinutes(summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES)} idle`;
  if (summary.kind === "automation") {
    return state === "released" ? idle : `${idle} · files kept`;
  }
  switch (sandboxCardIdleKind(summary, state)) {
    case "destroys":
      return `${idle}, then destroyed`;
    case "setup-build":
      return SETUP_BUILD_REMOVAL_LINE;
    case "suspends": {
      const asleep = sandboxAsleepLine(summary, state, frozen);
      return asleep === null ? idle : `${idle} · ${asleep}`;
    }
  }
}

/**
 * What a suspend keeps on this sandbox's provider,
 * from the catalogue's `suspendFidelity`, or `null` for a value this
 * build does not know.
 */
export function sandboxSuspendKeepsLine(
  suspendFidelity: string,
): string | null {
  switch (suspendFidelity) {
    case "memory":
      return "keeps memory";
    case "disk":
      return "keeps disk only · processes restart on resume";
    case "none":
      return "restarts from its image";
    default:
      return null;
  }
}

/**
 * The settings steps that landed, and how many there are with those still
 * arriving. A step of several settings has not applied while one is arriving.
 */
export function sandboxSettingsProgress(
  items: readonly { readonly kind: string; readonly status: string }[],
  guestConfigured: boolean | null,
): { readonly steps: SandboxSettingsSteps; readonly total: number } {
  // The shared step names, read by naming every arriving setting as landed.
  const arriving = sandboxSettingsSteps(
    items
      .filter(({ status }) => status === "pending" || status === "received")
      .map(({ kind }) => ({ kind, status: "applied" })),
  ).applied;
  const landed = sandboxSettingsEvidence(items, guestConfigured);
  const applied = landed.applied.filter((step) => !arriving.includes(step));
  return {
    steps: { applied, notApplied: landed.notApplied },
    total: new Set([...applied, ...landed.notApplied, ...arriving]).size,
  };
}

/** The translated setup failure, absent once settings apply or before a report. */
export function sandboxGuestConfigFailure(
  summary: SandboxSummary,
  canStop: boolean,
): string | null {
  return summary.guestConfigured === false
    ? sandboxGuestConfigFailureReason(summary.guestConfigFailureReason, canStop)
    : null;
}

/** Setup reasons are diagnostic tokens; the banner and repair result share copy. */
export function sandboxGuestConfigFailureReason(
  reason: string | null,
  canStop: boolean,
): string {
  switch (reason) {
    case "guest-config":
      return "Sandbox settings couldn't be applied.";
    case "canary":
      return "The sandbox couldn't connect to Traycer.";
    case "guest-runtime-unavailable":
      return "Sandbox setup isn't available right now.";
    case "disk-full":
      return "This sandbox's disk is full. Agents can't start here until you free up space.";
    case "outside-service":
      return canStop
        ? "The host runs outside its service. Save your work, then stop the sandbox and start it again."
        : "The host runs outside its service.";
    default:
      return "Settings did not apply. Agents can't start here until they do.";
  }
}

/** `null` while there is room, and while the card already says that the disk is full. */
export function sandboxLowDiskLine(summary: SandboxSummary): string | null {
  const freeMb = summary.lowDiskFreeMb ?? null;
  if (freeMb === null || summary.guestConfigFailureReason === "disk-full")
    return null;
  // The host reports in steps of 100 MB, so 0 is any smaller rest.
  const left = freeMb < 100 ? "less than 100 MB" : formatMemory(freeMb);
  return `This sandbox's disk is almost full: ${left} left.`;
}

/**
 * Whether brokered traffic flows on an awake sandbox, from the phase its host
 * last reported (`SandboxSummary.phase`). The card says "ready" on this and
 * not on the host merely being up: a sandbox whose host answers while its
 * gateway connection is still being proven cannot use a single secret yet.
 */
export interface SandboxSecretsReadiness {
  readonly tone: "ready" | "pending" | "degraded";
  readonly text: string;
}

/**
 * Whether what the sandbox's host last reported (its phase, its per-route
 * readiness) can still be shown. Nothing ages those reports: an idle
 * sandbox's host reports nothing, by design. So they stand only while the
 * host's own health - the verdict the host switcher shows - says it is
 * reachable; a host that went offline says nothing rather than a state it can
 * no longer vouch for. `reported-reachable` keeps them: it is the healthy
 * reading of a host this window never dialled.
 */
export function sandboxHostVouches(hostState: HostHealthState): boolean {
  return hostState === "online" || hostState === "reported-reachable";
}

/**
 * `null` when there is nothing to say: the sandbox is not awake (its grants
 * are refused until it is, and the state line already says where it stands),
 * its host is not reachable, the server reports no phase (one from before the
 * field), or the phase is one this build does not know - which is shown as
 * nothing, never as ready.
 *
 * The phase is the one the host LAST reported, so the line stands only while
 * `sandboxHostVouches(hostState)`.
 */
export function sandboxSecretsReadiness(
  state: HostSandboxState | null,
  frozen: boolean,
  summary: SandboxSummary,
  hostState: HostHealthState,
): SandboxSecretsReadiness | null {
  if (frozen || state !== "awake" || summary.phase === null) return null;
  if (!sandboxHostVouches(hostState)) return null;
  const phase = parseSandboxHeartbeatPhase(summary.phase);
  switch (phase.kind) {
    case "proxy-reachable":
    case "ready":
      return { tone: "ready", text: "Ready: brokered traffic is flowing" };
    case "enrolling":
    case "proving":
    case "attaching":
      return {
        tone: "pending",
        text: "Connecting to Traycer's gateway. Secrets work once it is ready.",
      };
    case "degraded":
      return {
        tone: "degraded",
        text: "Degraded: requests to granted destinations are refused until it recovers.",
      };
    case "unknown":
      return null;
  }
}

/**
 * What a tab on a sandbox host shows over its last screen while the sandbox
 * is not awake, or `null` for a tab
 * that renders normally.
 */
export type SandboxTileOverlay =
  | { readonly kind: "frozen" }
  | {
      readonly kind: "asleep";
      readonly message: string;
      readonly verb: SandboxLifecycleVerb;
      readonly label: string;
    }
  | { readonly kind: "moving"; readonly message: string };

export function sandboxTileOverlay(
  state: HostSandboxState | null,
  frozen: boolean,
): SandboxTileOverlay | null {
  if (frozen) return { kind: "frozen" };
  switch (state) {
    case "suspending":
    case "suspended":
      return {
        kind: "asleep",
        message: `${hostSandboxStateWord(state)}, resumes on your next action`,
        verb: "resume",
        label: "Resume",
      };
    case "stopping":
    case "stopped":
      return {
        kind: "asleep",
        message: hostSandboxStateWord(state),
        verb: "start",
        label: "Start",
      };
    // The Automations row at rest: `start` opens it, with its files kept.
    case "released":
      return {
        kind: "asleep",
        message: hostSandboxStateWord(state),
        verb: "start",
        label: "Start",
      };
    case "resuming":
      return { kind: "moving", message: hostSandboxStateWord(state) };
    case "starting":
      return { kind: "moving", message: hostSandboxStateWord(state) };
    // Awake renders normally; creating, failed and destroyed are the tile's
    // own connection states, which it already shows.
    case "creating":
    case "awake":
    case "destroying":
    case "destroyed":
    case "failed":
    case null:
      return null;
  }
}

/** Failure details accompany the state word rather than replacing the header. */
export function sandboxHeaderFailureLine(sandbox: {
  readonly state: HostSandboxState | null;
  readonly frozen: boolean;
  readonly summary: SandboxSummary | null;
}): string | null {
  const { summary } = sandbox;
  if (sandbox.frozen) return null;
  if (sandbox.state === "failed")
    return `${sandboxFailedToStart(summary?.failureCode ?? null)}.`;
  // The control plane clears the code only when the row next wakes, so on a
  // stopped row it is a start (or stop) that did not complete: a rolled-back
  // start lands here, and without the reason the person retries forever.
  if (
    sandbox.state === "stopped" &&
    summary !== null &&
    summary.failureCode !== null &&
    !sandboxWakeCancelled(summary)
  )
    return stoppedFailureLine(
      summary.failureCode,
      summary.operation?.filesStillSaving === true,
    );
  // A rolled-back resume returns to suspended. Show only files still saving or
  // an unanswered wake so older servers without those reasons keep the usual
  // suspended card.
  if (
    sandbox.state === "suspended" &&
    summary !== null &&
    summary.failureCode !== null &&
    !sandboxWakeCancelled(summary)
  )
    return (
      sandboxFilesStillSavingMessage(
        summary.failureCode,
        summary.operation?.filesStillSaving === true,
      ) ?? sandboxWakeUnansweredMessage(summary.failureCode)
    );
  return null;
}

export function sandboxHeaderNeedsRepair(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  frozen: boolean,
  supported: boolean,
): boolean {
  return (
    state === "awake" &&
    !frozen &&
    summary.phase !== null &&
    summary.guestConfigured === false &&
    supported
  );
}

const TEAM_CREDITS_RAN_OUT_UNNAMED = "Your team's credits ran out";

/** Nothing until every one of the person's teams has answered, then the unnamed words. */
export function unnamedTeamCreditsRanOut(
  teamsAnswered: boolean,
): string | null {
  return teamsAnswered ? TEAM_CREDITS_RAN_OUT_UNNAMED : null;
}

export type SandboxHeaderOwnership = "team" | "personal" | "unknown";

/**
 * The host page offers only Destroy when credits run out, so omit wake advice.
 * `null` while ownership, or a team's name, is unknown. A person's own sandbox
 * that a team pays for says only that, and names the team if it can.
 */
export function sandboxHeaderCreditsLine(
  summary: SandboxSummary | null,
  ownership: SandboxHeaderOwnership,
  teamName: string | null,
  teamsAnswered: boolean,
): string | null {
  const teamPays = Boolean(summary?.payerTeamId);
  if (ownership === "unknown" && !teamPays) return null;
  let credits: string | null = "Your credits ran out";
  if (teamPays) {
    credits =
      teamName === null
        ? HOST_FROZEN_WORD
        : `${HOST_FROZEN_WORD} · ${teamPaysForIt(teamName)}`;
  } else if (ownership === "team") {
    credits =
      teamName === null
        ? unnamedTeamCreditsRanOut(teamsAnswered)
        : `${teamPossessive(teamName)} credits ran out`;
  }
  if (credits === null) return null;
  const frozenAt = summary?.frozenAt ?? null;
  const destroyAt =
    summary?.destroyAt ??
    (frozenAt === null ? null : frozenDestroyAt(frozenAt));
  return destroyAt === null
    ? credits
    : `${credits} · Will be removed on ${formatSandboxDate(destroyAt, true)}`;
}

const awakeSessionNotices: ReadonlyMap<string, string> = new Map([
  [
    "wake-retried",
    "Your paused session was lost when your sandbox restarted. Your files are unchanged.",
  ],
  [
    "started-from-saved-disk",
    "Your sandbox started from saved disk. Your files were kept. Running programs were lost.",
  ],
]);

const CONVERTING_SESSION_NOTICE =
  "Your paused session has expired. Your sandbox is being stopped.";

function wakingSessionNotice(
  state: "starting" | "resuming",
  detail: string,
): string | null {
  if (detail === "wake-retry") return "Restarting your sandbox";
  if (state === "resuming" && detail === "starting-from-saved-disk")
    return "Your sandbox is starting from its saved files. Running programs couldn't be kept.";
  return detail === "suspended-session-expiry"
    ? CONVERTING_SESSION_NOTICE
    : null;
}

export function sandboxSessionNotice(
  summary: SandboxSummary,
  state: HostSandboxState | null,
  now: number,
  filesOutcomeStated: boolean,
): string | null {
  const detail = summary.operation?.outcomeDetail ?? "";
  switch (state) {
    case "starting":
    case "resuming":
      return wakingSessionNotice(state, detail);
    case "stopping":
      return detail === "suspended-session-lost"
        ? CONVERTING_SESSION_NOTICE
        : null;
    case "awake":
      return awakeSessionNotices.get(detail) ?? null;
    case "stopped":
      if (
        detail !== "suspended-session-lost" &&
        !isStoppedWakeRetryDetail(detail)
      )
        return null;
      return filesOutcomeStated
        ? "Your paused session was lost when your sandbox stopped."
        : "Your paused session was lost when your sandbox stopped. Your files are unchanged.";
    case "suspended":
      return suspendedSessionWarning(summary.suspendedSessionEndsAt, now);
    default:
      return null;
  }
}

function suspendedSessionWarning(
  at: number | null | undefined,
  now: number,
): string | null {
  if (at === undefined || at === null || at - now > 7 * 86_400_000) return null;
  return `Your paused session will be lost on ${formatSandboxDay(at)}. Resume your sandbox before then to keep it.`;
}

function isStoppedWakeRetryDetail(detail: string): boolean {
  return (
    detail === "wake-retry" ||
    detail === "wake-retry-failed" ||
    detail.startsWith("wake-retry:")
  );
}
