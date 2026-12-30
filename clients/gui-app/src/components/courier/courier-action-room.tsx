import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import {
  courierActionRoom,
  CourierActionPlacementContext,
} from "@/components/courier/use-courier-action-room";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { useReadingWidthStyle, useRegionValues } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";

/** How much further in the person's messages end (`COURIER_DOTS_INSET`). */
const DOTS_INSET = "--courier-dots-inset";

/**
 * Around the rows of a bot's conversation: measures the room right of its
 * messages, for the whole conversation at once, tells every message whether
 * the buttons fit there, and sets on the transcript how much further in the
 * messages at its right edge end for the three dots. The room is that of an
 * empty list drawn as the conversation's own is, with its scroll bar's gutter
 * and its reading column. A touch screen's actions take no room.
 */
export function CourierActionRoom(props: {
  readonly enabled: boolean;
  /** Whether the turn marks draw at the transcript's right. */
  readonly marksAtRight: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { marksAtRight } = props;
  const touch = useCourierTouchLine();
  const { position } = useRegionValues("messageButtons");
  const measured = props.enabled && !touch && position === "beside";
  const readingWidth = useReadingWidthStyle();
  const listRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [buttonsFit, setButtonsFit] = useState(true);
  // The pane can grow while the measuring node is gone. Reusing an old
  // narrow result would unmount a focused button even when it still fits.
  if (!measured && !buttonsFit) setButtonsFit(true);
  useLayoutEffect(() => {
    const list = listRef.current;
    const column = columnRef.current;
    if (list === null || column === null) return;
    const transcript = list.closest<HTMLElement>("[data-chat-transcript]");
    transcript?.style.setProperty("--courier-action-clip", "9rem");
    const measure = (): void => {
      // A conversation that is not laid out keeps its last answer.
      if (list.clientWidth === 0) return;
      const room = courierActionRoom({
        remPx: Number.parseFloat(getComputedStyle(column).height),
        transcriptWidth: list.offsetWidth,
        listWidth: list.clientWidth,
        columnRight: column.offsetLeft + column.offsetWidth,
        marksAtRight,
      });
      transcript?.style.setProperty(DOTS_INSET, `${room.dotsInset}px`);
      setButtonsFit(room.buttonsFit);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    observer.observe(column);
    return () => {
      observer.disconnect();
      transcript?.style.removeProperty(DOTS_INSET);
      transcript?.style.removeProperty("--courier-action-clip");
    };
  }, [marksAtRight, measured]);
  return (
    <CourierActionPlacementContext
      value={measured && !buttonsFit ? "dots" : position}
    >
      {props.children}
      {measured ? (
        <div
          ref={listRef}
          data-testid="courier-action-room"
          aria-hidden
          className="pointer-events-none invisible absolute inset-0 overflow-y-auto [scrollbar-gutter:stable]"
        >
          <div
            className={cn(CHAT_TRANSCRIPT_COLUMN_CLASS, readingWidth.className)}
            style={{ maxWidth: readingWidth.maxWidth }}
          >
            {/* 1rem tall, so that a change of the text size is measured too. */}
            <div ref={columnRef} className="h-4" />
          </div>
        </div>
      ) : null}
    </CourierActionPlacementContext>
  );
}
