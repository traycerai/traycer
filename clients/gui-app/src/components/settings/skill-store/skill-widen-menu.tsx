import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillWiden,
  useSkillWriteOnItsWay,
  widenableSkill,
  type WidenableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import type {
  SkillOwner,
  SkillWidening,
  SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import {
  placeWords,
  type PlaceWords,
} from "@/lib/skill-store/skill-store-words";
import {
  TASK_LEVEL,
  WIDEN_NEEDS_APPROVAL,
  WIDEN_TO,
  everyAgentInTask,
  widenDescription,
  widenTitle,
} from "./skill-dialog-words";
import { SkillPlaceChip, SkillPlaceMenuChip } from "./skill-place-chip";

/**
 * The open skill's place chip. Where the person can widen the skill, it opens
 * Widen to with only the wider places the store offers, never another bot or
 * task, and a choice asks once before it is sent, since only an agent can
 * narrow it again. Otherwise it is the plain chip, including while a change
 * the person can see waits on the skill.
 */
export function SkillHeaderPlaceChip(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const widenable = widenableSkill(props.skill);
  if (widenable === null)
    return (
      <SkillPlaceChip
        places={props.skill.inUse.places}
        owner={props.skill.owner}
        keyboard
      />
    );
  return (
    <WidenMenu
      environmentId={props.environmentId}
      skill={props.skill}
      widenable={widenable}
    />
  );
}

/** A widening's name in the menu and the question, and its hint in the menu. */
function wideningWords(
  to: SkillWidening,
  owner: SkillOwner,
  personal: boolean,
): PlaceWords {
  return to.kind === "factory"
    ? { text: to.name, tooltip: everyAgentInTask(to.name) }
    : placeWords(to, owner, personal);
}

function WidenMenu(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly widenable: WidenableSkill;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const [chosen, setChosen] = useState<SkillWidening | null>(null);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const chipRef = useRef<HTMLButtonElement>(null);
  const { owner } = props.skill;
  return (
    <>
      <DropdownMenu>
        <SkillPlaceMenuChip
          ref={chipRef}
          places={props.skill.inUse.places}
          owner={owner}
        />
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>{WIDEN_TO}</DropdownMenuLabel>
          {props.skill.inUse.wider.map((to) => {
            const words = wideningWords(to, owner, personal);
            return (
              <TooltipWrapper
                key={to.kind}
                label={words.tooltip}
                side="right"
                sideOffset={undefined}
                align={undefined}
              >
                {/* Off while a write on the skill is on its way, as Remove is. */}
                <DropdownMenuItem
                  disabled={writing}
                  onSelect={() => setChosen(to)}
                >
                  <span className="min-w-0 truncate">{words.text}</span>
                  {to.kind === "factory" ? (
                    <DropdownMenuShortcut>{TASK_LEVEL}</DropdownMenuShortcut>
                  ) : null}
                </DropdownMenuItem>
              </TooltipWrapper>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {chosen === null ? null : (
        <WidenQuestion
          environmentId={props.environmentId}
          skill={props.skill}
          widenable={props.widenable}
          to={chosen}
          destination={wideningWords(chosen, owner, personal).text}
          chip={chipRef}
          onClose={() => setChosen(null)}
        />
      )}
    </>
  );
}

/**
 * The one question before a widening is sent. Its sentence is said before the
 * store answers, so it says the widening waits for an admin where the store
 * holds a member's change: on a frozen skill, and on its way to Everywhere.
 * The notice afterwards says what the store did.
 */
function WidenQuestion(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly widenable: WidenableSkill;
  readonly to: SkillWidening;
  readonly destination: string;
  readonly chip: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const widen = useSkillWiden(props.environmentId, props.widenable);
  const waits =
    !props.skill.reviewer &&
    (props.skill.frozen || props.to.kind === "all_users");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !widen.isPending) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
        onCloseAutoFocus={(event) => {
          // The menu item that opened the question is gone by now. The chip
          // is where the person was, unless the widening redrew it.
          const chip = props.chip.current;
          if (chip === null || !chip.isConnected) return;
          event.preventDefault();
          chip.focus();
        }}
      >
        <div className="flex flex-col gap-1.5 p-5">
          <DialogTitle className="wrap-anywhere">
            {widenTitle(props.widenable.name, props.destination)}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {waits
              ? WIDEN_NEEDS_APPROVAL
              : widenDescription(props.to, personal)}
          </DialogDescription>
        </div>
        <DialogFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={widen.isPending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={widen.isPending}
            onClick={() => widen.mutate(props.to, { onSuccess: props.onClose })}
          >
            {widen.isPending ? <MutedAgentSpinner /> : null}
            Widen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
