import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer/protocol/host-transport/stream-session";
import {
  CANVAS_PRESENCE_MAX_DRAG_ITEMS,
  CANVAS_SUBSCRIBE_METHOD,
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

interface PendingText {
  readonly text: string;
  unsent: boolean;
  readonly interrupted: boolean;
}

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
  private readonly unsubscribeAttachment: (() => void) | undefined;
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
  // Only an editor that was writable can have an interrupted edit.
  private canFinishText = false;
  private currentEditor: () => boolean = () => true;

  bindTextOwner(current: () => boolean): void {
    this.currentEditor = current;
  }

  // Unlike the visible read-only state, this excludes transport holds.
  hasTextAccessLoss(): boolean {
    return this.hostReadOnly;
  }

  hasInterruptedText(): boolean {
    for (const edit of this.pendingNoteText.values())
      if (edit.interrupted) return true;
    for (const edit of this.pendingBoardTitles.values())
      if (edit.interrupted) return true;
    return false;
  }
  private streamStatus: StreamConnectionStatus | null = null;
  private awaitingFreshSnapshot = true;
  private closeReason: StreamCloseReason | null = null;
  private cursorSeq = 0;
  private dragSeq = 0;
  private cursorPublished = false;
  private activeDragPage: string | null = null;
  private readonly pendingBoardFrames = new Map<string, CanvasBoardFrame>();
  private readonly pendingNoteText = new Map<string, PendingText>();
  private readonly pendingBoardTitles = new Map<string, PendingText>();
  private visibleState = this.state;

  readonly presence: CanvasRecordsPresencePort;

  constructor(
    wsStreamClient: CanvasStreamClient,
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

    this.session = wsStreamClient.subscribe(CANVAS_SUBSCRIBE_METHOD, {
      epicId,
      artifactId,
    });

    this.unsubscribeAttachment =
      this.session.hostAttachment?.subscribeAttachmentChange(() => {
        if (!this.disposed) this.updateReadOnly();
      });
    this.session.onServerFrame((envelope) => {
      if (this.disposed || this.streamStatus === "closed") return;
      const parsed = canvasSubscribeServerFrameSchemaV10.safeParse(envelope);
      if (!parsed.success) return;
      const frame = parsed.data;
      if (frame.kind === "snapshot") {
        if (frame.artifactId !== artifactId) return;
        this.ready = true;
        this.hostReadOnly = frame.readOnly;
        // A frame already in flight can arrive while the transport is held.
        // Only a frame on the new connection satisfies a fresh open.
        if (this.streamStatus === null || this.streamStatus === "open")
          this.awaitingFreshSnapshot = false;
        this.pendingBoardFrames.clear();
        this.pruneText(frame.snapshot);
        this.state = {
          layout: frame.snapshot,
          canUndo: frame.canUndo,
          canRedo: frame.canRedo,
          tooLarge: frame.tooLarge,
          byteLength: frame.byteLength,
          readOnly: this.hostReadOnly || !this.streamWritable,
          writeRefusal: frame.tooLarge ? this.state.writeRefusal : null,
        };
        this.flushText();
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
        this.pruneText(this.state.layout);
        if (frame.auto) {
          this.notify();
          return;
        }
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

    this.session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (this.disposed) return;
      this.handleStreamStatus(status, reason, continuity);
    });
  }

  private get streamWritable(): boolean {
    return (
      (this.streamStatus === null || this.streamStatus === "open") &&
      !this.awaitingFreshSnapshot &&
      this.session.hostAttachment?.isHostAttached() !== false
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

  private handleStreamStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ): void {
    if (this.streamStatus === "closed") return;
    this.streamStatus = status;
    this.closeReason = reason;
    if (status === "open") {
      if (continuity !== "continued") this.awaitingFreshSnapshot = true;
    } else if (continuity !== "held" || !this.ready) {
      this.awaitingFreshSnapshot = true;
      this.pendingBoardFrames.clear();
      // A terminal transport failure can itself blur a writable editor.
      // It says nothing about whether the note or board still exists.
      if (
        status === "closed" &&
        reason?.kind === "fatalError" &&
        (reason.signInVerdict ||
          reason.details.code === "FORBIDDEN" ||
          reason.details.code === "UNAUTHORIZED")
      ) {
        this.hostReadOnly = true;
        this.canFinishText = false;
        this.pruneText(EMPTY_LAYOUT);
      }
      this.cursorPublished = false;
      this.activeDragPage = null;
      this.clearRemotePresence();
    }

    this.updateReadOnly();
    if (status === "closed") this.canFinishText = false;
  }

  private updateReadOnly(): void {
    const readOnly = this.hostReadOnly || !this.streamWritable;
    if (readOnly !== this.state.readOnly) {
      this.state = { ...this.state, readOnly };
      this.flushText();
      this.notify();
    } else if (this.streamStatus === "closed") {
      // Connecting may already have made the store read-only.
      this.notify();
    }
  }

  // Handing interrupted text to the stream is not an acknowledgement.
  // Keep the guard through unrelated frames, without sending it twice.
  private pruneText(layout: CanvasLayoutSnapshot): void {
    for (const [id, edit] of this.pendingNoteText)
      if (
        this.hostReadOnly ||
        !Object.hasOwn(layout.notes, id) ||
        (!edit.unsent &&
          (!edit.interrupted || layout.notes[id].text === edit.text))
      )
        this.pendingNoteText.delete(id);
    for (const [path, edit] of this.pendingBoardTitles)
      if (
        this.hostReadOnly ||
        !Object.hasOwn(layout.boards, path) ||
        (!edit.unsent &&
          (!edit.interrupted || layout.boards[path].title === edit.text))
      )
        this.pendingBoardTitles.delete(path);
  }

  // The new stream must have its own writable snapshot. Move only
  // interrupted fields, preserving whether each was already sent.
  resumeText(source: RecordsCanvasLayoutStore): void {
    if (
      !this.ready ||
      !this.canMutate() ||
      !this.currentEditor() ||
      this.pendingNoteText.size ||
      this.pendingBoardTitles.size ||
      source === this
    )
      return;
    for (const [id, edit] of source.pendingNoteText)
      if (edit.interrupted && this.state.layout.notes[id]?.text !== edit.text)
        this.pendingNoteText.set(id, edit);
    for (const [path, edit] of source.pendingBoardTitles)
      if (
        edit.interrupted &&
        this.state.layout.boards[path]?.title !== edit.text
      )
        this.pendingBoardTitles.set(path, edit);
    this.pruneText(this.state.layout);
    this.notify();
    source.discardPendingText();
    this.flushText();
  }

  revokeText(): void {
    this.canFinishText = false;
    this.discardPendingText();
  }

  readonly discardPendingText = (): void => {
    if (!this.pendingNoteText.size && !this.pendingBoardTitles.size) return;
    this.pendingNoteText.clear();
    this.pendingBoardTitles.clear();
    this.notify();
  };

  private flushText(): void {
    if (this.hostReadOnly) this.canFinishText = false;
    if (!this.canMutate() || !this.currentEditor()) return;
    this.canFinishText = true;
    if (this.pendingNoteText.size || this.pendingBoardTitles.size)
      this.state = { ...this.state, writeRefusal: null };
    for (const [id, edit] of this.pendingNoteText) {
      if (!edit.unsent || !this.currentEditor()) continue;
      edit.unsent = false;
      this.sendRaw({
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: id,
        patch: { text: edit.text },
        auto: false,
      });
    }
    for (const [path, edit] of this.pendingBoardTitles) {
      if (!edit.unsent || !this.currentEditor()) continue;
      edit.unsent = false;
      this.sendRaw({
        kind: "setBoardMetadata",
        hasBinaryPayload: false,
        boardPath: path,
        patch: { title: edit.text },
      });
    }
  }

  private notify(): void {
    this.visibleState =
      this.pendingNoteText.size || this.pendingBoardTitles.size
        ? { ...this.state, layout: this.getLatestLayout() }
        : this.state;
    for (const listener of this.listeners) listener();
  }

  private notifyPresence(): void {
    for (const listener of this.presenceListeners) listener();
  }

  private sendRaw(frame: CanvasSubscribeClientFrameV10): void {
    if (this.disposed || !this.streamWritable) return;
    this.session.sendClientFrame(frame, null);
  }

  private canMutate(): boolean {
    return !this.disposed && this.streamWritable && !this.state.readOnly;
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

  readonly hasOpenFailed = (): boolean =>
    !this.ready && this.streamStatus === "closed";
  readonly openFailureReason = (): StreamCloseReason | null => this.closeReason;
  readonly isReady = (): boolean => this.ready;
  readonly isActive = (): boolean => !this.disposed;
  readonly getSnapshot = (): CanvasLayoutState => this.visibleState;
  readonly getLatestLayout = (): CanvasLayoutSnapshot => {
    if (
      this.pendingBoardFrames.size === 0 &&
      this.pendingNoteText.size === 0 &&
      this.pendingBoardTitles.size === 0
    ) {
      return this.state.layout;
    }
    let boards = this.state.layout.boards;
    if (this.pendingBoardFrames.size > 0 || this.pendingBoardTitles.size > 0) {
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
      for (const [path, { text: title }] of this.pendingBoardTitles) {
        if (Object.hasOwn(nextBoards, path))
          nextBoards[path] = { ...nextBoards[path], title };
      }
      boards = nextBoards;
    }
    let notes = this.state.layout.notes;
    if (this.pendingNoteText.size > 0) {
      const nextNotes = { ...notes };
      for (const [noteId, { text }] of this.pendingNoteText) {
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

  private commitText(
    pending: Map<string, PendingText>,
    key: string,
    text: string,
    current: string | undefined,
  ): void {
    if (this.disposed || !this.canFinishText || this.hostReadOnly) return;
    if ((pending.get(key)?.text ?? current) === text) return;
    pending.set(key, {
      text,
      unsent: true,
      interrupted:
        !this.canMutate() ||
        !this.currentEditor() ||
        pending.get(key)?.interrupted === true,
    });
    this.flushText();
    this.notify();
  }

  readonly renameBoard = (boardPath: string, title: string): void => {
    if (!Object.hasOwn(this.state.layout.boards, boardPath)) return;
    this.commitText(
      this.pendingBoardTitles,
      boardPath,
      title,
      this.state.layout.boards[boardPath].title,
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
    if (!Object.hasOwn(this.state.layout.notes, noteId)) return;
    this.commitText(
      this.pendingNoteText,
      noteId,
      text,
      this.state.layout.notes[noteId].text,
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
      this.pendingNoteText.set(noteId, {
        text: patch.text,
        unsent: false,
        interrupted: this.pendingNoteText.get(noteId)?.interrupted === true,
      });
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
    this.discardPendingText();
    this.sendMutation({ kind: "undo", hasBinaryPayload: false }, false);
  };

  readonly redo = (): void => {
    if (!this.canMutate()) return;
    this.pendingBoardFrames.clear();
    this.discardPendingText();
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
    this.pendingNoteText.clear();
    this.pendingBoardTitles.clear();
    this.unsubscribeAttachment?.();
    this.session.close();
    this.listeners.clear();
    this.presenceListeners.clear();
  }
}
