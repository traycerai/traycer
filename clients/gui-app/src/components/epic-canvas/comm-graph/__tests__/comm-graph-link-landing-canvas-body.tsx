import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { CommGraphAgentDetailSurface } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-surface";
import { CommGraphThreadPanel } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { useCommGraphOpenAgentById } from "@/components/epic-canvas/comm-graph/use-comm-graph-open-agent-by-id";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPairRows,
} from "@/lib/comm-graph/comm-graph-model";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { CHAT_ID, SENDER_ID, useGraph } from "./comm-graph-link-landing-graph";

const HELD = heldFeedOf({});

function ignoreClose(): void {}

/** The open panel, wired to the jump as the graph tile wires it. */
function GraphPanel(props: { readonly epicId: string }) {
  const { agents, events, panel } = useGraph();
  const jump = useCommGraphJump(props.epicId, agents);
  const openAgentById = useCommGraphOpenAgentById(agents, jump.openAgent);
  const ids = new Set(agents.map((node) => node.id));
  const names = new Map(agents.map((node) => [node.id, node.name]));
  const foreignEndOf = commGraphForeignEndAmong(ids);
  const jumps = {
    canJump: jump.canJump,
    onJump: jump.jump,
    canJumpToSender: jump.canJumpToSender,
    onJumpToSender: jump.jumpToSender,
    canJumpToCreated: jump.canJumpToCreated,
    onJumpToCreated: jump.jumpToCreated,
  };
  if (panel === "agent") {
    return (
      <CommGraphAgentDetailSurface
        {...jumps}
        agentId={CHAT_ID}
        agents={agents}
        shownAgentIds={ids}
        agentNames={names}
        events={events}
        epicId={props.epicId}
        foreignEndOf={foreignEndOf}
        held={HELD}
        initialHistoryCaughtUp
        onOpenAgent={jump.openAgent}
        onClose={ignoreClose}
      />
    );
  }
  const pair = commGraphPairRows(
    events,
    ids,
    commGraphPairId(CHAT_ID, SENDER_ID),
    foreignEndOf,
  );
  if (pair === null) return null;
  return (
    <CommGraphThreadPanel
      {...jumps}
      pair={pair}
      endNames={names}
      epicId={props.epicId}
      agentNames={names}
      foreignEndOf={foreignEndOf}
      held={HELD}
      initialHistoryCaughtUp
      onOpenAgentId={openAgentById}
      onClose={ignoreClose}
    />
  );
}

/** Every pane of the tab, with the graph's panel beside them. */
export function CanvasWithGraphPanel(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[props.tabId]?.root ?? null,
  );
  return (
    <>
      <GraphPanel epicId={props.epicId} />
      {/* An empty pane offers the command palette, which this has none of. */}
      {(root === null ? [] : collectPanes(root))
        .filter((pane) => pane.tabInstanceIds.length > 0)
        .map((pane) => (
          <TabGroupView
            key={pane.id}
            epicId={props.epicId}
            tabId={props.tabId}
            pane={pane}
          />
        ))}
      <StableTileSurfaceHost renderRecordBody={renderHostedChatSurfaceBody} />
    </>
  );
}
