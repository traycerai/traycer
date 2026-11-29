import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { sandboxSetupRepositoryKey } from "./sandbox-setup-account";
import type { SandboxSetupTranscript } from "./sandbox-setup-transcript-context";
import type { ReactNode } from "react";
import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/**
 * Where the setup rows paint around the transcript's own. A row's extras
 * (`afterWorktree`, `beforeRows`) render inside its list item, so they are
 * part of the height a hydrated row records; the placeholder that later
 * stands in for it reserves that height and paints none of them.
 */
interface SetupTranscriptRows {
  readonly header: ReactNode;
  readonly afterWorktree: {
    readonly rowKey: string;
    readonly content: ReactNode;
  } | null;
  /** The hydrated row the cards follow, for the next call's `lastWorktreeKey`. */
  readonly worktreeKey: string | null;
  readonly beforeRows: ReadonlyMap<string, readonly SandboxSetupToolSwitch[]>;
  readonly footer: readonly SandboxSetupToolSwitch[];
}

const EMPTY_ROWS: SetupTranscriptRows = {
  header: null,
  afterWorktree: null,
  worktreeKey: null,
  beforeRows: new Map(),
  footer: [],
};

/**
 * `lastWorktreeKey` is the row the cards last followed. While that row is a
 * placeholder the cards stay with it, unpainted, instead of moving to the
 * header: its reserved height already holds them.
 */
export function setupTranscriptRows(
  rows: readonly TranscriptListRow[],
  setup: SandboxSetupTranscript,
  lastWorktreeKey: string | null,
): SetupTranscriptRows {
  const { cards, toolSwitches, binding } = setup;
  if (cards === null && toolSwitches.length === 0) return EMPTY_ROWS;
  const worktree =
    cards === null
      ? undefined
      : rows.findLast(
          (row) =>
            row.kind === "hydrated" &&
            row.model.segments.some((segment) => segment.kind === "setup-card"),
        );
  const content = cards?.(failedSetupRepositories(worktree, binding)) ?? null;
  const switches = placeToolSwitches(rows, toolSwitches);
  const coldWorktree =
    worktree === undefined &&
    lastWorktreeKey !== null &&
    rows.some(
      (row) => row.kind === "placeholder" && row.key === lastWorktreeKey,
    );
  return {
    header: worktree === undefined && !coldWorktree ? content : null,
    afterWorktree:
      worktree === undefined ? null : { rowKey: worktree.key, content },
    worktreeKey: worktree?.key ?? (coldWorktree ? lastWorktreeKey : null),
    ...switches,
  };
}

function placeToolSwitches(
  rows: readonly TranscriptListRow[],
  toolSwitches: readonly SandboxSetupToolSwitch[],
): Pick<SetupTranscriptRows, "beforeRows" | "footer"> {
  const pending = [
    ...new Map(
      toolSwitches.map((update) => [update.switchId, update]),
    ).values(),
  ].sort((a, b) => a.createdAt - b.createdAt);
  const beforeRows = new Map<string, SandboxSetupToolSwitch[]>();
  let next = 0;
  for (const row of rows) {
    const createdAt =
      row.kind === "hydrated" ? row.model.createdAt : row.entry?.createdAt;
    if (createdAt === undefined) continue;
    const start = next;
    while (next < pending.length && pending[next].createdAt <= createdAt)
      next += 1;
    if (next !== start) beforeRows.set(row.key, pending.slice(start, next));
    if (next === pending.length) break;
  }
  return { beforeRows, footer: pending.slice(next) };
}

function failedSetupRepositories(
  worktree: TranscriptListRow | undefined,
  binding: WorktreeBinding | null,
): ReadonlySet<string> {
  const failed = new Set<string>();
  if (worktree?.kind !== "hydrated") return failed;
  for (const segment of worktree.model.segments) {
    if (segment.kind !== "setup-card" || !segment.model.isActive) continue;
    for (const workspace of segment.model.workspaces) {
      if (workspace.state !== "failed") continue;
      const entry = binding?.entries.find(
        (candidate) =>
          candidate.workspacePath === workspace.workspacePath &&
          candidate.worktreePath === workspace.worktreePath,
      );
      const repo =
        entry?.repoIdentifier ?? workspace.retryFolderIntent?.repoIdentifier;
      if (repo !== undefined && repo !== null)
        failed.add(sandboxSetupRepositoryKey(repo));
    }
  }
  return failed;
}
