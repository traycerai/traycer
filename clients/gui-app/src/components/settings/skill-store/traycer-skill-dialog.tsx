import type { ReactNode } from "react";
import type { TraycerSkill } from "@/lib/skill-store/skill-store-answers";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { TRAYCER_SKILL_MARK } from "./skill-dialog-words";
import { SkillDialogFrame } from "./skill-dialog";
import { TraycerSkillFilesTab } from "./skill-files-tab";
import { TraycerSkillSwitchAndBin } from "./skill-switch-and-bin";

/**
 * One of Traycer's skills over the list: its text, and its switch. It always
 * has Traycer's latest text and applies to all of the environment, so it has no
 * mode, no History and nothing under "Who gets it".
 */
export function TraycerSkillDialog(props: {
  readonly environment: SkillsPickEnvironment;
  /** Whose list it was opened over; null over the whole one. */
  readonly bot: BotPlace | null;
  readonly skill: TraycerSkill;
  readonly onClose: () => void;
}): ReactNode {
  const { environment, skill } = props;
  const { environmentId } = environment;
  return (
    <SkillDialogFrame
      name={skill.name}
      marks={{ team: null, chips: [TRAYCER_SKILL_MARK], derivedFrom: null }}
      appliesTo={null}
      controls={
        <TraycerSkillSwitchAndBin
          place="opened"
          environment={environment}
          bot={props.bot}
          name={skill.name}
          off={skill.off}
        />
      }
      lines={null}
      files={
        <TraycerSkillFilesTab environmentId={environmentId} skill={skill} />
      }
      history={null}
      opensOnHistory={false}
      opensAtReview={false}
      onClose={props.onClose}
    />
  );
}
