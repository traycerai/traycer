import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentMoveOutcomeAnswer } from "@traycer/protocol/host/environment/move-contracts";
import {
  TEAM_TRANSFER_DISCLOSURE,
  TEAM_TRANSFER_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  giveNotFinishedLine,
  TEAM_TRANSFER_NOT_CONFIRMED,
} from "@/components/settings/panels/team-give-copy";
import { answeredThisOpening } from "@/components/settings/move/answered-this-opening";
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
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

// Until `done`, the outcome is `environment.status@1.3`'s `move` on that read's own
// poll; `done` is reported only after a fresh authn read on the confirming sign-in
// shows the computer in the team. A status naming another attempt counts only after the start.
// `onStarted` fires once the start answers that the give is under way.
export function TeamGiveDialog(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly currentEnvironmentId: string | null;
  readonly team: EnvironmentDescriptorV11;
  readonly onClose: () => void;
  readonly onStarted: (team: EnvironmentDescriptorV11) => void;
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
  const [notFinished, setNotFinished] = useState(false);
  const originAttempt = shownGiveAttempt(
    attempt,
    props.hostId,
    team.environmentId,
  );
  const { given, ended, reread } = useGiveAttempt(props.client, originAttempt);
  const ownership = useGiveOwnership(attempt, originAttempt, given);

  const settle = (
    answer: EnvironmentMoveOutcomeAnswer,
    press: GivePress,
  ): void => {
    if (answer.state === "needs_person" || answer.state === "not_found") {
      setNotFinished(true);
      return;
    }
    press.onStarted(press.team);
    // `done` reads like `running` through the status. The re-read cancels one in flight,
    // so every answer after `startedAt` was asked after the start.
    setAttempt({ attemptId: answer.attemptId, startedAt: Date.now(), press });
    reread();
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
      onStarted: props.onStarted,
      onGiven: props.onGiven,
    };
    setAttempt(null);
    setNotFinished(false);
    start.mutate(
      {
        hostId: props.hostId,
        target,
        planHash,
        keyChoices: [],
        personal: null,
      },
      {
        onSuccess: (result) => {
          if (
            result.kind === "sign_in_changed" ||
            !press.operation.onOriginSignIn()
          )
            return;
          if (result.kind === "started") settle(result.outcome, press);
          else {
            setNotFinished(true);
            void plan.refetch().catch(ignoreError);
          }
        },
      },
    );
  };

  const giving =
    start.isPending ||
    (originAttempt !== null && !given && !ended) ||
    (originAttempt !== null && ownership.isFetching);
  const startError = start.isError ? start.error.message : null;
  const ownershipNotConfirmed =
    originAttempt !== null && ownership.data === "not_confirmed";
  // A refused read keeps the last plan in the cache; it is not confirmed again.
  // Nor is a plan or refusal cached before this opening's own read answered.
  const { shownPlan, planError } = answeredPlanRead(plan);
  const versionDiffers =
    shownPlan !== undefined &&
    shownPlan.disclosureVersion !== TEAM_TRANSFER_DISCLOSURE_VERSION;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !giving) props.onClose();
      }}
    >
      <DialogContent className="w-full sm:max-w-prose">
        <DialogHeader>
          <DialogTitle>
            Use {props.hostName} for {team.label}?
          </DialogTitle>
          <DialogDescription>
            The team will own this computer. Any Admin or Editor of the team can
            claim it as their own. Traycer restarts once on this computer.
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-ui-sm">
          {TEAM_TRANSFER_DISCLOSURE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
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
            redialHostForRetry(props.hostId);
            void plan.refetch().catch(ignoreError);
          }}
          notFinished={notFinished || ended}
          startError={
            ownershipNotConfirmed ? TEAM_TRANSFER_NOT_CONFIRMED : startError
          }
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={giving}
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

/** The plan or refusal this opening's read answered; neither before it answers. */
function answeredPlanRead<Plan>(plan: {
  readonly data: Plan | undefined;
  readonly error: { readonly message: string } | null;
  readonly isFetchedAfterMount: boolean;
  readonly isFetching: boolean;
}): {
  readonly shownPlan: Plan | undefined;
  readonly planError: string | null;
} {
  if (!answeredThisOpening(plan))
    return { shownPlan: undefined, planError: null };
  return plan.error === null
    ? { shownPlan: plan.data, planError: null }
    : { shownPlan: undefined, planError: plan.error.message };
}

interface GivePress {
  readonly runtime: HostRuntimeBinding<HostRpcRegistry>;
  readonly operation: EnvironmentCloud;
  readonly userId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly team: EnvironmentDescriptorV11;
  readonly onStarted: (team: EnvironmentDescriptorV11) => void;
  readonly onGiven: (team: EnvironmentDescriptorV11) => void;
}

interface GiveAttempt {
  readonly attemptId: string;
  readonly startedAt: number;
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

function useGiveAttempt(
  client: HostClient<HostRpcRegistry>,
  attempt: GiveAttempt | null,
): { readonly given: boolean; readonly ended: boolean; reread: () => void } {
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    cacheKeyIdentity: undefined,
    client: attempt?.press.client ?? client,
    method: "environment.status",
    params: {},
    options: { enabled: attempt !== null, poll: true },
  });
  const move = status.data?.move ?? null;
  const own =
    attempt !== null && move?.attemptId === attempt.attemptId ? move : null;
  const notHeld =
    attempt !== null &&
    own === null &&
    status.data !== undefined &&
    status.dataUpdatedAt > attempt.startedAt;
  return {
    given: own?.state === "done",
    ended: own?.state === "needs_person" || notHeld,
    reread: () => void status.refetch().catch(ignoreError),
  };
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
