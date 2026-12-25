import type { WorktreeListBindingsForEpicResponseV12 } from "@traycer/protocol/host/worktree-schemas";
import { useMemo } from "react";
import type { Task } from "../../../client";
import { request } from "../../create/creation";
import type { Live } from "../read";
import { useLoad, type Load } from "./load";
import { taskRoots, type Root } from "./roots";
import { sampleRoots } from "./sample";

/** The task's folders on this computer. */
export function useRoots(
  remote: Live | null,
  task: Task,
  purpose: "git" | "directory",
  selected: string | null,
): { roots: Load<readonly Root[]>; reload: () => void } {
  const { result, reload } =
    useLoad<WorktreeListBindingsForEpicResponseV12 | null>({
      remote,
      subject: task.id,
      revision: 0,
      recent: null,
      load: async (source) =>
        source &&
        request(source, "worktree.listBindingsForEpic", {
          epicId: task.id,
          purpose,
        }),
    });
  const roots = useMemo((): Load<readonly Root[]> => {
    if (result.status !== "ready") return result;
    return {
      ...result,
      data:
        result.data === null || remote === null
          ? sampleRoots
          : taskRoots(result.data, remote.hostId, selected),
    };
  }, [result, remote, selected]);
  return { roots, reload };
}
