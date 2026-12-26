import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import { CommGraphTransportBar } from "@/components/epic-canvas/comm-graph/comm-graph-transport-bar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { numberedMessages } from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TRANSPORT BAR OVER PART OF A LOG, in real Chrome: the real
 * `CommGraphTransportBar` over a held feed of the messages `from` to `to` of a
 * numbered log, drawn at the store's cursor. The buttons change the feed as
 * pages and messages do. `?width=` sets the width of the bar in pixels, and
 * `?font=` the interface font size.
 *
 * `?notice=` adds the real `CommGraphNotice` of a feed that failed, over a
 * canvas that many pixels wide.
 */

const EPIC = "comm-graph-bar-held-epic";
/** A page, and the messages held at first: 11 to 20. */
const PAGE = 10;

/** The notice after a failure, over a canvas that clips as the graph's does. */
function FailedNotice(props: { readonly width: number }): ReactNode {
  const [retries, setRetries] = useState(0);
  return (
    <>
      <div
        data-testid="notice-canvas"
        className="relative h-40 overflow-hidden"
        style={{ width: props.width }}
      >
        <CommGraphNotice
          epicId={EPIC}
          held={heldFeedOf({
            state: "failed",
            retry: () => setRetries((count) => count + 1),
          })}
        />
      </div>
      <output aria-label="Retries">{retries}</output>
    </>
  );
}

export function CommGraphBarHeldFixture(props: {
  readonly width: number;
  readonly noticeWidth: number | null;
}): ReactNode {
  const [held, setHeld] = useState({ from: 11, to: 20, total: 30 });
  const cursor = useCommGraphCursor(EPIC);
  const events = numberedMessages(held.from, held.to);
  const feed = heldFeedOf({
    events,
    older: held.from > 1 ? "more" : "end",
    newer: held.to < held.total ? "more" : "end",
    position:
      cursor === COMM_GRAPH_FIRST_POSITION
        ? commGraphCursorForEvent(events[0])
        : cursor,
  });
  const asked = () => {
    if (cursor === null) return "live";
    if (cursor === COMM_GRAPH_FIRST_POSITION) return "first";
    return `message ${String(cursor.id)}`;
  };
  return (
    <TooltipProvider>
      <div className="flex flex-col items-start gap-2 p-2">
        <button
          type="button"
          onClick={() =>
            setHeld((now) => ({
              ...now,
              from: Math.max(1, now.from - PAGE),
            }))
          }
        >
          Older page lands
        </button>
        <button
          type="button"
          onClick={() =>
            setHeld((now) => ({
              ...now,
              to: Math.min(now.total, now.to + PAGE),
            }))
          }
        >
          Newer page lands
        </button>
        <button
          type="button"
          onClick={() => setHeld((now) => ({ ...now, to: now.to - 5 }))}
        >
          Newest rows go
        </button>
        <button
          type="button"
          onClick={() => setHeld((now) => ({ ...now, to: now.to + 1 }))}
        >
          Next message arrives
        </button>
        <output aria-label="Asked for">{asked()}</output>
      </div>
      <div style={{ width: props.width }}>
        <CommGraphTransportBar epicId={EPIC} held={feed} />
      </div>
      {props.noticeWidth === null ? null : (
        <FailedNotice width={props.noticeWidth} />
      )}
    </TooltipProvider>
  );
}

const query = new URLSearchParams(window.location.search);
const width = query.get("width");
const noticeWidth = query.get("notice");
const font = query.get("font");
if (font !== null) document.documentElement.style.fontSize = `${font}px`;
const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
createRoot(container).render(
  <CommGraphBarHeldFixture
    width={width === null ? 800 : Number(width)}
    noticeWidth={noticeWidth === null ? null : Number(noticeWidth)}
  />,
);
