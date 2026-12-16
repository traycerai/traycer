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
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { pressSignIn } from "@/lib/auth/press-sign-in";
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
import {
  useHostOptions,
  type HostOptions,
} from "@/components/settings/host-scope/use-host-options";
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
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { useTerminalList } from "@/hooks/terminal/use-terminal-list-query";
import { useTerminalWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useHostBinding,
  useHostClient,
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

function terminalWorkspaceLeaf(props: {
  readonly ctx: CommandContext;
  readonly target: { readonly hostId: string; readonly cwd: string };
  readonly label: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly status: WorktreeFolderRowBadge | null;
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
        { rows: query.rows ?? [], folderlessCwd: query.folderlessCwd ?? null },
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
    ],
  );
}

function hasTerminalWait(host: HostScopeOption): boolean {
  const row = host.sandbox?.summary;
  return row !== undefined && row !== null && sandboxCapacityWait(row) !== null;
}

// A pushed subpage retains the original offer. Follow the list for Cancel
// only: a later operation reaching awake cannot accept that offer.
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
  const row = list.data?.sandboxes.find(
    (item) => item.id === sandboxId && item.hostId === host.hostId,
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
  const readDisabled = (): boolean => {
    if (!signIn.isCurrent() || client.isMutating({ mutationKey }) > 0)
      return true;
    const current = listed();
    return (
      current?.hostId !== host.hostId ||
      sandboxCapacityWait(current)?.operationId !== operationId
    );
  };
  // A palette option can disappear while its mutation is pending. Report
  // failures from the press promise, scoped to its sign-in and operation.
  const reportFailure = (): void => {
    const viewer = useAuthStore.getState();
    if (
      !signIn.isCurrent() ||
      viewer.status !== "signed-in" ||
      viewer.contextMetadata?.userId !== userId
    )
      return;
    const latest = listed();
    if (
      latest !== undefined &&
      (latest.hostId !== host.hostId ||
        (latest.wakeOperationId !== undefined &&
          latest.wakeOperationId !== operationId))
    )
      return;
    toast.error("Couldn't cancel the wait. Try again.");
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
    disabled: pending || !auth.supportsCapacityWait(),
    readDisabled,
    keepOpen: true,
  };
}

// Two dispatches can arrive before the transition renders its disabled item.
function useTerminalWake(accept: (terms: string | null) => void) {
  const [waking, startWake] = useTransition();
  const pending = useRef(false);
  const submit = (host: HostScopeOption, terms: string | null): void => {
    if (pending.current) return;
    pending.current = true;
    startWake(async () => {
      try {
        const outcome = await wakeSandboxOnPickWithOutcome(
          host,
          "open-terminal",
        );
        if (outcome?.kind === "awake") accept(terms);
      } finally {
        pending.current = false;
      }
    });
  };
  return { waking, submitted: () => pending.current, submit };
}

// Root search mounts every host page to index its rows. Only choosing the
// disclosed wake action may start a sandbox and expose its workspace list.
function useHostWorkspaceSubpageItems(
  ctx: CommandContext,
  host: HostScopeOption,
  readHosts: HostOptions["readHosts"],
): ReadonlyArray<CommandItem> {
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(null);
  const { waking, submitted, submit } = useTerminalWake(setAcceptedTerms);
  const terms = hostChoiceWakeTermsKey(host);
  if (acceptedTerms !== null && acceptedTerms !== terms) setAcceptedTerms(null);
  const needsWake = waking || (terms !== null && acceptedTerms !== terms);
  const cancel = useTerminalWaitAction(host);
  // A page reopened on a queue has no accepted Wake gesture of its own.
  const waitOnly = hasTerminalWait(host);
  const folders = useHostTerminalWorkspaceItems(
    ctx,
    host.hostId,
    !needsWake && !waitOnly && cancel === null,
  );
  if (cancel !== null) return [cancel];
  if (waitOnly) return [];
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
          submit(current, terms);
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

function makeHostWorkspaceSubpage(
  host: HostScopeOption,
  readHosts: HostOptions["readHosts"],
): CommandSubpage {
  return {
    id: `open:terminals:new:host:${host.hostId}`,
    title: `Create terminal on ${host.name}`,
    useItems: (ctx) => useHostWorkspaceSubpageItems(ctx, host, readHosts),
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
  const { hosts, readHosts } = useHostOptions();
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
          subpage: makeHostWorkspaceSubpage(host, readHosts),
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
    readHosts,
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
