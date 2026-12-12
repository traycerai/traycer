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
 * Extra places stay in the accessible name, beside the visible "+N", and only
 * when there is more than one place. A single place's tooltip is a
 * description, not another name. The list chip takes no tab index: the row is
 * already a button, and a focusable descendant would take the click. The
 * header chip is a tab stop. Hover still opens the same tooltip in both
 * places. The header's dialog sends its opening focus to the panel, so
 * landing on this chip does not raise the tooltip over the Escape that
 * closes the dialog.
 */
export function SkillPlaceChip(props: {
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
  readonly keyboard: boolean;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const words = placeChipWords(props.places, props.owner, personal);
  const extraNames = props.places.length > 1 ? words.tooltip : null;
  return (
    <TooltipWrapper
      label={words.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      {/* The badge's `shrink-0` keeps a nowrap label at full width, so a tight
          column shows the border and none of the words. */}
      <Badge
        variant="muted"
        tabIndex={props.keyboard ? 0 : undefined}
        className="max-w-full min-w-0 shrink"
      >
        <span className="min-w-0 truncate">{words.text}</span>
        {extraNames === null ? null : (
          <span className="sr-only"> {extraNames}</span>
        )}
      </Badge>
    </TooltipWrapper>
  );
}
