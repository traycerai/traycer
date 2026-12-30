import { useEffect, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { EnvironmentHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  useEnvironmentPickerModel,
  type LocalEnvironmentPick,
  type EnvironmentPickerStatusModel,
} from "@/components/settings/environment/use-environment-picker-model";
import {
  useHostsRunningConfigurationRead,
  useHostsRunningPersonal,
} from "@/components/settings/environment/use-hosts-running-configuration";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  useHostScopeFor,
  usePersonalHostScope,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import {
  configurationOf,
  environmentPickValue,
  leavesWithConfiguration,
  PERSONAL_PICK,
  type ConfigurationPick,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentConfirmedMove,
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  useSettingsHostScopeStore,
  type SettingsHostSelection,
} from "@/stores/settings/settings-host-scope-store";

/** Personal's host list as the carry reads it. */
interface MovedPickList {
  /** The list has answered, or failed: anything but `loading`. */
  readonly answered: boolean;
  /** The list names the computer that moved. */
  readonly named: boolean;
}

/**
 * What the carry writes for a Local pick whose computer moved to Personal, or
 * `null` for nothing yet.
 */
function movedPickCarry(input: {
  readonly pendingHostId: string | null;
  readonly pick: EnvironmentPick | null;
  readonly defaultPick: EnvironmentPick;
  readonly moved: LocalEnvironmentPick;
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
function settleMovedPick(
  moved: LocalEnvironmentPick,
  list: MovedPickList,
): void {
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
 * Personal with that computer still shown (`settleMovedPick`).
 */
export function MovedPickCarry(props: {
  readonly pick: LocalEnvironmentPick;
}): ReactNode {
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

/** A cached row can outlive a failed read or invalidation during a move. */
function settledPlacement(
  hostId: string,
  model: Pick<EnvironmentPickerStatusModel, "picker" | "statuses">,
  client: QueryClient,
): "personal" | "local" | "team" | null {
  const status = model.statuses.get(hostId);
  if (
    !status ||
    ("moveDestination" in status && status.moveDestination !== null)
  )
    return null;
  const read = client.getQueryState(
    queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
      hostId,
      "environment.status",
      {},
    ),
  );
  if (
    read &&
    (read.status !== "success" || read.isInvalidated || read.data !== status)
  )
    return null;
  if (status.principal?.kind === "team") return "team";
  const row = model.picker.localRows.find((entry) => entry.hostId === hostId);
  if (row !== undefined)
    return row.kind === "local" && !row.needsUpdate ? "local" : null;
  return status.principal?.kind ?? null;
}

/**
 * Keeps the active environment pick and per-environment host selection current
 * while any Settings page is open (`SettingsPanelForSection`), including on
 * phones where the sidebar rail is off-screen and while Settings search
 * replaces the rail list.
 */
export function EnvironmentPickUpkeep(): ReactNode {
  const queryClient = useQueryClient();
  const { moved, picker, statuses, personalReady } = useEnvironmentPickerModel(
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
  const editing = useSettingsHostScopeStore((state) => state.editing);
  const chosen = useSettingsHostScopeStore((state) => state.hostByEnvironment);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const pick = useEnvironmentPick();
  const confirmed = useSettingsEnvironmentPickStore(currentConfirmedMove);
  const pickEnvironment = environmentPickValue(pick);
  const pickHostId = chosen[pickEnvironment]?.hostId ?? null;
  // The directory can confirm Personal membership after the stale Local
  // pick has already moved. Only the same computer may follow it.
  const local = editing?.startsWith("local:") ? chosen[editing] : undefined;
  useEffect(() => {
    if (!listsResolved || listsFailed) return;
    const listed = new Set(hosts.map((host) => host.hostId));
    const removed = Object.entries(chosen).filter(([key, host]) => {
      if (
        host === undefined ||
        key === editing ||
        (key === pickEnvironment && host.hostId === confirmed?.hostId)
      )
        return false;
      const { hostId } = host;
      const personal = key === environmentPickValue(PERSONAL_PICK);
      // A missing Personal computer keeps its name for Forget. A move
      // needs positive placement, even if the old list has dropped it.
      if (!listed.has(hostId)) return !personal;
      if (!personalReady || (!personal && key !== `local:${hostId}`))
        return false;
      const placement = settledPlacement(
        hostId,
        { picker, statuses },
        queryClient,
      );
      return (
        placement !== null && placement !== (personal ? "personal" : "local")
      );
    });
    if (removed.length === 0) return;
    // These lists judge this account's choices, as they stood when rendered:
    // a choice made since, or another account's, is not theirs to drop.
    if ((useAuthStore.getState().contextMetadata?.userId ?? null) !== userId) {
      return;
    }
    useSettingsHostScopeStore.setState((state) => {
      const hostByEnvironment = { ...state.hostByEnvironment };
      for (const [environment, host] of removed) {
        if (
          state.editing !== environment &&
          hostByEnvironment[environment]?.hostId === host?.hostId
        ) {
          delete hostByEnvironment[environment];
        }
      }
      return { hostByEnvironment };
    });
  }, [
    hosts,
    listsResolved,
    listsFailed,
    personalReady,
    picker,
    statuses,
    queryClient,
    chosen,
    userId,
    editing,
    confirmed,
    pickEnvironment,
  ]);
  const configuration = configurationOf(pick);
  return (
    <>
      {pick.kind === "personal" && local !== undefined ? (
        <FollowLocalEditor host={local} />
      ) : null}
      {moved === null ? null : (
        <MovedPickCarry key={moved.hostId} pick={moved} />
      )}
      {configuration !== null &&
      leavesWithConfiguration(configuration) &&
      editing !== pickEnvironment &&
      pickHostId !== null &&
      pickHostId !== confirmed?.hostId ? (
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

/**
 * Drops the computer chosen inside `configuration` (`hostId`, kept under
 * `environment`) on one input only: the content of a successful answer of the
 * configuration's own list, given after this asked, that does not list it.
 * Mounted only while such a computer is chosen, so nothing is read otherwise.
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
        event.action.manual === true ||
        event.query.state.dataUpdateCount <= asked
      )
        return;
      const answer = cache.get<EnvironmentHostSummaries>(entryHash)?.state.data;
      if (
        answer === undefined ||
        answer.hosts.some((row) => row.hostId === hostId)
      )
        return;
      // This answer judges this account's choice as it stands now.
      if ((useAuthStore.getState().contextMetadata?.userId ?? null) !== userId)
        return;
      useSettingsHostScopeStore.setState((state) => {
        if (
          state.editing === environment ||
          state.hostByEnvironment[environment]?.hostId !== hostId
        )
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

function FollowLocalEditor({
  host,
}: {
  readonly host: SettingsHostSelection;
}): ReactNode {
  const { membership, listed } = useHostsRunningConfigurationRead(
    { kind: "personal" },
    true,
  );
  const verified =
    listed?.hosts.some((row) => row.hostId === host.hostId) === true &&
    membership.hosts.some((row) => row.hostId === host.hostId);
  useEffect(() => {
    if (!verified) return;
    const current = useSettingsHostScopeStore.getState();
    if (
      current.editing === `local:${host.hostId}` &&
      current.pendingHostId === null
    )
      current.editHost(environmentPickValue(PERSONAL_PICK), host);
  }, [host, verified]);
  return null;
}
