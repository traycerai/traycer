import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildMoveReview,
  destinationLabel,
  type MoveReviewDestination,
} from "@/components/settings/move/one-plan/move-review-model";
import { GIVE_RESTARTS_ONCE } from "@/components/settings/panels/team-give-copy";
import { computerNeedsConnection } from "@/lib/environment/computer-needs-connection";
import {
  NEEDS_CONNECTION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  OnePlanMovePlacedElsewhereError,
  OnePlanMovePlanStaleError,
} from "@traycer-clients/shared/environment/one-plan-move";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import { toast } from "../../../shell/toast";
import { Note, rpc, type Remote } from "../../controls";
import type { AccountReads } from "../../accountReads";
import { useCell } from "../cell";
import type { HostState } from "../hosts/state";
import { useFleet } from "../inventory";
import {
  LeaveAccountsGroup,
  sayLeaveResults,
  sayLeaveResultsLater,
  useLeaveAccounts,
  type LeaveSignIn,
} from "./leave";
import {
  followComputer,
  hasActiveMove,
  type AccountMoves,
  type MovesState,
} from "./moves";
import {
  Failed,
  Loading,
  Step,
  useAsked,
  useKeptRemote,
  type Leave,
} from "./parts";
import {
  planFailureMessage,
  readMovePlan,
  type MoveReading,
} from "./reference/confirm";
import { leaveSignIns, supportsLeave } from "./reference/leave";
import type { MoveTarget } from "./reference/progress";
import {
  isIntoTeam,
  type ComputerSide,
  type MoveDestination,
  type MoveDirection,
} from "./reference/routes";
import { Review } from "./review";
import { sendMove } from "./send";

const SIGN_INS_STALE_NOTICE =
  "A sign-in expired before the move ran. Sign in again or skip it to continue.";
const LEAVE_PREVIEW_FAILED_MESSAGE =
  "Could not read provider sign-ins on this computer.";
const UNKNOWN_HOST_VERSION = "unknown";

/** What a refused move found out about where the computer is now. */
export type Relocated =
  /** Still where the review started, or nobody can say. */
  | "refused"
  /** On the same side and another environment: the plan must be read again. */
  | "reload"
  /** The sheet has gone on to another step. */
  | "moved";

type Plan =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly reading: MoveReading }
  | { readonly kind: "failed"; readonly message: string };

export interface PlannedProps {
  readonly host: HostState;
  readonly account: AccountReads;
  readonly moves: AccountMoves;
  readonly state: MovesState;
  readonly from: ComputerSide;
  readonly currentTeamId: string | null;
  readonly destination: MoveDestination;
  readonly direction: MoveDirection;
  /** The account's stored settings move without asking the computer. */
  readonly stored: boolean;
  /** The computer turned out to have moved before this plan was read. */
  readonly relocated: boolean;
  readonly leave: Leave;
  readonly signIn: LeaveSignIn | null;
  readonly onRelocate: (
    startedOn: string | null,
    always: boolean,
  ) => Promise<Relocated>;
  readonly onSending: (sending: boolean) => void;
  readonly onLost: (target: MoveTarget) => void;
  readonly onClose: () => void;
}

/** Reads one move's plan, reviews it with the person and sends it. */
export function Planned({
  host,
  account,
  moves,
  state,
  from,
  currentTeamId,
  destination,
  direction,
  stored,
  relocated,
  leave,
  signIn,
  onRelocate,
  onSending,
  onLost,
  onClose,
}: PlannedProps) {
  const { hostId, name, remote } = host;
  const fleet = useFleet();
  const environments = useCell(fleet.environments);
  const [plan, setPlan] = useState<Plan>({ kind: "loading" });
  const [stale, setStale] = useState(relocated);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const open = useRef(true);
  const rereadStale = useRef(false);
  const reloaded = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const leaving = direction === "personal_to_local" && !stored;
  const kept = useKeptRemote(remote);
  const leaver = leaving ? kept : null;
  const personal = usePersonalAccounts(leaver);
  const accounts = useLeaveAccounts(leaver);

  const targetTeamId = destination.kind === "team" ? destination.teamId : null;
  const load = async () => {
    setPlan({ kind: "loading" });
    for (;;) {
      try {
        if (!stored && remote === null)
          throw new Error("Could not read what this move changes.");
        const reading = await readMovePlan({
          cloud: account.cloud,
          remote: stored ? null : remote,
          hostId,
          direction,
          targetTeamId,
        });
        if (open.current) setPlan({ kind: "ready", reading });
        return;
      } catch (error) {
        if (!open.current) return;
        if (
          error instanceof OnePlanMovePlanStaleError &&
          !rereadStale.current
        ) {
          rereadStale.current = true;
          setStale(true);
          continue;
        }
        if (error instanceof OnePlanMovePlacedElsewhereError) {
          const next = await onRelocate(error.sourceEnvironmentId, false);
          if (!open.current || next === "moved") return;
          if (next === "reload" && !reloaded.current) {
            reloaded.current = true;
            setStale(true);
            continue;
          }
        }
        setPlan({ kind: "failed", message: planFailureMessage(error) });
        return;
      }
    }
  };
  const first = useRef(load);
  const readable = stored || remote !== null;
  const asked = useRef(false);
  useEffect(() => {
    first.current = load;
  });
  useEffect(() => {
    if (!readable || asked.current) return;
    asked.current = true;
    void first.current();
  }, [readable]);

  const rows = environments.data ?? [];
  const currentEnvironmentId =
    rows.find((row) =>
      from === "personal"
        ? row.kind === "personal"
        : row.kind === "team" && row.ownerId === currentTeamId,
    )?.environmentId ?? null;
  const targetTeam =
    rows.find((row) => row.kind === "team" && row.ownerId === targetTeamId) ??
    null;
  const teamLabel = targetTeam?.label ?? "Team";
  const reviewed = useMemo(
    (): MoveReviewDestination =>
      destination.kind === "team"
        ? { kind: "team", label: teamLabel }
        : destination,
    [destination, teamLabel],
  );
  const label = destinationLabel(reviewed);
  const review = useMemo(
    () =>
      plan.kind === "ready"
        ? buildMoveReview({
            plan: plan.reading.plan,
            hostName: name,
            destination: reviewed,
          })
        : null,
    [plan, name, reviewed],
  );
  const title = `Move ${name} to ${label}`;

  if (plan.kind === "failed")
    return (
      <Unread
        title={title}
        leave={leave}
        message={plan.message}
        onRetry={() => {
          if (!stored && remote === null) host.retry();
          void load();
        }}
      />
    );
  if (plan.kind === "loading" || review === null)
    return <ReadingPlan title={title} leave={leave} />;

  const { reading } = plan;
  const snapshot = reading.target.sourceSnapshot;
  const bound = snapshot?.bindingKind === from ? snapshot.environmentId : null;
  const sourceEnvironmentId =
    from === "local" ? null : (bound ?? currentEnvironmentId);
  const sourceMissing = from === "personal" && sourceEnvironmentId === null;
  if (sourceMissing && !sending && !environments.loading)
    return (
      <Unread
        title={title}
        leave={leave}
        message={planFailureMessage(environments.error)}
        onRetry={() => void environments.refresh()}
      />
    );

  const targetEnvironmentId =
    reading.plan.targetEnvironmentId ?? targetTeam?.environmentId ?? null;
  const profiles = personal.rows ?? [];
  const confirm = async () => {
    const { states } = accounts;
    const choices = leaving ? leaveSignIns(profiles, states) : [];
    setSending(true);
    onSending(true);
    setProblem(null);
    const submitted = accounts.submit(choices);
    const sent = await sendMove({
      moves,
      fleet,
      signal: account.signal,
      hostName: name,
      destination,
      destinationLabel: label,
      targetEnvironmentId,
      onLocal:
        leaver === null
          ? null
          : () =>
              void sayLeaveResultsLater(leaver, profiles, states).catch(
                () => undefined,
              ),
      confirm: {
        cloud: account.cloud,
        remote,
        hostId,
        hostVersion: host.option?.version || UNKNOWN_HOST_VERSION,
        reading,
        sourceEnvironmentId,
        profileMode: direction === "personal_to_local" ? "keep-personal" : null,
        profileSignIns: choices,
      },
    });
    if (sent.kind === "completed") {
      submitted.settle(sent.profileResults);
      toast({ message: `${name} is on ${label}`, tone: "success" });
      if (leaver !== null)
        sayLeaveResults(leaver, profiles, states, sent.profileResults);
    } else if (sent.kind !== "lost") submitted.giveBack();
    if (!open.current) return;
    setSending(false);
    onSending(false);
    switch (sent.kind) {
      case "completed":
        followComputer(fleet, hostId, destination.kind, targetEnvironmentId);
        onClose();
        return;
      case "lost":
        if (sent.target.commit?.known === true)
          followComputer(fleet, hostId, destination.kind, targetEnvironmentId);
        onLost(sent.target);
        return;
      case "stale":
        setStale(true);
        await load();
        return;
      case "placed": {
        setPlan({ kind: "loading" });
        const next = await onRelocate(
          snapshot?.environmentId ?? null,
          sent.reread,
        );
        if (!open.current || next === "moved") return;
        if (next === "reload") {
          setStale(true);
          await load();
          return;
        }
        setPlan(plan);
        setProblem(SETTINGS_REFUSED_MESSAGE);
        return;
      }
      case "sign_ins_stale":
        accounts.releaseStale(sent.staleSignIns);
        setProblem(SIGN_INS_STALE_NOTICE);
        return;
      case "conflict":
        setProblem(SETTINGS_REFUSED_MESSAGE);
        return;
      case "failed":
        setProblem(sent.message);
        return;
      case "busy":
        return;
    }
  };
  const intoTeam = isIntoTeam(direction);
  return (
    <Review
      review={review}
      side={destination.kind}
      stale={stale}
      error={problem}
      intoTeam={intoTeam}
      sending={sending}
      disabled={
        !sending &&
        (sourceMissing ||
          !personal.ready ||
          !readable ||
          hasActiveMove(state, hostId))
      }
      leave={leave}
      onConfirm={() => void confirm()}
    >
      {intoTeam && <Note>{GIVE_RESTARTS_ONCE}</Note>}
      {(intoTeam || direction === "team_to_local") && (
        <RunningWork
          remote={kept}
          environmentId={
            currentEnvironmentId ?? targetTeam?.environmentId ?? null
          }
        />
      )}
      {personal.failure !== null && (
        <Failed
          message={personal.failure}
          action="Retry"
          busy={sending}
          onRetry={personal.retry}
        />
      )}
      {leaver !== null && profiles.length > 0 && (
        <LeaveAccountsGroup
          remote={leaver}
          rows={profiles}
          accounts={accounts}
          signIn={signIn}
          busy={sending}
        />
      )}
    </Review>
  );
}

function ReadingPlan({ title, leave }: { title: string; leave: Leave }) {
  return (
    <Step title={title} leave={leave} locked={false} main={null} problem={null}>
      <Loading label="Reading what this move changes…" />
    </Step>
  );
}

function Unread({
  title,
  leave,
  message,
  onRetry,
}: {
  title: string;
  leave: Leave;
  message: string;
  onRetry: () => void;
}) {
  return (
    <Step title={title} leave={leave} locked={false} main={null} problem={null}>
      <Failed
        message={message}
        action="Try again"
        busy={false}
        onRetry={onRetry}
      />
    </Step>
  );
}

/** The provider accounts a computer leaving Personal may keep signed in. */
function usePersonalAccounts(remote: Remote | null) {
  const offers = remote !== null && supportsLeave(remote);
  const preview = useAsked(
    useMemo(
      () =>
        remote !== null && offers
          ? () =>
              rpc(remote, "environment.move.stopPreview", {
                profileMode: "keep-personal",
              })
          : null,
      [remote, offers],
    ),
  );
  const { error, loading, data, refetch } = preview;
  const ready = !offers || (data !== null && !loading);
  return {
    rows: ready ? (data?.personalProfiles ?? null) : null,
    ready,
    failure:
      error === null
        ? null
        : error instanceof HostRpcError && computerNeedsConnection(error)
          ? NEEDS_CONNECTION_MESSAGE.settings
          : LEAVE_PREVIEW_FAILED_MESSAGE,
    retry: useCallback(() => void refetch(), [refetch]),
  };
}

/** What a move that takes the computer from one team stops on it. */
function RunningWork({
  remote,
  environmentId,
}: {
  remote: Remote | null;
  environmentId: string | null;
}) {
  const { data, error } = useAsked(
    useMemo(
      () =>
        remote === null || environmentId === null
          ? null
          : () =>
              rpc(remote, "environment.previewLocalFacts", {
                environmentId,
                subject: { kind: "computer" },
              }),
      [remote, environmentId],
    ),
  );
  const chats = error === null ? (data?.activeTurns ?? null) : null;
  if (chats === 0) return null;
  // A count nobody has read is not 0.
  if (chats === null) return <Note>Running agents will stop.</Note>;
  return (
    <Note>
      {chats === 1
        ? "1 agent is running and will stop."
        : `${String(chats)} agents are running and will stop.`}
    </Note>
  );
}
