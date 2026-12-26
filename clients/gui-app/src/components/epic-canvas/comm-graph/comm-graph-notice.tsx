/**
 * Why the graph or the office does not draw the position asked for: its messages
 * are loading, or cannot be loaded. What is drawn meanwhile is the last complete
 * picture, which nothing else here says.
 */
import type { ComponentProps, ReactNode } from "react";
import { RotateCwIcon } from "lucide-react";
import {
  OverflowButtonTooltip,
  TruncatedTextWithTooltip,
} from "@/components/settings/truncated-text-with-tooltip";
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
 * corners both canvases keep their controls in. In a canvas too narrow for that
 * it is a row of its own above it, and in one that is too short as well, one
 * line. It is that line too above a detail panel that covers the canvas
 * (`styles/comm-graph.css`).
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
      data-comm-graph-frame=""
      className="peer/comm-graph-frame relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col [container:comm-graph-canvas/size]"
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
      className="pointer-events-none z-10 shrink-0 comm-graph-roomy:absolute comm-graph-roomy:inset-x-2 comm-graph-roomy:bottom-2 comm-graph-covered:inset-x-0 comm-graph-covered:top-0 comm-graph-covered:bottom-auto"
    >
      {text === null ? null : (
        <div className="flex justify-center p-1 comm-graph-roomy:px-[max(2.5rem,40px)] comm-graph-roomy:py-0 comm-graph-line:p-0">
          <div
            data-testid="comm-graph-notice"
            data-comm-graph-notice=""
            className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border border-border bg-popover px-2 py-1 text-ui-xs text-popover-foreground shadow-xs comm-graph-line:h-7 comm-graph-line:w-full comm-graph-line:flex-nowrap comm-graph-line:rounded-none comm-graph-line:border-x-0 comm-graph-line:border-t-0 comm-graph-line:py-0 comm-graph-line:shadow-none"
          >
            <TruncatedTextWithTooltip
              text={text}
              className="min-w-0 wrap-break-word comm-graph-line:pointer-events-auto comm-graph-line:flex-1 comm-graph-line:truncate comm-graph-line:text-center"
            />
            {held.state !== "failed" ? null : (
              <OverflowButtonTooltip label={RETRY_LABEL}>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="pointer-events-auto shrink-0"
                  onClick={held.retry}
                >
                  <RotateCwIcon
                    aria-hidden
                    className="hidden comm-graph-line:block"
                  />
                  <span className="truncate comm-graph-line:sr-only">
                    {RETRY_LABEL}
                  </span>
                </Button>
              </OverflowButtonTooltip>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const RETRY_LABEL = "Try again";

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
