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
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillWiden,
  useSkillWriteOnItsWay,
  widenBase,
  type SkillWidenWrite,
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
import { SkillPlaceChip } from "./skill-place-chip";

/**
 * The open skill's place chip. Where the version in use offers wider places
 * and nothing waits that the person can see, it opens Widen to with those
 * places alone, never another bot or task, and a choice asks once before it
 * is sent, since only an agent can narrow it again. Otherwise, and while the
 * version is read or where the server offers no widening, it is the plain
 * chip. A question already asked stays open whatever the chip becomes, and
 * its Widen meets the store's stale answer if the skill moved on.
 */
export function SkillHeaderPlaceChip(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const [chosen, setChosen] = useState<ChosenWidening | null>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  // The Skill tab reads this same version for its files: one read serves both.
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.skill.inUse.version,
  );
  const wider = version.data?.wider ?? [];
  const base = widenBase(props.skill);
  return (
    <>
      {wider.length === 0 || base === null || props.skill.waiting.length > 0 ? (
        <SkillPlaceChip
          places={props.skill.inUse.places}
          owner={props.skill.owner}
          control="header"
        />
      ) : (
        <WidenMenu
          skill={props.skill}
          wider={wider}
          base={base}
          chip={chipRef}
          onChoose={setChosen}
        />
      )}
      {chosen === null ? null : (
        <WidenQuestion
          environmentId={props.environmentId}
          skillId={props.skill.skillId}
          chosen={chosen}
          chip={chipRef}
          onClose={() => setChosen(null)}
        />
      )}
    </>
  );
}

/**
 * A widening as the person chose it, held until they answer the question: what
 * is sent, and the words the question says, all taken at that moment.
 */
interface ChosenWidening extends SkillWidenWrite {
  readonly name: string;
  /** The destination's name, in the question's title. */
  readonly destination: string;
  readonly description: string;
}

/** A widening's name and its hint in the menu. */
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
  readonly skill: SkillWithCopy;
  readonly wider: readonly SkillWidening[];
  readonly base: string;
  readonly chip: RefObject<HTMLButtonElement | null>;
  readonly onChoose: (chosen: ChosenWidening) => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const { skill } = props;
  // Said before the store answers: a member's widening waits for an admin on
  // a frozen skill and on its way to Everywhere. The notice afterwards says
  // what the store did.
  const sentenceFor = (to: SkillWidening): string =>
    !skill.reviewer && (skill.frozen || to.kind === "all_users")
      ? WIDEN_NEEDS_APPROVAL
      : widenDescription(to, personal);
  return (
    <DropdownMenu>
      <SkillPlaceChip
        places={skill.inUse.places}
        owner={skill.owner}
        control={{ menu: props.chip }}
      />
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>{WIDEN_TO}</DropdownMenuLabel>
        {props.wider.map((to) => {
          const words = wideningWords(to, skill.owner, personal);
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
                onSelect={() =>
                  props.onChoose({
                    to,
                    base: props.base,
                    name: skill.inUse.name,
                    destination: words.text,
                    description: sentenceFor(to),
                  })
                }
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
  );
}

/** The one question before a widening is sent, in the words taken when it was chosen. */
function WidenQuestion(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly chosen: ChosenWidening;
  readonly chip: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}): ReactNode {
  const { chosen } = props;
  const widen = useSkillWiden(props.environmentId, {
    skillId: props.skillId,
    name: chosen.name,
  });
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
            {widenTitle(chosen.name, chosen.destination)}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {chosen.description}
          </DialogDescription>
        </div>
        <DialogFooter>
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
            onClick={() =>
              widen.mutate(
                { to: chosen.to, base: chosen.base },
                { onSuccess: props.onClose },
              )
            }
          >
            {widen.isPending ? <MutedAgentSpinner /> : null}
            Widen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
