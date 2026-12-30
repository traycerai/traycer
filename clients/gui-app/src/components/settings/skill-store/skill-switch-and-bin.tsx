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
  useSkillTurn,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import {
  changeWaits,
  skillIsFollowed,
  skillSourceOf,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import { type BotPlace } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { focusOpenTab } from "./focus-open-tab";
import {
  LOCK_TOOLTIP_MEMBER,
  LOCK_TOOLTIP_VIEWER,
  TRAYCER_SKILLS_STAY,
  UNAVAILABLE_WHILE_WAITING,
  deletedInRepository,
  deletionQuestion,
  turnOffQuestion,
  type TurnOffQuestion,
} from "./skill-dialog-words";
import {
  WHOLE_ENVIRONMENT,
  environmentOwner,
  listPlaces,
  type ListRow,
} from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/** Where a switch and a bin stand: last in the skill's row, or over the skill when it is open. */
type SwitchAndBinPlace = "row" | "opened";

type BeforeDelete = ((ask: () => void) => void) | null;

/** A skill's switch and its bin, which a followed one has off: its repository keeps it. */
export function SkillSwitchAndBin(props: {
  readonly place: SwitchAndBinPlace;
  /** The page's, whose list the skill is in. */
  readonly environment: SkillsPickEnvironment;
  /** Whose list the page has open; null in the whole one. */
  readonly bot: BotPlace | null;
  readonly skill: SkillWithCopy;
  readonly beforeDelete: BeforeDelete;
  /** Once it is deleted, or its deletion is sent to an admin. */
  readonly onDeleted: () => void;
}): ReactNode {
  const { environment, skill } = props;
  const source = skillIsFollowed(skill) ? skillSourceOf(skill) : null;
  return (
    <SwitchAndBinLine>
      <SkillSwitch environment={environment} bot={props.bot} skill={skill} />
      <BinPlace place={props.place}>
        {source === null ? (
          <SkillBin
            environment={environment}
            bot={props.bot}
            skill={skill}
            beforeDelete={props.beforeDelete}
            onDeleted={props.onDeleted}
          />
        ) : (
          <BinOff
            name={skill.inUse.name}
            reason={deletedInRepository(source)}
          />
        )}
      </BinPlace>
    </SwitchAndBinLine>
  );
}

/** Off, no agent is given the skill, and nothing else of it changes. */
function SkillSwitch(props: {
  readonly environment: SkillsPickEnvironment;
  readonly bot: BotPlace | null;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const { environment, skill } = props;
  const { name, on, mayTurn, places } = skill.inUse;
  const turn = useSkillTurn(environment.environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const viewer = useKnownTeamViewer(skill.owner.environmentId);
  // A server from before a skill could be off lets nobody turn one, not even
  // who decides on everything else of it.
  if (skill.reviewer && !mayTurn) return null;
  const lock =
    viewer && skill.mode === "self_evolving"
      ? LOCK_TOOLTIP_VIEWER
      : LOCK_TOOLTIP_MEMBER;
  return (
    <TurnSwitch
      name={name}
      on={turn.isPending ? turn.variables : on}
      turnedOffBy={null}
      locked={mayTurn ? null : lock}
      pending={turn.isPending}
      busy={writing}
      question={turnOffQuestion(environment, props.bot, [
        { name, owner: skill.owner, places: listPlaces(places, skill.owner) },
      ])}
      onTurn={turn.mutate}
    />
  );
}

/** The switch of one of Traycer's skills. It comes with the app, so its bin is off. */
export function TraycerSkillSwitchAndBin(props: {
  readonly place: SwitchAndBinPlace;
  readonly environment: SkillsPickEnvironment;
  readonly bot: BotPlace | null;
  readonly name: string;
  readonly off: ListRow["off"];
}): ReactNode {
  const { environment, name, off } = props;
  const change = useTraycerSkillChange(environment.environmentId, name);
  const changing = useTraycerSkillChanging(environment.environmentId, name);
  const locked = useViewerLock();
  return (
    <SwitchAndBinLine>
      <TurnSwitch
        name={name}
        on={change.isPending ? change.variables : off === null}
        turnedOffBy={off?.by ?? null}
        locked={locked}
        pending={change.isPending}
        busy={changing}
        question={turnOffQuestion(environment, props.bot, [
          {
            name,
            owner: environmentOwner(environment),
            places: WHOLE_ENVIRONMENT,
          },
        ])}
        onTurn={change.mutate}
      />
      <BinPlace place={props.place}>
        <BinOff name={name} reason={TRAYCER_SKILLS_STAY} />
      </BinPlace>
    </SwitchAndBinLine>
  );
}

function TurnSwitch(props: {
  readonly name: string;
  readonly on: boolean;
  readonly turnedOffBy: string | null;
  /** Why this person may not turn it; null who may. */
  readonly locked: string | null;
  /** Its own press is on its way. */
  readonly pending: boolean;
  /** A write on the skill is, from whichever control. */
  readonly busy: boolean;
  readonly question: TurnOffQuestion | null;
  readonly onTurn: (
    on: boolean,
    options: { readonly onSettled: () => void },
  ) => void;
}): ReactNode {
  const { name, on, locked, busy, question, onTurn } = props;
  const [asks, setAsks] = useState(false);
  // Whoever may not turn it any more is not asked about it either.
  if (asks && (locked !== null || question === null)) setAsks(false);
  const turn = (next: boolean) =>
    onTurn(next, { onSettled: () => setAsks(false) });
  return (
    <>
      {props.pending ? <MutedAgentSpinner /> : null}
      <TooltipWrapper
        label={locked ?? switchWords(on, props.turnedOffBy)}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <span className={cn("inline-flex", locked !== null && "opacity-50")}>
          <Switch
            checked={on}
            aria-label={name}
            // Not `disabled`: the keyboard stays on it while its press is on its way.
            aria-disabled={busy || undefined}
            {...unavailableAria(locked)}
            onCheckedChange={(next) => {
              if (locked !== null || busy) return;
              if (next || question === null) turn(next);
              else setAsks(true);
            }}
          />
        </span>
      </TooltipWrapper>
      {question === null ? null : (
        <ConfirmDestructiveDialog
          open={asks}
          onOpenChange={setAsks}
          title={question.title}
          description={question.description}
          cascadeSummary={null}
          actionLabel="Turn off"
          actionVariant="default"
          isPending={props.pending}
          blockedReason={null}
          onConfirm={() => {
            if (!busy) turn(false);
          }}
        />
      )}
    </>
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
  /** Whose list it is deleted from; null for the whole one. */
  readonly bot: BotPlace | null;
  readonly skill: SkillWithCopy;
  readonly beforeDelete: BeforeDelete;
  readonly onDeleted: () => void;
}): ReactNode {
  const { environment, skill } = props;
  const { name } = skill.inUse;
  const changeable = changeableSkill(skill);
  const remove = useSkillRemove(
    environment,
    changeable ?? { skillId: skill.skillId, name, base: skill.inUse.version },
  );
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const locked = useViewerLock();
  // Also in Personal, where nothing is locked on a team's skill.
  const viewer = useKnownTeamViewer(skill.owner.environmentId);
  const reason =
    locked ??
    (viewer ? LOCK_TOOLTIP_VIEWER : null) ??
    (changeWaits(skill) ? UNAVAILABLE_WHILE_WAITING : null);
  // The version the person saw when they pressed, which the deletion quotes.
  const [asked, setAsked] = useState<{ readonly base: string } | null>(null);
  const bin = useRef<HTMLButtonElement>(null);
  // The page the keyboard stays on when the skill's row goes, and its bin with it.
  const page = useRef<Element>(null);
  if (asked !== null && (changeable === null || reason !== null))
    setAsked(null);
  if (changeable === null) return null;
  const question = deletionQuestion(environment, props.bot, skill);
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
            const ask = () => setAsked({ base: changeable.base });
            if (props.beforeDelete === null) ask();
            else props.beforeDelete(ask);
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
        actionLabel={question.actionLabel}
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
