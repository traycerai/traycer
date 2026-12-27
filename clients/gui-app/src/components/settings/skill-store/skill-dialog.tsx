import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, XIcon } from "lucide-react";
import {
  useSkillHistoryQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  changeableSkill,
  updateToTake,
  useSkillAppliesTo,
  useSkillTakeUpdate,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useOpenLink } from "@/lib/links/open-link";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  skillIsFollowed,
  type Author,
  type SkillDerivation,
  type SkillMode,
  type SkillOwner,
  type SkillPullRequest,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  type BotPlace,
  authorName,
  authorNameInLine,
  ownerEnvironmentName,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { RestoreSkill } from "./restore-skill";
import {
  DERIVED_FROM_TOOLTIP,
  LOCK_TOOLTIP_MEMBER,
  UNAVAILABLE_WHILE_WAITING,
  customizedMark,
  deletedLine,
  derivedFromLine,
  pullRequestLine,
  MADE_HERE_MARK,
  sourceMark,
  waitingLine,
  type SkillMark,
} from "./skill-dialog-words";
import { EditableSkillFile, SkillFileOnGitHub } from "./skill-file-edit";
import { SkillFilePreview, SkillFilesTab } from "./skill-files-tab";
import { gitHubEditUrl } from "./skill-repository";
import { useSkillEditing } from "./use-skill-editing";
import { SkillHistory, SkillHistoryTab } from "./skill-history-tab";
import { SkillHeaderAppliesTo } from "./skill-header-applies-to";
import { ownedHere, type DeletedRow } from "./skill-list-model";
import { SkillSettingPicker } from "./skill-setting-picker";
import { SkillSwitchAndBin } from "./skill-switch-and-bin";
import { SkillValueMark } from "./skill-value-mark";
import { useViewerLock } from "./viewer-lock";

function focusPanelRatherThanAppliesTo(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/**
 * The marks beside an opened skill's name. `team`: in Personal, the team whose
 * skill it is, as the list's "Source" says it. `chips`: that it is Traycer's, or
 * the repository it was imported from and whether it was edited here since.
 * `derivedFrom`: the skill a copy started from, with what opens it, null
 * where it cannot be opened from here.
 */
type SkillMarks = {
  readonly team: string | null;
  readonly chips: readonly SkillMark[];
  readonly derivedFrom: {
    readonly label: string;
    readonly open: (() => void) | null;
  } | null;
};

/** One in-use copy over the list. */
export function SkillDialog(props: {
  /** The page's environment: in Personal a team's skill says whose it is. */
  readonly environment: SkillsPickEnvironment;
  readonly skill: SkillWithCopy;
  /** Whose list it was opened over; null over the whole one. */
  readonly bot: BotPlace | null;
  /** The version a chat's card asked for: the dialog opens on History with it chosen. */
  readonly historyAt: string | null;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
  /** What opens a copy's source, or null where the source cannot be opened from here. */
  readonly openSource: (source: SkillDerivation) => (() => void) | null;
}): ReactNode {
  const { skill, environment } = props;
  const { environmentId } = environment;
  const team = ownedHere(environment, skill.owner) ? null : skill.owner;
  const version = useSkillVersionQuery(
    environmentId,
    skill.skillId,
    skill.inUse.version,
  );
  // History's own read: a copy's source is History's first entry, and the
  // header names it too.
  const history = useSkillHistoryQuery(environmentId, skill.skillId);
  const editing = useSkillEditing(environmentId, skill, version.data);
  const [asksToDiscard, setAsksToDiscard] = useState(false);
  const drawText = (path: string, text: string | null) => {
    if (editing !== null)
      return <EditableSkillFile path={path} text={text} editing={editing} />;
    if (skill.source === null || !skillIsFollowed(skill))
      return <SkillFilePreview path={path} text={text} />;
    return (
      <SkillFileOnGitHub
        path={path}
        text={text}
        url={gitHubEditUrl(skill.source, path)}
      />
    );
  };
  return (
    <>
      <SkillDialogFrame
        name={skill.inUse.name}
        marks={copyMarks(
          skill,
          team === null ? null : (team.name ?? "A team"),
          history.data?.derivedFrom ?? null,
          props.openSource,
        )}
        appliesTo={
          <CopyAppliesTo pageEnvironmentId={environmentId} skill={skill} />
        }
        controls={
          <>
            <SkillSettingPicker
              environmentId={environmentId}
              skill={skill}
              look="boxed"
              onReview={props.onReview}
            />
            <SkillSwitchAndBin
              place="opened"
              environment={environment}
              bot={props.bot}
              skill={skill}
              onDeleted={props.onClose}
            />
          </>
        }
        lines={
          <SkillOpenChanges
            environmentId={environmentId}
            skill={skill}
            onReview={props.onReview}
          />
        }
        files={
          <SkillFilesTab
            environmentId={environmentId}
            skillId={skill.skillId}
            version={version}
            renderText={drawText}
          />
        }
        history={
          <SkillHistoryTab
            environmentId={environmentId}
            skill={skill}
            openedAt={props.historyAt}
          />
        }
        opensOnHistory={props.historyAt !== null}
        onClose={() => {
          if (editing?.unsaved === true) setAsksToDiscard(true);
          else props.onClose();
        }}
      />
      <ConfirmDestructiveDialog
        open={asksToDiscard}
        onOpenChange={setAsksToDiscard}
        title="Discard unsaved changes?"
        description={null}
        cascadeSummary={null}
        actionLabel="Discard changes"
        isPending={false}
        blockedReason={null}
        onConfirm={props.onClose}
      />
    </>
  );
}

/**
 * "Who gets it" of a skill with a copy in use, offered as Delete is; on a
 * followed skill, only to its reviewer. It is set from the skill's own
 * environment: a team's skill listed in Personal is still the team's.
 */
function CopyAppliesTo(props: {
  readonly pageEnvironmentId: string;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const { skill } = props;
  const environment = {
    environmentId: skill.owner.environmentId ?? props.pageEnvironmentId,
    name: ownerEnvironmentName(skill.owner),
    personal: skill.owner.kind === "user",
  };
  const apply = useSkillAppliesTo(props.pageEnvironmentId, environment, {
    skillId: skill.skillId,
    name: skill.inUse.name,
  });
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const locked = useViewerLock();
  const base = changeableSkill(skill)?.base ?? null;
  return (
    <SkillHeaderAppliesTo
      name={skill.inUse.name}
      environment={environment}
      places={skill.inUse.places}
      base={base}
      disabled={base === null || writing}
      unavailable={base === null ? null : appliesToUnavailable(skill, locked)}
      pending={apply.isPending}
      onApply={(appliesTo, { base, places }) => {
        if (base !== null) apply.mutate({ appliesTo, base, places });
      }}
    />
  );
}

function appliesToUnavailable(
  skill: SkillWithCopy,
  locked: string | null,
): string | null {
  if (skillIsFollowed(skill) && !skill.reviewer) return LOCK_TOOLTIP_MEMBER;
  return locked ?? whileChangeWaits(skill);
}

function whileChangeWaits(skill: SkillWithCopy): string | null {
  return skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
}

/** Marks beside an opened skill's name: source chip, Edited here, and derivation link. */
function copyMarks(
  skill: SkillWithCopy,
  team: string | null,
  source: SkillDerivation | null,
  openSource: (source: SkillDerivation) => (() => void) | null,
): SkillMarks {
  const label = source === null ? null : derivedFromLine(source);
  return {
    team,
    chips: importedMarks(skill.source, skill.mode),
    derivedFrom:
      source === null || label === null
        ? null
        : { label, open: openSource(source) },
  };
}

function importedMarks(
  source: SkillWithCopy["source"],
  mode: SkillMode,
): readonly SkillMark[] {
  if (source === null) return [MADE_HERE_MARK];
  return source.customized
    ? [sourceMark(source), customizedMark(source, mode)]
    : [sourceMark(source)];
}

/**
 * A deleted skill, opened from a chat's card on its History: who deleted it,
 * and Restore where the person may bring it back. Nothing else acts on it. Its
 * files are the deletion's, which keeps them.
 */
export function RemovedSkillDialog(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
  /** Whose the skill is: the environment it was removed from. */
  readonly owner: SkillOwner;
  readonly historyAt: string;
  readonly onClose: () => void;
}): ReactNode {
  const { skill } = props.row;
  const removal = skill.deleted.version;
  const version = useSkillVersionQuery(
    props.environmentId,
    skill.skillId,
    removal,
  );
  return (
    <SkillDialogFrame
      name={skill.name}
      marks={{ team: null, chips: [], derivedFrom: null }}
      appliesTo={null}
      controls={null}
      lines={
        <SkillDialogStrip
          action={
            <RestoreSkill environmentId={props.environmentId} row={props.row} />
          }
        >
          <DeletedLine by={skill.deleted.by} at={skill.deleted.at} />
        </SkillDialogStrip>
      }
      files={
        <SkillFilesTab
          environmentId={props.environmentId}
          skillId={skill.skillId}
          version={version}
          renderText={null}
        />
      }
      history={
        <SkillHistory
          environmentId={props.environmentId}
          skillId={skill.skillId}
          owner={props.owner}
          inUseVersion={removal}
          openedAt={props.historyAt}
          restore={null}
        />
      }
      opensOnHistory
      onClose={props.onClose}
    />
  );
}

function DeletedLine(props: {
  readonly by: Author;
  readonly at: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  return deletedLine(authorNameInLine(props.by), age);
}

/**
 * An opened skill: its name and marks with `controls` beside them, what is
 * open on it as `lines` under them, and its Skill and History tabs, showing
 * History first when `opensOnHistory`; one with no `history` has no tab for
 * it.
 */
export function SkillDialogFrame(props: {
  readonly name: string;
  readonly marks: SkillMarks;
  /** "Who gets it", beside the name; null where it cannot be changed. */
  readonly appliesTo: ReactNode;
  readonly controls: ReactNode;
  readonly lines: ReactNode;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly opensOnHistory: boolean;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
        onOpenAutoFocus={focusPanelRatherThanAppliesTo}
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 py-3 ps-5 pe-3">
          <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-2.5 gap-y-1 sm:basis-0">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {props.name}
            </DialogTitle>
            {props.appliesTo}
            <SkillMarksView marks={props.marks} />
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            {props.controls}
            <DialogClose asChild>
              <Button
                type="button"
                variant="muted"
                size="icon-sm"
                aria-label="Close"
              >
                <XIcon />
              </Button>
            </DialogClose>
          </div>
        </div>
        {/* Several can be open at once, and the text under them keeps its room. */}
        <div className="max-h-[25dvh] shrink-0 overflow-y-auto">
          {props.lines}
        </div>
        <SkillDialogTabs
          files={props.files}
          history={props.history}
          opensOnHistory={props.opensOnHistory}
        />
      </DialogContent>
    </Dialog>
  );
}

function SkillMarksView(props: { readonly marks: SkillMarks }): ReactNode {
  const { team, chips, derivedFrom } = props.marks;
  return (
    <>
      {team === null ? null : (
        <Badge variant="muted" wrap>
          <SkillValueMark mark={{ kind: "team" }} />
          {team}
        </Badge>
      )}
      {chips.map((chip) => (
        <SkillMarkChip key={chip.label} {...chip} />
      ))}
      {derivedFrom === null ? null : (
        <TooltipWrapper
          label={DERIVED_FROM_TOOLTIP}
          side="bottom"
          sideOffset={undefined}
          align="center"
        >
          {derivedFrom.open === null ? (
            <Badge variant="muted" wrap tabIndex={0}>
              {derivedFrom.label}
            </Badge>
          ) : (
            <Badge
              variant="muted"
              wrap
              asChild
              className="hover:bg-foreground/8 hover:text-foreground"
            >
              <button type="button" onClick={derivedFrom.open}>
                {derivedFrom.label}
              </button>
            </Badge>
          )}
        </TooltipWrapper>
      )}
    </>
  );
}

function SkillMarkChip(props: SkillMark): ReactNode {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="bottom"
      sideOffset={undefined}
      align="center"
    >
      {/* A tab stop, so a tooltip shows on keyboard focus too. */}
      <Badge
        variant="muted"
        wrap
        tabIndex={props.tooltip === null ? undefined : 0}
      >
        {props.label}
      </Badge>
    </TooltipWrapper>
  );
}

/** What is open on the skill: the first change waiting here, then each pull request waiting in its repository. */
function SkillOpenChanges(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { skill } = props;
  const waiting = skill.waiting.at(0);
  const pullRequests = skillIsFollowed(skill) ? skill.pullRequests : [];
  return (
    <>
      {waiting === undefined ? null : (
        <SkillWaitingLine
          environmentId={props.environmentId}
          skill={skill}
          waiting={waiting}
          onReview={() => props.onReview(waiting)}
        />
      )}
      {pullRequests.map((pullRequest) => (
        <SkillPullRequestLine
          key={pullRequest.number}
          pullRequest={pullRequest}
        />
      ))}
    </>
  );
}

function SkillWaitingLine(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly waiting: WaitingChange;
  readonly onReview: () => void;
}): ReactNode {
  const { skill, waiting } = props;
  const publisher = sourceUpdateName(waiting);
  const update = updateToTake(skill);
  return (
    <SkillDialogStrip
      action={
        update === null ? (
          <Button type="button" size="sm" onClick={props.onReview}>
            {skill.reviewer ? "Review" : "View"}
          </Button>
        ) : (
          <TakeUpdateButton
            environmentId={props.environmentId}
            skill={skill}
            update={update}
          />
        )
      }
    >
      {publisher !== null
        ? `${publisher} has an update.`
        : waitingLine(authorName(waiting.by), waiting.gone)}
    </SkillDialogStrip>
  );
}

/**
 * The update's line goes once it is taken, and its button with it. While the
 * write is out it is `aria-disabled`, not `disabled`, which would drop the
 * focus: the button keeps it, and as it goes hands it to the skill's dialog.
 * Otherwise the Settings dialog behind would take it.
 */
function TakeUpdateButton(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly update: WaitingChange;
}): ReactNode {
  const take = useSkillTakeUpdate(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node === document.activeElement)
        node?.closest<HTMLElement>('[role="dialog"]')?.focus();
    };
  }, []);
  return (
    <Button
      ref={button}
      type="button"
      size="sm"
      aria-disabled={writing || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!writing) take.mutate(props.update);
      }}
    >
      {take.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="inherit"
        />
      ) : null}
      Take update
    </Button>
  );
}

function SkillPullRequestLine(props: {
  readonly pullRequest: SkillPullRequest;
}): ReactNode {
  const { number, url } = props.pullRequest;
  const openLink = useOpenLink();
  return (
    <SkillDialogStrip
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`View pull request #${String(number)}`}
          onClick={(event) => {
            void openLink(url, "github", event);
          }}
        >
          <ExternalLink aria-hidden />
          View
        </Button>
      }
    >
      {pullRequestLine(props.pullRequest)}
    </SkillDialogStrip>
  );
}

/** A line under the name, and what the person can do about it. */
function SkillDialogStrip(props: {
  readonly children: ReactNode;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 py-1.5 ps-5 pe-3">
      <p className="min-w-0 flex-1 wrap-anywhere">{props.children}</p>
      {props.action}
    </div>
  );
}

function SkillDialogTabs(props: {
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly opensOnHistory: boolean;
}): ReactNode {
  const opensOn =
    props.opensOnHistory && props.history !== null ? "history" : "skill";
  return (
    <Tabs defaultValue={opensOn} className="min-h-0 flex-1 gap-0">
      {/* The padding is the list's own, so that its rule runs from edge to edge. */}
      <div className="shrink-0 pt-2">
        <TabsList variant="line" className="w-full justify-start px-5">
          <TabsTrigger value="skill" className="flex-none">
            Skill
          </TabsTrigger>
          {props.history === null ? null : (
            <TabsTrigger value="history" className="flex-none">
              History
            </TabsTrigger>
          )}
        </TabsList>
      </div>
      <TabsContent value="skill" className="flex min-h-0 flex-col">
        {props.files}
      </TabsContent>
      {props.history === null ? null : (
        <TabsContent value="history" className="flex min-h-0 flex-col">
          {props.history}
        </TabsContent>
      )}
    </Tabs>
  );
}
