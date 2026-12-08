import * as Y from "yjs";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { isUnsyncedExitFenceHeld } from "@/lib/windows/unsynced-exit-fence";
import type {
  CanvasBoardMoveWire,
  CanvasDragItemWire,
  CanvasNoteMoveWire,
  CanvasWriteRefusalReason,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import {
  addPage,
  moveBoardOrder,
  openCanvasLayout,
  readCanvasLayout,
  removeNote,
  removePage,
  setBoardFrame,
  setBoardMetadata,
  setPageName,
  upsertNote,
  type CanvasBoardFrame,
  type CanvasLayoutHandle,
  type CanvasLayoutSnapshot,
  type CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import { boardFrame, CANVAS_LOCAL_ORIGIN } from "./canvas-model";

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
  readonly presence: CanvasRecordsPresencePort | null;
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
  readonly moveBoardOrder: (
    boardPath: string,
    beforePath: string | null,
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
}

/** Observes the four independent roots, and owns undo only while a view is subscribed. */
export class CanvasLayoutStore implements CanvasLayoutStorePort {
  readonly handle: CanvasLayoutHandle;
  readonly presence: CanvasRecordsPresencePort | null = null;
  private state: CanvasLayoutState;
  private readonly listeners = new Set<() => void>();
  private undoManager: Y.UndoManager | null = null;
  constructor(
    readonly doc: Y.Doc,
    artifactId: string,
  ) {
    this.handle = openCanvasLayout(doc, artifactId);
    this.state = {
      layout: readCanvasLayout(this.handle),
      canUndo: false,
      canRedo: false,
      tooLarge: false,
      byteLength: null,
      readOnly: false,
      writeRefusal: null,
    };
  }
  private roots = (): Y.Map<unknown>[] => [
    this.handle.root,
    this.handle.pages,
    this.handle.boards,
    this.handle.notes,
  ];
  private publish = (): void => {
    this.state = {
      layout: readCanvasLayout(this.handle),
      canUndo: this.undoManager?.canUndo() ?? false,
      canRedo: this.undoManager?.canRedo() ?? false,
      tooLarge: false,
      byteLength: null,
      readOnly: false,
      writeRefusal: null,
    };
    for (const notify of this.listeners) notify();
  };
  readonly getSnapshot = (): CanvasLayoutState => this.state;
  readonly isActive = (): boolean => !this.doc.isDestroyed;
  readonly getLatestLayout = (): CanvasLayoutSnapshot =>
    readCanvasLayout(this.handle);
  readonly dismissWriteRefusal = (): void => undefined;
  readonly subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    if (this.listeners.size === 1) {
      this.undoManager = new Y.UndoManager(this.roots(), {
        trackedOrigins: new Set([CANVAS_LOCAL_ORIGIN]),
      });
      for (const root of this.roots()) root.observeDeep(this.publish);
      this.undoManager.on("stack-item-added", this.publish);
      this.undoManager.on("stack-item-popped", this.publish);
      this.undoManager.on("stack-cleared", this.publish);
      this.publish();
    }
    return () => {
      this.listeners.delete(notify);
      if (this.listeners.size !== 0) return;
      for (const root of this.roots()) root.unobserveDeep(this.publish);
      this.undoManager?.destroy();
      this.undoManager = null;
    };
  };
  readonly transact = (write: (layout: CanvasLayoutHandle) => void): void => {
    if (isUnsyncedExitFenceHeld()) return;
    this.undoManager?.stopCapturing();
    this.doc.transact(() => write(this.handle), CANVAS_LOCAL_ORIGIN);
    this.undoManager?.stopCapturing();
  };
  readonly renameBoard = (boardPath: string, title: string): void => {
    this.transact((layout) =>
      setBoardMetadata(layout, boardPath, {
        title,
        is_interactive: undefined,
        radius: undefined,
      }),
    );
  };
  readonly resizeBoard = (
    boardPath: string,
    frame: CanvasBoardFrame,
    _auto: boolean,
  ): boolean => {
    let saved = false;
    this.transact((layout) => {
      if (Object.hasOwn(readCanvasLayout(layout).boards, boardPath)) {
        setBoardFrame(layout, boardPath, frame);
        saved = true;
      }
    });
    return saved;
  };
  readonly moveItems = (
    boards: readonly CanvasBoardMoveWire[],
    notes: readonly CanvasNoteMoveWire[],
  ): void => {
    if (boards.length === 0 && notes.length === 0) return;
    this.transact((layout) => {
      const current = readCanvasLayout(layout);
      for (const move of boards) {
        if (!Object.hasOwn(current.boards, move.boardPath)) continue;
        const frame = boardFrame(current.boards[move.boardPath]);
        setBoardFrame(layout, move.boardPath, {
          ...frame,
          x: move.x,
          y: move.y,
        });
      }
      for (const move of notes) {
        if (!Object.hasOwn(current.notes, move.noteId)) continue;
        upsertNote(layout, move.noteId, {
          x: move.x,
          y: move.y,
          ...(move.x2 === undefined ? {} : { x2: move.x2 }),
          ...(move.y2 === undefined ? {} : { y2: move.y2 }),
        });
      }
    });
  };
  readonly moveBoardOrder = (
    boardPath: string,
    beforePath: string | null,
  ): void => {
    this.transact((layout) => moveBoardOrder(layout, boardPath, beforePath));
  };
  readonly addNote = (noteId: string, note: CanvasNote): void => {
    this.transact((layout) => upsertNote(layout, noteId, note));
  };
  readonly setNoteText = (noteId: string, text: string): void => {
    this.transact((layout) => {
      const current = readCanvasLayout(layout);
      if (
        Object.hasOwn(current.notes, noteId) &&
        current.notes[noteId].text !== text
      ) {
        upsertNote(layout, noteId, { text });
      }
    });
  };
  readonly updateNote = (
    noteId: string,
    patch: CanvasNote,
    _auto: boolean,
  ): void => {
    this.transact((layout) => {
      if (Object.hasOwn(readCanvasLayout(layout).notes, noteId)) {
        upsertNote(layout, noteId, patch);
      }
    });
  };
  readonly removeNotes = (noteIds: readonly string[]): void => {
    if (noteIds.length === 0) return;
    this.transact((layout) => {
      for (const noteId of noteIds) removeNote(layout, noteId);
    });
  };
  readonly addPage = (pageId: string, name: string): void => {
    this.transact((layout) => addPage(layout, pageId, name, null));
  };
  readonly renamePage = (pageId: string, name: string): void => {
    this.transact((layout) => setPageName(layout, pageId, name));
  };
  readonly removePage = (pageId: string): void => {
    this.transact((layout) => removePage(layout, pageId));
  };
  readonly undo = (): void => {
    if (isUnsyncedExitFenceHeld()) return;
    this.undoManager?.undo();
  };
  readonly redo = (): void => {
    if (isUnsyncedExitFenceHeld()) return;
    this.undoManager?.redo();
  };
}
