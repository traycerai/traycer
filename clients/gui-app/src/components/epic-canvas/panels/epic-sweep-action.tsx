import { useMemo, useState, type ReactNode } from "react";
import { Paintbrush } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
import {
  computeTaskMergeRollup,
  taskMergeRollupLabel,
} from "@/lib/worktree/task-merge-rollup";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";

const EMPTY_ENTRIES: readonly WorktreeHostEntryV12[] = [];

/**
 * Icon-only Sweep affordance in the Epic status row (top-right), next to the
 * sync pill. Always present - faded and non-actionable when the Task owns no
 * worktrees - so the row keeps a stable shape; the dialog does the judging,
 * listing every worktree with its proof state and pre-checking only the ones
 * proven safe.
 *
 * Host-backed, so callers must only mount it where the host runtime and the
 * Epic session exist (the status row gates on `snapshotLoaded`, which implies
 * a live session). Nothing here is on the render path of a retained pane.
 */
export function EpicSweepAction(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  // Decorative chrome must never be able to take the canvas down. This is
  // host-backed (worktree metadata), and the host hooks THROW when the runtime
  // is absent or incomplete; unguarded, that error escapes the status row and
  // the route boundary swallows the entire Epic pane with it. Degrade to "no
  // sweep icon" instead - the same action stays reachable from History and
  // Settings ▸ Worktrees.
  return (
    <StatusRowChromeBoundary label="sweep affordance">
      <EpicSweepActionBody epicId={props.epicId} tabId={props.tabId} />
    </StatusRowChromeBoundary>
  );
}

function EpicSweepActionBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const sweep = useEpicSweep(props.epicId, props.tabId);
  const [sweepOpen, setSweepOpen] = useState(false);
  const { canSweep } = sweep;

  return (
    <>
      <TooltipWrapper
        label={
          sweep.servedByCloud
            ? null
            : sweepAffordanceTooltip({
                entryCount: sweep.entryCount,
                rollupLabel: sweep.rollupLabel,
                hasNodesOnOtherHosts: sweep.hasNodesOnOtherHosts,
              })
        }
        side="bottom"
        sideOffset={undefined}
        align="end"
      >
        <Button
          type="button"
          variant="muted"
          size="icon-xs"
          // `aria-disabled` rather than `disabled`: a truly disabled button
          // swallows the pointer events the tooltip needs, and the tooltip is
          // where the reason lives.
          aria-disabled={canSweep ? undefined : true}
          aria-label={
            canSweep || sweep.servedByCloud
              ? "Sweep worktrees"
              : "No worktrees to sweep"
          }
          // Only claimed when the button can actually open the dialog -
          // announcing a popup that cannot appear misdescribes it to AT.
          aria-haspopup={canSweep ? "dialog" : undefined}
          data-testid="epic-sweep-action"
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={() => {
            if (!canSweep) return;
            setSweepOpen(true);
          }}
        >
          <Paintbrush className="size-3.5" />
        </Button>
      </TooltipWrapper>
      <EpicSweepFlow
        sweep={sweep}
        open={sweepOpen}
        onClose={() => setSweepOpen(false)}
      />
    </>
  );
}

/**
 * {@link EpicSweepAction} as a row of a menu: unavailable exactly when the
 * button is faded, with the count of worktrees it would list. The flow it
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
      disabled={!sweep.canSweep}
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
 * {@link EpicSweepAction} as a labelled button, unavailable on the same terms
 * as the menu row. It opens {@link EpicSweepMenuFlow}, which its caller mounts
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
      disabled={!sweep.canSweep}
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
  readonly rollupLabel: string | null;
  readonly hasNodesOnOtherHosts: boolean;
  /** False when there is nothing to sweep, which fades the affordance. */
  readonly canSweep: boolean;
  readonly servedByCloud: boolean;
  readonly sessionHostClient: HostClient<HostRpcRegistry> | null;
  readonly sessionHostId: string | null;
  readonly preferredHostId: string | null;
  readonly taskTitle: string | null;
}

function useEpicSweep(epicId: string, tabId: string): EpicSweep {
  const epicIds = useMemo(() => [epicId], [epicId]);
  // Worktrees are per HOST. This row sits inside the Epic session, so the
  // rollup it shows and the sweep it opens both describe the SESSION's host -
  // not the app-wide one, which already answers B while an A-backed Epic is
  // still rendered through a re-point.
  const sessionHostClient = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  const metadata = useTaskWorktreeMetadataForClient(sessionHostClient, epicIds);
  const entries = metadata.worktreesByEpicId.get(epicId) ?? EMPTY_ENTRIES;
  const rollup = useMemo(() => computeTaskMergeRollup(entries), [entries]);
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
  return {
    epicIds,
    servedByCloud,
    entryCount: entries.length,
    rollupLabel: taskMergeRollupLabel(rollup),
    hasNodesOnOtherHosts,
    // Kept in place (faded, non-actionable) when there is nothing to sweep,
    // so the status row does not gain and lose a control as worktrees come
    // and go - the same treatment History's row action and bulk button use.
    //
    // The metadata half is the SESSION host's, and used to be the whole gate -
    // which faded the affordance for exactly the Task multi-host Sweep exists
    // for: agents ran on another machine, this host owns nothing, and the only
    // route to those worktrees was greyed out. The second clause is the fleet-
    // shaped question, answered from records already in hand.
    canSweep: !servedByCloud && (entries.length > 0 || hasNodesOnOtherHosts),
    sessionHostClient,
    sessionHostId,
    preferredHostId: sweepOpeningHostId({
      hostIds: nodeHostIds,
      surfaceHostId: sessionHostId,
      // Only a completed listing proves "owns nothing": one in flight,
      // failed, or never started (a disabled read) proves nothing.
      surfaceWorktreeCount:
        metadata.isSuccess && !metadata.isFetching && metadata.error === null
          ? entries.length
          : null,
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

/**
 * The status the strip used to render permanently now rides the tooltip: how
 * many worktrees this Task owns, and the merge rollup when there is one.
 *
 * The counts are the SESSION host's, so a Task whose worktrees live entirely
 * elsewhere has nothing to count. It still gets a reason rather than the
 * disabled copy, and deliberately does not guess at a number: "there is
 * something over there" is the whole of what a zero-RPC read can honestly say.
 */
function sweepAffordanceTooltip(input: {
  readonly entryCount: number;
  readonly rollupLabel: string | null;
  readonly hasNodesOnOtherHosts: boolean;
}): string {
  if (input.entryCount > 0) {
    return sweepTooltip(input.entryCount, input.rollupLabel);
  }
  return input.hasNodesOnOtherHosts
    ? "Sweep worktrees — this task has agents on other hosts"
    : "No worktrees to sweep for this task";
}

function sweepTooltip(count: number, rollupLabel: string | null): string {
  const noun = `${count} worktree${count === 1 ? "" : "s"}`;
  return rollupLabel === null
    ? `Sweep worktrees — ${noun}`
    : `Sweep worktrees — ${noun}, ${rollupLabel.toLowerCase()}`;
}
