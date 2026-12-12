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
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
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
 * the skill moved on. Its Widen is off once a reread of the version that
 * offered the choice no longer offers it, as after a refusal for a task served
 * elsewhere now.
 */
export function SkillHeaderPlaceChip(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  /** The copy in use, as the skill's dialog reads it for its files too. */
  readonly version: UseQueryResult<SkillVersion>;
}): ReactNode {
  const [chosen, setChosen] = useState<ChosenWidening | null>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  // The answer the menu offers from: none while it is read or after its read fails.
  const offer = props.version.isError ? undefined : props.version.data;
  const wider = offer?.wider ?? [];
  const base = widenBase(props.skill);
  return (
    <>
      {offer === undefined ||
      wider.length === 0 ||
      base === null ||
      props.skill.waiting.length > 0 ? (
        <SkillPlaceChip
          places={props.skill.inUse.places}
          owner={props.skill.owner}
          control="header"
        />
      ) : (
        <WidenMenu
          skill={props.skill}
          wider={wider}
          offeredBy={offer.version}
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
          offered={stillOffered(props.version.data, chosen)}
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
  /**
   * The version whose read offered `to`. It is not the write's `base`: a
   * reviewer writes on the shared version while the menu reads the one in use.
   */
  readonly offeredBy: string;
  readonly name: string;
  /** The destination's name, in the question's title. */
  readonly destination: string;
  readonly description: string;
}

/**
 * Whether the choice may still be sent, by `answer`, the last successful
 * version read. Only an answer for the version that offered it, listing
 * wider places without it, retires it. A newer version's answer leaves the
 * press to send the captured base and meet the store's stale answer.
 */
function stillOffered(
  answer: SkillVersion | undefined,
  chosen: ChosenWidening,
): boolean {
  if (
    answer === undefined ||
    answer.version !== chosen.offeredBy ||
    answer.wider === undefined
  )
    return true;
  const { to } = chosen;
  return answer.wider.some((each) =>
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
  /** The version whose answer listed `wider`. */
  readonly offeredBy: string;
  readonly base: string;
  readonly chip: RefObject<HTMLButtonElement | null>;
  readonly onChoose: (chosen: ChosenWidening) => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const narrow = useIsNarrowWindow();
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
      <DropdownMenuContent align="start" className="w-max">
        <DropdownMenuLabel>{WIDEN_TO}</DropdownMenuLabel>
        {props.wider.map((to) => {
          const words = wideningWords(to, skill.owner, personal);
          return (
            <TooltipWrapper
              key={to.kind}
              label={words.tooltip}
              side={narrow ? "top" : "right"}
              sideOffset={undefined}
              align={undefined}
            >
              {/* Off while a write on the skill is on its way, as Remove is. */}
              <DropdownMenuItem
                disabled={writing}
                onSelect={() =>
                  props.onChoose({
                    to,
                    offeredBy: props.offeredBy,
                    base: props.base,
                    name: skill.inUse.name,
                    destination: words.text,
                    description: sentenceFor(to),
                  })
                }
              >
                <span className="min-w-0 wrap-anywhere">{words.text}</span>
                {to.kind === "factory" ? (
                  <DropdownMenuShortcut className="shrink-0">
                    {TASK_LEVEL}
                  </DropdownMenuShortcut>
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
