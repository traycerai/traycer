import {
  worktreeListAllForHostRequestSchemaV16,
  worktreeListAllForHostResponseSchemaV16,
} from "@traycer/protocol/host";
import type { WorktreeHostEntryV16 } from "@traycer/protocol/host";
import {
  WORKTREE_TIER_LABEL,
  classifyWorktreeTier,
  type WorktreeTier,
} from "@traycer-clients/shared/worktree/classify-worktree";
import {
  callHostRpc,
  parseUserInput,
  toAgentCliError,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { cliError, CLI_ERROR_CODES, toCliError } from "../runner/errors";
import { parsePositiveIntegerArg } from "../runner/parse-positive-integer-arg";
import type { CommandFn } from "../runner/runner";

// A client-side ask, not a guarantee: the host clamps page size by request mode
// (currently smaller for probed pages, larger for base pages). Over-asking is
// harmless because the loop trusts `nextCursor` until exhaustion.
const DEFAULT_WORKTREE_LIST_PAGE_LIMIT = 32;

/**
 * One listing row: the raw enriched host entry plus the evidence tier computed
 * by the shared classifier (`classifyWorktreeTier` - the exact function behind
 * the Settings ▸ Worktrees pills, so CLI and GUI can never disagree). `tier` is
 * `null` when `--include-activity` was not passed: the activity probes are what
 * feed the greens, so classifying unprobed entries would misread every worktree
 * as Review. Null mirrors the probe-skipped semantics of the other fields.
 */
export type WorktreeListRow = WorktreeHostEntryV16 & {
  readonly tier: WorktreeTier | null;
};

export interface WorktreeListCommandOpts {
  // `--include-activity`: opt into the host's per-worktree git probes
  // (`lastActivityAt`, `branchStatus`). Off by default so the listing stays
  // cheap; the housekeeping skill turns it on to classify staleness. `owners`
  // and `createdAt` are returned either way.
  readonly includeActivity: boolean;
  readonly cursor: string | null;
  readonly limit: string | null;
}

interface WorktreeListPage {
  readonly worktrees: WorktreeListRow[];
  readonly nextCursor: string | null;
}

/**
 * `traycer worktree list` - host-wide listing of every Traycer-managed
 * worktree under `~/.traycer/worktrees/`. Calls `worktree.listAllForHost` at
 * the CANONICAL v1.6 contract; the request carries `includeActivity`, so a
 * v1.0 host is bridged up transparently (enriched fields default to empty
 * `owners` / `null` timestamps). Human mode renders a scannable table;
 * `--json` hands the enriched entries to the caller (the skill), each carrying
 * the shared classifier's computed `tier` (null without `--include-activity`).
 *
 * The canonical parse is load-bearing, not tidiness. This read used to decode
 * the v1.4 response, and Zod strips unknown keys, so two facts a current host
 * sends were dropped before anything saw them:
 *
 *   - `gitUnreadable` (v1.6) - git cannot resolve the repository the worktree's
 *     gitlink points at, so its branch and `uncommittedCount` are placeholders.
 *     `classifyWorktreeTier` reads it at rung 1b and returns `review`
 *     specifically so such a row does NOT read as an fs-only cleanup. Stripped,
 *     the row fell through to rung 2 (`!gitRemovable`) and rendered `Orphaned`,
 *     whose whole meaning is "forced cleanup, nothing to lose" - the one
 *     reading the ladder is written to prevent, and the `traycer-housekeeping`
 *     skill takes `tier` verbatim.
 *   - `presence` (v1.5) - never consumed here, but it is part of the `--json`
 *     contract the skill reads.
 *
 * The classifier tolerates the field's absence (older hosts omit it), which is
 * why the loss was silent rather than a parse failure.
 */
export function buildWorktreeListCommand(
  opts: WorktreeListCommandOpts,
): CommandFn {
  return async () => {
    const explicitPaging = opts.limit !== null;
    const explicitLimit = parseWorktreeListLimit(opts.limit);

    if (explicitPaging) {
      const page = await requestWorktreeListPage(
        opts.includeActivity,
        opts.cursor,
        explicitLimit,
      );
      return {
        data: { worktrees: page.worktrees, nextCursor: page.nextCursor },
        human: formatWorktreeListTable(
          page.worktrees,
          opts.includeActivity,
          page.nextCursor,
        ),
        exitCode: 0,
      };
    }

    const worktrees: WorktreeListRow[] = [];
    let cursor: string | null = opts.cursor;

    while (true) {
      let page: WorktreeListPage;
      try {
        page = await requestWorktreeListPage(
          opts.includeActivity,
          cursor,
          DEFAULT_WORKTREE_LIST_PAGE_LIMIT,
        );
      } catch (err) {
        throw worktreeListResumeError(err, worktrees, cursor);
      }

      worktrees.push(...page.worktrees);
      if (page.nextCursor === null) {
        return {
          data: { worktrees, nextCursor: null },
          human: formatWorktreeListTable(worktrees, opts.includeActivity, null),
          exitCode: 0,
        };
      }
      cursor = page.nextCursor;
    }
  };
}

export function parseWorktreeListLimit(value: string | null): number | null {
  if (value === null) return null;
  const limit = parsePositiveIntegerArg(value);
  if (limit !== null) return limit;
  throw cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message: "traycer worktree list: --limit must be a positive integer.",
    details: { limit: value },
    exitCode: 1,
  });
}

async function requestWorktreeListPage(
  includeActivity: boolean,
  cursor: string | null,
  limit: number | null,
): Promise<WorktreeListPage> {
  const request = parseUserInput(worktreeListAllForHostRequestSchemaV16, {
    includeActivity,
    // The CLI is a paged-listing caller, never a GUI per-selection probe.
    activityPaths: null,
    cursor,
    limit,
    // CLI invocations are one-shot accuracy reads, so each page deliberately
    // awaits resolve-now instead of inheriting the GUI's cache-only poll path.
    forceRefresh: true,
  });
  const result = await toAgentCliError(
    callHostRpc("worktree.listAllForHost", request),
  );
  const parsed = parseCanonicalHostResponse(
    "worktree.listAllForHost",
    worktreeListAllForHostResponseSchemaV16,
    result,
  );
  return {
    worktrees: parsed.worktrees.map((entry) => ({
      ...entry,
      tier: includeActivity ? classifyWorktreeTier(entry) : null,
    })),
    nextCursor: parsed.nextCursor,
  };
}

function worktreeListResumeError(
  err: unknown,
  worktrees: ReadonlyArray<WorktreeListRow>,
  resumeCursor: string | null,
): Error {
  const cliErr = toCliError(err);
  const resumeHint =
    resumeCursor === null
      ? "retry the command to resume from the beginning"
      : `resume with --cursor ${resumeCursor}`;
  return cliError({
    code: cliErr.code,
    message: `${cliErr.message} Partial worktree rows are available; ${resumeHint}.`,
    details: {
      worktrees,
      resumeCursor,
    },
    exitCode: cliErr.exitCode,
  });
}

const COLUMNS = [
  "REPO",
  "BRANCH",
  "TIER",
  "IN-USE",
  "UNCOMMITTED",
  "LAST-ACTIVE",
  "OWNERS",
  "PATH",
] as const;

/**
 * Render the host-wide worktree listing as a fixed-width column table. Pure so
 * the layout is unit-testable without a host. `lastActivityAt` is `null`
 * whenever `--include-activity` was not passed (the host skips the git probes),
 * so the LAST-ACTIVE cell reads `-` and a trailing hint points at the flag.
 */
export function formatWorktreeListTable(
  worktrees: ReadonlyArray<WorktreeListRow>,
  includeActivity: boolean,
  nextCursor: string | null,
): string {
  if (worktrees.length === 0)
    return formatWorktreeListTailHints([], nextCursor);
  const rows = worktrees.map((entry) => [
    entry.repoLabel,
    entry.gitUnreadable === true
      ? entry.branch === null
        ? "unknown"
        : `${entry.branch} (partial)`
      : (entry.branch ?? "(detached)"),
    entry.tier === null ? "-" : WORKTREE_TIER_LABEL[entry.tier],
    entry.inUse ? "yes" : "no",
    entry.gitUnreadable === true
      ? entry.uncommittedCount === 0
        ? "unknown"
        : `${String(entry.uncommittedCount)} (partial)`
      : String(entry.uncommittedCount),
    formatLastActive(entry.lastActivityAt),
    String(entry.owners.length),
    entry.worktreePath,
  ]);
  const widths = COLUMNS.map((header, column) =>
    rows.reduce((max, row) => Math.max(max, row[column].length), header.length),
  );
  const renderRow = (cells: ReadonlyArray<string>): string =>
    cells
      .map((cell, column) =>
        // The final column (PATH) is left unpadded so a long path never trails
        // a wall of spaces.
        column === COLUMNS.length - 1 ? cell : cell.padEnd(widths[column]),
      )
      .join("  ")
      .trimEnd();
  const lines = [renderRow(COLUMNS), ...rows.map(renderRow)];
  if (!includeActivity) {
    lines.push(
      "",
      "Pass --include-activity for last-active timestamps, branch status, and the computed tier.",
    );
  }
  return formatWorktreeListTailHints(lines, nextCursor);
}

function formatWorktreeListTailHints(
  lines: ReadonlyArray<string>,
  nextCursor: string | null,
): string {
  const outputLines =
    lines.length === 0 ? ["No Traycer-managed worktrees found."] : [...lines];
  if (nextCursor !== null) {
    outputLines.push(
      "",
      `More worktrees available - resume with --cursor ${nextCursor}.`,
    );
  }
  return outputLines.join("\n");
}

/**
 * Format a derived `lastActivityAt` for the table. The host may hand back a
 * seconds- or milliseconds-based epoch (reflog `%ct` is seconds, binding
 * `updatedAt` is JS `Date.now()` ms); normalise a plainly-seconds value up to
 * ms before formatting so a real timestamp never renders as 1970. `null`
 * (probe skipped or no signal) renders as `-`.
 */
function formatLastActive(lastActivityAt: number | null): string {
  if (lastActivityAt === null) return "-";
  const ms = lastActivityAt < 1e12 ? lastActivityAt * 1000 : lastActivityAt;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toISOString().slice(0, 10);
}
