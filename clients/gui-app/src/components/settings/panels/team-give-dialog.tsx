import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  TEAM_TRANSFER_DISCLOSURE,
  TEAM_TRANSFER_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  GIVE_RESTARTS_ONCE,
  giveNotFinishedLine,
  TEAM_CAN_CLAIM,
  TEAM_TRANSFER_NOT_CONFIRMED,
} from "@/components/settings/panels/team-give-copy";
import { answeredThisOpening } from "@/components/settings/move/answered-this-opening";
import { useStatusReadFromNow } from "@/components/settings/move/use-status-read-from-now";
import { ClaimRunningWork } from "@/components/settings/team/claim-running-work";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEnvironmentMoveStartMutation } from "@/hooks/environment/use-environment-move-start-mutation";
import {
  stageNeedsConnection,
  GIVE_NEEDS_CONNECTION,
} from "@/lib/environment/computer-needs-connection";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import {
  markSignIn,
  signInMovedSince,
  subscribeSignInMoved,
  type SignInMark,
} from "@/lib/auth/sign-in-moves";
import { authQueryKeys } from "@/lib/query-keys";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  isMoveNotAwaiting,
  type EnvironmentMoveResult,
} from "@traycer-clients/shared/environment/environment-move-flow";
import { moveAttemptUnderWay } from "@/lib/environment/move-in-progress";
import {
  givesToTeam,
  useGiveAttempt,
  type FollowedGive,
  type GiveAttemptRecord,
} from "@/components/settings/panels/use-give-attempt";
import {
  HOST_UNKNOWN_OUTCOME_NOTICE,
  isUnknownOutcomeTransportFailure,
} from "@/lib/host-error-toast";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

// Until `done`, the outcome is `environment.status@1.3`'s `move` on that read's own
// poll; `done` is reported only after a fresh authn read on the confirming sign-in
// shows the computer in the team. A status naming another attempt counts only after the start.
// `onSent` hands the start's answer to an owner that outlives this dialog,
// which is told once the dialog is gone: from then on the answer is the owner's
// alone to show. A give to this team that this dialog did not start is shown by
// `onGiveMet`'s owner in this dialog's place.
export function TeamGiveDialog(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly currentEnvironmentId: string | null;
  readonly team: EnvironmentDescriptorV11;
  /** The attempt the card's status shows under way, when it gives to this team. */
  readonly giveUnderWay: string | null;
  /** Opened on this team's give having ended unfinished: it says so. */
  readonly openedUnfinished: boolean;
  readonly onClose: () => void;
  readonly onGiveMet: (attemptId: string) => void;
  readonly onSent: (
    team: EnvironmentDescriptorV11,
    answer: Promise<GiveAnswer>,
  ) => () => void;
  readonly onGiven: (team: EnvironmentDescriptorV11) => void;
}): ReactNode {
  const { team } = props;
  const target = {
    kind: "team",
    environmentId: team.environmentId,
    teamId: team.ownerId,
  } as const;
  const runtime = useHostBinding();
  const plan = useHostQuery<HostRpcRegistry, "environment.move.plan">({
    cacheKeyIdentity: undefined,
    client: props.client,
    method: "environment.move.plan",
    // A give hands the computer nothing of Personal.
    params: { target, personal: null },
    // Every opening reads the plan again, however recent the cached one.
    options: { refetchOnWindowFocus: false, staleTime: 0 },
  });
  const start = useEnvironmentMoveStartMutation(props.client, null);
  const [attempt, setAttempt] = useState<GiveAttempt | null>(null);
  // A press's give is this dialog's own, whichever of its answers comes first,
  // until the press settles without a give: then this window started nothing.
  const [pressed, setPressed] = useState(false);
  const [notFinished, setNotFinished] = useState(props.openedUnfinished);
  // The computer said no move waits, yet its status shows none running: the
  // refusal is all there is to show, with its Retry.
  const [nothingRunning, setNothingRunning] = useState(false);
  const originAttempt = shownGiveAttempt(
    attempt,
    props.hostId,
    team.environmentId,
  );
  const followed = useOwnGiveFollowed(props.client, originAttempt, () => {
    setAttempt(null);
    setPressed(false);
  });
  const { given, ended, reread } = followed;
  const startUnknown = startOutcomeUnknown(originAttempt, followed);
  const ownership = useGiveOwnership(attempt, originAttempt, given);
  const releaseSent = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseSent.current?.(), []);

  const settle = (answer: GiveAnswer, press: GivePress): void => {
    switch (answer.kind) {
      case "started":
      case "unknown": {
        // `done` reads like `running` through the status. The re-read cancels one in flight,
        // so every answer past `answersBefore` was asked after the start.
        const answersBefore = reread();
        setAttempt({
          attemptId: answer.kind === "started" ? answer.attemptId : null,
          answersBefore,
          press,
        });
        return;
      }
      case "not_finished":
        setNotFinished(true);
        if (answer.startCalled) return;
        // The plan or the acceptance stopped it before any start: this window
        // started nothing, and the plan read again says what holds now.
        setPressed(false);
        void plan.refetch().catch(ignoreError);
        return;
      case "not_awaiting":
        // Another give or move holding the computer is not this give
        // failing: the plan read again says which.
        void plan.refetch().catch(ignoreError);
        return;
      case "failed": // Drawn from `start.error`.
        setPressed(false);
        return;
      case "sign_in_changed":
        return;
    }
  };
  const confirm = (planHash: string): void => {
    if (runtime === null) return;
    const userId = runtime.auth.currentAuthEra().identity;
    const operation = runtime.auth.environmentCloud();
    if (userId === null || !operation.onOriginSignIn()) return;
    const press: GivePress = {
      runtime,
      operation,
      userId,
      client: props.client,
      hostId: props.hostId,
      team,
      onGiven: props.onGiven,
    };
    setPressed(true);
    setAttempt(null);
    setNotFinished(false);
    const answer = start
      .mutateAsync({
        hostId: props.hostId,
        target,
        planHash,
        keyChoices: [],
        personal: null,
        savesExecutables: false,
        ownExecutables: [],
      })
      .then(
        (result) => giveAnswer(result, operation, team.label),
        (error: unknown) => giveFailure(error, operation, team.label),
      );
    releaseSent.current?.();
    releaseSent.current = props.onSent(team, answer);
    void answer.then((settled) => settle(settled, press));
  };

  const startSent = start.isPending || originAttempt !== null;
  const elsewhere = !nothingRunning && underWayElsewhere(plan, startSent);
  const { giveUnderWay, onGiveMet } = props;
  useEffect(() => {
    if (!pressed && giveUnderWay !== null) onGiveMet(giveUnderWay);
  }, [pressed, giveUnderWay, onGiveMet]);
  const giving =
    start.isPending ||
    elsewhere ||
    ownGiveUnderWay(originAttempt, given || ended, ownership.isFetching);
  // Nothing of this dialog's own can be cancelled while it gives, as far as
  // it knows: one that may never have started does not hold the dialog open.
  const cancelHeld = giving && !(elsewhere || startUnknown);
  const startError = giveStartError(
    originAttempt !== null && ownership.data === "not_confirmed",
    startRefusal(start.error, startUnknown),
  );
  // A refused read keeps the last plan in the cache; it is not confirmed again.
  // Nor is a plan or refusal cached before this opening's own read answered.
  const { shownPlan, planError } = answeredPlanRead(
    plan,
    startSent || elsewhere,
  );
  const versionDiffers =
    shownPlan !== undefined &&
    shownPlan.disclosureVersion !== TEAM_TRANSFER_DISCLOSURE_VERSION;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Closing never cancels: a give under way goes on, and what its start
        // answers is shown by `onSent`'s owner.
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="w-full sm:max-w-prose">
        <DialogHeader>
          <DialogTitle>
            Use {props.hostName} for {team.label}?
          </DialogTitle>
          <DialogDescription>
            The team will own this computer. {TEAM_CAN_CLAIM}{" "}
            {GIVE_RESTARTS_ONCE}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-ui-sm">
          {TEAM_TRANSFER_DISCLOSURE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {elsewhere ? (
          <MoveUnderWayWatch
            client={props.client}
            hostId={props.hostId}
            team={team}
            onThisGive={onGiveMet}
            onEnded={props.onClose}
            onNothingRunning={() => setNothingRunning(true)}
          />
        ) : null}
        <ClaimRunningWork
          hostId={props.hostId}
          environmentId={props.currentEnvironmentId}
        />
        <GiveLines
          hostName={props.hostName}
          teamLabel={team.label}
          versionDiffers={versionDiffers}
          planError={planError}
          onRetryPlan={() => {
            setNothingRunning(false);
            redialHostForRetry(props.hostId);
            void plan.refetch().catch(ignoreError);
          }}
          notFinished={notFinished || ended}
          startError={startError}
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={cancelHeld}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          {versionDiffers ? null : (
            <Button
              type="button"
              disabled={giving || shownPlan === undefined}
              onClick={() => {
                if (shownPlan !== undefined) confirm(shownPlan.planHash);
              }}
            >
              {giving ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="team-computer-transfer-progress"
                  variant={undefined}
                />
              ) : null}
              Confirm at this computer
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Watches the computer's status, read again since the watch began, while a
 * give or move this dialog did not start holds it. A give to this dialog's
 * team is `onThisGive`, shown in this dialog's place. Any other, seen running
 * and then not, closes the dialog: the card's own read shows where the
 * computer went. A first answer with none running, or a status that cannot be
 * read, is `onNothingRunning`: the plan's refusal and its Retry are all there
 * is to show.
 */
function MoveUnderWayWatch(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly team: EnvironmentDescriptorV11;
  readonly onThisGive: (attemptId: string) => void;
  readonly onEnded: () => void;
  readonly onNothingRunning: () => void;
}): ReactNode {
  const { team, onThisGive, onEnded, onNothingRunning } = props;
  const { data, unread } = useStatusReadFromNow(props.client, props.hostId);
  const running = data !== null && moveAttemptUnderWay(data);
  const thisGive =
    data !== null &&
    running &&
    data.move !== null &&
    givesToTeam(data.move.target, {
      environmentId: team.environmentId,
      teamId: team.ownerId,
    })
      ? data.move.attemptId
      : null;
  const seenRunning = useRef(false);
  useEffect(() => {
    if (unread) {
      onNothingRunning();
      return;
    }
    if (data === null) return;
    if (thisGive !== null) {
      onThisGive(thisGive);
      return;
    }
    if (running) {
      seenRunning.current = true;
      return;
    }
    if (seenRunning.current) onEnded();
    else onNothingRunning();
  }, [data, unread, running, thisGive, onThisGive, onEnded, onNothingRunning]);
  return null;
}

/**
 * This opening's give as the computer's records follow it. A lost start that
 * never began is forgotten: the dialog is as before it, and says nothing.
 */
function useOwnGiveFollowed(
  client: HostClient<HostRpcRegistry>,
  attempt: GiveAttempt | null,
  forget: () => void,
): GiveAttemptRecord {
  const followed = useGiveAttempt(client, followedGive(attempt));
  if (followed.notBegun) forget();
  return followed;
}

/** The give this opening started, as the computer's records follow it. */
function followedGive(attempt: GiveAttempt | null): FollowedGive | null {
  if (attempt === null) return null;
  const { press } = attempt;
  return {
    attemptId: attempt.attemptId,
    answersBefore: attempt.answersBefore,
    team: {
      environmentId: press.team.environmentId,
      teamId: press.team.ownerId,
    },
    auth: press.runtime.auth,
    userId: press.userId,
    hostId: press.hostId,
  };
}

/** The start's answer was lost, and nothing has said yet what came of it. */
function startOutcomeUnknown(
  attempt: GiveAttempt | null,
  followed: {
    readonly attemptId: string | null;
    readonly given: boolean;
    readonly ended: boolean;
  },
): boolean {
  return (
    attempt !== null &&
    followed.attemptId === null &&
    !followed.given &&
    !followed.ended
  );
}

/**
 * The start's refusal. A lost answer is followed instead, and says only that
 * it was lost, for as long as nothing has said what came of it.
 */
function startRefusal(error: Error | null, unknown: boolean): string | null {
  if (error === null) return null;
  if (!startAnswerLost(error)) return startFailureLine(error);
  return unknown ? HOST_UNKNOWN_OUTCOME_NOTICE : null;
}

/**
 * Only the start's own lost answer leaves the give possibly begun: a lost
 * answer to the stage or the acceptance means the start was never sent.
 */
function startAnswerLost(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.method === "environment.move.start" &&
    isUnknownOutcomeTransportFailure(error)
  );
}

/** This opening's give runs until it is given or ended, and its owner is read. */
function ownGiveUnderWay(
  attempt: GiveAttempt | null,
  settled: boolean,
  ownershipReading: boolean,
): boolean {
  return attempt !== null && (!settled || ownershipReading);
}

/** The start's failure, or that the team could not be confirmed as owner after it. */
function giveStartError(
  ownershipNotConfirmed: boolean,
  startFailure: string | null,
): string | null {
  return ownershipNotConfirmed ? TEAM_TRANSFER_NOT_CONFIRMED : startFailure;
}

interface AnsweredRead<Plan> {
  readonly data: Plan | undefined;
  readonly error: { readonly message: string } | null;
  readonly isFetchedAfterMount: boolean;
  readonly isFetching: boolean;
}

/**
 * The computer is busy with a give or move this opening did not start, so its
 * plan read answers that no move waits for a word. Which team that is for is
 * not known here, so nothing is claimed about it.
 */
function underWayElsewhere<Plan>(
  plan: AnsweredRead<Plan>,
  startSent: boolean,
): boolean {
  return (
    !startSent && answeredThisOpening(plan) && isMoveNotAwaiting(plan.error)
  );
}

/**
 * The plan or refusal this opening's read answered; neither before it answers.
 * Once this opening has sent a start, or the computer is busy with another,
 * the plan no longer speaks for the computer and its refusal is not shown.
 */
function answeredPlanRead<Plan>(
  plan: AnsweredRead<Plan>,
  refusalSuperseded: boolean,
): {
  readonly shownPlan: Plan | undefined;
  readonly planError: string | null;
} {
  if (!answeredThisOpening(plan))
    return { shownPlan: undefined, planError: null };
  if (plan.error === null) return { shownPlan: plan.data, planError: null };
  return {
    shownPlan: undefined,
    planError: refusalSuperseded ? null : plan.error.message,
  };
}

interface GivePress {
  readonly runtime: HostRuntimeBinding<HostRpcRegistry>;
  readonly operation: EnvironmentCloud;
  readonly userId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly team: EnvironmentDescriptorV11;
  readonly onGiven: (team: EnvironmentDescriptorV11) => void;
}

/**
 * What a give's start answered, as the sign-in that sent it reads it. A give
 * that did not start, or whose start failed, carries the words this dialog
 * shows for it.
 */
export type GiveAnswer =
  | { readonly kind: "started"; readonly attemptId: string }
  /** The start's answer was lost: the computer may have started it. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "not_finished";
      readonly failure: string;
      /** `environment.move.start` was sent: the plan and the acceptance held. */
      readonly startCalled: boolean;
    }
  | { readonly kind: "failed"; readonly failure: string }
  | { readonly kind: "not_awaiting" }
  | { readonly kind: "sign_in_changed" };

const SIGN_IN_CHANGED: GiveAnswer = { kind: "sign_in_changed" };

function giveAnswer(
  result: EnvironmentMoveResult,
  operation: EnvironmentCloud,
  teamLabel: string,
): GiveAnswer {
  if (result.kind === "sign_in_changed" || !operation.onOriginSignIn())
    return SIGN_IN_CHANGED;
  if (result.kind === "not_awaiting") return { kind: "not_awaiting" };
  const failure = giveNotFinishedLine(teamLabel);
  if (result.kind !== "started")
    return { kind: "not_finished", failure, startCalled: false };
  const { outcome } = result;
  if (outcome.state === "needs_person" || outcome.state === "not_found")
    return { kind: "not_finished", failure, startCalled: true };
  return { kind: "started", attemptId: outcome.attemptId };
}

/** A failed start's line. The computer's want of a connection is said only before any acceptance. */
function startFailureLine(error: Error): string {
  return error instanceof HostRpcError && stageNeedsConnection(error)
    ? GIVE_NEEDS_CONNECTION
    : error.message;
}

/** A start that failed, in the words the dialog shows for it (`start.error`). */
function giveFailure(
  error: unknown,
  operation: EnvironmentCloud,
  teamLabel: string,
): GiveAnswer {
  if (!operation.onOriginSignIn()) return SIGN_IN_CHANGED;
  if (startAnswerLost(error)) return { kind: "unknown" };
  return {
    kind: "failed",
    failure:
      error instanceof Error
        ? startFailureLine(error)
        : giveNotFinishedLine(teamLabel),
  };
}

interface GiveAttempt {
  /** Null when the start's answer was lost. */
  readonly attemptId: string | null;
  readonly answersBefore: number;
  readonly press: GivePress;
}

type GiveOwnership = "confirmed" | "not_confirmed" | "sign_in_changed";

function shownGiveAttempt(
  attempt: GiveAttempt | null,
  hostId: string,
  environmentId: string,
): GiveAttempt | null {
  return attempt !== null &&
    attempt.press.hostId === hostId &&
    attempt.press.team.environmentId === environmentId &&
    attempt.press.operation.onOriginSignIn()
    ? attempt
    : null;
}

function capturedGiveOwnershipReader(
  attempt: GiveAttempt | null,
): () => Promise<GiveOwnership> {
  return async () => {
    if (attempt === null) return "sign_in_changed";
    const { press } = attempt;
    const { auth } = press.runtime;
    // A read that did not get through while the person's sign-in moved under
    // it is read again under the new one; an answer is final.
    for (;;) {
      if (!press.operation.onOriginSignIn()) return "sign_in_changed";
      const era = auth.currentAuthEra();
      if (era.identity !== press.userId) return "sign_in_changed";
      const mark = markSignIn(auth);
      lastReadAt.set(attempt, mark);
      try {
        const result = await auth.readHostOwnership(press.hostId, era);
        if (!press.operation.onOriginSignIn()) return "sign_in_changed";
        if (result.kind === "ok")
          return result.host.hostId === press.hostId &&
            result.host.owner.kind === "team" &&
            result.host.owner.id === press.team.ownerId
            ? "confirmed"
            : "not_confirmed";
      } catch {
        if (!press.operation.onOriginSignIn()) return "sign_in_changed";
      }
      if (!signInMovedSince(auth, mark, press.userId)) return "not_confirmed";
    }
  };
}

/** Where the sign-in stood when each attempt's readback was last sent. */
const lastReadAt = new WeakMap<GiveAttempt, SignInMark>();

function useGiveOwnership(
  attempt: GiveAttempt | null,
  originAttempt: GiveAttempt | null,
  given: boolean,
): UseQueryResult<GiveOwnership> {
  const queryClient = useQueryClient();
  const ownership = useQuery(
    queryOptions<GiveOwnership>({
      queryKey: authQueryKeys.hostOwnershipAfterMove(
        attempt?.press.runtime.auth ?? null,
        attempt?.press.userId ?? null,
        attempt?.press.hostId ?? null,
        attempt?.attemptId ?? null,
      ),
      queryFn: capturedGiveOwnershipReader(attempt),
      // One read for this attempt, never an earlier Overview read or a poll.
      enabled: (query) =>
        given &&
        attempt !== null &&
        attempt.press.operation.onOriginSignIn() &&
        query.state.data === undefined,
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }),
  );
  // Read once, so a "not confirmed" read under a sign-in that has since
  // moved is held with nothing to ask again: it is asked under the new one.
  const auth = attempt?.press.runtime.auth ?? null;
  const notConfirmed = ownership.data === "not_confirmed";
  const { refetch, dataUpdatedAt } = ownership;
  useEffect(() => {
    if (auth === null || attempt === null || !notConfirmed) return;
    const queryKey = authQueryKeys.hostOwnershipAfterMove(
      auth,
      attempt.press.userId,
      attempt.press.hostId,
      attempt.attemptId,
    );
    // Asked only while the answer held is still "not confirmed": an answer
    // that landed since is final, though this effect has not yet re-run.
    const askAgain = (): void => {
      if (
        queryClient.getQueryData<GiveOwnership>(queryKey) === "not_confirmed" &&
        attempt.press.operation.onOriginSignIn()
      )
        void refetch({ cancelRefetch: false });
    };
    const unsubscribe = subscribeSignInMoved(auth, askAgain);
    // Run again with each answer: a move while its read was out, after the
    // read last looked, is not heard by a subscription made after it.
    const sent = lastReadAt.get(attempt);
    if (
      sent !== undefined &&
      signInMovedSince(auth, sent, attempt.press.userId)
    )
      askAgain();
    return unsubscribe;
  }, [attempt, auth, dataUpdatedAt, notConfirmed, queryClient, refetch]);
  const givenOnce = useRef(false);
  useEffect(() => {
    if (
      !given ||
      ownership.data !== "confirmed" ||
      givenOnce.current ||
      attempt === null ||
      originAttempt === null ||
      !attempt.press.operation.onOriginSignIn()
    )
      return;
    givenOnce.current = true;
    void queryClient.invalidateQueries({
      queryKey: authQueryKeys.hostOwnershipAll(),
    });
    void attempt.press.runtime.directory.refresh();
    attempt.press.onGiven(attempt.press.team);
  }, [attempt, given, originAttempt, ownership.data, queryClient]);
  return ownership;
}

function GiveLines(props: {
  readonly hostName: string;
  readonly teamLabel: string;
  readonly versionDiffers: boolean;
  readonly planError: string | null;
  readonly onRetryPlan: () => void;
  readonly notFinished: boolean;
  readonly startError: string | null;
}): ReactNode {
  return (
    <>
      {props.versionDiffers ? (
        <p className="text-ui-sm text-muted-foreground">
          {needsUpdateSubtitle(props.hostName)}
        </p>
      ) : null}
      {props.planError === null ? null : (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
        >
          <span className="min-w-0">{props.planError}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={props.onRetryPlan}
          >
            Retry
          </Button>
        </div>
      )}
      {props.notFinished ? (
        <p
          role="alert"
          className="text-ui-sm text-destructive"
          data-testid="team-give-not-finished"
        >
          {giveNotFinishedLine(props.teamLabel)}
        </p>
      ) : null}
      {props.startError === null ? null : (
        <p role="alert" className="text-ui-sm text-destructive">
          {props.startError}
        </p>
      )}
    </>
  );
}
