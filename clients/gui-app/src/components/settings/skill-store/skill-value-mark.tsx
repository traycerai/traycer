import type { ReactNode } from "react";
import { Bot, GitBranch, Globe, Layers, User, Users } from "lucide-react";
import { taskBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import type { ValueMark } from "./skill-table-model";

/**
 * The picture before who gets a skill or where it is from. Every kind takes
 * the same box, so the names after it line up. It is decoration: the name is
 * always beside it.
 */
export function SkillValueMark(props: { readonly mark: ValueMark }): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
    >
      <Drawn mark={props.mark} />
    </span>
  );
}

function Drawn({ mark }: { readonly mark: ValueMark }): ReactNode {
  switch (mark.kind) {
    case "environment":
      return mark.personal ? (
        <User className="size-3.5" />
      ) : (
        <Users className="size-3.5" />
      );
    case "team":
      return <Users className="size-3.5" />;
    case "everywhere":
      return <Globe className="size-3.5" />;
    case "task":
      return <Layers className="size-3.5" />;
    case "factory":
      return (
        <FactoryBadge
          color={taskBadgeColor(mark.appearance)}
          className={undefined}
        />
      );
    case "bot":
      return (
        <BotMascot
          chatId={mark.chatId}
          appearance={mark.appearance}
          taskId={mark.taskId}
          size="xs"
        />
      );
    case "hidden-bot":
      return <Bot className="size-3.5" />;
    case "repository":
      return <GitBranch className="size-3.5" />;
  }
}
