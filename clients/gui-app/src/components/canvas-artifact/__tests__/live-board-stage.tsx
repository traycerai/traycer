import { useContext, useEffect, type ReactNode } from "react";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasBoardFrame, type CanvasFrameEvents } from "../canvas-frame";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { titleOf } from "./live-board-title";

/** The boards, their pins and the comment box, as a canvas lays them out. */
export function LiveBoardStage(props: {
  readonly paths: readonly string[];
  readonly sourceOf: (path: string) => SandboxSource;
  readonly onEvents: (events: CanvasFrameEvents) => void;
}): ReactNode {
  const events = useContext(CanvasFrameEventsContext);
  const { onEvents, paths, sourceOf } = props;
  useEffect(() => {
    if (events !== null) onEvents(events);
  }, [events, onEvents]);
  return (
    <>
      {paths.map((path) => (
        <div key={path} data-board={path}>
          <CanvasBoardFrame
            path={path}
            title={titleOf(path)}
            source={sourceOf(path)}
            events={events}
            fullscreen={false}
            mode="edit"
          />
          {events?.renderOverlay?.(path, false)}
        </div>
      ))}
      {events?.renderCommentDraft?.()}
    </>
  );
}
