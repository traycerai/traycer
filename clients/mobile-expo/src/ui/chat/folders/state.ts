import type {
  WorktreeBinding,
  WorktreeFolderIntent,
  WorktreeIntent,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { QueueEditSession } from "@/components/epic-canvas/renderers/use-queue-edit-workspace";
import { computeInEpicFolderMode } from "@/components/home/host-workspace-selector/compute-in-epic-folder-mode";
import {
  branchForSummary,
  FAILED_WORKTREE_LABEL,
  QUEUE_EDIT_FOLDERS_FIXED_NOTE,
  QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE,
  workspaceRunBranchLabel,
  workspaceRunBranchSourceLabel,
} from "@/components/home/host-workspace-selector/workspace-run-item";
import { effectiveMissingWorktreePaths } from "@/lib/composer/workspace-composer-availability";
import { bindingEntryToFolderIntent } from "@/lib/worktree/binding-to-intent";
import {
  buildDefaultBranchByPath,
  type DefaultBranchDescriptor,
  EMPTY_DEFAULT_BRANCH,
} from "@/lib/worktree/default-branch-name";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  chatActivityIndicator,
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  type ChatSessionState,
  dispatchedWorktreeIntentForDisplay,
  failedWorktreePathsForDisplay,
  mergeWorktreeIntentsForDisplay,
  seededWorktreeIntentForDisplay,
} from "@/stores/chats/chat-session-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  queueEditStagingKey,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { Chat, ChatSession, ComputerClient } from "../../../client";
import type { Remote } from "../../create/creation";
import { folderSummaries, type Read, useHostRead } from "../../create/read";
import { type FolderRow, worktreeSource } from "../../create/workspace/folders";
import { closedFieldKey, titleKind } from "../composer/access";
import { useChatState } from "../segments/cards/session";

/** An open chat's folders, or those of its queued message being edited. */
export interface FolderPlace {
  readonly computer: ComputerClient;
  /** The computer the chat runs on. */
  readonly hostId: string;
  readonly chat: Chat;
  readonly session: ChatSession;
  readonly edit: QueueEditSession | null;
}

export interface FolderState {
  readonly key: WorktreeStagingKey;
  readonly binding: WorktreeBinding | null;
  /** False until the chat has said which folders it has. */
  readonly known: boolean;
  /** Picks that wait for the next message. */
  readonly staged: WorktreeIntent | null;
  /** The pick each folder shows over its binding: staged, sent, or still owed. */
  readonly picks: ReadonlyMap<string, WorktreeFolderIntent>;
  readonly failed: readonly string[];
  readonly missing: readonly string[];
  /** A turn or its background work runs, so a pick waits for the next message. */
  readonly busy: boolean;
  readonly closed: boolean;
  /** Whether a queued message is being edited, whose folders these are. */
  readonly editing: boolean;
  /** No pick is taken: the chat's computer can't keep one with a queued edit. */
  readonly readOnly: boolean;
  /** Why folders can't be added or removed. */
  readonly locked: string | null;
}

const BACKGROUND_NOTE =
  "Wait for background tasks to complete before rebinding";

export function folderKey({
  hostId,
  session,
  edit,
}: Pick<FolderPlace, "hostId" | "session" | "edit">): WorktreeStagingKey {
  return edit === null
    ? {
        surface: "owner",
        hostId,
        epicId: session.epicId,
        ownerKind: "chat",
        ownerId: session.chatId,
      }
    : queueEditStagingKey(hostId, session.epicId, session.chatId, edit);
}

const hasTurn = (state: ChatSessionState) =>
  resolvedTurnStatus(state, composerTurnStatus(state.runStatus)) !== null;

const isBusy = (state: ChatSessionState) =>
  composerTurnStatus(state.runStatus) !== null ||
  hasTurn(state) ||
  chatActivityIndicator(state) === "turn";

function useIntent(key: string): WorktreeIntent | null {
  return useWorktreeIntentStagingStore(
    (state) => state.intentByKey[key] ?? null,
  );
}

export function useFolderState(place: FolderPlace): FolderState {
  const { session, hostId, edit, chat } = place;
  const key = useMemo(
    () => folderKey({ hostId, session, edit }),
    [hostId, session, edit],
  );
  const chatKey = useMemo(
    () => worktreeStagingKeyString(folderKey({ hostId, session, edit: null })),
    [hostId, session],
  );
  const staged = useIntent(worktreeStagingKeyString(key));
  const taken = useWorktreeIntentStagingStore(
    (state) => state.consumedForDispatchByKey[chatKey]?.clientActionId ?? null,
  );

  const binding = useChatState(session, (s) => s.worktreeBinding, null);
  const known = useChatState(session, (s) => s.snapshotLoaded, false);
  const delivery = useChatState(session, (s) => s.messageDelivery, null);
  const gone = useChatState(session, (s) => s.missingWorktreePaths, NONE);
  const carries = useChatState(
    session,
    (s) => s.queuedWorktreeIntentProtocolSupported,
    null,
  );
  const sent = useChatState(
    session,
    (s) =>
      dispatchedWorktreeIntentForDisplay(
        s.pendingActions,
        s.acceptedActions,
        taken,
      ),
    null,
  );
  const queued = useChatState(
    session,
    (s) => {
      const item = s.queue.items.find(
        (row) => row.queueItemId === edit?.queueItemId,
      );
      return item?.kind === "prompt" ? (item.worktreeIntent ?? null) : null;
    },
    null,
  );
  const turn = useChatState(session, hasTurn, false);
  const busy = useChatState(session, isBusy, false);
  const kind = titleKind(chat);
  const closed = useChatState(
    session,
    (s) => closedFieldKey(s, hostId, kind) !== "",
    false,
  );

  return useMemo(() => {
    const owed = seededWorktreeIntentForDisplay(delivery, binding);
    const beneath = edit === null ? sent : queued;
    const picks = new Map<string, WorktreeFolderIntent>();
    for (const intent of [
      mergeWorktreeIntentsForDisplay(owed?.intent ?? null, beneath),
      staged,
    ])
      for (const entry of intent?.entries ?? [])
        picks.set(entry.workspacePath, entry);
    const named = [staged, edit === null ? null : queued].flatMap((intent) =>
      (intent?.entries ?? []).map((entry) => entry.workspacePath),
    );
    return {
      key,
      binding,
      known,
      staged,
      picks,
      failed: failedWorktreePathsForDisplay(owed, beneath).filter(
        (path) =>
          !staged?.entries.some((entry) => entry.workspacePath === path),
      ),
      missing: effectiveMissingWorktreePaths(gone, new Set(named)),
      busy,
      closed,
      editing: edit !== null,
      readOnly: edit !== null && carries !== true,
      locked:
        edit !== null
          ? carries === false
            ? QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE
            : QUEUE_EDIT_FOLDERS_FIXED_NOTE
          : busy && !turn
            ? BACKGROUND_NOTE
            : null,
    };
  }, [
    key,
    binding,
    known,
    delivery,
    staged,
    sent,
    queued,
    gone,
    carries,
    busy,
    turn,
    closed,
    edit,
  ]);
}
const NONE: readonly string[] = [];

type Summary = WorktreeWorkspaceSummaryV15;

export interface BoundRows {
  readonly rows: readonly FolderRow[];
  readonly primary: FolderRow | null;
  readonly defaults: Readonly<Record<string, DefaultBranchDescriptor>>;
  readonly read: Read<unknown>;
  /** Asks the disk again, past the computer's own cache. */
  readonly refresh: () => Promise<void>;
}

/** The chat's own folders, never those of another chat in the task. */
export function useBoundRows(
  remote: Remote | null,
  state: FolderState,
  removing: ReadonlySet<string>,
): BoundRows {
  const { binding, picks, failed, missing, key, editing } = state;
  const entries = useMemo(
    () => [
      ...new Map(
        (binding?.entries ?? []).map((entry) => [entry.workspacePath, entry]),
      ).values(),
    ],
    [binding],
  );
  const paths = useMemo(
    () => entries.map((entry) => entry.workspacePath),
    [entries],
  );
  const question = useMemo(
    () =>
      paths.length === 0
        ? null
        : { workspacePaths: paths, scriptRefs: [], forceRefresh: false },
    [paths],
  );
  const read = useHostRead(folderSummaries, remote, question);
  const summaries = useSettled(read.data?.workspaces ?? NO_SUMMARIES, paths);

  const suspend = useWorktreeIntentStagingStore(
    (store) => store.setSuspendedWorkspacePaths,
  );
  useLayoutEffect(() => {
    suspend(
      key,
      paths.filter(
        (path) =>
          !read.data?.workspaces.some(
            (item) => item.workspacePath === path && item.resolvedAt !== null,
          ),
      ),
    );
  }, [suspend, key, paths, read.data]);

  const prefix = useSettingsStore((store) => store.worktreeBranchPrefix);
  const defaults = useMemo(() => {
    const git = [...summaries.values()].filter((item) => item.isGitRepo);
    return buildDefaultBranchByPath(git, git.length > 1, prefix);
  }, [summaries, prefix]);

  const rows = useMemo<readonly FolderRow[]>(
    () =>
      entries.map((entry) => {
        const path = entry.workspacePath;
        const summary = summaries.get(path) ?? null;
        const pick = picks.get(path) ?? null;
        const repo = summary?.repoIdentifier ?? entry.repoIdentifier;
        const intent =
          pick ?? bindingEntryToFolderIntent(entry, repo, entry.isPrimary);
        const unnamed =
          editing && pick?.kind === "worktree" && pick.branch.name.length === 0;
        const { mode, label } = unnamed
          ? ({ mode: "worktree", label: "Worktree" } as const)
          : computeInEpicFolderMode({
              boundMode: entry.mode,
              boundBranch: entry.branch,
              visibleIntent: pick,
            });
        const current = branchForSummary(summary);
        const branch = defaults[path] ?? EMPTY_DEFAULT_BRANCH;
        return {
          path,
          name: workspaceFolderName(path),
          primary: entry.isPrimary,
          state:
            summary !== null
              ? summary.presence === "absent"
                ? "absent"
                : "ready"
              : read.error !== null
                ? "unread"
                : "loading",
          git: summary?.isGitRepo ?? false,
          location: intent?.kind ?? mode,
          branch:
            summary === null
              ? (entry.branch ?? label)
              : mode === "local"
                ? (current ?? label)
                : workspaceRunBranchLabel({
                    mode,
                    currentBranch: current,
                    currentIntent: intent,
                    diskWorktrees: summary.worktrees.filter((w) => !w.isMain),
                  }),
          source:
            intent?.kind === "import"
              ? worktreeSource(summary, intent.worktreePath)
              : workspaceRunBranchSourceLabel(intent),
          summary,
          intent,
          repo,
          newBranch: branch.name,
          prefixWarning: branch.warning,
          notice: failed.includes(path)
            ? FAILED_WORKTREE_LABEL
            : missing.includes(path)
              ? "This bound folder is missing on disk."
              : null,
          removing: removing.has(path),
        };
      }),
    [
      entries,
      summaries,
      picks,
      editing,
      defaults,
      failed,
      missing,
      removing,
      read.error,
    ],
  );
  const refresh = useCallback(async () => {
    if (remote !== null && question !== null)
      await folderSummaries.loadAs(
        remote,
        { ...question, forceRefresh: true },
        question,
      );
  }, [remote, question]);
  return {
    rows,
    primary: rows.find((row) => row.primary) ?? rows.at(0) ?? null,
    defaults,
    read,
    refresh,
  };
}
const NO_SUMMARIES: readonly Summary[] = [];

/**
 * What the disk last said of each folder. A computer that forgets an answer
 * says `resolvedAt: null`, which must not take back what it said before.
 */
function useSettled(
  live: readonly Summary[],
  paths: readonly string[],
): ReadonlyMap<string, Summary> {
  const [held, setHeld] = useState<ReadonlyMap<string, Summary>>(new Map());
  const [seen, setSeen] = useState({ live: NO_SUMMARIES, paths: NONE });
  if (seen.live === live && seen.paths === paths) return held;
  const next = new Map<string, Summary>();
  for (const path of paths) {
    const now = live.find((item) => item.workspacePath === path);
    const known =
      now !== undefined && now.resolvedAt !== null ? now : held.get(path);
    if (known !== undefined) next.set(path, known);
  }
  setSeen({ live, paths });
  setHeld(next);
  return next;
}
