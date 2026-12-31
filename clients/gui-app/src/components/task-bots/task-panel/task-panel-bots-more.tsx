import "./worker-touch-targets.css";
import { Box, Building2, ChevronsDownUp, Ellipsis } from "lucide-react";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { useEpicShown } from "@/lib/epic-selectors";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { collapseWorkers, useWorkerPages } from "./worker-pages";

function CollapseWorkers({ tabId }: { tabId: string }) {
  const { open } = useWorkerPages(tabId);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-bots-menu-command=""
        disabled={open === 0}
        onSelect={() => collapseWorkers(tabId)}
      >
        <ChevronsDownUp /> Collapse all
      </DropdownMenuItem>
    </>
  );
}

export function BotsMore(props: {
  epicId: string;
  tabId: string;
  showWorkers: boolean;
  rail: boolean;
}) {
  const shown = useEpicShown();
  const placement = useHeaderMenuPlacement();
  const phone = useIsMobileViewport();
  const close = useTaskPanelDrawerClose();
  const { openTile } = useEpicTileNavigation();
  const { epicId, tabId, rail } = props;
  const drawerSize = phone ? "icon-sm-touch" : "icon-xs";
  const size = rail ? "icon-sm" : drawerSize;
  // Keep the neighbouring controls still while the task opens or recovers.
  if (!shown) {
    return (
      <Button asChild size={size} className="invisible">
        <span aria-hidden="true" />
      </Button>
    );
  }
  const open = (
    makeRef: typeof makeBotsDepthTileRef | typeof makeCommGraphTileRef,
  ) => {
    openTile(
      tileIntent(makeRef(epicId), { tabId }, "explicit", "direct_ui"),
      "user",
    );
    close?.();
  };
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More for bots"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={rail ? "muted" : "ghost"}
            size={size}
            aria-label="More for bots"
            data-testid="task-panel-bots-more"
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={rail ? placement.side : "bottom"}
        align={rail ? placement.align : "start"}
        avoidCollisions={!rail || placement.avoidCollisions}
        sideOffset={8}
      >
        <DropdownMenuItem
          data-bots-menu-command=""
          onSelect={() => open(makeBotsDepthTileRef)}
        >
          <Box /> Workers in 3D
        </DropdownMenuItem>
        <DropdownMenuItem
          data-bots-menu-command=""
          onSelect={() => open(makeCommGraphTileRef)}
        >
          <Building2 /> Office
        </DropdownMenuItem>
        {props.showWorkers ? <CollapseWorkers tabId={tabId} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
