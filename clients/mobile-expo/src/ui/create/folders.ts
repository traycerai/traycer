import type { WorkspaceBrowseFoldersResponseV11 } from "@traycer/protocol/host/workspace/unary-schemas";
import type {
  DiskWorktreeEntry,
  WorktreeFolderIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { request, type Remote } from "./creation";

export interface Folder {
  intent: WorktreeFolderIntent;
  label: string;
  currentBranch: string | null;
  others: DiskWorktreeEntry[];
  proposed: string;
}

export function basename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function location(folder: Folder) {
  const { intent, currentBranch } = folder;
  if (intent.kind === "worktree") return intent.branch.name;
  if (intent.kind === "import")
    return (
      folder.others.find((w) => w.worktreePath === intent.worktreePath)
        ?.branch ?? basename(intent.worktreePath)
    );
  return currentBranch ?? "Local";
}

const sampleRoot = "/Projects";
const sampleFolders = ["Checkout", "Search", "Release notes"];

export async function recentFolders(remote: Remote | null): Promise<string[]> {
  if (remote === null)
    return sampleFolders.map((name) => sampleRoot + "/" + name);
  const result = await request(remote, "workspace.prepareFolders", {
    operation: "listRecentWorkspaces",
    folderPaths: null,
    path: null,
    bumpRecency: null,
  });
  return result.recentWorkspaces?.map((row) => row.path) ?? [];
}

export async function browse(
  remote: Remote | null,
  path: string | null,
): Promise<WorkspaceBrowseFoldersResponseV11> {
  if (remote === null) {
    const directoryPath = path ?? sampleRoot;
    return {
      directoryPath,
      parentPath: directoryPath === sampleRoot ? null : sampleRoot,
      entries:
        directoryPath === sampleRoot
          ? sampleFolders.map((name) => ({
              name,
              path: sampleRoot + "/" + name,
              hidden: false,
            }))
          : [],
    };
  }
  return request(remote, "workspace.browseFolders", { directoryPath: path });
}

export async function prepare(
  remote: Remote | null,
  path: string,
): Promise<Folder> {
  let workspacePath = path;
  let label = basename(path);
  let repoIdentifier = null;
  let currentBranch: string | null = "main";
  let others: DiskWorktreeEntry[] = [];
  let prefix = "traycer/";
  if (remote !== null) {
    const result = await request(remote, "workspace.prepareFolders", {
      operation: "prepare",
      folderPaths: [path],
      path: null,
      bumpRecency: true,
    });
    const folder = result.folders[0];
    if (!folder) throw new Error("Folder unavailable");
    workspacePath = folder.workspacePath;
    label = folder.workspaceName;
    repoIdentifier = folder.repoIdentifier;
    const { workspaces } = await request(
      remote,
      "worktree.listByWorkspacePaths",
      {
        workspacePaths: [workspacePath],
        scriptRefs: [],
        forceRefresh: true,
      },
    );
    const summary = workspaces.find(
      (row) => row.workspacePath === workspacePath,
    );
    if (
      !summary ||
      summary.presence === "absent" ||
      summary.resolvedAt === null
    )
      throw new Error("Folder unavailable");
    const main = summary.worktrees.find((item) => item.isMain);
    currentBranch =
      summary.isGitRepo && !/^0+$/.test(main?.head ?? "")
        ? main
          ? main.branch
          : summary.mainBranch
        : null;
    others = summary.worktrees.filter((item) => !item.isMain && !item.isLocked);
    if (summary.repoBranchPrefix.status === "present") {
      const value = summary.repoBranchPrefix.value;
      if (
        value.length <= 40 &&
        !/[\s~^:?*[\\]/.test(value) &&
        !value.startsWith("-") &&
        !value.startsWith("/") &&
        !value.includes("//") &&
        !value.includes("..") &&
        !value.includes("@{") &&
        !value
          .split("/")
          .some((part) => part.startsWith(".") || part.endsWith(".lock"))
      )
        prefix = value;
    }
  }
  const suffix = globalThis.crypto.randomUUID().slice(0, 8);
  const proposed = prefix + suffix;
  const base = { workspacePath, repoIdentifier, isPrimary: false };
  return {
    label,
    currentBranch,
    others,
    proposed,
    intent: currentBranch
      ? {
          ...base,
          kind: "worktree",
          scripts: null,
          branch: {
            type: "new",
            source: currentBranch,
            name: proposed,
            carryUncommittedChanges: false,
            collision: "random",
            retryIdentity: globalThis.crypto.randomUUID(),
          },
        }
      : { ...base, kind: "local" },
  };
}
