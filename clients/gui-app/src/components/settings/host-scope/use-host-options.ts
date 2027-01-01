import { useRelayBlocked } from "@/stores/host/relay-link";
import { useMoveActivities } from "@/stores/settings/move-activity";
import { signedInTeams } from "@/lib/sandboxes/sandbox-payer";
import { useAuthStore } from "@/stores/auth/auth-store";
import { unavailableHostOption } from "./host-scope-model";
import { withListTrigger } from "@/lib/list-reads";
import { useMemo } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  HostInstalledRecord,
  MutationKind,
  ServiceStatusSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useDerivedEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useLocalHostSnapshot } from "@/components/settings/panels/host-settings-panel-hooks";
import { deriveStatus } from "@/components/settings/panels/host-settings-panel-model";
import { useHostBinding } from "@/lib/host";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  localHostLaneFacts,
  readHostOptions,
} from "@/components/settings/host-scope/read-host-options";
import { sharedHostScopeOptions } from "@/components/settings/host-scope/shared-host-scope-options";
import {
  hostListReadiness,
  sandboxSummariesPending,
  sandboxSummariesUnread,
} from "@/components/settings/host-scope/host-scope-status";
import { useSandboxRows } from "@/hooks/sandboxes/use-sandbox-list-query";

const NO_DIRECTORY: readonly HostDirectoryEntry[] = [];
const NO_REGISTRY: readonly HostListItem[] = [];

/** The cadence relative-time labels in the host pickers refresh at. */
const HOST_OPTION_LABEL_TICK_MS = 60_000;

/**
 * THE answer to "what hosts does this account have, and can I reach them".
 *
 * Share the merged list so owned but unreachable hosts stay visible.
 * Host pickers can use `HostPickIntent` to decide what to allow.
 */
export interface HostOptions {
  /** Every host this account owns or this client can dial, merged and sorted. */
  readonly hosts: readonly HostScopeOption[];
  /** Rebuild the offered rows from the current sources at a gesture edge. */
  readonly readHosts: () => readonly HostScopeOption[];
  /**
   * A host list is still on its first read, or the sandbox list is and is
   * withholding a sandbox row from the pickers (`sandboxSummariesPending`).
   */
  readonly isLoading: boolean;
  /**
   * The DIRECTORY has answered (an error is an answer) — i.e. we know which
   * hosts this client can dial right now.
   *
   * It is separate from `listsResolved` because the two lists do not carry the
   * same weight for every surface. The registry can only ever ADD rows that
   * cannot be dialled, so a surface whose whole job is to point the app at a
   * host must not wait on a cloud call to show the machine sitting on the desk.
   */
  readonly directoryResolved: boolean;
  /** The directory request itself failed — nothing dialable could be listed. */
  readonly directoryFailed: boolean;
  /**
   * Both lists have ANSWERED (an error is an answer). Callers that decide a
   * host is gone must wait for this, or a slow request reads as a removal.
   * Also waits on a sandbox list whose first read withholds a sandbox row.
   */
  readonly listsResolved: boolean;
  /**
   * A host list came back as an ERROR, so an empty `hosts` means "we could not
   * find out", not "you own no machines". The difference is the whole message:
   * one is recoverable by retrying, the other by installing a host. Includes a
   * sandbox list whose failed first read is hiding sandboxes from the pickers
   * (`sandboxSummariesUnread`).
   */
  readonly listsFailed: boolean;
  /** Re-request the host lists and the sandbox list after a failure. */
  readonly retryLists: () => void;
  /** Reference "now" for relative timestamps; ticks once a minute. */
  readonly nowMs: number;
  /** This machine's host, as the rows above read it. */
  readonly localHost: LocalHostReading;
}

export interface LocalHostReading {
  /** Its process answers on this machine. */
  readonly running: boolean;
  /** The host controller's lane is bringing it up. */
  readonly settingUp: boolean;
  /** The host controller's lane is taking it down. */
  readonly takingDown: boolean;
}

/**
 * Stand-in `queryFn` for the disabled installed-record query.
 *
 * TanStack requires one even when `enabled` is false, and a rejecting stub is
 * the honest shape: if it ever runs, the `enabled` guard above it is wrong and
 * should fail loudly rather than resolve a fake `null` that would read as
 * "nothing is installed".
 */
function skipInstalledRecord(): Promise<HostInstalledRecord | null> {
  return Promise.reject(new Error("host management bridge unavailable"));
}

/**
 * Whether a mutation lane's KIND takes the local host DOWN. Exhaustive for the
 * same reason as `mutationBringsHostUp`: `refreshService` does neither.
 */
function mutationTakesHostDown(kind: MutationKind): boolean {
  switch (kind) {
    case "deregister":
    case "uninstallHost":
    case "removeTraycer":
    case "stopHost":
      return true;
    case "ensure":
    case "apply":
    case "activate":
    case "install":
    case "register":
    case "respawn":
    case "recoverIfDown":
    case "freePortAndRestart":
    case "refreshService":
      return false;
  }
}

export function useHostOptions(): HostOptions {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  // Label and sort by the authority's selection. `useAddressableHostId()`
  // can return null while the directory resolves, hiding the active tag.
  const activeHostId = useDerivedEffectiveHostId();
  // A minute: this clock only feeds relative-time labels, which are allowed to
  // be up to a tick behind. Nothing here holds a gate on it.
  const nowMs = useNowMs(HOST_OPTION_LABEL_TICK_MS, true);

  const directoryQuery = useHostDirectoryList();
  const registryQuery = useRegisteredHosts();
  const localSnapshot = useLocalHostSnapshot(runnerHost);
  const directory = directoryQuery.data;
  const registry = registryQuery.data;

  // Which host id is THIS computer's, asked of the directory rather than of
  // `getLocalEntry()`.
  //
  // `getLocalEntry()` is backed by the live local snapshot, so it goes null the
  // moment the local host stops — exactly when "is this my machine?" has to
  // keep answering yes, because the answer gates install / restart / recovery.
  // The directory keeps answering: while the local host is down it presents the
  // registry twin carrying this machine's id as a non-dialable `kind: "local"`
  // entry (`bootingLocalEntry`). Reading the list is therefore the durable
  // question; the live entry is only a faster path to the same id.
  const localHostId = useMemo(() => {
    const fromDirectory = (directory ?? []).find(
      (entry) => entry.kind === "local",
    );
    if (fromDirectory !== undefined) return fromDirectory.hostId;
    return binding?.directory.getLocalEntry()?.hostId ?? null;
  }, [directory, binding]);

  // The installed record is what separates "stopped" from "not installed" — the
  // two local states worth telling apart (one is being restarted for the user,
  // the other installed; a removed one gets Reinstall). Without it
  // `deriveStatus` can only answer `running` or `undefined`, and a stopped
  // local host falls through to its registry lease and reads "Offline · last
  // seen 3h ago": true of the lease, useless to someone whose host is sitting
  // right there on this machine.
  //
  // Same query key as the Host panel's, so the two share one request rather
  // than doubling it, and `enabled` keeps shells without the CLI bridge on the
  // old honest-`undefined` path instead of guessing.
  const management = runnerHost.hostManagement;
  const installedQuery = useQuery(
    queryOptions<HostInstalledRecord | null>({
      queryKey:
        management === null
          ? runnerQueryKeys.hostInstalledRecordUnavailable()
          : runnerQueryKeys.hostInstalledRecord(management),
      queryFn:
        management === null
          ? skipInstalledRecord
          : () => management.installedRecord(),
      enabled: management !== null,
      staleTime: 30_000,
    }),
  );

  const localService = useMemo(
    () => deriveStatus(localSnapshot, installedQuery.data),
    [localSnapshot, installedQuery.data],
  );
  const localPlatform = resolveDesktopPlatform(runnerHost);

  // Subscribed, not read ambiently: the session cache is pull-only, and the
  // memo below would otherwise keep answering with whatever was true at its
  // last directory/registry recompute - a session dying (or appearing) under
  // an `offline` entry would leave rows connectable/unreachable
  // until some unrelated input churned.
  const scopeHostIds = useMemo(
    () => [
      ...new Set([
        ...(directory ?? []).map((entry) => entry.hostId),
        ...(registry?.hosts ?? []).map((item) => item.hostId),
      ]),
    ],
    [directory, registry],
  );
  const hasLiveSession = useRemoteSessionsPollReadiness(scopeHostIds);
  const liveHostIds = useMemo(
    () => scopeHostIds.filter(hasLiveSession).join("\n"),
    [scopeHostIds, hasLiveSession],
  );

  // Derive setup with the other row facts above the picker mock boundary.
  // The controller owns the lane regardless of who requested the work.
  //
  // Read the SAME status source `useHostProvisioningProgress` reads (the
  // controller status query), not that hook itself: its view answers "what
  // copy names this lane", which is total over every kind including the
  // teardown ones, and going through it here would lose the KIND this row
  // needs to tell "being installed or started" apart from "being removed".
  const controllerStatus = useRunnerHostControllerStatusQuery().data;
  const { localHostSettingUp, localHostTerminalRunNote } =
    localHostLaneFacts(controllerStatus);

  // Use the authority's leases for consistent status across pickers and
  // tiles. Do not infer health directly from sockets, probes or cloud rows.
  //
  // `attached` is threaded beside the leases rather than inferred from an
  // empty array: before the bridge mounts EVERY host has no lease, and a
  // derivation that could not tell that apart from a real verdict would blank
  // the fleet on every cold start.
  const leases = useHostLeases();
  const relayBlocked = useRelayBlocked();
  const authorityAttached = useSelectionAuthorityAttached();
  // `null` until the control plane answers, and kept at the last good answer
  // through a failed refetch: a picker must never learn "not burst" from a
  // list that did not come back.
  const sandboxListQuery = useSandboxRows();
  const sandboxes = sandboxListQuery.data ?? null;
  const sandboxListFailed = sandboxListQuery.isError;

  const teams = useAuthStore(signedInTeams);

  const listed = useMemo(
    () =>
      sharedHostScopeOptions(
        {
          directory: directory ?? NO_DIRECTORY,
          registry: registry?.hosts ?? NO_REGISTRY,
          localHostId,
          activeHostId,
          localService,
          localPlatform,
          liveHostIds,
          leases,
          relayBlocked,
          authorityAttached,
          localHostSettingUp,
          localHostTerminalRunNote,
          sandboxes,
          sandboxListFailed,
          teams,
        },
        nowMs,
      ),
    [
      directory,
      registry,
      localHostId,
      activeHostId,
      localService,
      localPlatform,
      liveHostIds,
      leases,
      relayBlocked,
      authorityAttached,
      localHostSettingUp,
      localHostTerminalRunNote,
      sandboxes,
      sandboxListFailed,
      teams,
      nowMs,
    ],
  );

  const activities = useMoveActivities();
  const viewer = useAuthStore((state) => state.contextMetadata?.userId);
  const hosts = useMemo(() => {
    if (activities.size === 0) return listed;
    const rows = new Map(listed.map((host) => [host.hostId, host]));
    for (const move of activities.values()) {
      if (move.userId !== viewer || move.stopped || move.silent) continue;
      const host =
        rows.get(move.hostId) ??
        unavailableHostOption(move.hostId, move.hostName);
      rows.set(move.hostId, {
        ...host,
        name: move.hostName,
        movingFrom: move.sourceEnvironmentId,
        terminalRunNote: null,
        health: { ...host.health, label: "Moving…", detail: null },
      });
    }
    return Array.from(rows.values());
  }, [activities, listed, viewer]);

  // `data !== undefined` rather than `!isLoading`, because a background refetch
  // of an already-resolved list must not re-open the "still loading" window and
  // un-say `vanished`. The rule itself — including that an error is an ANSWER —
  // lives in `hostListReadiness`, where a test can reach it.
  const lists = hostListReadiness(
    { hasData: directory !== undefined, isError: directoryQuery.isError },
    { hasData: registry !== undefined, isError: registryQuery.isError },
  );
  // A sandbox list that failed before its first answer hides every sandbox
  // from the pickers, so it fails the lists too: the pickers then say hosts
  // may be missing and offer the retry, instead of looking complete.
  const sandboxListOutcome = {
    hasData: sandboxListQuery.data !== undefined,
    isError: sandboxListQuery.isError,
    // `isLoading`, not `isPending`: a disabled query (signed out) is pending
    // forever, and only a first read actually in flight is worth waiting on.
    isPending: sandboxListQuery.isLoading,
  };
  const sandboxesUnread = sandboxSummariesUnread(hosts, sandboxListOutcome);
  // Its first read still in flight withholds the same rows, so the lists are
  // still loading: the pickers say so rather than look complete without them.
  const sandboxesPending = sandboxSummariesPending(hosts, sandboxListOutcome);

  return {
    hosts,
    readHosts: () =>
      readHostOptions({ binding, queryClient, runnerHost, nowMs }),
    isLoading:
      directoryQuery.isLoading || registryQuery.isLoading || sandboxesPending,
    directoryResolved: directory !== undefined || directoryQuery.isError,
    directoryFailed: directoryQuery.isError,
    listsResolved: lists.resolved && !sandboxesPending,
    listsFailed: lists.failed || sandboxesUnread,
    retryLists: () => {
      void directoryQuery.refetch();
      void withListTrigger(queryClient, "registry-query:user-action", () =>
        registryQuery.refetch(),
      );
      void withListTrigger(queryClient, "sandbox-query:user-action", () =>
        sandboxListQuery.refetch(),
      );
    },
    nowMs,
    localHost: localHostReading(
      localService,
      localHostSettingUp,
      controllerStatus?.mutation?.kind ?? null,
    ),
  };
}

function localHostReading(
  service: ServiceStatusSnapshot | undefined,
  settingUp: boolean,
  laneKind: MutationKind | null,
): LocalHostReading {
  return {
    running: service?.state === "running",
    settingUp,
    takingDown: laneKind !== null && mutationTakesHostDown(laneKind),
  };
}
