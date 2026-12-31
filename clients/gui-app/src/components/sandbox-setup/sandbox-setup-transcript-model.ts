import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import type { OpenContentBlock } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { sandboxSetupRepositoryKey } from "./sandbox-setup-account";
import type { SandboxSetupTranscript } from "./sandbox-setup-transcript-context";
import type { ReactNode } from "react";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/**
 * The block that holds a version's card, or `null` where it is not among the
 * rows the chat has loaded.
 */
export function sandboxSetupCardBlockId(
  session: Pick<ChatSessionState, "messages" | "liveAssistantMessage">,
  versionId: string,
): string | null {
  const isCard = (block: OpenContentBlock) =>
    block.type === "tool_call" &&
    block.sandboxSetupProposal?.versionId === versionId;
  const live = session.liveAssistantMessage?.blocks.find(isCard);
  if (live !== undefined) return live.blockId;
  for (const message of session.messages) {
    if (message.role !== "assistant") continue;
    const block = message.blocks.find(isCard);
    if (block !== undefined) return block.blockId;
  }
  return null;
}

/**
 * Where the setup cards paint around the transcript's own rows. Cards that
 * follow a row (`afterWorktree`) render inside its list item, so they are
 * part of the height a hydrated row records. The placeholder that later
 * stands in for it reserves the row's last measured height and paints none of
 * them: that height holds them only if they were drawn at that measure.
 * Otherwise the row grows by their height once when it hydrates, and the list
 * holds the reader's position.
 */
interface SetupTranscriptRows {
  readonly header: ReactNode;
  readonly afterWorktree: {
    readonly rowKey: string;
    readonly content: ReactNode;
  } | null;
  /** The row the cards follow, for the next call's `lastWorktreeKey`. */
  readonly worktreeKey: string | null;
}

/**
 * Everything the drawn setup rows depend on, as plain values, so a caller can
 * keep one layout by identity across transcript commits that do not move it
 * (`sameSetupTranscriptLayout`) and draw it once per move.
 */
export interface SetupTranscriptLayout {
  readonly setup: SandboxSetupTranscript;
  /** Null while the row the cards follow is cold. */
  readonly cardsAt:
    | { readonly kind: "header" }
    | { readonly kind: "row"; readonly rowKey: string }
    | null;
  readonly failedRepositories: ReadonlySet<string>;
  /** The row the cards follow, for the next call's `lastWorktreeKey`. */
  readonly worktreeKey: string | null;
}

/**
 * `lastWorktreeKey` is the row the cards last followed. While that row is a
 * placeholder after every hydrated worktree row, the cards stay with it,
 * unpainted, instead of moving to the header or to an older worktree row. The
 * placeholder reserves the row's last measured height, which holds the cards
 * only if they were drawn at that measure; otherwise the row grows by the
 * cards' height once when it hydrates, and the list holds the reader's
 * position. Once that placeholder is gone, or is hydrated again, the cards go
 * to the newest hydrated worktree row.
 */
export function setupTranscriptLayout(
  rows: readonly TranscriptListRow[],
  setup: SandboxSetupTranscript,
  lastWorktreeKey: string | null,
): SetupTranscriptLayout {
  const worktreeIndex = rows.findLastIndex(
    (row) =>
      row.kind === "hydrated" &&
      row.model.segments.some((segment) => segment.kind === "setup-card"),
  );
  const coldIndex =
    lastWorktreeKey === null
      ? -1
      : rows.findIndex(
          (row) => row.kind === "placeholder" && row.key === lastWorktreeKey,
        );
  const coldWorktree = coldIndex > worktreeIndex;
  const worktree: TranscriptListRow | undefined =
    coldWorktree || worktreeIndex === -1 ? undefined : rows[worktreeIndex];
  return {
    setup,
    cardsAt: coldWorktree ? null : cardsPlace(worktree),
    failedRepositories: failedSetupRepositories(worktree, setup.binding),
    worktreeKey: coldWorktree ? lastWorktreeKey : (worktree?.key ?? null),
  };
}

function cardsPlace(
  worktree: TranscriptListRow | undefined,
): NonNullable<SetupTranscriptLayout["cardsAt"]> {
  if (worktree === undefined) return { kind: "header" };
  return { kind: "row", rowKey: worktree.key };
}

/** Whether `next` draws exactly what `held` drew. */
export function sameSetupTranscriptLayout(
  held: SetupTranscriptLayout | null,
  next: SetupTranscriptLayout | null,
): boolean {
  if (held === null || next === null) return held === next;
  return (
    held.setup === next.setup &&
    held.worktreeKey === next.worktreeKey &&
    sameCardsPlace(held.cardsAt, next.cardsAt) &&
    sameRepositories(held.failedRepositories, next.failedRepositories)
  );
}

function sameCardsPlace(
  a: SetupTranscriptLayout["cardsAt"],
  b: SetupTranscriptLayout["cardsAt"],
): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "header" || b.kind === "header") return a.kind === b.kind;
  return a.rowKey === b.rowKey;
}

function sameRepositories(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  return a.size === b.size && [...a].every((repo) => b.has(repo));
}

export function setupTranscriptRows(
  layout: SetupTranscriptLayout,
): SetupTranscriptRows {
  const { cardsAt, setup } = layout;
  const content =
    cardsAt === null ? null : setup.cards(layout.failedRepositories);
  return {
    header: cardsAt?.kind === "header" ? content : null,
    afterWorktree:
      cardsAt?.kind === "row" ? { rowKey: cardsAt.rowKey, content } : null,
    worktreeKey: layout.worktreeKey,
  };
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
