import type { ReactNode } from "react";
import type { PrDetailTileRef } from "@/stores/epics/canvas/types";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { PrDetailBody } from "@/components/epic-canvas/pr/pr-detail-body";
import { PrDetailDeadTileBanner } from "./dead-tile-banner";

interface PrDetailTileProps {
  readonly node: PrDetailTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly isActive: boolean;
}

/** The subscription uses the bound host's client, so gate on that host. */
export function PrDetailTile(props: PrDetailTileProps): ReactNode {
  const tabHostId = useTabHostId();
  const reachability = useHostReachability(tabHostId);

  if (reachability.status === "unreachable") {
    return (
      <PrDetailDeadTileBanner
        hostLabel={reachability.hostLabel}
        testId={`pr-detail-tile-${props.node.id}`}
      />
    );
  }

  return (
    <PrDetailBody
      epicId={props.epicId}
      viewTabId={props.viewTabId}
      githubHost={props.node.githubHost}
      owner={props.node.owner}
      repo={props.node.repo}
      prNumber={props.node.prNumber}
      isActive={props.isActive}
    />
  );
}
