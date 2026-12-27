import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { WaitingChange } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import { authorValue } from "./author-value";
import { SkillValueMark, SkillValueName } from "./skill-value-mark";

/** Who asked: the first by name, and how many more; all of them on hover. */
export function WaitingAuthors(props: {
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
}): ReactNode {
  const { changes } = props;
  const names = changes.map(({ by }) => authorName(by));
  const { mark } = authorValue(changes[0].by);
  return (
    <>
      <TooltipWrapper
        label={<span className="whitespace-pre-line">{names.join("\n")}</span>}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <span aria-hidden className="flex min-w-0 items-center gap-1">
          {mark === null ? null : <SkillValueMark mark={mark} />}
          <SkillValueName mark={mark} name={names[0]} />
          {names.length > 1 ? (
            <span className="shrink-0">+{names.length - 1}</span>
          ) : null}
        </span>
      </TooltipWrapper>
      <span className="sr-only">{names.join(", ")}</span>
    </>
  );
}
