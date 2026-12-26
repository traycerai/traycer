/**
 * Why the graph or the office does not draw the position asked for: its messages
 * are loading, or cannot be loaded. What is drawn meanwhile is the last complete
 * picture, which nothing else here says.
 */
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphIsShown } from "@/lib/comm-graph/comm-graph-transport";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";

/**
 * A canvas (`children`) with the notice on it. The notice lies between the
 * corners both canvases keep their controls in, and in a canvas too narrow for
 * that it is a row of its own above it.
 *
 * Its distances are in rem and at least what they are at a 16px text size: the
 * office's controls grow with the text, and the graph's are 41px whatever it is.
 */
export function CommGraphNoticeFrame(
  props: Omit<ComponentProps<"div">, "className"> & {
    readonly notice: ReactNode;
  },
) {
  const { children, notice, ...frame } = props;
  return (
    <div
      {...frame}
      className="@container relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
    >
      {notice}
      {children}
    </div>
  );
}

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
    // The region stays mounted, so a screen reader hears the line change.
    <div
      role="status"
      className="pointer-events-none z-10 shrink-0 @min-[max(13rem,208px)]:absolute @min-[max(13rem,208px)]:inset-x-2 @min-[max(13rem,208px)]:bottom-2"
    >
      {text === null ? null : (
        <div className="flex justify-center p-1 @min-[max(13rem,208px)]:px-[max(2.5rem,40px)] @min-[max(13rem,208px)]:py-0">
          <div
            data-testid="comm-graph-notice"
            className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border border-border bg-popover px-2 py-1 text-ui-xs text-popover-foreground shadow-xs"
          >
            <span className="min-w-0 wrap-break-word">{text}</span>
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
