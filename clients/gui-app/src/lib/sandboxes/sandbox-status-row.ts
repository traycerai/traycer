import {
  HOST_FROZEN_WORD,
  sandboxRowStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxMember,
  SandboxOs,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import { facingMemberName } from "@/lib/sandboxes/sandbox-row-lines";
import {
  burstIdleShortLine,
  idleLine,
  sandboxOsLabel,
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
const SANDBOX_DESTROYED_PILL: SandboxStatusPill = {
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

/**
 * The state's pill, and `Out of credits` beside it on a frozen sandbox:
 * frozen is a condition shown next to the state, never a state of its own.
 */
export function sandboxStatusPills(
  summary: Pick<SandboxSummary, "state" | "updating" | "frozen">,
): readonly SandboxStatusPill[] {
  const state: SandboxStatusPill = summary.updating
    ? { word: sandboxRowStateWord(summary), tone: "info", dot: "pulse" }
    : { word: sandboxRowStateWord(summary), ...STATE_LOOK[summary.state] };
  return summary.frozen
    ? [state, { word: HOST_FROZEN_WORD, tone: "warning", dot: "solid" }]
    : [state];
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
 * What the sandbox does when idle, as a tag: an agent's own sandbox destroys
 * itself where a kept one suspends. `idleMinutes` is the period in effect,
 * the row's own or else its configuration's default; `null` (neither is
 * known) says nothing, since a period the app made up could be wrong.
 */
export function sandboxIdleTag(
  summary: Pick<SandboxSummary, "burst" | "kind">,
  idleMinutes: number | null,
): string | null {
  if (summary.kind === "automation" || idleMinutes === null) return null;
  return summary.burst
    ? sentenceCase(burstIdleShortLine(idleMinutes))
    : idleLine(idleMinutes);
}

function sentenceCase(line: string): string {
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** A destroyed or failed sandbox reads quieter and offers nothing. */
export function sandboxStatusQuiet(state: HostSandboxState): boolean {
  return state === "destroyed" || state === "failed";
}

export interface SandboxOpenStopOffer {
  readonly open: boolean;
  readonly stop: boolean;
}

export const SANDBOX_OFFERS_NOTHING: SandboxOpenStopOffer = {
  open: false,
  stop: false,
};

/**
 * What the row offers: Open on a sandbox that is awake or at rest, and Stop
 * on an awake one. A sandbox between two states, a destroyed one, a failed
 * one and one out of credits offer neither: nothing here can wake the last.
 */
export function sandboxOpenStopOffer(
  summary: Pick<SandboxSummary, "state" | "kind" | "frozen">,
): SandboxOpenStopOffer {
  if (summary.kind === "automation" || summary.frozen)
    return SANDBOX_OFFERS_NOTHING;
  switch (summary.state) {
    case "awake":
      return { open: true, stop: true };
    case "suspended":
    case "stopped":
      return { open: true, stop: false };
    default:
      return SANDBOX_OFFERS_NOTHING;
  }
}
