import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CommGraphTransportBar } from "@/components/epic-canvas/comm-graph/comm-graph-transport-bar";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { TooltipProvider } from "@/components/ui/tooltip";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { numberedMessages } from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import { ThemeProvider } from "@/providers/theme-provider";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setWideMonoFont } from "./wide-mono-font";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TRANSPORT BAR OVER PART OF A LOG, in real Chrome: the real
 * `CommGraphTransportBar` over a held feed of the messages `from` to `to` of a
 * numbered log, drawn at the store's cursor and docked at the bottom, as in its
 * tile. The buttons change the feed as pages and messages do. `?width=` sets the
 * width of the bar in pixels, `?font=` the interface font size, and
 * `?family=mono` a wide interface font, at `&adjust=` percent of its size. Two
 * buttons set the font size, in the settings that every window of the app shares.
 */

const EPIC = "comm-graph-bar-held-epic";
/** A page, and the messages held at first: 11 to 20. */
const PAGE = 10;

/** The bar with what a tile mounts beside it. */
function TileBar(props: { readonly held: CommGraphHeldFeed }): ReactNode {
  useCommGraphPlayback(EPIC, props.held);
  return <CommGraphTransportBar epicId={EPIC} held={props.held} />;
}

export function CommGraphBarHeldFixture(props: {
  readonly width: number;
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
        {[16, 20].map((size) => (
          <button
            key={size}
            type="button"
            onClick={() => useSettingsStore.getState().setUiFontSize(size)}
          >
            Use a {size}px font
          </button>
        ))}
        <output aria-label="Asked for">{asked()}</output>
      </div>
      <div className="fixed bottom-2 left-0" style={{ width: props.width }}>
        <TileBar held={feed} />
      </div>
    </TooltipProvider>
  );
}

const query = new URLSearchParams(window.location.search);
const width = query.get("width");
const font = query.get("font") ?? "16";
useSettingsStore.getState().setUiFontSize(Number(font));
// Set before the bar mounts, as the app has it by then.
document.documentElement.style.fontSize = `${font}px`;
if (query.get("family") === "mono") {
  await setWideMonoFont(`${query.get("adjust") ?? "100"}%`);
}
const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
createRoot(container).render(
  <ThemeProvider>
    <CommGraphBarHeldFixture width={width === null ? 800 : Number(width)} />
  </ThemeProvider>,
);
