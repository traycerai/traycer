import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { vanishedNoticeTitle } from "@/components/settings/host-scope/host-scope-status";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { placementAfterRefusal } from "@/components/settings/move/one-plan/move-placement";
import {
  hostSettingsCardState,
  statusDestination,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { moveAttemptUnderWay } from "@/lib/environment/move-in-progress";
import type { AccountReads } from "../../accountReads";
import { Note, Page, rpc } from "../../controls";
import { useSettings } from "../../frame";
import { HostUnreachable } from "../access";
import { useCell } from "../cell";
import { useHost, type HostState } from "../hosts/state";
import { useFleet } from "../inventory";
import type { LeaveSignIn } from "./leave";
import { LegacyMove } from "./legacy";
import {
  activeMove,
  refreshAfterMove,
  useMoves,
  type AccountMoves,
  type MovesState,
} from "./moves";
import { Failed, Loading, Notice, Step, useAsked, type Leave } from "./parts";
import { DestinationPicker } from "./picker";
import { readPlacement } from "./placement";
import { Planned, type Relocated } from "./planned";
import { Progress } from "./progress";
import type { HostBinding, MoveStatus, MoveTarget } from "./reference/progress";
import {
  moveDirectionOf,
  moveMode,
  type ComputerSide,
  type MoveDestination,
} from "./reference/routes";
import { StopSharing } from "./stop";

const UNNAMED_COMPUTER = "this computer";

/** Moves one computer's settings between Local, Personal and a team. */
export function MovePage({
  hostId,
  name,
  signIn,
}: {
  hostId: string;
  name: string;
  signIn: LeaveSignIn | null;
}) {
  const { computer, account, back } = useSettings();
  const { moves, state } = useMoves(computer);
  const host = useHost(hostId, name || UNNAMED_COMPUTER);
  // The sheet can be swiped away before a timer or an answer closes it.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const close = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    back();
  }, [back]);
  if (moves === null || account === null)
    return (
      <Page>
        <Note>Sample mode has no computer to ask about this.</Note>
      </Page>
    );
  return (
    <Move
      host={host}
      account={account}
      moves={moves}
      state={state}
      signIn={signIn}
      onClose={close}
    />
  );
}

interface MoveProps {
  readonly host: HostState;
  readonly account: AccountReads;
  readonly moves: AccountMoves;
  readonly state: MovesState;
  readonly signIn: LeaveSignIn | null;
  readonly onClose: () => void;
}

type Start =
  | { readonly kind: "side"; readonly side: ComputerSide }
  | { readonly kind: "progress"; readonly target: MoveTarget };

function Move(props: MoveProps) {
  const { host, state, onClose } = props;
  const { hostId } = host;
  const [following, setFollowing] = useState<MoveTarget | null>(
    () => activeMove(state, hostId)?.target ?? null,
  );
  const [start, setStart] = useState<Start | null>(null);
  const restart = useCallback(() => {
    setFollowing(null);
    setStart(null);
  }, []);
  if (following !== null)
    return (
      <Progress
        host={host}
        target={following}
        state={state}
        onAsksAgain={restart}
        onClose={onClose}
      />
    );
  if (start === null)
    return <Starting host={host} onStart={setStart} onClose={onClose} />;
  if (start.kind === "progress")
    return (
      <Progress
        host={host}
        target={start.target}
        state={state}
        onAsksAgain={restart}
        onClose={onClose}
      />
    );
  return <Session {...props} side={start.side} onFollow={setFollowing} />;
}

/** Where the computer's settings are, or the move already under way. */
function startOf(
  host: HostState,
  status: MoveStatus,
  binding: HostBinding,
  labelOf: (environmentId: string) => string | null,
): Start {
  const card = hostSettingsCardState(status);
  if (
    card.kind === "moving" ||
    card.kind === "move_stopped" ||
    moveAttemptUnderWay(status)
  ) {
    const staged = status.move?.target ?? null;
    const kind =
      status.moveDestination?.kind ??
      (staged?.kind === "team" ? "team" : "personal");
    return {
      kind: "progress",
      target: {
        hostId: host.hostId,
        hostName: host.name,
        destinationKind: kind,
        destinationLabel:
          kind === "local"
            ? "Local"
            : (statusDestination(status) ??
              (kind === "personal"
                ? "Personal"
                : staged?.kind === "team"
                  ? (labelOf(staged.environmentId) ?? "Team")
                  : "Team")),
        targetEnvironmentId:
          staged?.kind === "team" ? staged.environmentId : null,
        commit: null,
        movedCount: null,
      },
    };
  }
  if (localRowCohort(status).kind === "local")
    return { kind: "side", side: "local" };
  return {
    kind: "side",
    side:
      status.principal?.kind === "team" ||
      (binding.explicit && binding.environment.ownerKind === "organization") ||
      host.item?.owner?.kind === "team"
        ? "team"
        : "personal",
  };
}

function Starting({
  host,
  onStart,
  onClose,
}: {
  host: HostState;
  onStart: (start: Start) => void;
  onClose: () => void;
}) {
  const { environments } = useSettings();
  const { remote, phase } = host;
  const readable =
    remote !== null &&
    host.supports("environment.status") &&
    host.supports("environment.host.read");
  const read = useAsked(
    useMemo(
      () =>
        remote !== null && readable
          ? () =>
              Promise.all([
                rpc(remote, "environment.status", {}),
                rpc(remote, "environment.host.read", {}),
              ])
          : null,
      [remote, readable],
    ),
  );
  // What nobody can ask the computer, the account's lists still tell.
  const listed: ComputerSide | null =
    phase === "offline" || (remote !== null && !readable)
      ? host.item?.owner?.kind === "team"
        ? "team"
        : host.row?.isStillLocal === true
          ? "local"
          : "personal"
      : null;
  const known: Start | null =
    read.data !== null
      ? startOf(
          host,
          read.data[0],
          read.data[1],
          (id) => environments.list.find((row) => row.id === id)?.label ?? null,
        )
      : listed === null
        ? null
        : { kind: "side", side: listed };
  const latest = useRef(known);
  useEffect(() => {
    latest.current = known;
  });
  const ready = known !== null;
  useEffect(() => {
    if (ready && latest.current !== null) onStart(latest.current);
  }, [ready, onStart]);
  return (
    <Step
      title={`Move ${host.name}`}
      leave={{ label: "Not now", onPress: onClose }}
      locked={false}
      main={null}
      problem={null}
    >
      {read.error === null ? (
        <Loading label="Reading what this move changes…" />
      ) : (
        <Failed
          message="Could not read what this move changes."
          action="Try again"
          busy={read.loading}
          onRetry={() => void read.refetch()}
        />
      )}
    </Step>
  );
}

interface At {
  readonly from: ComputerSide;
  /** Set where only one destination is offered, so there is nothing to pick. */
  readonly fixed: MoveDestination | null;
  readonly picked: MoveDestination | null;
  /** The team a later read found the computer on. */
  readonly teamId: string | null;
  readonly relocated: boolean;
}

const PERSONAL: MoveDestination = { kind: "personal" };

/** Null while the computer has not said; its last answer stands after that. */
function useServes(host: HostState) {
  const { remote } = host;
  const now =
    remote === null
      ? null
      : {
          reads: remote.unaryVersion("host.effectiveSettings.read") !== null,
          executes: remote.unaryVersion("environment.move.execute") !== null,
        };
  const [last, setLast] = useState(now);
  if (
    now !== null &&
    (now.reads !== last?.reads || now.executes !== last.executes)
  )
    setLast(now);
  return now ?? last;
}

/** One opening of the move: where to, what it changes, and the send. */
function Session({
  host,
  account,
  moves,
  state,
  signIn,
  side,
  onFollow,
  onClose,
}: MoveProps & {
  readonly side: ComputerSide;
  readonly onFollow: (target: MoveTarget) => void;
}) {
  const fleet = useFleet();
  const registry = useCell(fleet.hosts);
  const { hostId, name } = host;
  const [at, setAt] = useState<At>({
    from: side,
    fixed: side === "local" ? PERSONAL : null,
    picked: null,
    teamId: null,
    relocated: false,
  });
  const [sending, setSending] = useState<"live" | "stored" | null>(null);
  const placementRead = useRef(false);
  const serves = useServes(host);
  const owner = host.item?.owner;
  const currentTeamId = at.teamId ?? (owner?.kind === "team" ? owner.id : null);
  const destination = at.fixed ?? at.picked;
  const direction =
    destination === null ? null : moveDirectionOf(at.from, destination);

  if (destination === null || direction === null)
    return (
      <DestinationPicker
        hostName={name}
        from={at.from}
        currentTeamId={at.from === "team" ? currentTeamId : null}
        onSelect={(picked) => setAt({ ...at, picked })}
        onClose={onClose}
      />
    );

  const mode =
    sending ??
    moveMode({
      direction,
      readsSnapshot: serves?.reads ?? null,
      executes: serves?.executes ?? null,
      away: host.phase === "offline",
    });
  const leaveAs = (otherwise: "Not now" | "Close"): Leave =>
    at.fixed === null
      ? { label: "Back", onPress: () => setAt({ ...at, picked: null }) }
      : { label: otherwise, onPress: onClose };

  if (mode === "legacy")
    return direction === "local_to_personal" ? (
      <LegacyMove
        host={host}
        account={account}
        onStarted={onFollow}
        onClose={onClose}
      />
    ) : (
      <StopSharing host={host} signIn={signIn} onClose={onClose} />
    );
  if (mode === "needs_update")
    return (
      <Step
        title={`Update ${name} to move`}
        leave={leaveAs("Close")}
        locked={false}
        main={null}
        problem={null}
      >
        <Note>{needsUpdateSubtitle(name)}</Note>
      </Step>
    );
  if (mode === "unreachable") {
    const vanished =
      registry.data !== null &&
      !registry.data.some((row) => row.hostId === hostId);
    return (
      <Step
        title={`Move ${name}`}
        leave={leaveAs("Close")}
        locked={false}
        main={null}
        problem={null}
      >
        {vanished ? (
          <Notice tone="warning">{vanishedNoticeTitle(name)}</Notice>
        ) : (
          <HostUnreachable target={host.target} />
        )}
      </Step>
    );
  }
  if (mode === "waiting")
    return (
      <Step
        title={`Move ${name}`}
        leave={leaveAs("Not now")}
        locked={false}
        main={null}
        problem={null}
      >
        <Loading label="Reading what this move changes…" />
      </Step>
    );

  const relocate = async (
    startedOn: string | null,
    always: boolean,
  ): Promise<Relocated> => {
    if (!always) {
      if (placementRead.current) return "refused";
      placementRead.current = true;
    }
    const placement = await readPlacement(fleet, account, hostId);
    if (placement.kind !== "placed") return "refused";
    const decision = placementAfterRefusal({
      placement,
      startedOn: { side: at.from, environmentId: startedOn },
      destination,
    });
    if (decision === "refuse") return "refused";
    void refreshAfterMove(fleet, hostId);
    const { side: from, teamId } = placement;
    if (decision === "picker") {
      setAt({ from, teamId, fixed: null, picked: null, relocated: false });
      return "moved";
    }
    setAt({ ...at, from, teamId, relocated: from !== at.from });
    return from === at.from ? "reload" : "moved";
  };
  return (
    <Planned
      key={`${direction}:${destination.kind === "team" ? destination.teamId : destination.kind}`}
      host={host}
      account={account}
      moves={moves}
      state={state}
      from={at.from}
      currentTeamId={currentTeamId}
      destination={destination}
      direction={direction}
      stored={mode === "stored"}
      relocated={at.relocated}
      leave={leaveAs("Not now")}
      signIn={signIn}
      onRelocate={relocate}
      onSending={(running) => setSending(running ? mode : null)}
      onLost={onFollow}
      onClose={onClose}
    />
  );
}
