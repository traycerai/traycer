import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
  useEpicShown,
  useEpicSnapshotFetchError,
} from "@/lib/epic-selectors";
import type { BotListStatus } from "./task-rail-context";

export function useBotListStatus(
  hostId: string | null,
  team: BotListStatus,
): BotListStatus {
  const answered = useEpicChatRecordListAuthoritative();
  const failed = useEpicChatRecordListFailed();
  const shown = useEpicShown();
  const snapshotError = useEpicSnapshotFetchError();
  const legacy = useHostMethodSupport(hostId, "epic.listChatRecords") === false;
  // Only the snapshot answers for a legacy host. A failed refresh
  // does not invalidate a snapshot the task has already shown.
  if (
    team === "failed" ||
    (!shown && snapshotError !== null) ||
    (failed && !legacy)
  )
    return "failed";
  if (!shown || (!answered && !legacy)) return "pending";
  return team;
}
