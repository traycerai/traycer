import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  claimFailureText,
  useTeamComputerClaim,
} from "@/hooks/auth/use-team-computers";
import {
  TeamGiveDialog,
  type GiveAnswer,
} from "@/components/settings/panels/team-give-dialog";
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
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV13,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { moveAttemptUnderWay } from "@/lib/environment/move-in-progress";
import { OverviewCardDetailsLine } from "@/components/settings/details/overview-card-details-line";
import {
  isStaleLocalPick,
  localPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  MoveProgressLine,
  type MoveProgress,
} from "@/components/settings/move/move-progress-line";
import type { OverviewCardLineProps } from "@/components/settings/environment/overview-card-line-props";
import {
  LocalSwitchSession,
  StopSharingSession,
  type LocalSwitchHold,
} from "@/components/settings/move/stop-sharing-session";
import {
  hostSettingsRowModel,
  offeredSharingGeneration,
  type HostSettingsRowModel,
  type HostSettingsRowOption,
  type LocalSwitchOffer,
} from "@/components/settings/panels/host-overview-settings-card-model";
import {
  LOCAL_CLEANUP_PENDING_LINE,
  SWITCHING_TO_LOCAL_LINE,
} from "@/components/settings/move/switch-to-local-copy";
import { useHostQuery } from "@/hooks/host/use-host-query";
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
import {
  useHostMethodSupport,
  useHostMethodSchemaVersion,
} from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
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
  /**
   * Takes a give's start as it is sent, and its answer whenever it comes: a
   * started give waits here for its team to own the computer. Returns the
   * release its dialog calls once it is gone; a failure answered after that
   * is shown here, once.
   */
  readonly giveSent: (
    give: StartedGive,
    answer: Promise<GiveAnswer>,
  ) => () => void;
  /**
   * The followed give where the status does not say it: still open, or ended
   * unfinished by an owner read.
   */
  readonly give: CardGive | null;
  /**
   * The status shows this attempt, so a give ended before it is no longer the
   * card's to say. `give` is the attempt when it is a give under way: it is
   * followed here, unless one already is.
   */
  readonly attemptSeen: (attemptId: string, give: StartedGive | null) => void;
  /** A give dialog met its own team's give, started elsewhere: shows that give in its place. */
  readonly giveMet: (give: StartedGive, attemptId: string) => void;
  /**
   * The team environment whose give ended unfinished while `giveMet`'s dialog
   * showed it: its give dialog opens again, saying so, until `askedAgain`.
   */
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

/** The named host's settings place, above the Overview's tabs. */
export function HostOverviewSettingsCard(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly status: EnvironmentStatusResponseV14 | null;
  readonly binding: EnvironmentHostBinding | null;
  readonly owner: HostOwnerPrincipal | null;
  readonly isLocalMachine: boolean;
  /** A sandbox switches to Local; it never stops sharing as a computer does. */
  readonly isSandbox: boolean;
  readonly receipt: OwnershipReceipt;
  readonly railFollowRef: RefObject<RailFollowOwner | null>;
}): ReactNode {
  const openMoveSheet = useMoveSheetStore((state) => state.openSheet);
  const hostIds = useMemo(() => [props.hostId], [props.hostId]);
  const statusVersion =
    useHostNegotiatedMethodVersions(hostIds, "environment.status").get(
      props.hostId,
    ) ?? null;
  const teamOwner = props.owner?.kind === "team" ? props.owner : null;
  const offer = useLocalSwitchOffer(
    props.client,
    props.hostId,
    readsLocalSwitchOffer(props.status, teamOwner !== null),
  );
  const model = hostSettingsRowModel(
    props.status,
    props.binding,
    { name: props.hostName, isSandbox: props.isSandbox },
    offer,
  );
  const [stopSheet, setStopSheet] = useStopSheet(model, teamOwner, offer);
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
  if (model.kind === "local_switch") {
    return (
      <>
        <LocalSwitchRow state={model.state} />
        <TransferReceipt value={props.receipt.line} />
      </>
    );
  }
  return (
    <>
      <div className="shrink-0" data-testid="host-settings-source">
        <SettingsRow
          row={HOST_OVERVIEW.definitions.settingsRow}
          status={
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{give.givingLine ?? model.description}</span>
              <OverviewCardDetailsLine {...lineProps} />
            </div>
          }
          control={
            <EnvironmentSourceControl
              client={props.client}
              hostId={props.hostId}
              hostName={props.hostName}
              status={props.status}
              owner={props.owner}
              currentEnvironmentId={
                props.binding?.environment.environmentId ?? null
              }
              receipt={props.receipt}
              value={model.value}
              options={model.options}
              held={give.held}
              onChoose={(option) => {
                if (option.action === "move") {
                  openMoveSheet({
                    hostId: props.hostId,
                    hostName: props.hostName,
                  });
                } else if (option.action === "stop_sharing") {
                  setStopSheet({ localSwitch: null });
                } else if (option.action === "switch_to_local") {
                  const sharingGeneration = offeredSharingGeneration(offer);
                  if (sharingGeneration !== null)
                    setStopSheet({
                      localSwitch: {
                        sharingGeneration,
                        localOperationId: null,
                      },
                    });
                }
              }}
            />
          }
        />
      </div>
      <SourceSheets
        client={props.client}
        hostId={props.hostId}
        hostName={props.hostName}
        sheet={stopSheet}
        offer={offer}
        onOperation={(localOperationId) =>
          setStopSheet((sheet) =>
            sheet === null || sheet.localSwitch === null
              ? sheet
              : { localSwitch: { ...sheet.localSwitch, localOperationId } },
          )
        }
        onClose={() => setStopSheet(null)}
      />
      <SettingsNotice
        line={model.notice}
        testId="host-settings-card-local-switch-stopped"
      />
      <SettingsNotice
        line={give.notFinishedLine}
        testId="host-settings-card-give-not-finished"
      />
      <TransferReceipt value={props.receipt.line} />
    </>
  );
}

interface StopSheet {
  /**
   * Non-null for a sandbox's Switch to Local: the arrangement it ends, and
   * the operation its presses record (null before the first).
   */
  readonly localSwitch: {
    readonly sharingGeneration: number;
    readonly localOperationId: string | null;
  } | null;
}

/**
 * A switch to Local the sandbox reports under way. Its source still shows
 * Personal, which keeps the sandbox until authn commits the switch, and
 * nothing says it is done until the sandbox's status does.
 */
function LocalSwitchRow(props: {
  readonly state: Extract<
    HostSettingsRowModel,
    { kind: "local_switch" }
  >["state"];
}): ReactNode {
  return (
    <SettingsRow
      row={HOST_OVERVIEW.definitions.settingsRow}
      status={
        <span
          className="flex flex-wrap items-center gap-x-2 gap-y-1"
          data-testid="host-settings-local-switch"
        >
          {props.state === "fencing"
            ? SWITCHING_TO_LOCAL_LINE
            : LOCAL_CLEANUP_PENDING_LINE}
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
        </span>
      }
      control={<FixedSettingsSource value="Personal" />}
    />
  );
}

/** The sheet the source opened: a computer's Stop, or a sandbox's switch. */
function SourceSheets(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly sheet: StopSheet | null;
  readonly offer: SandboxLocalSwitchOffer | null;
  readonly onOperation: (localOperationId: string | null) => void;
  readonly onClose: () => void;
}): ReactNode {
  const held = props.sheet?.localSwitch ?? null;
  const offered = held === null ? null : heldLocalSwitch(held, props.offer);
  const localSwitch: LocalSwitchHold | null =
    offered === null ? null : { ...offered, onOperation: props.onOperation };
  const onOpenChange = (open: boolean): void => {
    if (!open) props.onClose();
  };
  return (
    <>
      <StopSharingSession
        client={props.client}
        hostId={props.hostId}
        hostName={props.hostName}
        open={props.sheet !== null && props.sheet.localSwitch === null}
        onOpenChange={onOpenChange}
      />
      {localSwitch === null ? null : (
        <LocalSwitchSession
          client={props.client}
          hostId={props.hostId}
          hostName={props.hostName}
          localSwitch={localSwitch}
          open
          onOpenChange={onOpenChange}
        />
      )}
    </>
  );
}

/**
 * Only a host in an environment, not a team's, is asked, and not while a
 * switch is under way or done; a stopped switch may be tried again.
 */
function readsLocalSwitchOffer(
  status: EnvironmentStatusResponseV14 | null,
  teamOwned: boolean,
): boolean {
  if (teamOwned || status === null) return false;
  const state = status.localSwitch?.state;
  return (
    (state === undefined || state === "failed") &&
    localRowCohort(status).kind !== "local"
  );
}

/**
 * The open sheet's switch while the sandbox still offers it, with the
 * arrangement a retry ends as the re-read offer names it. A withdrawn offer
 * keeps the sheet only for its own operation, which the sandbox names while
 * it holds it (a `choices_missing` retry); otherwise the sheet goes.
 */
function heldLocalSwitch(
  held: NonNullable<StopSheet["localSwitch"]>,
  offer: SandboxLocalSwitchOffer | null,
): NonNullable<StopSheet["localSwitch"]> | null {
  const sharingGeneration = offeredSharingGeneration(offer);
  if (sharingGeneration !== null) return { ...held, sharingGeneration };
  const ownOperation =
    held.localOperationId !== null &&
    offer?.localOperationId === held.localOperationId;
  return ownOperation ? held : null;
}

/**
 * Which sheet the source opened, held while it is open so a re-read offer
 * never turns a Switch to Local into a computer's Stop. A sheet the row no
 * longer offers is let go, not hidden, or it would open again when the row
 * next offers its choice: the row left its choice (a switch under way, a
 * move, a team), or a switch lost its offer.
 */
function useStopSheet(
  model: HostSettingsRowModel,
  teamOwner: HostOwnerPrincipal | null,
  offer: SandboxLocalSwitchOffer | null,
): readonly [StopSheet | null, Dispatch<SetStateAction<StopSheet | null>>] {
  const [stopSheet, setStopSheet] = useState<StopSheet | null>(null);
  if (stopSheet === null) return [null, setStopSheet];
  const withdrawn =
    model.kind !== "select" ||
    teamOwner !== null ||
    (stopSheet.localSwitch !== null &&
      heldLocalSwitch(stopSheet.localSwitch, offer) === null);
  if (!withdrawn) return [stopSheet, setStopSheet];
  setStopSheet(null);
  return [null, setStopSheet];
}

const EMPTY_PARAMS = {};

/** The offer, with the switch the sandbox holds open, if any. */
type SandboxLocalSwitchOffer = LocalSwitchOffer & {
  readonly localOperationId: string | null;
};

/**
 * The sandbox's own answer to whether its owner, the caller, may switch it to
 * Local now (`environment.host.read@1.2`). A host below 1.2 offers nothing.
 */
function useLocalSwitchOffer(
  client: HostClient<HostRpcRegistry>,
  hostId: string,
  enabled: boolean,
): SandboxLocalSwitchOffer | null {
  const version = useHostMethodSchemaVersion(hostId, "environment.host.read");
  const supported =
    version !== null && version.major === 1 && version.minor >= 2;
  const read = useHostQuery<HostRpcRegistry, "environment.host.read">({
    cacheKeyIdentity: undefined,
    client,
    method: "environment.host.read",
    params: EMPTY_PARAMS,
    requiredHostMethodVersion: () => ({
      method: "environment.host.read",
      version: { major: 1, minor: 2 },
    }),
    options: { enabled: enabled && supported, refetchOnWindowFocus: false },
  });
  if (!enabled || !supported || read.data === undefined) return null;
  return {
    canSwitchToLocal: read.data.canSwitchToLocal === true,
    sharingGeneration: read.data.sharingGeneration,
    localOperationId: read.data.localSwitch?.localOperationId ?? null,
  };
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

/**
 * The give the card shows, and follows when no window here started it, in the
 * card's lines.
 */
function useCardGive(card: {
  readonly status: EnvironmentStatusResponseV13 | null;
  readonly hostName: string;
  readonly owner: HostOwnerPrincipal | null;
  readonly receipt: OwnershipReceipt;
}): {
  readonly givingLine: string | null;
  readonly notFinishedLine: string | null;
  /** An attempt is under way, whatever it is: the choice waits for its end. */
  readonly held: boolean;
} {
  // A team's computer shows its owner, whatever its last attempt says.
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

/**
 * The status says the give while it names one under way or stopped, by the
 * name the environment list has for its team. Otherwise the followed give
 * does, so a record cleared before its ending is known still reads as under
 * way. A status that names a Move shows no give.
 */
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

/** The give to a team's environment, as the environment list names it; null until it does. */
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
  readonly onClaimed: (receipt: string) => void;
}): ReactNode {
  return (
    <SettingsRow
      row={HOST_OVERVIEW.definitions.settingsRow}
      status={
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            {props.owner === null
              ? props.fallback?.description
              : `This computer belongs to ${props.owner.name}.`}
          </span>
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
          <FixedSettingsSource
            value={props.owner?.name ?? props.fallback?.label ?? "Team"}
          />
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

/** Keep the settings value in the same control while it cannot be changed. */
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
          <EnvironmentOptionLabel label={props.value} detail={null} />
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

interface EnvironmentSourceSelectProps {
  readonly value: HostSettingsRowOption["value"];
  readonly options: readonly HostSettingsRowOption[];
  /**
   * An attempt under way, whatever it is, holds the choice: nothing it could
   * offer can work until it ends. Only the select is held; a give dialog open
   * beside it stays.
   */
  readonly held: boolean;
  readonly onChoose: (option: HostSettingsRowOption) => void;
}

function EnvironmentSourceControl(
  props: EnvironmentSourceSelectProps & {
    readonly client: HostClient<HostRpcRegistry>;
    readonly hostId: string;
    readonly hostName: string;
    readonly status: EnvironmentStatusResponseV13;
    readonly owner: HostOwnerPrincipal | null;
    readonly currentEnvironmentId: string | null;
    readonly receipt: OwnershipReceipt;
  },
): ReactNode {
  const planVersion = useHostMethodSchemaVersion(
    props.hostId,
    "environment.move.plan",
  );
  const mayTransfer = props.owner?.kind === "user" && planVersion?.major === 2;
  return mayTransfer ? (
    <TeamEnvironmentSourceControl {...props} />
  ) : (
    <EnvironmentSourceSelect
      {...props}
      teams={[]}
      onChooseTeam={() => undefined}
    />
  );
}

function TeamEnvironmentSourceControl(
  props: EnvironmentSourceSelectProps & {
    readonly client: HostClient<HostRpcRegistry>;
    readonly hostId: string;
    readonly hostName: string;
    readonly status: EnvironmentStatusResponseV13;
    readonly currentEnvironmentId: string | null;
    readonly receipt: OwnershipReceipt;
  },
): ReactNode {
  const environments = useEnvironmentListQuery(true);
  const teams = (environments.data?.environments ?? []).filter(
    (environment) =>
      environment.ownerKind === "organization" &&
      mayChangeConfiguration(configurationRoleOf(environment)),
  );
  const [chosen, setChosen] = useState<EnvironmentDescriptorV11 | null>(null);
  const { askAgain, askedAgain, giveMet } = props.receipt;
  const selected =
    chosen ?? teams.find((team) => team.environmentId === askAgain) ?? null;
  const shown = statusGive(props.status);
  const closeDialog = (): void => {
    setChosen(null);
    askedAgain();
  };
  return (
    <>
      {environments.isError ? (
        <TeamReadFailed
          message="Couldn't load teams."
          onRetry={() => void environments.refetch()}
        />
      ) : null}
      <EnvironmentSourceSelect
        {...props}
        teams={teams}
        onChooseTeam={setChosen}
      />
      {selected === null ? null : (
        <TeamGiveDialog
          key={selected.environmentId}
          client={props.client}
          hostId={props.hostId}
          hostName={props.hostName}
          currentEnvironmentId={props.currentEnvironmentId}
          team={selected}
          giveUnderWay={
            shown?.kind === "giving" &&
            shown.environmentId === selected.environmentId
              ? shown.attemptId
              : null
          }
          openedUnfinished={chosen === null}
          onClose={closeDialog}
          onSent={(team, answer) => {
            setChosen(team);
            askedAgain();
            return props.receipt.giveSent(
              startedGive(props.hostName, team),
              answer,
            );
          }}
          onGiveMet={(attemptId) => {
            setChosen(null);
            giveMet(startedGive(props.hostName, selected), attemptId);
          }}
          onGiven={(team) => {
            props.receipt.show(startedGive(props.hostName, team).line);
            closeDialog();
          }}
        />
      )}
    </>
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

function EnvironmentSourceSelect(
  props: EnvironmentSourceSelectProps & {
    readonly teams: readonly EnvironmentDescriptorV11[];
    readonly onChooseTeam: (team: EnvironmentDescriptorV11) => void;
  },
): ReactNode {
  const current = props.options.find((option) => option.value === props.value);
  if (props.held)
    return <FixedSettingsSource value={current?.label ?? props.value} />;
  return (
    <Select
      value={props.value}
      onValueChange={(value) => {
        const team = props.teams.find(
          (item) => `team:${item.environmentId}` === value,
        );
        if (team !== undefined) {
          props.onChooseTeam(team);
          return;
        }
        const option = props.options.find((item) => item.value === value);
        if (option === undefined || value === props.value) return;
        props.onChoose(option);
      }}
    >
      <TooltipWrapper
        label={current === undefined ? null : current.label}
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
        {props.teams.map((team) => (
          <SelectItem
            key={team.environmentId}
            value={`team:${team.environmentId}`}
          >
            <EnvironmentOptionLabel
              label={team.label}
              detail="Use this computer for the team"
            />
          </SelectItem>
        ))}
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <EnvironmentOptionLabel
              label={option.label}
              detail={option.detail}
            />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function EnvironmentOptionLabel(props: {
  readonly label: string;
  readonly detail: string | null;
}): ReactNode {
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span className="truncate">{props.label}</span>
      {props.detail === null ? null : (
        <span className="text-ui-xs text-muted-foreground in-data-[slot=select-trigger]:hidden">
          {props.detail}
        </span>
      )}
    </span>
  );
}

/**
 * The rail follows a resolved source. A loading row and a failed read pass
 * null and leave the dropdown where the person put it.
 */
function railFollowKey(pick: EnvironmentPick): string {
  if (pick.kind === "local") {
    return `${environmentPickValue(pick)}:${pick.hostName}`;
  }
  return environmentPickValue(pick);
}

/**
 * The follow's owner for this host, counting the Overview's opening as an act
 * when this host's Overview has none yet: the Overview has just opened. A
 * host id that goes null and comes back as the same host is the same opening,
 * and so is this computer's id replaced by a re-enrolment while its Overview
 * stays open: only this computer's id is ever replaced.
 */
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

/**
 * Writes the host's source into the rail once per source. A stale Local pick
 * arrives as null and is never written. The write lands only while the
 * Overview's opening is still the person's newest act (`followPick`), so a
 * source that answers late never replaces a pick made after the Overview
 * opened, and a write the person did not make leaves the follow going.
 *
 * This host's own Local pick turning into Personal is not written here: the
 * pick upkeep makes that change (`EnvironmentPickUpkeep`), and keeps this host
 * shown under Personal when it moved there.
 */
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

/**
 * A Local pick the Environment dropdown would keep. One it would drop
 * (`isStaleLocalPick`: no Local row, or a row that needs an update) is not
 * written. The stopped-move row still shows the computer's name; the rail
 * stays where it is, because Personal is not what that row shows.
 */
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

/**
 * A running move shows Personal as the source only once no plane is the
 * computer's own any more: until then its own settings are the ones in use,
 * and its Local row is the only place they can be reached.
 */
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
  if (model.kind === "local_switch") return null;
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
  readonly isSandbox: boolean;
  readonly receipt: OwnershipReceipt;
  /** The card shows again after a time it could not: the host is back. */
  readonly onReturn: () => void;
  /**
   * Settings shows the host from its account row while it still places it
   * (`SettingsHostScope.shownFromRow`).
   */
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
  // The opening is counted here, even while the card is hidden: a pick made
  // before the card first shows is the person's newer act. Not for a host
  // Settings shows from its account row while it still places it: that
  // opening is the entry's own, and counting it would refuse the entry's
  // environment follow.
  const railFollowRef = useOverviewOpening();
  const { hostId } = props;
  const { shownFromRow, isLocalMachine } = props;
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
      isSandbox={props.isSandbox}
      receipt={props.receipt}
      railFollowRef={railFollowRef}
    />
  );
}

function SettingsNotice(props: {
  readonly line: string | null;
  readonly testId: string;
}): ReactNode {
  return props.line === null ? null : (
    <p
      role="status"
      className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      data-testid={props.testId}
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

/** The opening held above the page's remount, or this card's own outside one. */
function useOverviewOpening(): RefObject<RailFollowOwner | null> {
  const own = useRef<RailFollowOwner | null>(null);
  return useContext(HostOverviewOpeningContext) ?? own;
}

/**
 * Holds the Overview's opening above the page's per-host remount
 * (`HostSettingsPanel` keys the page by host), so the card under a new key
 * still meets the opening: a re-enrolment's new id keeps it, and a gap with
 * no host does not start a new one.
 */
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
