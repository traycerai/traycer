import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { botSettingsDialog } from "@/components/late-parts";
import { BotSettingsWindow } from "@/components/task-bots/bot-settings-window";
import {
  BotWindowPlaceContext,
  type BotWindowPlace,
} from "@/components/task-bots/bot-window-place";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { ShowBotTaskContext } from "@/components/task-bots/bot-settings-leave";
import { useUsageBotStatus } from "@/components/task-bots/use-usage-bot-status";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import {
  useSettingsPresence,
  type SettingsPresence,
} from "@/hooks/settings/use-settings-presence";
import { useRetireImportedUnseen } from "@/hooks/session-import/use-retire-imported-unseen";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { HeldTaskSession } from "./held-task-session";
import { HELD_TASK_DEADLINE_MS } from "./held-task-deadline";

interface HeldBot {
  readonly taskId: string;
  readonly holderId: string;
  readonly botChatId: string;
  readonly botOwnerKey: string;
  readonly opening: number;
}

const OVER_SETTINGS: Record<SettingsPresence, BotWindowPlace> = {
  shown: { over: "settings", closed: false, behind: false },
  behind: { over: "settings", closed: false, behind: true },
  closed: { over: "settings", closed: true, behind: false },
};

/**
 * Draws the bot that was opened over Settings. Beside the app and not in
 * Settings, which can be drawn anew or close: what the person has typed in the
 * bot's window must outlive that.
 */
export function BotOverSettings(): ReactNode {
  const target = useBotSettingsDialogStore((state) => state.target);
  if (target?.holderId === undefined || target.botOwnerKey === undefined)
    return null;
  const { taskId, holderId, botChatId, botOwnerKey, opening } = target;
  return (
    <OpenedBot
      key={opening}
      bot={{ taskId, holderId, botChatId, botOwnerKey, opening }}
    />
  );
}

function OpenedBot({ bot }: { readonly bot: HeldBot }): ReactNode {
  const { taskId, holderId, opening } = bot;
  useRetireImportedUnseen(taskId);
  const settings = useSettingsPresence();
  const navigate = useNavigate();
  // The app behind Settings can be on any page, and a phone is on Settings' own.
  const showTask = (): void => {
    closeSystemOverlay();
    activateTabIntent(
      navigate,
      openEpicTabIntent({ epicId: taskId, focus: undefined }),
      undefined,
    );
  };
  useEffect(() => {
    // Beside the task, which opens at the same time. The window reports a
    // failure.
    botSettingsDialog.preload().catch(() => undefined);
  }, []);
  const drawn = useRef(false);
  useLayoutEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
      // Strict Mode's replay draws it again before this runs.
      queueMicrotask(() => {
        if (!drawn.current) closeOpening(opening);
      });
    };
  }, [opening]);
  const closed = settings === "closed";
  return (
    <PortalConcealmentProvider value={settings === "behind"}>
      <BotWindowPlaceContext value={OVER_SETTINGS[settings]}>
        <ShowBotTaskContext value={showTask}>
          <HeldTaskSession taskId={taskId} holderId={holderId}>
            <BotOnceReady bot={bot} settingsClosed={closed} />
          </HeldTaskSession>
        </ShowBotTaskContext>
      </BotWindowPlaceContext>
    </PortalConcealmentProvider>
  );
}

function BotOnceReady(props: {
  readonly bot: HeldBot;
  readonly settingsClosed: boolean;
}): ReactNode {
  const { bot } = props;
  const status = useUsageBotStatus(bot);
  const { opening } = bot;
  // Once drawn, the window handles closing so it can ask about unsaved input.
  const [ready, setReady] = useState(false);
  if (status === "ready" && !ready) setReady(true);
  const late = useLoadDeadline(
    status === "pending" && !ready ? bot.holderId : null,
    HELD_TASK_DEADLINE_MS,
  );
  const failed = (status === "failed" || late) && !ready;
  useEffect(() => {
    if (!failed) return;
    toast("Couldn't open this bot");
    closeOpening(opening);
  }, [failed, opening]);
  const unwanted = props.settingsClosed && !ready;
  useEffect(() => {
    if (unwanted) closeOpening(opening);
  }, [unwanted, opening]);
  return ready ? (
    <BotSettingsWindow epicId={bot.taskId} usageActive={false} />
  ) : null;
}

function closeOpening(opening: number): void {
  if (useBotSettingsDialogStore.getState().target?.opening === opening)
    closeBotSettings();
}
