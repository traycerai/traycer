/**
 * Why the graph or the office does not draw the position asked for: its messages
 * are loading, or cannot be loaded. What is drawn meanwhile is the last complete
 * picture, which nothing else here says.
 */
import { Button } from "@/components/ui/button";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphIsShown } from "@/lib/comm-graph/comm-graph-transport";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";

export interface CommGraphNoticeProps {
  readonly epicId: string;
  readonly held: CommGraphHeldFeed;
}

export function CommGraphNotice(props: CommGraphNoticeProps) {
  const { epicId, held } = props;
  const asked = useCommGraphCursor(epicId);
  // A feed that is `ready` for another position has yet to load this one.
  const isBehind = held.state === "ready" && !commGraphIsShown(held, asked);
  const text = noticeText(isBehind ? "loading" : held.state, asked);
  return (
    // Between the corners both canvases keep their controls in. The region stays
    // mounted, so a screen reader hears the line change.
    <div
      role="status"
      className="pointer-events-none absolute inset-x-12 bottom-2 z-10 flex justify-center"
    >
      {text === null ? null : (
        <div
          data-testid="comm-graph-notice"
          className="flex items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 text-ui-xs text-popover-foreground shadow-xs"
        >
          <span>{text}</span>
          {held.state !== "failed" ? null : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="pointer-events-auto shrink-0"
              onClick={held.retry}
            >
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function noticeText(
  state: CommGraphHeldState,
  asked: CommGraphTimeCursor | null,
): string | null {
  switch (state) {
    case "ready":
      return null;
    case "loading":
      return loadingText(asked);
    case "failed":
      return "Messages couldn't be loaded.";
    case "unsupported":
      return "This computer needs an update to show the messages.";
    case "unavailable":
      return "Messages can't be loaded right now.";
  }
}

function loadingText(asked: CommGraphTimeCursor | null): string {
  if (asked === null) return "Loading messages";
  if (asked === COMM_GRAPH_FIRST_POSITION) return "Loading the first messages";
  return `Loading messages around ${NOTICE_TIME_FORMAT.format(asked.timestamp)}`;
}

/** The bar's clock without its seconds. */
const NOTICE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
