import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The Skills page's "Add skill": a skill added here goes into the pick's
 * environment and starts out applying to the pick. Off while the
 * environment's frame cannot open the dialog.
 */
export function AddSkillButton(props: {
  readonly onAdd: (() => void) | null;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={props.onAdd === null}
      onClick={props.onAdd ?? undefined}
    >
      <Plus />
      Add skill
    </Button>
  );
}
