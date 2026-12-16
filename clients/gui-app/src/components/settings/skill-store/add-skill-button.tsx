import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";

/**
 * The Skills page's "Add skill": a skill added here goes into the pick's
 * environment and starts out applying to the pick.
 */
export function AddSkillButton(props: { readonly pick: SkillsPick }): ReactNode {
  return (
    <Button type="button" variant="outline" size="sm">
      <Plus />
      Add skill
    </Button>
  );
}
