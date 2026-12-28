/**
 * Why the graph or the office does not draw the position asked for: its messages
 * are loading, or cannot be loaded. What is drawn meanwhile is the last complete
 * picture, which nothing else here says.
 */
import {
  useCallback,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { RotateCwIcon } from "lucide-react";
import { OverflowButtonTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { CommGraphCoveredContext } from "@/components/epic-canvas/comm-graph/comm-graph-covered-context";
import { passFocusOn } from "@/components/epic-canvas/comm-graph/comm-graph-focus";
import { useIsDisplayed } from "@/components/epic-canvas/comm-graph/use-is-displayed";
import { cn } from "@/lib/utils";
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
 * (`styles/comm-graph.css`), where the two rows are those of `CommGraphBody`.
 */
export function CommGraphNoticeFrame(
  props: Omit<ComponentProps<"div">, "className"> & {
    readonly notice: ReactNode;
  },
) {
  const { children, notice, ...frame } = props;
  const [uncoveredRef, isUncovered] = useIsDisplayed();
  return (
    <div
      {...frame}
      data-comm-graph-frame=""
      className="relative row-span-full flex h-full min-h-0 w-full min-w-0 flex-1 flex-col [container:comm-graph-canvas/size] comm-graph-narrow:has-[~[data-comm-graph-detail-panel]]:col-span-full comm-graph-narrow:has-[~[data-comm-graph-detail-panel]]:grid comm-graph-narrow:has-[~[data-comm-graph-detail-panel]]:grid-cols-[minmax(0,1fr)] comm-graph-narrow:has-[~[data-comm-graph-detail-panel]]:grid-rows-subgrid comm-graph-narrow:has-[~[data-comm-graph-detail-panel]]:[container-type:normal]"
    >
      {notice}
      <CommGraphCoveredContext value={!isUncovered}>
        {children}
      </CommGraphCoveredContext>
      {/* Only there to be measured: the style sheet knows of the panel. */}
      <span
        ref={uncoveredRef}
        className="pointer-events-none absolute inset-0 -z-10 comm-graph-covered:hidden"
      />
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
  const state = isBehind ? "loading" : held.state;
  const noticeState =
    state === "ready" && held.hasReadFailure === true ? "failed" : state;
  const text = noticeText(
    noticeState === "ready" && held.isMissingArms === true
      ? "unavailable"
      : noticeState,
    asked,
  );
  return (
    // The region stays mounted, so a screen reader hears the line change.
    <div
      role="status"
      className="pointer-events-none z-10 shrink-0 comm-graph-roomy:absolute comm-graph-roomy:inset-x-2 comm-graph-roomy:bottom-2"
    >
      {text === null ? null : (
        <div className="flex justify-center p-1 comm-graph-roomy:px-[max(2.5rem,40px)] comm-graph-roomy:py-0 comm-graph-line:p-0">
          <div
            data-testid="comm-graph-notice"
            data-comm-graph-notice=""
            className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border border-border bg-popover px-2 py-1 text-ui-xs text-popover-foreground shadow-xs comm-graph-line:h-7 comm-graph-line:w-full comm-graph-line:flex-nowrap comm-graph-line:rounded-none comm-graph-line:border-x-0 comm-graph-line:border-t-0 comm-graph-line:py-0 comm-graph-line:shadow-none"
          >
            <CommGraphNoticeText text={text} />
            {noticeState !== "failed" ? null : (
              <OverflowButtonTooltip label={RETRY_LABEL}>
                <Button
                  ref={passFocusOn}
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

const TEXT_CLASS =
  "min-w-0 wrap-break-word comm-graph-line:pointer-events-auto comm-graph-line:flex-1 comm-graph-line:truncate comm-graph-line:text-center";

/**
 * What the notice says. Where its line cuts that off, it is a button that shows
 * the whole of it by key and by tap, as a pointer resting on it does. It is one
 * button for as long as the line is cut, whatever it says meanwhile.
 */
function CommGraphNoticeText(props: { readonly text: string }) {
  const { text } = props;
  const [isCut, setIsCut] = useState(false);
  const [isAsked, setIsAsked] = useState(false);
  const naturalRef = useCallback((natural: HTMLElement) => {
    const line = natural.closest<HTMLElement>("[data-comm-graph-notice-line]");
    if (line === null) return undefined;
    const measure = (): void => {
      const isNowCut = line.scrollWidth > line.clientWidth;
      setIsCut(isNowCut);
      if (!isNowCut) setIsAsked(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    observer.observe(natural);
    return () => observer.disconnect();
  }, []);
  const words = (
    <>
      {text}
      {/* The words at the width they would take. It changes with what they say
          and with the font, which the width of a cut line does not tell. */}
      <span aria-hidden className="invisible absolute size-0 overflow-hidden">
        <span
          ref={naturalRef}
          data-text={text}
          className="block w-max whitespace-nowrap before:content-[attr(data-text)]"
        />
      </span>
    </>
  );
  return (
    <TooltipWrapper
      label={text}
      side="top"
      sideOffset={4}
      align="center"
      open={isAsked}
      onOpenChange={(next) => setIsAsked(next && isCut)}
    >
      {isCut ? (
        <button
          ref={passFocusOn}
          type="button"
          data-comm-graph-notice-line=""
          className={cn(
            TEXT_CLASS,
            "rounded-sm outline-hidden focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
          )}
          onFocus={(event) => {
            // A focus opens it too, but not one that comes after a press.
            if (!event.currentTarget.matches(":focus-visible")) {
              event.preventDefault();
            }
          }}
          onClick={(event) => {
            // A press closes a tooltip. This one opens by it.
            event.preventDefault();
            setIsAsked(true);
          }}
        >
          {words}
        </button>
      ) : (
        <span data-comm-graph-notice-line="" className={TEXT_CLASS}>
          {words}
        </span>
      )}
    </TooltipWrapper>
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
