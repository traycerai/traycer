import type { PreparedWorkspaceFolder } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { locateReplaceBoundFolder } from "@/components/home/host-workspace-selector/locate-replace-bound-folder";
import { locationSelectionChanges } from "@/components/home/host-workspace-selector/workspace-run-item";
import {
  type AccountWriteLifetime,
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { buildDefaultBranchByPath } from "@/lib/worktree/default-branch-name";
import {
  failuresByHolderKey,
  runGuiComposedTeardown,
} from "@/lib/worktree/gui-composed-teardown";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { defaultFolderIntent } from "@/lib/worktree/worktree-intent-seeding";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  applyWorktreeStagingWrite,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { type Remote, request } from "../../create/creation";
import { type Folders, forkContext } from "../../create/workspace/folders";
import { recordRecent } from "../../create/workspace/recents";
import { toast } from "../../parts";
import type { Navigator } from "../../shell/navigator";
import { askToLeave } from "./LeaveSheet";
import { heldByFolder } from "./leaving";
import {
  type FolderPlace,
  type FolderState,
  folderKey,
  useBoundRows,
} from "./state";

const staging = () => useWorktreeIntentStagingStore.getState();
const memory = () => useWorktreeIntentMemoryStore.getState();

function owner({ session }: FolderPlace) {
  return {
    epicId: session.epicId,
    ownerId: session.chatId,
    ownerKind: "chat",
  } as const;
}

/** A folder the chat no longer has, or has again, stops being a missing one. */
function settleMissing(
  { session }: FolderPlace,
  changed: readonly string[],
): void {
  session.store
    .getState()
    .refreshMissingWorktreePaths((held) =>
      held.filter((path) => !changed.includes(path)),
    );
}

function sayWhy(error: unknown, what: string) {
  toast({
    tone: "error",
    message:
      error instanceof Error && error.message !== ""
        ? `${what} ${error.message}`
        : what,
  });
}

/**
 * Starts a newly added folder on a new worktree, once the disk has been read.
 * A folder last used as Local stays Local.
 */
async function stageDefault(
  place: FolderPlace,
  remote: Remote,
  path: string,
  lifetime: AccountWriteLifetime,
): Promise<void> {
  const answer = await request(remote, "worktree.listByWorkspacePaths", {
    workspacePaths: [path],
    scriptRefs: [],
    forceRefresh: true,
  });
  const summary = answer.workspaces.find((item) => item.workspacePath === path);
  const bound = place.session.store
    .getState()
    .worktreeBinding?.entries.find((entry) => entry.workspacePath === path);
  if (
    summary === undefined ||
    summary.resolvedAt === null ||
    !summary.isGitRepo ||
    bound?.mode === "worktree" ||
    memory().getFolderIntent(place.hostId, path)?.kind === "local"
  )
    return;
  const intent = defaultFolderIntent({
    ...forkContext(
      summary,
      buildDefaultBranchByPath(
        [summary],
        (place.session.store.getState().worktreeBinding?.entries.length ?? 1) >
          1,
        useSettingsStore.getState().worktreeBranchPrefix,
      ),
    ),
    isPrimary: bound?.isPrimary ?? false,
  });
  if (intent.kind !== "worktree") return;
  applyWorktreeStagingWrite(lifetime, (store) =>
    store.seedIntent(folderKey(place), { entries: [intent] }),
  );
}

/** An open chat's folders, which the folder sheet draws and changes. */
export function useBoundFolders(
  place: FolderPlace,
  state: FolderState,
  computerName: string,
  navigator: Navigator,
): Folders {
  const remote = place.computer.remote;
  const { hostId } = place;
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const { rows, primary, defaults, read, refresh } = useBoundRows(
    remote,
    state,
    removing,
  );
  // The lock is read again before each write: a turn can end, and leave work
  // behind, while a folder is being chosen.
  const live = useRef(state);
  useLayoutEffect(() => {
    live.current = state;
  }, [state]);

  const addOne = useCallback(
    async (path: string, lifetime: AccountWriteLifetime): Promise<boolean> => {
      if (remote === null || live.current.locked !== null) return false;
      try {
        await request(remote, "worktree.setEntryMode", {
          ...owner(place),
          workspacePath: path,
        });
      } catch (error) {
        sayWhy(error, `Couldn't add ${workspaceFolderName(path)}.`);
        return false;
      }
      if (accountWriteLifetimeCurrent(lifetime))
        // Without the disk's answer the folder runs Local, as it was added.
        stageDefault(place, remote, path, lifetime).catch(() => undefined);
      return true;
    },
    [place, remote],
  );
  const dropOne = useCallback(
    async (path: string, lifetime: AccountWriteLifetime): Promise<boolean> => {
      if (remote === null || live.current.locked !== null) return false;
      setRemoving((held) => new Set(held).add(path));
      try {
        await request(remote, "workspaceBinding.removeEntry", {
          ...owner(place),
          workspacePath: path,
        });
        applyWorktreeStagingWrite(lifetime, (store) =>
          store.unstageEntry(live.current.key, path),
        );
        settleMissing(place, [path]);
        return true;
      } catch (error) {
        sayWhy(error, "Couldn't remove this folder.");
        return false;
      } finally {
        setRemoving((held) => {
          const rest = new Set(held);
          rest.delete(path);
          return rest;
        });
      }
    },
    [place, remote],
  );

  const add = useCallback(
    async (folders: readonly PreparedWorkspaceFolder[]) => {
      const lifetime = captureAccountWriteLifetime();
      const added: string[] = [];
      // One at a time: each write replaces the chat's one list of folders.
      for (const { workspacePath } of folders) {
        const held = live.current.binding?.entries.some(
          (entry) => entry.workspacePath === workspacePath,
        );
        if (held || (await addOne(workspacePath, lifetime)))
          added.push(workspacePath);
      }
      if (added.length > 0) settleMissing(place, added);
    },
    [place, addOne],
  );
  const replace = useCallback(
    async (path: string, folders: readonly PreparedWorkspaceFolder[]) => {
      const lifetime = captureAccountWriteLifetime();
      const outcome = await locateReplaceBoundFolder({
        absentPath: path,
        pick: { folders },
        add: (next) => addOne(next, lifetime),
        remove: (old) => dropOne(old, lifetime),
      });
      if ("addedPaths" in outcome) settleMissing(place, outcome.addedPaths);
    },
    [place, addOne, dropOne],
  );

  const remove = useCallback(
    (path: string) => {
      if (remote === null || live.current.locked !== null) return;
      const lifetime = captureAccountWriteLifetime();
      const ready = rows.find((row) => row.path === path)?.state === "ready";
      const drop = async () => {
        if ((await dropOne(path, lifetime)) && ready)
          await recordRecent(remote, path, false);
      };
      const { holders, stopTargets } = heldByFolder(
        place,
        live.current.binding,
        path,
      );
      if (holders.length === 0) {
        void drop();
        return;
      }
      askToLeave(navigator, {
        choice: "remove",
        holders,
        go: async (left) => {
          const failures = await runGuiComposedTeardown({
            stopTargets,
            stopShell: (commandId) =>
              request(remote, "managedCommand.stop", {
                epicId: place.session.epicId,
                commandId,
              }),
            isCancelled: () => left.aborted,
          });
          if (failures.length > 0) return failuresByHolderKey(failures);
          if (!left.aborted) await drop();
          return null;
        },
      });
    },
    [place, remote, rows, dropOne, navigator],
  );

  const stage = useCallback(
    async (intent: WorktreeFolderIntent) => {
      const { key, editing, busy, failed, readOnly, binding } = live.current;
      if (readOnly || remote === null) return;
      const path = intent.workspacePath;
      if (editing) {
        staging().stageIntent(key, { entries: [intent] });
        return;
      }
      memory().setFolderIntent(hostId, intent, Date.now());
      // A worktree still owed after a failure stays owed until a message names
      // its folder, so that pick waits for the message too.
      if (intent.kind === "worktree" || busy || failed.includes(path)) {
        staging().stageIntent(key, { entries: [intent] });
        return;
      }
      staging().unstageEntry(key, path);
      const row = rows.find((item) => item.path === path);
      try {
        if (intent.kind === "local")
          await request(remote, "worktree.setEntryMode", {
            ...owner(place),
            workspacePath: path,
          });
        else
          await request(remote, "worktree.import", {
            ...owner(place),
            entries: [
              {
                workspacePath: path,
                worktreePath: intent.worktreePath,
                repoIdentifier: row?.repo ?? intent.repoIdentifier,
                isPrimary:
                  binding?.entries.find((entry) => entry.workspacePath === path)
                    ?.isPrimary ?? true,
              },
            ],
          });
        settleMissing(place, [path]);
      } catch (error) {
        sayWhy(
          error,
          intent.kind === "local"
            ? "Couldn't switch this folder to Local."
            : "Couldn't import worktree.",
        );
      }
    },
    [place, remote, hostId, rows],
  );

  return useMemo<Folders>(
    () => ({
      id: `chat:${hostId}:${place.session.chatId}`,
      hostId,
      computerName,
      remote,
      rows,
      primary,
      blocked: null,
      refreshing: read.loading,
      checkedAt: read.readAt === 0 ? null : read.readAt,
      failed: read.error !== null,
      locked: state.locked,
      readOnly: state.readOnly,
      repositoryLocked: state.editing ? state.locked : null,
      refresh,
      add: (folders) => void add(folders),
      replace: (path, folders) => void replace(path, folders),
      remove,
      makePrimary: null,
      discard: state.staged === null ? null : () => staging().clear(state.key),
      stage: (intent) => {
        if (intent !== null) void stage(intent);
      },
      stageScripts: (path, scripts) =>
        staging().stageScripts(state.key, path, scripts),
      renameBranch: (path, name) =>
        staging().stageBranchName(state.key, path, name),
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
        void stage(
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
              }),
        );
      },
    }),
    [
      place,
      hostId,
      computerName,
      remote,
      rows,
      primary,
      defaults,
      read.loading,
      read.readAt,
      read.error,
      state,
      refresh,
      add,
      replace,
      remove,
      stage,
    ],
  );
}
