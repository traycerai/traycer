import { useContext, useEffect, type ReactNode } from "react";
import { ARTIFACT_ID } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasBoardFrame, type CanvasFrameEvents } from "../canvas-frame";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import {
  CanvasNodeContext,
  type CanvasNodeActions,
} from "../canvas-node-context";
import {
  useArtboardEdit,
  type CanvasEditVariables,
} from "../use-artboard-edit";
import { titleOf } from "./live-board-title";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";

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

/** What a canvas gives its boards, where only the text history does anything. */
function boardActions(store: CanvasLayoutStorePort): CanvasNodeActions {
  const ignore = (): void => undefined;
  return {
    viewOnly: false,
    selectionEnabled: true,
    commentMode: false,
    panMode: false,
    onAddError: ignore,
    sourceForBoard: () => null,
    frameEvents: null,
    renameBoard: ignore,
    startPlay: ignore,
    stopPlay: ignore,
    playingBoard: null,
    fullscreenPath: null,
    navigation: {},
    resize: ignore,
    setNoteText: ignore,
    removeNote: ignore,
    updateNote: ignore,
    growNoteHeight: ignore,
    editingNote: null,
    setEditingNote: ignore,
    fitBoardHeight: ignore,
    fullscreen: ignore,
    textHistory: store,
  };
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
  /** The canvas's undo history; null where the boards have none. */
  readonly store: CanvasLayoutStorePort | null;
}): ReactNode {
  const events = useContext(CanvasFrameEventsContext);
  const { onEvents, paths, sourceOf, navigationOf, editing, store } = props;
  useEffect(() => {
    if (events !== null) onEvents(events);
  }, [events, onEvents]);
  return (
    <CanvasNodeContext.Provider
      value={store === null ? null : boardActions(store)}
    >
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
      {events?.renderCommentDraft?.(STILL_COMMENT_SURFACE)}
      {store === null ? null : events?.renderTextUndo?.(store)}
    </CanvasNodeContext.Provider>
  );
}
