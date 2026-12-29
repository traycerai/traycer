import type { ReactNode } from "react";
import type { ReadyTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { Button } from "@/components/ui/button";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

/**
 * A stand-in for a chat's transcript on the phone: a long scroller with a way
 * to open each artifact, which stays in reach without moving the scroller.
 */
function ChatStandIn(props: {
  readonly tabId: string;
  readonly artifacts: readonly EpicArtifactRef[];
}): ReactNode {
  const { openTile } = useEpicTileNavigation();
  return (
    <div
      data-testid="chat-scroller"
      className="h-full overflow-y-auto bg-canvas"
    >
      <div className="sticky top-0 flex flex-wrap gap-2 border-b bg-canvas p-2">
        {props.artifacts.map((artifact) => (
          <Button
            key={artifact.id}
            type="button"
            variant="outline"
            onClick={() => {
              openTile(
                tileIntent(
                  artifact,
                  { tabId: props.tabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
            }}
          >
            {`Open ${artifact.name}`}
          </Button>
        ))}
      </div>
      {Array.from({ length: 60 }, (_unused, index) => (
        <p key={index} className="px-4 py-3 text-ui">
          {`Message ${String(index + 1)}`}
        </p>
      ))}
    </div>
  );
}

/**
 * The stable surface host's body for the fixture's chat: the stand-in, under
 * the open target its tile published, as the app's bridge hands it over.
 */
export function PhoneChatRecordBody(props: {
  readonly environment: ReadyTileSurfaceEnvironment;
  readonly tabId: string;
  readonly artifacts: readonly EpicArtifactRef[];
}): ReactNode {
  return (
    <MobileTileOpenTargetContext
      value={props.environment.services.mobileOpenTarget}
    >
      <ChatStandIn tabId={props.tabId} artifacts={props.artifacts} />
    </MobileTileOpenTargetContext>
  );
}
