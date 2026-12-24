import { useContext, useEffect, type ReactNode } from "react";
import { ARTIFACT_ID } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasBoardFrame, type CanvasFrameEvents } from "../canvas-frame";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import {
  useArtboardEdit,
  type CanvasEditVariables,
} from "../use-artboard-edit";
import { titleOf } from "./live-board-title";

export type ArtboardEditSend = (
  variables: CanvasEditVariables,
) => Promise<EpicEditArtboardResponse>;

/** Hands the test the app's one way to edit an element. */
export function EditProbe(props: {
  readonly onSend: (send: ArtboardEditSend) => void;
}): null {
  const { mutateAsync } = useArtboardEdit(ARTIFACT_ID, null);
  const { onSend } = props;
  useEffect(() => onSend(mutateAsync), [mutateAsync, onSend]);
  return null;
}

/** The boards, their pins and the comment box, as a canvas lays them out. */
export function LiveBoardStage(props: {
  readonly paths: readonly string[];
  readonly sourceOf: (path: string) => SandboxSource;
  readonly navigationOf: (path: string) => {
    readonly search: string;
    readonly hash: string;
    readonly visit: number;
  } | null;
  readonly onEvents: (events: CanvasFrameEvents) => void;
  /** Whether the boards carry their editing overlays, as selectable ones do. */
  readonly editing: boolean;
}): ReactNode {
  const events = useContext(CanvasFrameEventsContext);
  const { onEvents, paths, sourceOf, navigationOf, editing } = props;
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
            navigation={navigationOf(path)}
          />
          {events?.renderOverlay?.(path, editing)}
        </div>
      ))}
      {events?.renderCommentDraft?.()}
    </>
  );
}
