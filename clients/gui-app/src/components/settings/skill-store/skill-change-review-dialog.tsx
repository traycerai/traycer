import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, Sparkles, XIcon } from "lucide-react";
import {
  SKILL_ENTRY_FILE,
  parseSkillMarkdown,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillAgentReview } from "@/hooks/skill-store/use-skill-agent-review";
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
import { cn } from "@/lib/utils";
import {
  isNewSkill,
  skillIsCustomized,
  skillName,
  skillSourceOf,
  type ListedSkill,
  modeOnceAccepted,
  type NewSkillsMode,
  type SkillMode,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WHO_GETS_IT,
  NO_OWN_HOST_FOR_AGENT_REVIEW,
  authorName,
  authorNameInLine,
  ownerEnvironmentName,
  possessive,
  reviewSelectedWaitingPrompt,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { authorValue } from "./author-value";
import {
  ACCEPTING_RESTORES,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  acceptingStopsFollowingNotice,
  alreadyInUseLine,
  alreadyRemovedLine,
  changeFrom,
  customizedMark,
  skillModeOptions,
  sourceMark,
  whyLine,
  type SkillMark,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { orderedWaitingChanges } from "./skill-list-model";
import { SkillModeSelect } from "./skill-mode-select";
import { SkillPlaceChip } from "./skill-place-chip";
import {
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { SkillValueMark } from "./skill-value-mark";
import { SkillVersionComparison } from "./skill-version-comparison";
import type { OpenOverList, ReviewSteps } from "./skill-open-selection";
import { unavailableAria } from "./unavailable-aria";
import { useFocusAfterClose } from "./use-focus-after-close";
import { useReportSettled } from "./use-report-settled";

/**
 * Closes the review for the chat its request was written into. Closing it any
 * other way goes back to the skill it was opened from.
 */
const LeaveReview = createContext<() => void>(() => {});

/**
 * Another review is on its way to the screen. What settles the one that is
 * there is off then, and keeps the keyboard: a press meant for the next would
 * settle this one.
 */
const MovesOn = createContext(false);

const OFF_LOOK = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** What a button carries while `movesOn`; it looks `OFF_LOOK` then. */
function offWhile(
  movesOn: boolean,
): { readonly "aria-disabled": true } | Record<never, never> {
  return movesOn ? { "aria-disabled": true } : {};
}

/**
 * One skill's waiting review, for its reviewer to end with Decline or Accept;
 * anyone else sees the same change(s) and can only close it. Close leaves them
 * waiting. When multiple competing changes wait on the same skill, a two-tab
 * switcher lets the reader inspect each beside the shared copy and settle the
 * skill with one decision. With `steps`, it steps through Needs approval's
 * skill rows and keeps one viewport-capped height across every variant.
 */
export function SkillChangeReviewDialog(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The mode new skills start on here. */
  readonly newSkillsMode: NewSkillsMode;
  readonly steps: ReviewSteps | null;
  readonly onStep: (selection: OpenOverList) => void;
  /** The reviewer's Accept or Decline landed. */
  readonly onDecided: () => void;
  readonly onClose: () => void;
  /** The person went on to a chat about it. */
  readonly onLeave: () => void;
}): ReactNode {
  const ordered = orderedWaitingChanges(props.skill.waiting);
  const waiting: GivenReview["waiting"] =
    ordered.length === 0 ? [props.change] : [ordered[0], ...ordered.slice(1)];
  // Afresh for each skill and each change, and once the shared version moves: a
  // waiting request can be given its source's new text under the id it has.
  const overShared = `${props.skill.skillId}:${props.skill.shared}`;
  const { onScreen, coming, onReady } = useOnceDrawn({
    key:
      waiting.length > 1 ? overShared : `${overShared}:${props.change.version}`,
    skill: props.skill,
    change: props.change,
    waiting,
    steps: props.steps,
  });
  const content = useRef<HTMLDivElement>(null);
  const focusAfterClose = useFocusAfterClose(null);
  const drawnReview = useRef(onScreen.key);
  useLayoutEffect(() => {
    if (drawnReview.current === onScreen.key) return;
    drawnReview.current = onScreen.key;
    // A review takes its buttons away with it, and the Settings dialog behind
    // this one would catch the focus. A step keeps it on its arrow.
    if (!content.current?.contains(document.activeElement))
      content.current?.focus();
  }, [onScreen.key]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* One height, most of the window, whatever the change: a step to a
          longer or shorter change, switching competing tabs, or text arriving
          moves neither the stepper nor the footer's buttons under the cursor.
          The text area between them scrolls. It opens on itself: its first
          control can be a Previous that leads nowhere. */}
      <DialogContent
        ref={content}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
        onCloseAutoFocus={focusAfterClose}
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        <ReviewDialogHeader
          skill={onScreen.skill}
          change={onScreen.change}
          waitingCount={onScreen.waiting.length}
          // Where it stands is the one on screen's, and a further press goes on
          // from the one that is coming.
          steps={
            onScreen.steps === null
              ? null
              : {
                  ...onScreen.steps,
                  previous: props.steps?.previous ?? null,
                  next: props.steps?.next ?? null,
                }
          }
          onStep={props.onStep}
        />
        <p role="status" className="sr-only">
          {coming === null ? null : "Loading the next change"}
        </p>
        {/* Each review is read and drawn afresh, the coming one out of sight
            until it can take the other's place. The header stays, so a step
            leaves focus on the stepper. */}
        <LeaveReview.Provider value={props.onLeave}>
          <MovesOn.Provider value={coming !== null}>
            <div className="relative flex min-h-0 flex-1 flex-col">
              {(coming === null ? [onScreen] : [onScreen, coming]).map(
                (review) => (
                  <div
                    key={review.key}
                    inert={review === coming}
                    aria-hidden={review === coming || undefined}
                    className={cn(
                      "flex min-h-0 flex-1 flex-col",
                      review === coming && "invisible absolute inset-0",
                    )}
                  >
                    <ReviewBody
                      environmentId={props.environmentId}
                      review={review}
                      newSkillsMode={props.newSkillsMode}
                      onReady={() => onReady(review.key)}
                      onDecided={props.onDecided}
                      onClose={props.onClose}
                    />
                  </div>
                ),
              )}
            </div>
          </MovesOn.Provider>
        </LeaveReview.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** One review as the page gives it. */
interface GivenReview {
  readonly key: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** What waits on the skill: more than one to choose from, or the change. */
  readonly waiting: readonly [WaitingChange, ...WaitingChange[]];
  readonly steps: ReviewSteps | null;
}

/**
 * Keeps the review that is on screen there until the one given next is drawn,
 * or known not to be readable, so that nothing goes blank between the two.
 */
function useOnceDrawn(given: GivenReview): {
  readonly onScreen: GivenReview;
  readonly coming: GivenReview | null;
  readonly onReady: (key: string) => void;
} {
  const [last, setLast] = useState(given);
  const moved = last.key !== given.key;
  // As it is by the time another is given.
  if (
    !moved &&
    (last.skill !== given.skill ||
      last.change !== given.change ||
      last.steps !== given.steps)
  )
    setLast(given);
  return {
    onScreen: moved ? last : given,
    coming: moved ? given : null,
    onReady: (key) => {
      if (moved && key === given.key) setLast(given);
    },
  };
}

/** The review of one skill: its one change, a new skill, or several to choose from. */
function ReviewBody(props: {
  readonly environmentId: string;
  readonly review: GivenReview;
  readonly newSkillsMode: NewSkillsMode;
  /** It is drawn, or could not be read and says so. */
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const { skill, change, waiting } = props.review;
  const body = {
    environmentId: props.environmentId,
    environmentName: ownerEnvironmentName(skill.owner),
    skill,
    onReady: props.onReady,
    onDecided: props.onDecided,
    onClose: props.onClose,
  };
  if (waiting.length > 1)
    return (
      <CompetingReview
        changes={waiting}
        initialVersion={change.version}
        newSkillsMode={props.newSkillsMode}
        {...body}
      />
    );
  return isNewSkill(skill) ? (
    <NewSkillReview
      change={change}
      newSkillsMode={props.newSkillsMode}
      {...body}
    />
  ) : (
    <ChangeReview change={change} {...body} />
  );
}

function ReviewDialogHeader(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly waitingCount: number;
  readonly steps: ReviewSteps | null;
  readonly onStep: (selection: OpenOverList) => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusClose = useCallback(() => closeButton.current?.focus(), []);
  const competing = props.waitingCount > 1;
  const { source } = props.skill;
  const singleSource = competing ? null : sourceUpdateName(props.change);
  let headerLead: string;
  if (competing) {
    headerLead = `${String(props.waitingCount)} changes need approval`;
  } else if (singleSource !== null) {
    headerLead = `Update from ${singleSource}`;
  } else {
    headerLead = changeFrom(props.skill, props.change);
  }
  return (
    /* One fixed-height line across every step: long bot names in the byline
       or reach chip truncate cleanly rather than wrapping and shifting the
       diff body below while stepping. */
    <div className="flex h-12 min-w-0 shrink-0 flex-nowrap items-center gap-x-2.5 ps-5 pe-3">
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-x-2 overflow-hidden">
        <DialogTitle className="max-w-[45%] min-w-0 shrink-0 truncate">
          {skillName(props.skill)}
        </DialogTitle>
        {source === null ? null : (
          <HeaderMark mark={sourceMark(source)} className="min-w-0 shrink" />
        )}
        {source !== null &&
        source.customized &&
        (competing || singleSource !== null) ? (
          <HeaderMark
            mark={customizedMark(source, props.skill.mode)}
            className="shrink-0"
          />
        ) : null}
        <span className="flex min-w-0 items-center overflow-hidden text-muted-foreground">
          <span className="min-w-0 truncate">{headerLead}</span>
          {competing ? null : (
            <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
          )}
        </span>
        {/* Where a single change would apply, in its chip's words, so a
            change for one bot reads apart from one for every agent. A new
            skill's review says where it applies below. */}
        {competing || isNewSkill(props.skill) ? null : (
          <span className="flex max-w-44 min-w-0 shrink overflow-hidden">
            <RequestReach skill={props.skill} change={props.change} />
          </span>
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
  );
}

function HeaderMark(props: {
  readonly mark: SkillMark;
  readonly className: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.mark.tooltip}
      side="bottom"
      sideOffset={undefined}
      align="center"
    >
      <Badge variant="muted" className={props.className}>
        <span className="truncate">{props.mark.label}</span>
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * "2 of 11", with the skills either side of it a press away. It goes when a
 * re-read leaves one skill; if it holds the focus then, the focus moves to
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
        data-widest={`${String(count)} of ${String(count)}`}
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

/**
 * Competing changes on one skill (`2 changes`): tab switcher across each
 * waiting change, note that accepting one drops the other, scrollable diff
 * against the shared version, and footer `Decline both`, `Merge with an agent`,
 * and `Accept <tab>`.
 */
function reviewedWaitingOf(
  waiting: readonly WaitingChange[],
  fallback: readonly [WaitingChange, ...WaitingChange[]],
): readonly [WaitingChange, ...WaitingChange[]] {
  return waiting.length === 0 ? fallback : [waiting[0], ...waiting.slice(1)];
}

function CompetingReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  readonly initialVersion: string;
  readonly newSkillsMode: NewSkillsMode;
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [selectedVersion, setSelectedVersion] = useState(props.initialVersion);
  const [trackedInitial, setTrackedInitial] = useState(props.initialVersion);
  // Pin the waiting set the reviewer opened (or last tabbed across), keeping
  // `skill.waiting` order, so an inactive replacement is never silently settled.
  const [reviewedChanges, setReviewedChanges] = useState<
    readonly [WaitingChange, ...WaitingChange[]]
  >(() => reviewedWaitingOf(props.skill.waiting, props.changes));
  if (trackedInitial !== props.initialVersion) {
    setTrackedInitial(props.initialVersion);
    setSelectedVersion(props.initialVersion);
    setReviewedChanges(reviewedWaitingOf(props.skill.waiting, props.changes));
  }
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const activeChange =
    props.changes.find((entry) => entry.version === selectedVersion) ??
    props.changes[0];
  const isNew = isNewSkill(props.skill);

  return (
    <Tabs
      value={activeChange.version}
      onValueChange={(next) => {
        if (!writing) {
          setSelectedVersion(next);
          setReviewedChanges(
            reviewedWaitingOf(props.skill.waiting, props.changes),
          );
        }
      }}
      className="flex min-h-0 flex-1 flex-col gap-0"
    >
      <div className="shrink-0">
        <TabsList
          variant="line"
          size="wrap"
          aria-label="Changes to choose from"
          inset="dialog"
          className="w-full"
        >
          {props.changes.map((entry) => (
            <TabsTrigger
              key={entry.version}
              value={entry.version}
              disabled={writing}
            >
              <CompetingTabLabel change={entry} />
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <p className="shrink-0 px-5 py-2 text-ui-xs text-muted-foreground">
        {props.changes.length === 2
          ? "Approving one drops the other."
          : "Approving one drops the others."}
      </p>
      {isNew ? (
        <CompetingNewSkillReview
          environmentId={props.environmentId}
          environmentName={props.environmentName}
          skill={props.skill}
          changes={props.changes}
          reviewedChanges={reviewedChanges}
          change={activeChange}
          newSkillsMode={props.newSkillsMode}
          writing={writing}
          onReady={props.onReady}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      ) : (
        <CompetingDiffReview
          environmentId={props.environmentId}
          environmentName={props.environmentName}
          skill={props.skill}
          changes={props.changes}
          reviewedChanges={reviewedChanges}
          change={activeChange}
          writing={writing}
          onReady={props.onReady}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      )}
    </Tabs>
  );
}

function CompetingTabLabel(props: {
  readonly change: WaitingChange;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  const { mark, label } = authorValue(props.change.by);
  return (
    <span className="inline-flex items-center gap-1">
      {mark === null ? null : <SkillValueMark mark={mark} />}
      <span className="max-w-60 truncate">{label}</span>
      <span className="text-ui-xs font-normal text-muted-foreground tabular-nums">
        · {age}
      </span>
    </span>
  );
}

function CompetingDiffReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  readonly reviewedChanges: readonly [WaitingChange, ...WaitingChange[]];
  readonly change: WaitingChange;
  readonly writing: boolean;
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const versions = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.skill.shared,
    afterVersion: props.change.version,
    keepPlaces: sourceUpdateName(props.change) !== null,
  });
  const activeVersion = props.change.version;
  const pair = `${props.skill.shared ?? ""}:${activeVersion}`;
  const [drawnPair, setDrawnPair] = useState<string | null>(null);
  const [trackedPair, setTrackedPair] = useState(pair);
  if (trackedPair !== pair) {
    setTrackedPair(pair);
    setDrawnPair(null);
  }
  const failedReadKey = versions.kind === "failed" ? pair : null;
  const [trackedFailedKey, setTrackedFailedKey] = useState<string | null>(null);
  if (failedReadKey !== trackedFailedKey) {
    setTrackedFailedKey(failedReadKey);
    if (trackedFailedKey !== null) setDrawnPair(null);
  }
  const shown = drawnPair === pair && versions.kind === "read";
  return (
    <>
      <TabsContent
        value={activeVersion}
        className="flex min-h-0 flex-1 flex-col px-5 pb-4"
      >
        <div className="flex shrink-0 flex-col gap-1 pb-3 empty:hidden">
          <ChangeSummary
            skill={props.skill}
            change={props.change}
            compared={versions.kind === "read" ? versions.change : null}
          />
        </div>
        <SkillVersionComparison
          key={pair}
          environmentId={props.environmentId}
          skill={props.skill}
          compared={versions}
          headings={{ before: "Yours", after: authorName(props.change.by) }}
          movedAs="sentence"
          readFailed={READ_CHANGE_FAILED}
          action={null}
          entryFileWhole={false}
          onSettled={(how) => {
            if (how === "drawn") setDrawnPair(pair);
            props.onReady();
          }}
        />
      </TabsContent>
      <CompetingFooter
        environmentId={props.environmentId}
        environmentName={props.environmentName}
        skill={props.skill}
        changes={props.changes}
        reviewedChanges={props.reviewedChanges}
        change={props.change}
        writing={props.writing}
        shown={shown}
        mode={null}
        onDecided={props.onDecided}
        onClose={props.onClose}
      />
    </>
  );
}

function CompetingNewSkillReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  readonly reviewedChanges: readonly [WaitingChange, ...WaitingChange[]];
  readonly change: WaitingChange;
  readonly newSkillsMode: NewSkillsMode;
  readonly writing: boolean;
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [mode, setMode] = useState<SkillMode>(() =>
    modeOnceAccepted(props.skill, props.newSkillsMode),
  );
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
  const shown = version.isSuccess && entryText.isSuccess;
  useReportSettled(
    props.onReady,
    version.isPending ||
      (version.isSuccess && entry !== null && entryText.isPending)
      ? null
      : "drawn",
  );
  const description =
    typeof entryText.data === "string"
      ? parseSkillMarkdown(entryText.data).description
      : null;
  const places = version.data?.places ?? [];
  return (
    <>
      <TabsContent
        value={props.change.version}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto px-5 pb-3">
          {description === null ? null : (
            <p className="wrap-anywhere whitespace-pre-wrap">{description}</p>
          )}
          <p className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
            {whyLine(props.change.reason)}
          </p>
          {props.skill.reviewer ? (
            <DecisionNotes
              change={props.change}
              inUseWhereMade={props.skill.mode === "self_evolving"}
              restores={false}
              stopsFollowing={false}
              personal={props.skill.owner.kind === "user"}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
            {places.length === 0 ? null : (
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-muted-foreground">
                  {WHO_GETS_IT}
                </span>
                <SkillPlaceChip
                  places={[places[0], ...places.slice(1)]}
                  owner={props.skill.owner}
                />
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="text-muted-foreground">Mode</span>
              <SkillModeSelect
                look="boxed"
                value={mode}
                options={skillModeOptions(skillSourceOf(props.skill))}
                disabled={props.writing}
                memberReadOnly={!props.skill.reviewer}
                pending={false}
                paused={null}
                ariaLabel="Mode"
                onChange={setMode}
              />
            </span>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-t border-border/60">
          <SkillFilesTab
            key={props.change.version}
            environmentId={props.environmentId}
            skillId={props.skill.skillId}
            version={version}
            renderText={null}
          />
        </div>
      </TabsContent>
      <CompetingFooter
        environmentId={props.environmentId}
        environmentName={props.environmentName}
        skill={props.skill}
        changes={props.changes}
        reviewedChanges={props.reviewedChanges}
        change={props.change}
        writing={props.writing}
        shown={shown}
        mode={mode}
        onDecided={props.onDecided}
        onClose={props.onClose}
      />
    </>
  );
}

function CompetingFooter(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  readonly reviewedChanges: readonly [WaitingChange, ...WaitingChange[]];
  readonly change: WaitingChange;
  readonly writing: boolean;
  readonly shown: boolean;
  readonly mode: SkillMode | null;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const settleSkill: ListedSkill = {
    ...props.skill,
    waiting: [props.reviewedChanges[0], ...props.reviewedChanges.slice(1)],
  };
  const settle = useSkillSettle(props.environmentId, settleSkill);
  const movesOn = useContext(MovesOn);
  if (!props.skill.reviewer)
    return <MemberFooter environmentName={props.environmentName} />;
  const unavailable = !props.shown || props.writing;
  const pending = settle.isPending ? settle.variables.choice : null;
  const choose = (settlement: SkillSettlement): void => {
    if (movesOn) return;
    settle.mutate(settlement, {
      onSuccess: (result) => {
        if (result.kind === "written") props.onDecided();
        else props.onClose();
      },
    });
  };
  const mergePrompt = reviewSelectedWaitingPrompt(props.environmentName, [
    { skill: props.skill, changes: props.changes },
  ]);
  const declineLabel =
    props.changes.length === 2 ? "Decline both" : "Decline all";
  const acceptLabel = `Approve ${possessive(authorNameInLine(props.change.by))}`;
  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={unavailable}
        {...offWhile(movesOn)}
        className={OFF_LOOK}
        onClick={() => choose({ choice: "decline" })}
      >
        {pending === "decline" ? <MutedAgentSpinner /> : null}
        {declineLabel}
      </Button>
      <AgentReviewAction
        label="Merge with an agent"
        request={mergePrompt}
        variant="outline"
        quiet={false}
        disabled={props.writing}
        availableTooltip="Opens a new chat with the request written."
      />
      <Button
        type="button"
        disabled={unavailable}
        {...offWhile(movesOn)}
        className={cn("max-w-full min-w-0", OFF_LOOK)}
        onClick={() =>
          choose({
            choice: "accept",
            change: props.change,
            mode: props.mode,
          })
        }
      >
        {pending === "accept" ? <MutedAgentSpinner /> : null}
        <span className="max-w-xs truncate">{acceptLabel}</span>
      </Button>
    </DialogFooter>
  );
}

function changeReviewHeadings(
  source: string | null,
  customized: boolean,
  sourceChanges: boolean,
): { readonly before: string; readonly after: string } {
  if (source === null) return REVIEW_DIFF_HEADINGS;
  if (!customized) return { before: "Now", after: source };
  if (sourceChanges) return { before: "Before", after: "Now" };
  return { before: "Yours", after: source };
}

function changeReviewCompareContext(
  skill: ListedSkill,
  change: WaitingChange,
  sourceChanges: boolean,
): {
  readonly source: string | null;
  /** The repository, when its update would replace edits made here. */
  readonly replacedBy: string | null;
  /** That update can also be compared with the repository's own version before it. */
  readonly canCompareSource: boolean;
  readonly effectiveSourceChanges: boolean;
  readonly beforeVersion: string | null;
  readonly headings: { readonly before: string; readonly after: string };
} {
  const source = sourceUpdateName(change);
  const replacedBy = skillIsCustomized(skill) ? source : null;
  const settledMarker = skill.source?.settled ?? null;
  const canCompareSource = replacedBy !== null && settledMarker !== null;
  const effectiveSourceChanges = canCompareSource && sourceChanges;
  return {
    source,
    replacedBy,
    canCompareSource,
    effectiveSourceChanges,
    beforeVersion: effectiveSourceChanges ? settledMarker : skill.shared,
    headings: changeReviewHeadings(
      source,
      replacedBy !== null,
      effectiveSourceChanges,
    ),
  };
}

/** A change against the skill's shared copy: Now on the left, Proposed on the right. */
function ChangeReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [sourceChanges, setSourceChanges] = useState(false);
  const {
    source,
    replacedBy,
    canCompareSource,
    effectiveSourceChanges,
    beforeVersion,
    headings,
  } = changeReviewCompareContext(props.skill, props.change, sourceChanges);
  const versions = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion,
    afterVersion: props.change.version,
    keepPlaces: source !== null,
  });
  const pair = `${beforeVersion ?? ""}:${props.change.version}:${String(effectiveSourceChanges)}`;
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
  const shown = drawnPair === pair && versions.kind === "read";
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1 px-5 pb-3">
        <ChangeSummary
          skill={props.skill}
          change={props.change}
          compared={versions.kind === "read" ? versions.change : null}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-5 pb-4">
        {canCompareSource ? (
          <SourceCompare
            sourceChanges={effectiveSourceChanges}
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
          onSettled={(how) => {
            if (how === "drawn") setDrawnPair(pair);
            props.onReady();
          }}
        />
      </div>
      {props.skill.reviewer ? (
        <ReviewerFooter
          environmentId={props.environmentId}
          environmentName={props.environmentName}
          skill={props.skill}
          change={props.change}
          replacedBy={replacedBy}
          shown={shown}
          mode={null}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      ) : (
        <MemberFooter environmentName={props.environmentName} />
      )}
    </>
  );
}

/** Where the change would apply, or for a removal the agents it takes the skill from. */
function RequestReach(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  const places = props.change.gone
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

/** Accepting edits on a skill that takes its repository's updates stops that: it moves to Supervised. */
function acceptingStopsFollowing(
  skill: ListedSkill,
  change: WaitingChange,
): boolean {
  return (
    skill.mode === "auto_update" &&
    sourceUpdateName(change) === null &&
    change.changes.text &&
    !change.gone
  );
}

function ChangeSummary(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly compared: VersionChange | null;
}): ReactNode {
  const isSource = sourceUpdateName(props.change) !== null;
  const inUseWhereMade =
    props.skill.mode === "self_evolving" &&
    !isSource &&
    props.compared !== null &&
    !movesOnly(props.compared);
  return (
    <>
      {isSource ? null : (
        <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {props.change.reason}
        </p>
      )}
      {/* What a choice does, before the person makes it. Only the reviewer
          has a choice. Source updates wait even on a self-evolving skill: they
          are only filed, and in use nowhere until accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          inUseWhereMade={inUseWhereMade}
          restores={props.compared?.restores === true}
          stopsFollowing={acceptingStopsFollowing(props.skill, props.change)}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
    </>
  );
}

/** Upstream update against this copy, or against the upstream version last settled. */
function SourceCompare(props: {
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
        Their changes
      </Button>
    </div>
  );
}

/**
 * A new skill is read, not compared: what it says, where it would apply, and
 * the mode it has once accepted, which starts as {@link modeOnceAccepted}
 * says. Nobody accepts a skill they have not been shown, so Accept and
 * Decline wait for its files and its `SKILL.md`.
 */
function NewSkillReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly newSkillsMode: NewSkillsMode;
  readonly onReady: () => void;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [mode, setMode] = useState<SkillMode>(() =>
    modeOnceAccepted(props.skill, props.newSkillsMode),
  );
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
  useReportSettled(props.onReady, loading ? null : "drawn");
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
                renderText={null}
              />
            </div>
          </>
        )}
      </div>
      {props.skill.reviewer ? (
        <ReviewerFooter
          environmentId={props.environmentId}
          environmentName={props.environmentName}
          skill={props.skill}
          change={props.change}
          replacedBy={null}
          shown={shown}
          mode={mode}
          onDecided={props.onDecided}
          onClose={props.onClose}
        />
      ) : (
        <MemberFooter environmentName={props.environmentName} />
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
    <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto px-5 pb-3">
      {props.description === null ? null : (
        <p className="wrap-anywhere whitespace-pre-wrap">{props.description}</p>
      )}
      <p className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
        {whyLine(props.change.reason)}
      </p>
      {/* A new self-evolving skill is already in use where it was made, and
          reaches further once accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          inUseWhereMade={props.skill.mode === "self_evolving"}
          restores={false}
          stopsFollowing={false}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
        {props.places.length === 0 ? null : (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-muted-foreground">
              {WHO_GETS_IT}
            </span>
            <SkillPlaceChip
              places={[props.places[0], ...props.places.slice(1)]}
              owner={props.skill.owner}
            />
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Mode</span>
          <SkillModeSelect
            look="boxed"
            value={props.mode}
            options={skillModeOptions(skillSourceOf(props.skill))}
            disabled={false}
            memberReadOnly={!props.skill.reviewer}
            pending={false}
            paused={null}
            ariaLabel="Mode"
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
  /** The change is already in use where it was made, or already removed there. */
  readonly inUseWhereMade: boolean;
  /** Accepting it brings back a skill that was removed. */
  readonly restores: boolean;
  /** Accepting a text change on a skill that takes its source's updates moves it to Supervised. */
  readonly stopsFollowing: boolean;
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
      {props.restores ? (
        <p className="text-muted-foreground">{ACCEPTING_RESTORES}</p>
      ) : null}
      {props.stopsFollowing ? (
        <p className="text-muted-foreground">
          {acceptingStopsFollowingNotice(props.personal)}
        </p>
      ) : null}
    </>
  );
}

function MemberFooter(props: { readonly environmentName: string }): ReactNode {
  return (
    <DialogFooter showCloseButton className="flex-row items-center">
      <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
        Waiting for an admin of {props.environmentName}.
      </span>
    </DialogFooter>
  );
}

/**
 * Decline and Accept, once the change is on screen: nobody settles a change
 * they have not been shown, so a comparison that cannot be drawn leaves both
 * off. Ordinary single-change reviews get a quiet left-aligned "Review with an
 * agent" button; customized source updates get `Keep yours`, `Merge with an
 * agent`, and `Take theirs`.
 */
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The repository whose update would replace edits made here; null for any other change. */
  readonly replacedBy: string | null;
  /** The change is on screen: compared and drawn, or for a new skill, read. */
  readonly shown: boolean;
  /** The setting Accept leaves the skill with; null keeps the one it has. */
  readonly mode: SkillMode | null;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const settle = useSkillSettle(props.environmentId, props.skill);
  const movesOn = useContext(MovesOn);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const unavailable = !props.shown || writing;
  const choose = (settlement: SkillSettlement): void => {
    if (movesOn) return;
    settle.mutate(settlement, {
      onSuccess: (result) => {
        if (result.kind === "written") props.onDecided();
        else props.onClose();
      },
    });
  };
  const pending = settle.isPending ? settle.variables.choice : null;
  const { replacedBy } = props;
  const approve = props.change.gone ? "Delete it" : "Approve";
  const approveLabel = replacedBy === null ? approve : "Take theirs";
  const singleReviewPrompt = reviewSelectedWaitingPrompt(
    props.environmentName,
    [{ skill: props.skill, changes: [props.change] }],
  );

  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
      {replacedBy !== null ? null : (
        <AgentReviewAction
          label="Review with an agent"
          request={singleReviewPrompt}
          variant="muted"
          quiet
          disabled={writing}
          availableTooltip={null}
        />
      )}
      <TooltipWrapper
        label={replacedBy !== null ? "Keeps yours." : null}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          variant="outline"
          disabled={unavailable}
          {...offWhile(movesOn)}
          className={OFF_LOOK}
          onClick={() => choose({ choice: "decline" })}
        >
          {pending === "decline" ? <MutedAgentSpinner /> : null}
          {replacedBy !== null ? "Keep yours" : "Decline"}
        </Button>
      </TooltipWrapper>
      {replacedBy !== null ? (
        <AgentReviewAction
          label="Merge with an agent"
          request={mergeRequest(props.change.name, replacedBy)}
          variant="outline"
          quiet={false}
          disabled={unavailable}
          availableTooltip="Opens a new chat with the request written."
        />
      ) : null}
      <TooltipWrapper
        label={
          replacedBy !== null
            ? `Replaces yours with ${possessive(replacedBy)}.`
            : null
        }
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          disabled={unavailable}
          {...offWhile(movesOn)}
          className={OFF_LOOK}
          onClick={() =>
            choose({
              choice: "accept",
              change: props.change,
              mode: props.mode,
            })
          }
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {approveLabel}
        </Button>
      </TooltipWrapper>
    </DialogFooter>
  );
}

/**
 * The request "Merge with an agent" writes into a new chat for a repository's
 * update to a skill edited here. `name` is the change's own, the shared
 * version's name the update is filed over, because the Personal computer and
 * the reviewable list name the skill by its shared version even when this
 * environment holds an unapproved local rename.
 */
function mergeRequest(name: string, publisher: string): string {
  return `${publisher} updated ${name}, which we edited. Merge its update into ours and show me the result before you save it.`;
}

function AgentReviewAction(props: {
  readonly label: string;
  readonly request: string;
  readonly variant: "outline" | "muted";
  readonly quiet: boolean;
  readonly disabled: boolean;
  readonly availableTooltip: string | null;
}): ReactNode {
  const agentReview = useSkillAgentReview();
  const leave = useContext(LeaveReview);
  const movesOn = useContext(MovesOn);
  if (agentReview.hidden) return null;
  const noComputerReason =
    !props.disabled && !agentReview.available
      ? NO_OWN_HOST_FOR_AGENT_REVIEW
      : null;
  const tooltip =
    noComputerReason ??
    (!props.disabled && agentReview.available ? props.availableTooltip : null);
  const start = (): void => {
    if (props.disabled || movesOn || !agentReview.available) return;
    if (agentReview.launch(props.request, null)) leave();
  };
  return (
    <TooltipWrapper
      label={tooltip}
      side="top"
      sideOffset={undefined}
      align={props.quiet ? "start" : "center"}
    >
      <Button
        type="button"
        variant={props.variant}
        disabled={props.disabled}
        {...offWhile(movesOn)}
        {...unavailableAria(noComputerReason)}
        // Quiet, its icon stands on the window's edge, and not its unseen box.
        className={cn(props.quiet && "-ms-2.5 me-auto", OFF_LOOK)}
        onClick={start}
      >
        {props.quiet ? <Sparkles className="size-3.5" aria-hidden /> : null}
        {props.label}
      </Button>
    </TooltipWrapper>
  );
}
