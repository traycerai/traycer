import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, Sparkles, XIcon } from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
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
import {
  isNewSkill,
  skillDisplaySourceOf,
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
  NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW,
  WAITING_FOR_AN_ADMIN,
  authorName,
  ownerEnvironmentName,
  possessive,
  reviewSelectedWaitingPrompt,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { AuthorChatMark } from "./author-chat-mark";
import {
  ACCEPTING_RESTORES,
  APPLIES_TO,
  CUSTOMIZED_MARK,
  ONCE_ACCEPTED,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  acceptingStopsFollowingNotice,
  alreadyInUseLine,
  alreadyRemovedLine,
  changeFrom,
  customizedTooltipFor,
  sourceMark,
  whyLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { changedSkillFiles } from "./skill-files";
import {
  isCustomizedSourcedSkill,
  orderedWaitingChanges,
} from "./skill-list-model";
import { SkillModeSelect } from "./skill-mode-select";
import { SkillPlaceChip } from "./skill-place-chip";
import {
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";
import type { OpenOverList, ReviewSteps } from "./skill-open-selection";
import { unavailableAria } from "./unavailable-aria";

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
}): ReactNode {
  const content = useRef<HTMLDivElement>(null);
  const skillKey = props.skill.skillId;
  const focusedSkill = useRef(skillKey);
  useLayoutEffect(() => {
    if (focusedSkill.current === skillKey) return;
    focusedSkill.current = skillKey;
    // A decision takes its button away with the skill it decided, and the
    // Settings dialog behind this one would catch the focus. A step keeps it
    // on its arrow.
    if (!content.current?.contains(document.activeElement))
      content.current?.focus();
  }, [skillKey]);

  const ordered = orderedWaitingChanges(props.skill.waiting);
  const waitingChanges: readonly [WaitingChange, ...WaitingChange[]] =
    ordered.length === 0 ? [props.change] : [ordered[0], ...ordered.slice(1)];
  const competing = waitingChanges.length > 1;
  const environmentName = ownerEnvironmentName(props.skill.owner);
  // Afresh once the shared version moves: a waiting request can be given its
  // source's new text under the id it has.
  const overShared = `${skillKey}:${props.skill.shared}`;
  const changeKey = `${overShared}:${props.change.version}`;
  const body = {
    environmentId: props.environmentId,
    environmentName,
    skill: props.skill,
    change: props.change,
    onDecided: props.onDecided,
    onClose: props.onClose,
  };

  let reviewBody: ReactNode;
  if (competing) {
    reviewBody = (
      <CompetingReview
        key={overShared}
        environmentId={props.environmentId}
        environmentName={environmentName}
        skill={props.skill}
        changes={waitingChanges}
        initialVersion={props.change.version}
        newSkillsMode={props.newSkillsMode}
        onDecided={props.onDecided}
        onClose={props.onClose}
      />
    );
  } else if (isNewSkill(props.skill)) {
    reviewBody = (
      <NewSkillReview
        key={changeKey}
        newSkillsMode={props.newSkillsMode}
        {...body}
      />
    );
  } else {
    reviewBody = <ChangeReview key={changeKey} {...body} />;
  }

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
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        <ReviewDialogHeader
          environmentId={props.environmentId}
          skill={props.skill}
          change={props.change}
          waitingCount={waitingChanges.length}
          steps={props.steps}
          onStep={props.onStep}
        />
        {/* Each skill or change is read and drawn afresh. The header stays, so
            a step leaves focus on the stepper. */}
        {reviewBody}
      </DialogContent>
    </Dialog>
  );
}

function ReviewDialogHeader(props: {
  readonly environmentId: string;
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
  const displaySource = skillDisplaySourceOf(props.skill);
  const customized = isCustomizedSourcedSkill(props.skill);
  const singleSource = competing ? null : sourceUpdateName(props.change);
  const showSourceChips = competing || (singleSource !== null && customized);
  let headerLead: string;
  if (competing) {
    headerLead = `${String(props.waitingCount)} changes waiting`;
  } else if (singleSource !== null) {
    headerLead = `Update from ${singleSource}`;
  } else {
    headerLead = changeFrom(
      authorName(props.change.by),
      isNewSkill(props.skill),
    );
  }
  return (
    /* One fixed-height line across every step: long bot names in the byline
       or reach chip truncate cleanly rather than wrapping and shifting the
       diff body below while stepping. */
    <div className="flex h-12 min-w-0 shrink-0 flex-nowrap items-center gap-x-2.5 ps-4 pe-3">
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-x-2 overflow-hidden">
        <DialogTitle className="max-w-[45%] min-w-0 shrink-0 truncate">
          {skillName(props.skill)}
        </DialogTitle>
        {displaySource !== null &&
        (props.skill.source !== null || showSourceChips) ? (
          <TooltipWrapper
            label={sourceMark(displaySource).tooltip}
            side="bottom"
            sideOffset={undefined}
            align="center"
          >
            <Badge variant="muted" className="shrink-0">
              {sourceMark(displaySource).label}
            </Badge>
          </TooltipWrapper>
        ) : null}
        {showSourceChips && customized ? (
          <TooltipWrapper
            label={customizedTooltipFor(displaySource, props.skill.mode)}
            side="bottom"
            sideOffset={undefined}
            align="center"
          >
            <Badge variant="muted" className="shrink-0">
              {CUSTOMIZED_MARK.label}
            </Badge>
          </TooltipWrapper>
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
            <RequestReach
              environmentId={props.environmentId}
              skill={props.skill}
              change={props.change}
            />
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
      <div className="shrink-0 px-4">
        <TabsList
          variant="line"
          size="wrap"
          aria-label="Waiting proposals"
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
      <p className="shrink-0 px-4 py-2 text-ui-xs text-muted-foreground">
        {props.changes.length === 2
          ? "Accepting one drops the other."
          : "Accepting one drops the others."}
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
  return (
    <span className="inline-flex items-center gap-1">
      <AuthorChatMark author={props.change.by} />
      <span className="max-w-60 truncate">{authorName(props.change.by)}</span>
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
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const versions = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.skill.shared,
    afterVersion: props.change.version,
    keepPlaces: sourceUpdateName(props.change) !== null,
    builtInCopy: props.skill.builtIn !== null,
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
      <TabsContent
        value={activeVersion}
        className="flex min-h-0 flex-1 flex-col px-4 pb-4"
      >
        <div className="flex shrink-0 flex-col gap-1 pb-3 empty:hidden">
          <ChangeSummary
            skill={props.skill}
            change={props.change}
            compared={versions.kind === "read" ? versions.change : null}
            restoresUntouched={classification.removes}
            classificationFailed={classificationFailed}
            onRetryClassification={classification.retry}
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
          onDrawn={() => setDrawnPair(pair)}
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
        acceptReady={acceptReady}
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
        <div className="flex max-h-[40%] shrink-0 flex-col gap-1 overflow-y-auto px-4 pb-3">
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
                  {APPLIES_TO}
                </span>
                <SkillPlaceChip
                  places={[places[0], ...places.slice(1)]}
                  owner={props.skill.owner}
                />
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{ONCE_ACCEPTED}</span>
              <SkillModeSelect
                value={mode}
                source={skillSourceOf(props.skill)}
                personal={props.skill.owner.kind === "user"}
                disabled={props.writing}
                memberReadOnly={!props.skill.reviewer}
                pending={false}
                ariaLabel={ONCE_ACCEPTED}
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
        acceptReady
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
  readonly acceptReady: boolean;
  readonly mode: SkillMode | null;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const settleSkill: ListedSkill = {
    ...props.skill,
    waiting: [props.reviewedChanges[0], ...props.reviewedChanges.slice(1)],
  };
  const settle = useSkillSettle(props.environmentId, settleSkill);
  if (!props.skill.reviewer) return <MemberFooter />;
  const unavailable = !props.shown || props.writing;
  const acceptUnavailable = unavailable || !props.acceptReady;
  const pending = settle.isPending ? settle.variables.choice : null;
  const choose = (settlement: SkillSettlement): void => {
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
  const acceptLabel = `Accept ${possessive(authorName(props.change.by))}`;
  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={unavailable}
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
        onClose={props.onClose}
      />
      <Button
        type="button"
        disabled={acceptUnavailable}
        className="max-w-full min-w-0"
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
  customizedSourceUpdate: boolean,
  traycerChanges: boolean,
): { readonly before: string; readonly after: string } {
  if (source === null) return REVIEW_DIFF_HEADINGS;
  const after = source === "Traycer" ? "Traycer's" : source;
  if (!customizedSourceUpdate) return { before: "Now", after };
  if (traycerChanges) return { before: "Before", after: "Now" };
  return { before: "Yours", after };
}

function changeReviewCompareContext(
  skill: ListedSkill,
  change: WaitingChange,
  sourceChanges: boolean,
): {
  readonly source: string | null;
  readonly customizedSourceUpdate: boolean;
  readonly toggleSource: string | null;
  readonly effectiveSourceChanges: boolean;
  readonly beforeVersion: string | null;
  readonly headings: { readonly before: string; readonly after: string };
} {
  const source = sourceUpdateName(change);
  const customizedSourceUpdate =
    source !== null && isCustomizedSourcedSkill(skill);
  const settledMarker = skill.builtIn?.settled ?? skill.source?.settled ?? null;
  const toggleSource =
    customizedSourceUpdate && settledMarker !== null ? source : null;
  const effectiveSourceChanges = toggleSource !== null && sourceChanges;
  const beforeVersion = effectiveSourceChanges ? settledMarker : skill.shared;
  const headings = changeReviewHeadings(
    source,
    customizedSourceUpdate,
    effectiveSourceChanges,
  );
  return {
    source,
    customizedSourceUpdate,
    toggleSource,
    effectiveSourceChanges,
    beforeVersion,
    headings,
  };
}

/** A change against the skill's shared copy: Now on the left, Proposed on the right. */
function ChangeReview(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [sourceChanges, setSourceChanges] = useState(false);
  const {
    source,
    customizedSourceUpdate,
    toggleSource,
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
    builtInCopy: props.skill.builtIn !== null,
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
        {toggleSource !== null ? (
          <SourceCompare
            source={toggleSource}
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
          onDrawn={() => setDrawnPair(pair)}
        />
      </div>
      {props.skill.reviewer ? (
        <ReviewerFooter
          environmentId={props.environmentId}
          environmentName={props.environmentName}
          skill={props.skill}
          change={props.change}
          customizedSourceUpdate={customizedSourceUpdate}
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

function needsBuiltInClassification(
  skill: ListedSkill,
  change: WaitingChange,
): boolean {
  return skill.builtIn !== null && isTextProposalOverSource(skill, change);
}

function reviewClassificationReady(
  skill: ListedSkill,
  change: WaitingChange,
  restoresUntouched: boolean | null,
): boolean {
  if (!needsBuiltInClassification(skill, change)) return true;
  return restoresUntouched !== null;
}

function isTextProposalOverSource(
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

function acceptingStopsFollowing(
  skill: ListedSkill,
  change: WaitingChange,
  restoresUntouched: boolean | null,
): boolean {
  if (!isTextProposalOverSource(skill, change)) return false;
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
  const isSource = sourceUpdateName(props.change) !== null;
  const inUseWhereMade =
    props.skill.mode === "self_evolving" &&
    !isSource &&
    props.compared !== null &&
    !movesOnly(props.compared);
  const stopsFollowing = acceptingStopsFollowing(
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
      {/* What a choice does, before the person makes it. Only the reviewer
          has a choice. Source updates wait even on a self-evolving skill: they
          are only filed, and in use nowhere until accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          inUseWhereMade={inUseWhereMade}
          restores={props.compared?.restores === true}
          stopsFollowing={stopsFollowing}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
    </>
  );
}

/** Upstream update against this copy, or against the upstream version last settled. */
function SourceCompare(props: {
  readonly source: string;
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
        {props.source === "Traycer" ? "Traycer's changes" : "Their changes"}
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
          environmentName={props.environmentName}
          skill={props.skill}
          change={props.change}
          customizedSourceUpdate={false}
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
 * off. Ordinary single-change reviews get a quiet left-aligned "Review with an
 * agent" button; customized source updates get `Keep yours`, `Merge with an
 * agent`, and `Take Traycer's` / `Take theirs`.
 */
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** True for a source update on a customized sourced skill. */
  readonly customizedSourceUpdate: boolean;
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
  const source = sourceUpdateName(props.change);
  const takeLabel = source === "Traycer" ? "Take Traycer's" : "Take theirs";
  const singleReviewPrompt = reviewSelectedWaitingPrompt(
    props.environmentName,
    [{ skill: props.skill, changes: [props.change] }],
  );

  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2">
      {props.customizedSourceUpdate ? null : (
        <AgentReviewAction
          label="Review with an agent"
          request={singleReviewPrompt}
          variant="muted"
          quiet
          disabled={writing}
          availableTooltip={null}
          onClose={props.onClose}
        />
      )}
      <TooltipWrapper
        label={props.customizedSourceUpdate ? "Keeps yours." : null}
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
          {props.customizedSourceUpdate ? "Keep yours" : "Decline"}
        </Button>
      </TooltipWrapper>
      {props.customizedSourceUpdate ? (
        <AgentReviewAction
          label="Merge with an agent"
          request={mergeRequest(props.skill, props.change)}
          variant="outline"
          quiet={false}
          disabled={unavailable}
          availableTooltip="Opens a new chat with the request written."
          onClose={props.onClose}
        />
      ) : null}
      <TooltipWrapper
        label={
          props.customizedSourceUpdate
            ? `Replaces yours with ${possessive(source ?? "Traycer")}.`
            : null
        }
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
              mode: props.mode,
            })
          }
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {props.customizedSourceUpdate ? takeLabel : "Accept"}
        </Button>
      </TooltipWrapper>
    </DialogFooter>
  );
}

/**
 * The request "Merge with an agent" writes into a new chat for Traycer's
 * update to `skill`: the built-in itself as its owner changed it, or a copy
 * made from it under another name. Uses `change.name` (the shared version's
 * name that Traycer's update is filed over), because the Personal computer and
 * the reviewable list name the skill by its shared version even when this
 * environment holds an unapproved local rename.
 */
function mergeRequest(skill: ListedSkill, change: WaitingChange): string {
  const name = change.name;
  const publisher = sourceUpdateName(change) ?? "Traycer";
  if (publisher === "Traycer" && skill.followsBuiltIn !== null) {
    return `Traycer updated ${skill.followsBuiltIn}, which ${name} was made from. Merge Traycer's update into ${name} and show me the result before you save it.`;
  }
  return `${publisher} updated ${name}, which we changed. Merge ${possessive(publisher)} update into ours and show me the result before you save it.`;
}

function AgentReviewAction(props: {
  readonly label: string;
  readonly request: string;
  readonly variant: "outline" | "muted";
  readonly quiet: boolean;
  readonly disabled: boolean;
  readonly availableTooltip: string | null;
  readonly onClose: () => void;
}): ReactNode {
  const agentReview = useSkillAgentReview();
  if (agentReview.hidden) return null;
  const noComputerReason =
    !props.disabled && !agentReview.available
      ? NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW
      : null;
  const tooltip =
    noComputerReason ??
    (!props.disabled && agentReview.available ? props.availableTooltip : null);
  const start = (): void => {
    if (props.disabled || !agentReview.available) return;
    if (agentReview.launch(props.request)) props.onClose();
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
        {...unavailableAria(noComputerReason)}
        className={
          props.quiet
            ? "me-auto aria-disabled:cursor-default aria-disabled:opacity-50"
            : "aria-disabled:cursor-default aria-disabled:opacity-50"
        }
        onClick={start}
      >
        {props.quiet ? <Sparkles className="size-3.5" aria-hidden /> : null}
        {props.label}
      </Button>
    </TooltipWrapper>
  );
}
