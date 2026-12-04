import { useEnvironmentStatusPlacementLists } from "@/hooks/environment/use-environment-status-lifecycle";
import { refreshEnvironmentHostLists } from "@/hooks/environment/environment-host-list-key";
import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import { ChevronDown } from "lucide-react";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  isEnvironmentComputer,
  isStaleLocalPick,
  LOCAL_BADGE_TOOLTIP,
  movedLocalPickHostId,
  personalSubtitle,
  teamOwnsHost,
  type EnvironmentPickerModel,
  type LocalPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import {
  collisionLine,
  type HostNameCollision,
  type HostsRunningConfiguration,
} from "@/components/settings/environment/hosts-running-configuration-model";
import {
  useHostsRunningConfigurationRead,
  useHostsRunningPersonal,
} from "@/components/settings/environment/use-hosts-running-configuration";
import { EnvironmentPickerRow } from "@/components/settings/environment/environment-picker-row";
import {
  useInvitedTeamName,
  usePickedTeamLabel,
} from "@/components/settings/environment/team-pick-label";
import { TeamRows } from "@/components/settings/environment/team-rows";
import { useEnvironmentStatusModel } from "@/components/settings/environment/use-environment-status-model";
import {
  useHostScopeFor,
  usePersonalHostScope,
  WINDOW_HOST_SELECTION,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostListedOffline,
  unreachableNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import { InviteAcceptDialog } from "@/components/settings/members/invite-accept-dialog";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  configurationOf,
  environmentPickValue,
  leavesWithConfiguration,
  PERSONAL_PICK,
  type ConfigurationPick,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  useSettingsHostScopeStore,
  type SettingsHostSelection,
} from "@/stores/settings/settings-host-scope-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  useMoveSheetStore,
  type MoveSheetTarget,
} from "@/stores/settings/move-sheet-store";

type LocalPick = Extract<EnvironmentPick, { readonly kind: "local" }>;

/**
 * The model the Environment dropdown draws, from each computer's
 * `environment.status` (`isEnvironmentComputer`). Also keeps the window's
 * default pick current and turns a Local pick whose computer has answered
 * with no Local row into Personal: the store is what every Environment page
 * reads (`useEnvironmentPick`), and this is the one place that knows each
 * computer's state. Personal, not the window's default, because the default
 * can be another computer's Local row: a pick never changes to a different
 * computer by itself.
 *
 * The Local pick on screen (the person's, or the window's default when they
 * have none) whose computer moved to Personal (`movedLocalPickHostId`) is
 * returned as `moved` and left for {@link MovedPickCarry}, which turns it
 * into Personal with that computer still shown.
 */
function useEnvironmentPickerModel(scope: HostScope): {
  readonly picker: EnvironmentPickerModel;
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
  readonly moved: LocalPick | null;
} {
  const model = useEnvironmentStatusModel(scope);
  const pick = useSettingsEnvironmentPickStore((state) => state.pick);
  const shownDefault = useSettingsEnvironmentPickStore((state) =>
    state.pick === null && state.defaultHostId === scope.activeHostId
      ? state.defaultPick
      : null,
  );
  const setPickUnprompted = useSettingsEnvironmentPickStore(
    (state) => state.setPickUnprompted,
  );
  const setDefaultPick = useSettingsEnvironmentPickStore(
    (state) => state.setDefaultPick,
  );
  const statuses = model.statuses;
  const shown = pick ?? shownDefault;
  const moved =
    shown?.kind === "local" &&
    movedLocalPickHostId(shown, model.picker, statuses) !== null
      ? shown
      : null;
  const staleHostId =
    pick?.kind === "local" &&
    moved === null &&
    isStaleLocalPick(pick, model.picker, statuses)
      ? pick.hostId
      : null;
  const { defaultPick } = model.picker;
  const defaultMoved = pick === null && moved !== null;
  // Syncs host-reported state into the window's pick: the store is read by
  // pages that do not mount this hook.
  useEffect(() => {
    if (defaultMoved) return;
    setDefaultPick(defaultPick, scope.activeHostId);
  }, [defaultMoved, defaultPick, setDefaultPick, scope.activeHostId]);
  // Only the pick this render found stale: a newer pick is left alone.
  useEffect(() => {
    if (staleHostId === null) return;
    const current = useSettingsEnvironmentPickStore.getState().pick;
    if (current?.kind === "local" && current.hostId === staleHostId) {
      setPickUnprompted(PERSONAL_PICK);
    }
  }, [staleHostId, setPickUnprompted]);
  return { ...model, moved };
}

/** Personal's host list as the carry reads it. */
interface MovedPickList {
  /** The list has answered, or failed: anything but `loading`. */
  readonly answered: boolean;
  /** The list names the computer that moved. */
  readonly named: boolean;
}

/**
 * What the carry writes for a Local pick whose computer moved to Personal, or
 * `null` for nothing yet. A pure function of what is live when it is asked:
 *
 *  - A pending named entry wins while it is pending: nothing is written. One
 *    that lands has written its own pick, so the moved pick is no longer
 *    stored and nothing is written; one that is abandoned leaves it, and the
 *    carry applies.
 *  - Until Personal's list has answered, nothing is written, so whether the
 *    computer's status or the list answers first cannot change the result.
 *  - A pick the person has since changed, or a default no longer on this
 *    computer, is not the moved pick: nothing is written.
 *  - Otherwise the stored pick (or the window's default) becomes Personal,
 *    with the computer shown under Personal when the list names it. A
 *    computer the list does not name (hidden from this app) is not shown:
 *    Personal's own choice stands, as for a computer that left the account.
 */
function movedPickCarry(input: {
  readonly pendingHostId: string | null;
  readonly pick: EnvironmentPick | null;
  readonly defaultPick: EnvironmentPick;
  readonly moved: LocalPick;
  readonly list: MovedPickList;
}): {
  readonly onPick: boolean;
  readonly shown: SettingsHostSelection | null;
} | null {
  const { pendingHostId, pick, defaultPick, moved, list } = input;
  if (pendingHostId !== null || !list.answered) return null;
  const onPick = pick?.kind === "local" && pick.hostId === moved.hostId;
  const onDefault =
    pick === null &&
    defaultPick.kind === "local" &&
    defaultPick.hostId === moved.hostId;
  if (!onPick && !onDefault) return null;
  return {
    onPick,
    shown: list.named ? { hostId: moved.hostId, name: moved.hostName } : null,
  };
}

/**
 * The one site that writes the carry ({@link movedPickCarry}), reading the
 * pending entry and the pick from the stores at the moment it runs: the same
 * answer whatever woke it.
 */
function settleMovedPick(moved: LocalPick, list: MovedPickList): void {
  const picks = useSettingsEnvironmentPickStore.getState();
  const carry = movedPickCarry({
    pendingHostId: useSettingsHostScopeStore.getState().pendingHostId,
    pick: picks.pick,
    defaultPick: picks.defaultPick,
    moved,
    list,
  });
  if (carry === null) return;
  const { shown } = carry;
  if (shown !== null) {
    useSettingsHostScopeStore.setState((state) => ({
      hostByEnvironment: {
        ...state.hostByEnvironment,
        [environmentPickValue(PERSONAL_PICK)]: shown,
      },
    }));
  }
  if (carry.onPick) picks.setPickUnprompted(PERSONAL_PICK);
  else picks.setDefaultPick(PERSONAL_PICK, picks.defaultHostId);
}

/**
 * Turns the Local pick on screen whose computer moved to Personal into
 * Personal with that computer still shown (`settleMovedPick`). The decision
 * runs only in this effect, after a commit, and every wake is a render: the
 * status or Personal's list answering, and the pending entry changing
 * (requested, replaced, landed or abandoned). Never from inside a store's
 * notification, so a store passing through "no entry" while one entry
 * replaces another is never seen. A pick the person makes changes `pick`,
 * which remounts or unmounts this.
 *
 * Mounted by the dropdown and by the upkeep alike; the first to write wins
 * and the other then finds no moved pick to turn.
 */
function MovedPickCarry(props: { readonly pick: LocalPick }): ReactNode {
  const { hostId, hostName } = props.pick;
  const running = useHostsRunningPersonal(true);
  const answered = running.state !== "loading";
  const named = running.hosts.some((host) => host.hostId === hostId);
  // Wakes the decision only; the decision reads the pending entry live.
  const pendingHostId = useSettingsHostScopeStore(
    (state) => state.pendingHostId,
  );
  useEffect(() => {
    settleMovedPick({ kind: "local", hostId, hostName }, { answered, named });
  }, [answered, named, hostId, hostName, pendingHostId]);
  return null;
}

/**
 * A computer that is away and has not answered since the app opened, so its
 * own status is unknown, still has a row the person can pick: it says the
 * computer cannot be reached, offers no move, and its pages show it away.
 * Only while Personal's host list has answered without it (its settings have
 * not moved), and never for a team's computer.
 */
function awayPickerRows(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
  readonly localRows: readonly LocalPickerRow[];
  readonly running: HostsRunningConfiguration;
}): readonly LocalPickerRow[] {
  if (input.running.state !== "ready") return [];
  const runningIds = new Set(input.running.hosts.map((host) => host.hostId));
  return input.hosts
    .filter(
      (host) =>
        isEnvironmentComputer(host) &&
        !teamOwnsHost(host) &&
        (!host.connectable || hostListedOffline(host)) &&
        (input.statuses.get(host.hostId) ?? null) === null &&
        !runningIds.has(host.hostId) &&
        !input.localRows.some((row) => row.hostId === host.hostId),
    )
    .map((host) => ({
      kind: "local",
      hostId: host.hostId,
      name: host.name,
      subtitle: unreachableNoticeTitle(host),
      verb: null,
      needsUpdate: false,
      defaultsToLocal: false,
    }));
}

/**
 * The dropdown's pick upkeep for while the dropdown is not on screen: a phone
 * shows a section's page without the rail, and a running settings search
 * replaces the rail's list. Without it a Local pick whose computer has since
 * moved, or turned out to be a team's, would keep its page offering the move.
 * Mounted with every Settings page (`SettingsPanelForSection`); with the
 * dropdown on screen too, both write the same answer. A Local pick whose
 * computer moved to Personal is Personal with that computer still shown
 * ({@link MovedPickCarry}). A Local pick whose
 * computer the account's host lists, both read, no longer name is Personal on
 * the same page, and a computer chosen inside a configuration that they no
 * longer name is dropped, so the configuration opens with none chosen. This
 * holds for a pick or a computer restored after a reload too. On a team, a
 * computer chosen inside it is dropped too once the team's own list answers
 * without it, so the page shows the team (`leavesWithConfiguration`). An
 * offline computer, or a list that failed, keeps both.
 */
export function EnvironmentPickUpkeep(): ReactNode {
  const { moved } = useEnvironmentPickerModel(
    useHostScopeFor(WINDOW_HOST_SELECTION),
  );
  const removedHostId = usePersonalHostScope().vanishedHostId;
  useEffect(() => {
    if (removedHostId === null) return;
    const { pick, setPickUnprompted } =
      useSettingsEnvironmentPickStore.getState();
    if (pick?.kind === "local" && pick.hostId === removedHostId) {
      setPickUnprompted(PERSONAL_PICK);
    }
  }, [removedHostId]);
  const { hosts, listsResolved, listsFailed } = useHostOptions();
  const chosen = useSettingsHostScopeStore((state) => state.hostByEnvironment);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const pick = useEnvironmentPick();
  const pickEnvironment = environmentPickValue(pick);
  const pickHostId = chosen[pickEnvironment]?.hostId ?? null;
  useEffect(() => {
    if (!listsResolved || listsFailed) return;
    const listed = new Set(hosts.map((host) => host.hostId));
    const removed = Object.entries(chosen).filter(
      ([, host]) => host !== undefined && !listed.has(host.hostId),
    );
    if (removed.length === 0) return;
    // These lists judge this account's choices, as they stood when rendered:
    // a choice made since, or another account's, is not theirs to drop.
    if ((useAuthStore.getState().contextMetadata?.userId ?? null) !== userId) {
      return;
    }
    useSettingsHostScopeStore.setState((state) => {
      const hostByEnvironment = { ...state.hostByEnvironment };
      for (const [environment, host] of removed) {
        if (hostByEnvironment[environment]?.hostId === host?.hostId) {
          delete hostByEnvironment[environment];
        }
      }
      return { hostByEnvironment };
    });
  }, [hosts, listsResolved, listsFailed, chosen, userId]);
  const configuration = configurationOf(pick);
  return (
    <>
      {configuration !== null && pickHostId !== null ? (
        <SelectedComputerPlacementLists />
      ) : null}
      {moved === null ? null : (
        <MovedPickCarry key={moved.hostId} pick={moved} />
      )}
      {configuration !== null &&
      leavesWithConfiguration(configuration) &&
      pickHostId !== null ? (
        <LeftConfigurationUpkeep
          key={JSON.stringify([pickEnvironment, pickHostId])}
          configuration={configuration}
          environment={pickEnvironment}
          hostId={pickHostId}
        />
      ) : null}
    </>
  );
}

function SelectedComputerPlacementLists(): null {
  useEnvironmentStatusPlacementLists(true);
  return null;
}

/**
 * Drops the computer chosen inside `configuration` (`hostId`, kept under
 * `environment`) on one input only: the content of a successful answer of the
 * configuration's own list, given after this asked, that does not list it.
 * Mounted only while such a computer is chosen, so nothing is read otherwise.
 *
 * The answer is recognised as `useGoneConfiguration` recognises one: a
 * read's success (never a write into the cache) of the one query entry the
 * page reads, after a sample taken with
 * the read under way cancelled, so a reply carrying a list from before the
 * computer rejoined cannot count, and no timestamp, which an ask and a cached
 * answer can share within a millisecond. It is judged from that success's own
 * list, never from what the page derives: a failure, a refusal that withholds
 * the list, or a cached answer leaves the choice as it is.
 */
function LeftConfigurationUpkeep(props: {
  readonly configuration: ConfigurationPick;
  readonly environment: string;
  readonly hostId: string;
}): ReactNode {
  const { environment, hostId } = props;
  const read = useHostsRunningConfigurationRead(props.configuration, true);
  const { retry } = read.membership;
  const entryHash = read.listEntryHash;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (entryHash === null) return;
    const cache = queryClient.getQueryCache();
    // Cancelled and sampled in one step: nothing is in flight at the sample,
    // so a later success can only come from the read asked below.
    void cache.get(entryHash)?.cancel({ revert: true });
    const asked = cache.get(entryHash)?.state.dataUpdateCount ?? 0;
    const watching = cache.subscribe((event) => {
      if (
        event.query.queryHash !== entryHash ||
        event.type !== "updated" ||
        event.action.type !== "success" ||
        // A write into the cache (`setQueryData`) is no answer of the list.
        event.action.manual === true ||
        event.query.state.dataUpdateCount <= asked
      )
        return;
      const answer = cache.get<ConfigurationHostAnswer>(entryHash)?.state.data;
      // The answer as this app may show it, with its computer as it is now.
      if (
        answer === undefined ||
        answer
          .shown(readLocalHostIdSnapshot())
          .hosts.some((row) => row.hostId === hostId)
      )
        return;
      // This answer judges this account's choice as it stands now.
      if ((useAuthStore.getState().contextMetadata?.userId ?? null) !== userId)
        return;
      useSettingsHostScopeStore.setState((state) => {
        if (state.hostByEnvironment[environment]?.hostId !== hostId)
          return state;
        const hostByEnvironment = { ...state.hostByEnvironment };
        delete hostByEnvironment[environment];
        return { hostByEnvironment };
      });
    });
    retry();
    return watching;
  }, [entryHash, queryClient, retry, userId, environment, hostId]);
  return null;
}

/**
 * Settings ▸ Environment's dropdown: Personal, teams and invitations, then
 * computers running their own settings or still setting up.
 * The pick decides what every page below it
 * shows; it never changes which host this window works on.
 */
export function EnvironmentPicker(props: {
  readonly scope: HostScope;
}): ReactNode {
  const queryClient = useQueryClient();
  useEnvironmentStatusPlacementLists(true);
  const status = useEnvironmentPickerModel(props.scope);
  const running = useHostsRunningPersonal(true);
  const model: EnvironmentPickerModel = {
    ...status.picker,
    localRows: [
      ...status.picker.localRows,
      ...awayPickerRows({
        hosts: props.scope.hosts,
        statuses: status.statuses,
        localRows: status.picker.localRows,
        running,
      }),
    ],
  };
  const openAddHost = useAddHostDialogStore((state) => state.openDialog);
  // A default held on its moved computer (`moved`) is what the pages show
  // until the carry turns it, so the trigger names it too.
  const heldDefault = status.moved;
  const pick = useSettingsEnvironmentPickStore(
    (state) => state.pick ?? heldDefault ?? model.defaultPick,
  );
  const setPick = useSettingsEnvironmentPickStore((state) => state.setPick);
  const openMoveSheet = useMoveSheetStore((state) => state.openSheet);
  // Finish moving and Rename both continue on that host's Overview.
  const openHostOverview = (hostId: string): void => {
    carryViewedHostIntoSettingsScope(hostId);
    navigateToSettingsSection("host");
  };
  // Outside the menu, which unmounts its content as it closes on `Review`.
  const [reviewing, setReviewing] = useState<EnvironmentInvitation | null>(
    null,
  );
  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) refreshEnvironmentHostLists(queryClient, true);
        }}
      >
        <EnvironmentPickerTrigger
          pick={pick}
          row={model.localRows.find(
            (row) => pick.kind === "local" && row.hostId === pick.hostId,
          )}
        />
        <DropdownMenuContent
          align="start"
          className="w-[min(28rem,calc(100vw-2rem))]"
          data-testid="environment-picker-menu"
        >
          <DropdownMenuRadioGroup value={environmentPickValue(pick)}>
            <EnvironmentPickerRow
              value={environmentPickValue(PERSONAL_PICK)}
              label="Personal"
              badge={null}
              badgeTooltip={null}
              subtitle={personalRowSubtitle(running)}
              nested={false}
              disabled={false}
              testId="environment-picker-personal"
              onSelect={() => setPick(PERSONAL_PICK)}
              verb={null}
            />
            {running.collisions.map((collision) => (
              <NameCollisionLine
                key={collision.hostName}
                collision={collision}
                thisComputerId={
                  running.hosts.find((host) => host.isThisComputer)?.hostId ??
                  null
                }
                onRename={openHostOverview}
              />
            ))}
            <TeamRows
              pick={pick}
              onPick={setPick}
              onReview={setReviewing}
              onConnectComputer={() =>
                openAddHost(props.scope.hosts.map((host) => host.hostId))
              }
            />
            {model.localRows.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>
                  {model.localRows.some((row) => row.kind === "setup")
                    ? "Computers"
                    : "Runs its own settings"}
                </DropdownMenuLabel>
              </>
            ) : null}
            {model.localRows.map((row) => (
              <EnvironmentPickerRow
                key={row.hostId}
                value={environmentPickValue({
                  kind: "local",
                  hostId: row.hostId,
                  hostName: row.name,
                })}
                label={row.name}
                badge={null}
                badgeTooltip={null}
                subtitle={row.subtitle}
                nested={false}
                disabled={row.needsUpdate}
                testId={`environment-picker-local-${row.hostId}`}
                onSelect={() =>
                  setPick({
                    kind: "local",
                    hostId: row.hostId,
                    hostName: row.name,
                  })
                }
                verb={localRowVerb(row, openMoveSheet, openHostOverview)}
              />
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <InviteAcceptDialog
        invitation={reviewing}
        onClose={() => setReviewing(null)}
        onAccepted={() => setReviewing(null)}
      />
      {status.moved === null ? null : (
        <MovedPickCarry key={status.moved.hostId} pick={status.moved} />
      )}
    </>
  );
}

/**
 * Personal's line: the hosts running it, once their list has answered.
 * Before that, and when it cannot be read, it names no host and claims none.
 */
function personalRowSubtitle(running: HostsRunningConfiguration): string {
  if (running.state !== "ready") return "your settings";
  return personalSubtitle(
    running.hosts.map((host) => host.name),
    running.hiddenRunning,
  );
}

/**
 * `Two computers are named <host> · Rename`, under Personal's row while two
 * running hosts share a name. Rename opens the Overview of this computer when
 * it is one of them, where its name is edited, else of the first.
 */
function NameCollisionLine(props: {
  readonly collision: HostNameCollision;
  readonly thisComputerId: string | null;
  readonly onRename: (hostId: string) => void;
}): ReactNode {
  const { collision } = props;
  const target =
    collision.hostIds.find((hostId) => hostId === props.thisComputerId) ??
    collision.hostIds.at(0);
  return (
    <DropdownMenuItem
      inset
      data-testid="environment-picker-name-collision"
      onSelect={() => {
        if (target !== undefined) props.onRename(target);
      }}
    >
      <span className="text-ui-xs text-muted-foreground">
        {collisionLine(collision)}
        <span aria-hidden> · </span>
        <span className="text-primary underline-offset-2 hover:underline">
          Rename
        </span>
      </span>
    </DropdownMenuItem>
  );
}

function localRowVerb(
  row: LocalPickerRow,
  openMoveSheet: (target: MoveSheetTarget) => void,
  finishMoving: (hostId: string) => void,
): { label: string; testId: string; onSelect: () => void } | null {
  if (row.verb === "move_to_personal") {
    return {
      label: "Move to Personal",
      testId: `environment-picker-move-${row.hostId}`,
      onSelect: () => openMoveSheet({ hostId: row.hostId, hostName: row.name }),
    };
  }
  if (row.verb === "finish_moving") {
    return {
      label: "Finish moving",
      testId: `environment-picker-finish-${row.hostId}`,
      onSelect: () => finishMoving(row.hostId),
    };
  }
  return null;
}

function EnvironmentPickerTrigger(props: {
  readonly pick: EnvironmentPick;
  readonly row: LocalPickerRow | undefined;
}): ReactNode {
  const { pick } = props;
  const teamLabel = usePickedTeamLabel(
    pick.kind === "team" ? pick.environmentId : "",
  );
  let label: ReactNode = "Personal";
  let title = "Personal";
  let local = false;
  if (pick.kind === "unresolved") {
    label = <AgentSpinningDotsLabel />;
    title = "";
  } else if (pick.kind === "local") {
    label = pick.hostName;
    title = pick.hostName;
    local = true;
  } else if (pick.kind === "team") {
    // A pick the membership list cannot name is either an invitation the
    // person has not accepted, or a read that has not landed. Only then is
    // the account-wide invitations read mounted, by the component below.
    label = teamLabel ?? (
      <InvitedTeamNameLabel environmentId={pick.environmentId} />
    );
    title = teamLabel ?? "";
  }
  return (
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full justify-between"
        aria-label={pick.kind === "unresolved" ? "Choose settings" : undefined}
        data-testid="environment-picker-trigger"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <TooltipWrapper
            label={title.length > 0 ? title : null}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="truncate">{label}</span>
          </TooltipWrapper>
          {local ? (
            <TooltipWrapper
              label={
                props.row?.kind === "setup"
                  ? props.row.subtitle
                  : LOCAL_BADGE_TOOLTIP
              }
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <Badge variant="secondary" size="xs">
                {props.row?.kind === "setup"
                  ? "Setup"
                  : "Runs its own settings"}
              </Badge>
            </TooltipWrapper>
          ) : null}
        </span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
      </Button>
    </DropdownMenuTrigger>
  );
}

/**
 * The name of a team that has only invited the person, and the spinner until
 * that read lands. Its own component so the read it mounts belongs to the one
 * render that needs it.
 */
function InvitedTeamNameLabel(props: {
  readonly environmentId: string;
}): ReactNode {
  const invited = useInvitedTeamName(props.environmentId);
  return invited ?? <AgentSpinningDotsLabel />;
}

function AgentSpinningDotsLabel(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
      tone="muted"
    />
  );
}
