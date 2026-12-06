import { useQueryClient } from "@tanstack/react-query";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { useCallback, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReviewChoiceOutcome } from "@traycer-clients/shared/environment/environment-review";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { ConfigurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  stillLocalFromPlanes,
  type EnvironmentPlanes,
} from "@/components/settings/move/cohort-rows";
import { heldRowsFromReview } from "@/components/settings/move/held-from-review";
import {
  appliedOnHostNames,
  roomSharedLine,
  sharedInUseFromItems,
} from "@/components/settings/move/review-inventory";
import {
  RETROSPECTIVE_GOT_IT,
  type HeldApplyChoice,
  type ReviewEvidence,
} from "@/components/settings/move/retrospective-copy";
import {
  RetrospectiveSheet,
  type HeldRow,
  type StillLocalRow,
} from "@/components/settings/move/retrospective-sheet";
import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import {
  planesFromStatus,
  planesHaveSharedUnrecorded,
  planesOfferStopSharing,
} from "@/components/settings/move/status-planes";
import { TeamEnvironmentReviewSession } from "@/components/settings/move/team-environment-review-session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useEnvironmentReviewHeldApplyMutation } from "@/hooks/environment/use-environment-review-held-apply-mutation";
import { useEnvironmentReviewRecordMutation } from "@/hooks/environment/use-environment-review-record-mutation";
import {
  useEnvironmentReviewRead,
  useEnvironmentStatusRead,
  type EnvironmentRead,
} from "@/hooks/environment/use-environment-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";

/**
 * One opening of the sheet, and the held rows whose Approve authn refused in
 * it because the live value moved (`conflict`). Such a row offers no Approve
 * again until it shows the value it would replace, which no row draws yet
 * (board C22), so for now it keeps Discard only. A `gone` answer is not kept
 * here.
 */
interface SheetOpening {
  readonly open: boolean;
  readonly id: number;
  readonly conflicted: ReadonlySet<string>;
}

const NO_CONFLICTS: ReadonlySet<string> = new Set();

interface RetrospectiveSessionProps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly reviewHostId: string | null;
  readonly stopClient: HostClient<HostRpcRegistry> | null;
  readonly stopHostId: string | null;
  readonly hostName: string;
  readonly open: boolean;
  readonly held: readonly HeldRow[] | null;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Only an upload no person accepted is told as one: the computer the rows came
 * from says so in its planes. Once that computer is read, or is settled as one
 * that cannot be, any other upload's holds open in Personal's review; until
 * then nothing is drawn. The Stop the sheet offers outlives the switch, since
 * the Stop itself turns the planes to `stopped`.
 */
export function RetrospectiveSession(
  props: RetrospectiveSessionProps,
): ReactNode {
  const [stopOpen, setStopOpen] = useState(false);
  const status = useEnvironmentStatusRead(
    props.stopClient,
    props.stopHostId,
    props.open && props.stopHostId !== null,
  );
  const unreachable =
    useHostReachability(props.stopHostId ?? "").status === "unreachable";
  const source = sourceUpload(props, status, unreachable);
  return (
    <>
      {source === "unasked" ? (
        <UnaskedUploadSession
          {...props}
          onStopSharing={() => {
            props.onOpenChange(false);
            setStopOpen(true);
          }}
        />
      ) : null}
      {source === "other" ? (
        <PersonalHoldsReview
          open={props.open}
          onOpenChange={props.onOpenChange}
        />
      ) : null}
      <StopSharingSession
        client={props.stopClient}
        hostId={props.stopHostId}
        hostName={props.hostName}
        open={stopOpen}
        onOpenChange={setStopOpen}
      />
    </>
  );
}

/**
 * Whether the source computer's planes record an upload no person accepted:
 * `pending` until they are read or settled as unreadable (no computer, one the
 * window cannot reach, a host without the read, a failed read, or an answer
 * with no planes).
 */
function sourceUpload(
  props: RetrospectiveSessionProps,
  status: EnvironmentRead<EnvironmentStatusResponseV13>,
  unreachable: boolean,
): "unasked" | "other" | "pending" {
  if (props.stopClient === null || props.stopHostId === null) return "other";
  if (status.data !== null)
    return sharedWithoutAsking(planesFromStatus(status.data))
      ? "unasked"
      : "other";
  if (unreachable || status.supported === false || status.isError)
    return "other";
  return "pending";
}

/** Personal's own review (`TeamEnvironmentReviewSession`), one mount per opening. */
function PersonalHoldsReview(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const personal = usePersonalEnvironment(props.open);
  const viewerId = useCloudChatViewerId();
  const signedInUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const [opening, setOpening] = useState({ open: props.open, id: 0 });
  if (opening.open !== props.open)
    setOpening({
      open: props.open,
      id: props.open ? opening.id + 1 : opening.id,
    });
  // As `TeamReviewRow` opens it: only for the sign-in the window shows.
  if (
    !personal.resolved ||
    viewerId.length === 0 ||
    signedInUserId !== viewerId
  )
    return null;
  if (personal.environmentId === null)
    return (
      <PersonalUnread
        open={props.open}
        onOpenChange={props.onOpenChange}
        onRetry={personal.retry}
      />
    );
  return (
    <TeamEnvironmentReviewSession
      key={opening.id}
      target={{
        environmentId: personal.environmentId,
        environmentName: "Personal",
        viewerId,
        opening: opening.id,
      }}
      open={props.open}
      onOpenChange={props.onOpenChange}
    />
  );
}

/** Personal's review when Personal's id could not be read: the review's failed read. */
function PersonalUnread(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent layout="banded">
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
          <DialogDescription>Personal</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 px-5 pb-5">
          <TeamReadFailed
            message="Couldn't read these settings."
            onRetry={props.onRetry}
          />
        </div>
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            onClick={() => props.onOpenChange(false)}
          >
            {RETROSPECTIVE_GOT_IT}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UnaskedUploadSession(
  props: RetrospectiveSessionProps & { readonly onStopSharing: () => void },
): ReactNode {
  const review = useEnvironmentReviewRead(
    props.client,
    props.reviewHostId,
    props.open && props.reviewHostId !== null,
  );
  const status = useEnvironmentStatusRead(
    props.stopClient,
    props.stopHostId,
    props.open && props.stopHostId !== null,
  );
  const record = useEnvironmentReviewRecordMutation(props.client);
  const entries = review.data?.entries ?? [];
  const heldApply = useEnvironmentReviewHeldApplyMutation(entries);
  const recordMutate = record.mutate;
  const queryClient = useQueryClient();
  const retryReview = (): void => {
    void invalidateEnvironmentReads(queryClient, ["environment.review"]);
  };
  const openMoveSheet = useMoveSheetStore((state) => state.openSheet);
  const [opening, setOpening] = useState<SheetOpening>({
    open: props.open,
    id: 0,
    conflicted: NO_CONFLICTS,
  });

  const onShown = useCallback((): void => {
    recordMutate({ event: "shown" });
  }, [recordMutate]);

  const held = props.held ?? heldRowsFromReview(entries);
  const planes = status.data === null ? null : planesFromStatus(status.data);
  // The upload's date is the computer's own record of it, never the reader's.
  const source = useEnvironmentReviewRead(
    props.stopClient,
    props.stopHostId,
    props.open && props.stopHostId !== null,
  );
  const appliedOn = useAppliedOnHosts(props.open);
  const { stillLocal, offerStop } = planeFacts(planes);
  // A team's computer is the team's: its local planes are not the person's
  // settings, so the sheet offers no move (`localRowCohort` has the same rule).
  const teamOwned = status.data?.principal?.kind === "team";
  const statusItems = status.data?.items ?? [];
  const sharedInUse = sharedInUseFromItems(statusItems);
  const roomShared = roomSharedLine(planes, statusItems);
  const evidence = reviewEvidence(source);
  const heldPendingId = heldApply.isPending ? heldApply.variables.heldId : null;

  // A closed sheet starts its next opening with no row refused.
  if (opening.open !== props.open) {
    setOpening({
      open: props.open,
      id: opening.id + 1,
      conflicted: NO_CONFLICTS,
    });
  }
  const onHeldApply = (heldId: string, choice: HeldApplyChoice): void => {
    const openingId = opening.id;
    heldApply.mutate(
      { heldId, choice },
      {
        onSuccess: (answer) => {
          if (answer.outcome !== "conflict") return;
          setOpening((current) =>
            current.id === openingId
              ? {
                  ...current,
                  conflicted: new Set(current.conflicted).add(heldId),
                }
              : current,
          );
        },
      },
    );
  };

  return (
    <RetrospectiveSheet
      open={props.open}
      inventoryReady={inventoryReady(review, source)}
      hostName={props.hostName}
      evidence={evidence}
      sharedInUse={sharedInUse}
      roomShared={roomShared}
      appliedOn={appliedOn}
      held={held}
      stillLocal={stillLocal}
      heldPendingId={heldPendingId}
      heldApproveRefused={opening.conflicted}
      heldIssue={heldApplyIssue(heldApply.data)}
      inventoryRead={inventoryReadLine(review, props.hostName, retryReview)}
      onOpenChange={props.onOpenChange}
      onShown={onShown}
      onAcknowledged={() => {
        recordMutate({ event: "acknowledged" });
      }}
      onHeldApply={onHeldApply}
      // Each leads elsewhere, so the sheet closes first: what it says about
      // this computer is out of date once the move or the stop is done.
      onMoveToPersonal={
        teamOwned
          ? null
          : () => {
              if (props.stopHostId === null) return;
              props.onOpenChange(false);
              openMoveSheet({
                hostId: props.stopHostId,
                hostName: props.hostName,
              });
            }
      }
      onStopSharing={offerStop ? props.onStopSharing : null}
    />
  );
}

/**
 * Where the review read is, while it is read or once it fails: an inventory
 * with no rows would otherwise read as nothing on this computer.
 */
function inventoryReadLine(
  review: EnvironmentRead<unknown>,
  hostName: string,
  onRetry: () => void,
): ReactNode {
  if (review.isError)
    return (
      <TeamReadFailed
        message={`Couldn't read ${hostName}'s settings.`}
        onRetry={onRetry}
      />
    );
  if (review.supported === true && review.data === null)
    return <MutedAgentSpinner />;
  return null;
}

/**
 * A held-row choice's answer under the rows. `gone` and `conflict` draw
 * nothing here: the reread draws the row as it is now, or drops it.
 */
function heldApplyIssue(
  answer: ReviewChoiceOutcome | undefined,
): ConfigurationWriteIssue {
  return answer?.outcome === "forbidden" ? { kind: "forbidden" } : null;
}

/**
 * What the planes say on the sheet: the settings still on this computer, and
 * whether it can still stop using Personal (a computer that stopped has
 * nothing left to stop). Nothing of either before the planes are read.
 */
function planeFacts(planes: EnvironmentPlanes | null): {
  readonly stillLocal: readonly StillLocalRow[];
  readonly offerStop: boolean;
} {
  if (planes === null) return { stillLocal: [], offerStop: false };
  return {
    stillLocal: stillLocalFromPlanes(planes),
    offerStop: planesOfferStopSharing(planes),
  };
}

/**
 * Whether the inventory the sheet shows has loaded: the held rows' review has
 * answered, and the source computer's has answered or failed. The sheet opens
 * only once that computer's status has answered.
 */
function inventoryReady(
  review: EnvironmentRead<unknown>,
  source: EnvironmentRead<unknown>,
): boolean {
  return review.data !== null && (source.data !== null || source.isError);
}

/** Whether an earlier version shared the computer with no one asked. */
function sharedWithoutAsking(planes: EnvironmentPlanes | null): boolean {
  return planes !== null && planesHaveSharedUnrecorded(planes);
}

function reviewEvidence(
  review: EnvironmentRead<{ readonly evidence: ReviewEvidence }>,
): ReviewEvidence {
  return review.data === null
    ? { version: null, at: null }
    : review.data.evidence;
}

function useAppliedOnHosts(open: boolean): readonly string[] {
  const personalEnvironmentId = usePersonalEnvironment(open).environmentId;
  const hostLists = useEnvironmentHostLists(
    personalEnvironmentId === null ? [] : [personalEnvironmentId],
    open && personalEnvironmentId !== null,
  );
  if (personalEnvironmentId === null) return [];
  return appliedOnHostNames(
    hostLists.hostsByEnvironmentId.get(personalEnvironmentId) ?? [],
  );
}
