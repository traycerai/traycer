import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The Skills page's "Add skill". Off while the person is not yet known to have
 * the environment.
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
