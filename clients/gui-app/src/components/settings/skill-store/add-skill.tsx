import { useState, type ReactNode } from "react";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { AddSkillButton } from "./add-skill-button";
import { AddSkillDialog } from "./add-skill-dialog";

/**
 * "Add skill" and the dialog it opens. `canAdd` is false until the person is
 * known to have the environment; the dialog closes when they no longer do.
 */
export function AddSkill(props: {
  readonly environment: SkillsPickEnvironment;
  readonly canAdd: boolean;
  /** A skill added here is in use, and in the list. */
  readonly onAdded: () => void;
}): ReactNode {
  const { canAdd } = props;
  const [adding, setAdding] = useState(false);
  if (adding && !canAdd) setAdding(false);
  return (
    <>
      <AddSkillButton onAdd={canAdd ? () => setAdding(true) : null} />
      {adding ? (
        <AddSkillDialog
          environment={props.environment}
          onAdded={props.onAdded}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </>
  );
}
