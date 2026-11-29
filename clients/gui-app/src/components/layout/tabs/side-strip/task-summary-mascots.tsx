import { useSyncExternalStore, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

/** The most mascots the selected row's summary draws. */
const SUMMARY_MASCOT_LIMIT = 4;

/**
 * The selected task's bots as a row of mascots, read from its open session;
 * nothing while the session is not open yet.
 */
export function TaskSummaryMascots(props: {
  readonly taskId: string;
}): ReactNode {
  const registry = getOpenEpicRegistry();
  const { taskId } = props;
  const handle = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(taskId),
    () => null,
  );
  if (handle === null) return null;
  return (
    <EpicSessionContext.Provider value={handle}>
      <MascotRow taskId={taskId} />
    </EpicSessionContext.Provider>
  );
}

function MascotRow(props: { readonly taskId: string }): ReactNode {
  const bots = useOpenTaskBots(props.taskId);
  if (bots.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
      {bots.slice(0, SUMMARY_MASCOT_LIMIT).map((bot) => (
        <BotMascot
          key={bot.chat.id}
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          size="xs"
        />
      ))}
    </span>
  );
}
