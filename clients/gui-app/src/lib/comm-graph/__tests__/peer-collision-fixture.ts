/**
 * Two tasks that each hold a chat `X`: a message between this task's `B` and
 * the other task's `X`, while this task has an `X` of its own.
 */
import { commGraphForeignEnds } from "@/lib/comm-graph/comm-graph-cards";
import type {
  CommGraphEnd,
  CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphMessageOf,
  heldChatsOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";

const OWN_TASK = "epic-own";
const PEER_TASK = "epic-peer";

/** This task's agents. */
export const COLLIDING_LOCAL_IDS: ReadonlySet<string> = new Set(["X", "B"]);

export const PEER_X_EITHER_WAY = [
  { way: "from the other task's X to B", foreign: "sender" },
  { way: "from B to the other task's X", foreign: "receiver" },
] as const;

export interface PeerCollision {
  /** The message between `B` and the other task's `X`. */
  readonly message: (
    parts: Partial<CommGraphEvent> & { readonly id: number },
  ) => CommGraphEvent;
  readonly foreignEndOf: CommGraphForeignEndOf;
}

export function peerCollision(foreign: CommGraphEnd): PeerCollision {
  const held = heldChatsOf(
    OWN_TASK,
    [
      stretchCardOf({ chatId: "X", taskId: OWN_TASK }),
      stretchCardOf({ chatId: "X", taskId: PEER_TASK }),
    ],
    () => foreign,
  );
  return {
    message: (parts) =>
      commGraphMessageOf({
        senderAgentId: foreign === "sender" ? "X" : "B",
        receiverAgentId: foreign === "sender" ? "B" : "X",
        peerEpicId: PEER_TASK,
        ...parts,
      }),
    foreignEndOf: commGraphForeignEnds(held.endOf, COLLIDING_LOCAL_IDS),
  };
}
