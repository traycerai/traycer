import type { ReactNode } from "react";
import { Bot, GitBranch, Globe, Layers, User, Users } from "lucide-react";
import { taskBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { TraycerIcon } from "@/components/home/pickers/harness-icons";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import type { ValueMark } from "./table-values";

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
    case "person":
      return <User className="size-3.5" />;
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
      return <Bot className="size-3.5" />;
    case "repository":
      return <GitBranch className="size-3.5" />;
    case "traycer":
      return <TraycerIcon className="size-3.5" />;
    case "provider":
      return (
        <HarnessIcon
          harnessId={providerIdToGuiHarnessId(mark.providerId)}
          className="size-3.5"
        />
      );
  }
}
