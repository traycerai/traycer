import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import {
  authorIsAgent,
  authorName,
  authorWhere,
} from "@/lib/skill-store/skill-store-words";
import { AuthorPicture } from "./author-picture";

/**
 * Who last changed a skill, as a small picture, and how long ago. A first
 * reader would take them for whoever created the skill, so the tooltip says
 * what they did. A leaf, so the minute clock repaints only this.
 */
export function LastChanged(props: {
  readonly by: Author | null;
  readonly at: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  if (props.by === null) return <AgeAlone age={age} />;
  const said = whoDidIt("Last changed", props.by, age);
  return (
    <TooltipWrapper label={said} side="top" sideOffset={undefined} align="end">
      <span className="flex min-w-0 items-center gap-1.5 text-ui-xs whitespace-nowrap text-muted-foreground">
        <AuthorPicture author={props.by} />
        <span aria-hidden className="tabular-nums">
          {age}
        </span>
        <span className="sr-only">{said}</span>
      </span>
    </TooltipWrapper>
  );
}

/** Who removed a skill, by name, and how long ago; where an agent works is in the tooltip. */
export function RemovedBy(props: {
  readonly by: Author | null;
  readonly at: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  if (props.by === null) return <AgeAlone age={age} />;
  const said = whoDidIt("Removed", props.by, age);
  return (
    <TooltipWrapper label={said} side="top" sideOffset={undefined} align="end">
      <span className="flex min-w-0 items-center text-ui-xs whitespace-nowrap text-muted-foreground">
        <span aria-hidden className="flex min-w-0 items-center">
          <span className="flex min-w-0 items-center gap-0.5">
            {authorIsAgent(props.by) ? (
              <Bot className="size-3 shrink-0" aria-hidden />
            ) : null}
            <span className="min-w-0 truncate">{authorName(props.by)}</span>
          </span>
          <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
        </span>
        <span className="sr-only">{said}</span>
      </span>
    </TooltipWrapper>
  );
}

function AgeAlone(props: { readonly age: string }): ReactNode {
  return (
    <span className="text-ui-xs text-muted-foreground tabular-nums">
      {props.age}
    </span>
  );
}

/**
 * The tooltip's sentence, also the accessible text: a row is one button, so a
 * keyboard never lands on the tooltip's trigger inside it.
 */
function whoDidIt(
  event: "Last changed" | "Removed",
  by: Author,
  age: string,
): string {
  const where = authorWhere(by);
  return `${event} by ${authorName(by)}, ${ageInSentence(age)}.${where === null ? "" : ` ${where}`}`;
}

/** "4h ago"; a change old enough to be told by its date keeps the date. */
function ageInSentence(age: string): string {
  if (age === "now") return "just now";
  return /^\d+[mhdw]$/.test(age) ? `${age} ago` : age;
}
