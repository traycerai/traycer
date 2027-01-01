import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { OpeningSign } from "@/components/loading/opening-sign";
import {
  closeBotSettings,
  drawsBotWindow,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
  type PendingUsage,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useUsageBotStatus } from "@/components/task-bots/use-usage-bot-status";
import { botSettingsDialog } from "@/components/late-parts";
import { useLoadWhile } from "@/lib/deferred-window";
import {
  endUnaskedLeave,
  useUnaskedBotLeaveStore,
} from "@/stores/task-bots/unasked-bot-leave-store";

/**
 * A bot's settings for the task this surface shows, which load when a bot of
 * it is first opened. Mounted once per task surface.
 */
export function BotSettingsWindow(props: {
  readonly epicId: string;
  /** Whether this surface takes a request made before its task was open. */
  readonly usageActive: boolean;
}): ReactNode {
  const { epicId, usageActive } = props;
  const viewTabId = useEpicViewTabId();
  const pendingUsage = useBotSettingsDialogStore((state) =>
    state.pendingUsage?.bot.taskId === epicId ? state.pendingUsage : null,
  );
  const opening = useBotSettingsDialogStore(
    ({ target }) =>
      target !== null &&
      viewTabId !== null &&
      drawsBotWindow(target, epicId, viewTabId),
  );
  const leaving = useUnaskedBotLeaveStore((state) =>
    state.leaves.some((leave) => leave.taskId === epicId),
  );
  const loaded = useLoadWhile(
    botSettingsDialog,
    opening || leaving || pendingUsage !== null,
    () => {
      toast.error("Couldn't open this bot. Reload Traycer and try again.");
      closeBotSettings();
      for (const leave of useUnaskedBotLeaveStore.getState().leaves) {
        if (leave.taskId === epicId) endUnaskedLeave(leave.id);
      }
    },
  );
  return (
    <>
      {usageActive && viewTabId !== null && pendingUsage !== null ? (
        <PendingUsageEditor request={pendingUsage} tabId={viewTabId} />
      ) : null}
      {loaded ? <botSettingsDialog.WhenLoaded epicId={epicId} /> : null}
      {opening && !loaded ? <OpeningSign /> : null}
    </>
  );
}

function PendingUsageEditor({
  request,
  tabId,
}: {
  readonly request: PendingUsage;
  readonly tabId: string;
}): ReactNode {
  // Mounted only once the destination is focused. Retire the request on
  // departure, allowing Strict Mode's immediate effect replay to reclaim it.
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      queueMicrotask(() => {
        if (!active.current) settleUsageBotSettings(request, null);
      });
    };
  }, [request]);
  const status = useUsageBotStatus(request.bot);
  useEffect(() => {
    if (status !== "pending")
      settleUsageBotSettings(request, status === "ready" ? tabId : null);
  }, [request, tabId, status]);
  return null;
}
