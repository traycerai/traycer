import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  ChatProgressIcon,
  type ChatProgressRollup,
} from "@/components/chat/chat-progress-icon";
import { NotificationIndicatorIcon } from "@/components/notifications/notification-indicator-icon";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import {
  EPIC_NODE_ICONS,
  FILE_ARTIFACT_VIEWER_ICONS,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  useRegisteredEpicFileArtifactViewer,
  useRegisteredEpicNodeArchived,
} from "@/lib/epic-selectors";
import {
  WORKSPACE_FILE_TAB_KIND,
  type EpicNodeRef,
} from "@/stores/epics/canvas/types";
import { WorkspaceFileIcon } from "@/components/epic-canvas/workspace-file/workspace-file-icons";
import { useEpicNodeIconTone } from "@/components/epic-canvas/use-epic-node-icon-tone";
import { useRegisteredArtifactIndexDisplaySession } from "@/hooks/epic/use-registered-artifact-index-session";
import { useHeldIndexPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { pinnedFileViewer } from "@/stores/epics/artifact-index/pinned-artifact";

/**
 * Single source of truth for rendering the icon of a tab/node anywhere in
 * the epic canvas surface (tab strip, DnD drag preview, etc). Dispatches on
 * the `EpicNodeRef` discriminator so consumers never re-implement the
 * chat / workspace-file / static-artifact split.
 *
 * - `variant="live"` (default): chat tabs render the progress spinner that
 *   tracks live chat state. Use inside the mounted tab strip.
 * - `variant="static"`: chat tabs render their static lucide icon. Use for
 *   drag previews and any place where live state isn't appropriate.
 */
export function EpicNodeTabIcon(props: {
  readonly node: EpicNodeRef;
  readonly epicId: string;
  readonly variant: "live" | "static";
  readonly className: string;
  /**
   * Idle-slot override for live chat icons (e.g. title-generation spinner).
   * Ignored for non-chat / static paths. Semantic chat status still wins.
   */
  readonly defaultIcon: ReactNode | undefined;
  /** Optional rolled-up status from child workers of a live chat tab. */
  readonly chatRollup?: ChatProgressRollup | null;
  /** When `false`, suppresses live running/notification status on chat tabs. */
  readonly chatLiveStatusAllowed?: boolean;
}) {
  if (props.variant === "live" && props.node.type === "chat") {
    return <ArchiveAwareEpicNodeTabIcon {...props} />;
  }
  return <EpicNodeTabIconContent {...props} />;
}

/**
 * Live chat tab icon decoration. Kept in a leaf so non-archivable node
 * kinds do not subscribe to the epic projection, and provider-less drag
 * previews keep rendering through the registry-backed selector.
 */
function ArchiveAwareEpicNodeTabIcon(props: {
  readonly node: EpicNodeRef;
  readonly epicId: string;
  readonly variant: "live" | "static";
  readonly className: string;
  readonly defaultIcon: ReactNode | undefined;
  readonly chatRollup?: ChatProgressRollup | null;
  readonly chatLiveStatusAllowed?: boolean;
}) {
  const isArchived = useRegisteredEpicNodeArchived(props.epicId, props.node.id);
  const icon = <EpicNodeTabIconContent {...props} />;
  if (!isArchived) return icon;
  return (
    <span
      className="inline-flex size-3.5 shrink-0 opacity-50"
      data-testid="archived-tab-icon"
    >
      {icon}
    </span>
  );
}

function EpicNodeTabIconContent(props: {
  readonly node: EpicNodeRef;
  readonly epicId: string;
  readonly variant: "live" | "static";
  readonly className: string;
  readonly defaultIcon: ReactNode | undefined;
  readonly chatRollup?: ChatProgressRollup | null;
  readonly chatLiveStatusAllowed?: boolean;
}) {
  if (props.node.type === "chat" && props.variant === "live") {
    return (
      <ChatProgressIcon
        epicId={props.epicId}
        chatId={props.node.id}
        // The tab ref's bound host - tabs bind a host for life, so this is the
        // host whose session this tab's tile opened.
        hostId={props.node.hostId}
        className={props.className}
        mutedClassName="text-muted-foreground"
        testId="chat-tab-spinner"
        defaultIcon={props.defaultIcon}
        rollup={props.chatRollup ?? null}
        liveStatusAllowed={props.chatLiveStatusAllowed ?? true}
        presentation="glyph"
      />
    );
  }
  if (props.node.type === WORKSPACE_FILE_TAB_KIND) {
    return (
      <WorkspaceFileIcon
        fileName={props.node.name}
        className={props.className}
      />
    );
  }
  if (props.variant === "live" && props.node.type === "terminal") {
    return (
      <TerminalNodeTabIcon
        nodeId={props.node.id}
        epicId={props.epicId}
        originHostId={props.node.hostId}
        defaultIcon={
          <StaticEpicNodeIcon type="terminal" className={props.className} />
        }
      />
    );
  }
  if (props.node.type === "file") {
    return (
      <RegisteredFileArtifactIcon
        epicId={props.epicId}
        artifactId={props.node.id}
        className={props.className}
      />
    );
  }
  return (
    <StaticEpicNodeIcon type={props.node.type} className={props.className} />
  );
}

/**
 * A file's viewer glyph read by epic, so a tab, a drag preview or a mention of
 * a file shows the glyph its sidebar row shows: from the file's pin where the
 * task is read through the index lane, held or not, else from the session's
 * projection.
 */
function RegisteredFileArtifactIcon(props: {
  readonly epicId: string;
  readonly artifactId: string | null;
  readonly className: string;
}) {
  const display = useRegisteredArtifactIndexDisplaySession(props.epicId);
  const pin = useHeldIndexPin(display, props.artifactId, "row");
  const projectedViewer = useRegisteredEpicFileArtifactViewer(
    props.epicId,
    display === null ? props.artifactId : null,
  );
  const viewer = display === null ? projectedViewer : pinnedFileViewer(pin);
  return <FileArtifactIcon viewer={viewer} className={props.className} />;
}

function TerminalNodeTabIcon(props: {
  readonly nodeId: string;
  readonly epicId: string;
  readonly originHostId: string;
  readonly defaultIcon: ReactNode;
}) {
  const indicatorState = useSurfaceNotificationIndicatorState(
    {
      epicId: props.epicId,
      chatId: props.nodeId,
    },
    props.originHostId,
  );
  return (
    <NotificationIndicatorIcon
      state={indicatorState}
      // A plain shell tab has no agent, so it never runs a turn and there is no
      // activity claim for the plane to be missing.
      running={false}
      activityCoverage="indeterminate"
      subjectId={props.nodeId}
      testIdPrefix="terminal-tab"
      className={undefined}
      style={undefined}
      runningTitle=""
      defaultIcon={props.defaultIcon}
      agentSurface="tui"
      presentation="glyph"
    />
  );
}

export function StaticEpicNodeIcon(props: {
  readonly type: EpicNodeKind;
  readonly className: string;
}) {
  const Icon = EPIC_NODE_ICONS[props.type];
  const tone = useEpicNodeIconTone(props.type);
  return (
    <Icon className={cn(props.className, tone.className)} style={tone.style} />
  );
}

/**
 * A file artifact's glyph for the viewer it opens in, tinted as the file kind.
 * `null` is a file whose viewer is not known here, which keeps the plain file.
 */
export function FileArtifactIcon(props: {
  readonly viewer: ArtifactFileViewer | null;
  readonly className: string;
}) {
  const Icon =
    props.viewer === null
      ? EPIC_NODE_ICONS.file
      : FILE_ARTIFACT_VIEWER_ICONS[props.viewer];
  const tone = useEpicNodeIconTone("file");
  return (
    <Icon className={cn(props.className, tone.className)} style={tone.style} />
  );
}

/**
 * An artifact's glyph on any surface that names one - mentions, chips, the
 * palette, search, child lists: the kind's glyph in its Settings tint, and for
 * a file the glyph of the viewer it opens in. The regression it guards against
 * is the one {@link useEpicNodeIconTone} names: an icon whose colour or shape
 * encodes which surface drew it rather than what the artifact is. A null
 * `artifactId` is an artifact the surface cannot name.
 */
export function EpicArtifactIcon(props: {
  readonly epicId: string;
  readonly artifactId: string | null;
  readonly kind: EpicArtifactKind;
  readonly className: string;
}) {
  if (props.kind === "file") {
    return (
      <RegisteredFileArtifactIcon
        epicId={props.epicId}
        artifactId={props.artifactId}
        className={props.className}
      />
    );
  }
  return <StaticEpicNodeIcon type={props.kind} className={props.className} />;
}
