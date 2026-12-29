import { useMemo, type ReactNode } from "react";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";

interface TreeTabProps {
  readonly loading?: boolean;
  readonly epicId: string;
  readonly tabId: string;
}

function keepOpen(): void {}

/**
 * The drawer's Artifacts tab: the desktop column's Artifacts panel, its tree
 * under its header. A tap opens the artifact and closes the drawer; on touch
 * the row's add control is shown and a long press opens its menu.
 */
export function TaskPanelArtifactsTreeTab(props: TreeTabProps): ReactNode {
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const coarsePointer = useCoarsePointer();
  const surface = useMemo<ArtifactTreeSurface>(
    () => ({ onRowActivated: close, revealRowControls: coarsePointer }),
    [close, coarsePointer],
  );
  return (
    <ArtifactTreeSurfaceContext value={surface}>
      <EpicLeftPanelLoneSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="artifacts"
        loading={props.loading === true}
      />
    </ArtifactTreeSurfaceContext>
  );
}
