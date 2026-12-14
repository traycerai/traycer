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
import { placeChipWords } from "@/lib/skill-store/skill-store-words";

/**
 * How the chip takes focus. `row`: none, since the row is already a button
 * and a focusable descendant would take the click. `header`: a tab stop.
 * `menu`: the button that opens the skill header's Widen to menu, with a
 * chevron, `ref` naming where the keyboard returns after the widening
 * question.
 */
export type PlaceChipControl =
  | "row"
  | "header"
  | { readonly menu: Ref<HTMLButtonElement> };

/**
 * Where a skill applies, as a row and the skill's own header show it, worded
 * for the environment whose settings are open: a team's or a person's own.
 * Extra places stay in the accessible name, beside the visible "+N", and only
 * when there is more than one place. A single place's tooltip is a
 * description, not another name. Hover opens the same tooltip whichever way
 * the chip takes focus. The header's dialog sends its opening focus to the
 * panel, so landing on this chip does not raise the tooltip over the Escape
 * that closes the dialog.
 */
export function SkillPlaceChip(props: {
  readonly places: SkillInUse["places"];
  readonly owner: SkillOwner;
  readonly control: PlaceChipControl;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const words = placeChipWords(props.places, props.owner, personal);
  const menu = typeof props.control === "object" ? props.control.menu : null;
  // The badge's `shrink-0` keeps a nowrap label at full width, so a tight
  // column shows the border and none of the words.
  const badge = (
    <Badge
      variant="muted"
      tabIndex={props.control === "header" ? 0 : undefined}
      className="max-w-full min-w-0 shrink"
    >
      <span className="min-w-0 truncate">{words.text}</span>
      {props.places.length > 1 ? (
        <span className="sr-only"> {words.tooltip}</span>
      ) : null}
      {menu === null ? null : (
        <ChevronDown data-icon="inline-end" aria-hidden />
      )}
    </Badge>
  );
  const chip = (
    <TooltipWrapper
      label={words.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      {menu === null ? (
        badge
      ) : (
        // A finger gets the row's full height to land on; a mouse keeps the
        // badge's own size.
        <button
          type="button"
          ref={menu}
          className="relative inline-flex max-w-full min-w-0 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-['']"
        >
          {badge}
        </button>
      )}
    </TooltipWrapper>
  );
  return menu === null ? (
    chip
  ) : (
    <DropdownMenuTrigger asChild>{chip}</DropdownMenuTrigger>
  );
}
