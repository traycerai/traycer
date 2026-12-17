import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type {
  SkillInUse,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  ownerEnvironmentName,
  reachWords,
} from "@/lib/skill-store/skill-store-words";

/**
 * Where a skill applies, as a row shows it, worded from the skill's owner. It
 * takes no focus, since the row is already a button and a focusable
 * descendant would take the click. Extra places stay in the accessible name,
 * beside the visible "+N", and only when there is more than one place. A
 * single place's tooltip is a description, not another name.
 */
export function SkillPlaceChip(props: {
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
}): ReactNode {
  const words = reachWords(props.places, ownerEnvironmentName(props.owner));
  // The badge's `shrink-0` keeps a nowrap label at full width, so a tight
  // column shows the border and none of the words.
  return (
    <TooltipWrapper
      label={words.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Badge variant="muted" className="max-w-full min-w-0 shrink">
        <span className="min-w-0 truncate">{words.text}</span>
        {props.places.length > 1 ? (
          <span className="sr-only"> {words.tooltip}</span>
        ) : null}
      </Badge>
    </TooltipWrapper>
  );
}
