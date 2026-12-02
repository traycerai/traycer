import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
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
import {
  answerCount,
  answeredThisOpening,
} from "@/components/settings/move/answered-this-opening";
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
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { authQueryKeys } from "@/lib/query-keys";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { isMoveNotAwaiting } from "@traycer-clients/shared/environment/environment-move-flow";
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
  // The computer said no move waits, yet its status shows none running: the
  // refusal is all there is to show, with its Retry.
  const [nothingRunning, setNothingRunning] = useState(false);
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
    // so every answer past `answersBefore` was asked after the start.
    const answersBefore = reread();
    setAttempt({ attemptId: answer.attemptId, answersBefore, press });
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
            // Another give or move holding the computer is not this give
            // failing: the plan read again says which.
            if (result.kind !== "not_awaiting") setNotFinished(true);
            void plan.refetch().catch(ignoreError);
          }
        },
      },
    );
  };

  const startSent = start.isPending || originAttempt !== null;
  const elsewhere = !nothingRunning && underWayElsewhere(plan, startSent);
  const giving =
    start.isPending ||
    elsewhere ||
    ownGiveUnderWay(originAttempt, given || ended, ownership.isFetching);
  // Nothing of this dialog's own can be cancelled while it gives.
  const cancelHeld = giving && !elsewhere;
  const startError = giveStartError(
    originAttempt !== null && ownership.data === "not_confirmed",
    start.isError ? start.error.message : null,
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
        // Closing never cancels: a give under way goes on, and the Overview
        // shows its receipt.
        if (!open) props.onClose();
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
        {elsewhere ? (
          <MoveUnderWayWatch
            client={props.client}
            hostId={props.hostId}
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
 * give or move this dialog did not start holds it. Once that is seen running
 * and then not, the dialog closes: the card's own read shows where the
 * computer went. A first answer with none running is `onNothingRunning`.
 */
function MoveUnderWayWatch(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly onEnded: () => void;
  readonly onNothingRunning: () => void;
}): ReactNode {
  const { onEnded, onNothingRunning } = props;
  const { data } = useStatusReadFromNow(props.client, props.hostId);
  const state = data?.move?.state ?? null;
  const running = state === "running" || state === "retry";
  const seenRunning = useRef(false);
  useEffect(() => {
    if (data === null) return;
    if (running) {
      seenRunning.current = true;
      return;
    }
    if (seenRunning.current) onEnded();
    else onNothingRunning();
  }, [data, running, onEnded, onNothingRunning]);
  return null;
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
  readonly onStarted: (team: EnvironmentDescriptorV11) => void;
  readonly onGiven: (team: EnvironmentDescriptorV11) => void;
}

interface GiveAttempt {
  readonly attemptId: string;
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
    if (!press.operation.onOriginSignIn()) return "sign_in_changed";
    const era = press.runtime.auth.currentAuthEra();
    if (era.identity !== press.userId) return "sign_in_changed";
    try {
      const result = await press.runtime.auth.readHostOwnership(
        press.hostId,
        era,
      );
      if (!press.operation.onOriginSignIn()) return "sign_in_changed";
      return result.kind === "ok" &&
        result.host.hostId === press.hostId &&
        result.host.owner.kind === "team" &&
        result.host.owner.id === press.team.ownerId
        ? "confirmed"
        : "not_confirmed";
    } catch {
      return press.operation.onOriginSignIn()
        ? "not_confirmed"
        : "sign_in_changed";
    }
  };
}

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
): {
  readonly given: boolean;
  readonly ended: boolean;
  /** Reads the status again; returns the answers it had taken before. */
  reread: () => number;
} {
  const entry = {
    cacheKeyIdentity: undefined,
    client: attempt?.press.client ?? client,
    method: "environment.status",
    params: {},
  } as const;
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    ...entry,
    options: { enabled: attempt !== null, poll: true },
  });
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">(
    entry,
  );
  const answers = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => answerCount(queryClient, hash),
  );
  const move = status.data?.move ?? null;
  const own =
    attempt !== null && move?.attemptId === attempt.attemptId ? move : null;
  const notHeld =
    attempt !== null &&
    own === null &&
    status.data !== undefined &&
    answers > attempt.answersBefore;
  return {
    given: own?.state === "done",
    ended: own?.state === "needs_person" || notHeld,
    reread: () => {
      const before = answerCount(queryClient, hash);
      void status.refetch().catch(ignoreError);
      return before;
    },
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
