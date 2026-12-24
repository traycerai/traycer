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
import { useIndexExportEligibility } from "@/hooks/epic/use-index-export-eligibility";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useEpicSnapshotMeta } from "@/lib/epic-selectors";
import type { SidebarIndexTree } from "./artifact-index-selection-context";

export function IndexedBulkExportActions({
  index,
}: {
  readonly index: SidebarIndexTree;
}) {
  const { session, sort, tree, state } = index;
  const meta = useEpicSnapshotMeta();
  const enabled = useIndexArtifactExportAvailable(session);
  const exporter = useIndexArtifactExport(session);
  const eligibility = useIndexExportEligibility({
    session,
    selection: state,
    sort,
    layout: tree.servedLayout,
    enabled,
  });
  const placement = useColumnOverlayPlacement("row");
  const [openPass, setOpenPass] = useState<string | null>(null);
  const canExport = eligibility.eligible && !exporter.isPending;
  const menuIsCurrent = openPass === eligibility.passId && canExport;
  if (openPass !== null && !menuIsCurrent) {
    setOpenPass(null);
  }

  const select = (format: ArtifactExportFormat): void => {
    if (!menuIsCurrent) return;
    exporter.start(
      {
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
      },
      eligibility.confirm,
    );
  };

  return (
    <DropdownMenu
      open={menuIsCurrent}
      onOpenChange={(next) => {
        if (next && !canExport) eligibility.renew();
        setOpenPass(next && canExport ? eligibility.passId : null);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Export selected artifacts"
          aria-disabled={!canExport}
          onPointerEnter={eligibility.renew}
          onFocus={eligibility.renew}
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
