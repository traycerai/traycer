import type {
  CommGraphHeldFeed,
  CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphIsShown } from "@/lib/comm-graph/comm-graph-transport";

export function commGraphNoticeState(
  held: CommGraphHeldFeed,
  asked: CommGraphTimeCursor | null,
): CommGraphHeldState {
  if (held.state !== "ready") return held.state;
  if (!commGraphIsShown(held, asked)) return "loading";
  if (held.hasReadFailure === true) return "failed";
  return held.isMissingArms === true ? "unavailable" : "ready";
}
