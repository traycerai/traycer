import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { ShowBotTaskContext } from "@/components/task-bots/bot-settings-leave";
import { useUsageBotStatus } from "@/components/task-bots/use-usage-bot-status";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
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

/** Draws the bot that was opened over this Settings page. */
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
    <ShowBotTaskContext value={showTask}>
      <HeldTaskSession taskId={taskId} holderId={holderId}>
        <BotOnceReady bot={bot} />
      </HeldTaskSession>
    </ShowBotTaskContext>
  );
}

function BotOnceReady({ bot }: { readonly bot: HeldBot }): ReactNode {
  const status = useUsageBotStatus(bot);
  const { opening } = bot;
  // Once drawn, the window itself says what becomes of the bot.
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
  return ready ? <BotSettingsDialogMount epicId={bot.taskId} /> : null;
}

function closeOpening(opening: number): void {
  if (useBotSettingsDialogStore.getState().target?.opening === opening)
    closeBotSettings();
}
