import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
  type CommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

const NOTHING_HELD = heldFeedOf({});

/** The agents of the task's chat list, and of them the workers `held` names. */
export function useAgentsNamedBy(
  held: CommGraphHeldFeed,
  readsModels: boolean,
): CommGraphKnownAgents {
  return useCommGraphKnownAgents(useCommGraphAgents(), held, {
    placedEvents: held.events,
    readsModels,
  });
}

/** The agents of the task's chat list alone, with no message held. */
export function useAgentsOfChatList(
  readsModels: boolean,
): CommGraphKnownAgents {
  return useAgentsNamedBy(NOTHING_HELD, readsModels);
}
