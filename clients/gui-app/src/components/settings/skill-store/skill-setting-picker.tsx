import { useRef, useState, type ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { useSkillRepositoriesQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillSetMode,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillIsFollowed,
  skillName,
  skillSettingOf,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { pausedWords, replaceEditsQuestion } from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";
import { replacedOnAutoUpdate, settingOptions } from "./skill-setting-options";

/**
 * A skill's setting, in its row and over the skill when it is open. Auto-update
 * on a skill with edits of its own asks first, since the repository's version
 * replaces them.
 */
export function SkillSettingPicker(props: {
  /** The page's, whose list the skill is in. */
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly look: "boxed" | "quiet";
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { environmentId, skill } = props;
  const setMode = useSkillSetMode(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const repositories = useSkillRepositoriesQuery(
    skillIsFollowed(skill) && skill.reviewer
      ? (skill.owner.environmentId ?? environmentId)
      : null,
  );
  const [asks, setAsks] = useState(false);
  const select = useRef<HTMLButtonElement>(null);
  const editedFrom = replacedOnAutoUpdate(skill);
  if (asks && editedFrom === null) setAsks(false);
  return (
    <>
      <SkillModeSelect
        ref={select}
        value={skillSettingOf(skill)}
        options={settingOptions(skill, repositories.data ?? [], props.onReview)}
        disabled={writing}
        memberReadOnly={!skill.reviewer}
        pending={setMode.isPending}
        paused={pausedWords(skill)}
        ariaLabel={
          props.look === "boxed" ? "Mode" : `Mode of ${skillName(skill)}`
        }
        look={props.look}
        onChange={(setting) => {
          if (setting === "auto_update" && editedFrom !== null) setAsks(true);
          else setMode.mutate(setting);
        }}
      />
      {asks && editedFrom !== null ? (
        <SetModeQuestionDialog
          {...replaceEditsQuestion(
            [skillName(skill)],
            skill.owner.kind === "user",
          )}
          disabled={writing}
          pending={setMode.isPending}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            select.current?.focus();
          }}
          onCancel={() => setAsks(false)}
          onConfirm={() =>
            setMode.mutate("auto_update", { onSettled: () => setAsks(false) })
          }
        />
      ) : null}
    </>
  );
}

/** Asked before a mode does more than say who decides: it replaces edits, or takes changes in or out of use. */
export function SetModeQuestionDialog(props: {
  readonly title: string;
  readonly description: string;
  readonly action: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  /** Gives the keyboard back: the list whose choice asked is gone by then. */
  readonly onCloseAutoFocus: (event: Event) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onCancel();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <div className="flex flex-col gap-1.5 p-5">
          <DialogTitle className="wrap-anywhere">{props.title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {props.description}
          </DialogDescription>
        </div>
        <DialogFooter ref={keepNoticesAbove}>
          <Button
            type="button"
            variant="ghost"
            size="default-touch"
            disabled={props.pending}
            onClick={props.onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="default-touch"
            disabled={props.disabled || props.pending}
            onClick={props.onConfirm}
          >
            {props.pending ? <MutedAgentSpinner /> : null}
            {props.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
