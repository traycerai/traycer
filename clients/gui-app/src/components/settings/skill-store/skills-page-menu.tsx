import type { ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { NewSkillsMenuSection } from "./new-skills-menu-section";

/**
 * The Skills page's ⋯ menu: the settings of the picked environment's skills,
 * which hold for a task or bot pick too, since those are its environment's.
 * An unnamed team has no setting, so the button is not drawn: an empty menu
 * is a control that does nothing.
 */
export function SkillsPageMenu(props: {
  /** Null while the team is not named yet. */
  readonly environment: SkillsPickEnvironment | null;
}): ReactNode {
  if (props.environment === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <NewSkillsMenuSection environment={props.environment} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
