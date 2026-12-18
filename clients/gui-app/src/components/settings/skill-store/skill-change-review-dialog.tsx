import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, XIcon } from "lucide-react";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  SKILL_ENTRY_FILE,
  parseSkillMarkdown,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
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
  skillName,
  type ListedSkill,
  type SkillPlace,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WAITING_FOR_AN_ADMIN,
  authorName,
} from "@/lib/skill-store/skill-store-words";
import { InfoTip } from "./info-tip";
import {
  ACCEPTING_RESTORES,
  APPLIES_TO,
  FROZEN,
  LOCK_TOOLTIP_ADMIN,
  LOCK_TOOLTIP_MEMBER,
  ONCE_ACCEPTED,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  SELF_EVOLVING,
  acceptingFollowsNotice,
  alreadyInUseLine,
  alreadyRemovedLine,
  changeFrom,
  otherChangesLine,
  whyLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { changedSkillFiles } from "./skill-files";
import { SkillPlaceChip } from "./skill-place-chip";
import {
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";
import type { OpenOverList, ReviewSteps } from "./skill-open-selection";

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
            {/* A long title takes this line. The byline wraps under it whole,
                so the age is not the part that gets cut. */}
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {props.change.by.traycer
                ? "Update from Traycer"
                : changeFrom(
                    authorName(props.change.by),
                    isNewSkill(props.skill),
                  )}{" "}
              · {age}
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

/** A change against the skill's shared copy: Now on the left, Proposed on the right. */
function ChangeReview(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [traycerChanges, setTraycerChanges] = useState(false);
  const beforeVersion = traycerChanges
    ? (props.skill.builtIn?.settled ?? null)
    : props.skill.shared;
  const versions = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion,
    afterVersion: props.change.version,
    keepPlaces: props.change.by.traycer,
    builtInCopy: props.skill.builtIn !== null,
  });
  const pair = `${beforeVersion ?? ""}:${props.change.version}:${String(traycerChanges)}`;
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
  // An uncustomized Frozen built-in has no local edits, so Traycer's update is
  // a simple two-choice review (Decline / Accept) without TraycerCompare or
  // Merge with an agent.
  const customizedSourceUpdate =
    props.change.by.traycer && props.skill.inUse !== null;
  const headings = reviewDiffHeadings(
    props.change.by.traycer,
    customizedSourceUpdate,
    traycerChanges,
  );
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
        {customizedSourceUpdate && props.skill.builtIn !== null ? (
          <TraycerCompare
            traycerChanges={traycerChanges}
            onChange={(next) => {
              setDrawnPair(null);
              setTraycerChanges(next);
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
          frozen={null}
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

function reviewDiffHeadings(
  byTraycer: boolean,
  customizedSourceUpdate: boolean,
  traycerChanges: boolean,
): { readonly before: string; readonly after: string } {
  if (!byTraycer) return REVIEW_DIFF_HEADINGS;
  if (!customizedSourceUpdate) return { before: "Now", after: "Traycer's" };
  return traycerChanges
    ? { before: "Before", after: "Now" }
    : { before: "Yours", after: "Traycer's" };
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
    !change.by.traycer &&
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
  const traycerWaiting =
    !props.change.by.traycer &&
    props.skill.waiting.some((change) => change.by.traycer);
  const inUseWhereMade =
    props.skill.mode === "self_evolving" &&
    !props.change.by.traycer &&
    props.compared !== null &&
    !movesOnly(props.compared);
  const movesFollowsToFrozen = changeMovesFollowsToFrozen(
    props.skill,
    props.change,
    props.restoresUntouched,
  );
  return (
    <>
      {props.change.by.traycer ? null : (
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
      {traycerWaiting ? (
        <p className="text-muted-foreground">
          Traycer's update is also waiting on this skill. Either choice drops
          it.
        </p>
      ) : null}
      {/* What a choice does, before the person makes it. Only the reviewer
          has a choice. Traycer's update waits even on a skill that is not
          frozen: it is only filed, and in use nowhere until accepted. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          change={props.change}
          otherCount={props.skill.waiting.length - 1 - (traycerWaiting ? 1 : 0)}
          inUseWhereMade={inUseWhereMade}
          restores={props.compared?.restores === true}
          movesFollowsToFrozen={movesFollowsToFrozen}
          personal={props.skill.owner.kind === "user"}
        />
      ) : null}
    </>
  );
}

/** Traycer's update against this environment's copy, or against the Traycer version that copy last settled. */
function TraycerCompare(props: {
  readonly traycerChanges: boolean;
  readonly onChange: (traycerChanges: boolean) => void;
}): ReactNode {
  return (
    <div role="group" aria-label="Compare" className="flex gap-2 pb-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={!props.traycerChanges}
        onClick={() => {
          if (props.traycerChanges) props.onChange(false);
        }}
      >
        Against yours
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={props.traycerChanges}
        onClick={() => {
          if (!props.traycerChanges) props.onChange(true);
        }}
      >
        Traycer's changes
      </Button>
    </div>
  );
}

/**
 * A new skill is read, not compared: what it says, where it would apply, and
 * the lock it keeps once accepted, Frozen unless the reviewer chooses
 * otherwise. Nobody accepts a skill they have not been shown, so Accept and
 * Decline wait for its files and its `SKILL.md`.
 */
function NewSkillReview(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onDecided: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const [frozen, setFrozen] = useState(true);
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
              frozen={frozen}
              onFrozenChange={setFrozen}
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
          frozen={frozen}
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
  readonly frozen: boolean;
  readonly onFrozenChange: (frozen: boolean) => void;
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
          <SettingsSegmentedControl
            value={props.frozen ? "frozen" : "self-evolving"}
            options={[
              { value: "self-evolving", label: SELF_EVOLVING },
              { value: "frozen", label: FROZEN },
            ]}
            onChange={(next) => props.onFrozenChange(next === "frozen")}
            ariaLabel={ONCE_ACCEPTED}
            disabled={!props.skill.reviewer}
          />
          <InfoTip
            label={
              props.skill.reviewer ? LOCK_TOOLTIP_ADMIN : LOCK_TOOLTIP_MEMBER
            }
            mark="info"
            side="bottom"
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
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The change is on screen: compared and drawn, or for a new skill, read. */
  readonly shown: boolean;
  /** Extra readiness required before Accept (Decline remains available once shown). */
  readonly acceptReady: boolean;
  /** The lock Accept leaves the skill with; null keeps the one it has. */
  readonly frozen: boolean | null;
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
  const threeWaySourceUpdate =
    props.change.by.traycer && props.skill.inUse !== null;
  return (
    <DialogFooter className="flex-row justify-end">
      <TooltipWrapper
        label={threeWaySourceUpdate ? "Keeps yours." : null}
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
          {threeWaySourceUpdate ? "Keep yours" : "Decline"}
        </Button>
      </TooltipWrapper>
      {threeWaySourceUpdate ? (
        <MergeWithAgent
          request={mergeRequest(props.skill, props.change)}
          disabled={unavailable}
          onClose={props.onClose}
        />
      ) : null}
      <TooltipWrapper
        label={threeWaySourceUpdate ? "Replaces yours with Traycer's." : null}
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
              frozen: props.frozen,
            })
          }
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {threeWaySourceUpdate ? "Take Traycer's" : "Accept"}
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
  return skill.followsBuiltIn === null
    ? `Traycer updated ${name}, which we changed. Merge Traycer's update into ours and show me the result before you save it.`
    : `Traycer updated ${skill.followsBuiltIn}, which ${name} was made from. Merge Traycer's update into ${name} and show me the result before you save it.`;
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
