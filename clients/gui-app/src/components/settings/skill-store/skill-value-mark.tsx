import type { ReactNode } from "react";
import { Bot, GitBranch, Layers, Pencil, User, Users } from "lucide-react";
import { taskBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { TraycerIcon } from "@/components/home/pickers/harness-icons";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import type { ValueMark } from "./table-values";

/** Providers that share a folder can be many, and would leave no room for their names. */
const MOST_PROVIDERS = 4;

/**
 * The picture before who gets a skill or where it is from. Every kind takes
 * the same box, so the names after it line up, but for several providers,
 * which take one each. It is decoration: the name is always beside it.
 */
export function SkillValueMark({
  mark,
}: {
  readonly mark: ValueMark;
}): ReactNode {
  if (mark.kind !== "providers")
    return (
      <MarkBox>
        <Drawn mark={mark} />
      </MarkBox>
    );
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      {mark.providerIds.slice(0, MOST_PROVIDERS).map((providerId) => (
        <MarkBox key={providerId}>
          <HarnessIcon
            harnessId={providerIdToGuiHarnessId(providerId)}
            className="size-3.5"
          />
        </MarkBox>
      ))}
    </span>
  );
}

/** The name after the picture, on one line. A repository's is cut at its start: what tells two of one owner apart is at the end. */
export function SkillValueName(props: {
  readonly mark: ValueMark | null;
  readonly name: string;
}): ReactNode {
  return props.mark?.kind === "repository" ? (
    <StartTruncatedText className="min-w-0">{props.name}</StartTruncatedText>
  ) : (
    <span className="min-w-0 truncate">{props.name}</span>
  );
}

function MarkBox(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
    >
      {props.children}
    </span>
  );
}

function Drawn({
  mark,
}: {
  readonly mark: Exclude<ValueMark, { readonly kind: "providers" }>;
}): ReactNode {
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
    case "everyone":
      return <Users className="size-3.5" />;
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
      return mark.bot === null ? (
        <Bot className="size-3.5" />
      ) : (
        <BotMascot {...mark.bot} size={14} />
      );
    case "made_here":
      return <Pencil className="size-3.5" />;
    case "repository":
      return <GitBranch className="size-3.5" />;
    case "traycer":
      return <TraycerIcon className="size-3.5" />;
  }
}
