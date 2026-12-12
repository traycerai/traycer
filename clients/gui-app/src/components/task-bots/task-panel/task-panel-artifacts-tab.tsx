import { useMemo, type ReactNode } from "react";
import { CheckCheck, MessageSquare, MoreHorizontal } from "lucide-react";
import { ARTIFACT_PANEL_EXCLUDED_TYPES } from "@/components/epic-canvas/add-node-options";
import { DeletedArtifactsOpenMenuItem } from "@/components/epic-canvas/deleted-artifacts/deleted-artifacts-open-menu-item";
import { ArtifactNodeIcon } from "@/components/epic-canvas/sidebar/artifact-row-view";
import { TreePanelActions } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useUnreadArtifactReadTargets } from "@/components/epic-canvas/sidebar/epic-sidebar-panel-filters";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { SidebarContextMenuItems } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import { useArtifactRowMenuEntries } from "@/components/epic-canvas/sidebar/use-artifact-row-menu-entries";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_LABELS,
  FILE_ARTIFACT_VIEWER_ICONS,
} from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicFileArtifactViewer,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  isArtifactUnread,
  useArtifactReadStateStore,
} from "@/stores/epics/artifact-read-state-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { TaskBotSummary } from "./task-bots-model";
import {
  taskArtifactEntries,
  type TaskArtifactEntry,
} from "./task-artifacts-model";
import { PanelEmpty, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { openTaskArtifact } from "./task-panel-open";
import { panelTimeLabel } from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useInFrontOnCanvas, useOpenTaskChatRows } from "./use-task-bots";

/** What the bots made in the task, newest first. */
export function TaskPanelArtifactsTab(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const artifacts = useEpicStore((state) => state.artifacts);
  const comments = useEpicStore((state) => state.commentThreads);
  const chats = useOpenTaskChatRows();
  const entries = useMemo(
    () => taskArtifactEntries({ artifacts, comments, chats, bots: props.bots }),
    [artifacts, chats, comments, props.bots],
  );
  const region = usePanelNodeReveal<HTMLDivElement>(entries);
  const tabId = useEpicViewTabId();
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const canMutate =
    isEditableRole(permissionRole) && connectionStatus !== "closed";
  return (
    <div
      ref={region}
      className="flex flex-col"
      data-testid="task-panel-artifacts"
    >
      <PanelGroupHeading
        label="Artifacts"
        count={entries.length}
        add={
          tabId === null ? null : (
            <TreePanelActions
              epicId={props.epicId}
              tabId={tabId}
              panelId="artifacts"
              addLabel="Add artifact"
              menuTestId="task-panel-add-artifact-menu"
              triggerTestId="task-panel-add-artifact"
              itemTestId={(type) => `task-panel-add-artifact-${type}`}
              excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
            />
          )
        }
        end={<TaskArtifactsMoreMenu epicId={props.epicId} />}
      />
      {entries.length === 0 ? (
        <PanelEmpty
          text="Nothing yet. What the bots make for you to read shows up here."
          action={null}
        />
      ) : (
        entries.map((entry) =>
          tabId === null ? (
            <TaskArtifactRowView
              key={entry.artifact.id}
              epicId={props.epicId}
              sessionHostId={props.sessionHostId}
              entry={entry}
              rightClassName={null}
            />
          ) : (
            <TaskArtifactRow
              key={entry.artifact.id}
              epicId={props.epicId}
              sessionHostId={props.sessionHostId}
              tabId={tabId}
              canMutate={canMutate}
              entry={entry}
            />
          ),
        )
      )}
    </div>
  );
}

/** The deleted artifacts, and clearing what is unread. */
function TaskArtifactsMoreMenu(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const unread = useUnreadArtifactReadTargets(epicId);
  const markRead = useArtifactReadStateStore((state) => state.markRead);
  const placement = useColumnOverlayPlacement("row");
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More artifact actions"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="More artifact actions"
            data-testid="task-panel-artifacts-more"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "end"}
        sideOffset={8}
      >
        <DeletedArtifactsOpenMenuItem epicId={epicId} />
        <DropdownMenuItem
          disabled={unread.length === 0}
          onSelect={() => {
            for (const artifact of unread) {
              markRead(epicId, artifact.id, artifact.updatedAt);
            }
          }}
        >
          <CheckCheck className="size-4" />
          Mark all as read
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * An artifact's row with its actions: the tree's row menu (export, rename,
 * copy ID, delete) on its "…" and on right-click, rename in place, and the
 * same confirmed delete.
 */
function TaskArtifactRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly tabId: string;
  readonly canMutate: boolean;
  readonly entry: TaskArtifactEntry;
}): ReactNode {
  const { epicId, tabId, canMutate, entry } = props;
  const { artifact } = entry;
  const nodeName = artifact.title;
  const {
    isRenaming,
    renameValue,
    setRenameValue,
    renameInputRef,
    startRename,
    commitRename,
    handleRenameKeyDown,
    performDelete,
    confirmDelete,
    confirmDeleteOpen,
    renderDeleteDialog,
    changeConfirmDeleteOpen,
    deleteDisclosure,
    deletePending,
    renameBusy,
  } = useArtifactRenameDelete({
    epicId,
    tabId,
    nodeId: artifact.id,
    nodeName,
    canMutate,
  });
  const menuEntries = useArtifactRowMenuEntries({
    nodeId: artifact.id,
    nodeName,
    canMutate,
    renameBusy,
    onStartRename: startRename,
    onPerformDelete: performDelete,
  });
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={isRenaming}>
          <div className="group/artifact-row relative">
            {isRenaming ? (
              <div className="flex items-center gap-2.5 px-2 py-1">
                <span className="flex shrink-0 text-muted-foreground">
                  <TaskArtifactIcon artifact={artifact} />
                </span>
                <Input
                  ref={renameInputRef}
                  size="sm"
                  value={renameValue}
                  onChange={(event) => {
                    setRenameValue(event.target.value);
                  }}
                  onBlur={commitRename}
                  onKeyDown={handleRenameKeyDown}
                  aria-label={`Rename ${nodeName}`}
                  data-testid="task-panel-artifact-rename-input"
                />
              </div>
            ) : (
              <>
                <TaskArtifactRowView
                  epicId={epicId}
                  sessionHostId={props.sessionHostId}
                  entry={entry}
                  rightClassName="group-hover/artifact-row:me-7 group-has-[[aria-expanded=true]]/artifact-row:me-7 pointer-coarse:me-7"
                />
                <SidebarRowMoreMenu
                  nodeId={artifact.id}
                  label={`Artifact actions for ${nodeName}`}
                  size="icon-xs"
                  entries={menuEntries}
                  // Shown on touch, where there is no hover to reveal it: an
                  // unseen menu over the row's time took the taps meant to
                  // open the artifact.
                  className="absolute end-1.5 top-1.5 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/artifact-row:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
                />
              </>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <SidebarContextMenuItems entries={menuEntries} />
        </ContextMenuContent>
      </ContextMenu>
      {renderDeleteDialog ? (
        <LazySidebarConfirmDialog
          blockedReason={null}
          open={confirmDeleteOpen}
          onOpenChange={changeConfirmDeleteOpen}
          title={`Delete ${artifact.kind} "${nodeName}"?`}
          description={deleteDisclosure.description}
          cascadeSummary={deleteDisclosure.cascadeSummary}
          cascadeNestedUnder={deleteDisclosure.cascadeNestedUnder}
          actionLabel="Delete"
          isPending={deletePending}
          onConfirm={confirmDelete}
        />
      ) : null}
    </>
  );
}

function TaskArtifactRowView(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly entry: TaskArtifactEntry;
  /** Moves the count and time aside while the row's "…" shows beside them. */
  readonly rightClassName: string | null;
}): ReactNode {
  const { epicId, entry } = props;
  const { artifact } = entry;
  const now = useSampledNow();
  const unread = useArtifactReadStateStore((state) =>
    isArtifactUnread({
      epicId,
      artifactId: artifact.id,
      updatedAt: artifact.updatedAt,
      seedAtByEpic: state.seedAtByEpic,
      lastSeenByArtifact: state.lastSeenByArtifact,
    }),
  );
  const kindLabel = EPIC_NODE_LABELS[artifact.kind];
  const inFront = useInFrontOnCanvas([artifact.id]);
  return (
    <PanelRow
      notice={null}
      subtitleLines="two"
      drag={null}
      testId="task-panel-artifact-row"
      nodeId={artifact.id}
      lead={<TaskArtifactIcon artifact={artifact} />}
      title={displayTitle(artifact.title, artifact.kind)}
      bold={unread}
      subtitle={
        entry.bot === null ? (
          kindLabel
        ) : (
          <>
            {kindLabel} ·{" "}
            <span className="inline-flex translate-y-0.5 align-bottom">
              <BotMascot
                chatId={entry.bot.id}
                appearance={entry.bot.appearance ?? null}
                size="xs"
              />
            </span>{" "}
            {displayTitle(entry.bot.title, "bot")}
          </>
        )
      }
      right={
        <span className={cn("flex items-center gap-1.5", props.rightClassName)}>
          {entry.comments > 0 ? (
            <TooltipWrapper
              label={commentsLabel(entry.comments)}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <span
                className="flex items-center gap-0.5"
                aria-label={commentsLabel(entry.comments)}
              >
                <MessageSquare className="size-3" />
                {String(entry.comments)}
              </span>
            </TooltipWrapper>
          ) : null}
          <span>{panelTimeLabel(artifact.updatedAt, now)}</span>
        </span>
      }
      active={inFront}
      onClick={() => {
        openTaskArtifact(epicId, artifact, props.sessionHostId);
      }}
    />
  );
}

function commentsLabel(count: number): string {
  return count === 1 ? "1 comment" : `${String(count)} comments`;
}

function TaskArtifactIcon(props: {
  readonly artifact: ArtifactProjection;
}): ReactNode {
  const { artifact } = props;
  const fileViewer = useEpicFileArtifactViewer(artifact.id);
  const colorMode = useSettingsStore((state) => state.artifactIconColorMode);
  const color = useSettingsStore(
    (state) => state.artifactIconColors[artifact.kind],
  );
  return (
    <ArtifactNodeIcon
      Icon={
        fileViewer === null
          ? EPIC_NODE_ICONS[artifact.kind]
          : FILE_ARTIFACT_VIEWER_ICONS[fileViewer]
      }
      artifactIconColorMode={colorMode}
      iconStyle={colorMode === "byType" ? { color } : undefined}
    />
  );
}
