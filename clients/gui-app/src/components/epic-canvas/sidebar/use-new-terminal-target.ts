import { useMemo } from "react";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import type { TerminalLaunchTarget } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import {
  useSurfaceHostClient,
  useSurfaceHostPinWithDefault,
  type SurfaceHostPinWithDefault,
} from "@/hooks/host/use-surface-host-pin";
import {
  useStageTaskSandboxDefault,
  useTaskSandboxHost,
} from "@/hooks/sandboxes/use-task-sandbox-placement";
import { useTerminalWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import { worktreeRowKey } from "@/lib/worktree/worktree-row-key";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import { withoutResolvedMissingRows } from "@/lib/worktree/worktree-row-resolved-missing";

/**
 * Where a new terminal opens: the folder picked, else the picker's default on
 * the surface's computer. `launchTarget` is `null` until one is known.
 */
export function useNewTerminalTarget(
  epicId: string,
  surfaceKey: string,
  explicitRow: WorktreeBindingSelectorRowV12 | null,
) {
  const { pin, defaultHostId } = useNewTerminalPlacement(epicId, surfaceKey);
  const client = useSurfaceHostClient(pin.resolvedHostId);
  const bindingsQuery = useTerminalWorkspaceBindingsForClient({
    client,
    epicId,
    enabled: pin.resolvedHostId !== null,
  });
  // Host-proven-missing rows are hidden here (a deleted worktree can't host a
  // terminal); the explicit pick is exempt so a worktree deleted while this
  // picker is open degrades to its disabled badge instead of vanishing.
  const rows = useMemo(
    () =>
      withoutResolvedMissingRows(
        bindingsQuery.data?.rows ?? [],
        explicitRow === null
          ? null
          : { hostId: explicitRow.hostId, runningDir: explicitRow.runningDir },
      ),
    [bindingsQuery.data?.rows, explicitRow],
  );
  const selectedRow = useMemo(
    () => resolveTerminalSelection(explicitRow, rows),
    [explicitRow, rows],
  );
  const hasLoadedNoRows =
    !bindingsQuery.isPending && !bindingsQuery.isError && rows.length === 0;
  // The fallback cwd rides the bindings response. `null` means the host
  // predates folderless workspaces (bridged v1.0 response), so launch stays
  // disabled.
  const folderlessCwd = bindingsQuery.data?.folderlessCwd ?? null;
  const launchTarget = useMemo(() => {
    if (bindingsQuery.isError || bindingsQuery.isFetching) return null;
    if (selectedRow !== null) {
      return { hostId: selectedRow.hostId, cwd: selectedRow.runningDir };
    }
    return resolveFolderlessTerminalTarget(
      hasLoadedNoRows,
      pin.resolvedHostId,
      folderlessCwd,
    );
  }, [
    bindingsQuery.isError,
    bindingsQuery.isFetching,
    folderlessCwd,
    hasLoadedNoRows,
    pin.resolvedHostId,
    selectedRow,
  ]);
  return {
    pin,
    defaultHostId,
    bindingsQuery,
    rows,
    selectedRow,
    hasLoadedNoRows,
    folderlessCwd,
    launchTarget,
  };
}

function useNewTerminalPlacement(
  epicId: string,
  surfaceKey: string,
): {
  readonly pin: SurfaceHostPinWithDefault;
  readonly defaultHostId: string | null;
} {
  const sandboxHost = useTaskSandboxHost(epicId);
  const defaultHostId = sandboxHost?.hostId ?? null;
  const pin = useSurfaceHostPinWithDefault(surfaceKey, defaultHostId);
  useStageTaskSandboxDefault(
    surfaceKey,
    pin.honoredSelection === null || pin.honoredSelection === defaultHostId
      ? sandboxHost
      : null,
  );
  return { pin, defaultHostId };
}

/**
 * Default row for the terminal picker, mirroring the git diff panel's
 * `pickDefaultRow`: skip only genuinely unavailable rows. A verified worktree
 * stays browsable while setup is pending, running, failed, or cancelled.
 * Prefer the primary directory the agent runs in, then the first browsable
 * row. Terminals don't require a git repo.
 */
function pickDefaultTerminalRow(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12>,
): WorktreeBindingSelectorRowV12 | null {
  const selectable = rows.filter(isBrowsable);
  if (selectable.length === 0) return null;
  return selectable.find((row) => row.isPrimary) ?? selectable[0];
}

/**
 * The user's explicit pick wins while it stays selectable; if it vanishes or
 * the host disables it (e.g. its worktree goes missing), fall back to the
 * default. Re-reads the row from the live list so a selected row keeps fresh
 * fields across binding updates.
 */
function resolveTerminalSelection(
  explicit: WorktreeBindingSelectorRowV12 | null,
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12>,
): WorktreeBindingSelectorRowV12 | null {
  if (explicit !== null) {
    const explicitKey = worktreeRowKey(explicit);
    const live = rows.find(
      (row) => worktreeRowKey(row) === explicitKey && isBrowsable(row),
    );
    if (live !== undefined) return live;
  }
  return pickDefaultTerminalRow(rows);
}

function resolveFolderlessTerminalTarget(
  enabled: boolean,
  hostId: string | null,
  cwd: string | null,
): TerminalLaunchTarget | null {
  if (!enabled || hostId === null || cwd === null || cwd.length === 0) {
    return null;
  }
  return { hostId, cwd };
}
