import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import {
  claimFailureText,
  useTeamComputerClaim,
} from "@/hooks/auth/use-team-computers";
import {
  giveNotFinishedLine,
  givingComputerLine,
  TEAM_CAN_CLAIM,
} from "@/components/settings/panels/team-give-copy";
import { useMayChangeTeamConfiguration } from "@/hooks/environment/use-may-change-team-configuration";
import { ClaimRunningWork } from "@/components/settings/team/claim-running-work";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Cloud, Laptop, Users } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV13,
} from "@traycer/protocol/host/environment-schemas";
import { moveAttemptUnderWay } from "@/lib/environment/move-in-progress";
import { OverviewCardDetailsLine } from "@/components/settings/details/overview-card-details-line";
import {
  isStaleLocalPick,
  localPickerRow,
  unresolvedSetupText,
} from "@/components/settings/environment/environment-picker-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  MoveProgressLine,
  type MoveProgress,
} from "@/components/settings/move/move-progress-line";
import { useLocalUpgradeCardShown } from "@/components/settings/move/one-plan/local-upgrade-card";
import type { OverviewCardLineProps } from "@/components/settings/environment/overview-card-line-props";
import {
  hostSettingsRowModel,
  type HostSettingsRowModel,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { readsHostBindingsFromPool } from "@/hooks/environment/use-host-environment-bindings-query";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import {
  useHostNegotiatedMethodVersions,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** A give whose start answered: the team it names and the line its receipt shows. */
export interface StartedGive {
  readonly environmentId: string;
  readonly teamId: string;
  readonly teamLabel: string;
  readonly line: string;
}

/** A give as the card shows it, whichever window started it. */
export interface CardGive {
  readonly kind: "giving" | "not_finished";
  readonly teamLabel: string;
}

/**
 * The give and claim receipt line. It is held above the card, because the owner
 * change restarts the computer and the card unmounts while the host is away.
 */
export interface OwnershipReceipt {
  readonly line: string | null;
  readonly show: (line: string) => void;
  readonly give: CardGive | null;
  readonly attemptSeen: (attemptId: string, give: StartedGive | null) => void;
  readonly giveMet: (give: StartedGive, attemptId: string) => void;
  readonly askAgain: string | null;
  readonly askedAgain: () => void;
}

/**
 * The person's act of opening this host's Overview, counted by the pick store
 * (`startFollow`): the rail follow writes only while no later act has
 * happened. Held above the card, because the card unmounts while the host's
 * reads fail and comes back with them.
 */
export interface RailFollowOwner {
  readonly hostId: string;
  /** This app's own computer, whose id alone a re-enrolment replaces. */
  readonly isLocalMachine: boolean;
  readonly act: number;
}

function EnvironmentKindIcon(props: {
  readonly kind: "local" | "personal" | "team";
}): ReactNode {
  if (props.kind === "local") {
    return (
      <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  if (props.kind === "team") {
    return (
      <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  return (
    <Cloud className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  );
}

/** The named host's Environment row on its Overview tab. */
export function HostOverviewSettingsCard(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV13 | null;
  readonly binding: EnvironmentHostBinding | null;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  readonly receipt: OwnershipReceipt;
  readonly railFollowRef: RefObject<RailFollowOwner | null>;
}): ReactNode {
  const canEdit = useCanEditConfiguration();
  const upgradeCardShown = useLocalUpgradeCardShown(props.hostId);
  const hostIds = useMemo(() => [props.hostId], [props.hostId]);
  const statusVersion =
    useHostNegotiatedMethodVersions(hostIds, "environment.status").get(
      props.hostId,
    ) ?? null;
  const model = hostSettingsRowModel(
    props.status,
    props.binding,
    props.hostName,
  );
  const teamOwner = props.owner?.kind === "team" ? props.owner : null;
  const give = useCardGive(props);
  const railPick =
    model.kind === "loading" || props.status === null
      ? null
      : settingsRailPick({
          model,
          hostId: props.hostId,
          hostName: props.hostName,
          status: props.status,
          version: statusVersion,
        });
  useMatchEnvironmentRail(
    props.hostId,
    props.isLocalMachine,
    railPick,
    props.railFollowRef,
  );
  if (model.kind === "loading" || props.status === null) {
    return (
      <>
        <SettingsRow
          row={HOST_OVERVIEW.definitions.settingsRow}
          control={
            <Skeleton
              className="h-7 w-[18ch]"
              role="status"
              aria-label="Reading"
            />
          }
        />
        <TransferReceipt value={props.receipt.line} />
      </>
    );
  }
  const lineProps = {
    client: props.client,
    hostId: props.hostId,
    hostName: props.hostName,
    status: props.status,
  };
  if (model.kind === "team" || teamOwner !== null) {
    return (
      <>
        <TeamOwnedHostSettingsRow
          {...lineProps}
          owner={teamOwner}
          binding={props.binding}
          fallback={model.kind === "team" ? model : null}
          isLocalMachine={props.isLocalMachine}
          canEdit={canEdit}
          onClaimed={props.receipt.show}
        />
        <TransferReceipt value={props.receipt.line} />
      </>
    );
  }
  if (model.kind === "progress") {
    return (
      <>
        <MoveProgressRow {...lineProps} progress={model.progress} />
        <TransferReceipt value={props.receipt.line} />
      </>
    );
  }

  return (
    <>
      <PersonalOrLocalHostSettingsRow
        lineProps={lineProps}
        setupText={unresolvedSetupText(props.status)}
        isLocal={model.value === "local"}
        upgradeCardShown={upgradeCardShown}
        canEdit={canEdit}
        give={give}
      />
      <GiveNotFinished line={give.notFinishedLine} />
      <TransferReceipt value={props.receipt.line} />
    </>
  );
}

function PersonalOrLocalHostSettingsRow(props: {
  readonly lineProps: OverviewCardLineProps;
  /** Where an unfinished setup stands, when it cannot yet say what the computer runs. */
  readonly setupText: string | null;
  readonly isLocal: boolean;
  readonly upgradeCardShown: boolean;
  readonly canEdit: boolean;
  readonly give: {
    readonly givingLine: string | null;
    readonly held: boolean;
  };
}): ReactNode {
  const { lineProps, setupText, isLocal, upgradeCardShown, canEdit, give } =
    props;
  const statusText =
    setupText ??
    (isLocal
      ? `Local · settings stay on ${lineProps.hostName}`
      : (give.givingLine ?? "Personal"));
  const showMoveButton = !(isLocal && upgradeCardShown);
  let control: ReactNode = null;
  if (showMoveButton && isLocal) {
    control = (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={give.held || !canEdit}
        data-testid="host-environment-move-personal"
        onClick={() =>
          openMoveDialog({
            hostId: lineProps.hostId,
            from: "local",
            to: { kind: "personal" },
          })
        }
      >
        Move to Personal…
      </Button>
    );
  } else if (showMoveButton) {
    control = (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={give.held || !canEdit}
        data-testid="host-environment-move-to"
        onClick={() =>
          openMoveDialog({
            hostId: lineProps.hostId,
            from: "personal",
            to: null,
          })
        }
      >
        Move to…
      </Button>
    );
  }
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <EnvironmentKindIcon kind={isLocal ? "local" : "personal"} />
            <span>{statusText}</span>
            <OverviewCardDetailsLine {...lineProps} />
          </div>
        }
        control={control}
      />
    </div>
  );
}

function MoveProgressRow(
  props: OverviewCardLineProps & { readonly progress: MoveProgress },
): ReactNode {
  const { progress, ...lineProps } = props;
  return (
    <SettingsRow
      row={HOST_OVERVIEW.definitions.settingsRow}
      status={
        <div className="flex flex-wrap items-center gap-1">
          <MoveProgressLine {...lineProps} progress={progress} />
          {progress.kind === "move_stopped" ? (
            <OverviewCardDetailsLine {...lineProps} />
          ) : null}
        </div>
      }
      control={
        <FixedSettingsSource
          value={
            movingRunsPersonal(progress, props.status)
              ? "Personal"
              : props.hostName
          }
        />
      }
    />
  );
}

/** The give the status itself shows under way or stopped. */
function statusGive(status: EnvironmentStatusResponseV13 | null): {
  readonly kind: CardGive["kind"];
  readonly attemptId: string;
  readonly environmentId: string;
} | null {
  if (status === null || status.move?.target?.kind !== "team") return null;
  const { attemptId, state, target } = status.move;
  const { environmentId } = target;
  if (moveAttemptUnderWay(status))
    return { kind: "giving", attemptId, environmentId };
  return state === "needs_person"
    ? { kind: "not_finished", attemptId, environmentId }
    : null;
}

function useCardGive(card: {
  readonly status: EnvironmentStatusResponseV13 | null;
  readonly hostName: string;
  readonly owner: HostOwnerPrincipal | null;
  readonly receipt: OwnershipReceipt;
}): {
  readonly givingLine: string | null;
  readonly notFinishedLine: string | null;
  readonly held: boolean;
} {
  const status = card.owner?.kind === "team" ? null : card.status;
  const shown = statusGive(status);
  const named = useListedGive(shown?.environmentId ?? null, card.hostName);
  const attemptId = status?.move?.attemptId ?? null;
  const underWay = shown?.kind === "giving" ? named : null;
  const { attemptSeen, give: followed } = card.receipt;
  useEffect(() => {
    if (attemptId !== null) attemptSeen(attemptId, underWay);
  }, [attemptId, underWay, attemptSeen]);
  const give = cardGive(status, named, followed);
  const giving = give?.kind === "giving";
  return {
    givingLine: giving ? givingComputerLine(give.teamLabel) : null,
    notFinishedLine:
      give === null || giving ? null : giveNotFinishedLine(give.teamLabel),
    held: giving || (status !== null && moveAttemptUnderWay(status)),
  };
}

function cardGive(
  status: EnvironmentStatusResponseV13 | null,
  named: StartedGive | null,
  followed: CardGive | null,
): CardGive | null {
  const shown = statusGive(status);
  if (shown !== null && named !== null)
    return { kind: shown.kind, teamLabel: named.teamLabel };
  return status?.move?.target?.kind === "personal" ? null : followed;
}

function useListedGive(
  environmentId: string | null,
  hostName: string,
): StartedGive | null {
  const environments = useEnvironmentListQuery(environmentId !== null);
  const team = environments.data?.environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  return useMemo(
    () => (team === undefined ? null : startedGive(hostName, team)),
    [hostName, team],
  );
}

function TeamOwnedHostSettingsRow(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV11;
  readonly owner: Extract<HostOwnerPrincipal, { readonly kind: "team" }> | null;
  readonly binding: EnvironmentHostBinding | null;
  readonly fallback: Extract<
    HostSettingsRowModel,
    { readonly kind: "team" }
  > | null;
  readonly isLocalMachine: boolean;
  readonly canEdit: boolean;
  readonly onClaimed: (receipt: string) => void;
}): ReactNode {
  const teamLabel = props.owner?.name ?? props.fallback?.label ?? "Team";
  return (
    <div className="shrink-0" data-testid="host-settings-source">
      <SettingsRow
        row={HOST_OVERVIEW.definitions.settingsRow}
        status={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <EnvironmentKindIcon kind="team" />
            <span>{teamLabel}</span>
            <OverviewCardDetailsLine
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              status={props.status}
            />
          </div>
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!props.canEdit}
              data-testid="host-environment-move-to"
              onClick={() =>
                openMoveDialog({
                  hostId: props.hostId,
                  from: "team",
                  to: null,
                })
              }
            >
              Move to…
            </Button>
            {props.isLocalMachine &&
            props.owner !== null &&
            props.binding !== null ? (
              <ClaimLocalTeamComputer
                environmentId={props.binding.environment.environmentId}
                hostId={props.hostId}
                hostName={props.hostName}
                onClaimed={props.onClaimed}
              />
            ) : null}
          </div>
        }
      />
    </div>
  );
}

function ClaimLocalTeamComputer(props: {
  readonly environmentId: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly onClaimed: (receipt: string) => void;
}): ReactNode {
  const mayClaim = useMayChangeTeamConfiguration(props.environmentId);
  const [open, setOpen] = useState(false);
  const mutation = useTeamComputerClaim(props.environmentId, () => {
    props.onClaimed(
      "This computer is now yours. The team can no longer run work on it.",
    );
    setOpen(false);
  });
  if (!mayClaim) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          mutation.reset();
          setOpen(true);
        }}
      >
        Claim this computer
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!mutation.isPending) setOpen(next);
        }}
      >
        <DialogContent className="w-full sm:max-w-prose">
          <DialogHeader>
            <DialogTitle>Claim {props.hostName}?</DialogTitle>
            <DialogDescription>
              This computer will become yours. The team will lose access to it.
            </DialogDescription>
          </DialogHeader>
          <ClaimRunningWork
            hostId={props.hostId}
            environmentId={props.environmentId}
          />
          {claimFailureText(mutation.error) === null ? null : (
            <p role="alert" className="text-ui-sm text-destructive">
              {claimFailureText(mutation.error)}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(props.hostId)}
            >
              {mutation.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="team-computer-claim-progress"
                  variant={undefined}
                />
              ) : null}
              Claim this computer
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Keep the settings value in the same control while a move progress row holds it. */
function FixedSettingsSource(props: { readonly value: string }): ReactNode {
  return (
    <Select value={props.value} disabled>
      <TooltipWrapper
        label={props.value}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <span className="max-w-full">
          <SelectTrigger
            size="sm"
            aria-label="Environment"
            className="max-w-[40vw] sm:max-w-64"
          >
            <SelectValue />
          </SelectTrigger>
        </span>
      </TooltipWrapper>
      <SelectContent align="end">
        <SelectItem value={props.value}>
          <span className="truncate">{props.value}</span>
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

function startedGive(
  hostName: string,
  team: EnvironmentDescriptorV11,
): StartedGive {
  return {
    environmentId: team.environmentId,
    teamId: team.ownerId,
    teamLabel: team.label,
    line: `${hostName} now belongs to ${team.label}. ${TEAM_CAN_CLAIM}`,
  };
}

function railFollowKey(pick: EnvironmentPick): string {
  if (pick.kind === "local") {
    return `${environmentPickValue(pick)}:${pick.hostName}`;
  }
  return environmentPickValue(pick);
}

function railFollowOwner(
  railFollowRef: RefObject<RailFollowOwner | null>,
  hostId: string,
  isLocalMachine: boolean,
): RailFollowOwner {
  const held = railFollowRef.current;
  if (held !== null && held.hostId === hostId) return held;
  if (held !== null && held.isLocalMachine && isLocalMachine) {
    const replaced = { ...held, hostId };
    railFollowRef.current = replaced;
    return replaced;
  }
  const opened = {
    hostId,
    isLocalMachine,
    act: useSettingsEnvironmentPickStore.getState().startFollow(),
  };
  railFollowRef.current = opened;
  return opened;
}

function useMatchEnvironmentRail(
  hostId: string,
  isLocalMachine: boolean,
  pick: EnvironmentPick | null,
  railFollowRef: RefObject<RailFollowOwner | null>,
): void {
  const followPick = useSettingsEnvironmentPickStore(
    (state) => state.followPick,
  );
  const current = useSettingsEnvironmentPickStore(
    (state) => state.pick ?? state.defaultPick,
  );
  const nextKey = pick === null ? null : railFollowKey(pick);
  const currentKey = railFollowKey(current);
  const onOwnLocalPick = current.kind === "local" && current.hostId === hostId;
  const held = useRef<string | null>(null);
  useEffect(() => {
    const owner = railFollowOwner(railFollowRef, hostId, isLocalMachine);
    if (pick === null || nextKey === null) return;
    if (pick.kind === "personal" && onOwnLocalPick) return;
    if (held.current === nextKey) return;
    held.current = nextKey;
    if (nextKey === currentKey) return;
    followPick(owner.act, pick);
  }, [
    hostId,
    isLocalMachine,
    pick,
    nextKey,
    currentKey,
    onOwnLocalPick,
    followPick,
    railFollowRef,
  ]);
}

function selectableLocalPick(
  hostId: string,
  hostName: string,
  status: EnvironmentStatusResponseV11,
  version: NegotiatedMethodVersion,
): EnvironmentPick | null {
  const pick: EnvironmentPick = { kind: "local", hostId, hostName };
  const row = localPickerRow({ hostId, name: hostName }, status, version);
  const stale = isStaleLocalPick(
    pick,
    {
      localRows: row === null ? [] : [row],
      defaultPick: PERSONAL_PICK,
    },
    new Map([[hostId, status]]),
  );
  return stale ? null : pick;
}

function movingRunsPersonal(
  progress: Extract<HostSettingsRowModel, { kind: "progress" }>["progress"],
  status: EnvironmentStatusResponseV11,
): boolean {
  return progress.kind === "moving" && localRowCohort(status).kind === "none";
}

function settingsRailPick(input: {
  readonly model: Exclude<HostSettingsRowModel, { kind: "loading" }>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV11;
  readonly version: NegotiatedMethodVersion;
}): EnvironmentPick | null {
  const { model, hostId, hostName, status, version } = input;
  if (model.kind === "team") {
    return { kind: "team", environmentId: model.environmentId };
  }
  if (model.kind === "progress") {
    return movingRunsPersonal(model.progress, status)
      ? PERSONAL_PICK
      : selectableLocalPick(hostId, hostName, status, version);
  }
  return model.value === "local"
    ? selectableLocalPick(hostId, hostName, status, version)
    : PERSONAL_PICK;
}

/** A failed read shows nothing. Pending reads reserve the control. */
export function HostOverviewSettingsCardSlot(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostName: string;
  readonly usable: boolean;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  readonly receipt: OwnershipReceipt;
  readonly onReturn: () => void;
  readonly shownFromRow: boolean;
}): ReactNode {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const status = useEnvironmentStatusRead(
    props.client,
    props.hostId,
    props.usable,
  );
  const bindingSupport = useHostMethodSupport(
    props.hostId,
    readsHostBindingsFromPool()
      ? "environment.binding.read"
      : "environment.host.read",
  );
  const binding = useEnvironmentHostReadQuery(
    props.client,
    props.hostId,
    props.usable && bindingSupport === true,
  );
  const hidden =
    !props.usable ||
    props.client === null ||
    props.hostId === null ||
    status.supported === false ||
    status.isError ||
    (bindingSupport === false && binding.kind !== "own_settings") ||
    binding.kind === "failed" ||
    (binding.kind === "binding" && binding.query.isError);
  const wasHidden = useRef(hidden);
  const { onReturn } = props;
  useEffect(() => {
    if (wasHidden.current && !hidden) onReturn();
    wasHidden.current = hidden;
  }, [hidden, onReturn]);
  const railFollowRef = useOverviewOpening();
  const { hostId, shownFromRow, isLocalMachine } = props;
  useEffect(() => {
    if (hostId !== null && !shownFromRow)
      railFollowOwner(railFollowRef, hostId, isLocalMachine);
  }, [hostId, shownFromRow, isLocalMachine, railFollowRef]);
  if (hidden) return null;
  return (
    <HostOverviewSettingsCard
      key={JSON.stringify([props.hostId, userId])}
      client={props.client}
      hostId={props.hostId}
      hostName={props.hostName}
      status={status.data}
      binding={binding.kind === "binding" ? (binding.query.data ?? null) : null}
      owner={props.owner}
      isLocalMachine={props.isLocalMachine}
      receipt={props.receipt}
      railFollowRef={railFollowRef}
    />
  );
}

function GiveNotFinished(props: { readonly line: string | null }): ReactNode {
  return props.line === null ? null : (
    <p
      role="status"
      className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      data-testid="host-settings-card-give-not-finished"
    >
      {props.line}
    </p>
  );
}

function TransferReceipt(props: { readonly value: string | null }): ReactNode {
  return props.value === null ? null : (
    <p role="status" className="text-ui-sm">
      {props.value}
    </p>
  );
}

const HostOverviewOpeningContext =
  createContext<RefObject<RailFollowOwner | null> | null>(null);

function useOverviewOpening(): RefObject<RailFollowOwner | null> {
  const own = useRef<RailFollowOwner | null>(null);
  return useContext(HostOverviewOpeningContext) ?? own;
}

export function HostOverviewOpening(props: {
  readonly children: ReactNode;
}): ReactNode {
  const opening = useRef<RailFollowOwner | null>(null);
  return (
    <HostOverviewOpeningContext value={opening}>
      {props.children}
    </HostOverviewOpeningContext>
  );
}
