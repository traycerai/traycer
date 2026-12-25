import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { useMemo } from "react";
import type { ForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import { readSeededLaunchWorkspace } from "@/lib/worktree/seeded-launch-worktree-intent";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  pendingForkChatStagingKey,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { openFolders } from "../../create/workspace/FolderSheet";
import {
  useLendFolders,
  useSeededFolders,
  type Folders,
} from "../../create/workspace/folders";
import type { Remote } from "../../create/creation";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";

/** The folders and branches a fork works in, on the computer it goes to. */
export function ForkFolders({
  taskId,
  remote,
  computerName,
  seed,
  disabled,
}: {
  taskId: string;
  remote: Remote;
  computerName: string;
  seed: ForkWorkspaceSeed;
  disabled: boolean;
}) {
  const go = useNavigator();
  const { hostId } = remote;
  const stagingKey = useMemo(
    () => pendingForkChatStagingKey(hostId, taskId),
    [hostId, taskId],
  );
  // Each computer keeps what was chosen for it while the fork is open.
  const kept = useSeededWorkspaceSnapshotStore(
    (state) =>
      state.snapshotByKey[worktreeStagingKeyString(stagingKey)] ?? null,
  );
  const from = useMemo(
    () => ({ intent: seed.intent, workspace: kept ?? seed.workspace }),
    [seed, kept],
  );
  const folders = useSeededFolders({
    id: `fork:${taskId}`,
    stagingKey,
    seed: from,
    remote,
    computerName,
  });
  useLendFolders(folders);
  return (
    <Group>
      <Row
        title="Folder"
        symbol="folder"
        value={nameOf(folders)}
        trailing="chevron"
        disabled={disabled}
        onPress={() => openFolders(go, folders)}
      />
    </Group>
  );
}

function nameOf({ primary, rows }: Folders): string {
  if (primary === null) return "None";
  return rows.length > 1
    ? `${primary.name} and ${rows.length - 1} more`
    : primary.name;
}

/** What Fork sends of them. */
export function readForkFolders(
  taskId: string,
  hostId: string | null,
  seed: ForkWorkspaceSeed,
): { readonly folderless: boolean; readonly folders: WorktreeIntent | null } {
  const { worktreeIntent, folderCount } = readSeededLaunchWorkspace({
    stagingKey: pendingForkChatStagingKey(hostId, taskId),
    seedIntent: seed.intent,
    fallbackWorkspace: seed.workspace,
    hostId,
  });
  return {
    folderless:
      deriveWorkspaceMode(folderCount, worktreeIntent) === "folderless",
    folders: worktreeIntent,
  };
}

/** The task's next chat on that computer starts from this choice. */
export function rememberForkFolders(
  taskId: string,
  hostId: string,
  folders: WorktreeIntent,
): void {
  useWorktreeIntentMemoryStore
    .getState()
    .setEpicIntent(taskId, hostId, folders, Date.now());
}
