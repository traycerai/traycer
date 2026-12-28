/**
 * Click-through for one PAIR: every raw A2A row between two agents, both
 * directions interleaved chronologically, uncollapsed.
 *
 * DIRECTION LIVES ON THE ROWS, and only there. The canvas edge is undirected and
 * its label is recency only, so this list is where who-spoke-to-whom is
 * expressed - every row leads with `sender → receiver` through the same
 * component the timeline uses. There is deliberately no per-direction summary in
 * the header: it restated what every row already says, and the counts are
 * readable off the rows themselves.
 *
 * Interleaving is free: the rows arrive in the merged array's order. They are
 * every held row of the pair up to the cursor, also the ones older than what the
 * graph draws.
 */
import { useState } from "react";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphForeignEndOf,
  CommGraphPairRows,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphShownFeed } from "@/lib/comm-graph/comm-graph-transport";
import { CommGraphDetailPanel } from "@/components/epic-canvas/comm-graph/comm-graph-detail-panel";
import type { CommGraphAgentOpener } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";

export interface CommGraphThreadPanelProps {
  readonly pair: CommGraphPairRows;
  /** The names of the pair's two ends, by the ids the pair gives them. */
  readonly endNames: ReadonlyMap<string, string>;
  readonly epicId: string;
  readonly agentNames: ReadonlyMap<string, string>;
  readonly foreignEndOf: CommGraphForeignEndOf;
  readonly held: CommGraphShownFeed;
  readonly initialHistoryCaughtUp: boolean;
  readonly canJump: (event: CommGraphEvent) => boolean;
  readonly onJump: (event: CommGraphEvent) => void;
  /** Sender-side jump to the "Sent message" card - see `CommGraphJump`. */
  readonly canJumpToSender: (event: CommGraphEvent) => boolean;
  readonly onJumpToSender: (event: CommGraphEvent) => void;
  /** Created-row jump to the child's transcript start - see `CommGraphJump`. */
  readonly canJumpToCreated: (event: CommGraphEvent) => boolean;
  readonly onJumpToCreated: (event: CommGraphEvent) => void;
  /** Opens an agent's tile with no scroll - an anchor-less heading link. */
  readonly openerOf: CommGraphAgentOpener;
  readonly onClose: () => void;
}

export function CommGraphThreadPanel(props: CommGraphThreadPanelProps) {
  const {
    agentNames,
    canJump,
    canJumpToCreated,
    canJumpToSender,
    endNames,
    epicId,
    foreignEndOf,
    held,
    initialHistoryCaughtUp,
    onClose,
    onJump,
    onJumpToCreated,
    onJumpToSender,
    openerOf,
    pair,
  } = props;
  const [knownNames, setKnownNames] = useState<{
    readonly a: string | undefined;
    readonly b: string | undefined;
  }>({ a: undefined, b: undefined });
  const a = endNames.get(pair.agentAId) ?? knownNames.a;
  const b = endNames.get(pair.agentBId) ?? knownNames.b;
  if (a !== knownNames.a || b !== knownNames.b) setKnownNames({ a, b });

  return (
    <CommGraphDetailPanel
      ariaLabel="Messages on this edge"
      testId="comm-graph-thread-panel"
      title={
        <>
          {a ?? pair.agentAId}
          {" ⇄ "}
          {b ?? pair.agentBId}
        </>
      }
      actions={null}
      events={pair.events}
      initialHistoryCaughtUp={initialHistoryCaughtUp}
      epicId={epicId}
      agentNames={agentNames}
      foreignEndOf={foreignEndOf}
      held={held}
      emptyLabel={
        pair.events.length === 0
          ? "Their messages are earlier than the ones loaded here."
          : "No messages on this pair yet."
      }
      olderNote={null}
      canJump={canJump}
      onJump={onJump}
      canJumpToSender={canJumpToSender}
      onJumpToSender={onJumpToSender}
      canJumpToCreated={canJumpToCreated}
      onJumpToCreated={onJumpToCreated}
      openerOf={openerOf}
      onClose={onClose}
    />
  );
}
