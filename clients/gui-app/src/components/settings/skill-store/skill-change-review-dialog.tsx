import { useCallback, useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { isMobileApp } from "@/lib/mobile-app";
import { activateTabIntent, draftTabIntent } from "@/lib/tab-navigation";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { isSurfacePinDeposed } from "@/stores/host/surface-host-selection-store";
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
  type VersionChange,
} from "./skill-version-change";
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
  const compared = useComparedChange(
    props.environmentId,
    props.skill.skillId,
    beforeVersion,
    props.change.version,
  );
  // Readiness belongs to the shared and proposed versions that were drawn.
  const pair = `${String(traycerChanges)}:${beforeVersion ?? ""}:${props.change.version}`;
  const [drawnPair, setDrawnPair] = useState<string | null>(null);
  const failedRead = compared.kind === "failed";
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
  const shown = drawnPair === pair && compared.kind === "read";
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
          {props.change.by.traycer ? null : (
            <p className="max-h-[20dvh] overflow-y-auto wrap-anywhere whitespace-pre-wrap">
              {props.change.reason}
            </p>
          )}
          <TraycerAlsoWaiting skill={props.skill} change={props.change} />
          {/* What a choice does, before the person makes it. Only the
              reviewer has a choice. */}
          {props.skill.reviewer ? (
            <DecisionNotes
              skill={props.skill}
              change={props.change}
              compared={compared.kind === "read" ? compared.change : null}
            />
          ) : null}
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
            compared={compared}
            headings={reviewHeadings(props.change.by.traycer, traycerChanges)}
            readFailed={READ_CHANGE_FAILED}
            action={null}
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

function reviewHeadings(
  traycer: boolean,
  traycerChanges: boolean,
): typeof REVIEW_DIFF_HEADINGS {
  if (!traycer) return REVIEW_DIFF_HEADINGS;
  return traycerChanges
    ? { before: "Before", after: "Now" }
    : { before: "Yours", after: "Traycer's" };
}

function TraycerAlsoWaiting(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}): ReactNode {
  if (
    props.change.by.traycer ||
    !props.skill.waiting.some((change) => change.by.traycer)
  )
    return null;
  return (
    <p className="text-muted-foreground">
      Traycer's update is also waiting on this skill. Either choice drops it.
    </p>
  );
}

/**
 * A decision settles every change waiting on the skill. After the comparison
 * loads, explain a removal, a restoration or an edit already in use. A
 * move-only change is described by its comparison.
 */
function DecisionNotes(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  /** What the change does against the shared copy; null until both are read. */
  readonly compared: VersionChange | null;
}): ReactNode {
  const traycerWaiting =
    !props.change.by.traycer &&
    props.skill.waiting.some((change) => change.by.traycer);
  const otherCount = props.skill.waiting.length - 1 - (traycerWaiting ? 1 : 0);
  const { compared } = props;
  return (
    <>
      {props.skill.frozen ||
      props.change.by.traycer ||
      compared === null ||
      movesOnly(compared) ? null : (
        <p className="text-muted-foreground">
          {props.change.gone
            ? alreadyRemovedLine(props.change.environment)
            : alreadyInUseLine(props.change.environment)}
        </p>
      )}
      {otherCount === 0 ? null : (
        <p className="text-muted-foreground">{otherChangesLine(otherCount)}</p>
      )}
      {compared !== null && compared.restores ? (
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
      <ChoiceHint label={props.change.by.traycer ? "Keeps yours." : null}>
        <Button
          type="button"
          variant="outline"
          disabled={!props.shown || writing}
          onClick={() => choose({ choice: "decline" })}
        >
          {pending === "decline" ? <MutedAgentSpinner /> : null}
          {props.change.by.traycer ? "Keep yours" : "Decline"}
        </Button>
      </ChoiceHint>
      {props.change.by.traycer ? (
        <MergeWithAgent
          name={skillName(props.skill)}
          disabled={!props.shown || writing}
          onClose={props.onClose}
        />
      ) : null}
      <ChoiceHint
        label={
          props.change.by.traycer ? "Replaces yours with Traycer's." : null
        }
      >
        <Button
          type="button"
          disabled={!props.shown || writing}
          onClick={() => choose({ choice: "accept", change: props.change })}
        >
          {pending === "accept" ? <MutedAgentSpinner /> : null}
          {props.change.by.traycer ? "Take Traycer's" : "Accept"}
        </Button>
      </ChoiceHint>
    </DialogFooter>
  );
}

function ChoiceHint(props: {
  readonly label: string | null;
  readonly children: ReactNode;
}): ReactNode {
  if (props.label === null) return props.children;
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align="center"
    >
      {props.children}
    </TooltipWrapper>
  );
}

function MergeWithAgent(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const { name, onClose } = props;
  const scope = usePersonalHostScope();
  const navigate = useNavigate();
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const computers = scope.hosts.filter(
    (entry) => entry.kind === "personal" && entry.connectable,
  );
  const reachable = computers.filter((entry) =>
    canDraftOn(entry.hostId, authorityAttached, leases),
  );
  const host = reachable.find((entry) => entry.isActive) ?? reachable.at(0);
  const start = useCallback((): void => {
    if (host === undefined) return;
    const authority = useSelectionAuthorityStore.getState();
    if (!canDraftOn(host.hostId, authority.attached, authority.leases)) return;
    const draftId = allocateLandingDraftId();
    const drafts = useLandingDraftStore.getState();
    try {
      drafts.installLandingDraft({
        id: draftId,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `Traycer updated ${name}, which we changed. Merge Traycer's update into ours and show me the result before you save it.`,
                },
              ],
            },
          ],
        },
        selection: null,
        lastTouchedAt: Date.now(),
        settings: useComposerRunSettingsStore
          .getState()
          .getGlobalRunSettings(host.hostId),
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: host.hostId,
        durability: "in-memory",
      });
    } catch {
      // The in-memory draft remains available if storage refuses it.
    }
    drafts.restoreDraftWorkspaceForHost(draftId, host.hostId);
    onClose();
    activateTabIntent(navigate, draftTabIntent(draftId), undefined);
  }, [host, navigate, name, onClose]);
  if (host === undefined || isMobileApp()) return null;
  return (
    <TooltipWrapper
      label="Opens a new chat with the request written."
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Button
        type="button"
        variant="outline"
        disabled={props.disabled}
        onClick={start}
      >
        Merge with an agent
      </Button>
    </TooltipWrapper>
  );
}

function canDraftOn(
  hostId: string,
  attached: boolean,
  leases: readonly HostLeaseSnapshot[],
): boolean {
  return (
    attached &&
    leases.some((lease) => lease.hostId === hostId) &&
    !isSurfacePinDeposed(hostId, { authorityAttached: attached, leases })
  );
}
