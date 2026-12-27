import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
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
import { useIndexExportEligibility } from "@/hooks/epic/use-index-export-eligibility";
import type { ArtifactExportFormat } from "@/lib/artifacts/artifact-export";
import { useEpicSnapshotMeta } from "@/lib/epic-selectors";
import type { SidebarIndexTree } from "./artifact-index-selection-context";

interface ExportMenuOpening {
  readonly passId: string;
  readonly selection: ArtifactIndexSelectionState["selection"];
  readonly held: boolean;
}

function currentOpening(
  opening: ExportMenuOpening | null,
  selection: ExportMenuOpening["selection"],
  active: boolean,
  eligiblePass: string | null,
): ExportMenuOpening | null {
  if (opening === null || opening.selection !== selection) return null;
  if (!active) return opening.held ? opening : { ...opening, held: true };
  if (opening.held) {
    return eligiblePass === null
      ? opening
      : { ...opening, passId: eligiblePass, held: false };
  }
  return opening.passId === eligiblePass ? opening : null;
}

export function IndexedBulkExportActions({
  index,
}: {
  readonly index: SidebarIndexTree;
}) {
  const { session, sort, tree, state } = index;
  const meta = useEpicSnapshotMeta();
  const active = useArtifactIndexSession() === session;
  const shown = useArtifactIndexDisplaySession() === session;
  const supported = useIndexArtifactExportAvailable(session);
  const enabled = active && supported;
  const exporter = useIndexArtifactExport(session);
  const eligibility = useIndexExportEligibility({
    session,
    selection: state,
    sort,
    layout: tree.servedLayout,
    enabled,
  });
  const placement = useColumnOverlayPlacement("row");
  const [opening, setOpening] = useState<ExportMenuOpening | null>(null);
  const canExport = eligibility.eligible && !exporter.isPending;
  const menu = currentOpening(
    shown ? opening : null,
    state.selection,
    active,
    canExport ? eligibility.passId : null,
  );
  if (menu !== opening) setOpening(menu);
  const menuCanExport =
    menu !== null &&
    supported &&
    !exporter.isPending &&
    (menu.held || canExport);

  const select = (format: ArtifactExportFormat): void => {
    if (!menuCanExport || (active && !eligibility.isCurrent())) return;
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
      open={menu !== null}
      onOpenChange={(next) => {
        if (next && !canExport) eligibility.renew();
        setOpening(
          next && canExport
            ? {
                passId: eligibility.passId,
                selection: state.selection,
                held: false,
              }
            : null,
        );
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
          disabled={!menuCanExport}
          onSelect={() => select("markdown")}
        >
          Export as Markdown ZIP
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="epic-sidebar-export-selected-pdf"
          disabled={!menuCanExport}
          onSelect={() => select("pdf")}
        >
          Export as PDF ZIP
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
