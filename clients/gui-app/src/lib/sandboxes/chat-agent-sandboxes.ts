import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

/**
 * The sandboxes one chat's agent created, as the dock's Sandboxes member
 * lists them.
 *
 * `createdByAgentId` is the creating chat's id, and a chat id is not unique
 * across tasks, so a row that names another task is another chat's. A row
 * that names no task is kept: a server from before `createdByTaskId` says
 * nothing about it. A destroyed row is gone; a failed one stays until it is
 * destroyed.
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
      (sandbox.createdByTaskId === null ||
        sandbox.createdByTaskId === epicId) &&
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
