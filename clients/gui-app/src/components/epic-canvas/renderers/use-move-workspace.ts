import { useId, useMemo, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  WorktreeBindingEntry,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { readLastLiveChat } from "@/stores/chats/last-live-chat";
import {
  checkedOutBranch,
  moveIntent,
  moveRows,
  rowIntent,
  type MoveEdits,
  type MovePair,
  type MoveRow,
  type SourceFolder,
  type Summary,
} from "./move-folder-model";

type Client = HostClient<HostRpcRegistry>;
interface MoveWorkspaceInput {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly online: boolean;
  readonly targetHostId: string | null;
  readonly unavailable?: boolean;
}

export interface MoveWorkspace {
  readonly pairs: readonly MovePair[] | null;
  readonly needsUpdate: boolean;
  readonly target: Client | null;
  readonly intent: WorktreeIntent | undefined;
  readonly checking: boolean;
  readonly retry: (() => void) | null;
  readonly update: (changes: MoveEdits) => void;
  readonly preparing: boolean;
  readonly blocked: boolean;
  readonly prepare: (select: () => Promise<MoveEdits | null>) => Promise<void>;
}

function useBinding(
  client: Client | null,
  input: MoveWorkspaceInput,
  visit: string,
) {
  return useHostQuery({
    client,
    method: "worktree.getBinding",
    params: { epicId: input.epicId, ownerKind: "chat", ownerId: input.chatId },
    cacheKeyIdentity: [visit],
    options: {
      enabled: client !== null,
      poll: false,
      staleTime: Infinity,
      gcTime: 0,
    },
  });
}

function useSummaries(
  client: Client | null,
  workspacePaths: string[],
  visit: string,
) {
  const query = useHostQuery({
    client,
    method: "worktree.listByWorkspacePaths",
    params: { workspacePaths, scriptRefs: [], forceRefresh: true },
    cacheKeyIdentity: [visit],
    options: {
      enabled: client !== null && workspacePaths.length > 0,
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
    },
  });
  const byPath = new Map(
    query.data?.workspaces.map((w) => [w.workspacePath, w]),
  );
  const incomplete =
    query.isSuccess &&
    workspacePaths.some((path) => {
      const summary = byPath.get(path);
      return summary === undefined || summary.resolvedAt === null;
    });
  return {
    byPath,
    checking: workspacePaths.length > 0 && query.isPending,
    failed: query.isError || incomplete,
  };
}

function sourceFolder(
  entry: WorktreeBindingEntry,
  summary: Summary | undefined,
): SourceFolder {
  const branch =
    summary === undefined || summary.resolvedAt === null
      ? null
      : checkedOutBranch(
          summary,
          entry.mode === "worktree" ? entry.worktreePath : null,
        );
  return {
    workspacePath: entry.workspacePath,
    repoIdentifier:
      summary === undefined ? entry.repoIdentifier : summary.repoIdentifier,
    mode: entry.mode,
    branch,
    isPrimary: entry.isPrimary,
  };
}

function useSource(input: MoveWorkspaceInput, enabled: boolean, visit: string) {
  const viewer = useCloudChatViewerId();
  const named = useHostClientForHostId(input.sourceHostId);
  const client = enabled && input.online ? named : null;
  const binding = useBinding(client, input, visit);
  const entries = binding.data?.binding?.entries ?? [];
  const summaries = useSummaries(
    client,
    entries.map((e) => e.workspacePath),
    visit,
  );
  if (client === null || binding.isError) {
    const last = enabled
      ? readLastLiveChat(viewer, {
          epicId: input.epicId,
          chatId: input.chatId,
          hostId: input.sourceHostId,
        })
      : null;
    return {
      folders:
        last?.folders.map(({ entry, summary }) =>
          sourceFolder(entry, summary),
        ) ?? null,
      checking: false,
      failed: binding.isError && last === null,
    };
  }
  if (binding.isPending || summaries.checking || summaries.failed)
    return {
      folders: null,
      checking: !summaries.failed,
      failed: summaries.failed,
    };
  return {
    folders: entries.map((entry) =>
      sourceFolder(entry, summaries.byPath.get(entry.workspacePath)),
    ),
    checking: false,
    failed: false,
  };
}

const EMPTY_EDITS: MoveEdits = new Map();

function useMoveDraft(targetHostId: string | null) {
  const id = useId();
  const [draft, setDraft] = useState({
    targetHostId,
    revision: 0,
    folderRevision: 0,
    edits: EMPTY_EDITS,
    preparing: false,
  });
  const reset = () =>
    setDraft({
      targetHostId,
      revision: draft.revision + 1,
      folderRevision: 0,
      edits: EMPTY_EDITS,
      preparing: false,
    });
  if (draft.targetHostId !== targetHostId) reset();
  // Retrying keeps this computer's edits. Choosing a computer starts fresh,
  // including a return to the same one while an old picker is settling.
  const visit = id + "-" + draft.revision;
  const retry = () =>
    setDraft({ ...draft, revision: draft.revision + 1, preparing: false });
  function update(changes: MoveEdits) {
    setDraft((current) => {
      if (current.revision !== draft.revision || current.preparing)
        return current;
      return { ...current, edits: new Map([...current.edits, ...changes]) };
    });
  }
  async function prepare(select: () => Promise<MoveEdits | null>) {
    if (draft.preparing) return;
    setDraft({ ...draft, preparing: true });
    function finish(selection: MoveEdits | null) {
      setDraft((current) => {
        if (current.revision !== draft.revision) return current;
        if (selection === null) return { ...current, preparing: false };
        // Locate can restore the same path. Read fresh destination folders
        // and branches with the edit, even when the path list is unchanged.
        return {
          ...current,
          preparing: false,
          folderRevision: current.folderRevision + 1,
          edits: new Map([...current.edits, ...selection]),
        };
      });
    }
    await select().then(finish, (error: unknown) => {
      finish(null);
      throw error;
    });
  }
  return {
    visit,
    folderVisit: visit + "-" + draft.folderRevision,
    edits: draft.edits,
    preparing: draft.preparing,
    prepare,
    retry,
    reset,
    update,
  };
}

function useMoveTarget(targetHostId: string | null) {
  const named = useHostClientForHostId(targetHostId);
  const ids = useMemo(
    () => (targetHostId === null ? [] : [targetHostId]),
    [targetHostId],
  );
  const versions = useHostNegotiatedMethodVersions(ids, "chat.continueHere");
  const version = targetHostId === null ? false : versions.get(targetHostId);
  const minor = version && version.major === 1 ? version.minor : null;
  const supported = minor !== null && minor >= 3;
  const needsUpdate = minor !== null && minor < 3;
  // A directory entry need not have been dialled. The first target read also
  // establishes its negotiated method versions.
  const target =
    targetHostId !== null && (supported || version === null) ? named : null;
  return { target, supported, needsUpdate, negotiating: version === null };
}

function targetPaths(
  folders: readonly { workspacePath: string }[],
  edits: MoveEdits,
) {
  const paths = new Set(folders.map((f) => f.workspacePath));
  for (const edit of edits.values()) {
    if (edit !== null) paths.add(edit.folder.workspacePath);
  }
  return Array.from(paths);
}

interface PreviewDraft {
  readonly visit: string;
  readonly folderVisit: string;
  readonly edits: MoveEdits;
}

function useTargetRows(
  input: MoveWorkspaceInput,
  target: Client | null,
  folders: readonly SourceFolder[] | null,
  draft: PreviewDraft,
) {
  const { visit, edits } = draft;
  const previous = useBinding(target, input, visit);
  const repoIdentifiers =
    folders?.flatMap((f) =>
      f.repoIdentifier === null ? [] : [f.repoIdentifier],
    ) ?? [];
  const resolve = useHostQuery({
    client: target,
    method: "workspace.resolvePathsByRepoIdentifiers",
    params: { repoIdentifiers },
    cacheKeyIdentity: [visit],
    options: {
      enabled: repoIdentifiers.length > 0,
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
    },
  });
  const missing = new Set(previous.data?.missingWorktreePaths);
  const kept =
    previous.data?.binding?.entries.filter(
      (entry) => !missing.has(entry.workspacePath),
    ) ?? [];
  const mappings = resolve.data?.mappings ?? [];
  const checking =
    previous.isPending || (repoIdentifiers.length > 0 && resolve.isPending);
  const summaries = useSummaries(
    target,
    checking ? [] : targetPaths([...kept, ...mappings], edits),
    draft.folderVisit,
  );
  const rows = moveRows(
    folders ?? [],
    { entries: kept, mappings, summaries: summaries.byPath },
    edits,
  );
  return {
    rows,
    summaries: summaries.byPath,
    checking: checking || summaries.checking,
    failed: previous.isError || resolve.isError || summaries.failed,
  };
}

function useTargetPairs(
  target: Client | null,
  visit: string,
  rows: readonly MoveRow[],
  summaries: ReadonlyMap<string, Summary>,
) {
  const git = rows.flatMap(({ folder }) => {
    const summary =
      folder === null ? undefined : summaries.get(folder.workspacePath);
    return summary?.presence === "present" &&
      summary.isGitRepo &&
      summary.resolvedAt !== null
      ? [summary]
      : [];
  });
  const branches = useHostQueries({
    client: target,
    requests: git.map((w) => ({
      method: "worktree.listBranches" as const,
      params: { workspacePath: w.workspacePath, includeRemote: true },
    })),
    cacheKeyIdentity: visit,
    options: { staleTime: Infinity, gcTime: 0, retry: false },
  });
  const failed = branches.some((b) => b.isError);
  const checking = branches.some((b) => b.isPending);
  const byPath = new Map(
    git.map((w, index) => [
      w.workspacePath,
      branches[index].data?.branches ?? [],
    ]),
  );
  const pairs = rows.map((row): MovePair => {
    const path = row.folder?.workspacePath;
    const summary = path === undefined ? null : (summaries.get(path) ?? null);
    const options = path === undefined ? [] : (byPath.get(path) ?? []);
    return {
      row,
      summary,
      branches: options,
      intent: summary === null ? null : rowIntent(row, summary, options),
    };
  });
  return { pairs, checking, failed };
}

function useMovePreview(input: MoveWorkspaceInput, draft: PreviewDraft) {
  const { target, supported, needsUpdate, negotiating } = useMoveTarget(
    input.unavailable ? null : input.targetHostId,
  );
  const source = useSource(input, supported, draft.visit);
  const destination = useTargetRows(input, target, source.folders, draft);
  const preview = useTargetPairs(
    target,
    draft.folderVisit,
    destination.rows,
    destination.summaries,
  );
  const failed =
    target === null || source.failed || destination.failed || preview.failed;
  // The source informs the preview. Only destination reads and unfinished
  // edits must hold the move when no comparison is available yet.
  const checkingTarget =
    target !== null && (destination.checking || preview.checking);
  const checking = checkingTarget || (!failed && source.checking);
  const pairs =
    supported && source.folders !== null && !failed && !checking
      ? preview.pairs
      : null;
  return {
    pairs,
    target,
    needsUpdate,
    checking,
    checkingTarget,
    failed: (supported || negotiating) && failed,
  };
}

export function useMoveWorkspace(
  input: MoveWorkspaceInput,
): MoveWorkspace & { reset: () => void } {
  const draft = useMoveDraft(input.targetHostId);
  const { retry, reset, update, prepare, preparing } = draft;
  const { pairs, target, needsUpdate, checking, checkingTarget, failed } =
    useMovePreview(input, draft);
  const intent =
    pairs === null || preparing ? undefined : moveIntent(pairs, draft.edits);
  const missingDraft = draft.edits.size > 0 && intent === undefined;
  return {
    pairs,
    target,
    needsUpdate,
    intent,
    checking,
    blocked: checkingTarget || preparing || missingDraft,
    retry:
      !checking && !preparing && ((missingDraft && pairs === null) || failed)
        ? retry
        : null,
    update,
    prepare,
    preparing,
    reset,
  };
}
