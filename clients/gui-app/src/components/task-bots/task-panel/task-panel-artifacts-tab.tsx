import { useMemo, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { ArtifactNodeIcon } from "@/components/epic-canvas/sidebar/artifact-row-view";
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
  if (entries.length === 0) {
    return <PanelEmpty text="No artifacts in this task yet." />;
  }
  return (
    <div
      ref={region}
      className="flex flex-col pt-1.5"
      data-testid="task-panel-artifacts"
    >
      {entries.map((entry) => (
        <TaskArtifactRow
          key={entry.artifact.id}
          epicId={props.epicId}
          sessionHostId={props.sessionHostId}
          entry={entry}
        />
      ))}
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
