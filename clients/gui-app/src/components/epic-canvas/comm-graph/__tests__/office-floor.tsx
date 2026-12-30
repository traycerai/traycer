/** The office floor over a list of agents, live and with every agent shown. */
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OFFICE_VIEW } from "@/components/epic-canvas/comm-graph/__tests__/office-floor-fixture";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";

function ignore(): void {}

export function OfficeFloor(props: {
  readonly epicId: string;
  readonly agents: ReadonlyArray<CommGraphAgentNode>;
  readonly held?: CommGraphHeldFeed;
}) {
  const { agents } = props;
  return (
    <CommGraphOfficeCanvas
      epicId={props.epicId}
      tileInstanceId="comm-graph-office-fixture"
      agents={agents}
      epicAgents={agents}
      placedEvents={[]}
      asOfEvents={[]}
      agentIds={new Set(agents.map((entry) => entry.id))}
      events={[]}
      foreignEndOf={commGraphForeignEndAmong(
        new Set(agents.map((entry) => entry.id)),
      )}
      held={props.held ?? heldFeedOf({})}
      hosts={[]}
      initialHistoryCaughtUp
      playing={false}
      pulse={null}
      pulseKey={null}
      modeToggle={null}
      notice={
        props.held === undefined ? null : (
          <CommGraphNotice epicId={props.epicId} held={props.held} />
        )
      }
      position={null}
      view={OFFICE_VIEW}
      officeView={OFFICE_VIEWS.floor}
      ready
      onRegisterFlush={ignore}
      viewPicker={null}
      onCameraChange={ignore}
      canJump={() => false}
      onJump={ignore}
      canJumpToSender={() => false}
      onJumpToSender={ignore}
      canJumpToCreated={() => false}
      onJumpToCreated={ignore}
      openerOf={() => null}
    />
  );
}
