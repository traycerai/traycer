import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ExternalLink, XIcon } from "lucide-react";
import {
  useSkillHistoryQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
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
  useSkillAppliesTo,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useOpenLink } from "@/lib/links/open-link";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  skillIsFollowed,
  type Author,
  type ListedSkill,
  type ListedSkillSource,
  type SkillDerivation,
  type SkillMode,
  type SkillOwner,
  type SkillPullRequest,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  type BotPlace,
  authorNameInLine,
  ownerEnvironmentName,
} from "@/lib/skill-store/skill-store-words";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { RestoreSkill } from "./restore-skill";
import {
  DERIVED_FROM_TOOLTIP,
  LOCK_TOOLTIP_MEMBER,
  SKILL_WAS_DELETED,
  UNAVAILABLE_WHILE_WAITING,
  customizedMark,
  deletedLine,
  derivedFromLine,
  pullRequestLine,
  sourceMark,
  waitingLine,
  type SkillMark,
  MADE_HERE_MARK,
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
import { controlOf, useFocusAfterClose } from "./use-focus-after-close";

function focusPanelRatherThanAppliesTo(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/** Whether the opened skill has a Review to give the keyboard to. */
function focusReview(event: Event): boolean {
  const review =
    event.currentTarget instanceof HTMLElement
      ? event.currentTarget.querySelector<HTMLElement>("[data-slot=review]")
      : null;
  if (review === null) return false;
  event.preventDefault();
  review.focus();
  return true;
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
  /** The page's, this one among them. */
  readonly listed: readonly ListedSkill[];
  /** Whose list it was opened over; null over the whole one. */
  readonly bot: BotPlace | null;
  /** The version a chat's card asked for: the dialog opens on History with it chosen. */
  readonly historyAt: string | null;
  /** Its History does not have that version, or no longer. */
  readonly onHistoryMissing: () => void;
  /** Somebody deleted it, and it is still here for what the person typed. */
  readonly deleted: boolean;
  /** Opened again by closing the review of what waits on it, whose button gets the keyboard back. */
  readonly afterReview: boolean;
  /** Whether text was typed that is not saved. */
  readonly onUnsaved: (unsaved: boolean) => void;
  readonly discardRequest: {
    readonly cancel: () => void;
    readonly discard: () => void;
  } | null;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
  /** What opens a copy's source, or null where the source cannot be opened from here. */
  readonly openSource: (source: SkillDerivation) => (() => void) | null;
}): ReactNode {
  const { skill, environment, deleted } = props;
  const { environmentId } = environment;
  const version = useSkillVersionQuery(
    environmentId,
    skill.skillId,
    skill.inUse.version,
  );
  // History's own read: a copy's source is History's first entry, and the
  // header names it too.
  const history = useSkillHistoryQuery(environmentId, skill.skillId);
  const editing = useSkillEditing({
    environmentId,
    skill,
    version,
    deleted,
    listed: props.listed,
  });
  const unsaved = editing?.unsaved ?? false;
  const sayUnsaved = useEffectEvent(props.onUnsaved);
  useEffect(() => {
    sayUnsaved(unsaved);
    return () => sayUnsaved(false);
  }, [unsaved]);
  // What waits for the answer to "Discard unsaved changes?".
  const [leaves, setLeaves] = useState<(() => void) | null>(null);
  const pressed = useRef<HTMLElement>(null);
  const leave = (go: () => void) => {
    if (unsaved) {
      pressed.current = controlOf(document.activeElement);
      setLeaves(() => go);
    } else go();
  };
  const review = (change: WaitingChange) => leave(() => props.onReview(change));
  const beforeDelete = (ask: () => void) =>
    leave(() => {
      setLeaves(null);
      if (unsaved) editing?.onDiscard();
      ask();
    });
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
        rowKey={skill.skillId}
        name={skill.inUse.name}
        marks={copyMarks(
          skill,
          environment,
          history.data?.derivedFrom ?? null,
          (source) => {
            const opens = props.openSource(source);
            return opens === null ? null : () => leave(opens);
          },
        )}
        appliesTo={
          deleted ? null : (
            <CopyAppliesTo pageEnvironmentId={environmentId} skill={skill} />
          )
        }
        controls={
          deleted ? null : (
            <>
              <SkillSettingPicker
                environmentId={environmentId}
                skill={skill}
                look="boxed"
                onReview={review}
              />
              <SkillSwitchAndBin
                place="opened"
                environment={environment}
                bot={props.bot}
                skill={skill}
                beforeDelete={beforeDelete}
                onDeleted={props.onClose}
              />
            </>
          )
        }
        lines={
          deleted ? (
            <SkillDialogStrip action={null}>
              {SKILL_WAS_DELETED} Copy what you typed before you close this.
            </SkillDialogStrip>
          ) : (
            <SkillOpenChanges skill={skill} onReview={review} />
          )
        }
        files={
          <SkillFilesTab
            environmentId={environmentId}
            skillId={skill.skillId}
            version={version}
            renderText={drawText}
            drafted={editing === null ? [] : [...editing.drafts.keys()]}
          />
        }
        history={
          <SkillHistoryTab
            environmentId={environmentId}
            skill={skill}
            listed={props.listed}
            // Where the change is missing the window goes, and what was typed would go with it.
            openedAt={unsaved ? null : props.historyAt}
            onMissing={props.onHistoryMissing}
          />
        }
        opensOnHistory={props.historyAt !== null}
        opensAtReview={props.afterReview}
        onClose={() => leave(props.onClose)}
      />
      <ConfirmDestructiveDialog
        open={leaves !== null || props.discardRequest !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLeaves(null);
            props.discardRequest?.cancel();
          }
        }}
        onCloseAutoFocus={(event) => {
          // A notification has no pressed control. Let the dialog restore focus.
          const control = pressed.current;
          pressed.current = null;
          if (control === null) return;
          event.preventDefault();
          control.focus();
        }}
        title="Discard unsaved changes?"
        description={null}
        cascadeSummary={null}
        actionLabel="Discard changes"
        isPending={false}
        blockedReason={null}
        onConfirm={props.discardRequest?.discard ?? (() => leaves?.())}
      />
    </>
  );
}

/**
 * "Who gets it" of a skill with a copy in use, its reviewer's to change. It is
 * set from the skill's own environment: a team's skill listed in Personal is
 * still the team's.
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
  if (!skill.reviewer) return LOCK_TOOLTIP_MEMBER;
  return locked ?? whileChangeWaits(skill);
}

function whileChangeWaits(skill: SkillWithCopy): string | null {
  return skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
}

/** Marks beside an opened skill's name: source chip, Edited here, and derivation link. */
function copyMarks(
  skill: SkillWithCopy,
  environment: SkillsPickEnvironment,
  source: SkillDerivation | null,
  openSource: (source: SkillDerivation) => (() => void) | null,
): SkillMarks {
  const label = source === null ? null : derivedFromLine(source);
  const team = ownedHere(environment, skill.owner)
    ? null
    : (skill.owner.name ?? "A team");
  // A team's own, seen from Personal, comes from that team.
  const own = team === null ? [MADE_HERE_MARK] : [];
  return {
    team,
    chips:
      skill.source === null ? own : importedMarks(skill.source, skill.mode),
    derivedFrom:
      source === null || label === null
        ? null
        : { label, open: openSource(source) },
  };
}

function importedMarks(
  source: ListedSkillSource,
  mode: SkillMode,
): readonly SkillMark[] {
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
  readonly onHistoryMissing: () => void;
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
      rowKey={null}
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
          drafted={[]}
        />
      }
      history={
        <SkillHistory
          environmentId={props.environmentId}
          skillId={skill.skillId}
          owner={props.owner}
          inUseVersion={removal}
          openedAt={props.historyAt}
          onMissing={props.onHistoryMissing}
          restore={null}
        />
      }
      opensOnHistory
      opensAtReview={false}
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
  /** The skill's row in the table under it, which gets the keyboard back; null for one without. */
  readonly rowKey: string | null;
  readonly name: string;
  readonly marks: SkillMarks;
  /** "Who gets it", beside the name; null where it cannot be changed. */
  readonly appliesTo: ReactNode;
  readonly controls: ReactNode;
  readonly lines: ReactNode;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly opensOnHistory: boolean;
  /** With the keyboard on Review, where a change still waits. */
  readonly opensAtReview: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const focusAfterClose = useFocusAfterClose(null, props.rowKey);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={focusAfterClose}
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
        onOpenAutoFocus={(event) => {
          if (!(props.opensAtReview && focusReview(event)))
            focusPanelRatherThanAppliesTo(event);
        }}
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-5 pe-3">
          <DialogTitle className="min-w-0 flex-1 truncate">
            {props.name}
          </DialogTitle>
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
          <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2.5 gap-y-1 empty:hidden">
            {props.appliesTo}
            <SkillMarksView marks={props.marks} />
            {props.controls === null ? null : (
              <div className="ms-auto flex shrink-0 items-center gap-1.5">
                {props.controls}
              </div>
            )}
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
        variant={props.warns ? "warning" : "muted"}
        wrap
        tabIndex={props.tooltip === null ? undefined : 0}
      >
        {props.mark === null ? null : <SkillValueMark mark={props.mark} />}
        {props.label}
      </Badge>
    </TooltipWrapper>
  );
}

/** What is open on the skill: the first change waiting here, then each pull request waiting in its repository. */
function SkillOpenChanges(props: {
  readonly skill: SkillWithCopy;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { skill } = props;
  const waiting = skill.waiting.at(0);
  const pullRequests = skillIsFollowed(skill) ? skill.pullRequests : [];
  return (
    <>
      {waiting === undefined ? null : (
        <SkillDialogStrip
          action={
            <Button
              type="button"
              size="sm"
              data-slot="review"
              onClick={() => props.onReview(waiting)}
            >
              {skill.reviewer ? "Review" : "View"}
            </Button>
          }
        >
          {waitingLine(skill)}
        </SkillDialogStrip>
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
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 px-5 py-1.5">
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
      <div className="shrink-0 pt-2">
        <TabsList
          variant="line"
          inset="dialog"
          className="w-full justify-start"
        >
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
