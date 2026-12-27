import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
  useEpicShown,
  useEpicSnapshotFetchError,
} from "@/lib/epic-selectors";
import type { BotListStatus } from "./task-rail-context";

/** Whether the rows a task's lists draw are all its bots. */
export function useBotListStatus(input: {
  readonly aheadCount?: number;
  readonly teammates: BotListStatus;
}): BotListStatus {
  const { aheadCount, teammates } = input;
  const handle = useMaybeOpenEpicHandle();
  const answered = useEpicChatRecordListAuthoritative();
  const failed = useEpicChatRecordListFailed();
  const shown = useEpicShown();
  const snapshotError = useEpicSnapshotFetchError();
  const legacy =
    useHostMethodSupport(handle?.hostId ?? null, "epic.listChatRecords") ===
    false;
  // The computer sends chats ahead of the list only where nobody else has a
  // part in the task. That there are none is for the list itself to say.
  if (aheadCount !== undefined && aheadCount > 0) return "complete";
  // Only the snapshot answers for a legacy host. A failed refresh
  // does not invalidate a snapshot the task has already shown.
  if (
    teammates === "failed" ||
    (!shown && snapshotError !== null) ||
    (failed && !legacy)
  )
    return "failed";
  // Drawn ahead, the task's list looks answered here.
  if (aheadCount !== undefined) return "pending";
  if (!shown || (!answered && !legacy)) return "pending";
  return teammates;
}
