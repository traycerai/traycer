import { useMemo, type ReactNode } from "react";
import { Paintbrush } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import {
  namesHostOutsideSurface,
  sweepOpeningHostId,
} from "@/components/epics/sweep-host-model";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { useTaskWorktreeMetadataForClient } from "@/hooks/worktree/use-task-worktree-metadata-query";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";

const EMPTY_ENTRIES: readonly WorktreeHostEntryV12[] = [];

/**
 * The task's worktree cleanup as a row of its menu: unavailable while the
 * task owns no worktrees to sweep, with the count of worktrees it would list.
 * Host-backed, so it is mounted only under a live session with its snapshot
 * loaded, and its boundary keeps a host error from taking the menu down. The flow it
 * opens is {@link EpicSweepMenuFlow}, mounted outside the menu so it outlives
 * the menu closing.
 */
export function EpicSweepMenuItem(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="sweep menu item">
      <EpicSweepMenuItemBody
        epicId={props.epicId}
        tabId={props.tabId}
        onSelect={props.onSelect}
      />
    </StatusRowChromeBoundary>
  );
}

function EpicSweepMenuItemBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onSelect: () => void;
}): ReactNode {
  const sweep = useEpicSweep(props.epicId, props.tabId);
  return (
    <DropdownMenuItem
      data-testid="epic-sweep-menu-item"
      disabled={!sweep.canSweep && sweep.unavailableReason === null}
      disabledReason={sweep.unavailableReason}
      onSelect={props.onSelect}
    >
      <Paintbrush />
      Clean up worktrees
      {sweep.entryCount > 0 ? (
        <DropdownMenuShortcut>{sweep.entryCount}</DropdownMenuShortcut>
      ) : null}
    </DropdownMenuItem>
  );
}

/** The flow {@link EpicSweepMenuItem} opens. */
export function EpicSweepMenuFlow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly open: boolean;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="sweep flow">
      <EpicSweepMenuFlowBody
        epicId={props.epicId}
        tabId={props.tabId}
        open={props.open}
        onClose={props.onClose}
      />
    </StatusRowChromeBoundary>
  );
}

function EpicSweepMenuFlowBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly open: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const sweep = useEpicSweep(props.epicId, props.tabId);
  return (
    <EpicSweepFlow sweep={sweep} open={props.open} onClose={props.onClose} />
  );
}

/**
 * The task's worktree cleanup as a labelled button, unavailable on the same
 * terms as {@link EpicSweepMenuItem}. It opens {@link EpicSweepMenuFlow}, which its caller mounts
 * where it outlives the surface the button is on.
 */
export function EpicSweepLabelledButton(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="sweep button">
      <EpicSweepLabelledButtonBody
        epicId={props.epicId}
        tabId={props.tabId}
        onSelect={props.onSelect}
      />
    </StatusRowChromeBoundary>
  );
}

function EpicSweepLabelledButtonBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onSelect: () => void;
}): ReactNode {
  const sweep = useEpicSweep(props.epicId, props.tabId);
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-haspopup={sweep.canSweep ? "dialog" : undefined}
      data-testid="epic-sweep-labelled-button"
      disabled={!sweep.canSweep && sweep.unavailableReason === null}
      disabledReason={sweep.unavailableReason}
      onClick={props.onSelect}
    >
      <Paintbrush data-icon="inline-start" />
      Clean up worktrees
      {sweep.entryCount > 0 ? (
        <span className="tabular-nums">{sweep.entryCount}</span>
      ) : null}
    </Button>
  );
}

/** What a task's Sweep reads, from the task's own session. */
interface EpicSweep {
  readonly epicIds: ReadonlyArray<string>;
  readonly entryCount: number;
  /** False when there is nothing to sweep, which makes it unavailable. */
  readonly canSweep: boolean;
  /** Why it is unavailable; null while it is available. */
  readonly unavailableReason: string | null;
  readonly sessionHostClient: HostClient<HostRpcRegistry> | null;
  readonly sessionHostId: string | null;
  readonly preferredHostId: string | null;
  readonly taskTitle: string | null;
}

function useEpicSweep(epicId: string, tabId: string): EpicSweep {
  const epicIds = useMemo(() => [epicId], [epicId]);
  // Worktrees are per HOST. This sits inside the Epic session, so the count
  // it shows and the sweep it opens both describe the SESSION's host -
  // not the app-wide one, which already answers B while an A-backed Epic is
  // still rendered through a re-point.
  const sessionHostClient = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  const metadata = useTaskWorktreeMetadataForClient(sessionHostClient, epicIds);
  const entries = metadata.worktreesByEpicId.get(epicId) ?? EMPTY_ENTRIES;
  // Zero-RPC evidence that this Task reaches past the session's host: every
  // node record in the projection carries the machine it lives on.
  const nodeHostIds = useEpicNodeHostIds();
  // The SAME predicate History's row and bulk affordances ask of their own
  // provenance, so the two surfaces cannot disagree about whether a Task
  // reaches past the host in front of you.
  const hasNodesOnOtherHosts = useMemo(
    () =>
      namesHostOutsideSurface({
        hostIds: nodeHostIds,
        surfaceHostId: sessionHostId,
      }),
    [nodeHostIds, sessionHostId],
  );
  const taskTitle = useEpicCanvasStore((s) => {
    const tab = s.tabsById[tabId];
    return tab?.epicId === epicId ? tab.name : null;
  });
  const servedByCloud = useServedByCloud();
  // Only a completed listing proves "owns nothing": one in flight, failed, or
  // never started (a disabled read) proves nothing.
  const listed =
    metadata.isSuccess && !metadata.isFetching && metadata.error === null;
  const canSweep =
    !servedByCloud && (entries.length > 0 || hasNodesOnOtherHosts);
  let unavailableReason: string | null = null;
  if (servedByCloud) unavailableReason = "Needs a connected computer";
  else if (!canSweep && listed) unavailableReason = "No worktrees to clean up";
  else if (!canSweep && metadata.error !== null)
    unavailableReason = "Couldn’t load worktrees";
  else if (!canSweep) unavailableReason = "Worktrees are not available yet";
  return {
    epicIds,
    entryCount: entries.length,
    // The metadata half is the SESSION host's, and used to be the whole gate -
    // which faded the affordance for exactly the Task multi-host Sweep exists
    // for: agents ran on another machine, this host owns nothing, and the only
    // route to those worktrees was greyed out. The second clause is the fleet-
    // shaped question, answered from records already in hand.
    canSweep,
    unavailableReason,
    sessionHostClient,
    sessionHostId,
    preferredHostId: sweepOpeningHostId({
      hostIds: nodeHostIds,
      surfaceHostId: sessionHostId,
      surfaceWorktreeCount: listed ? entries.length : null,
    }),
    taskTitle,
  };
}

function EpicSweepFlow(props: {
  readonly sweep: EpicSweep;
  readonly open: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const { sweep } = props;
  return (
    <SweepWorktreesFlow
      epicIds={props.open ? sweep.epicIds : null}
      surfaceHostClient={sweep.sessionHostClient}
      surfaceHostId={sweep.sessionHostId}
      preferredHostId={sweep.preferredHostId}
      taskTitle={sweep.taskTitle}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    />
  );
}
