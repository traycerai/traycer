import { useMemo, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { cn } from "@/lib/utils";
import {
  getSidebarReparentRowDropId,
  getPaneScopedDndId,
  type EpicCanvasDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useSidebarReparentTargetActive } from "@/components/epic-canvas/dnd/dnd-store";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";
import { SidebarRowMenuHost } from "@/components/epic-canvas/sidebar/sidebar-row-menu-host";

/**
 * Row container shared by the chat and artifact trees: registers the
 * `sidebar-reparent-row` drop target on the row wrapper (the draggable stays on
 * the inner row button) and highlights while this row is the active reparent
 * target. Only `panelId` differs between the two trees. The row's context
 * menu is `SidebarRowMenuHost`'s.
 */
export function SidebarReparentRowDropWrapper(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly nodeId: string;
  readonly panelId: RootCreatePanelId;
  readonly children: ReactNode;
  readonly contextMenu: ReactNode | null;
  /** `SidebarRowMenuHost`'s. */
  readonly pressOpensMenu: boolean;
}) {
  const { epicId, viewTabId, nodeId, panelId } = props;
  const dropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "sidebar-reparent-row",
      epicId,
      viewTabId,
      nodeId,
      panelId,
    }),
    [epicId, viewTabId, nodeId, panelId],
  );
  const { setNodeRef } = useDroppable({
    id: getPaneScopedDndId(viewTabId, getSidebarReparentRowDropId(nodeId)),
    data: dropData,
  });
  const isReparentTarget = useSidebarReparentTargetActive(viewTabId, nodeId);
  return (
    <SidebarRowMenuHost
      containerRef={setNodeRef}
      contextMenu={props.contextMenu}
      pressOpensMenu={props.pressOpensMenu}
      testId={undefined}
      className={cn(
        "group/tree-item relative flex items-center gap-1 rounded-md [-webkit-touch-callout:none]",
        isReparentTarget && "bg-accent/60 ring-2 ring-inset ring-primary/70",
      )}
    >
      {props.children}
    </SidebarRowMenuHost>
  );
}
