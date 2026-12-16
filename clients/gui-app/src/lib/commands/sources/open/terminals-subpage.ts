import {
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
/**
 * Opener "Terminals" sub-page: pinned "Create new terminal" (which drills into
 * workspace selection without leaving cmdk), then existing terminals from
 * `useTerminalList`.
 *
 * The task's selected/default host's workspaces are shown directly. Other
 * available hosts are nested sub-pages backed by transient clients, so cross-host creation remains
 * possible without changing the app-wide active host or opening a modal.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  releaseSandboxAction,
  type SandboxAction,
} from "@traycer-clients/shared/host-client/sandbox-action";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSequence,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";
import { v4 as uuidv4 } from "uuid";
import { toast } from "sonner";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mintNewEpicTerminalTile } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useTabSurfaceKey } from "@/hooks/host/use-surface-host-pin";
import { useActiveEpicSurfaceHostPin } from "@/lib/commands/sources/open/use-active-epic-surface-host-pin";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useActiveEpicHostId } from "@/lib/commands/sources/open/use-active-epic-projection";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import {
  hostChoiceConsequence,
  hostChoiceWakeTermsKey,
} from "@/components/settings/host-scope/host-choice-consequence";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { terminalLaunchBlocked } from "@/lib/terminals/terminal-launch-availability";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { wakeSandboxOnPickWithOutcome } from "@/lib/sandboxes/sandbox-wake";
import { useRefreshHostDirectoryOnOpen } from "@/hooks/host/use-refresh-host-directory-on-open";
import {
  dialableHostEndpoint,
  hostTransportKey,
} from "@/lib/host/transport-key";
import { useTerminalList } from "@/hooks/terminal/use-terminal-list-query";
import { useTerminalWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useHostBinding,
  useHostClient,
  type HostDirectoryService,
  type HostRpcRegistry,
} from "@/lib/host";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import { makeListedEpicTerminalRef } from "@/lib/terminals/listed-epic-terminal-ref";
import { isVisibleEpicTerminalSession } from "@/lib/terminals/terminal-session-filters";
import { isWorkspaceResolvePending } from "@traycer-clients/shared/worktree/worktree-row-state";
import { withoutResolvedMissingRows } from "@/lib/worktree/worktree-row-resolved-missing";
import {
  formatWorktreeFolderDisabledReason,
  worktreeFolderRowBadge,
  type WorktreeFolderRowBadge,
} from "@/lib/worktree/worktree-folder-disabled-reason";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import { terminalSessionTitle } from "@/lib/terminals/terminal-title";
import { useTaskHomeDirectory } from "@/hooks/terminal/use-task-home-directory";
import {
  openerActionLeaf,
  openerExistingLeaf,
  openerSubpageLeaf,
} from "@/lib/commands/sources/open/open-leaf";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

interface TerminalWake {
  readonly action: SandboxAction;
  readonly readRow: () => SandboxSummary | undefined;
}

// A failed refresh retains old data, even before React renders the failure.
function readTerminalRow(
  client: QueryClient,
  queryKey: QueryKey,
  sandboxId: string,
): SandboxSummary | undefined {
  const latest = client.getQueryState<SandboxListResponse | null>(queryKey);
  if (latest?.status !== "success") return undefined;
  return latest.data?.sandboxes.find((item) => item.id === sandboxId);
}

function terminalWorkspaceLeaf(props: {
  readonly ctx: CommandContext;
  readonly target: { readonly hostId: string; readonly cwd: string };
  readonly label: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly status: WorktreeFolderRowBadge | null;
  readonly wake: TerminalWake | null;
}): CommandItem {
  const { ctx, target, label, hostClient, status } = props;
  // Cmdk can invoke a selected row twice before its view rerenders. Keep this
  // synchronous per-leaf latch so one workspace selection creates one terminal.
  let hasLaunched = false;
  const leaf = openerActionLeaf({
    id: `open:terminals:new:${target.hostId}:${encodeURIComponent(target.cwd)}`,
    label,
    keywords: [target.cwd, "new", "terminal", "workspace"],
    run: () => {
      if (hasLaunched) return;
      const liveEntry = hostClient.resolveHostById(target.hostId);
      // Coarse, through the canonical rule: this is the launch gate for a
      // terminal on a named host — a pure "can we dial it" with nothing to
      // explain to anyone, and it must give the same answer the tile's own
      // dial will give a moment later.
      if (liveEntry === null || dialableHostEndpoint(liveEntry) === null) {
        // Silent refusal used to look like a broken row - the palette entry
        // that offered this launch a moment ago went stale between listing
        // and selection (host dropped its lease, session died).
        toast(
          `Can't create a terminal on ${hostNameFromLabel(liveEntry?.label ?? null, target.hostId)} right now - it's not reachable.`,
        );
        return;
      }
      const epicId = ctx.activeEpicId;
      if (epicId === null) return;
      const { wake } = props;
      if (wake !== null && !releaseSandboxAction(wake.action, wake.readRow()))
        return;
      hasLaunched = true;
      openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
        ref: mintNewEpicTerminalTile({ ...target, epicId }),
        dedupe: false,
        navigateNestedFocus: ctx.router.navigateNestedFocus,
      });
    },
  });
  if (status === null) return leaf;
  const statusBadge = `${status.label.charAt(0).toUpperCase()}${status.label.slice(1)}`;
  return { ...leaf, statusBadge, description: status.detail };
}

function terminalWorkspaceCheckingHint(
  row: WorktreeBindingSelectorRowV12,
): CommandItem {
  return {
    id: `open:terminals:new:${row.hostId}:${encodeURIComponent(row.runningDir)}:checking`,
    label: row.runningDir,
    description: "Checking folder…",
    statusBadge: "Checking folder…",
    disabled: true,
    keywords: [row.runningDir, "new", "terminal", "workspace", "checking"],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
  };
}

function terminalWorkspaceDisabledHint(
  row: WorktreeBindingSelectorRowV12,
): CommandItem {
  const reason = formatWorktreeFolderDisabledReason(row) ?? "unavailable";
  return {
    id: `open:terminals:new:${row.hostId}:${encodeURIComponent(row.runningDir)}:disabled`,
    label: row.runningDir,
    description: `Folder unavailable: ${reason}`,
    statusBadge: `Unavailable: ${reason}`,
    disabled: true,
    keywords: [row.runningDir, "new", "terminal", "workspace", reason],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
  };
}

function terminalWorkspaceFolderlessCwdErrorHint(hostId: string): CommandItem {
  return {
    id: `open:terminals:new:host:${hostId}:folderless-cwd-error`,
    label: "Couldn't resolve terminal directory",
    description: "This host doesn't support folderless terminal directories",
    statusBadge: "Unavailable",
    disabled: true,
    keywords: ["workspace", "terminal", "directory", "error"],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
  };
}

function terminalWorkspaceLeaves(
  ctx: CommandContext,
  hostId: string,
  workspace: {
    readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
    readonly folderlessCwd: string | null;
    readonly wake: TerminalWake | null;
  },
  hostClient: HostClient<HostRpcRegistry>,
): ReadonlyArray<CommandItem> {
  const rowsWithoutResolvedMissing = withoutResolvedMissingRows(
    workspace.rows,
    null,
  );
  const visibleRows = rowsWithoutResolvedMissing.filter(
    (row) => row.hostId === hostId,
  );
  const selectableRows = visibleRows.filter(isBrowsable);
  const checkingRows = visibleRows.filter(
    (row) => !isBrowsable(row) && isWorkspaceResolvePending(row),
  );
  const disabledRows = visibleRows.filter(
    (row) => !isBrowsable(row) && !isWorkspaceResolvePending(row),
  );
  const leaves = selectableRows.map((row) =>
    terminalWorkspaceLeaf({
      ctx,
      target: { hostId: row.hostId, cwd: row.runningDir },
      label: row.runningDir,
      hostClient,
      status: worktreeFolderRowBadge(row),
      wake: workspace.wake,
    }),
  );
  const checkingHints = checkingRows.map(terminalWorkspaceCheckingHint);
  const disabledHints = disabledRows.map(terminalWorkspaceDisabledHint);
  if (
    leaves.length > 0 ||
    checkingHints.length > 0 ||
    disabledHints.length > 0
  ) {
    return [...leaves, ...checkingHints, ...disabledHints];
  }
  // Match the sidebar picker: the host-owned fallback cwd is valid only when
  // the Epic truly has no live binding rows on any host. Disabled bindings do
  // not silently degrade to an unrelated default directory.
  if (
    rowsWithoutResolvedMissing.length === 0 &&
    workspace.folderlessCwd !== null
  ) {
    return [
      terminalWorkspaceLeaf({
        ctx,
        target: { hostId, cwd: workspace.folderlessCwd },
        label: workspace.folderlessCwd,
        hostClient,
        status: null,
        wake: workspace.wake,
      }),
    ];
  }
  if (rowsWithoutResolvedMissing.length === 0) {
    return [terminalWorkspaceFolderlessCwdErrorHint(hostId)];
  }
  return [];
}

function terminalWorkspaceStatusHint(
  hostId: string,
  status: "loading" | "error",
): CommandItem {
  const isLoading = status === "loading";
  return {
    id: `open:terminals:new:host:${hostId}:${status}`,
    label: isLoading ? "Loading folders…" : "Couldn't load folders",
    description: isLoading
      ? "Fetching folders for this host"
      : "Retry the folder availability check",
    statusBadge: isLoading ? "Loading" : "Unavailable",
    disabled: true,
    keywords: ["workspace", status],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
  };
}

interface TerminalWorkspaceQueryState {
  readonly wake: TerminalWake | null;
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12> | undefined;
  readonly folderlessCwd: string | null | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly retryDisabled: boolean;
  readonly retry: () => void;
}

function terminalWorkspaceQueryItems(
  ctx: CommandContext,
  hostId: string,
  query: TerminalWorkspaceQueryState,
  hostClient: HostClient<HostRpcRegistry>,
): ReadonlyArray<CommandItem> {
  if (query.isPending || (query.isFetching && !query.isError)) {
    return [terminalWorkspaceStatusHint(hostId, "loading")];
  }
  const items = query.isError
    ? [terminalWorkspaceStatusHint(hostId, "error")]
    : terminalWorkspaceLeaves(
        ctx,
        hostId,
        {
          rows: query.rows ?? [],
          folderlessCwd: query.folderlessCwd ?? null,
          wake: query.wake,
        },
        hostClient,
      );
  const hasUnverifiedRows = (query.rows ?? []).some(
    (row) => !isBrowsable(row) && row.isGitResolvePending,
  );
  if (!query.isError && !hasUnverifiedRows) return items;
  return [
    ...items,
    {
      ...openerActionLeaf({
        // Recovery is not a terminal-open command for analytics.
        id: `workspace-check:terminal:${hostId}:retry`,
        label: "Retry folder check",
        keywords: ["workspace", "terminal", "retry"],
        run: () => {
          if (!readPoolComputerUnavailable(hostId)) query.retry();
        },
      }),
      keepOpen: true,
      disabled: query.isFetching || query.retryDisabled,
    },
  ];
}

function useHostTerminalWorkspaceItems(
  ctx: CommandContext,
  hostId: string,
  enabled: boolean,
  wake: TerminalWake | null,
): ReadonlyArray<CommandItem> {
  const hostClient = useHostClient();
  const client = useHostClientForHostId(hostId);
  const retryDisabled = usePoolComputerUnavailable(hostId);
  const bindings = useTerminalWorkspaceBindingsForClient({
    client,
    epicId: ctx.activeEpicId ?? "",
    enabled: enabled && ctx.activeEpicId !== null,
  });
  const retryBindings = bindings.refetch;
  return useMemo(
    () =>
      terminalWorkspaceQueryItems(
        ctx,
        hostId,
        {
          wake,
          rows: bindings.data?.rows,
          folderlessCwd: bindings.data?.folderlessCwd,
          isPending: bindings.isPending,
          isError: bindings.isError,
          isFetching: bindings.isFetching,
          retryDisabled,
          retry: () => {
            void retryBindings({ cancelRefetch: false });
          },
        },
        hostClient,
      ),
    [
      bindings.data,
      bindings.isError,
      bindings.isFetching,
      bindings.isPending,
      retryBindings,
      retryDisabled,
      ctx,
      hostClient,
      hostId,
      wake,
    ],
  );
}

function hasTerminalWait(host: HostScopeOption): boolean {
  const row = host.sandbox?.summary;
  return row !== undefined && row !== null && sandboxCapacityWait(row) !== null;
}

// Cancel follows the live queue even when the page's own Wake was replaced.
function useTerminalWaitAction(host: HostScopeOption): CommandItem | null {
  const client = useQueryClient();
  const binding = useHostBinding();
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const sandboxId = host.sandbox?.summary?.id ?? "";
  const list = useSandboxList(sandboxId !== "");
  const environmentId = host.sandbox?.summary?.environmentId;
  const row = list.data?.sandboxes.find(
    (item) =>
      item.id === sandboxId &&
      item.hostId === host.hostId &&
      item.environmentId === environmentId,
  );
  const queue = row === undefined ? null : sandboxCapacityWait(row);
  const operationId = queue?.operationId ?? "";
  const cancel = useSandboxCancelWake(sandboxId, operationId, userId);
  const mutationKey = sandboxMutationKeys.cancelWake(
    userId,
    sandboxId,
    operationId,
  );
  const pending = useIsMutatingOf({ mutationKey }) > 0;
  if (queue === null || binding === null || userId === null) return null;
  const { auth } = binding;
  const signIn = pressSignIn(auth);
  const listed = () =>
    client
      .getQueryData<SandboxListResponse>(sandboxQueryKeys.list(auth, userId))
      ?.sandboxes.find((item) => item.id === sandboxId);
  const sameViewer = (): boolean => {
    const viewer = useAuthStore.getState();
    return (
      signIn.isCurrent() &&
      viewer.status === "signed-in" &&
      viewer.contextMetadata?.userId === userId
    );
  };
  const readDisabled = (): boolean => {
    if (!sameViewer() || client.isMutating({ mutationKey }) > 0) return true;
    const current = listed();
    return (
      current?.hostId !== host.hostId ||
      current.environmentId !== environmentId ||
      sandboxCapacityWait(current)?.operationId !== operationId
    );
  };
  // A palette option can disappear while its mutation is pending. Report
  // failures from the press promise, scoped to its sign-in and operation.
  const reportFailure = (error: unknown): void => {
    if (!sameViewer()) return;
    const latest = listed();
    if (
      latest !== undefined &&
      (latest.hostId !== host.hostId ||
        latest.environmentId !== environmentId ||
        (latest.wakeOperationId !== undefined &&
          latest.wakeOperationId !== operationId))
    )
      return;
    toastFromAuthError(error, "Couldn't cancel the wait. Try again.");
  };
  return {
    ...openerActionLeaf({
      id: `terminal-cancel-wake:${host.hostId}`,
      label: "Cancel",
      keywords: [host.name, "terminal", "sandbox", "wake", "capacity"],
      run: () => {
        if (!readDisabled()) void cancel.mutateAsync().catch(reportFailure);
      },
    }),
    description: WAITING_FOR_CAPACITY,
    browserHostGestureKey: JSON.stringify(mutationKey),
    disabled: pending,
    readDisabled,
    keepOpen: true,
  };
}

// A sleeping host need not have a lease. Once connected, a different
// session cannot inherit the original terminal offer.
function followTerminalAttachment(
  hostId: string,
  directory: HostDirectoryService,
) {
  let transport: string | null = null;
  let awake = false;
  let attached = false;
  let connected = false;
  let retired = false;
  const check = () => {
    const state = useSelectionAuthorityStore.getState();
    const ready = state.leases.some(
      (lease) => lease.hostId === hostId && lease.status === "ready",
    );
    const endpoint = hostTransportKey(directory.findById(hostId));
    if (
      (transport !== null && transport !== endpoint) ||
      (attached && !state.attached) ||
      (connected && !ready) ||
      fleetConfirmsHostAbsent(state.fleetMembership, hostId)
    )
      retired = true;
    attached = state.attached;
    connected = ready;
    if (ready || awake) transport ??= endpoint;
  };
  const unsubscribe = useSelectionAuthorityStore.subscribe(check);
  const subscription = directory.onChange(check);
  check();
  return {
    capture: () => {
      awake = true;
      check();
    },
    current: () =>
      !retired &&
      (transport === null ||
        transport === hostTransportKey(directory.findById(hostId))),
    stop: () => {
      retired = true;
      unsubscribe();
      subscription.dispose();
    },
  };
}

function useTerminalWake() {
  const client = useQueryClient();
  const binding = useHostBinding();
  const [pressed, setPressed] = useState<HostScopeOption | null>(null);
  const [accepted, setAccepted] = useState<TerminalWake | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [waking, startWake] = useTransition();
  // Two dispatches can arrive before the transition renders its disabled item.
  const pending = useRef(false);
  const retire = useRef<(() => void) | null>(null);
  useEffect(() => () => retire.current?.(), []);
  const submit = (host: HostScopeOption): void => {
    const target = host.sandbox?.summary;
    if (
      pending.current ||
      binding === null ||
      target === null ||
      target === undefined
    )
      return;
    const { auth } = binding;
    const chosen = auth.chosenSignIn();
    const userId = chosen.userId;
    if (userId === null) return;
    const current = () => {
      const viewer = useAuthStore.getState();
      return (
        viewer.status === "signed-in" &&
        viewer.contextMetadata?.userId === userId &&
        auth.signInCurrent(chosen)
      );
    };
    if (!current()) return;
    retire.current?.();
    const attachment = followTerminalAttachment(host.hostId, binding.directory);
    retire.current = attachment.stop;
    pending.current = true;
    setAccepted(null);
    setPressed(host);
    const lostList = (error: unknown) => {
      if (!current() || !attachment.current()) return;
      setAccepted(null);
      setPressed(null);
      setRechecking(true);
      toastFromAuthError(error, "Couldn't check this sandbox.");
    };
    startWake(async () => {
      let released = false;
      try {
        const outcome = await wakeSandboxOnPickWithOutcome(
          host,
          "open-terminal",
        );
        if (outcome?.kind !== "awake") return;
        attachment.capture();
        const action: SandboxAction = {
          sandboxId: target.id,
          hostId: host.hostId,
          environmentId: target.environmentId,
          operationId: outcome.wakeOperationId,
          current: () => current() && attachment.current(),
        };
        if (!action.current()) return;
        const list = sandboxListQueryOptions(auth, userId, true);
        const boundary = sandboxListReadBoundary();
        const answer = await client
          .fetchQuery({ ...list, staleTime: 0, retry: false })
          .catch((error: unknown) => {
            lostList(error);
            return null;
          });
        if (
          answer === null ||
          (sandboxListReadSequence(answer) ?? 0) <= boundary ||
          answer !== client.getQueryData(list.queryKey)
        )
          return;
        const readRow = () =>
          readTerminalRow(client, list.queryKey, action.sandboxId);
        const row = readRow();
        if (releaseSandboxAction(action, row)) {
          // Watch between renders too. A replacement or failed read retires
          // the original selection even if a later answer looks good again.
          const { queryHash } = client.defaultQueryOptions({
            queryKey: list.queryKey,
          });
          const unwatch = client.getQueryCache().subscribe((event) => {
            if (event.query.queryHash !== queryHash) return;
            if (
              event.type === "removed" ||
              (event.type === "updated" &&
                !releaseSandboxAction(action, readRow()))
            ) {
              unwatch();
              if (event.type === "updated" && event.action.type === "error")
                lostList(event.action.error);
              attachment.stop();
            }
          });
          retire.current = () => {
            unwatch();
            attachment.stop();
          };
          released = true;
          setAccepted({ action, readRow });
        }
      } finally {
        if (!released) attachment.stop();
        pending.current = false;
      }
    });
  };
  return {
    pressed,
    rechecking,
    accepted,
    waking,
    submitted: () => pending.current,
    submit,
  };
}

function currentTerminalOffer(
  opened: HostScopeOption,
  hosts: readonly HostScopeOption[],
): HostScopeOption {
  const original = opened.sandbox?.summary;
  const host = pickableHostOptions(hosts, null).find(
    (item) => item.hostId === opened.hostId,
  );
  const row = host?.sandbox?.summary;
  if (
    host === undefined ||
    row === undefined ||
    row === null ||
    row.id !== original?.id ||
    row.environmentId !== original.environmentId ||
    (!isSleepingSandboxPick(host) &&
      (row.state !== "awake" || row.guestConfigured === false)) ||
    !isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE)
  )
    return opened;
  return host;
}

/** A page opened during someone else's wait has no local Wake. Bind its
 * folders to the Awake offer shown, then re-read the scoped list at mint. */
function useReopenedTerminalOffer(
  host: HostScopeOption | null,
  requireIdentity: boolean,
): TerminalWake | null {
  const client = useQueryClient();
  const binding = useHostBinding();
  const row = host?.sandbox?.summary;
  if (
    binding === null ||
    row?.state !== "awake" ||
    row.hostId !== host?.hostId ||
    (requireIdentity && row.wakeOperationId === undefined)
  )
    return null;
  const { auth } = binding;
  const chosen = auth.chosenSignIn();
  const userId = chosen.userId;
  if (userId === null) return null;
  const queryKey = sandboxQueryKeys.list(auth, userId);
  const action: SandboxAction = {
    sandboxId: row.id,
    hostId: row.hostId,
    environmentId: row.environmentId,
    operationId: row.wakeOperationId,
    current: () => {
      const viewer = useAuthStore.getState();
      return (
        viewer.status === "signed-in" &&
        viewer.contextMetadata?.userId === userId &&
        auth.signInCurrent(chosen)
      );
    },
  };
  const readRow = () => readTerminalRow(client, queryKey, action.sandboxId);
  return releaseSandboxAction(action, readRow()) ? { action, readRow } : null;
}

function useTerminalOffer(
  opened: HostScopeOption,
  hosts: readonly HostScopeOption[],
) {
  const wake = useTerminalWake();
  const { pressed, accepted, rechecking, waking } = wake;
  const refreshOffer = rechecking || hasTerminalWait(opened);
  const host =
    pressed ?? (refreshOffer ? currentTerminalOffer(opened, hosts) : opened);
  const terms = hostChoiceWakeTermsKey(host);
  const needsWake =
    waking ||
    (terms !== null &&
      !releaseSandboxAction(accepted?.action, accepted?.readRow()));
  const reopened = !pressed && refreshOffer && terms === null;
  const offer = useReopenedTerminalOffer(
    reopened ? host : null,
    hasTerminalWait(opened) ||
      opened.sandbox?.summary?.capacityWaitSupported === true,
  );
  const waitOnly = hasTerminalWait(host) || (reopened && offer === null);
  return { host, terms, needsWake, waitOnly, offer, wake };
}

// Root search mounts every host page to index its rows. Only choosing the
// disclosed wake action may start a sandbox and expose its workspace list.
function useHostWorkspaceSubpageItems(
  ctx: CommandContext,
  opened: HostScopeOption,
): ReadonlyArray<CommandItem> {
  // A retained subpage outlives its parent. The directory or lease can
  // become ready after the last list update removed the Cancel action.
  const { hosts, readHosts } = useHostOptions();
  const { host, terms, needsWake, waitOnly, offer, wake } = useTerminalOffer(
    opened,
    hosts,
  );
  const { accepted, waking, submitted, submit } = wake;
  const cancel = useTerminalWaitAction(host);
  const folders = useHostTerminalWorkspaceItems(
    ctx,
    host.hostId,
    !needsWake && !waitOnly && cancel === null,
    accepted ?? offer,
  );
  if (cancel !== null) return [cancel];
  if (waitOnly) {
    // The wait ended before the directory confirmed a usable host.
    return [
      {
        ...openerActionLeaf({
          id: `terminal-unavailable:${host.hostId}`,
          label: "Sandbox not ready",
          keywords: [host.name, "terminal", "sandbox"],
          run: () => undefined,
        }),
        disabled: true,
      },
    ];
  }
  if (!needsWake) return folders;

  const description = hostChoiceConsequence(host, "wake");
  const readOffer = (): HostScopeOption | null => {
    if (submitted() || waking || terms === null) return null;
    const current = pickableHostOptions(readHosts(), null).find(
      (option) => option.hostId === host.hostId,
    );
    if (
      current === undefined ||
      current.name !== host.name ||
      (current.entry === null &&
        useSelectionAuthorityStore.getState().servingPeer?.kind !== "pool") ||
      !isHostOptionSelectable(
        current,
        "pin",
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ) ||
      hostChoiceWakeTermsKey(current) !== terms ||
      hostChoiceConsequence(current, "wake") !== description
    )
      return null;
    return current;
  };
  return [
    {
      ...openerActionLeaf({
        id: `terminal-wake:${host.hostId}`,
        label: `Wake ${host.name}`,
        keywords: [host.name, "sandbox", "terminal", "wake"],
        run: () => {
          const current = readOffer();
          if (current === null) return;
          submit(current);
        },
      }),
      description,
      browserHostGestureKey: JSON.stringify([
        ctx.activeEpicId,
        ctx.activeTabId,
        ctx.targetGroupId,
        host.name,
        terms,
        description,
      ]),
      disabled: waking,
      readDisabled: () => readOffer() === null,
      keepOpen: true,
    },
  ];
}

function makeHostWorkspaceSubpage(host: HostScopeOption): CommandSubpage {
  return {
    id: `open:terminals:new:host:${host.hostId}`,
    title: `Create terminal on ${host.name}`,
    useItems: (ctx) => useHostWorkspaceSubpageItems(ctx, host),
  };
}

function useOtherTerminalWorkspaceHosts(
  resolvedHostId: string | null,
  hostOptions: readonly HostScopeOption[],
): readonly HostScopeOption[] {
  const directory = useHostDirectoryList();
  const onPool = useSelectionAuthorityStore(
    (state) => state.servingPeer?.kind === "pool",
  );
  return useMemo(() => {
    const offeredHosts = pickableHostOptions(hostOptions, null).filter(
      (host) =>
        host.hostId !== resolvedHostId &&
        (hasTerminalWait(host) ||
          isHostOptionSelectable(
            host,
            "pin",
            AVAILABLE_HOST_ROW_SURFACE_STATE,
          )),
    );
    const byId = new Map(offeredHosts.map((host) => [host.hostId, host]));
    const directoryHosts = (directory.data ?? []).flatMap((entry) => {
      const host = byId.get(entry.hostId);
      return host === undefined ? [] : [host];
    });
    if (!onPool) return directoryHosts;
    const present = new Set(directoryHosts.map((host) => host.hostId));
    return [
      ...directoryHosts,
      ...offeredHosts.filter(
        (host) =>
          !present.has(host.hostId) &&
          (isSleepingSandboxPick(host) || hasTerminalWait(host)),
      ),
    ];
  }, [directory.data, hostOptions, onPool, resolvedHostId]);
}

function useNewTerminalWorkspaceItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  const surfaceKey = useTabSurfaceKey("new-terminal", ctx.activeTabId ?? "");
  const { resolvedHostId } = useActiveEpicSurfaceHostPin(
    surfaceKey,
    ctx.activeEpicId,
  );
  const client = useHostClientForHostId(resolvedHostId);
  const retryDisabled = usePoolComputerUnavailable(resolvedHostId);
  const hostClient = useHostClient();
  const bindings = useTerminalWorkspaceBindingsForClient({
    client,
    epicId: ctx.activeEpicId ?? "",
    enabled: ctx.activeEpicId !== null && resolvedHostId !== null,
  });
  const binding = useHostBinding();
  useRefreshHostDirectoryOnOpen(true, binding?.directory ?? null);
  const { hosts } = useHostOptions();
  const otherHosts = useOtherTerminalWorkspaceHosts(resolvedHostId, hosts);
  const retryBindings = bindings.refetch;
  return useMemo(() => {
    const selectedHostLeaves =
      resolvedHostId === null
        ? []
        : terminalWorkspaceQueryItems(
            ctx,
            resolvedHostId,
            {
              wake: null,
              rows: bindings.data?.rows,
              folderlessCwd: bindings.data?.folderlessCwd,
              isPending: bindings.isPending,
              isError: bindings.isError,
              isFetching: bindings.isFetching,
              retryDisabled,
              retry: () => {
                void retryBindings({ cancelRefetch: false });
              },
            },
            hostClient,
          );
    return [
      ...selectedHostLeaves,
      ...otherHosts.map((host) =>
        openerSubpageLeaf({
          id: `open:terminals:new:host:${host.hostId}`,
          label: host.name,
          keywords: [host.hostId, host.name, "host", "computer", "machine"],
          subpage: makeHostWorkspaceSubpage(host),
        }),
      ),
    ];
  }, [
    resolvedHostId,
    bindings.data,
    bindings.isError,
    bindings.isFetching,
    bindings.isPending,
    retryBindings,
    retryDisabled,
    ctx,
    hostClient,
    otherHosts,
  ]);
}

const NEW_TERMINAL_WORKSPACE_SUBPAGE: CommandSubpage = {
  id: "open:terminals:new:workspace",
  title: "Create terminal in folder",
  useItems: useNewTerminalWorkspaceItems,
};

export function useTerminalsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  // The epic's terminals are listed on, and their tiles bind to, the host
  // serving the epic's projection - see `useActiveEpicHostId`. (Creating a
  // NEW terminal below is a placement flow sharing the sidebar's host pin
  // and task-agent default.)
  const activeEpicHostId = useActiveEpicHostId(ctx.activeEpicId);
  const surfaceKey = useTabSurfaceKey("new-terminal", ctx.activeTabId ?? "");
  const { resolvedHostId } = useActiveEpicSurfaceHostPin(
    surfaceKey,
    ctx.activeEpicId,
  );
  const noComputer = usePoolComputerUnavailable(resolvedHostId);
  const otherHosts = useOtherTerminalWorkspaceHosts(
    resolvedHostId,
    useHostOptions().hosts,
  );
  const readDisabled = useCallback(
    (noResolvedComputer: boolean) =>
      terminalLaunchBlocked(
        {
          noResolvedComputer,
          hasStage: false,
          canStageNew: false,
          canWake: true,
          offeredHosts: otherHosts,
        },
        readPoolComputerUnavailable,
      ),
    [otherHosts],
  );
  const createDisabled = readDisabled(noComputer);
  const defaultHostId = activeEpicHostId ?? UNKNOWN_HOST_PLACEHOLDER;
  const hostClient = useHostClientForHostId(activeEpicHostId);
  const scope = { kind: "epic" as const, epicId: ctx.activeEpicId ?? "" };
  const terminals = useTerminalList(scope, hostClient);
  const taskHome = useTaskHomeDirectory(ctx.activeEpicId, activeEpicHostId);
  const sessionsData = terminals.data;

  return useMemo<ReadonlyArray<CommandItem>>(() => {
    // Raw terminals only, by the predicate the sidebar shares: a session that
    // backs an agent must not list or open as a plain terminal tile.
    const sessions = (sessionsData?.sessions ?? []).filter((session) =>
      isVisibleEpicTerminalSession(session, scope.epicId),
    );
    const newTerminal = openerSubpageLeaf({
      id: "open:terminals:new",
      label: "Create new terminal",
      keywords: ["new", "terminal", "shell"],
      subpage: NEW_TERMINAL_WORKSPACE_SUBPAGE,
    });
    const existing = sessions.map((session) => {
      const ref = makeListedEpicTerminalRef({
        session,
        hostId: defaultHostId,
        instanceId: uuidv4(),
        durable: false,
        taskHome,
      });
      return openerExistingLeaf(
        "terminals",
        ctx,
        {
          ...ref,
          name: terminalSessionTitle({
            title: session.title,
            activeProcessName: session.activeProcessName,
            currentCwd: session.currentCwd,
            taskHome,
          }),
        },
        // `terminal.list` is issued against the epic's host client
        // (`hostClient` above) - there is no cross-host terminal listing
        // today, so every session here IS already on `defaultHostId`. A badge
        // can never legitimately apply until that plumbing exists (flagged
        // back as a scope limitation - inventing it is a separate, larger change).
        null,
      );
    });
    return [
      {
        ...newTerminal,
        disabled: createDisabled,
        readDisabled: () =>
          readDisabled(readPoolComputerUnavailable(resolvedHostId)),
      },
      ...existing,
    ];
  }, [
    createDisabled,
    ctx,
    defaultHostId,
    readDisabled,
    resolvedHostId,
    scope.epicId,
    sessionsData,
    taskHome,
  ]);
}
