import { useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useKnownTeamViewer } from "@/hooks/environment/use-known-team-viewer";
import {
  changeableSkill,
  useSkillRemove,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import {
  skillIsFollowed,
  skillSourceOf,
  type SkillSource,
  type SkillWithCopy,
  type TraycerSkill,
} from "@/lib/skill-store/skill-store-answers";
import { ownerEnvironmentName } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { focusOpenTab } from "./focus-open-tab";
import {
  TRAYCER_SKILLS_STAY,
  UNAVAILABLE_WHILE_WAITING,
  alwaysOnWhileFollowed,
  deletedInRepository,
  deletionQuestion,
} from "./skill-dialog-words";
import { ownedHere } from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/** Where a switch and a bin stand: last in the skill's row, or over the skill when it is open. */
type SwitchAndBinPlace = "row" | "opened";

/**
 * A skill's bin, and its switch where it has one. A followed skill is on for as
 * long as its repository is followed, so there both are drawn off and say why.
 */
export function SkillSwitchAndBin(props: {
  readonly place: SwitchAndBinPlace;
  /** The page's, whose list the skill is in. */
  readonly environment: SkillsPickEnvironment;
  readonly skill: SkillWithCopy;
  /** Once it is deleted, or its deletion is sent to an admin. */
  readonly onDeleted: () => void;
}): ReactNode {
  const { skill } = props;
  const source = skillIsFollowed(skill) ? skillSourceOf(skill) : null;
  if (source !== null)
    return (
      <SwitchAndBinLine>
        <AlwaysOn name={skill.inUse.name} source={source} />
        <BinPlace place={props.place}>
          <BinOff
            name={skill.inUse.name}
            reason={deletedInRepository(source)}
          />
        </BinPlace>
      </SwitchAndBinLine>
    );
  return (
    <SwitchAndBinLine>
      <BinPlace place={props.place}>
        <SkillBin
          environment={props.environment}
          skill={skill}
          onDeleted={props.onDeleted}
        />
      </BinPlace>
    </SwitchAndBinLine>
  );
}

/** The switch of one of Traycer's skills. It comes with the app, so its bin is off. */
export function TraycerSkillSwitchAndBin(props: {
  readonly place: SwitchAndBinPlace;
  readonly environmentId: string;
  readonly name: string;
  readonly off: TraycerSkill["off"];
}): ReactNode {
  const { environmentId, name, off } = props;
  const change = useTraycerSkillChange(environmentId, name);
  const changing = useTraycerSkillChanging(environmentId, name);
  const locked = useViewerLock();
  const on = change.isPending ? change.variables : off === null;
  return (
    <SwitchAndBinLine>
      {change.isPending ? <MutedAgentSpinner /> : null}
      <TooltipWrapper
        label={locked ?? switchWords(on, off?.by ?? null)}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <span className={cn("inline-flex", locked !== null && "opacity-50")}>
          <Switch
            checked={on}
            aria-label={name}
            // Not `disabled`: the keyboard stays on it while its press is on its way.
            aria-disabled={changing || undefined}
            {...unavailableAria(locked)}
            onCheckedChange={(next) => {
              if (locked === null && !changing) change.mutate(next);
            }}
          />
        </span>
      </TooltipWrapper>
      <BinPlace place={props.place}>
        <BinOff name={name} reason={TRAYCER_SKILLS_STAY} />
      </BinPlace>
    </SwitchAndBinLine>
  );
}

function switchWords(on: boolean, turnedOffBy: string | null): string {
  if (on) return "On. Agents use it.";
  return turnedOffBy === null
    ? "Off. No agent uses it."
    : `Off. ${turnedOffBy} turned it off.`;
}

function SwitchAndBinLine(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="flex shrink-0 items-center gap-1">{props.children}</span>
  );
}

/**
 * In a row the bin shows, and can be pressed, while the row is hovered or has
 * the keyboard; its place is there all the time. Where nothing can hover the
 * row has none: the opened skill and the bar of the ticked ones do.
 */
function BinPlace(props: {
  readonly place: SwitchAndBinPlace;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      className={cn(
        "flex",
        props.place === "row" &&
          "pointer-events-none opacity-0 group-hover/selectable-row:pointer-events-auto group-hover/selectable-row:opacity-100 group-has-[:focus-visible]/selectable-row:pointer-events-auto group-has-[:focus-visible]/selectable-row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 [@media(hover:none)]:hidden",
      )}
    >
      {props.children}
    </span>
  );
}

function AlwaysOn(props: {
  readonly name: string;
  readonly source: SkillSource;
}): ReactNode {
  const reason = alwaysOnWhileFollowed(props.source);
  return (
    <TooltipWrapper
      label={reason}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <span className="inline-flex opacity-50">
        <Switch checked aria-label={props.name} {...unavailableAria(reason)} />
      </span>
    </TooltipWrapper>
  );
}

function BinOff(props: {
  readonly name: string;
  readonly reason: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.reason}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label={`Delete ${props.name}`}
        {...unavailableAria(props.reason)}
        className="aria-disabled:cursor-default aria-disabled:opacity-40"
      >
        <Trash2 aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

/** Deletes the skill once the question it asks is answered. Nothing while there is no version for that to build on. */
function SkillBin(props: {
  readonly environment: SkillsPickEnvironment;
  readonly skill: SkillWithCopy;
  readonly onDeleted: () => void;
}): ReactNode {
  const { environment, skill } = props;
  const { name } = skill.inUse;
  const changeable = changeableSkill(skill);
  const remove = useSkillRemove(
    environment.environmentId,
    changeable ?? { skillId: skill.skillId, name, base: skill.inUse.version },
  );
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const locked = useViewerLock();
  // Also in Personal, where nothing is locked on a team's skill.
  const viewer = useKnownTeamViewer(skill.owner.environmentId);
  const reason =
    locked ?? (skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null);
  // The version the person saw when they pressed, which the deletion quotes.
  const [asked, setAsked] = useState<{ readonly base: string } | null>(null);
  const bin = useRef<HTMLButtonElement>(null);
  // The page the keyboard stays on when the skill's row goes, and its bin with it.
  const page = useRef<Element>(null);
  if (asked !== null && (changeable === null || reason !== null))
    setAsked(null);
  if (changeable === null) return null;
  const question = deletionQuestion(
    skill,
    ownedHere(environment, skill.owner)
      ? null
      : ownerEnvironmentName(skill.owner),
    viewer,
  );
  return (
    <>
      <TooltipWrapper
        label={reason ?? "Delete"}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <Button
          ref={bin}
          type="button"
          variant={reason === null ? "muted-destructive" : "muted"}
          size="icon-sm"
          aria-label={`Delete ${name}`}
          aria-disabled={writing || undefined}
          {...unavailableAria(reason)}
          className="aria-disabled:cursor-default aria-disabled:opacity-40"
          onClick={(event) => {
            if (reason !== null || writing) return;
            page.current = event.currentTarget.closest("[data-slot=tabs]");
            setAsked({ base: changeable.base });
          }}
        >
          <Trash2 aria-hidden />
        </Button>
      </TooltipWrapper>
      <ConfirmDestructiveDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        onCloseAutoFocus={(event) => {
          if (bin.current !== null || page.current === null) return;
          event.preventDefault();
          focusOpenTab(page.current);
        }}
        title={question.title}
        description={question.description}
        cascadeSummary={null}
        actionLabel="Delete"
        isPending={writing}
        blockedReason={null}
        onConfirm={() => {
          if (asked === null) return;
          remove.mutate(asked.base, {
            onSuccess: (result) => {
              setAsked(null);
              if (result.kind === "written") props.onDeleted();
            },
          });
        }}
      />
    </>
  );
}
