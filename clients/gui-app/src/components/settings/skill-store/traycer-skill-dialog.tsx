import type { ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { TraycerSkill } from "@/lib/skill-store/skill-store-answers";
import {
  skillModeLabel,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { TRAYCER_SKILL_MARK, UPDATES_WITH_THE_APP } from "./skill-dialog-words";
import { SkillDialogFrame } from "./skill-dialog";
import { traycerRowKey } from "./skill-list-model";
import { TraycerSkillFilesTab } from "./skill-files-tab";
import { TraycerSkillSwitchAndBin } from "./skill-switch-and-bin";

/**
 * One of Traycer's skills over the list: its text, and its switch. It always
 * has Traycer's latest text and applies to all of the environment, so its mode
 * is only said, and it has no History and nothing under "Who gets it".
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
      rowKey={traycerRowKey(skill.name)}
      name={skill.name}
      marks={{ team: null, chips: [TRAYCER_SKILL_MARK], derivedFrom: null }}
      appliesTo={null}
      controls={
        <>
          <TooltipWrapper
            label={UPDATES_WITH_THE_APP}
            side="bottom"
            sideOffset={undefined}
            align="end"
          >
            <span className="pe-1.5 text-ui-xs text-muted-foreground">
              {skillModeLabel("auto_update")}
            </span>
          </TooltipWrapper>
          <TraycerSkillSwitchAndBin
            place="opened"
            environment={environment}
            bot={props.bot}
            name={skill.name}
            off={skill.off}
          />
        </>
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
