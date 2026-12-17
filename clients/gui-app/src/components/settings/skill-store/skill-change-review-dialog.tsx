import { useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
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
  useSkillSettle,
  useSkillWriteOnItsWay,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillName,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WAITING_FOR_AN_ADMIN,
  authorName,
} from "@/lib/skill-store/skill-store-words";
import {
  ACCEPTING_RESTORES,
  READ_CHANGE_FAILED,
  REVIEW_DIFF_HEADINGS,
  alreadyInUseLine,
  alreadyRemovedLine,
  changeFrom,
  otherChangesLine,
} from "./skill-dialog-words";
import {
  movesOnly,
  useComparedChange,
  type ComparedChange,
  type VersionChange,
} from "./skill-version-change";
import { changedSkillFiles } from "./skill-files";
import { SkillPlaceChip } from "./skill-place-chip";
import { SkillVersionComparison } from "./skill-version-comparison";

/**
 * One waiting change against the skill's shared copy: Now on the left,
 * Proposed on the right. Its reviewer ends it with Decline or Accept; anyone
 * else sees the same change and can only close it. Close leaves it waiting.
 */
export function SkillChangeReviewDialog(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onClose: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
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
  const shown = drawnPair === pair && versions.kind === "read";
  let headings = REVIEW_DIFF_HEADINGS;
  if (props.change.by.traycer) {
    headings = traycerChanges
      ? { before: "Before", after: "Now" }
      : { before: "Yours", after: "Traycer's" };
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {/* As tall as the change, up to most of the window; never so short
          that it jumps while the change is read and drawn. */}
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] min-h-[min(40dvh,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
      >
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle className="max-w-full min-w-0 truncate">
              {skillName(props.skill)}
            </DialogTitle>
            {/* A long title takes this line. The byline wraps under it whole,
                so the age is not the part that gets cut. */}
            <span className="max-w-full text-muted-foreground wrap-anywhere">
              {props.change.by.traycer
                ? "Update from Traycer"
                : changeFrom(authorName(props.change.by))}{" "}
              · {age}
            </span>
            {/* Where the request would apply, in its chip's words, so a change
                for one bot reads apart from one for every agent. */}
            <RequestReach
              environmentId={props.environmentId}
              skill={props.skill}
              change={props.change}
            />
          </div>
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
        <div className="flex shrink-0 flex-col gap-1 px-4 pb-3">
          <ChangeSummary
            skill={props.skill}
            change={props.change}
            versions={versions}
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          {props.change.by.traycer && props.skill.builtIn !== null ? (
            <div role="group" aria-label="Compare" className="flex gap-2 pb-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={!traycerChanges}
                onClick={() => {
                  if (traycerChanges) {
                    setDrawnPair(null);
                    setTraycerChanges(false);
                  }
                }}
              >
                Against yours
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={traycerChanges}
                onClick={() => {
                  if (!traycerChanges) {
                    setDrawnPair(null);
                    setTraycerChanges(true);
                  }
                }}
              >
                Traycer's changes
              </Button>
            </div>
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
            onClose={props.onClose}
          />
        ) : (
          <DialogFooter showCloseButton className="flex-row items-center">
            <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">
              {WAITING_FOR_AN_ADMIN}
            </span>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RequestReach(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  const removes = useRemovesCopyInUse(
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
 * Traycer's own or nothing. Null while the versions to tell it by are read.
 */
function useRemovesCopyInUse(
  environmentId: string,
  skill: ListedSkill,
  change: WaitingChange,
): boolean | null {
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
  if (change.gone) return true;
  if (!comparesWithTraycers || traycers.isError || proposed.isError)
    return false;
  if (traycers.data === undefined || proposed.data === undefined) return null;
  return changedSkillFiles(traycers.data, proposed.data).length === 0;
}

function ChangeSummary(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly versions: ComparedChange;
}): ReactNode {
  const traycerWaiting =
    !props.change.by.traycer &&
    props.skill.waiting.some((change) => change.by.traycer);
  const otherCount = props.skill.waiting.length - 1 - (traycerWaiting ? 1 : 0);
  return (
    <>
      {props.change.by.traycer ? null : (
        <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {props.change.reason}
        </p>
      )}
      {traycerWaiting ? (
        <p className="text-muted-foreground">
          Traycer's update is also waiting on this skill. Either choice drops
          it.
        </p>
      ) : null}
      {/* What a choice does, before the person makes it. Only the
              reviewer has a choice. */}
      {props.skill.reviewer ? (
        <DecisionNotes
          skill={props.skill}
          change={props.change}
          otherCount={otherCount}
          compared={
            props.versions.kind === "read" ? props.versions.change : null
          }
        />
      ) : null}
    </>
  );
}

/**
 * A decision settles every change waiting on the skill, not only this one.
 * Accepting a live proposal of a skill that was removed brings it back.
 */
function DecisionNotes(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly otherCount: number;
  readonly compared: VersionChange | null;
}): ReactNode {
  return (
    <>
      {/* Traycer's update waits even on a skill that is not frozen: it is only
          filed, and in use nowhere until accepted. */}
      {!props.skill.frozen &&
      !props.change.by.traycer &&
      props.compared !== null &&
      !movesOnly(props.compared) ? (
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
      {props.compared?.restores ? (
        <p className="text-muted-foreground">{ACCEPTING_RESTORES}</p>
      ) : null}
    </>
  );
}

/**
 * Decline and Accept, once the change is on screen: nobody settles a change
 * they have not been shown, so a comparison that cannot be drawn leaves both
 * off. Either choice closes the review, and so does one that came too late;
 * while any write on the skill is on its way, neither can be pressed.
 */
function ReviewerFooter(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** The comparison has been drawn, and its versions are still the ones read. */
  readonly shown: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const settle = useSkillSettle(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const choose = (settlement: SkillSettlement): void => {
    settle.mutate(settlement, { onSuccess: props.onClose });
  };
  const pending = settle.isPending ? settle.variables.choice : null;
  return (
    <DialogFooter className="flex-row justify-end">
      <TooltipWrapper
        label={props.change.by.traycer ? "Keeps yours." : null}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          variant="outline"
          disabled={!props.shown || writing}
          onClick={() => choose({ choice: "decline" })}
        >
          {pending === "decline" ? <MutedAgentSpinner /> : null}
          {props.change.by.traycer ? "Keep yours" : "Decline"}
        </Button>
      </TooltipWrapper>
      {props.change.by.traycer ? (
        <MergeWithAgent
          request={mergeRequest(props.skill, props.change)}
          disabled={!props.shown || writing}
          onClose={props.onClose}
        />
      ) : null}
      <TooltipWrapper
        label={
          props.change.by.traycer ? "Replaces yours with Traycer's." : null
        }
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <Button
          type="button"
          disabled={!props.shown || writing}
          onClick={() => choose({ choice: "accept", change: props.change })}
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {props.change.by.traycer ? "Take Traycer's" : "Accept"}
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
