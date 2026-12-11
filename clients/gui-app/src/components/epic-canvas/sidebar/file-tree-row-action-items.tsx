/**
 * The row menu's actions that work on any host: Open to the Side, Open
 * Terminal Here and Mention in Chat act on the row's own host, wherever that
 * is, and Download brings the row to this machine.
 *
 * Each group ends in its own separator and renders nothing when it has no
 * item to offer, so the menu never shows two rules in a row.
 */
import { Columns2, Download, Terminal as TerminalIcon } from "lucide-react";
import { mentionAttachmentFromDragSource } from "@/components/chat/composer/composer-drag-attachment";
import {
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { FileTreeRowMentionSubmenu } from "@/components/epic-canvas/sidebar/file-tree-row-mention-submenu";
import { mintNewEpicTerminalTile } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  useWorkspacePathDownload,
  useWorkspacePathDownloadAvailability,
} from "@/hooks/files/use-workspace-path-download-mutation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  tileIntent,
  type ExplicitTilePlacement,
} from "@/lib/canvas/tile-open/intent";
import { anchorPaneId } from "@/lib/canvas/tile-open/resolve-tile-open";
import { getBasename, getDirname } from "@/lib/path/cross-platform-path";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { WorkspaceFileRef } from "@/stores/epics/canvas/types";

/**
 * Where Open to the Side puts its tile: a split to the right of the pane a
 * plain open would land in. Named explicitly because the split SETTING groups
 * a file into a pane already showing files, which is the pane the person is
 * asking to open beside. `null` on a canvas with no pane yet, where the open
 * has nothing to be beside.
 */
function sidePlacement(tabId: string): ExplicitTilePlacement | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const paneId = canvas === undefined ? null : anchorPaneId(canvas);
  return paneId === null ? null : { kind: "split", paneId, edge: "right" };
}

export interface FileTreeRowActionItemsProps {
  readonly epicId: string;
  /** The view tab the tree sits in; tiles the menu opens land on its canvas. */
  readonly tabId: string;
  readonly hostId: string | null;
  readonly workspacePath: string;
  /** The row's absolute path on its host, without a trailing separator. */
  readonly absolutePath: string;
  /**
   * What the row is - the same answer the tree gives a drag. `null` for a row
   * that is neither an openable file nor a mentionable folder.
   */
  readonly source: EpicCanvasDragSourceData | null;
  /** Latches the tree's host, as opening a row does. */
  readonly onLatchHost: () => void;
}

export function FileTreeRowActionItems(props: FileTreeRowActionItemsProps) {
  const { epicId, tabId, hostId, source } = props;
  if (hostId === null) return null;
  const fileRef =
    source !== null && source.kind === WORKSPACE_FILE_DND_TYPE
      ? source.ref
      : null;
  const mention =
    source === null ? null : mentionAttachmentFromDragSource(source, hostId);
  return (
    <>
      <FileTreeRowTileItems
        epicId={epicId}
        tabId={tabId}
        hostId={hostId}
        absolutePath={props.absolutePath}
        fileRef={fileRef}
        onLatchHost={props.onLatchHost}
      />
      {mention === null ? null : (
        <>
          <FileTreeRowMentionSubmenu
            epicId={epicId}
            tabId={tabId}
            hostId={hostId}
            mention={mention}
          />
          <ContextMenuSeparator />
        </>
      )}
      <FileTreeRowDownloadItem
        epicId={epicId}
        hostId={hostId}
        workspacePath={props.workspacePath}
        absolutePath={props.absolutePath}
        fileRef={fileRef}
      />
    </>
  );
}

/** The two items that open a tile on the tree's canvas. */
function FileTreeRowTileItems(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string;
  readonly absolutePath: string;
  /** `null` for a folder row. */
  readonly fileRef: WorkspaceFileRef | null;
  readonly onLatchHost: () => void;
}) {
  const { epicId, tabId, hostId, absolutePath, fileRef, onLatchHost } = props;
  const { openTile } = useEpicTileNavigation();
  // A phone shows one tile at a time, so there is no side to open to.
  const isMobileViewport = useIsMobileViewport();

  const openTerminalHere = () => {
    openTile(
      tileIntent(
        mintNewEpicTerminalTile({
          hostId,
          epicId,
          // A shell starts in a folder: the row itself, or a file's own.
          cwd: fileRef === null ? absolutePath : getDirname(absolutePath),
        }),
        { tabId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
  };

  return (
    <>
      {fileRef === null || isMobileViewport ? null : (
        <ContextMenuItem
          data-testid="epic-file-tree-row-open-to-side"
          onSelect={() => {
            onLatchHost();
            openTile(
              {
                node: fileRef,
                target: { tabId },
                gesture: "explicit",
                modifiers: null,
                placement: sidePlacement(tabId),
                // A second view: a file already open stays where it is and
                // gains a copy beside it, rather than merely taking focus.
                dedupe: false,
                source: "direct_ui",
              },
              "user",
            );
          }}
        >
          <Columns2 className="size-3.5" aria-hidden />
          <span>Open to the Side</span>
        </ContextMenuItem>
      )}
      <ContextMenuItem
        data-testid="epic-file-tree-row-open-terminal"
        onSelect={openTerminalHere}
      >
        <TerminalIcon className="size-3.5" aria-hidden />
        <span>Open Terminal Here</span>
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  );
}

/** Download, where this shell and this machine's host can carry one out. */
function FileTreeRowDownloadItem(props: {
  readonly epicId: string;
  readonly hostId: string;
  readonly workspacePath: string;
  readonly absolutePath: string;
  /** `null` for a folder row. */
  readonly fileRef: WorkspaceFileRef | null;
}) {
  const { epicId, hostId, workspacePath, absolutePath, fileRef } = props;
  const available = useWorkspacePathDownloadAvailability(hostId);
  const download = useWorkspacePathDownload();
  if (!available) return null;
  return (
    <>
      <ContextMenuItem
        data-testid="epic-file-tree-row-download"
        onSelect={() => {
          download.mutate({
            epicId,
            hostId,
            workspacePath,
            absolutePath,
            name: fileRef === null ? getBasename(absolutePath) : fileRef.name,
            kind: fileRef === null ? "directory" : "file",
          });
        }}
      >
        <Download className="size-3.5" aria-hidden />
        <span>{fileRef === null ? "Download Folder…" : "Download…"}</span>
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  );
}
