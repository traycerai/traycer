import { useMemo } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskChatCensus } from "./chat-title-kind";
import type { TaskChatCensus } from "./classify-task-chat";

/** The open task's census, recomputed when its chats or artifacts change. */
export function useTaskChatCensus(): TaskChatCensus {
  const chats = useEpicStore((state) => state.chats);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(
    () => taskChatCensus({ chats, artifacts, deletedArtifacts }),
    [chats, artifacts, deletedArtifacts],
  );
}
