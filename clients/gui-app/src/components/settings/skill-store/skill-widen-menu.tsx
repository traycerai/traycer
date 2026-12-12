import { useRef, useState, type ReactNode, type RefObject } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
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
  widenBase,
  type SkillWidenWrite,
} from "@/hooks/skill-store/use-skill-store-writes";
import type {
  SkillOwner,
  SkillVersion,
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
 * version is read, after its read fails, or where the server offers no
 * widening, it is the plain chip. A question already asked stays open
 * whatever the chip becomes, and its Widen meets the store's stale answer if
 * the skill moved on. Its Widen is off once a version read succeeds without
 * offering the choice, as after a refusal for a task served elsewhere now.
 */
export function SkillHeaderPlaceChip(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  /** The copy in use, as the skill's dialog reads it for its files too. */
  readonly version: UseQueryResult<SkillVersion>;
}): ReactNode {
  const [chosen, setChosen] = useState<ChosenWidening | null>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const wider = props.version.isError ? [] : (props.version.data?.wider ?? []);
  // The last answer the read gave, kept through a reread on its way or one
  // that fails, so only an answer without the choice retires it.
  const lastOffered = props.version.data?.wider;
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
          offered={lastOffered === undefined || offers(lastOffered, chosen.to)}
          chip={chipRef}
          onRefused={() => void props.version.refetch()}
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

/** Whether `wider` still lists `to`: the same level, and for a task the same task. */
function offers(wider: readonly SkillWidening[], to: SkillWidening): boolean {
  return wider.some((each) =>
    each.kind === "factory" && to.kind === "factory"
      ? each.taskId === to.taskId
      : each.kind === to.kind,
  );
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
  /** The version read still offers the choice; Widen sends it, with the base taken when it was chosen. */
  readonly offered: boolean;
  readonly chip: RefObject<HTMLButtonElement | null>;
  /** The write failed, as one to a task served elsewhere now does: the menu reads its choices again. */
  readonly onRefused: () => void;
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
            className="pointer-coarse:min-h-11"
            disabled={widen.isPending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="pointer-coarse:min-h-11"
            disabled={widen.isPending || !props.offered}
            onClick={() =>
              widen.mutate(
                { to: chosen.to, base: chosen.base },
                { onSuccess: props.onClose, onError: props.onRefused },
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
