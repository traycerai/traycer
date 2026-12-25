import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Task } from "../../../client";
import { request } from "../../create/creation";
import type { Load } from "../files/load";
import { pickRoot, rootUsable, type Root } from "../files/roots";
import { useRoots } from "../files/useRoots";
import type { Live } from "../read";
import { FolderCounts, type CountSource } from "./folder-counts";

/** How long the choice of a folder waits for what changed in each. */
const CHOICE_MS = 1_500;

/**
 * The task's Git folders and the one to show: the saved one, else the one with
 * most changes, chosen once. A folder Git can't read is passed over.
 */
export function useGitRoots(
  remote: Live | null,
  task: Task,
  saved: string | null,
): {
  roots: Load<readonly Root[]>;
  root: Root | null;
  choosing: boolean;
  counts: CountSource;
  reload: () => void;
} {
  const { roots: all, reload } = useRoots(remote, task, "git", saved);
  const roots = useMemo(
    (): Load<readonly Root[]> =>
      all.status === "ready"
        ? { ...all, data: all.data.filter((root) => root.isGitRepo) }
        : all,
    [all],
  );
  const [attempt, setAttempt] = useState(0);
  const counts = useMemo(
    () =>
      new FolderCounts((path, signal) =>
        remote === null
          ? Promise.resolve(undefined)
          : countChanges({ ...remote, signal }, path),
      ),
    [remote, attempt],
  );
  useEffect(() => () => counts.close(), [counts]);
  const known = useSyncExternalStore(counts.subscribe, counts.get);
  const usable = useMemo(
    () =>
      roots.status === "ready"
        ? roots.data
            .filter(rootUsable)
            .toSorted((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
        : [],
    [roots],
  );
  const readable = usable.filter(({ path }) => known.get(path) !== null);
  const [chosen, setChosen] = useState<string | null>(null);
  const root =
    readable.find(({ path }) => path === saved) ??
    readable.find(({ path }) => path === chosen) ??
    null;
  const choosing = root === null && readable.length > 0;
  useEffect(() => {
    if (!choosing) return;
    let current = true;
    const paths = usable.map(({ path }) => path);
    void counts.within(paths, CHOICE_MS).then((found) => {
      if (!current) return;
      const open = usable.filter(({ path }) => found.get(path) !== null);
      setChosen(pickRoot(open, null, found)?.path ?? null);
    });
    return () => {
      current = false;
    };
  }, [choosing, counts, usable]);
  const shown = root?.path ?? null;
  useEffect(() => {
    if (shown !== null) counts.ask([shown]);
  }, [counts, shown]);
  return {
    roots,
    root,
    choosing,
    counts,
    reload: () => {
      setAttempt((count) => count + 1);
      reload();
    },
  };
}

/** Undefined when the computer did not answer, which says nothing of the folder. */
async function countChanges(
  remote: Live,
  runningDir: string,
): Promise<number | null | undefined> {
  try {
    const git = await request(remote, "git.getCapabilities", {
      hostId: remote.hostId,
      runningDir,
      ignoreWhitespace: false,
    });
    if (!git.available) return null;
    const status = await request(remote, "git.listChangedFiles", {
      hostId: remote.hostId,
      runningDir,
      ignoreWhitespace: false,
      includeSubmodules: false,
    });
    return status.files.length;
  } catch {
    return undefined;
  }
}
