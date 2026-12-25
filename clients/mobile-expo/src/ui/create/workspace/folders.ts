import type {
  WorktreeFolderIntent,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import {
  formatRepoIdentifier,
  type PreparedWorkspaceFolder,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useHomeWorkspaceSource } from "@/components/home/host-workspace-selector/use-home-workspace-source";
import {
  branchForSummary,
  locationSelectionChanges,
  workspaceRunBranchLabel,
  workspaceRunBranchSourceLabel,
  type FolderLocationValue,
} from "@/components/home/host-workspace-selector/workspace-run-item";
import { preparedWorkspaceFolderToWorkspaceFolderInfo } from "@/hooks/workspace/use-workspace-folder-actions";
import { projectWorkspaceFolderForHost } from "@/hooks/workspace/use-resolved-workspace-folders-query";
import { deriveFolderlessAllowedWorkspaceAvailability } from "@/lib/composer/workspace-composer-availability";
import {
  buildDefaultBranchByPath,
  EMPTY_DEFAULT_BRANCH,
  type DefaultBranchDescriptor,
} from "@/lib/worktree/default-branch-name";
import type { ForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import { resolvePrimaryPath } from "@/lib/worktree/resolve-primary-path";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  defaultFolderIntent,
  mainCheckoutHasCommit,
  rememberedNeedsBranchValidation,
  seedEntryForFolder,
} from "@/lib/worktree/worktree-intent-seeding";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  useWorktreeIntentMemoryStore,
  selectWorktreeIntentMemoryBucket,
} from "@/stores/worktree/worktree-intent-memory-store";
import {
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { toast } from "../../shell/toast";
import type { Remote } from "../creation";
import {
  branchLists,
  folderSummaries,
  repoPaths,
  useHostRead,
  useHostReads,
} from "../read";
import { recordRecent } from "./recents";

type Summary = WorktreeWorkspaceSummaryV15;
type Repo = WorktreeFolderIntent["repoIdentifier"];

export interface FolderRow {
  readonly path: string;
  readonly name: string;
  readonly primary: boolean;
  /**
   * - `loading`: the computer has not read this folder yet.
   * - `absent`: the computer says the folder is not there.
   * - `unread`: the question failed, which says nothing about the folder.
   */
  readonly state: "ready" | "loading" | "absent" | "unread";
  readonly git: boolean;
  readonly location: FolderLocationValue;
  readonly branch: string;
  /** What a new worktree starts from, or an existing one was made from. */
  readonly source: string | null;
  readonly summary: Summary | null;
  readonly intent: WorktreeFolderIntent | null;
  readonly repo: Repo;
  readonly newBranch: string;
  /** Why the repository's own branch prefix was not used. */
  readonly prefixWarning: string | null;
  /** What the person should know about this folder, such as a lost worktree. */
  readonly notice: string | null;
  /** It is on its way out, and its menu is off. */
  readonly removing: boolean;
}

export interface Folders {
  /** Whose folders these are: a draft's id, or a chat's own key. */
  readonly id: string;
  readonly hostId: string | null;
  readonly computerName: string;
  readonly remote: Remote | null;
  /** In the order they were added. The first folder is not always primary. */
  readonly rows: readonly FolderRow[];
  readonly primary: FolderRow | null;
  /** Why a message cannot start here yet. */
  readonly blocked: string | null;
  readonly refreshing: boolean;
  readonly checkedAt: number | null;
  readonly failed: boolean;
  /** Why no folder can be added, removed or replaced now. */
  readonly locked: string | null;
  /** Nothing here can be changed. */
  readonly readOnly: boolean;
  /** Why repository settings cannot be opened now. */
  readonly repositoryLocked: string | null;
  /** Takes back the picks that wait for the next message. */
  readonly discard: (() => void) | null;
  /** Null where the first folder cannot be chosen. */
  readonly makePrimary: ((path: string) => void) | null;
  refresh(): Promise<void>;
  add(folders: readonly PreparedWorkspaceFolder[]): void;
  remove(path: string): void;
  /** Puts `folders` in the place of a folder that was not found. */
  replace(path: string, folders: readonly PreparedWorkspaceFolder[]): void;
  setLocation(path: string, location: "local" | "worktree"): void;
  /** Null stages nothing: the picked branch cannot start a worktree. */
  stage(intent: WorktreeFolderIntent | null): void;
  /** Scripts for a worktree that is made on Send. */
  stageScripts(path: string, scripts: Scripts): void;
  renameBranch(path: string, name: string): void;
}
type Scripts = NonNullable<
  Extract<WorktreeFolderIntent, { kind: "worktree" }>["scripts"]
>;

const NO_SUMMARIES: readonly Summary[] = [];

/** The folders of a start-page draft on one computer, as its Send takes them. */
export function useFolders({
  draftId,
  hostId,
  remote,
  computerName,
}: {
  draftId: string;
  hostId: string | null;
  remote: Remote | null;
  computerName: string;
}): Folders {
  const stagingKey = useMemo<WorktreeStagingKey>(
    () => ({ surface: "landing", hostId, draftId }),
    [hostId, draftId],
  );
  return useSeededFolders({
    id: draftId,
    stagingKey,
    seed: null,
    remote,
    computerName,
  });
}

/**
 * The folders kept under `stagingKey`, on the computer it names. `stagingKey`
 * and `seed` must be stable between renders.
 */
export function useSeededFolders({
  id,
  stagingKey: key,
  seed,
  remote,
  computerName,
}: {
  /** Whose folders these are, for `useLendFolders`. */
  id: string;
  stagingKey: WorktreeStagingKey;
  /** What to start from: a chat's own folders and branches, or null. */
  seed: ForkWorkspaceSeed | null;
  remote: Remote | null;
  computerName: string;
}): Folders {
  const { hostId } = key;
  const source = useHomeWorkspaceSource(
    key,
    seed?.workspace ?? null,
    hostId,
    null,
  );
  const seeded = seed?.intent ?? null;
  const { folders, capturedIntent, seedEntry, stageEntry } = source;
  const info = source.source?.folderInfoByPath;
  const primaryPath = resolvePrimaryPath(folders, source.primaryPath);
  const paths = useMemo(() => [...new Set(folders)], [folders]);

  const question = useMemo(
    () =>
      paths.length === 0
        ? null
        : { workspacePaths: paths, scriptRefs: [], forceRefresh: false },
    [paths],
  );
  const read = useHostRead(folderSummaries, remote, question);
  const summaries = read.data?.workspaces ?? NO_SUMMARIES;
  const byPath = useMemo(
    () => new Map(summaries.map((item) => [item.workspacePath, item])),
    [summaries],
  );

  const repos = useMemo(
    () =>
      paths.flatMap((path) => {
        const repo = info?.[path]?.repoIdentifier;
        return repo ? [repo] : [];
      }),
    [paths, info],
  );
  const mapping = useHostRead(
    repoPaths,
    remote,
    repos.length === 0 ? null : { repoIdentifiers: repos },
  );

  const git = useMemo(
    () =>
      paths.flatMap((path) => {
        const summary = byPath.get(path);
        if (!summary || summary.resolvedAt === null || !summary.isGitRepo)
          return [];
        const repo = info?.[path]?.repoIdentifier ?? null;
        return [repo === null ? summary : { ...summary, repoIdentifier: repo }];
      }),
    [paths, byPath, info],
  );
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix);
  const defaults = useMemo(
    () => buildDefaultBranchByPath(git, git.length > 1, prefix),
    [git, prefix],
  );

  const suspend = useWorktreeIntentStagingStore(
    (state) => state.setSuspendedWorkspacePaths,
  );
  useLayoutEffect(() => {
    suspend(
      key,
      paths.filter((path) => (byPath.get(path)?.resolvedAt ?? null) === null),
    );
  }, [suspend, key, paths, byPath]);

  const stageScripts = useWorktreeIntentStagingStore(
    (state) => state.stageScripts,
  );
  const stageBranchName = useWorktreeIntentStagingStore(
    (state) => state.stageBranchName,
  );

  const remembered = useWorktreeIntentMemoryStore(
    useCallback(
      (state) =>
        selectWorktreeIntentMemoryBucket(state, hostId).folderIntentByPath,
      [hostId],
    ),
  );
  const older = useWorktreeIntentMemoryStore(
    (state) => state.legacyFolderIntentByPath,
  );
  const remember = useWorktreeIntentMemoryStore(
    (state) => state.setFolderIntent,
  );
  const unstaged = useMemo(
    () =>
      git
        .filter(
          (summary) =>
            !capturedIntent?.entries.some(
              (entry) => entry.workspacePath === summary.workspacePath,
            ),
        )
        .map((summary) => {
          const path = summary.workspacePath;
          const last = Object.hasOwn(remembered, path)
            ? remembered[path].intent
            : Object.hasOwn(older, path)
              ? older[path].intent
              : null;
          const given =
            seeded?.entries.find((entry) => entry.workspacePath === path) ??
            null;
          return {
            summary,
            last,
            given,
            // Only the branch list can tell whether these still exist.
            needsBranches:
              given === null &&
              rememberedNeedsBranchValidation(last, branchForSummary(summary)),
          };
        }),
    [git, capturedIntent, remembered, older, seeded],
  );
  const toValidate = useMemo(
    () => unstaged.filter((item) => item.needsBranches),
    [unstaged],
  );
  const validations = useHostReads(
    branchLists,
    remote,
    toValidate.map((item) => ({
      workspacePath: item.summary.workspacePath,
      includeRemote: true,
    })),
  );
  useEffect(() => {
    for (const item of unstaged) {
      const { summary, last, given } = item;
      const path = summary.workspacePath;
      const answer = item.needsBranches
        ? validations[toValidate.indexOf(item)]?.data
        : null;
      if (item.needsBranches && !answer) continue;
      const entry = seedEntryForFolder({
        seedFolderIntent: given,
        epicIntentEntry: null,
        rememberedFolderIntent: last,
        branches: answer?.branches ?? [],
        folder: {
          ...forkContext(summary, defaults),
          isPrimary: path === primaryPath,
          summary,
        },
        alreadyStaged: false,
      });
      if (entry !== null) seedEntry(entry);
    }
  }, [unstaged, toValidate, validations, defaults, primaryPath, seedEntry]);

  const asking = remote === null || read.loading || read.readAt === 0;
  const rows = useMemo<readonly FolderRow[]>(
    () =>
      paths.map((path) => {
        const summary = byPath.get(path) ?? null;
        const known = info?.[path];
        const repo = known?.repoIdentifier ?? summary?.repoIdentifier ?? null;
        const settled = summary !== null && summary.resolvedAt !== null;
        const isGit = settled && summary.isGitRepo;
        const staged =
          capturedIntent?.entries.find(
            (entry) => entry.workspacePath === path,
          ) ?? null;
        const intent = isGit || staged?.kind === "local" ? staged : null;
        const mode =
          intent === null
            ? isGit
              ? "worktree"
              : "local"
            : intent.kind === "local"
              ? "local"
              : "worktree";
        const branch = defaults[path] ?? EMPTY_DEFAULT_BRANCH;
        return {
          path,
          name: known?.name ?? workspaceFolderName(path),
          primary: path === primaryPath,
          state: settled
            ? summary.presence === "absent"
              ? "absent"
              : "ready"
            : summary !== null || asking
              ? "loading"
              : "unread",
          git: isGit,
          location: intent?.kind ?? mode,
          branch: workspaceRunBranchLabel({
            mode,
            currentBranch: branchForSummary(summary),
            currentIntent: intent,
            diskWorktrees: summary?.worktrees.filter((w) => !w.isMain) ?? [],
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
          notice: null,
          removing: false,
        };
      }),
    [paths, byPath, info, capturedIntent, defaults, primaryPath, asking],
  );

  const blocked = useMemo(() => {
    const resolved = new Map<string, Set<string>>();
    for (const item of mapping.data?.mappings ?? []) {
      const repo = formatRepoIdentifier(item.repoIdentifier);
      const known = resolved.get(repo) ?? new Set<string>();
      known.add(item.workspacePath);
      resolved.set(repo, known);
    }
    const hint = deriveFolderlessAllowedWorkspaceAvailability(
      paths.flatMap((path) =>
        info?.[path]
          ? [projectWorkspaceFolderForHost(info[path], resolved, hostId)]
          : [],
      ),
      repos.length > 0 && mapping.data === null && mapping.error === null,
      mapping.data === null && mapping.error !== null,
    );
    return hint.disabledHint;
  }, [paths, info, hostId, repos.length, mapping.data, mapping.error]);

  const refresh = useCallback(async () => {
    if (remote === null || question === null) return;
    await folderSummaries.loadAs(
      remote,
      { ...question, forceRefresh: true },
      question,
    );
  }, [remote, question]);

  const add = useCallback(
    (prepared: readonly PreparedWorkspaceFolder[]) =>
      source.addResolvedFolders(
        prepared.map((folder) =>
          preparedWorkspaceFolderToWorkspaceFolderInfo(folder, hostId),
        ),
      ),
    [source, hostId],
  );
  const remove = useCallback(
    (path: string) => {
      const row = rows.find((item) => item.path === path);
      // Recent is this computer's own list, so it takes only a folder the
      // computer has confirmed.
      if (remote !== null && row?.state === "ready")
        void recordRecent(remote, path, false);
      const change = source.removeFolder(path);
      if (change.primaryChanged && change.newPrimaryName !== null)
        toast({ message: `${change.newPrimaryName} is now primary.` });
    },
    [rows, remote, source],
  );

  return useMemo<Folders>(
    () => ({
      id,
      hostId,
      computerName,
      remote,
      rows,
      primary: rows.find((row) => row.primary) ?? rows.at(0) ?? null,
      blocked,
      refreshing: read.loading,
      checkedAt: read.readAt === 0 ? null : read.readAt,
      failed: read.error !== null,
      locked: null,
      readOnly: false,
      repositoryLocked: null,
      discard: null,
      refresh,
      add,
      remove,
      replace: (path, prepared) => {
        remove(path);
        add(prepared);
      },
      makePrimary: source.setPrimaryFolder,
      stageScripts: (path, scripts) => stageScripts(key, path, scripts),
      renameBranch: (path, name) => stageBranchName(key, path, name),
      stage: (intent) => {
        if (intent !== null && stageEntry(intent))
          remember(hostId, intent, Date.now());
      },
      setLocation: (path, location) => {
        const row = rows.find((item) => item.path === path);
        if (
          !row ||
          row.summary === null ||
          !locationSelectionChanges(
            location,
            row.intent,
            row.location === "local" ? "local" : "worktree",
          )
        )
          return;
        const intent: WorktreeFolderIntent =
          location === "local"
            ? {
                kind: "local",
                workspacePath: path,
                repoIdentifier: row.repo,
                isPrimary: row.primary,
              }
            : defaultFolderIntent({
                ...forkContext(row.summary, defaults),
                repoIdentifier: row.repo,
                isPrimary: row.primary,
              });
        if (stageEntry(intent)) remember(hostId, intent, Date.now());
      },
    }),
    [
      id,
      hostId,
      computerName,
      remote,
      rows,
      blocked,
      read.loading,
      read.readAt,
      read.error,
      refresh,
      add,
      remove,
      source.setPrimaryFolder,
      stageEntry,
      remember,
      defaults,
      key,
      stageScripts,
      stageBranchName,
    ],
  );
}

/** Every mounted lender's folders, the latest last. */
const lent = new Map<string, Folders>();
const watchers = new Set<() => void>();

function tell() {
  for (const watcher of watchers) watcher();
}

/**
 * Lends folders to the sheets opened over their screen. A sheet draws outside
 * the screen, and the folders must have one owner: it alone stages defaults.
 */
export function useLendFolders(folders: Folders) {
  const { id } = folders;
  useLayoutEffect(() => {
    lent.set(folders.id, folders);
    tell();
  }, [folders]);
  useEffect(
    () => () => {
      lent.delete(id);
      tell();
    },
    [id],
  );
}

/** The folders of the latest screen to lend them, or null with none mounted. */
export function useLentFolders(): Folders | null {
  return useSyncExternalStore(watch, () => [...lent.values()].at(-1) ?? null);
}

/** The folders lent under this id, for a control beside their screen. */
export function useFoldersOf(id: string | null): Folders | null {
  return useSyncExternalStore(watch, () =>
    id === null ? null : (lent.get(id) ?? null),
  );
}

function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

export function forkContext(
  summary: Summary,
  defaults: Readonly<Record<string, DefaultBranchDescriptor>>,
) {
  return {
    workspacePath: summary.workspacePath,
    repoIdentifier: summary.repoIdentifier,
    isGitRepo: summary.isGitRepo,
    hasCommit: mainCheckoutHasCommit(summary),
    currentBranch: branchForSummary(summary),
    defaultNewBranchName: (
      defaults[summary.workspacePath] ?? EMPTY_DEFAULT_BRANCH
    ).name,
  };
}

/** The branch an existing worktree was made from, as far as the disk tells. */
export function worktreeSource(
  summary: Summary | null,
  worktreePath: string,
): string | null {
  if (summary === null || summary.resolvedAt === null) return null;
  const own = summary.worktrees.find(
    (entry) => entry.worktreePath === worktreePath,
  );
  const main = summary.worktrees.find((entry) => entry.isMain);
  return own?.sourceBranch ?? main?.branch ?? summary.mainBranch;
}
