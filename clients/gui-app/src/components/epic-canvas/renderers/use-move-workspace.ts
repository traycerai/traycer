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
}

export interface MoveWorkspace {
  readonly pairs: readonly MovePair[] | null;
  readonly target: Client | null;
  readonly intent: WorktreeIntent | undefined;
  readonly checking: boolean;
  readonly retry: (() => void) | null;
  readonly update: (changes: MoveEdits) => void;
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
    repoIdentifier: summary?.repoIdentifier ?? entry.repoIdentifier,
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
  const [current, setCurrent] = useState({ targetHostId, revision: 0 });
  const [drafts, setDrafts] = useState<ReadonlyMap<string, MoveEdits>>(
    () => new Map(),
  );
  // Cache reads belong to a visit, edits to the dialog and destination. A
  // late reply from B must not populate a second visit after B → C → B.
  if (current.targetHostId !== targetHostId)
    setCurrent({ targetHostId, revision: current.revision + 1 });
  const visit = id + "-" + current.revision;
  const edits =
    targetHostId === null
      ? EMPTY_EDITS
      : (drafts.get(targetHostId) ?? EMPTY_EDITS);
  const retry = () =>
    setCurrent({ targetHostId, revision: current.revision + 1 });
  function update(changes: MoveEdits) {
    if (targetHostId === null) return;
    setDrafts((old) => {
      const merged = new Map(old.get(targetHostId));
      for (const [key, value] of changes) merged.set(key, value);
      return new Map(old).set(targetHostId, merged);
    });
  }
  return { visit, edits, retry, update };
}

function useMoveTarget(targetHostId: string | null) {
  const named = useHostClientForHostId(targetHostId);
  const ids = useMemo(
    () => (targetHostId === null ? [] : [targetHostId]),
    [targetHostId],
  );
  const versions = useHostNegotiatedMethodVersions(ids, "chat.continueHere");
  const version = targetHostId === null ? false : versions.get(targetHostId);
  const supported = !!version && version.major === 1 && version.minor >= 3;
  // A directory entry need not have been dialled. The first target read also
  // establishes its negotiated method versions.
  const target =
    targetHostId !== null && (supported || version === null) ? named : null;
  return { target, supported, negotiating: version === null };
}

function useTargetRows(
  input: MoveWorkspaceInput,
  target: Client | null,
  folders: readonly SourceFolder[] | null,
  draft: { readonly visit: string; readonly edits: MoveEdits },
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
  const rows = moveRows(
    folders ?? [],
    kept,
    resolve.data?.mappings ?? [],
    edits,
  );
  return {
    rows,
    checking:
      previous.isPending || (repoIdentifiers.length > 0 && resolve.isPending),
    failed: previous.isError || resolve.isError,
  };
}

function useTargetPairs(
  target: Client | null,
  visit: string,
  rows: readonly MoveRow[],
) {
  const paths = Array.from(
    new Set(
      rows.flatMap((row) =>
        row.folder === null ? [] : [row.folder.workspacePath],
      ),
    ),
  );
  const summaries = useSummaries(target, paths, visit);
  const workspaces = Array.from(summaries.byPath.values());
  const git = workspaces.filter(
    (w) => w.presence === "present" && w.isGitRepo && w.resolvedAt !== null,
  );
  const branches = useHostQueries({
    client: target,
    requests: git.map((w) => ({
      method: "worktree.listBranches" as const,
      params: { workspacePath: w.workspacePath, includeRemote: true },
    })),
    cacheKeyIdentity: visit,
    options: { staleTime: Infinity, gcTime: 0, retry: false },
  });
  const failed = summaries.failed || branches.some((b) => b.isError);
  const checking = summaries.checking || branches.some((b) => b.isPending);
  const byPath = new Map(
    git.map((w, index) => [
      w.workspacePath,
      branches[index].data?.branches ?? [],
    ]),
  );
  const pairs = rows.map((row): MovePair => {
    const path = row.folder?.workspacePath;
    const summary =
      path === undefined ? null : (summaries.byPath.get(path) ?? null);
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

export function useMoveWorkspace(input: MoveWorkspaceInput): MoveWorkspace {
  const draft = useMoveDraft(input.targetHostId);
  const { visit, retry, update } = draft;
  const { target, supported, negotiating } = useMoveTarget(input.targetHostId);
  const source = useSource(input, supported, visit);
  const destination = useTargetRows(input, target, source.folders, draft);
  const preview = useTargetPairs(target, visit, destination.rows);
  const reads = [source, destination, preview];
  const failed = target === null || reads.some((r) => r.failed);
  const checking =
    !failed && (negotiating || supported) && reads.some((r) => r.checking);
  const pairs =
    supported && source.folders !== null && !failed && !checking
      ? preview.pairs
      : null;
  return {
    pairs,
    target,
    intent: pairs === null ? undefined : moveIntent(pairs),
    checking,
    retry: (supported || negotiating) && failed ? retry : null,
    update,
  };
}
