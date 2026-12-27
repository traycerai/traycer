import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSelectionState } from "@/stores/epics/artifact-index/artifact-index-selection";
import { useState } from "react";
import { Download } from "lucide-react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useIndexArtifactExport,
  useIndexArtifactExportAvailable,
} from "@/hooks/epic/use-index-artifact-export";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useEpicSnapshotMeta } from "@/lib/epic-selectors";
import type { SidebarIndexTree } from "./artifact-index-selection-context";

export function IndexedBulkExportActions({
  index,
}: {
  readonly index: SidebarIndexTree;
}) {
  const { session, state } = index;
  const { selection } = state;
  const meta = useEpicSnapshotMeta();
  const shown = useArtifactIndexDisplaySession() === session;
  const supported = useIndexArtifactExportAvailable(session);
  const exporter = useIndexArtifactExport(session);
  const placement = useColumnOverlayPlacement("row");
  const [opening, setOpening] = useState<
    ArtifactIndexSelectionState["selection"] | null
  >(null);
  const canExport =
    shown &&
    supported &&
    !exporter.isPending &&
    (selection.positions.length > 0 || selection.include.length >= 2);
  if (opening !== null && opening !== selection) setOpening(null);
  const menuIsCurrent = opening === selection && canExport;

  const select = (format: ArtifactExportFormat): void => {
    if (!menuIsCurrent) return;
    exporter.start({
      request: {
        epicId: session.epicId,
        selection: {
          kind: "selection",
          selection: state.selection,
          includeNested: false,
        },
      },
      format,
      archive: true,
      archiveTitle: meta?.epicLight?.title ?? "Traycer",
      minimumPlanned: 2,
      rowId: null,
    });
  };

  return (
    <DropdownMenu
      open={opening === selection}
      onOpenChange={(next) => setOpening(next && canExport ? selection : null)}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Export selected artifacts"
          aria-disabled={!canExport}
        >
          {exporter.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <Download className="size-4 group-aria-disabled/button:opacity-50" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={placement?.side}
        align={placement?.align ?? "end"}
      >
        <DropdownMenuItem
          data-testid="epic-sidebar-export-selected-markdown"
          disabled={!menuIsCurrent}
          onSelect={() => select("markdown")}
        >
          Export as Markdown ZIP
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="epic-sidebar-export-selected-pdf"
          disabled={!menuIsCurrent}
          onSelect={() => select("pdf")}
        >
          Export as PDF ZIP
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
