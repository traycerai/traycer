import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Bot, ChevronLeft, ChevronRight, XIcon } from "lucide-react";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  SKILL_ENTRY_FILE,
  parseSkillMarkdown,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { isMobileApp } from "@/lib/mobile-app";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useSkillFileTextQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillSettle,
  useSkillWriteOnItsWay,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  isNewSkill,
  skillIsCustomized,
  skillName,
  skillSourceOf,
  type ListedSkill,
  type SkillMode,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WAITING_FOR_AN_ADMIN,
  authorIsAgent,
  authorName,
  isSourceUpdate,
  sourceUpdatePublisher,
} from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import {
  ACCEPTING_RESTORES,
  APPLIES_TO,
  CUSTOMIZED_MARK,
  ONCE_ACCEPTED,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  acceptingFollowsNotice,
  alreadyInUseLine,
  alreadyRemovedLine,
  changeFrom,
  customizedTooltipFor,
  otherChangesLine,
  sourceMark,
  whyLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { changedSkillFiles } from "./skill-files";
import { SkillModeSelect } from "./skill-mode-select";
import { SkillPlaceChip } from "./skill-place-chip";
import {
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";
import type { OpenOverList, ReviewSteps } from "./skill-open-selection";

function reviewHeaderChips(skill: ListedSkill): {
  readonly sourceChip: {
    readonly label: string;
    readonly tooltip: string;
  } | null;
  readonly customizedChip: {
    readonly label: string;
    readonly tooltip: string;
  } | null;
} {
  const sourceChip = skill.source === null ? null : sourceMark(skill.source);
  const customizedChip =
    skillIsCustomized(skill) &&
    (skill.source !== null || skill.builtIn !== null)
      ? {
          label: CUSTOMIZED_MARK.label,
          tooltip: customizedTooltipFor(skill.source),
        }
      : null;
  return { sourceChip, customizedChip };
}

/**
 * One waiting change, for its reviewer to end with Decline or Accept; anyone
 * else sees the same change and can only close it. Close leaves it waiting. A
 * change is compared with the skill's shared copy; a new skill is read whole.
 * With `steps`, it steps through the changes Needs approval lists, and stays
 * open as it moves from one to another.
 */
export function SkillChangeReviewDialog(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly steps: ReviewSteps | null;
  readonly onStep: (selection: OpenOverList) => void;
  readonly onSelectVersion: (version: string) => void;
  /** The reviewer's Accept or Decline landed. */
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusClose = useCallback(() => closeButton.current?.focus(), []);
  const content = useRef<HTMLDivElement>(null);
  const changeKey = `${props.skill.skillId}:${props.change.version}`;
  const focusedChange = useRef(changeKey);
  useLayoutEffect(() => {
    if (focusedChange.current === changeKey) return;
    focusedChange.current = changeKey;
    // A decision takes its button away with the change it decided, and the
    // Settings dialog behind this one would catch the focus. A step keeps it
    // on its arrow.
    if (!content.current?.contains(document.activeElement))
      content.current?.focus();
  }, [changeKey]);
  const body = {
    environmentId: props.environmentId,
    skill: props.skill,
    change: props.change,
    onDecided: props.onDecided,
    onClose: props.onClose,
  };
  const publisher = sourceUpdatePublisher(props.change);
  const competing = props.skill.waiting.length > 1;
  const { sourceChip, customizedChip } = reviewHeaderChips(props.skill);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* One height, most of the window, whatever the change: a step to a
          longer or shorter change, or its text arriving, moves neither the
          stepper nor the footer's buttons under the cursor. The text area
          between them scrolls. It opens on itself: its first control can be
          a Previous that leads nowhere. */}
      <DialogContent
        ref={content}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        {/* Top-aligned, so a byline or place chip that wraps to a second
            line grows the header downward and leaves the stepper and Close
            where they were. */}
        <div className="flex min-w-0 shrink-0 flex-wrap items-start gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {skillName(props.skill)}
            </DialogTitle>
            {sourceChip === null ? null : (
              <TooltipWrapper
                label={sourceChip.tooltip}
                side="bottom"
                sideOffset={undefined}
                align="center"
              >
                <Badge variant="muted" size="xs" tabIndex={0}>
                  {sourceChip.label}
                </Badge>
              </TooltipWrapper>
            )}
            {customizedChip === null ? null : (
              <TooltipWrapper
                label={customizedChip.tooltip}
                side="bottom"
                sideOffset={undefined}
                align="center"
              >
                <Badge variant="muted" size="xs" tabIndex={0}>
                  {customizedChip.label}
                </Badge>
              </TooltipWrapper>
            )}
            {/* A long title takes this line. The byline wraps under it whole,
                so the age is not the part that gets cut. */}
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {competing ? (
                `${props.skill.waiting.length} changes waiting`
              ) : (
                <>
                  {publisher !== null
                    ? `Update from ${publisher}`
                    : changeFrom(
                        authorName(props.change.by),
                        isNewSkill(props.skill),
                      )}{" "}
                  · {age}
                </>
              )}
            </span>
            {/* Where a change would apply, in its chip's words, so a change
                for one bot reads apart from one for every agent. A new skill's
                review says where it applies below. */}
            {isNewSkill(props.skill) ? null : (
              <RequestReach
                environmentId={props.environmentId}
                skill={props.skill}
                change={props.change}
              />
            )}
          </div>
          {props.steps === null ? null : (
            <ReviewStepper
              steps={props.steps}
              onStep={props.onStep}
              onWithdrawnWithFocus={focusClose}
            />
          )}
          <DialogClose asChild>
            <Button
              ref={closeButton}
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label="Close"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
        {/* Competing-change tabs stay mounted outside the keyed review body so
            focus and tab state persist when switching between changes on the same skill. */}
        {competing ? (
          <CompetingChangeTabs
            skill={props.skill}
            activeVersion={props.change.version}
            onSelect={props.onSelectVersion}
          />
        ) : null}
        {/* Each change is read and drawn afresh. The header stays, so a step
            leaves focus on the stepper. */}
        {isNewSkill(props.skill) ? (
          <NewSkillReview key={changeKey} {...body} />
        ) : (
          <ChangeReview key={changeKey} {...body} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * "2 of 11", with the changes either side of it a press away. It goes when a
 * re-read leaves one change; if it holds the focus then, the focus moves to
 * the dialog's Close instead of falling out of the dialog.
 */
function ReviewStepper(props: {
  readonly steps: ReviewSteps;
  readonly onStep: (selection: OpenOverList) => void;
  readonly onWithdrawnWithFocus: () => void;
}): ReactNode {
  const { position, count, previous, next } = props.steps;
  const { onWithdrawnWithFocus } = props;
  const stepper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = stepper.current;
    // A layout effect's cleanup runs before the stepper leaves the document,
    // so it can still be asked whether it holds the focus.
    return () => {
      if (node?.contains(document.activeElement)) onWithdrawnWithFocus();
    };
  }, [onWithdrawnWithFocus]);
  return (
    <div
      ref={stepper}
      className="flex shrink-0 items-center gap-1 text-ui-xs text-muted-foreground tabular-nums"
    >
      <StepButton label="Previous change" to={previous} onStep={props.onStep}>
        <ChevronLeft />
      </StepButton>
      {/* As wide as its widest position, held by an invisible copy of it
          stacked in the same cell, so a step from 9 to 10 leaves Previous
          where it was. The copy is CSS content, not text a reader or a test
          finds. */}
      <span
        data-widest={`${count} of ${count}`}
        className="grid text-center after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-widest)]"
      >
        <span className="col-start-1 row-start-1">
          {position} of {count}
        </span>
      </span>
      <StepButton label="Next change" to={next} onStep={props.onStep}>
        <ChevronRight />
      </StepButton>
    </div>
  );
}

/**
 * At the first or the last change it is `aria-disabled`, not `disabled`, and
 * a press does nothing: Chromium drops the focus of a button that becomes
 * `disabled`, and a step that reaches an end keeps the focus on this one.
 */
function StepButton(props: {
  readonly label: string;
  readonly to: OpenOverList | null;
  readonly onStep: (selection: OpenOverList) => void;
  readonly children: ReactNode;
}): ReactNode {
  const { to } = props;
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-xs"
      aria-label={props.label}
      aria-disabled={to === null || undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => {
        if (to !== null) props.onStep(to);
      }}
    >
      {props.children}
    </Button>
  );
}

function hasLocalVersionForSourceUpdate(skill: ListedSkill): boolean {
  if (skill.builtIn !== null) return skill.inUse !== null;
  if (skill.source !== null) return skillIsCustomized(skill);
  return true;
}

function compareContextFor(
  skill: ListedSkill,
  change: WaitingChange,
  sourceChanges: boolean,
): {
  readonly isSource: boolean;
  readonly compareTogglePublisher: string | null;
  readonly beforeVersion: string | null;
  readonly headings: { readonly before: string; readonly after: string };
} {
  const publisher = sourceUpdatePublisher(change);
  const isSource = publisher !== null;
  const customized = hasLocalVersionForSourceUpdate(skill);
  const settledMarker = skill.builtIn?.settled ?? skill.source?.settled ?? null;
  const showCompareToggle = isSource && customized && settledMarker !== null;
  const beforeVersion =
    showCompareToggle && sourceChanges ? settledMarker : skill.shared;
  const headings = reviewDiffHeadings({
    publisher,
    showCompareToggle,
    sourceChanges,
    customized,
    competing: skill.waiting.length > 1,
    change,
  });
  return {
    isSource,
    compareTogglePublisher: showCompareToggle ? publisher : null,
    beforeVersion,
    headings,
  };
}

/** A change against the skill's shared copy: Now on the left, Proposed on the right. */
function ChangeReview(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [sourceChanges, setSourceChanges] = useState(false);
  const { isSource, compareTogglePublisher, beforeVersion, headings } =
    compareContextFor(props.skill, props.change, sourceChanges);
  const versions = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion,
    afterVersion: props.change.version,
    keepPlaces: isSource,
    builtInCopy: props.skill.builtIn !== null,
  });
  const pair = `${beforeVersion ?? ""}:${props.change.version}:${String(sourceChanges)}`;
  const [drawnPair, setDrawnPair] = useState<string | null>(null);
  const failedRead = versions.kind === "failed";
  const [failedReadSeen, setFailedReadSeen] = useState(false);
  if (failedRead !== failedReadSeen) {
    setFailedReadSeen(failedRead);
    // Retry replaces the failed versions before the new comparison is drawn.
    // Readiness from the draw before that failure would enable Accept and
    // Decline on the spinner. A later file, after a completed draw, never
    // leaves a failed read, so that decision stays.
    if (failedReadSeen) setDrawnPair(null);
  }
  // A re-read that fails replaces the comparison drawn before it.
  const classification = useRemovesCopyInUse(
    props.environmentId,
    props.skill,
    props.change,
  );
  const shown = drawnPair === pair && versions.kind === "read";
  const acceptReady = reviewClassificationReady(
    props.skill,
    props.change,
    classification.removes,
  );
  const classificationFailed =
    needsBuiltInClassification(props.skill, props.change) &&
    classification.failed;
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1 px-4 pb-3">
        <ChangeSummary
          skill={props.skill}
          change={props.change}
          compared={versions.kind === "read" ? versions.change : null}
          restoresUntouched={classification.removes}
          classificationFailed={classificationFailed}
          onRetryClassification={classification.retry}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
        {compareTogglePublisher !== null ? (
          <SourceCompareToggle
            publisher={compareTogglePublisher}
            sourceChanges={sourceChanges}
            onChange={(next) => {
              setDrawnPair(null);
              setSourceChanges(next);
            }}
          />
        ) : null}
        <SkillVersionComparison
          key={pair}
          environmentId={props.environmentId}
          skill={props.skill}
          compared={versions}
          headings={headings}
          movedAs="sentence"
          readFailed={READ_CHANGE_FAILED}
          action={null}
          entryFileWhole={false}
          onDrawn={() => setDrawnPair(pair)}
        />
      </div>
      {props.skill.reviewer ? (
        <ReviewerFooter
          environmentId={props.environmentId}
          skill={props.skill}
          change={props.change}
          shown={shown}
          acceptReady={acceptReady}
          mode={null}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      ) : (
        <MemberFooter />
      )}
    </>
  );
}

function CompetingChangeTabs(props: {
  readonly skill: ListedSkill;
  readonly activeVersion: string;
  readonly onSelect: (version: string) => void;
}): ReactNode {
  return (
    <div className="flex shrink-0 flex-col border-b border-border/60">
      <div
        role="tablist"
        aria-label="Competing changes"
        className="flex flex-wrap items-center gap-1 px-4 pb-2"
      >
        {props.skill.waiting.map((item) => (
          <CompetingChangeTab
            key={item.version}
            change={item}
            active={item.version === props.activeVersion}
            onSelect={() => props.onSelect(item.version)}
          />
        ))}
      </div>
      <p className="px-4 pb-2 text-ui-xs text-muted-foreground">
        Accepting one drops the other.
      </p>
    </div>
  );
}

function CompetingChangeTab(props: {
  readonly change: WaitingChange;
  readonly active: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.active}
      onClick={props.onSelect}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-ui-xs font-medium transition-colors",
        props.active
          ? "bg-foreground/10 text-foreground"
          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      {authorIsAgent(props.change.by) ? (
        <Bot aria-hidden className="size-3 shrink-0" />
      ) : null}
      <span>{authorName(props.change.by)}</span>
      <span className="text-muted-foreground tabular-nums">· {age}</span>
    </button>
  );
}

function RequestReach(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  const { removes } = useRemovesCopyInUse(
    props.environmentId,
    props.skill,
    props.change,
  );
  if (removes === null) return null;
  const places = removes
    ? (props.skill.inUse?.places ?? [])
    : props.change.places;
  const first = places.at(0);
  return first === undefined ? null : (
    <SkillPlaceChip
      places={[first, ...places.slice(1)]}
      owner={props.skill.owner}
    />
  );
}

/**
 * Whether `change` takes the copy in use here away from its agents: it
 * removes the skill, or it brings a built-in's own copy back to Traycer's
 * text, as a delete of a change made for some agents does. Such a request
 * reaches only the agents of that copy, since every other agent already has
 * Traycer's own or nothing. Null until the versions to tell it by are read,
 * and when either read fails.
 */
interface RemovesCopyState {
  readonly removes: boolean | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

const NOOP = (): void => {};

function useRemovesCopyInUse(
  environmentId: string,
  skill: ListedSkill,
  change: WaitingChange,
): RemovesCopyState {
  const comparesWithTraycers = !change.gone && skill.builtIn !== null;
  const traycers = useSkillVersionQuery(
    environmentId,
    skill.skillId,
    comparesWithTraycers ? (skill.builtIn?.settled ?? null) : null,
  );
  const proposed = useSkillVersionQuery(
    environmentId,
    skill.skillId,
    comparesWithTraycers ? change.version : null,
  );
  if (change.gone) return { removes: true, failed: false, retry: NOOP };
  if (!comparesWithTraycers)
    return { removes: false, failed: false, retry: NOOP };
  if (traycers.isError || proposed.isError)
    return {
      removes: null,
      failed: true,
      retry: () => {
        if (traycers.isError) void traycers.refetch();
        if (proposed.isError) void proposed.refetch();
      },
    };
  if (traycers.data === undefined || proposed.data === undefined)
    return { removes: null, failed: false, retry: NOOP };
  return {
    removes: changedSkillFiles(traycers.data, proposed.data).length === 0,
    failed: false,
    retry: NOOP,
  };
}

function reviewDiffHeadings(input: {
  readonly publisher: string | null;
  readonly showCompareToggle: boolean;
  readonly sourceChanges: boolean;
  readonly customized: boolean;
  readonly competing: boolean;
  readonly change: WaitingChange;
}): { readonly before: string; readonly after: string } {
  if (input.publisher !== null) {
    if (input.showCompareToggle && input.sourceChanges) {
      return { before: "Before", after: "Now" };
    }
    const target =
      input.publisher === "Traycer" ? "Traycer's" : input.publisher;
    if (input.customized) {
      return { before: "Yours", after: target };
    }
    return { before: "Now", after: target };
  }
  if (input.competing) {
    return { before: "Yours", after: authorName(input.change.by) };
  }
  return REVIEW_DIFF_HEADINGS;
}

function needsBuiltInClassification(
  skill: ListedSkill,
  change: WaitingChange,
): boolean {
  return skill.builtIn !== null && isFollowsTextProposal(skill, change);
}

function reviewClassificationReady(
  skill: ListedSkill,
  change: WaitingChange,
  restoresUntouched: boolean | null,
): boolean {
  if (!needsBuiltInClassification(skill, change)) return true;
  return restoresUntouched !== null;
}

function isFollowsTextProposal(
  skill: ListedSkill,
  change: WaitingChange,
): boolean {
  return (
    skill.mode === "follows" &&
    !isSourceUpdate(change) &&
    change.changes.text &&
    !change.gone
  );
}

function changeMovesFollowsToFrozen(
  skill: ListedSkill,
  change: WaitingChange,
  restoresUntouched: boolean | null,
): boolean {
  if (!isFollowsTextProposal(skill, change)) return false;
  if (skill.builtIn !== null) return restoresUntouched === false;
  return true;
}

function ChangeSummary(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly compared: VersionChange | null;
  readonly restoresUntouched: boolean | null;
  readonly classificationFailed: boolean;
  readonly onRetryClassification: () => void;
}): ReactNode {
  const isSource = isSourceUpdate(props.change);
  const otherSourceUpdate = isSource
    ? undefined
    : props.skill.waiting.find((change) => isSourceUpdate(change));
  const otherPublisher =
    otherSourceUpdate === undefined
      ? null
      : sourceUpdatePublisher(otherSourceUpdate);
  const inUseWhereMade =
    props.skill.mode === "self_evolving" &&
    !isSource &&
    props.compared !== null &&
    !movesOnly(props.compared);
  const movesFollowsToFrozen = changeMovesFollowsToFrozen(
    props.skill,
    props.change,
    props.restoresUntouched,
  );
  return (
    <>
      {isSource ? null : (
        <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {props.change.reason}
        </p>
      )}
      {props.classificationFailed ? (
        <TeamReadFailed
          message="Couldn't check whether this changes Traycer's version."
          onRetry={props.onRetryClassification}
        />
      ) : null}
      {otherPublisher !== null ? (
        <p className="text-muted-foreground">
          {otherPublisher}&apos;s update is also waiting on this skill. Either
          choice drops it.
        </p>
      ) : null}
      {/* What a choice does, before the person makes it. Only the reviewer
          has a choice. Source updates wait even on a skill that is not
          frozen: they are only filed, and in use nowhere until accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          otherCount={
            props.skill.waiting.length - 1 - (otherPublisher !== null ? 1 : 0)
          }
          inUseWhereMade={inUseWhereMade}
          restores={props.compared?.restores === true}
          movesFollowsToFrozen={movesFollowsToFrozen}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
    </>
  );
}

/** Source update against this copy, or against the upstream version last settled. */
function SourceCompareToggle(props: {
  readonly publisher: string;
  readonly sourceChanges: boolean;
  readonly onChange: (sourceChanges: boolean) => void;
}): ReactNode {
  return (
    <div role="group" aria-label="Compare" className="flex gap-2 pb-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={!props.sourceChanges}
        onClick={() => {
          if (props.sourceChanges) props.onChange(false);
        }}
      >
        Against yours
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={props.sourceChanges}
        onClick={() => {
          if (!props.sourceChanges) props.onChange(true);
        }}
      >
        {props.publisher === "Traycer" ? "Traycer's changes" : "Their changes"}
      </Button>
    </div>
  );
}

/**
 * A new skill is read, not compared: what it says, where it would apply, and
 * the setting it keeps once accepted (`Frozen` unless the reviewer chooses
 * otherwise). Nobody accepts a skill they have not been shown, so Accept and
 * Decline wait for its files and its `SKILL.md`.
 */
function NewSkillReview(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [mode, setMode] = useState<SkillMode>("frozen");
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.change.version,
  );
  const entry =
    version.data?.files.find((file) => file.path === SKILL_ENTRY_FILE) ?? null;
  const entryText = useSkillFileTextQuery(
    props.environmentId,
    props.skill.skillId,
    entry === null
      ? null
      : { version: props.change.version, sha256: entry.sha256 },
  );
  // A failed re-read keeps the data read before it, but the files tab shows
  // the failure in its place. Every version holds a SKILL.md.
  const shown = version.isSuccess && entryText.isSuccess;
  const description =
    typeof entryText.data === "string"
      ? parseSkillMarkdown(entryText.data).description
      : null;
  // Reveal the summary and files together so late metadata cannot resize the
  // preview after it appears.
  const loading =
    version.isPending ||
    (version.isSuccess && entry !== null && entryText.isPending);
  // Empty for a member when none of the places applies in their environment.
  const places = version.data?.places ?? [];
  return (
    <>
      <p role="status" className="sr-only">
        {loading ? "Loading skill change" : null}
      </p>
      <div aria-busy={loading} className="flex min-h-0 flex-1 flex-col">
        {loading ? (
          <div className="px-5 py-4">
            <MutedAgentSpinner />
          </div>
        ) : (
          <>
            <NewSkillReviewSummary
              skill={props.skill}
              change={props.change}
              description={description}
              places={places}
              mode={mode}
              onModeChange={setMode}
            />
            <div className="flex min-h-0 flex-1 flex-col border-t border-border/60">
              <SkillFilesTab
                environmentId={props.environmentId}
                skillId={props.skill.skillId}
                version={version}
              />
            </div>
          </>
        )}
      </div>
      {props.skill.reviewer ? (
        <ReviewerFooter
          environmentId={props.environmentId}
          skill={props.skill}
          change={props.change}
          shown={shown}
          acceptReady
          mode={mode}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      ) : (
        <MemberFooter />
      )}
    </>
  );
}

function NewSkillReviewSummary(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly description: string | null;
  readonly places: readonly SkillPlace[];
  readonly mode: SkillMode;
  readonly onModeChange: (mode: SkillMode) => void;
}): ReactNode {
  return (
    <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto px-4 pb-3">
      {props.description === null ? null : (
        <p className="wrap-anywhere whitespace-pre-wrap">{props.description}</p>
      )}
      <p className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
        {whyLine(props.change.reason)}
      </p>
      {/* A new skill that waits on no lock is already in use where it was
          made, and reaches further once accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          otherCount={props.skill.waiting.length - 1}
          inUseWhereMade={props.skill.mode === "self_evolving"}
          restores={false}
          movesFollowsToFrozen={false}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
        {props.places.length === 0 ? null : (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-muted-foreground">{APPLIES_TO}</span>
            <SkillPlaceChip
              places={[props.places[0], ...props.places.slice(1)]}
              owner={props.skill.owner}
            />
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <span className="text-muted-foreground">{ONCE_ACCEPTED}</span>
          <SkillModeSelect
            value={props.mode}
            source={skillSourceOf(props.skill)}
            personal={props.skill.owner.kind === "user"}
            disabled={false}
            memberReadOnly={!props.skill.reviewer}
            pending={false}
            ariaLabel={ONCE_ACCEPTED}
            onChange={props.onModeChange}
          />
        </span>
      </div>
    </div>
  );
}

/** A decision settles every change waiting on the skill, not only this one. */
function DecisionNotes(props: {
  readonly change: WaitingChange;
  readonly otherCount: number;
  /** The change is already in use where it was made, or already removed there. */
  readonly inUseWhereMade: boolean;
  /** Accepting it brings back a skill that was removed. */
  readonly restores: boolean;
  /** Accepting a text change on a Follows skill moves it to Frozen. */
  readonly movesFollowsToFrozen: boolean;
  readonly personal: boolean;
}): ReactNode {
  return (
    <>
      {props.inUseWhereMade ? (
        <p className="text-muted-foreground">
          {props.change.gone
            ? alreadyRemovedLine(props.change.environment)
            : alreadyInUseLine(props.change.environment)}
        </p>
      ) : null}
      {props.otherCount > 0 ? (
        <p className="text-muted-foreground">
          {otherChangesLine(props.otherCount)}
        </p>
      ) : null}
      {props.restores ? (
        <p className="text-muted-foreground">{ACCEPTING_RESTORES}</p>
      ) : null}
      {props.movesFollowsToFrozen ? (
        <p className="text-muted-foreground">
          {acceptingFollowsNotice(props.personal)}
        </p>
      ) : null}
    </>
  );
}

function MemberFooter(): ReactNode {
  return (
    <DialogFooter showCloseButton className="flex-row items-center">
      <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
        {WAITING_FOR_AN_ADMIN}
      </span>
    </DialogFooter>
  );
}

/**
 * Decline and Accept, once the change is on screen: nobody settles a change
 * they have not been shown, so a comparison that cannot be drawn leaves both
 * off. A choice that lands tells the page, which moves the review on to the
 * next change waiting or closes it; one that came too late closes it. Both
 * are known only once the list has been read again after the write. While
 * any write on the skill is on its way, neither can be pressed.
 */
interface ReviewerFooterModel {
  readonly declineLabel: string;
  readonly declineTooltip: string | null;
  readonly acceptLabel: string;
  readonly acceptTooltip: string | null;
  readonly mergeTarget: {
    readonly change: WaitingChange;
    readonly publisher: string;
  } | null;
}

function competingAcceptLabel(
  change: WaitingChange,
  publisher: string | null,
): string {
  const label = publisher ?? authorName(change.by);
  if (label === "A bot" || label === "Someone") return "Accept";
  return `Accept ${label}'s`;
}

function reviewerFooterModel(
  skill: ListedSkill,
  change: WaitingChange,
): ReviewerFooterModel {
  const publisher = sourceUpdatePublisher(change);
  const competing = !isNewSkill(skill) && skill.waiting.length > 1;
  if (competing) {
    const sourceChange =
      publisher !== null
        ? change
        : skill.waiting.find((item) => isSourceUpdate(item));
    const sourcePublisher =
      sourceChange === undefined
        ? null
        : (sourceUpdatePublisher(sourceChange) ?? "Traycer");
    return {
      declineLabel: skill.waiting.length === 2 ? "Decline both" : "Decline all",
      declineTooltip: null,
      acceptLabel: competingAcceptLabel(change, publisher),
      acceptTooltip: null,
      mergeTarget:
        sourceChange === undefined || sourcePublisher === null
          ? null
          : { change: sourceChange, publisher: sourcePublisher },
    };
  }
  const customizedSourceUpdate =
    publisher !== null && hasLocalVersionForSourceUpdate(skill);
  if (customizedSourceUpdate) {
    return {
      declineLabel: "Keep yours",
      declineTooltip: "Keeps yours.",
      acceptLabel: publisher === "Traycer" ? "Take Traycer's" : "Take theirs",
      acceptTooltip: `Replaces yours with ${publisher}'s.`,
      mergeTarget: { change, publisher },
    };
  }
  return {
    declineLabel: "Decline",
    declineTooltip: null,
    acceptLabel: "Accept",
    acceptTooltip: null,
    mergeTarget: null,
  };
}

function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The change is on screen: compared and drawn, or for a new skill, read. */
  readonly shown: boolean;
  /** Extra readiness required before Accept (Decline remains available once shown). */
  readonly acceptReady: boolean;
  /** The setting Accept leaves the skill with; null keeps the one it has. */
  readonly mode: SkillMode | null;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const settle = useSkillSettle(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const unavailable = !props.shown || writing;
  const acceptUnavailable = unavailable || !props.acceptReady;
  const choose = (settlement: SkillSettlement): void => {
    settle.mutate(settlement, {
      onSuccess: (result) => {
        if (result.kind === "written") props.onDecided();
        else props.onClose();
      },
    });
  };
  const pending = settle.isPending ? settle.variables.choice : null;
  const model = reviewerFooterModel(props.skill, props.change);
  return (
    <DialogFooter className="flex-row justify-end">
      <TooltipWrapper
        label={model.declineTooltip}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          variant="outline"
          disabled={unavailable}
          onClick={() => choose({ choice: "decline" })}
        >
          {pending === "decline" ? <MutedAgentSpinner /> : null}
          {model.declineLabel}
        </Button>
      </TooltipWrapper>
      {model.mergeTarget !== null ? (
        <MergeWithAgent
          request={mergeRequest(
            props.skill,
            model.mergeTarget.change,
            model.mergeTarget.publisher,
          )}
          disabled={unavailable}
          onClose={props.onClose}
        />
      ) : null}
      <TooltipWrapper
        label={model.acceptTooltip}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          disabled={acceptUnavailable}
          onClick={() =>
            choose({
              choice: "accept",
              change: props.change,
              frozen:
                props.mode === null ? null : props.mode !== "self_evolving",
              mode: props.mode,
            })
          }
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {model.acceptLabel}
        </Button>
      </TooltipWrapper>
    </DialogFooter>
  );
}

/**
 * The request "Merge with an agent" writes into a new chat for an upstream
 * update to `skill` (from Traycer or an imported repository source). Uses
 * `change.name` (the shared version's name that the update is filed over).
 */
function mergeRequest(
  skill: ListedSkill,
  change: WaitingChange,
  publisher: string,
): string {
  const name = change.name;
  if (publisher === "Traycer" && skill.followsBuiltIn !== null) {
    return `Traycer updated ${skill.followsBuiltIn}, which ${name} was made from. Merge Traycer's update into ${name} and show me the result before you save it.`;
  }
  return `${publisher} updated ${name}, which we changed. Merge ${publisher}'s update into ours and show me the result before you save it.`;
}

function MergeWithAgent(props: {
  readonly request: string;
  readonly disabled: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const scope = usePersonalHostScope();
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const computers = scope.hosts.filter((entry) => entry.kind === "personal");
  const reachable = computers.filter(
    (entry) =>
      entry.connectable &&
      canStartHostDraft(entry.hostId, authorityAttached, leases, true),
  );
  const host = reachable.find((entry) => entry.isActive) ?? reachable.at(0);
  const startDraft = useStartHostLandingDraft(host?.hostId ?? null, true);
  const available = host !== undefined;
  const start = (): void => {
    if (!available) return;
    if (
      startDraft({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: props.request,
              },
            ],
          },
        ],
      })
    )
      props.onClose();
  };
  if (computers.length === 0 || isMobileApp()) return null;
  return (
    <TooltipWrapper
      label={
        available && !props.disabled
          ? "Opens a new chat with the request written."
          : null
      }
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Button
        type="button"
        variant="outline"
        disabled={props.disabled || !available}
        onClick={start}
      >
        Merge with an agent
      </Button>
    </TooltipWrapper>
  );
}
