import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxDisplayState } from "@/hooks/sandboxes/sandbox-press-labels";
import {
  sandboxStatePill,
  type SandboxStatusPill,
} from "@/lib/sandboxes/sandbox-status-row";

/**
 * The sandboxes one chat's agent created, as the dock's Sandboxes member
 * lists them.
 *
 * `createdByAgentId` is the creating chat's id, and a chat id is not unique
 * across tasks, so only a row that names this task is this chat's: a row that
 * names none could be another task's, and its actions would act on it. A
 * destroyed row is gone; a failed one stays until it is destroyed.
 *
 * Oldest first, so a row keeps its place while the agent creates more.
 *
 * `list` is the app's sandbox list as it last answered. Before any answer
 * (`undefined`) and on a build that cannot read it (`null`) this is empty,
 * which the dock reads as nothing to draw.
 */
export function chatAgentSandboxes(
  list: SandboxListResponse | null | undefined,
  epicId: string,
  chatId: string,
): ReadonlyArray<SandboxSummary> {
  if (list === null || list === undefined) return NO_SANDBOXES;
  const own = list.sandboxes.filter(
    (sandbox) =>
      sandbox.createdByAgentId === chatId &&
      sandbox.createdByTaskId === epicId &&
      sandbox.state !== "destroyed",
  );
  if (own.length === 0) return NO_SANDBOXES;
  return own.sort(
    (left, right) =>
      left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  );
}

/** One shared empty list, so a chat with no sandbox never re-renders its dock. */
const NO_SANDBOXES: ReadonlyArray<SandboxSummary> = [];

export interface ChatAgentSandboxCounts {
  readonly total: number;
  readonly awake: number;
  /** Rows between two states: creating, waking, coming to rest, going. */
  readonly moving: number;
}

export function chatAgentSandboxCounts(
  sandboxes: ReadonlyArray<SandboxSummary>,
): ChatAgentSandboxCounts {
  let awake = 0;
  let moving = 0;
  for (const sandbox of sandboxes) {
    if (sandbox.state === "awake") awake += 1;
    else if (isMoving(sandbox.state)) moving += 1;
  }
  return { total: sandboxes.length, awake, moving };
}

export interface ChatAgentSandboxStateCount {
  readonly pill: SandboxStatusPill;
  readonly count: number;
}

/** Awake first, then the way down to rest and out. */
const STATE_ORDER: ReadonlyArray<SandboxSummary["state"]> = [
  "awake",
  "creating",
  "resuming",
  "starting",
  "suspending",
  "suspended",
  "stopping",
  "stopped",
  "released",
  "destroying",
  "destroyed",
  "failed",
];

/**
 * How many of the chat's sandboxes are in each state, each in its row's
 * pill: the header's `2 awake · 1 suspended`. Rows are grouped by the word
 * their pill says, so the header and the rows under it cannot name a state
 * differently.
 */
export function chatAgentSandboxStateCounts(
  sandboxes: ReadonlyArray<SandboxSummary>,
): ReadonlyArray<ChatAgentSandboxStateCount> {
  const byWord = new Map<
    string,
    { pill: SandboxStatusPill; count: number; rank: number }
  >();
  for (const sandbox of sandboxes) {
    const pill = sandboxStatePill(sandbox);
    const seen = byWord.get(pill.word);
    if (seen === undefined) {
      byWord.set(pill.word, {
        pill,
        count: 1,
        rank: STATE_ORDER.indexOf(
          sandboxDisplayState(sandbox) ?? sandbox.state,
        ),
      });
    } else {
      seen.count += 1;
    }
  }
  return [...byWord.values()]
    .sort((left, right) => left.rank - right.rank)
    .map(({ pill, count }) => ({ pill, count }));
}

function isMoving(state: SandboxSummary["state"]): boolean {
  switch (state) {
    case "creating":
    case "suspending":
    case "resuming":
    case "stopping":
    case "starting":
    case "destroying":
      return true;
    case "awake":
    case "suspended":
    case "stopped":
    case "destroyed":
    case "failed":
    case "released":
      return false;
  }
}

/**
 * The member's counts as words: `2 sandboxes, 1 awake`. The pill's tooltip
 * and its accessible name both say this, so what a pointer reads and what a
 * screen reader hears are the same count.
 */
export function chatAgentSandboxSummary(
  counts: ChatAgentSandboxCounts,
): string {
  const total = counts.total === 1 ? "1 sandbox" : `${counts.total} sandboxes`;
  return counts.awake === 0 ? total : `${total}, ${counts.awake} awake`;
}
