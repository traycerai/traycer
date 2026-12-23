import { useState, type ReactNode } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import type { TraycerSkill } from "@/lib/skill-store/skill-store-answers";
import {
  REMOVE_DESCRIPTION,
  TRAYCER_SKILL_MARK,
  removeTitle,
} from "./skill-dialog-words";
import { SkillDialogFrame, SkillDialogMenu } from "./skill-dialog";
import { TraycerSkillFilesTab } from "./skill-files-tab";

/**
 * One of Traycer's skills over the list: its text, and Remove. It always has
 * Traycer's latest text and applies to all of the environment, so it has no
 * setting, no History and nothing under "Applies to". The page closes it once
 * the list no longer has it on.
 */
export function TraycerSkillDialog(props: {
  readonly environmentId: string;
  readonly skill: TraycerSkill;
  readonly onClose: () => void;
}): ReactNode {
  const { environmentId, skill } = props;
  const [asking, setAsking] = useState(false);
  const change = useTraycerSkillChange(environmentId, skill.name);
  const changing = useTraycerSkillChanging(environmentId, skill.name);
  return (
    <SkillDialogFrame
      name={skill.name}
      description={skill.description}
      marks={{ chips: [TRAYCER_SKILL_MARK], derivedFrom: null }}
      appliesTo={null}
      controls={
        <SkillDialogMenu
          canRemove
          waiting={false}
          disabled={changing}
          onRemove={() => setAsking(true)}
        />
      }
      line={null}
      files={
        <TraycerSkillFilesTab environmentId={environmentId} skill={skill} />
      }
      history={null}
      opensOnHistory={false}
      onClose={props.onClose}
      layer={
        <ConfirmDestructiveDialog
          open={asking}
          onOpenChange={setAsking}
          title={removeTitle(skill.name)}
          description={REMOVE_DESCRIPTION}
          cascadeSummary={null}
          actionLabel="Remove"
          isPending={changing}
          blockedReason={null}
          onConfirm={() =>
            change.mutate(false, { onError: () => setAsking(false) })
          }
        />
      }
    />
  );
}
