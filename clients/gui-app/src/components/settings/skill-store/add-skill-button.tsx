import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The Skills page's "Add skill": a skill added here goes into the pick's
 * environment and starts out applying to the pick.
 */
export function AddSkillButton(): ReactNode {
  return (
    <Button type="button" variant="outline" size="sm">
      <Plus />
      Add skill
    </Button>
  );
}
