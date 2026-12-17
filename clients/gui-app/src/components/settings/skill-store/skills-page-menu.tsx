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
 */
export function SkillsPageMenu(props: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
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
