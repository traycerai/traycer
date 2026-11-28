import { useMemo, type ReactNode } from "react";
import { CheckCheck, MessageSquare, MoreHorizontal } from "lucide-react";
import { ARTIFACT_PANEL_EXCLUDED_TYPES } from "@/components/epic-canvas/add-node-options";
import { DeletedArtifactsOpenMenuItem } from "@/components/epic-canvas/deleted-artifacts/deleted-artifacts-open-menu-item";
import { ArtifactNodeIcon } from "@/components/epic-canvas/sidebar/artifact-row-view";
import { TreePanelActions } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useUnreadArtifactReadTargets } from "@/components/epic-canvas/sidebar/epic-sidebar-panel-filters";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_LABELS,
  FILE_ARTIFACT_VIEWER_ICONS,
} from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { useEpicFileArtifactViewer } from "@/lib/epic-selectors";
import { useSampledNow } from "@/lib/relative-time";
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
import { PanelEmpty, PanelRow } from "./task-panel-parts";
import { openTaskArtifact } from "./task-panel-open";
import { panelTimeLabel } from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useOpenTaskChatRows } from "./use-task-bots";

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
  return (
    <div
      ref={region}
      className="flex flex-col"
      data-testid="task-panel-artifacts"
    >
      <TaskArtifactsActions epicId={props.epicId} />
      {entries.length === 0 ? (
        <PanelEmpty text="No artifacts in this task yet." />
      ) : (
        entries.map((entry) => (
          <TaskArtifactRow
            key={entry.artifact.id}
            epicId={props.epicId}
            sessionHostId={props.sessionHostId}
            entry={entry}
          />
        ))
      )}
    </div>
  );
}

/** Adding an artifact, the deleted ones, and clearing what is unread. */
function TaskArtifactsActions(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const tabId = useEpicViewTabId();
  const unread = useUnreadArtifactReadTargets(epicId);
  const markRead = useArtifactReadStateStore((state) => state.markRead);
  const placement = useColumnOverlayPlacement("row");
  return (
    <div className="flex items-center justify-end gap-0.5 px-2 pt-1.5">
      {tabId === null ? null : (
        <TreePanelActions
          epicId={epicId}
          tabId={tabId}
          panelId="artifacts"
          addLabel="Add artifact"
          menuTestId="task-panel-add-artifact-menu"
          triggerTestId="task-panel-add-artifact"
          itemTestId={(type) => `task-panel-add-artifact-${type}`}
          excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
        />
      )}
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
    </div>
  );
}

function TaskArtifactRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly entry: TaskArtifactEntry;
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
  return (
    <PanelRow
      testId="task-panel-artifact-row"
      nodeId={artifact.id}
      lead={<TaskArtifactIcon artifact={artifact} />}
      title={displayTitle(artifact.title, artifact.kind)}
      bold={unread}
      subtitle={
        <span className="truncate">
          {entry.bot === null
            ? kindLabel
            : `${kindLabel} · ${displayTitle(entry.bot.title, "agent")}`}
        </span>
      }
      right={
        <>
          {entry.openComments > 0 ? (
            <span
              className="flex items-center gap-0.5"
              aria-label={`${String(entry.openComments)} open comments`}
            >
              <MessageSquare className="size-3" />
              {String(entry.openComments)}
            </span>
          ) : null}
          <span>{panelTimeLabel(artifact.updatedAt, now)}</span>
        </>
      }
      active={false}
      onClick={() => {
        openTaskArtifact(epicId, artifact, props.sessionHostId);
      }}
    />
  );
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
