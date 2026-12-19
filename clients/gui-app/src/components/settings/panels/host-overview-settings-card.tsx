import type { QueryKey } from "@tanstack/react-query";
import { useHostOverviewPageContext } from "@/components/settings/hosts/host-overview-page-context";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import {
  claimFailureText,
  useTeamComputerClaim,
} from "@/hooks/auth/use-team-computers";
import {
  giveNotFinishedLine,
  givingComputerLine,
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
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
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
import {
  type EnvironmentHostRead,
  useEnvironmentHostReadQuery,
} from "@/hooks/environment/use-environment-host-read-query";
import { useInventoryAnswer } from "@/components/settings/panels/use-overview-inventory";
import {
  hostEnvironmentBindingQueryKey,
  readsHostBindingsFromPool,
} from "@/hooks/environment/use-host-environment-bindings-query";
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
import {
  type ConfirmedMove,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

/** A give as the card shows it, from the computer's own status. */
export interface CardGive {
  readonly kind: "giving" | "not_finished";
  readonly teamLabel: string;
}

/**
 * The claim receipt line. It is held above the card, because the owner change
 * restarts the computer and the card unmounts while the host is away.
 */
export interface OwnershipReceipt {
  readonly line: string | null;
  readonly show: (line: string) => void;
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
  readonly status: EnvironmentStatusResponseV14 | null;
  readonly binding: EnvironmentHostBinding | null;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  readonly receipt: OwnershipReceipt;
  readonly railFollowRef: RefObject<RailFollowOwner | null>;
  readonly bindingCurrent?: () => boolean;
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
  useMatchEnvironmentRail({
    hostId: props.hostId,
    isLocalMachine: props.isLocalMachine,
    pick: railPick,
    status: props.status,
    bindingCurrent: props.bindingCurrent,
    railFollowRef: props.railFollowRef,
  });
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
function statusGive(status: EnvironmentStatusResponseV14 | null): {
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
  readonly status: EnvironmentStatusResponseV14 | null;
  readonly owner: HostOwnerPrincipal | null;
}): {
  readonly givingLine: string | null;
  readonly notFinishedLine: string | null;
  readonly held: boolean;
} {
  const status = card.owner?.kind === "team" ? null : card.status;
  const shown = statusGive(status);
  const teamLabel = useListedTeamLabel(shown?.environmentId ?? null);
  const give =
    shown !== null && teamLabel !== null
      ? { kind: shown.kind, teamLabel }
      : null;
  const giving = give?.kind === "giving";
  return {
    givingLine: giving ? givingComputerLine(give.teamLabel) : null,
    notFinishedLine:
      give === null || giving ? null : giveNotFinishedLine(give.teamLabel),
    held: giving || (status !== null && moveAttemptUnderWay(status)),
  };
}

function useListedTeamLabel(environmentId: string | null): string | null {
  const environments = useEnvironmentListQuery(environmentId !== null);
  return (
    environments.data?.environments.find(
      (environment) => environment.environmentId === environmentId,
    )?.label ?? null
  );
}

function TeamOwnedHostSettingsRow(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14;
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

function railFollowKey(pick: EnvironmentPick): string {
  if (pick.kind === "local") {
    return `${environmentPickValue(pick)}:${pick.hostName}`;
  }
  return environmentPickValue(pick);
}

// CloudPageFrame remounts the Overview on a configuration change. The
// destination and press survive that boundary. A different host, a newer act
// or the account transition that ends the press must never inherit it.
function confirmedOverviewMove(hostId: string): ConfirmedMove | null {
  const { confirmedMove, pick, acts, moveActs } =
    useSettingsEnvironmentPickStore.getState();
  return confirmedMove?.hostId === hostId &&
    confirmedMove.configuration === pick &&
    confirmedMove.act === acts &&
    moveActs.get(hostId) === acts
    ? confirmedMove
    : null;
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
  // Restoring the Overview after reload is not a new choice over a
  // pending move. Let the move's own status reader decide its destination.
  const picks = useSettingsEnvironmentPickStore.getState();
  const waiting = picks.pendingMoves.some(
    ({ move, act }) => move.hostId === hostId && act === picks.acts,
  );
  const opened = {
    hostId,
    isLocalMachine,
    act:
      waiting || confirmedOverviewMove(hostId) !== null
        ? picks.acts
        : picks.startFollow(),
  };
  railFollowRef.current = opened;
  return opened;
}

// The owner label can change before the binding. At the committed
// generation the binding must identify the exact destination. A later
// generation belongs to another move and can follow normally.
function holdConfirmedMove(
  owner: RailFollowOwner,
  pick: EnvironmentPick,
  status: EnvironmentStatusResponseV14 | null,
  bindingCurrent: (() => boolean) | undefined,
): boolean {
  const confirmed = confirmedOverviewMove(owner.hostId);
  if (confirmed === null) return false;
  if (
    owner.act !== confirmed.act ||
    status === null ||
    status.moveDestination !== null
  )
    return true;
  const generation = status.sharingGeneration;
  if (generation === null || generation < confirmed.commitGeneration)
    return true;
  if (
    pick.kind !== "local" &&
    (status.principal?.kind !== pick.kind || !bindingCurrent?.())
  )
    return true;
  if (
    generation === confirmed.commitGeneration &&
    environmentPickValue(pick) !== environmentPickValue(confirmed.configuration)
  )
    return true;
  useSettingsEnvironmentPickStore.setState({ confirmedMove: null });
  return false;
}

function useMatchEnvironmentRail(input: {
  readonly hostId: string;
  readonly isLocalMachine: boolean;
  readonly pick: EnvironmentPick | null;
  readonly status: EnvironmentStatusResponseV14 | null;
  readonly bindingCurrent: (() => boolean) | undefined;
  readonly railFollowRef: RefObject<RailFollowOwner | null>;
}): void {
  const {
    hostId,
    isLocalMachine,
    pick,
    status,
    bindingCurrent,
    railFollowRef,
  } = input;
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
  const preview = useHostOverviewPageContext()?.isStillLocalViewedFromPersonal;
  useEffect(() => {
    // Personal owns the rail until the person explicitly opens Local.
    if (preview) return;
    const owner = railFollowOwner(railFollowRef, hostId, isLocalMachine);
    if (pick === null || nextKey === null) return;
    if (
      useSettingsEnvironmentPickStore
        .getState()
        .pendingMoves.some(
          ({ move, act }) => move.hostId === hostId && act === owner.act,
        )
    )
      return;
    if (holdConfirmedMove(owner, pick, status, bindingCurrent)) return;
    if (pick.kind === "personal" && onOwnLocalPick) return;
    if (held.current === nextKey) return;
    held.current = nextKey;
    if (nextKey === currentKey) return;
    followPick(owner.act, pick);
  }, [
    hostId,
    isLocalMachine,
    pick,
    status,
    bindingCurrent,
    nextKey,
    currentKey,
    onOwnLocalPick,
    followPick,
    preview,
    railFollowRef,
  ]);
}

function selectableLocalPick(
  hostId: string,
  hostName: string,
  status: EnvironmentStatusResponseV14,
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
  status: EnvironmentStatusResponseV14,
): boolean {
  return progress.kind === "moving" && localRowCohort(status).kind === "none";
}

function settingsRailPick(input: {
  readonly model: Exclude<HostSettingsRowModel, { kind: "loading" }>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14;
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

function confirmedRailBindingSubject(
  confirmed: ConfirmedMove | null,
  hostId: string | null,
  userId: string | null,
  status: EnvironmentStatusResponseV14 | null,
): {
  readonly key: QueryKey;
  readonly subject: string | null;
  readonly generation: number | null;
} {
  const generation = status?.sharingGeneration ?? null;
  if (
    confirmed === null ||
    hostId === null ||
    confirmed.hostId !== hostId ||
    userId === null ||
    status === null ||
    status.sharingGeneration === null ||
    status.sharingGeneration < confirmed.commitGeneration ||
    status.moveDestination !== null
  ) {
    return { key: [], subject: null, generation };
  }
  return {
    key: hostEnvironmentBindingQueryKey(hostId, userId),
    subject: JSON.stringify([userId, confirmed.act, status.sharingGeneration]),
    generation: status.sharingGeneration,
  };
}

// A later status can beat the binding from the previous generation. Start
// the exact computer's binding read after that status, including on the pool.
function useConfirmedRailBinding(
  hostId: string | null,
  userId: string | null,
  status: EnvironmentStatusResponseV14 | null,
  placement: EnvironmentHostRead,
): (() => boolean) | undefined {
  const confirmed = useSettingsEnvironmentPickStore(
    (state) => state.confirmedMove,
  );
  const { key, subject, generation } = confirmedRailBindingSubject(
    confirmed,
    hostId,
    userId,
    status,
  );
  const answer = useInventoryAnswer(
    key,
    placement.kind === "binding" ? placement.query : null,
    subject,
  );
  if (answer === null || answer.data.hostId !== hostId) return undefined;
  const binding = answer.data;
  if (
    "sharingGeneration" in binding &&
    typeof binding.sharingGeneration === "number" &&
    binding.sharingGeneration !== generation
  )
    return undefined;
  return answer.isCurrent;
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
  const bindingCurrent = useConfirmedRailBinding(
    props.hostId,
    userId,
    status.data,
    binding,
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
  const railFollowRef = useOverviewOpening();
  const preview = useHostOverviewPageContext()?.isStillLocalViewedFromPersonal;
  const { hostId, shownFromRow, isLocalMachine } = props;
  useEffect(() => {
    if (hostId !== null && !shownFromRow && !preview)
      railFollowOwner(railFollowRef, hostId, isLocalMachine);
  }, [hostId, shownFromRow, preview, isLocalMachine, railFollowRef]);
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
      bindingCurrent={bindingCurrent}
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
