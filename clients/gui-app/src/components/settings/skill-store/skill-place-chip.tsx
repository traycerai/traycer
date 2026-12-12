import type { ReactNode } from "react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type {
  SkillInUse,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import { placeChipWords } from "@/lib/skill-store/skill-store-words";

/**
 * Where a skill applies, as a row and the skill's own header show it, worded
 * for the environment whose settings are open: a team's or a person's own.
 */
export function SkillPlaceChip(props: {
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const words = placeChipWords(props.places, props.owner, personal);
  return (
    <TooltipWrapper
      label={words.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Badge variant="muted" className="max-w-full">
        <span className="truncate">{words.text}</span>
      </Badge>
    </TooltipWrapper>
  );
}
