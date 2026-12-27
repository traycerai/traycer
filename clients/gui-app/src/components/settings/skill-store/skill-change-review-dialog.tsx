import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Sparkles, XIcon } from "lucide-react";
import { parseSkillMarkdown } from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillAgentReview } from "@/hooks/skill-store/use-skill-agent-review";
import {
  useSkillWriteOnItsWay,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import type { SkillReview } from "@/lib/composer/skill-review";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  isNewSkill,
  skillName,
  skillSourceOf,
  type ListedSkill,
  modeOnceAccepted,
  type NewSkillsMode,
  type SkillMode,
  type SkillVersion,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  appliesToOf,
  sameAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import {
  WHO_GETS_IT,
  NO_OWN_HOST_FOR_AGENT_REVIEW,
  authorNameInLine,
  ownerEnvironmentName,
  possessive,
  mergeChangesPrompt,
  reviewSelectedWaitingPrompt,
  skillsToReview,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { NewSkillAppliesTo } from "./applies-to-panel";
import { authorValue } from "./author-value";
import {
  changeReviewCompareContext,
  competingHeadings,
} from "./change-review-context";
import { ChangeSummary, DecisionNotes } from "./change-summary";
import { countingAlready } from "./needs-approval-model";
import {
  LOCK_TOOLTIP_MEMBER,
  READ_CHANGE_FAILED,
  changeFrom,
  skillModeOptions,
  takenBackLines,
  whyLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { SourceCompare } from "./source-compare";
import { orderedWaitingChanges } from "./skill-list-model";
import { SkillModeSelect } from "./skill-mode-select";
import { SkillPlaceChip } from "./skill-place-chip";
import { useComparedChange } from "./skill-version-change";
import { SkillValueMark } from "./skill-value-mark";
import { SkillVersionComparison } from "./skill-version-comparison";
import type { OpenOverList, ReviewSteps } from "./skill-open-selection";
import { unavailableAria } from "./unavailable-aria";
import { useFocusAfterClose } from "./use-focus-after-close";
import { useReportSettled } from "./use-report-settled";
import { useReviewDecision } from "./use-review-decision";
import { useWholeSkill } from "./use-whole-skill";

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

/** The page's latest opening, also for the review that it takes the place of. */
const LatestOpening = createContext(0);

/** What the reviewer set for the new skills they went through, until the review is closed. */
interface SetForNewSkills {
  /**
   * Who gets it, by version: each of several that compete can ask for others.
   * What a new skill's version holds never changes under its id, so one that
   * replaced it starts as it asks itself.
   */
  readonly appliesTo: ReadonlyMap<string, AppliesTo>;
  /**
   * By skill: it has one mode, whichever of its versions is approved. It stands
   * while one of the versions it was set `over` waits.
   */
  readonly modes: ReadonlyMap<
    string,
    { readonly mode: SkillMode; readonly over: readonly string[] }
  >;
}

const NOTHING_SET: SetForNewSkills = { appliesTo: new Map(), modes: new Map() };

/** Held over the reviews, since a step back to one mounts it afresh. */
const ForNewSkills = createContext<{
  readonly set: SetForNewSkills;
  readonly onSet: Dispatch<SetStateAction<SetForNewSkills>>;
}>({ set: NOTHING_SET, onSet: () => {} });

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
  /** What the decision before this review came to, for a screen reader; null for none. */
  readonly said: Said | null;
  /** Another number for each ask of the bell or a chat's card, which shows the change it asks for. */
  readonly opening: number;
  /** The reviewer's Accept or Decline landed: `said` is what there is to say of it. */
  readonly onDecided: (said: string) => void;
  /** A decision came too late, or nobody knows whether it landed: the list then shows whether the change still waits. */
  readonly onUndecided: () => void;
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
    opening: props.opening,
    waiting,
    steps: props.steps,
  });
  const [set, setSet] = useState(NOTHING_SET);
  const content = useRef<HTMLDivElement>(null);
  const focusAfterClose = useFocusAfterClose(null, null);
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
          {/* New with each decision, so the same outcome twice is read twice. */}
          {props.said === null ? null : (
            <span key={props.said.nth}>{props.said.words}</span>
          )}{" "}
          {coming === null ? null : <span>Loading the next change</span>}
        </p>
        {/* Each review is read and drawn afresh, the coming one out of sight
            until it can take the other's place. The header stays, so a step
            leaves focus on the stepper. */}
        <LeaveReview.Provider value={props.onLeave}>
          <LatestOpening.Provider value={props.opening}>
            <MovesOn.Provider value={coming !== null}>
              <ForNewSkills.Provider value={{ set, onSet: setSet }}>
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
                          onUndecided={props.onUndecided}
                        />
                      </div>
                    ),
                  )}
                </div>
              </ForNewSkills.Provider>
            </MovesOn.Provider>
          </LatestOpening.Provider>
        </LeaveReview.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** What a decision came to, and which one of the window's it was. */
export interface Said {
  readonly words: string;
  readonly nth: number;
}

/** One review as the page gives it. */
interface GivenReview {
  readonly key: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly opening: number;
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
      last.opening !== given.opening ||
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
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const { skill, change, waiting } = props.review;
  const body = {
    environmentId: props.environmentId,
    environmentName: ownerEnvironmentName(skill.owner),
    skill,
    onReady: props.onReady,
    onDecided: props.onDecided,
    onUndecided: props.onUndecided,
  };
  if (waiting.length > 1)
    return (
      <CompetingReview
        changes={waiting}
        initialVersion={change.version}
        opening={props.review.opening}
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
    /* One line, on a phone two, of the same height across every step: long bot
       names in the byline or reach chip truncate cleanly rather than wrapping
       and shifting the diff body below while stepping. */
    <div className="flex h-12 min-w-0 shrink-0 flex-nowrap items-center gap-x-2.5 ps-5 pe-3 max-sm:h-auto max-sm:flex-wrap max-sm:pt-2 max-sm:pb-1.5">
      <DialogTitle className="max-w-[35%] min-w-0 shrink-0 truncate max-sm:max-w-none max-sm:flex-1">
        {skillName(props.skill)}
      </DialogTitle>
      {/* On a phone under the name and the buttons beside it, over the whole width. */}
      <div className="flex min-w-0 flex-1 items-center gap-x-2 max-sm:order-last max-sm:basis-full">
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
          <span className="flex min-w-0 shrink overflow-hidden">
            <RequestReach skill={props.skill} change={props.change} />
          </span>
        )}
      </div>
      {props.steps === null ? null : (
        <ReviewStepper
          skillId={props.skill.skillId}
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

/**
 * "2 of 11", with the skills either side of it a press away. It goes when a
 * re-read leaves one skill; if it holds the focus then, the focus moves to
 * the dialog's Close instead of falling out of the dialog.
 */
function ReviewStepper(props: {
  /** Of the skill whose review is on screen. */
  readonly skillId: string;
  readonly steps: ReviewSteps;
  readonly onStep: (selection: OpenOverList) => void;
  readonly onWithdrawnWithFocus: () => void;
}): ReactNode {
  const { position, count, previous, next } = props.steps;
  const { onWithdrawnWithFocus } = props;
  // Its answer moves the review on, and would take a person who stepped along.
  const deciding = useSkillWriteOnItsWay(props.skillId);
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
      <StepButton
        label="Previous change"
        to={deciding ? null : previous}
        onStep={props.onStep}
      >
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
      <StepButton
        label="Next change"
        to={deciding ? null : next}
        onStep={props.onStep}
      >
        <ChevronRight />
      </StepButton>
    </div>
  );
}

/**
 * With nowhere to go, at the first or the last change and while a decision is on
 * its way, it is `aria-disabled`, not `disabled`, and a press does nothing:
 * Chromium drops the focus of a button that becomes `disabled`, and a step that
 * reaches an end keeps the focus on this one.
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
  readonly opening: number;
  readonly newSkillsMode: NewSkillsMode;
  readonly onReady: () => void;
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const [selectedVersion, setSelectedVersion] = useState(props.initialVersion);
  const [opening, setOpening] = useState(props.opening);
  // Pin the waiting set the reviewer opened (or last tabbed across), keeping
  // `skill.waiting` order, so an inactive replacement is never silently settled.
  const [reviewedChanges, setReviewedChanges] = useState<
    readonly [WaitingChange, ...WaitingChange[]]
  >(() => reviewedWaitingOf(props.skill.waiting, props.changes));
  if (opening !== props.opening) {
    setOpening(props.opening);
    setSelectedVersion(props.initialVersion);
    setReviewedChanges(reviewedWaitingOf(props.skill.waiting, props.changes));
  }
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const activeChange =
    props.changes.find((entry) => entry.version === selectedVersion) ??
    props.changes[0];
  const isNew = isNewSkill(props.skill);
  const authors = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    authors.current
      ?.querySelector("[role=tab][aria-selected=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [activeChange.version]);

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
      {/* Many authors scroll here, and in a low window this gives way first. */}
      <div
        ref={authors}
        className="max-h-[20dvh] min-h-9 shrink overflow-y-auto fade-more-below"
      >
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
              // Above the dimmed edge.
              className="scroll-mb-7"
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
          onUndecided={props.onUndecided}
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
          onUndecided={props.onUndecided}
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
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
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
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-4"
      >
        <div className="flex shrink-0 flex-col gap-1 pb-3 empty:hidden">
          <ChangeSummary
            skill={props.skill}
            change={props.change}
            compared={versions.kind === "read" ? versions.change : null}
            competes
            takesBackSaid
          />
        </div>
        {/* Under many tabs in a low window it scrolls before it gets too low to read. */}
        <div className="flex min-h-40 flex-1 flex-col">
          <SkillVersionComparison
            key={pair}
            environmentId={props.environmentId}
            skill={props.skill}
            compared={versions}
            headings={competingHeadings(props.skill, props.change)}
            movedAs="sentence"
            framed={false}
            readFailed={READ_CHANGE_FAILED}
            action={null}
            entryFileWhole={false}
            onSettled={(how) => {
              if (how === "drawn") setDrawnPair(pair);
              props.onReady();
            }}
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
        gives={NOTHING_CHOSEN}
        onDecided={props.onDecided}
        onUndecided={props.onUndecided}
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
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const review = useNewSkillReview(props);
  useReportSettled(props.onReady, review.loading ? null : "drawn");
  return (
    <>
      <TabsContent
        value={props.change.version}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        <NewSkillReviewSummary
          environmentId={props.environmentId}
          skill={props.skill}
          change={props.change}
          competes
          review={review}
        />
        <div className="flex min-h-40 flex-1 flex-col border-t border-border/60">
          <SkillFilesTab
            key={props.change.version}
            environmentId={props.environmentId}
            skillId={props.skill.skillId}
            version={review.version}
            renderText={null}
            drafted={[]}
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
        shown={review.shown}
        gives={review.gives}
        onDecided={props.onDecided}
        onUndecided={props.onUndecided}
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
  readonly gives: ReviewerChoice;
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const settleSkill: ListedSkill = {
    ...props.skill,
    waiting: [props.reviewedChanges[0], ...props.reviewedChanges.slice(1)],
  };
  const movesOn = useContext(MovesOn);
  const opening = useContext(LatestOpening);
  const { choose, pending, failure } = useReviewDecision({
    ...props,
    skill: settleSkill,
    opening,
  });
  if (!props.skill.reviewer)
    return <MemberFooter environmentName={props.environmentName} />;
  const unavailable = !props.shown || props.writing;
  const declined = { skill: props.skill, changes: props.reviewedChanges };
  const mergePrompt = mergeChangesPrompt(
    skillName(props.skill),
    props.changes.length,
  );
  const declineLabel =
    props.changes.length === 2 ? "Decline both" : "Decline all";
  const acceptLabel = `Approve ${possessive(authorNameInLine(props.change.by))}`;
  return (
    <DecisionFooter failure={failure}>
      {/* Decline goes for all of them, whichever tab is open. One line for each
          person can be many, which scroll and leave the buttons their place. */}
      <div className="flex max-h-[12dvh] basis-full flex-col gap-1 overflow-y-auto fade-more-below empty:hidden">
        {takenBackLines(countingAlready(declined)).map((line) => (
          <p key={line} className="text-ui-xs text-pretty">
            {line}
          </p>
        ))}
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={unavailable}
        {...offWhile(movesOn)}
        className={OFF_LOOK}
        onClick={() => {
          if (!movesOn) choose({ choice: "decline" });
        }}
      >
        {pending === "decline" ? <MutedAgentSpinner /> : null}
        {declineLabel}
      </Button>
      <AgentReviewAction
        label="Merge with an agent"
        request={mergePrompt}
        attached={skillsToReview(environmentOf(props), [
          { skill: props.skill, changes: props.changes },
        ])}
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
        onClick={() => {
          if (!movesOn)
            choose({ choice: "accept", change: props.change, ...props.gives });
        }}
      >
        {pending === "accept" ? <MutedAgentSpinner /> : null}
        <span className="max-w-xs truncate">{acceptLabel}</span>
      </Button>
    </DecisionFooter>
  );
}

/** A change against the skill's shared copy: Now on the left, Proposed on the right. */
function ChangeReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onReady: () => void;
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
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
          competes={false}
          takesBackSaid={false}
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
          framed={false}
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
          gives={NOTHING_CHOSEN}
          onDecided={props.onDecided}
          onUndecided={props.onUndecided}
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
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const review = useNewSkillReview(props);
  const { loading, shown } = review;
  // Reveal the summary and files together so late metadata cannot resize the
  // preview after it appears.
  useReportSettled(props.onReady, loading ? null : "drawn");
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
              environmentId={props.environmentId}
              skill={props.skill}
              change={props.change}
              competes={false}
              review={review}
            />
            <div className="flex min-h-0 flex-1 flex-col border-t border-border/60">
              <SkillFilesTab
                environmentId={props.environmentId}
                skillId={props.skill.skillId}
                version={review.version}
                renderText={null}
                drafted={[]}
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
          gives={review.gives}
          onDecided={props.onDecided}
          onUndecided={props.onUndecided}
        />
      ) : (
        <MemberFooter environmentName={props.environmentName} />
      )}
    </>
  );
}

/** What the review of a new skill has read, and what its reviewer chose. */
interface NewSkillShown {
  readonly version: UseQueryResult<SkillVersion>;
  readonly loading: boolean;
  /** Its files and its `SKILL.md` are on screen. */
  readonly shown: boolean;
  readonly description: string | null;
  /** Null for a member when none of the places applies in their environment. */
  readonly appliesTo: AppliesTo | null;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly mode: SkillMode;
  readonly onMode: (mode: SkillMode) => void;
  readonly gives: ReviewerChoice;
}

/** What approving a new skill gives it besides its text. */
type ReviewerChoice = Pick<
  Extract<SkillSettlement, { readonly choice: "accept" }>,
  "mode" | "moved"
>;
const NOTHING_CHOSEN: ReviewerChoice = { mode: null, moved: null };

function useNewSkillReview(input: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly newSkillsMode: NewSkillsMode;
}): NewSkillShown {
  const { environmentId, skill, change } = input;
  const { set, onSet } = useContext(ForNewSkills);
  const [startsOn] = useState<SkillMode>(() =>
    modeOnceAccepted(skill, input.newSkillsMode),
  );
  const versions = skill.waiting.map((waiting) => waiting.version);
  const modeSet = set.modes.get(skill.skillId);
  const mode =
    modeSet !== undefined && modeSet.over.some((id) => versions.includes(id))
      ? modeSet.mode
      : startsOn;
  const { version, entryText, loading, shown } = useWholeSkill(
    environmentId,
    skill.skillId,
    change.version,
  );
  const { data } = version;
  const picked = set.appliesTo.get(change.version) ?? null;
  return {
    version,
    loading,
    shown,
    description:
      typeof entryText === "string"
        ? parseSkillMarkdown(entryText).description
        : null,
    appliesTo: picked ?? askedPlaces(data),
    onAppliesTo: (appliesTo) =>
      onSet((now) => ({
        ...now,
        appliesTo: new Map(now.appliesTo).set(change.version, appliesTo),
      })),
    mode,
    onMode: (chosen) =>
      onSet((now) => ({
        ...now,
        modes: new Map(now.modes).set(skill.skillId, {
          mode: chosen,
          over: versions,
        }),
      })),
    gives: { mode, moved: movedBy(picked, data) },
  };
}

function askedPlaces(version: SkillVersion | undefined): AppliesTo | null {
  return version === undefined || version.places.length === 0
    ? null
    : appliesToOf(version.places);
}

/** Null too where the reviewer picked what the change asks for anyway. */
function movedBy(
  picked: AppliesTo | null,
  version: SkillVersion | undefined,
): ReviewerChoice["moved"] {
  if (picked === null || version === undefined) return null;
  return sameAppliesTo(picked, appliesToOf(version.places))
    ? null
    : { version, appliesTo: picked };
}

function NewSkillReviewSummary(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** Another waits beside it, and what declining takes back stands beside Decline. */
  readonly competes: boolean;
  readonly review: NewSkillShown;
}): ReactNode {
  const { skill, change, review } = props;
  const { description, appliesTo } = review;
  const { owner, reviewer } = skill;
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const whoId = useId();
  return (
    <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto px-5 pb-3">
      {description === null ? null : (
        <p className="wrap-anywhere whitespace-pre-wrap">{description}</p>
      )}
      <p className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
        {whyLine(change.reason)}
      </p>
      {/* A new self-evolving skill is already in use where it was made, and
          reaches further once accepted. */}
      {reviewer ? (
        <DecisionNotes
          skill={skill}
          change={change}
          inUseWhereMade={!props.competes && skill.mode === "self_evolving"}
          restores={false}
          stopsFollowing={false}
          personal={owner.kind === "user"}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
        {appliesTo === null ? null : (
          <span className="flex min-w-0 items-center gap-1.5">
            <span id={whoId} className="shrink-0 text-muted-foreground">
              {WHO_GETS_IT}
            </span>
            <NewSkillAppliesTo
              environment={{
                environmentId: owner.environmentId ?? props.environmentId,
                name: ownerEnvironmentName(owner),
                personal: owner.kind === "user",
              }}
              look="outline"
              labelledBy={whoId}
              appliesTo={appliesTo}
              disabled={writing}
              unavailable={reviewer ? null : LOCK_TOOLTIP_MEMBER}
              onApply={review.onAppliesTo}
            />
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Mode</span>
          <SkillModeSelect
            look="boxed"
            value={review.mode}
            options={skillModeOptions(skillSourceOf(skill))}
            disabled={writing}
            memberReadOnly={!reviewer}
            pending={false}
            paused={null}
            ariaLabel="Mode"
            onChange={review.onMode}
          />
        </span>
      </div>
    </div>
  );
}

/** What the reviewer can do, under why the last try of it failed. */
function DecisionFooter(props: {
  readonly failure: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogFooter
      ref={keepNoticesAbove}
      className="flex-row flex-wrap items-center justify-end gap-2"
    >
      {props.failure === null ? null : (
        <p
          role="alert"
          className="basis-full text-ui-xs wrap-anywhere text-destructive"
        >
          {props.failure}
        </p>
      )}
      {props.children}
    </DialogFooter>
  );
}

/** The environment the skill belongs to, whose list has it. */
function environmentOf(review: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
}): { readonly environmentId: string; readonly name: string } {
  return {
    environmentId: review.skill.owner.environmentId ?? review.environmentId,
    name: review.environmentName,
  };
}

function MemberFooter(props: { readonly environmentName: string }): ReactNode {
  return (
    <DialogFooter
      ref={keepNoticesAbove}
      showCloseButton
      className="flex-row items-center"
    >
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
  readonly gives: ReviewerChoice;
  readonly onDecided: (said: string) => void;
  readonly onUndecided: () => void;
}): ReactNode {
  const movesOn = useContext(MovesOn);
  const opening = useContext(LatestOpening);
  const { choose, pending, failure } = useReviewDecision({ ...props, opening });
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const unavailable = !props.shown || writing;
  const { replacedBy } = props;
  const approve = props.change.gone ? "Delete it" : "Approve";
  const approveLabel = replacedBy === null ? approve : "Take theirs";
  const asked = [{ skill: props.skill, changes: [props.change] }] as const;
  const singleReviewPrompt = reviewSelectedWaitingPrompt(
    props.environmentName,
    asked,
  );
  const attached = skillsToReview(environmentOf(props), asked);

  return (
    <DecisionFooter failure={failure}>
      {replacedBy !== null ? null : (
        <AgentReviewAction
          label="Review with an agent"
          request={singleReviewPrompt}
          attached={attached}
          variant="muted"
          quiet
          disabled={writing}
          availableTooltip={null}
        />
      )}
      <Button
        type="button"
        variant="outline"
        disabled={unavailable}
        {...offWhile(movesOn)}
        className={OFF_LOOK}
        onClick={() => {
          if (!movesOn) choose({ choice: "decline" });
        }}
      >
        {pending === "decline" ? <MutedAgentSpinner /> : null}
        {replacedBy !== null ? "Keep yours" : "Decline"}
      </Button>
      {replacedBy !== null ? (
        <AgentReviewAction
          label="Merge with an agent"
          request={mergeRequest(props.change.name, replacedBy)}
          attached={attached}
          variant="outline"
          quiet={false}
          disabled={unavailable}
          availableTooltip="Opens a new chat with the request written."
        />
      ) : null}
      <Button
        type="button"
        disabled={unavailable}
        {...offWhile(movesOn)}
        className={OFF_LOOK}
        onClick={() => {
          if (!movesOn)
            choose({ choice: "accept", change: props.change, ...props.gives });
        }}
      >
        {pending === "accept" ? <MutedAgentSpinner /> : null}
        {approveLabel}
      </Button>
    </DecisionFooter>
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
  /** The skill as a card over the request, which says whose it is. */
  readonly attached: SkillReview;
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
    if (agentReview.launch(props.request, props.attached)) leave();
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
