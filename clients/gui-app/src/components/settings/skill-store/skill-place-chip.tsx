import type { ReactNode, Ref } from "react";
import { ChevronDown } from "lucide-react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type {
  SkillInUse,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  placeChipWords,
  type PlaceWords,
} from "@/lib/skill-store/skill-store-words";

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
        <PlaceChipLabel words={words} places={props.places} />
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * The header chip of a skill the person can widen: the same chip and
 * tooltip, with a chevron, as the trigger of the Widen to menu it sits in.
 */
export function SkillPlaceMenuChip(props: {
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
  /** Where the keyboard returns once the widening question closes. */
  readonly ref: Ref<HTMLButtonElement>;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const words = placeChipWords(props.places, props.owner, personal);
  return (
    <DropdownMenuTrigger asChild>
      <TooltipWrapper
        label={words.tooltip}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <Badge asChild variant="muted" className="max-w-full min-w-0 shrink">
          <button type="button" ref={props.ref}>
            <PlaceChipLabel words={words} places={props.places} />
            <ChevronDown data-icon="inline-end" aria-hidden />
          </button>
        </Badge>
      </TooltipWrapper>
    </DropdownMenuTrigger>
  );
}

function PlaceChipLabel(props: {
  readonly words: PlaceWords;
  readonly places: SkillInUse["places"];
}): ReactNode {
  return (
    <>
      <span className="min-w-0 truncate">{props.words.text}</span>
      {props.places.length > 1 ? (
        <span className="sr-only"> {props.words.tooltip}</span>
      ) : null}
    </>
  );
}
