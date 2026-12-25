import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useUsageBotStatus } from "@/components/task-bots/use-usage-bot-status";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { holdEpicSession } from "@/lib/epics/epic-parking-open-tabs";
import { EpicSessionProvider } from "@/providers/epic-session-provider";

interface HeldBot {
  readonly taskId: string;
  readonly holderId: string;
  readonly botChatId: string;
  readonly botOwnerKey: string;
  readonly opening: number;
}

/** Draws the bot that was opened over this Settings page. */
export function BotOverSettings(): ReactNode {
  // A bot's window can open a Settings page over itself. That page leaves the
  // window to the one below.
  const [aboveBot] = useState(
    () => useBotSettingsDialogStore.getState().target !== null,
  );
  const target = useBotSettingsDialogStore((state) => state.target);
  if (
    aboveBot ||
    target?.holderId === undefined ||
    target.botOwnerKey === undefined
  )
    return null;
  const { taskId, holderId, botChatId, botOwnerKey, opening } = target;
  return (
    <HeldTask
      key={opening}
      bot={{ taskId, holderId, botChatId, botOwnerKey, opening }}
    />
  );
}

/** Holds the bot's task open, as its tab would, for as long as it is drawn. */
function HeldTask({ bot }: { readonly bot: HeldBot }): ReactNode {
  const { taskId, holderId, opening } = bot;
  useLayoutEffect(() => {
    const release = holdEpicSession(taskId, holderId);
    setEpicSurfaceVisibility(taskId, holderId, true);
    return () => {
      setEpicSurfaceVisibility(taskId, holderId, false);
      release();
    };
  }, [taskId, holderId]);
  const drawn = useRef(false);
  useLayoutEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
      // The bot closes with its Settings page. Strict Mode's replay draws it
      // again before this runs.
      queueMicrotask(() => {
        if (!drawn.current) closeOpening(opening);
      });
    };
  }, [opening]);
  return (
    <EpicSessionProvider epicId={taskId} tabId={holderId}>
      <EpicViewTabContext.Provider value={holderId}>
        <BotOnceReady bot={bot} />
      </EpicViewTabContext.Provider>
    </EpicSessionProvider>
  );
}

function BotOnceReady({ bot }: { readonly bot: HeldBot }): ReactNode {
  const status = useUsageBotStatus(bot);
  const { opening } = bot;
  // Once drawn, the window itself says what becomes of the bot.
  const [ready, setReady] = useState(false);
  if (status === "ready" && !ready) setReady(true);
  const failed = status === "failed" && !ready;
  useEffect(() => {
    if (!failed) return;
    toast("Couldn't open this bot");
    closeOpening(opening);
  }, [failed, opening]);
  return ready ? <BotSettingsDialogMount epicId={bot.taskId} /> : null;
}

function closeOpening(opening: number): void {
  if (useBotSettingsDialogStore.getState().target?.opening === opening)
    closeBotSettings();
}
