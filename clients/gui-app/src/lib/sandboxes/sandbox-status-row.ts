import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  sandboxRowStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxMember,
  SandboxOs,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import {
  awakePrimaryAction,
  facingMemberName,
  sandboxFrozenWord,
  sandboxIdleKind,
  sandboxRowActions,
  type SandboxRowAction,
  type SandboxRowActions,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  SETUP_BUILD_REMOVAL_LINE,
  WAITING_FOR_CAPACITY,
  burstIdleShortLine,
  idleLine,
  sandboxOsLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";
import { taskSandboxEndCause } from "@/lib/sandboxes/task-sandbox-end";

/**
 * The sandbox status row as data: what the chat's sandbox card and the
 * Sandboxes panel's rows say about one sandbox. Free of React, so both
 * surfaces read one table and cannot disagree about a state's word, its
 * colour, its timer or what it offers.
 */

export type SandboxStatusTone =
  | "info"
  | "success"
  | "warning"
  | "destructive"
  | "muted";

/**
 * A filled dot is a state that holds; `ring` is rest; `pulse` is a move in
 * flight; `none` is a pill that states no state.
 */
export type SandboxStatusDot = "solid" | "ring" | "pulse" | "none";

export interface SandboxStatusPill {
  readonly word: string;
  readonly tone: SandboxStatusTone;
  readonly dot: SandboxStatusDot;
}

/**
 * A live elapsed beside the state: by the second while a sandbox is coming
 * up, by the minute once it is awake.
 */
export interface SandboxStatusTimer {
  readonly since: number;
  readonly resolution: "seconds" | "minutes";
}

const STATE_LOOK: Record<
  HostSandboxState,
  { readonly tone: SandboxStatusTone; readonly dot: SandboxStatusDot }
> = {
  creating: { tone: "info", dot: "pulse" },
  awake: { tone: "success", dot: "solid" },
  resuming: { tone: "info", dot: "pulse" },
  starting: { tone: "info", dot: "pulse" },
  suspending: { tone: "muted", dot: "pulse" },
  suspended: { tone: "muted", dot: "ring" },
  stopping: { tone: "muted", dot: "pulse" },
  stopped: { tone: "muted", dot: "ring" },
  released: { tone: "muted", dot: "ring" },
  destroying: { tone: "muted", dot: "pulse" },
  destroyed: { tone: "muted", dot: "ring" },
  failed: { tone: "destructive", dot: "solid" },
};

/** The pill of a destroyed sandbox. */
export const SANDBOX_DESTROYED_PILL: SandboxStatusPill = {
  word: sandboxRowStateWord({ state: "destroyed", updating: false }),
  ...STATE_LOOK.destroyed,
};

/** What ended a sandbox: the operation that destroyed it, and the idle period it had. */
export interface SandboxEnd {
  readonly cause: string;
  /** The member who destroyed it; `null` when the system did. */
  readonly actor: SandboxMember | null;
  readonly idleMinutes: number | null;
}

/**
 * `Destroyed`, and beside it what ended the sandbox in the words an ended
 * task sandbox has: `By you`, `After 30 idle minutes`. `Destroyed` alone
 * where the end is not known or has no words.
 */
export function sandboxDestroyedPills(
  end: SandboxEnd | null,
  viewerUserId: string | null,
): readonly SandboxStatusPill[] {
  const cause =
    end === null
      ? ""
      : taskSandboxEndCause({
          cause: end.cause,
          actor:
            end.actor === null
              ? null
              : facingMemberName(end.actor, viewerUserId),
          idleMinutes: end.idleMinutes,
        });
  return cause.length === 0
    ? [SANDBOX_DESTROYED_PILL]
    : [
        SANDBOX_DESTROYED_PILL,
        { word: sentenceCase(cause), tone: "muted", dot: "none" },
      ];
}

/**
 * The pill of a sandbox whose row was kept through a failed read: its state
 * may have moved since, so none is stated.
 */
export const SANDBOX_STATUS_UNAVAILABLE_PILL: SandboxStatusPill = {
  word: "Status unavailable",
  tone: "muted",
  dot: "none",
};

/** The state alone: its word, its colour and its dot. */
export function sandboxStatePill(
  summary: Pick<
    SandboxSummary,
    "state" | "updating" | "capacityWait" | "wakeOperationId"
  >,
): SandboxStatusPill {
  if (sandboxCapacityWait(summary) !== null)
    return { word: WAITING_FOR_CAPACITY, tone: "info", dot: "pulse" };
  return summary.updating
    ? { word: sandboxRowStateWord(summary), tone: "info", dot: "pulse" }
    : { word: sandboxRowStateWord(summary), ...STATE_LOOK[summary.state] };
}

/**
 * The pill beside the state of a frozen sandbox, `null` for one that is not:
 * `Out of credits`, or that its team stopped paying.
 */
export function sandboxFrozenPill(
  summary: Pick<SandboxSummary, "state" | "frozen">,
  payerLost: boolean,
): SandboxStatusPill | null {
  const word = sandboxFrozenWord(summary, payerLost);
  return word === null ? null : { word, tone: "warning", dot: "solid" };
}

/**
 * The state's pill, and beside it why a frozen sandbox cannot run: frozen is a
 * condition shown next to the state, never a state of its own.
 */
export function sandboxStatusPills(
  summary: Pick<
    SandboxSummary,
    "state" | "updating" | "frozen" | "capacityWait" | "wakeOperationId"
  >,
  payerLost: boolean,
): readonly SandboxStatusPill[] {
  const state = sandboxStatePill(summary);
  const frozen = sandboxFrozenPill(summary, payerLost);
  return frozen === null ? [state] : [state, frozen];
}

/**
 * How long: since `creatingSince` while the sandbox comes up (`null` where
 * the surface has no start to count from), since it last became awake while
 * it is awake, and nothing once it rests: a rested sandbox shows no total.
 */
export function sandboxStatusTimer(
  summary: Pick<SandboxSummary, "state" | "lastTransitionAt">,
  creatingSince: number | null,
): SandboxStatusTimer | null {
  if (summary.state === "creating") {
    return creatingSince === null
      ? null
      : { since: creatingSince, resolution: "seconds" };
  }
  return summary.state === "awake"
    ? { since: summary.lastTransitionAt, resolution: "minutes" }
    : null;
}

/** `Linux`, `4 vCPU`, `8 GB`: what the sandbox is, known from its creation. */
export function sandboxShapeTags(shape: {
  readonly os: SandboxOs;
  readonly cpus: number;
  readonly memoryMb: number;
}): readonly string[] {
  return [
    sandboxOsLabel(shape.os),
    `${shape.cpus} vCPU`,
    formatMemory(shape.memoryMb),
  ];
}

/**
 * Whether the sandbox's idle clock runs, or will once it is up: awake or on
 * its way up, and an agent's own sandbox that failed, whose idle period
 * starts at the failure. Nothing suspends or destroys a sandbox for idleness
 * while it rests, moves to rest or goes.
 */
export function sandboxIdleClockRuns(
  summary: Pick<SandboxSummary, "state" | "burst">,
): boolean {
  switch (summary.state) {
    case "awake":
    case "creating":
    case "resuming":
    case "starting":
      return true;
    case "failed":
      return summary.burst;
    default:
      return false;
  }
}

/**
 * What the sandbox does when idle, as a tag, while its idle clock runs: it
 * suspends, a failed agent's sandbox destroys itself, and a setup build's is
 * removed when its build ends.
 * `idleMinutes` is the period in effect, the row's own or else its
 * configuration's default. A build's lifetime needs no period and survives
 * a failed start even when the sandbox is kept.
 */
export function sandboxIdleTag(
  summary: Pick<
    SandboxSummary,
    "os" | "burst" | "kind" | "state" | "setupBuild"
  >,
  idleMinutes: number | null,
): string | null {
  if (summary.kind === "automation" || summary.os === "macos") return null;
  const kind = sandboxIdleKind(summary);
  const runs = sandboxIdleClockRuns(summary);
  if (kind === "setup-build")
    return runs || summary.state === "failed" ? SETUP_BUILD_REMOVAL_LINE : null;
  if (!runs || idleMinutes === null) return null;
  return kind === "destroys"
    ? sentenceCase(burstIdleShortLine(idleMinutes))
    : idleLine(idleMinutes);
}

/** A destroyed or failed sandbox reads quieter. */
export function sandboxStatusQuiet(state: HostSandboxState): boolean {
  return state === "destroyed" || state === "failed";
}

/** The wake Settings offers a resting sandbox: Start for a stopped one. */
export type SandboxCardWake = "resume" | "start";

export interface SandboxCardOffer {
  readonly open: boolean;
  /** Stop for an unconfigured guest, Suspend for other awake sandboxes. */
  readonly rest: "suspend" | "stop" | null;
  readonly wake: SandboxCardWake | null;
  readonly destroy: boolean;
}

/**
 * Settings gave this awake sandbox no rest of its own (a setup build's, which
 * gets no Keep): the card keeps the Suspend it offers for Keep.
 */
function keepWithheld(
  summary: SandboxSummary,
  actions: SandboxRowActions,
): boolean {
  return (
    summary.os !== "macos" &&
    actions.primary === null &&
    summary.state === "awake" &&
    !summary.frozen &&
    awakePrimaryAction(summary) === null
  );
}

/**
 * The card has room for one rest action. It follows Settings' primary
 * Suspend, offers Suspend in place of Keep (even when withheld), and keeps
 * Stop when the guest is unconfigured. The extra Suspend in the failed
 * setup menu belongs to Settings alone.
 * `frozenOffersAddCredits` is Settings' own answer for the row: an
 * out-of-credits sandbox offers Resume only to someone who cannot add
 * credits.
 */
export function sandboxCardOffer(
  summary: SandboxSummary,
  frozenOffersAddCredits: boolean,
): SandboxCardOffer {
  const actions = sandboxRowActions({
    summary,
    unreachable: false,
    frozenOffersAddCredits,
    settingsFailed: false,
  });
  const offered = (action: SandboxRowAction): boolean =>
    actions.primary === action || actions.menu.includes(action);
  let rest: SandboxCardOffer["rest"] = null;
  if (
    actions.primary === "suspend" ||
    offered("keep") ||
    keepWithheld(summary, actions)
  )
    rest = "suspend";
  else if (offered("stop")) rest = "stop";
  let wake: SandboxCardOffer["wake"] = null;
  if (offered("resume")) wake = "resume";
  else if (offered("start")) wake = "start";
  return {
    open: summary.state !== "destroyed",
    rest,
    wake,
    destroy: offered("destroy"),
  };
}
