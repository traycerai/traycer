import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import type {
  CanvasBoardMoveWire,
  CanvasDragItemWire,
  CanvasNoteMoveWire,
  CanvasWriteRefusalReason,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type {
  CanvasBoardFrame,
  CanvasLayoutSnapshot,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CanvasRetypeChange } from "./canvas-inline-text-edit";

export interface CanvasWriteRefusal {
  readonly reason: CanvasWriteRefusalReason;
  readonly commandKind: string;
  readonly message: string;
}

export interface CanvasRemoteCursor {
  readonly key: string;
  readonly page: string;
  readonly x: number;
  readonly y: number;
  readonly user: CollabUser;
}

export interface CanvasRemoteDrag {
  readonly key: string;
  readonly page: string;
  readonly user: CollabUser;
  readonly items: readonly CanvasDragItemWire[];
  readonly updatedAtMs: number;
}

export interface CanvasPresenceSnapshot {
  readonly cursors: readonly CanvasRemoteCursor[];
  readonly drags: readonly CanvasRemoteDrag[];
}

export interface CanvasRecordsPresencePort {
  readonly getSnapshot: () => CanvasPresenceSnapshot;
  readonly subscribe: (notify: () => void) => () => void;
  readonly publishCursor: (
    page: string,
    x: number,
    y: number,
    user: CollabUser,
  ) => void;
  readonly clearCursor: () => void;
  readonly publishDrag: (
    page: string,
    user: CollabUser,
    items: readonly CanvasDragItemWire[],
  ) => void;
  readonly endDrag: (page: string) => void;
}

export interface CanvasLayoutState {
  readonly layout: CanvasLayoutSnapshot;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly tooLarge: boolean;
  readonly byteLength: number | null;
  readonly readOnly: boolean;
  readonly writeRefusal: CanvasWriteRefusal | null;
}

export interface CanvasLayoutStorePort {
  readonly getSnapshot: () => CanvasLayoutState;
  readonly subscribe: (notify: () => void) => () => void;
  readonly isActive: () => boolean;
  readonly getLatestLayout: () => CanvasLayoutSnapshot;
  readonly presence: CanvasRecordsPresencePort;
  readonly dismissWriteRefusal: () => void;
  readonly renameBoard: (boardPath: string, title: string) => void;
  readonly resizeBoard: (
    boardPath: string,
    frame: CanvasBoardFrame,
    auto: boolean,
  ) => boolean;
  readonly moveItems: (
    boards: readonly CanvasBoardMoveWire[],
    notes: readonly CanvasNoteMoveWire[],
  ) => void;
  readonly addNote: (noteId: string, note: CanvasNote) => void;
  readonly setNoteText: (noteId: string, text: string) => void;
  readonly updateNote: (
    noteId: string,
    patch: CanvasNote,
    auto: boolean,
  ) => void;
  readonly removeNotes: (noteIds: readonly string[]) => void;
  readonly addPage: (pageId: string, name: string) => void;
  readonly renamePage: (pageId: string, name: string) => void;
  readonly removePage: (pageId: string) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  /** Makes a retype of a board's text, sent now, a step to undo. */
  readonly recordText: (sent: CanvasRetypeChange) => void;
  /** Its answer: the id its element has now, or null when it is not saved. */
  readonly settleText: (sent: CanvasRetypeChange, tid: string | null) => void;
  /** Undo or redo could not send this text, and can try again. */
  readonly putBackText: (sent: CanvasRetypeChange) => void;
  /** Sets what sends the texts that undo and redo put back. */
  readonly sendTextsWith: (
    send: (change: CanvasRetypeChange) => void,
  ) => () => void;
}
