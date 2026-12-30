import { useEffect } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { reopenReleasedDrafts } from "@/lib/bots-in-tasks/start-thread";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * On the website, brings back the new-chat boxes a sign-out closed in this
 * task. It waits until the task has opened its own first tabs, or has none to
 * open: a box in an empty task would stand in for its bots.
 */
export function useReopenReleasedDrafts(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly active: boolean;
}): void {
  const { epicId, tabId, active } = props;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const hasTabs = useEpicCanvasStore(
    (state) =>
      Object.keys(state.canvasByTabId[tabId]?.tilesByInstanceId ?? {}).length >
      0,
  );
  const poolServesTask = useEpicSessionHostId() === POOL_HOST_ID;
  const recordsAnswered = useEpicChatRecordListAuthoritative();
  const hasLiveChat = useEpicStore((state) =>
    state.chats.allIds.some((id) => state.chats.byId[id].archivedAt === null),
  );
  const landed =
    hasTabs || (recordsAnswered && !poolServesTask && !hasLiveChat);
  useEffect(() => {
    if (!isWebApp() || !active || !landed || userId === null) return;
    reopenReleasedDrafts(userId, epicId).catch((error: unknown) => {
      appLogger.warn("[chat-draft] unsent new chats were not reopened", {
        error: describeLogError(error),
      });
    });
  }, [active, epicId, landed, userId]);
}
