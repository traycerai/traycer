import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import { UpdateProgressBar } from "@/components/host/update-progress-bar";
import { OverviewCardDetailsLine } from "@/components/settings/details/overview-card-details-line";
import type { OverviewCardLineProps } from "@/components/settings/environment/overview-card-line-props";
import {
  MoveExportDiagnosticsButton,
  MoveRetryButton,
} from "@/components/settings/move/move-progress-line";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  hostSettingsCardState,
  type HostSettingsCardState,
  moveItemCounts,
  moveProgressText,
  moveStoppedText,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HostScopeGate,
  UnreachableNotice,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  unreachableNoticeTitle,
  vanishedNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import {
  useHostReadRefusal,
  type HostReadRefusal,
} from "@/components/settings/host-scope/use-host-read-refusal";
import {
  useNamedHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useAnsweredSinceMount } from "@/components/settings/move/answered-this-opening";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useMoveProgressDialogStore,
  type MoveProgressDialogTarget,
} from "@/stores/settings/move-progress-dialog-store";

const MOVE_DONE_REREAD_MS = 500;
/** No re-read starts later than this after the finish, so none at or after the close. */
const MOVE_DONE_LAST_REREAD_MS = DONE_CLOSE_DELAY_MS - MOVE_DONE_REREAD_MS;

/**
 * The accepted move's progress, from the moment the computer took the
 * acceptance: that it runs, with no count; once the computer runs Personal,
 * that it does, with the count from the completed move, and the
 * dialog closes itself; on a stop, today's stopped line
 * with Retry and Export diagnostics, open until the person closes it. Read
 * from the computer's own `environment.status`, the read the Overview card
 * and the Local row show the move from. Closing it does not stop the move.
 */
export function MoveProgressDialog(): ReactNode {
  const target = useMoveProgressDialogStore((state) => state.target);
  const closeDialog = useMoveProgressDialogStore((state) => state.closeDialog);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) closeDialog();
      }}
    >
      {target === null ? null : (
        <MoveProgressDialogBody
          key={target.planId ?? target.hostId}
          target={target}
          onClose={closeDialog}
        />
      )}
    </Dialog>
  );
}

function MoveProgressDialogBody(props: {
  readonly target: MoveProgressDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const destinationLabel = target.destinationLabel ?? "Personal";
  const destinationKind = target.destinationKind ?? "personal";
  const client = useHostClientForHostId(target.hostId);
  const scope = useNamedHostScope(target.hostId);
  const status = useEnvironmentStatusRead(client, target.hostId, true);
  const queryClient = useQueryClient();
  const statusHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "environment.status"
  >({
    client,
    method: "environment.status",
    params: {},
    cacheKeyIdentity: undefined,
  });
  // The status cached when the dialog opened is from before the accept: a
  // finish, a stop or a count is read only from an answer since.
  const data = useAnsweredSinceMount(queryClient, statusHash, status.data);
  const state = data === null ? null : hostSettingsCardState(data);
  const onDestination =
    data !== null &&
    computerOnDestination(data, destinationKind, destinationLabel);
  const moved = useFinishSeen(onDestination && moveSettled(state, data));
  const finishedAt = useRef<number | null>(null);
  // Opened only after the accept, on a computer that had not moved: `moved`
  // turning true is this move finishing. A close before the timer fires
  // unmounts this body, which clears it.
  useEffect(() => {
    if (!moved) return;
    finishedAt.current ??= Date.now();
    const timer = setTimeout(onClose, DONE_CLOSE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [moved, onClose]);
  const allApplied =
    destinationKind === "personal"
      ? (target.movedCount ?? appliedAtFinish(moved, data))
      : null;
  const awaitingCount =
    destinationKind === "personal" && moved && allApplied === null;
  // While the finished view waits on its count, this host's status is asked
  // again, until MOVE_DONE_LAST_REREAD_MS after the finish, and never over a
  // read in flight.
  const rereadInFlight = useRef(false);
  useEffect(() => {
    if (!awaitingCount) return;
    const interval = setInterval(() => {
      const finished = finishedAt.current;
      if (
        finished === null ||
        Date.now() - finished > MOVE_DONE_LAST_REREAD_MS
      ) {
        clearInterval(interval);
        return;
      }
      const query = queryClient.getQueryCache().get(statusHash);
      if (rereadInFlight.current || query?.state.fetchStatus === "fetching")
        return;
      rereadInFlight.current = true;
      void queryClient
        .invalidateQueries({
          predicate: (entry) => entry.queryHash === statusHash,
        })
        .finally(() => {
          rereadInFlight.current = false;
        });
    }, MOVE_DONE_REREAD_MS);
    return () => {
      clearInterval(interval);
    };
  }, [awaitingCount, queryClient, statusHash]);
  // Once the status has shown this move past the accept, a computer read back
  // as Local (asked again, given to a team, or a plane still local) has no
  // move here to show: the dialog closes rather than wait on a bar that never
  // fills. A computer that runs the destination and is still finishing is not
  // read back: the Done rule above waits for it. Before the accept, Local is
  // the status from before it.
  const pastAccept = useRef(false);
  const kind = state?.kind ?? null;
  useEffect(() => {
    if (destinationKind !== "personal") return;
    if (kind === "moving" || kind === "move_stopped") {
      pastAccept.current = true;
      return;
    }
    if (
      (kind === "local" || kind === "other") &&
      pastAccept.current &&
      !moved &&
      !onDestination
    )
      onClose();
  }, [destinationKind, kind, moved, onDestination, onClose]);
  const lineProps: OverviewCardLineProps | null =
    client === null || data === null
      ? null
      : {
          client,
          hostId: target.hostId,
          hostName: target.hostName,
          status: data,
        };
  const readError = statusReadError(queryClient, statusHash, status.isError);
  const refusal = useHostReadRefusal(target.hostId);
  const view = moveDialogView({
    target,
    destinationLabel,
    destinationKind,
    state,
    finished: moved,
    allApplied,
    owedCounts: owedMoveCounts(state, data),
    stillOnOwnSettings: !onDestination && destinationKind !== "local",
    away: moveAway({
      scope,
      readError,
      refusal,
      committed: target.planId !== undefined,
    }),
    client,
    lineProps,
    onClose,
  });
  return (
    <DialogContent
      className="sm:max-w-lg"
      showCloseButton={false}
      data-testid="move-progress-dialog"
    >
      {view}
    </DialogContent>
  );
}

interface MovingCounts {
  readonly applied: number;
  readonly total: number;
}

interface MoveAway {
  readonly scope: HostScope;
  /** Reads the computer again. */
  readonly retry: () => void;
}

/** Whether the computer runs the environment this move goes to, whatever steps are still owed. */
function computerOnDestination(
  data: EnvironmentStatusResponseV13,
  destinationKind: "local" | "personal" | "team",
  destinationLabel: string,
): boolean {
  switch (destinationKind) {
    case "personal":
      return (
        data.principal?.kind === "personal" &&
        localRowCohort(data).kind === "none"
      );
    case "local":
      return localRowCohort(data).kind === "local";
    case "team":
      return (
        data.principal?.kind === "team" &&
        (destinationLabel === "Team" ||
          data.principal.teamName === destinationLabel)
      );
  }
}

/**
 * Whether a computer on the destination has nothing left to run: no move
 * stage under way and no setup stage (a first start can still be applying
 * after the follow). Setup answers null or done once the host has nothing
 * owed, and the host keeps `moving_settings` until the follow has landed.
 */
function moveSettled(
  state: HostSettingsCardState | null,
  data: EnvironmentStatusResponseV13 | null,
): boolean {
  if (state === null || data === null) return false;
  if (state.kind === "moving" || state.kind === "move_stopped") return false;
  return data.setup === null || data.setup.stage === "done";
}

/** What the finished move applied, once the status shows it finished; null before. */
function appliedAtFinish(
  finished: boolean,
  data: EnvironmentStatusResponseV13 | null,
): number | null {
  return finished && data !== null ? completedMoveCount(data) : null;
}

/** The count of a move that still owes uploads; null while it owes none. */
function owedMoveCounts(
  state: HostSettingsCardState | null,
  data: EnvironmentStatusResponseV13 | null,
): MovingCounts | null {
  return state?.kind === "moving" &&
    data !== null &&
    data.pendingUploads.length > 0
    ? state
    : null;
}

/** The finished move, then the away notice, the stopped move and, failing all three, the moving view. */
function moveDialogView(input: {
  readonly target: MoveProgressDialogTarget;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly state: HostSettingsCardState | null;
  readonly finished: boolean;
  readonly allApplied: number | null;
  /** The count of a move that still owes uploads; null while it owes none. */
  readonly owedCounts: MovingCounts | null;
  /** Whether the stopped move says the computer is still on its own settings. */
  readonly stillOnOwnSettings: boolean;
  readonly away: MoveAway | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly lineProps: OverviewCardLineProps | null;
  readonly onClose: () => void;
}): ReactNode {
  const { target, destinationLabel, destinationKind, state, away } = input;
  if (input.finished) {
    return (
      <MoveDoneView
        hostName={target.hostName}
        destinationLabel={destinationLabel}
        destinationKind={destinationKind}
        allApplied={input.allApplied}
        onDone={input.onClose}
      />
    );
  }
  if (away !== null) {
    return <MoveAwayView hostName={target.hostName} away={away} />;
  }
  if (state?.kind === "move_stopped") {
    return (
      <MoveStoppedView
        hostId={target.hostId}
        hostName={target.hostName}
        destinationLabel={destinationLabel}
        text={moveStoppedText(state.reason, state.left)}
        stillOnOwnSettings={input.stillOnOwnSettings}
        client={input.client}
        lineProps={input.lineProps}
      />
    );
  }
  return (
    <MovingView
      hostName={target.hostName}
      destinationLabel={destinationLabel}
      destinationKind={destinationKind}
      counts={input.owedCounts}
      lineProps={input.lineProps}
    />
  );
}

/**
 * A computer the app cannot reach, whose last read the connection lost, or
 * that refuses this app (a sign-out there, after which an accepted move still
 * finishes) is not shown as moving or stopped: its last answer is no longer
 * news. A committed one-plan move (opened with its plan) expects the computer
 * to restart and drop its connection while it finishes, so a lost connection
 * is not the notice there: the move keeps showing until the computer answers
 * again. A refusal or a computer that left the account is shown either way.
 */
function moveAway(input: {
  readonly scope: HostScope;
  readonly readError: HostRpcError | null;
  readonly refusal: HostReadRefusal;
  readonly committed: boolean;
}): MoveAway | null {
  const { scope, readError, refusal, committed } = input;
  const lost = readError !== null && isHostTransportFailure(readError);
  // A refused status read counts a lost connection too: a committed move
  // reads that as the computer restarting, not as a refusal.
  const refused = refusal.refused && !(committed && lost);
  if (
    refused ||
    (!committed && lost) ||
    (!committed && scope.status === "unreachable") ||
    scope.status === "vanished"
  ) {
    return { scope, retry: refusal.retryStatus };
  }
  return null;
}

/** The finished move's count, or every item applied once all are; `null` before. */
function completedMoveCount(
  status: EnvironmentStatusResponseV13,
): number | null {
  const move = status.move;
  if (move?.state === "done" && move.movedItemCount !== undefined)
    return move.movedItemCount;
  const { applied, total } = moveItemCounts(status);
  return applied === total && total > 0 ? total : null;
}

/**
 * Whether this dialog has seen the move finish, kept for its lifetime: a
 * computer that leaves the account after it, or stops answering, takes its
 * read away, not the finish.
 */
function useFinishSeen(finishedNow: boolean): boolean {
  const [seen, setSeen] = useState(false);
  if (finishedNow && !seen) setSeen(true);
  return seen || finishedNow;
}

/** The status read's failure while it stands, or null. */
function statusReadError(
  queryClient: QueryClient,
  hash: string,
  isError: boolean,
): HostRpcError | null {
  if (!isError) return null;
  const error = queryClient.getQueryCache().get(hash)?.state.error ?? null;
  return error instanceof HostRpcError ? error : null;
}

/** Also before the status shows the move under way: the accept was taken. */
function MovingView(props: {
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly counts: MovingCounts | null;
  readonly lineProps: OverviewCardLineProps | null;
}): ReactNode {
  const title = `Moving ${props.hostName} to ${props.destinationLabel}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {props.destinationKind === "local" ? null : (
        <p data-testid="move-progress-dialog-progress">
          {moveProgressText(
            props.counts?.applied ?? 0,
            props.counts?.total ?? 0,
            props.destinationLabel,
          )}
        </p>
      )}
      <UpdateProgressBar percent={null} label={title} className={undefined} />
      {props.destinationKind === "local" ? null : (
        <DialogDescription>
          This computer keeps its own settings until the move finishes.
        </DialogDescription>
      )}
      <DialogFooter>
        {props.lineProps === null ? null : (
          <OverviewCardDetailsLine {...props.lineProps} />
        )}
        <MoveProgressDialogClose />
      </DialogFooter>
    </>
  );
}

/** The scope's own away notice for this computer, in place of the move. */
function MoveAwayView(props: {
  readonly hostName: string;
  readonly away: MoveAway;
}): ReactNode {
  const { scope, retry } = props.away;
  // The notice below is the dialog's heading: its name makes the same claim.
  const title =
    scope.status === "vanished"
      ? vanishedNoticeTitle(scope.hostLabel)
      : unreachableNoticeTitle(scope.host ?? { name: props.hostName });
  return (
    <>
      <DialogHeader>
        <DialogTitle className="sr-only">{title}</DialogTitle>
      </DialogHeader>
      {scope.status !== "vanished" && scope.host !== null ? (
        <UnreachableNotice
          scope={scope}
          host={scope.host}
          retry={
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          }
        />
      ) : (
        <HostScopeGate scope={scope} skeleton={null}>
          {null}
        </HostScopeGate>
      )}
      <DialogFooter>
        <MoveProgressDialogClose />
      </DialogFooter>
    </>
  );
}

function MoveDoneView(props: {
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly allApplied: number | null;
  readonly onDone: () => void;
}): ReactNode {
  const { allApplied } = props;
  const title = `${props.hostName} is on ${props.destinationLabel}`;
  const description =
    props.destinationKind === "local"
      ? "It uses its own settings from now. This closes by itself."
      : `It uses ${props.destinationLabel}'s settings from now. This closes by itself.`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {allApplied === null || allApplied === 0 ? null : (
        <p data-testid="move-progress-dialog-done-count">
          {`${String(allApplied)} of ${String(allApplied)} items applied`}
        </p>
      )}
      <UpdateProgressBar percent={100} label={title} className={undefined} />
      <DialogDescription>{description}</DialogDescription>
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          data-testid="move-progress-dialog-done"
          onClick={props.onDone}
        >
          Done
        </Button>
      </DialogFooter>
    </>
  );
}

function MoveStoppedView(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly text: string;
  readonly stillOnOwnSettings: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly lineProps: OverviewCardLineProps | null;
}): ReactNode {
  const { client, lineProps } = props;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Moving ${props.hostName} to ${props.destinationLabel}`}</DialogTitle>
      </DialogHeader>
      <p
        role="status"
        className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning-foreground"
        data-testid="move-progress-dialog-stopped"
      >
        {props.text}
      </p>
      <DialogDescription>
        {props.stillOnOwnSettings
          ? "This computer is still on its own settings. Retry applies nothing twice."
          : "Retry applies nothing twice."}
      </DialogDescription>
      <DialogFooter>
        {lineProps === null ? null : (
          <MoveExportDiagnosticsButton {...lineProps} />
        )}
        <MoveProgressDialogClose />
        {client === null ? null : (
          <MoveRetryButton
            client={client}
            hostId={props.hostId}
            variant="default"
          />
        )}
      </DialogFooter>
    </>
  );
}

function MoveProgressDialogClose(): ReactNode {
  return (
    <DialogClose asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="move-progress-dialog-close"
      >
        Close
      </Button>
    </DialogClose>
  );
}
