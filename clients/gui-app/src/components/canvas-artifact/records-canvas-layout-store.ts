import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  OpenViewConfirmation,
  OpenViewCut,
} from "@traycer/protocol/host/open-view";
import { isUnsyncedExitFenceHeld } from "@/lib/windows/unsynced-exit-fence";
import type {
  IStreamSession,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer/protocol/host-transport/stream-session";
import {
  CANVAS_PRESENCE_MAX_DRAG_ITEMS,
  CANVAS_SUBSCRIBE_METHOD,
  canvasOpeningCut,
  canvasSubscribeV11,
  canvasSubscribeServerFrameSchemaV10,
  type CanvasBoardMoveWire,
  type CanvasDragItemWire,
  type CanvasNoteMoveWire,
  type CanvasSubscribeClientFrameV10,
  type CanvasSubscribeOpenRequestV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";

export interface CanvasStreamClient {
  subscribe(
    method: typeof CANVAS_SUBSCRIBE_METHOD,
    params: CanvasSubscribeOpenRequestV10,
  ): IStreamSession;
}
interface CanvasOpening {
  readonly session: IStreamSession;
  readonly permits: () => boolean;
  readonly canAct: () => boolean;
  readonly confirm: (
    store: RecordsCanvasLayoutStore,
    cut: OpenViewCut,
    frame: OpenViewConfirmation,
  ) => void;
  readonly fail: () => void;
}
import type {
  CanvasBoardFrame,
  CanvasLayoutSnapshot,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type {
  CanvasLayoutState,
  CanvasLayoutStorePort,
  CanvasPresenceSnapshot,
  CanvasRecordsPresencePort,
} from "./canvas-layout-store";

const EMPTY_LAYOUT: CanvasLayoutSnapshot = {
  v: 1,
  title: "",
  pages: [],
  boards: {},
  order: [],
  notes: {},
  extra: {},
};

const EMPTY_PRESENCE: CanvasPresenceSnapshot = {
  cursors: [],
  drags: [],
};

/**
 * Records-backed implementation of {@link CanvasLayoutStorePort} driven over
 * `canvas.subscribe@1.0`. The host owns the records client, per-session undo
 * stack, and passing task presence; this store reflects server snapshots and
 * presence frames and forwards editor mutations and local pointer/drag state.
 */
export class RecordsCanvasLayoutStore implements CanvasLayoutStorePort {
  private readonly session: IStreamSession;
  private readonly opening: CanvasOpening | null;
  private readonly sessionId: string = crypto.randomUUID();
  private readonly listeners = new Set<() => void>();
  private readonly presenceListeners = new Set<() => void>();
  private state: CanvasLayoutState = {
    layout: EMPTY_LAYOUT,
    canUndo: false,
    canRedo: false,
    tooLarge: false,
    byteLength: null,
    readOnly: false,
    writeRefusal: null,
  };
  private presenceState: CanvasPresenceSnapshot = EMPTY_PRESENCE;
  private ready = false;
  private disposed = false;
  private hostReadOnly = false;
  private streamWritable = true;
  private streamClosed = false;
  private awaitingFreshSnapshot = false;
  private cursorSeq = 0;
  private dragSeq = 0;
  private cursorPublished = false;
  private activeDragPage: string | null = null;
  private readonly pendingBoardFrames = new Map<string, CanvasBoardFrame>();
  private readonly pendingNoteText = new Map<string, string>();

  readonly presence: CanvasRecordsPresencePort;

  constructor(
    source: CanvasStreamClient | CanvasOpening,
    epicId: string,
    artifactId: string,
  ) {
    this.presence = {
      getSnapshot: (): CanvasPresenceSnapshot => this.presenceState,
      subscribe: (notify: () => void): (() => void) => {
        this.presenceListeners.add(notify);
        return () => {
          this.presenceListeners.delete(notify);
        };
      },
      publishCursor: (
        page: string,
        x: number,
        y: number,
        user: CollabUser,
      ): void => {
        if (this.disposed || !this.streamWritable) return;
        this.cursorSeq += 1;
        this.cursorPublished = true;
        this.sendRaw({
          kind: "presence.cursor",
          hasBinaryPayload: false,
          page,
          sessionId: this.sessionId,
          seq: this.cursorSeq,
          x,
          y,
          user,
        });
      },
      clearCursor: (): void => {
        if (this.disposed || !this.cursorPublished) return;
        this.cursorPublished = false;
        this.cursorSeq += 1;
        this.sendRaw({
          kind: "presence.cursor.clear",
          hasBinaryPayload: false,
          sessionId: this.sessionId,
          seq: this.cursorSeq,
        });
      },
      publishDrag: (
        page: string,
        user: CollabUser,
        items: readonly CanvasDragItemWire[],
      ): void => {
        if (
          this.disposed ||
          !this.streamWritable ||
          this.state.readOnly ||
          items.length === 0
        )
          return;
        this.dragSeq += 1;
        this.activeDragPage = page;
        this.sendRaw({
          kind: "presence.drag",
          hasBinaryPayload: false,
          page,
          sessionId: this.sessionId,
          seq: this.dragSeq,
          user,
          items: items.slice(0, CANVAS_PRESENCE_MAX_DRAG_ITEMS),
        });
      },
      endDrag: (page: string): void => {
        if (this.disposed || this.activeDragPage === null) return;
        const targetPage = this.activeDragPage;
        this.activeDragPage = null;
        this.dragSeq += 1;
        this.sendRaw({
          kind: "presence.drag.end",
          hasBinaryPayload: false,
          page: targetPage || page,
          sessionId: this.sessionId,
          seq: this.dragSeq,
        });
      },
    };

    if ("subscribe" in source) {
      this.opening = null;
      this.session = source.subscribe(CANVAS_SUBSCRIBE_METHOD, {
        epicId,
        artifactId,
      });
    } else {
      this.opening = source;
      this.session = source.session;
    }

    const { opening } = this;
    let cut: OpenViewCut | null = null;
    const readFrame = (envelope: unknown, bytes: Uint8Array | null) => {
      if (!opening)
        return canvasSubscribeServerFrameSchemaV10.safeParse(envelope).data;
      if (!opening.permits()) return;
      const parsed = canvasSubscribeV11.serverFrameSchema.safeParse(envelope);
      if (!parsed.success || bytes !== null) return opening.fail();
      const frame = parsed.data;
      if ("artifactId" in frame && frame.artifactId !== artifactId)
        return opening.fail();
      if (frame.kind !== "openViewConfirmed") return frame;
      if (!cut) return opening.fail();
      opening.confirm(this, cut, frame);
    };
    this.session.onServerFrame((envelope, bytes) => {
      if (this.disposed) return;
      const frame = readFrame(envelope, bytes);
      if (!frame) return;
      if (frame.kind === "snapshot") {
        this.ready = true;
        this.hostReadOnly = frame.readOnly;
        this.awaitingFreshSnapshot = false;
        this.pendingBoardFrames.clear();
        this.pendingNoteText.clear();
        if (!this.streamClosed) {
          this.streamWritable = true;
        }
        this.state = {
          layout: frame.snapshot,
          canUndo: frame.canUndo,
          canRedo: frame.canRedo,
          tooLarge: frame.tooLarge,
          byteLength: frame.byteLength,
          readOnly: this.hostReadOnly || !this.streamWritable,
          writeRefusal: frame.tooLarge ? this.state.writeRefusal : null,
        };
        if (opening) cut = canvasOpeningCut(frame);
        this.notify();
        return;
      }
      if (frame.kind === "presence") {
        const cursors = frame.cursors
          .filter(
            (entry) => !(entry.local && entry.sessionId === this.sessionId),
          )
          .map((entry) => ({
            key: `${entry.hostId}:${entry.sessionId}`,
            page: entry.page,
            x: entry.x,
            y: entry.y,
            user: entry.user,
          }));
        const drags = frame.drags
          .filter(
            (entry) => !(entry.local && entry.sessionId === this.sessionId),
          )
          .map((entry) => ({
            key: `${entry.hostId}:${entry.sessionId}`,
            page: entry.page,
            user: entry.user,
            items: entry.items,
            updatedAtMs: entry.updatedAtMs,
          }));
        this.presenceState = { cursors, drags };
        this.notifyPresence();
        return;
      }
      if (frame.kind === "writeRefused") {
        this.pendingBoardFrames.clear();
        this.pendingNoteText.clear();
        if (frame.auto) return;
        this.state = {
          ...this.state,
          writeRefusal: {
            reason: frame.reason,
            commandKind: frame.commandKind,
            message: frame.message,
          },
        };
        this.notify();
      }
    });

    this.session.onStatusChange(
      (
        status: StreamConnectionStatus,
        _reason,
        _retryCause,
        continuity: StreamContinuity,
      ) => {
        if (this.disposed) return;
        if (opening && (status === "closed" || status === "reconnecting"))
          return opening.fail();
        this.handleStreamStatus(status, continuity);
      },
    );
  }

  private clearRemotePresence(): void {
    if (
      this.presenceState.cursors.length === 0 &&
      this.presenceState.drags.length === 0
    ) {
      return;
    }
    this.presenceState = EMPTY_PRESENCE;
    this.notifyPresence();
  }

  private syncReadOnly(): void {
    const nextReadOnly = this.hostReadOnly || !this.streamWritable;
    if (nextReadOnly === this.state.readOnly) return;
    this.state = {
      ...this.state,
      readOnly: nextReadOnly,
    };
    this.notify();
  }

  private handleStreamStatus(
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
  ): void {
    if (status === "open") {
      this.streamClosed = false;
      if (continuity === "continued" || !this.awaitingFreshSnapshot) {
        this.streamWritable = true;
      }
      this.syncReadOnly();
      return;
    }
    if (status === "connecting") {
      this.streamClosed = false;
      this.streamWritable = false;
      this.awaitingFreshSnapshot = true;
      this.syncReadOnly();
      return;
    }
    if (status === "reconnecting") {
      this.streamClosed = false;
      this.streamWritable = false;
      if (continuity !== "held" || !this.ready) {
        this.awaitingFreshSnapshot = true;
        this.pendingBoardFrames.clear();
        this.pendingNoteText.clear();
        this.cursorPublished = false;
        this.activeDragPage = null;
        this.clearRemotePresence();
      }
      this.syncReadOnly();
      return;
    }
    // status === "closed"
    this.streamClosed = true;
    this.streamWritable = false;
    this.awaitingFreshSnapshot = true;
    this.pendingBoardFrames.clear();
    this.pendingNoteText.clear();
    this.cursorPublished = false;
    this.activeDragPage = null;
    this.clearRemotePresence();
    this.syncReadOnly();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private notifyPresence(): void {
    for (const listener of this.presenceListeners) listener();
  }

  private sendRaw(frame: CanvasSubscribeClientFrameV10): void {
    if (this.disposed || !this.streamWritable) return;
    const { opening } = this;
    if (opening && !opening.canAct()) return;
    this.session.sendClientFrame(
      opening ? guardHostDispatch(frame, opening.canAct) : frame,
      null,
    );
  }

  private canMutate(): boolean {
    return (
      !this.disposed &&
      this.streamWritable &&
      !this.state.readOnly &&
      !isUnsyncedExitFenceHeld()
    );
  }

  private clearRefusalIfPresent(): void {
    if (this.state.writeRefusal === null) return;
    this.state = { ...this.state, writeRefusal: null };
    this.notify();
  }

  private sendMutation(
    frame: CanvasSubscribeClientFrameV10,
    auto: boolean,
  ): void {
    if (!this.canMutate()) return;
    if (!auto) this.clearRefusalIfPresent();
    this.sendRaw(frame);
  }

  readonly isReady = (): boolean => this.ready;
  readonly isActive = (): boolean => !this.disposed;
  readonly getSnapshot = (): CanvasLayoutState => this.state;
  readonly getLatestLayout = (): CanvasLayoutSnapshot => {
    if (this.pendingBoardFrames.size === 0 && this.pendingNoteText.size === 0) {
      return this.state.layout;
    }
    let boards = this.state.layout.boards;
    if (this.pendingBoardFrames.size > 0) {
      const nextBoards = { ...boards };
      for (const [boardPath, frame] of this.pendingBoardFrames) {
        if (!Object.hasOwn(nextBoards, boardPath)) continue;
        nextBoards[boardPath] = {
          ...nextBoards[boardPath],
          x: frame.x,
          y: frame.y,
          w: frame.w,
          h: frame.h,
        };
      }
      boards = nextBoards;
    }
    let notes = this.state.layout.notes;
    if (this.pendingNoteText.size > 0) {
      const nextNotes = { ...notes };
      for (const [noteId, text] of this.pendingNoteText) {
        if (!Object.hasOwn(nextNotes, noteId)) continue;
        nextNotes[noteId] = {
          ...nextNotes[noteId],
          text,
        };
      }
      notes = nextNotes;
    }
    return {
      ...this.state.layout,
      boards,
      notes,
    };
  };

  readonly subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  readonly dismissWriteRefusal = (): void => {
    this.clearRefusalIfPresent();
  };

  readonly renameBoard = (boardPath: string, title: string): void => {
    this.sendMutation(
      {
        kind: "setBoardMetadata",
        hasBinaryPayload: false,
        boardPath,
        patch: { title },
      },
      false,
    );
  };

  readonly resizeBoard = (
    boardPath: string,
    frame: CanvasBoardFrame,
    auto: boolean,
  ): boolean => {
    if (!this.canMutate()) return false;
    if (!Object.hasOwn(this.state.layout.boards, boardPath)) return false;
    this.pendingBoardFrames.set(boardPath, {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
    });
    this.sendMutation(
      {
        kind: "resizeBoard",
        hasBinaryPayload: false,
        boardPath,
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        auto,
      },
      auto,
    );
    return true;
  };

  readonly moveItems = (
    boards: readonly CanvasBoardMoveWire[],
    notes: readonly CanvasNoteMoveWire[],
  ): void => {
    if (boards.length === 0 && notes.length === 0) return;
    if (!this.canMutate()) return;
    for (const board of boards) {
      const pending = this.pendingBoardFrames.get(board.boardPath);
      if (pending !== undefined) {
        this.pendingBoardFrames.set(board.boardPath, {
          ...pending,
          x: board.x,
          y: board.y,
        });
      }
    }
    this.sendMutation(
      {
        kind: "moveItems",
        hasBinaryPayload: false,
        boards: [...boards],
        notes: [...notes],
      },
      false,
    );
  };

  readonly addNote = (noteId: string, note: CanvasNote): void => {
    this.sendMutation(
      {
        kind: "addNote",
        hasBinaryPayload: false,
        noteId,
        note,
      },
      false,
    );
  };

  readonly setNoteText = (noteId: string, text: string): void => {
    if (!this.canMutate()) return;
    if (!Object.hasOwn(this.state.layout.notes, noteId)) return;
    const currentText = this.pendingNoteText.has(noteId)
      ? this.pendingNoteText.get(noteId)
      : this.state.layout.notes[noteId].text;
    if (currentText === text) return;
    this.pendingNoteText.set(noteId, text);
    this.sendMutation(
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId,
        patch: { text },
        auto: false,
      },
      false,
    );
  };

  readonly updateNote = (
    noteId: string,
    patch: CanvasNote,
    auto: boolean,
  ): void => {
    if (!this.canMutate()) return;
    if (!Object.hasOwn(this.state.layout.notes, noteId)) return;
    if (patch.text !== undefined) {
      this.pendingNoteText.set(noteId, patch.text);
    }
    this.sendMutation(
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId,
        patch,
        auto,
      },
      auto,
    );
  };

  readonly removeNotes = (noteIds: readonly string[]): void => {
    if (noteIds.length === 0) return;
    if (!this.canMutate()) return;
    for (const noteId of noteIds) {
      this.pendingNoteText.delete(noteId);
    }
    this.sendMutation(
      {
        kind: "removeNotes",
        hasBinaryPayload: false,
        noteIds: [...noteIds],
      },
      false,
    );
  };

  readonly addPage = (pageId: string, name: string): void => {
    this.sendMutation(
      {
        kind: "addPage",
        hasBinaryPayload: false,
        pageId,
        name,
        pos: null,
      },
      false,
    );
  };

  readonly renamePage = (pageId: string, name: string): void => {
    this.sendMutation(
      {
        kind: "renamePage",
        hasBinaryPayload: false,
        pageId,
        name,
      },
      false,
    );
  };

  readonly removePage = (pageId: string): void => {
    this.sendMutation(
      {
        kind: "removePage",
        hasBinaryPayload: false,
        pageId,
      },
      false,
    );
  };

  readonly undo = (): void => {
    if (!this.canMutate()) return;
    this.pendingBoardFrames.clear();
    this.pendingNoteText.clear();
    this.sendMutation({ kind: "undo", hasBinaryPayload: false }, false);
  };

  readonly redo = (): void => {
    if (!this.canMutate()) return;
    this.pendingBoardFrames.clear();
    this.pendingNoteText.clear();
    this.sendMutation({ kind: "redo", hasBinaryPayload: false }, false);
  };

  dispose(): void {
    if (this.disposed) return;
    if (this.cursorPublished) {
      this.cursorPublished = false;
      this.cursorSeq += 1;
      this.sendRaw({
        kind: "presence.cursor.clear",
        hasBinaryPayload: false,
        sessionId: this.sessionId,
        seq: this.cursorSeq,
      });
    }
    if (this.activeDragPage !== null) {
      const page = this.activeDragPage;
      this.activeDragPage = null;
      this.dragSeq += 1;
      this.sendRaw({
        kind: "presence.drag.end",
        hasBinaryPayload: false,
        page,
        sessionId: this.sessionId,
        seq: this.dragSeq,
      });
    }
    this.disposed = true;
    this.session.close();
    this.listeners.clear();
    this.presenceListeners.clear();
  }
}
