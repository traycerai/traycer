import { toast } from "sonner";
import {
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxDestroyBatchGuard } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import type { SandboxPatchOutcome } from "@/hooks/sandboxes/use-sandbox-patch-mutation";
import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  SANDBOX_DESTROYING,
  SANDBOX_FAILED_TO_START,
  formatSandboxDate,
  sandboxLiveSessionsLine,
  sandboxSessionKindNames,
  sandboxStateAwake,
  type SandboxRowStatus,
  type SandboxSessionReport,
  sandboxFrozenWord,
} from "@/lib/sandboxes/sandbox-row-lines";
import { alreadyDestroyedLine } from "@/lib/sandboxes/sandbox-strings";

/** The sentences and helpers of `sandbox-confirm-dialogs.tsx`, kept apart so
 * that file exports components only. */

export const SANDBOX_SESSIONS_CAPTION =
  "Known running agents and Task terminals. Other sessions may also be interrupted.";

const MS_PER_MINUTE = 60_000;

const VERB_DONE: Record<SandboxLifecycleVerb, string> = {
  suspend: "Suspended",
  resume: "Resumed",
  stop: "Stopped",
  start: "Started",
};

const VERB_MOVING: Record<SandboxLifecycleVerb, string> = {
  suspend: "Suspending",
  resume: "Resuming",
  stop: "Stopping",
  start: "Starting",
};

/**
 * The verb whose done word names the state the row reached, which need not
 * be the one pressed: a suspend that joined a stop lands `stopped`.
 */
function verbReached(
  pressed: SandboxLifecycleVerb,
  state: HostSandboxState | null,
): SandboxLifecycleVerb {
  switch (state) {
    case "suspended":
      return "suspend";
    case "stopped":
      return "stop";
    default:
      return pressed;
  }
}

/** Says where a lifecycle verb left the sandbox. */
export function toastSandboxVerbOutcome(
  verb: SandboxLifecycleVerb,
  outcome: SandboxVerbOutcome,
  name: string,
): void {
  if (outcome.kind === "settled") {
    toast.success(`${VERB_DONE[verbReached(verb, outcome.state)]} ${name}`);
  } else if (outcome.kind === "moving") {
    toast.info(`${VERB_MOVING[verb]} ${name}…`);
  }
}

export const NOTHING_IS_RUNNING_ON_IT = "Nothing is running on it.";

/**
 * The Destroy sentence's first clause: `Destroying ends 1 agent and
 * 2 terminals.` from the live split, or that nothing runs on a sandbox whose
 * processes have ended (`runsNothing`) or whose live count is zero. It names
 * other members' agents only when the live list holds one: the host sends an
 * agent's task only to its owner, and every agent runs in a task, so an
 * agent with no task is another member's.
 */
export function sandboxDestroySessionsSentence(
  report: SandboxSessionReport,
  runsNothing: boolean,
): string {
  if (runsNothing) return NOTHING_IS_RUNNING_ON_IT;
  const others =
    report.kind === "live" &&
    report.sessions.agents.some((agent) => agent.taskId === null)
      ? ", including other members' running agents."
      : ".";
  if (report.kind === "live") {
    if (report.count === 0) return NOTHING_IS_RUNNING_ON_IT;
    const kinds = sandboxSessionKindNames(report);
    if (kinds.length > 0) {
      return `Destroying ends ${kinds.join(" and ")}${others}`;
    }
    const noun = report.count === 1 ? "session" : "sessions";
    return `Destroying ends ${report.count} running ${noun}${others}`;
  }
  return `Destroying ends every running session${others}`;
}

/**
 * The Stop dialog's destroy date: `Destroyed on Oct 26 at 10:36 unless
 * started.` counted from now, or `null` on a sandbox kept until destroyed
 * (`0` is never, as the server spells it).
 */
export function sandboxStopDestroySentence(
  restingMinutes: number | null,
  now: number,
): string | null {
  if (restingMinutes === null || restingMinutes === 0) return null;
  return `Destroyed on ${formatSandboxDate(now + restingMinutes * MS_PER_MINUTE, true)} unless started.`;
}

/**
 * What the typed confirmation still needs: `null` once the name matches, an
 * empty reason while nothing is typed (confirm disabled, no sentence), and
 * the instruction once something is typed.
 */
export function sandboxTypedNameReason(
  typed: string,
  name: string,
): string | null {
  if (typed.trim() === name) return null;
  return typed.length === 0 ? "" : `Type ${name} below to destroy it.`;
}

/**
 * The Never preview, three whole sentences: `kept until you destroy it` is
 * a mid-sentence clause elsewhere, so it is not reused here.
 */
const KEPT_FOREVER_PREVIEW =
  "Kept until you destroy it. Never applies to idle cleanup. Out-of-credit sandboxes are deleted after 30 days.";

/** The resting period's preview: the date a save from now would set. */
export function sandboxRestingPreview(
  minutes: number | null,
  now: number,
): string {
  if (minutes === null) {
    return KEPT_FOREVER_PREVIEW;
  }
  if (Number.isNaN(minutes)) return "";
  return `Destroyed on ${formatSandboxDate(now + minutes * MS_PER_MINUTE, true)} if it's suspended or stopped from now on.`;
}

// ── A batch of ticked sandboxes ─────────────────────────────────────────────

/**
 * How a ticked sandbox is destroyed, by what the dialog showed of it as it
 * opened and shows of it now. It goes awake only if it is shown awake now, so
 * nothing that starts on it unseen is lost.
 */
export function sandboxBatchGuardOf(
  opened: SandboxSummary,
  now: SandboxSummary,
): SandboxDestroyBatchGuard {
  if (shownAtRest(opened)) return "idle";
  const awake = sandboxStateAwake(now.state);
  if (opened.frozen || now.frozen)
    return awake ? "out-of-credits" : "out-of-credits-asleep";
  if (shownAtRest(now)) return "idle";
  return awake ? "none" : "not-awake";
}

function shownAtRest({ frozen, state }: SandboxSummary): boolean {
  return (
    !frozen &&
    (state === "suspended" || state === "stopped" || state === "failed")
  );
}

/** One ticked sandbox's line in the confirmation. */
export interface SandboxBatchTargetLine {
  readonly dot: SandboxRowStatus["dot"];
  readonly text: string;
  /**
   * The sessions running now that destroying it ends; `null` where the app
   * cannot tell. What a suspended sandbox keeps in memory is not running.
   */
  readonly ends: number | null;
}

/**
 * A ticked sandbox as it is now, by its raw state: one that is out of credits
 * can still be awake. `current` is `null` once it has left the list.
 */
export function sandboxBatchTargetLine(
  current: SandboxSummary | null,
  payerLost: boolean,
  guard: SandboxDestroyBatchGuard,
  report: SandboxSessionReport,
): SandboxBatchTargetLine {
  const line = targetLineNow(current, payerLost, report);
  // It is left as it is unless it still rests.
  return guard === "idle" ? { ...line, ends: 0 } : line;
}

export const SANDBOX_BATCH_DESTROYING: SandboxBatchTargetLine = {
  dot: "moving",
  text: SANDBOX_DESTROYING,
  ends: 0,
};

const CANT_TELL: SandboxBatchTargetLine = {
  dot: "warning",
  text: "Can't tell what is running",
  ends: null,
};

const LINE_OF_STATE: Record<
  Exclude<HostSandboxState, "awake">,
  SandboxBatchTargetLine
> = {
  creating: { dot: "moving", text: "Still being created", ends: 0 },
  // Awake a moment ago or a moment from now, and read in neither.
  suspending: CANT_TELL,
  stopping: CANT_TELL,
  resuming: CANT_TELL,
  starting: CANT_TELL,
  suspended: resting(hostSandboxStateWord("suspended")),
  stopped: resting(hostSandboxStateWord("stopped")),
  released: resting(hostSandboxStateWord("released")),
  failed: { dot: "failed", text: SANDBOX_FAILED_TO_START, ends: 0 },
  destroying: SANDBOX_BATCH_DESTROYING,
  destroyed: resting("Already destroyed"),
};

function resting(text: string): SandboxBatchTargetLine {
  return { dot: "resting", text, ends: 0 };
}

function targetLineNow(
  current: SandboxSummary | null,
  payerLost: boolean,
  report: SandboxSessionReport,
): SandboxBatchTargetLine {
  if (current === null) return LINE_OF_STATE.destroyed;
  if (current.state === "awake") {
    if (report.kind !== "live") return CANT_TELL;
    return {
      dot: "awake",
      text: sandboxLiveSessionsLine(report.count),
      ends: report.count,
    };
  }
  const frozenWord = sandboxFrozenWord(current, payerLost);
  if (current.state === "suspended" && frozenWord !== null)
    return { dot: "warning", text: frozenWord, ends: 0 };
  return LINE_OF_STATE[current.state];
}

/**
 * What destroying the batch ends, from each target's own `ends`: `null` when
 * nothing runs, and a number only when every one of them is known.
 */
export function sandboxBatchEnds(
  ends: readonly (number | null)[],
): string | null {
  if (ends.includes(null)) {
    return `every session running on ${ends.length === 1 ? "it" : "them"}`;
  }
  const sessions = ends.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  if (sessions === 0) return null;
  return sessions === 1 ? "1 running session" : `${sessions} running sessions`;
}

const DESTROY_WORD = "destroy";

/** Whether the word the batch asks for is typed. */
export function sandboxDestroyWordTyped(typed: string): boolean {
  return typed.trim().toLowerCase() === DESTROY_WORD;
}

/** Says the row went before the patch landed. */
export function toastSandboxPatchOutcome(
  outcome: SandboxPatchOutcome,
  name: string,
): void {
  if (outcome === "gone") {
    toast.info(alreadyDestroyedLine(name));
  }
}
