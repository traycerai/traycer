import type { WorkspaceRecentEntry } from "@traycer/protocol/host/workspace/unary-schemas";
import type { PreparedWorkspaceFolder } from "@traycer/protocol/host/epic/unary-schemas";
import { useCallback, useMemo, useState } from "react";
import { toast } from "../../shell/toast";
import { request, type Remote } from "../creation";
import { folderFacts, folderListings, useHostRead } from "../read";

const LIST = {
  operation: "listRecentWorkspaces",
  folderPaths: null,
  path: null,
  bumpRecency: null,
} as const;
const HOME = {
  operation: "getHomeDir",
  folderPaths: null,
  path: null,
  bumpRecency: null,
} as const;
const NONE: readonly WorkspaceRecentEntry[] = [];

/** Whether this computer's folder service is at least this version. */
export function foldersServe(remote: Remote | null, minor: number): boolean {
  const version = remote?.unaryVersion("workspace.prepareFolders") ?? null;
  return version !== null && version.major === 1 && version.minor >= minor;
}

/** The home folder of this computer, or null until it answers. */
export function useHomeFolder(remote: Remote | null): string | null {
  return useHostRead(folderFacts, remote, HOME).data?.homeDir ?? null;
}

/** Puts a folder in the computer's Recent list. A failure costs only the entry. */
export async function recordRecent(
  remote: Remote,
  path: string,
  bumpRecency: boolean,
): Promise<void> {
  if (!foldersServe(remote, 2)) return;
  try {
    const answer = await request(remote, "workspace.prepareFolders", {
      operation: "recordRecentWorkspace",
      folderPaths: null,
      path,
      bumpRecency,
    });
    folderFacts.put(remote, LIST, answer);
  } catch {
    // The folder itself is unaffected.
  }
}

export type FolderChoice =
  | { readonly kind: "existing"; readonly path: string }
  | { readonly kind: "create"; readonly path: string };

/** Asks the computer to take a folder, making it first when it is new. */
export async function prepareFolder(
  remote: Remote,
  choice: FolderChoice,
): Promise<readonly PreparedWorkspaceFolder[]> {
  const answer = await request(
    remote,
    "workspace.prepareFolders",
    choice.kind === "create"
      ? {
          operation: "createAndPrepare",
          folderPaths: null,
          path: choice.path,
          bumpRecency: true,
        }
      : {
          operation: "prepare",
          folderPaths: [choice.path],
          path: null,
          bumpRecency: true,
        },
  );
  if (choice.kind === "create") folderListings.forget(remote);
  if (foldersServe(remote, 4)) folderFacts.put(remote, LIST, answer);
  else
    for (const folder of answer.folders)
      void recordRecent(remote, folder.workspacePath, true);
  return answer.folders;
}

export interface Recents {
  readonly supported: boolean;
  readonly entries: readonly WorkspaceRecentEntry[];
  /** The folder being added now. One at a time. */
  readonly adding: string | null;
  /** Folders that could not be added, until they are tried again. */
  readonly failed: ReadonlySet<string>;
  add(path: string): Promise<void>;
  forget(path: string): Promise<void>;
}

/** The computer's recent folders, without the ones already attached. */
export function useRecents(
  remote: Remote | null,
  attached: readonly string[],
  onAdd: (folders: readonly PreparedWorkspaceFolder[]) => void,
): Recents {
  const supported = foldersServe(remote, 2);
  const read = useHostRead(folderFacts, supported ? remote : null, LIST);
  const [adding, setAdding] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const all = read.data?.recentWorkspaces ?? NONE;
  const entries = useMemo(
    () =>
      all.filter(
        (entry) => !attached.includes(entry.path) && !hidden.has(entry.path),
      ),
    [all, attached, hidden],
  );
  const add = useCallback(
    async (path: string) => {
      if (remote === null || adding !== null) return;
      setAdding(path);
      setFailed((held) => without(held, path));
      try {
        const folders = await prepareFolder(remote, { kind: "existing", path });
        if (folders.length === 0) throw new Error("No folder");
        onAdd(folders);
      } catch {
        setFailed((held) => new Set(held).add(path));
      }
      setAdding(null);
    },
    [remote, adding, onAdd],
  );
  const forget = useCallback(
    async (path: string) => {
      if (remote === null) return;
      setHidden((held) => new Set(held).add(path));
      try {
        await request(remote, "workspace.prepareFolders", {
          operation: "forgetRecentWorkspace",
          folderPaths: null,
          path,
          bumpRecency: null,
        });
        await folderFacts.load(remote, LIST);
      } catch {
        toast({
          message: "Couldn't forget folder. Try again.",
          tone: "error",
        });
      }
      setHidden((held) => without(held, path));
    },
    [remote],
  );
  return { supported, entries, adding, failed, add, forget };
}

function without(paths: ReadonlySet<string>, path: string) {
  const rest = new Set(paths);
  rest.delete(path);
  return rest;
}
