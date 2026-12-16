import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";

/**
 * The Skills page's ⋯ menu: the settings of the picked environment's skills,
 * which hold for a task or bot pick too, since those are its environment's.
 * `list` is the page's own read of that environment.
 */
export function SkillsPageMenu(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: UseQueryResult<SkillListAnswer>;
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" />
    </DropdownMenu>
  );
}
