import { useContext, useId, useMemo, useState, type ReactNode } from "react";
import {
  ChatStatusExtraRowsContext,
  ChatStatusFreshContext,
} from "@/components/chat/chat-status-capabilities";
import { useDraggable } from "@dnd-kit/core";
import { ChevronDown, PauseCircle, Square } from "lucide-react";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import { BACKGROUND_KIND_ICONS } from "@/lib/chat/background-kind-icon";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { LivePulse } from "@/components/ui/live-pulse";
import { LiveElapsed } from "@/components/chat/segments/segment-elapsed";
import { fallbackProviderLabelFor } from "@/components/chat/fallback/fallback-identity";
import {
  formatResetFullDateTime,
  formatWaitTime,
  useSampledNow,
} from "@/lib/relative-time";
import { useChatDockSectionAttached } from "@/components/chat/chat-dock-compact-context";
import {
  CHAT_DOCK_PANEL_LIST,
  CHAT_DOCK_PANEL_ROW,
  CHAT_DOCK_PANEL_ROW_BUTTON,
  CHAT_DOCK_PANEL_ROW_CONTENT,
  CHAT_DOCK_PANEL_ROW_TEXT,
  chatDockPanelRowTreeInset,
} from "@/components/chat/chat-dock-panel-row";
import {
  ChatDockAttachedPanelBody,
  ChatDockPillActions,
} from "@/components/chat/chat-dock-attached-panel";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  ManagedCommandHostTooltip,
  ManagedCommandStopPendingPill,
  ManagedCommandTitleWithHost,
} from "@/components/managed-commands/managed-command-host-pill";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { ManagedCommandStopAction } from "@/components/managed-commands/managed-command-lifecycle-actions";
import {
  useManagedCommandDeliverHeld,
  useManagedCommandDeliverHeldIsPending,
  useManagedCommandStopAll,
  useManagedCommandStopAllIsPending,
} from "@/hooks/managed-command/use-managed-command-lifecycle-mutations";
import { managedCommandTitle } from "@/lib/managed-commands/managed-command-copy";
import {
  useManagedCommandDoor,
  type ManagedCommandDoor,
} from "@/lib/managed-commands/use-managed-command-door";
import {
  MANAGED_COMMAND_OUTPUT_DND_TYPE,
  getManagedCommandOutputDragId,
  getPaneScopedDndId,
  type EpicCanvasManagedCommandOutputDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { makeManagedCommandOutputTileRef } from "@/stores/epics/canvas/tile-schema/managed-command-output-tile";
import {
  useHeldManagedCommandsForChat,
  useManagedCommandsForChat,
  useRunningManagedCommandsForChat,
} from "@/stores/managed-commands/managed-commands-for-chat";
import { usePortForwardsForChat } from "@/stores/port-forwards/port-forwards-for-chat";
import { PortForwardRow } from "@/components/chat/port-forward-row";
import type {
  ChatManagedCommand,
  HeldManagedCommandUpdate,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import { cn } from "@/lib/utils";
import { TreeGroupGuide } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-guide";
import {
  backgroundHeaderSummary,
  backgroundSectionCounts,
  buildBackgroundTree,
  buildRememberedBackgroundNodes,
  dedupeByTaskId,
  type BackgroundTreeNode,
  type RememberedBackgroundNode,
} from "@/lib/chat/background-item-tree";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
const NO_MANAGED_COMMANDS: readonly ChatManagedCommand[] = [];
const NO_HELD_COMMANDS: readonly HeldManagedCommandUpdate[] = [];
const NO_PORT_FORWARDS: readonly ChatPortForward[] = [];

function statusSummary(
  fresh: boolean,
  base: string,
  extraCount: number,
): string {
  const summary = fresh ? base : "Status unavailable";
  return extraCount > 0
    ? `${summary} · ${extraCount} ${extraCount === 1 ? "item" : "items"}`
    : summary;
}

function useFreshChatBackgroundState(
  epicId: string,
  chatId: string,
  hostId: string,
  fresh: boolean,
) {
  const identity = { epicId, chatId, hostId };
  const commands = useRunningManagedCommandsForChat(identity);
  const allCommands = useManagedCommandsForChat(epicId, chatId, hostId);
  const held = useHeldManagedCommandsForChat(identity);
  // Forwards are scoped like shells, but have their own Stop rather than
  // participating in Stop all.
  const forwards = usePortForwardsForChat(identity);
  return {
    commands: fresh ? commands : NO_MANAGED_COMMANDS,
    allCommands: fresh ? allCommands : NO_MANAGED_COMMANDS,
    held: fresh ? held : NO_HELD_COMMANDS,
    forwards: fresh ? forwards : NO_PORT_FORWARDS,
  };
}

function backgroundKindLabel(kind: BackgroundItem["kind"]): string {
  switch (kind) {
    // A nested execution inside this turn, NOT a durable Agent in the Task.
    // Bare "Agent" collided with that; "Sub-agent" keeps the two apart.
    case "subagent":
      return "Sub-agent";
    case "command":
      return "Command";
    case "monitor":
      return "Monitor";
    case "wakeup":
      return "Wake";
    case "workflow":
      return "Workflow";
    case "mcp":
      return "MCP tool";
    // A chat parked on a provider rate-limit reset by the fallback engine.
    // "Waiting" and not "Rate limit": the row's job is to say what the chat is
    // DOING, the same as every label above it.
    case "fallback-wait":
      return "Waiting";
    case "cron":
      return "Scheduled job";
  }
  const unreachableKind: never = kind;
  return unreachableKind;
}

function cronStopControlState(input: {
  readonly items: ReadonlyArray<BackgroundItem>;
  readonly managedCommandCount: number;
  readonly stoppable: boolean;
  readonly stopAllPending: boolean;
  readonly hasSessionStopEscalation: boolean;
}): {
  scheduledJobCount: number;
  harnessStopAllReady: boolean;
  showStopAll: boolean;
  stopAllLabel: string;
} {
  const {
    items,
    managedCommandCount,
    stoppable,
    stopAllPending,
    hasSessionStopEscalation,
  } = input;
  const scheduledJobCount = items.filter((item) => item.kind === "cron").length;
  const hasHarnessStopTarget = items.some((item) => item.kind !== "cron");
  const onlyCronItems = scheduledJobCount > 0 && !hasHarnessStopTarget;
  return {
    scheduledJobCount,
    harnessStopAllReady: !onlyCronItems && stoppable && !stopAllPending,
    showStopAll: !onlyCronItems || managedCommandCount > 0,
    // "Stop other items" promises the scheduled job survives the click. That
    // is only true while the click stays a plain Stop all - once a gated
    // command forces the session-stop escalation, confirming ends every
    // harness item sharing the provider session, the cron job included, so
    // the button has to carry the same "Stop all" label the plain, non-cron
    // escalation path already uses.
    stopAllLabel:
      scheduledJobCount > 0 && !hasSessionStopEscalation
        ? "Stop other items"
        : "Stop all",
  };
}

function backgroundStopLabel(kind: BackgroundItem["kind"]): string {
  if (kind === "wakeup") return "Cancel wake";
  // Not "Stop Waiting": stopping a wait abandons the reset it was waiting for
  // and lets the failure stand, which is a decision, not a cancellation of
  // work in flight.
  if (kind === "fallback-wait") return "Stop waiting";
  return `Stop ${backgroundKindLabel(kind)}`;
}

function BackgroundKindIcon(props: { readonly kind: BackgroundItem["kind"] }) {
  const Icon = BACKGROUND_KIND_ICONS[props.kind];
  return <Icon aria-hidden className="size-3.5 shrink-0 text-primary/80" />;
}

function itemScheduledFor(item: BackgroundItem): number | null {
  return item.kind === "wakeup" ? item.scheduledFor : null;
}

// The workflow row's aggregate story - current phase, the most recently
// active fleet-agent label, and finished/started counts - matching what the
// transcript's workflow card shows in its own live line. Any piece
// the host hasn't populated yet is omitted rather than shown as a placeholder.
function workflowRowSummary(
  item: Extract<BackgroundItem, { kind: "workflow" }>,
): string | null {
  const counts =
    item.agentsFinished !== null && item.agentsStarted !== null
      ? `${item.agentsFinished}/${item.agentsStarted} done`
      : null;
  const parts = [item.phase, item.activeLabel, counts].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : parts.join(" · ");
}

function formatWakeupTime(scheduledFor: number): string {
  const date = new Date(scheduledFor);
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}

function backgroundItemDisplayTitle(item: BackgroundItem, now: number): string {
  if (item.kind === "wakeup") {
    const scheduledFor = itemScheduledFor(item);
    const time =
      scheduledFor === null ? "scheduled time" : formatWakeupTime(scheduledFor);
    return `Waiting until ${time} · ${item.title}`;
  }
  if (item.kind === "workflow") {
    const summary = workflowRowSummary(item);
    return summary === null ? item.title : `${item.title} — ${summary}`;
  }
  if (item.kind === "mcp") {
    // The structured MCP identity beats the freeform title (which mirrors the
    // CLI's "server/tool" description and degrades with old hosts).
    return `${item.serverName} · ${item.toolName}`;
  }
  if (item.kind === "fallback-wait") {
    // The account being waited on, from the row's own wire fields, so this
    // never joins against a providers list to title itself. `profileLabel` is
    // null for the ambient profile - a real state, not a missing one - and the
    // provider alone is the honest title then.
    //
    // The DISPLAY name, never the raw wire id: the copy table fixes "Claude
    // Code", and `claude-code` is a value the user has no reason to recognise.
    const providerLabel = fallbackProviderLabelFor(item.providerId);
    const account =
      item.profileLabel === null
        ? providerLabel
        : `${providerLabel} · ${item.profileLabel}`;
    // A verified reset time is required. Use the shared 12-hour format to
    // distinguish waits from scheduled wakes shown on a 24-hour clock.
    return `Waiting for ${account}'s limit · resumes ${formatWaitTime(item.scheduledFor, now)}`;
  }
  return item.title;
}

/**
 * The disabled-stop tooltip for a command whose provider build has no
 * per-command stop lever. Built entirely from the wire data (provider label +
 * version floor) so this file never learns a provider version - see the
 * `individualStopUnavailable` field's protocol doc.
 */
function individualStopUnavailableLabel(item: BackgroundItem): string | null {
  if (item.kind !== "command" || item.individualStopUnavailable === null) {
    return null;
  }
  const { providerLabel, minVersion } = item.individualStopUnavailable;
  const versionClause =
    minVersion === null
      ? `a newer ${providerLabel}`
      : `${providerLabel} ${minVersion} or newer`;
  return `Stopping this command needs ${versionClause}. Use Stop all to stop the ${providerLabel} session.`;
}

function BackgroundStopButton(props: {
  readonly label: string;
  readonly iconOnly: boolean;
  readonly disabled: boolean;
  readonly testId: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <TooltipWrapper
      label={props.iconOnly ? props.label : undefined}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0"
          disabled={props.disabled}
          aria-label={props.iconOnly ? props.label : undefined}
          data-testid={props.testId}
          onClick={(event) => {
            event.stopPropagation();
            props.onClick();
          }}
        >
          <Square aria-hidden className="size-3" />
          {props.iconOnly ? null : props.label}
        </Button>
      </span>
    </TooltipWrapper>
  );
}

/**
 * One shell whose last output a committed Stop fence is holding back.
 *
 * Rendered without the running rows' drag handle or elapsed timer: what this
 * row is about is a hold, not a process making progress, and a live timer
 * beside the word "Held" reads as a contradiction. What it has instead is a
 * door onto the output, so a person can see what is being held before
 * deciding to take it.
 *
 * A chat wake or fresh output can release the hold. Deliver does so now.
 * A quiet shell can still be running, and this is its only row. Use live
 * status for the glyph and stop action.
 */
function HeldManagedCommandRow(props: {
  readonly held: HeldManagedCommandUpdate;
  /** The shell's record, ended or not; null when the chat's set omits it. */
  readonly command: ChatManagedCommand | null;
  readonly epicId: string;
  readonly hostId: string;
  readonly stoppable: boolean;
  readonly onOpen: ManagedCommandDoor | null;
}) {
  const { held, command, onOpen } = props;
  const noun = chatNoun(useTileChatTitleKind());
  const shellHostId = command?.hostId ?? null;
  const content = (
    <>
      {command !== null && command.status.state === "running" ? (
        <ManagedCommandMonitorIcon
          monitoring={command.monitoring}
          decorative
          className="size-3.5 shrink-0 text-foreground/40"
        />
      ) : (
        <PauseCircle
          aria-hidden
          className="size-3.5 shrink-0 text-foreground/40"
        />
      )}
      <ManagedCommandTitleWithHost
        shellHostId={shellHostId}
        chatHostId={props.hostId}
        showTooltip={false}
      >
        <span
          className={cn(
            "min-w-0 truncate text-foreground/85",
            CHAT_DOCK_PANEL_ROW_TEXT,
          )}
        >
          {held.description}
        </span>
      </ManagedCommandTitleWithHost>
      <span
        className={cn(
          "shrink-0 text-muted-foreground",
          CHAT_DOCK_PANEL_ROW_TEXT,
        )}
      >
        Held
      </span>
    </>
  );
  return (
    <li className="m-0">
      <div
        className={cn("group", CHAT_DOCK_PANEL_ROW, "hover:bg-foreground/8")}
        style={{ paddingLeft: chatDockPanelRowTreeInset(0) }}
      >
        <TooltipWrapper
          label={
            <ManagedCommandHostTooltip
              shellHostId={shellHostId}
              chatHostId={props.hostId}
            >
              {`${held.description} — output that arrived as this ${noun} was stopped is held back. It reaches the ${noun} when the ${noun} next wakes (a message or a resume), or right now with Deliver.`}
            </ManagedCommandHostTooltip>
          }
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <button
            type="button"
            data-testid={`held-managed-command-row-${held.commandId}`}
            disabled={onOpen === null}
            onClick={() => {
              onOpen?.(held.commandId, shellHostId);
            }}
            className={CHAT_DOCK_PANEL_ROW_BUTTON}
          >
            {content}
          </button>
        </TooltipWrapper>
        <span className="inline-flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {props.stoppable && command !== null ? (
            <ManagedCommandStopAction
              command={command}
              epicId={props.epicId}
              hostId={props.hostId}
              className={undefined}
            />
          ) : null}
        </span>
      </div>
    </li>
  );
}

/** What a running-shell row says after its name: an owed stop, or its clock. */
function ManagedCommandRowState(props: {
  readonly command: ChatManagedCommand;
}) {
  const { command } = props;
  if (command.stopPending === true) {
    return <ManagedCommandStopPendingPill className="shrink-0" />;
  }
  if (command.starting === true || command.statusUnknown === true) {
    return (
      <span
        className={cn(
          "shrink-0 text-muted-foreground",
          CHAT_DOCK_PANEL_ROW_TEXT,
        )}
      >
        {command.starting === true ? "Starting…" : "Status unavailable"}
      </span>
    );
  }
  if (command.status.state !== "running") return null;
  return <LiveElapsed startedAt={command.status.startedAtMs} />;
}

/**
 * The glyph distinguishes a supervised shell from a harness monitor. The
 * title already says Monitor or Shell, so a kind pill would repeat it.
 * Both change in place when monitoring changes.
 *
 * Stop belongs here. Deletion destroys output history and belongs in the
 * output window. Dragging uses the transcript card payload so the canvas
 * can place the same window wherever the user drops it.
 */
function ManagedCommandRow(props: {
  readonly command: ChatManagedCommand;
  readonly epicId: string;
  readonly hostId: string;
  readonly viewTabId: string;
  readonly stoppable: boolean;
  readonly onOpen: ManagedCommandDoor | null;
}) {
  const { command, epicId, hostId, viewTabId, onOpen } = props;
  const shellHostId = command.hostId ?? null;
  const effectiveHostId = shellHostId ?? hostId;
  const isStarting = command.starting === true;
  const title = managedCommandTitle(command);
  const tile = useMemo(
    () =>
      makeManagedCommandOutputTileRef({
        commandId: command.id,
        hostId: effectiveHostId,
      }),
    [command.id, effectiveHostId],
  );
  const dragData = useMemo<EpicCanvasManagedCommandOutputDragData>(
    () => ({
      kind: MANAGED_COMMAND_OUTPUT_DND_TYPE,
      epicId,
      viewTabId,
      tile,
    }),
    [epicId, viewTabId, tile],
  );
  // The same chat can be open in two tiles of one view, so the command id alone
  // would register duplicate draggables and let a gesture bind to the other
  // copy's node. The occurrence key keeps ids unique per mounted row; the drop
  // reads the payload, never the id.
  const occurrenceId = useId();
  const dragDisabled = useDragSourceDisabled() || isStarting;
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: getPaneScopedDndId(
      viewTabId,
      getManagedCommandOutputDragId(`${command.id}:${occurrenceId}`),
    ),
    data: dragData,
    disabled: dragDisabled,
  });
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";

  const content = (
    <>
      <ManagedCommandMonitorIcon
        monitoring={command.monitoring}
        decorative
        className="size-3.5 text-primary/80"
      />
      <ManagedCommandTitleWithHost
        shellHostId={shellHostId}
        chatHostId={hostId}
        showTooltip={false}
      >
        <span
          className={cn(
            "min-w-0 truncate text-foreground/85",
            CHAT_DOCK_PANEL_ROW_TEXT,
          )}
        >
          {title}
        </span>
      </ManagedCommandTitleWithHost>
      <ManagedCommandRowState command={command} />
    </>
  );
  return (
    <li className="m-0">
      <div
        className={cn(
          "group",
          CHAT_DOCK_PANEL_ROW,
          "hover:bg-foreground/8",
          isDragging ? "opacity-50" : null,
        )}
        style={{ paddingLeft: chatDockPanelRowTreeInset(0) }}
      >
        <TooltipWrapper
          label={
            <ManagedCommandHostTooltip
              shellHostId={shellHostId}
              chatHostId={hostId}
            >
              {title}
            </ManagedCommandHostTooltip>
          }
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <button
            ref={setNodeRef}
            {...listeners}
            type="button"
            data-testid={`managed-command-background-row-${command.id}`}
            disabled={onOpen === null || isStarting}
            onClick={() => {
              if (!isStarting) onOpen?.(command.id, shellHostId);
            }}
            className={cn(
              CHAT_DOCK_PANEL_ROW_BUTTON,
              // No grab affordance where the gesture is gone.
              dragDisabled ? null : grabCursor,
            )}
          >
            {content}
          </button>
        </TooltipWrapper>
        <span className="inline-flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {props.stoppable ? (
            <ManagedCommandStopAction
              command={command}
              epicId={props.epicId}
              hostId={props.hostId}
              className={undefined}
            />
          ) : null}
        </span>
      </div>
    </li>
  );
}

function BackgroundTreeRows(props: {
  readonly nodes: ReadonlyArray<BackgroundTreeNode>;
  readonly depth: number;
  readonly stoppable: boolean;
  readonly pendingStopTaskIds: ReadonlySet<string>;
  readonly onItemClick: (item: BackgroundItem) => void;
  readonly onStopItem: (taskId: string) => string | null;
}) {
  return (
    <>
      {props.nodes.map((node) => (
        <BackgroundTreeRow
          key={node.taskId}
          node={node}
          depth={props.depth}
          stoppable={props.stoppable}
          pendingStopTaskIds={props.pendingStopTaskIds}
          onItemClick={props.onItemClick}
          onStopItem={props.onStopItem}
        />
      ))}
    </>
  );
}

function BackgroundTreeRow(props: {
  readonly node: BackgroundTreeNode;
  readonly depth: number;
  readonly stoppable: boolean;
  readonly pendingStopTaskIds: ReadonlySet<string>;
  readonly onItemClick: (item: BackgroundItem) => void;
  readonly onStopItem: (taskId: string) => string | null;
}) {
  const { node } = props;
  const item = node.item;
  // The static title is discarded for fallback waits. BackgroundWaitTitle
  // reads the minute clock there so other rows need no clock subscription.
  const displayTitle =
    item === null ? node.title : backgroundItemDisplayTitle(item, 0);
  const titleNode: ReactNode =
    item !== null && item.kind === "fallback-wait" ? (
      <BackgroundWaitTitle item={item} />
    ) : (
      displayTitle
    );

  return (
    <li className="m-0">
      <div
        className={cn(
          "group",
          CHAT_DOCK_PANEL_ROW,
          "hover:bg-foreground/8",
          item === null ? "text-muted-foreground" : null,
        )}
        style={{ paddingLeft: chatDockPanelRowTreeInset(props.depth) }}
      >
        {item === null && (
          <TooltipWrapper
            label={displayTitle}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <div className={CHAT_DOCK_PANEL_ROW_CONTENT}>
              <BackgroundKindIcon kind={node.kind} />
              <span
                className={cn(
                  "block min-w-0 flex-1 truncate text-muted-foreground",
                  CHAT_DOCK_PANEL_ROW_TEXT,
                )}
              >
                {displayTitle}
              </span>
              <span
                className={cn(
                  "shrink-0 rounded bg-muted px-1.5 py-0.5 uppercase text-muted-foreground",
                  CHAT_DOCK_PANEL_ROW_TEXT,
                )}
              >
                {backgroundKindLabel(node.kind)}
              </span>
            </div>
          </TooltipWrapper>
        )}
        {item?.kind === "cron" && (
          <div
            data-testid={`cron-background-row-${item.taskId}`}
            className="min-w-0 flex-1 py-1"
          >
            <div className="flex min-w-0 items-center gap-2">
              <BackgroundKindIcon kind="cron" />
              <span className="min-w-0 flex-1 text-ui-xs font-medium text-foreground/85">
                {item.humanSchedule}
              </span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-ui-xs uppercase text-muted-foreground">
                {backgroundKindLabel(item.kind)}
              </span>
            </div>
            <p className="mt-1 break-words text-ui-xs text-muted-foreground">
              Schedule · <code>{item.schedule}</code>
            </p>
            <CronNextRun scheduledFor={item.scheduledFor} />
            <p className="mt-1 whitespace-pre-wrap break-words text-ui-xs text-foreground/85">
              {item.prompt}
            </p>
            <p className="mt-1 text-ui-xs text-muted-foreground">
              scheduled jobs run while the session is otherwise alive, and stop
              ten minutes after the last real activity — a job already running
              at that moment finishes first
            </p>
          </div>
        )}
        {item !== null && item.kind !== "cron" && (
          <>
            <TooltipWrapper
              label={titleNode}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <button
                type="button"
                className={cn(CHAT_DOCK_PANEL_ROW_BUTTON, "cursor-pointer")}
                onClick={() => props.onItemClick(item)}
              >
                <BackgroundKindIcon kind={item.kind} />
                <span
                  className={cn(
                    "block min-w-0 flex-1 truncate text-foreground/85",
                    CHAT_DOCK_PANEL_ROW_TEXT,
                  )}
                >
                  {titleNode}
                </span>
                {item.kind === "mcp" && item.startedAt !== null ? (
                  <LiveElapsed startedAt={item.startedAt} />
                ) : null}
                <span
                  className={cn(
                    "shrink-0 rounded bg-muted px-1.5 py-0.5 uppercase text-muted-foreground",
                    CHAT_DOCK_PANEL_ROW_TEXT,
                  )}
                >
                  {backgroundKindLabel(item.kind)}
                </span>
              </button>
            </TooltipWrapper>
            <span className="inline-flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <BackgroundStopButton
                label={
                  individualStopUnavailableLabel(item) ??
                  backgroundStopLabel(item.kind)
                }
                iconOnly
                disabled={
                  individualStopUnavailableLabel(item) !== null ||
                  !props.stoppable ||
                  props.pendingStopTaskIds.has(item.taskId)
                }
                testId={undefined}
                onClick={() => props.onStopItem(item.taskId)}
              />
            </span>
          </>
        )}
      </div>
      {node.children.length > 0 ? (
        <ul role="group" className="relative space-y-0.5">
          <TreeGroupGuide parentDepth={props.depth} />
          <BackgroundTreeRows
            nodes={node.children}
            depth={props.depth + 1}
            stoppable={props.stoppable}
            pendingStopTaskIds={props.pendingStopTaskIds}
            onItemClick={props.onItemClick}
            onStopItem={props.onStopItem}
          />
        </ul>
      ) : null}
    </li>
  );
}

/**
 * A fallback-wait row's title, isolated in its own leaf.
 *
 * The minute clock lives HERE and nowhere else in the row: this is the only
 * kind whose title reads `now` (whether the resume time is far enough out to
 * need its weekday, via `formatWaitTime`), so subscribing at this depth means
 * the tick repaints this leaf alone - not the icon, the badge, the stop
 * button, or any sibling row in the panel. Same shape the routing card's
 * `CountdownHeadline` uses to isolate its own countdown from the card.
 *
 * Returns a bare fragment rather than a `<span>`: the caller renders this
 * both as the row's visible title AND as the tooltip's `label` (which takes a
 * `ReactNode` for exactly this reason), and neither call site wants an extra
 * wrapping element.
 */
function BackgroundWaitTitle({
  item,
}: {
  readonly item: Extract<BackgroundItem, { kind: "fallback-wait" }>;
}) {
  const now = useSampledNow();
  return <>{backgroundItemDisplayTitle(item, now)}</>;
}

// Keep the minute-clock subscription in this leaf so a tick does not repaint
// the cron row's schedule, prompt or session-lifetime explanation.
function CronNextRun({
  scheduledFor,
}: {
  readonly scheduledFor: number | null;
}) {
  const now = useSampledNow();
  if (scheduledFor === null || scheduledFor <= now) return null;
  // A weekday alone cannot identify a monthly or yearly job's next run.
  const time =
    scheduledFor - now > 7 * 24 * 60 * 60 * 1_000
      ? formatResetFullDateTime(scheduledFor)
      : formatWaitTime(scheduledFor, now);
  return <p className="mt-1 text-ui-xs text-foreground/85">Next run {time}</p>;
}

function BackgroundPanelActions(props: {
  readonly heldCount: number;
  readonly managedDeliverable: boolean;
  readonly deliverHeldPending: boolean;
  readonly showStopAll: boolean;
  readonly stopAllLabel: string;
  readonly stopAllDisabled: boolean;
  readonly onDeliver: () => void;
  readonly onStopAll: () => void;
}) {
  const noun = chatNoun(useTileChatTitleKind());
  return (
    <>
      {props.heldCount > 0 ? (
        <TooltipWrapper
          label={`Wake the ${noun} now with the output Stop held back. Otherwise it arrives when the ${noun} next wakes (a message or a resume).`}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0"
              disabled={!props.managedDeliverable || props.deliverHeldPending}
              data-testid="background-deliver-held"
              onClick={() => {
                // Null, not the rendered ids: Deliver means "everything you
                // are holding for me", and naming the ids this panel happens
                // to show would silently skip a hold installed between
                // render and click.
                props.onDeliver();
              }}
            >
              {props.deliverHeldPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="background-deliver-held-spinner"
                  variant={undefined}
                />
              ) : null}
              {props.heldCount === 1 ? "Deliver" : `Deliver ${props.heldCount}`}
            </Button>
          </span>
        </TooltipWrapper>
      ) : null}
      {props.showStopAll ? (
        <BackgroundStopButton
          label={props.stopAllLabel}
          iconOnly={false}
          disabled={props.stopAllDisabled}
          testId="background-stop-all"
          onClick={props.onStopAll}
        />
      ) : null}
    </>
  );
}

export function BackgroundItemsPanel(props: {
  readonly items: ReadonlyArray<BackgroundItem>;
  readonly epicId: string;
  readonly chatId: string;
  /** The canvas view a dragged-out shell window lands in. */
  readonly viewTabId: string;
  readonly canAct: boolean;
  readonly readOnly: boolean;
  readonly pendingStopTaskIds: ReadonlySet<string>;
  readonly stopAllPending: boolean;
  /** The in-flight session-scoped stop (both its phases) - see the store. */
  readonly sessionStopPending: boolean;
  /** Feeds the confirm dialog's "the active turn will also be stopped" line. */
  readonly turnActive: boolean;
  readonly scrollRegionMaxHeightClass: string;
  /** A hairline above this panel, because a sibling drew before it in the
   *  dock's shared frame (L-97). */
  readonly separated: boolean;
  readonly onItemClick: (item: BackgroundItem) => void;
  readonly onStopItem: (taskId: string) => string | null;
  readonly onStopAll: () => string | null;
  readonly onStopSession: () => string | null;
}) {
  const extraRows = useContext(ChatStatusExtraRowsContext);
  const fresh = useContext(ChatStatusFreshContext);
  // Attached above the composer because its pill is the open one (L-142).
  const attached = useChatDockSectionAttached("background");
  const [open, setOpen] = useState(false);
  const [committedRememberedByTaskId, setCommittedRememberedByTaskId] =
    useState<ReadonlyMap<string, RememberedBackgroundNode>>(() => new Map());
  // A harness background item is stopped over the chat's own stream, so it
  // needs that stream open. A managed command is stopped by an RPC to its
  // host, which a reconnecting chat has no bearing on - gating it on `canAct`
  // too left a reconnecting chat with no way to stop a runaway shell. Read-only
  // views must still suppress both actions.
  const managedStoppable = !props.readOnly;
  const stoppable = props.canAct && managedStoppable;
  // Deliver takes `managedStoppable`'s rule and not `stoppable`'s, for the
  // reason written above it: it is an RPC to the shell's own host, so a
  // reconnecting chat stream has no bearing on it. A viewer is a different
  // matter - the host refuses their Deliver, so offering it could only ever
  // produce an error toast.
  const managedDeliverable = managedStoppable;
  const items = useMemo(() => dedupeByTaskId(props.items), [props.items]);
  const rememberedByTaskId = useMemo(
    () => buildRememberedBackgroundNodes(items, committedRememberedByTaskId),
    [items, committedRememberedByTaskId],
  );
  // Adjust state during render (React-endorsed pattern for "remember the
  // latest derived value once inputs settle") instead of an effect: an
  // effect-based setState here would cascade an extra commit/paint on every
  // items change, whereas this conditional update resolves within the same
  // render pass before anything is painted.
  const [previousItemsForRemembering, setPreviousItemsForRemembering] =
    useState<typeof items | null>(null);
  if (items !== previousItemsForRemembering) {
    setPreviousItemsForRemembering(items);
    setCommittedRememberedByTaskId(rememberedByTaskId);
  }
  const tree = useMemo(
    () => buildBackgroundTree(items, rememberedByTaskId),
    [items, rememberedByTaskId],
  );
  const hostId = useTabHostId();
  // The version gate, read off the items themselves: any command the host
  // flagged as not individually stoppable turns "Stop all" into the
  // session-scoped escalation, which asks first - the click would otherwise
  // do more than the label says (kill the provider session, and a live turn
  // with it). Computed ahead of `cronStopControlState` because the button's
  // label depends on it too - see the comment there.
  const sessionStopEscalation = useMemo(() => {
    for (const item of items) {
      if (item.kind === "command" && item.individualStopUnavailable !== null) {
        return item.individualStopUnavailable;
      }
    }
    return null;
  }, [items]);
  // Read from the same store the rows below read, so the header can never
  // claim a count the list does not show. Scoped to the TAB's bound host,
  // which is the host this panel's chat session was opened under.
  const {
    commands: managedCommands,
    allCommands: allManagedCommands,
    held: heldManagedCommands,
    forwards: portForwards,
  } = useFreshChatBackgroundState(props.epicId, props.chatId, hostId, fresh);
  const { scheduledJobCount, harnessStopAllReady, showStopAll, stopAllLabel } =
    cronStopControlState({
      items,
      managedCommandCount: managedCommands.length,
      stoppable,
      stopAllPending: props.stopAllPending,
      hasSessionStopEscalation: sessionStopEscalation !== null,
    });
  // A held shell may still be running. Show its held row only.
  const heldCommandIds = useMemo(
    () => new Set(heldManagedCommands.map((held) => held.commandId)),
    [heldManagedCommands],
  );
  // Most held shells have ended, so a held row reads its shell from the whole
  // set: the running list would lose the host its label and its door need.
  const managedCommandById = useMemo(
    () => new Map(allManagedCommands.map((command) => [command.id, command])),
    [allManagedCommands],
  );
  const runningOnlyManagedCommands = useMemo(
    () => managedCommands.filter((command) => !heldCommandIds.has(command.id)),
    [managedCommands, heldCommandIds],
  );
  // The chip's number comes from the same helper, so the two cannot disagree.
  const counts = backgroundSectionCounts({
    tree,
    runningManagedCommandIds: managedCommands.map((command) => command.id),
    heldManagedCommandIds: heldManagedCommands.map((held) => held.commandId),
    portForwardCount: portForwards.length,
  });
  const baseSummary = backgroundHeaderSummary(counts);
  const extraCount = extraRows.filter((row) => row.countable).length;
  const headerSummary = statusSummary(fresh, baseSummary, extraCount);
  const deliverHeld = useManagedCommandDeliverHeld(props.chatId);
  const deliverHeldPending = useManagedCommandDeliverHeldIsPending(
    props.chatId,
  );
  // Each shell opens against its own host (`command.hostId ?? tabHostId`).
  const openManagedCommand = useManagedCommandDoor();
  const stopAllManagedCommands = useManagedCommandStopAll(props.chatId);
  // Cross-instance: the same chat can be open in two tiles, and each panel
  // owns its own mutation observer - the shared read is what keeps the second
  // tile's button dead while the first tile's batch runs.
  const stopAllManagedPending = useManagedCommandStopAllIsPending(props.chatId);
  const stoppableManagedCommands = useMemo(
    () =>
      managedCommands.filter(
        (command) => command.starting !== true && command.stopPending !== true,
      ),
    [managedCommands],
  );
  // Gate the two Stop all actions independently. A chat reconnect need
  // not block host RPCs. Skip starting and stop-pending commands. Include
  // held running shells even though they have no separate running row.
  const managedStopAllReady =
    managedStoppable &&
    stoppableManagedCommands.length > 0 &&
    !stopAllManagedPending;
  const [confirmingSessionStop, setConfirmingSessionStop] = useState(false);
  // One button, one rule: live while there is something it can do, dead while
  // anything it started is still in flight. Re-enabling as soon as one half
  // finished let a second press resubmit the finished half mid-flight.
  const stopAllDisabled =
    (!harnessStopAllReady && !managedStopAllReady) ||
    props.stopAllPending ||
    stopAllManagedPending ||
    props.sessionStopPending;
  const stopAllManaged = () => {
    if (!managedStopAllReady) return;
    stopAllManagedCommands.mutate({
      epicId: props.epicId,
      chatHostId: hostId,
      targets: stoppableManagedCommands.map((command) => ({
        hostId: command.hostId ?? hostId,
        commandId: command.id,
      })),
    });
  };
  const stopAll = () => {
    if (sessionStopEscalation !== null && stoppable) {
      setConfirmingSessionStop(true);
      return;
    }
    if (harnessStopAllReady) props.onStopAll();
    stopAllManaged();
  };
  const confirmSessionStop = () => {
    // The session kill covers every harness item (they share the provider
    // process); the managed shells ride their own host RPC, exactly as a
    // plain Stop all would send it. A null send means the stream can no
    // longer act (disconnected, or access revoked after the dialog opened) -
    // keep the dialog open and leave the managed shells alone rather than
    // half-executing a confirmation that silently did nothing to the gated
    // command.
    if (props.onStopSession() === null) return;
    setConfirmingSessionStop(false);
    stopAllManaged();
  };
  // Count every affected row, not just root tree groups - a parent command
  // with running children would otherwise understate the dialog's blast
  // radius. Scheduled jobs share the provider session and end with it.
  // Wakeup rows are excluded: host-owned wakes survive a session stop (the
  // handler never touches them), so counting them would be a false promise.
  const panelItemCount =
    items.filter((item) => item.kind !== "wakeup").length +
    managedCommands.length;

  const actions = (
    <BackgroundPanelActions
      heldCount={heldManagedCommands.length}
      managedDeliverable={managedDeliverable}
      deliverHeldPending={deliverHeldPending}
      showStopAll={showStopAll}
      stopAllLabel={stopAllLabel}
      stopAllDisabled={stopAllDisabled}
      onStopAll={stopAll}
      onDeliver={() => {
        deliverHeld.mutate({
          hostId,
          epicId: props.epicId,
          chatId: props.chatId,
          commandIds: null,
        });
      }}
    />
  );

  const list = (
    <ul className={cn("m-0 list-none", CHAT_DOCK_PANEL_LIST)}>
      {!fresh && (
        <li className="m-0">
          <div className={CHAT_DOCK_PANEL_ROW}>
            <div className={CHAT_DOCK_PANEL_ROW_CONTENT}>
              Status unavailable
            </div>
          </div>
        </li>
      )}
      {extraRows.map((row) => (
        <li key={row.id} className="m-0">
          <div className={CHAT_DOCK_PANEL_ROW}>
            <div className={CHAT_DOCK_PANEL_ROW_CONTENT}>{row.content}</div>
          </div>
        </li>
      ))}
      {heldManagedCommands.map((held) => (
        <HeldManagedCommandRow
          key={`held-${held.commandId}`}
          held={held}
          command={managedCommandById.get(held.commandId) ?? null}
          epicId={props.epicId}
          hostId={hostId}
          stoppable={managedStoppable}
          onOpen={openManagedCommand}
        />
      ))}
      {runningOnlyManagedCommands.map((command) => (
        <ManagedCommandRow
          key={command.id}
          command={command}
          epicId={props.epicId}
          hostId={hostId}
          viewTabId={props.viewTabId}
          stoppable={managedStoppable}
          onOpen={openManagedCommand}
        />
      ))}
      {portForwards.map((forward) => (
        <PortForwardRow
          key={forward.forwardId}
          forward={forward}
          stoppable={managedStoppable}
        />
      ))}
      <BackgroundTreeRows
        nodes={tree}
        depth={0}
        stoppable={stoppable}
        pendingStopTaskIds={props.pendingStopTaskIds}
        onItemClick={props.onItemClick}
        onStopItem={props.onStopItem}
      />
    </ul>
  );

  const sessionStopDialog = (
    <SessionStopConfirmDialog
      escalation={sessionStopEscalation}
      open={confirmingSessionStop}
      onOpenChange={setConfirmingSessionStop}
      itemCount={panelItemCount}
      scheduledJobCount={scheduledJobCount}
      turnActive={props.turnActive}
      isPending={props.sessionStopPending}
      onConfirm={confirmSessionStop}
    />
  );

  if (attached) {
    return (
      <>
        <ChatDockPillActions>{actions}</ChatDockPillActions>
        <ChatDockAttachedPanelBody
          section="background"
          testId="background-items-list"
        >
          {list}
        </ChatDockAttachedPanelBody>
        {sessionStopDialog}
      </>
    );
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(props.separated ? "border-t border-border/50" : null)}
      data-testid="background-items-panel"
      variant="panel"
    >
      <div className="flex items-stretch">
        <BackgroundItemsHeader
          open={open}
          headerSummary={headerSummary}
          running={counts.working}
        />
        <div className="flex shrink-0 items-center gap-1 pr-1.5">{actions}</div>
      </div>
      <CollapsibleContent>
        <div
          data-testid="background-items-list"
          data-native-scrollbar="true"
          className={cn(
            "overflow-y-auto border-t border-border/50",
            props.scrollRegionMaxHeightClass,
          )}
        >
          {list}
        </div>
      </CollapsibleContent>
      {sessionStopDialog}
    </Collapsible>
  );
}

function SessionStopConfirmDialog(props: {
  readonly escalation: { readonly providerLabel: string } | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly itemCount: number;
  readonly scheduledJobCount: number;
  readonly turnActive: boolean;
  readonly isPending: boolean;
  readonly onConfirm: () => void;
}) {
  if (props.escalation === null) return null;
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Stop the ${props.escalation.providerLabel} session?`}
      description={sessionStopDialogDescription({
        providerLabel: props.escalation.providerLabel,
        itemCount: props.itemCount,
        scheduledJobCount: props.scheduledJobCount,
        turnActive: props.turnActive,
      })}
      cascadeSummary={null}
      actionLabel="Stop session"
      isPending={props.isPending}
      onConfirm={props.onConfirm}
    />
  );
}

/**
 * The escalation dialog's body, assembled from wire data so the panel never
 * hardcodes a provider or version. Sentence order is the agreed copy: the
 * limitation, the blast radius, the turn (only when one is live).
 */
function sessionStopDialogDescription(input: {
  readonly providerLabel: string;
  readonly itemCount: number;
  readonly scheduledJobCount: number;
  readonly turnActive: boolean;
}): string {
  const blastRadius =
    input.itemCount === 1
      ? "Stopping the session ends its background item."
      : `Stopping the session ends all ${input.itemCount} background items.`;
  return [
    `This ${input.providerLabel} version can't stop background commands individually.`,
    blastRadius,
    ...(input.scheduledJobCount > 0
      ? [
          `This includes ${input.scheduledJobCount} scheduled ${input.scheduledJobCount === 1 ? "job" : "jobs"}.`,
        ]
      : []),
    ...(input.turnActive ? ["The active turn will also be stopped."] : []),
  ].join(" ");
}

export function BackgroundItemsHeader({
  open,
  headerSummary,
  running,
}: {
  open: boolean;
  headerSummary: string;
  /** A task or shell in the section is doing work now; a rate-limit wait is not. */
  running: boolean;
}) {
  return (
    <CollapsibleTrigger
      className="group/background flex min-w-0 flex-1 items-center text-left"
      variant="panel"
    >
      <ChevronDown
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-muted-foreground/70 transition-transform",
          open ? null : "-rotate-90",
        )}
      />
      <LivePulse
        size="xs"
        tone="active"
        running={running}
        ariaLabel="Background activity"
        className={undefined}
      />
      <span className="shrink-0 text-ui-xs font-medium text-foreground/85">
        Background
      </span>
      <span aria-hidden className="shrink-0 text-muted-foreground/40">
        ·
      </span>
      <span
        data-testid="background-header-summary"
        className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground"
      >
        {headerSummary}
      </span>
    </CollapsibleTrigger>
  );
}
