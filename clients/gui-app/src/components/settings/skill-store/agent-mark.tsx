import type { ReactNode } from "react";
import { Bot, Layers } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { AgentShown } from "@/lib/skill-store/skill-store-words";

/**
 * The sign of an agent's change: its bot's mascot in the bot's saved look, or
 * the task's sign where the task stands for it. A plain bot for one this
 * person cannot open, whose look they are not told, or whose chat a server
 * from before it was sent leaves out. `taskId` is the task a bot's sheet icon
 * is read from; `null` takes the surrounding open task's.
 */
export function AgentMark(props: {
  readonly agent: AgentShown;
  readonly taskId: string | null;
  readonly size: "name" | "column";
}): ReactNode {
  const { agent } = props;
  const icon = props.size === "name" ? "size-3 shrink-0" : "size-3.5";
  if (agent.kind === "task") return <Layers className={icon} aria-hidden />;
  if (agent.chatId === null || agent.name === null)
    return <Bot className={icon} aria-hidden />;
  return (
    <BotMascot
      chatId={agent.chatId}
      appearance={agent.appearance}
      taskId={props.taskId}
      size={props.size === "name" ? 12 : "xs"}
    />
  );
}
