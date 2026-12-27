import { replaceEqualDeep } from "@tanstack/react-query";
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
  CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR,
  canvasSubscribeServerFrameSchemaV10,
  canvasSubscribeServerFrameSchemaV11,
  type CanvasBoardMoveWire,
  type CanvasDragItemWire,
  type CanvasNoteMoveWire,
  type CanvasSubscribeClientFrameV10,
  type CanvasSubscribeClientFrameV11,
  type CanvasSubscribeOpenRequestV11,
  type CanvasSubscribeServerFrameV10,
  type CanvasSubscribeServerFrameV11,
} from "@traycer/protocol/host/epic/canvas-subscribe";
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
  CanvasRemoteCursor,
} from "./canvas-layout-store";
import type { CanvasEditFrame } from "./canvas-edit";
import {
  CanvasOutstandingCommands,
  type CanvasEditStamp,
} from "./canvas-outstanding-commands";
import type { CanvasRetypeChange } from "./canvas-inline-text-edit";
import { CanvasUndoHistory } from "./canvas-undo-history";

export interface CanvasStreamClient {
  subscribeWithParamsProvider(
    method: typeof CANVAS_SUBSCRIBE_METHOD,
    params: () => CanvasSubscribeOpenRequestV11,
  ): IStreamSession;
}

export interface CanvasStreamClose {
  readonly reason: StreamCloseReason | null;
}

type PresenceFrame = Extract<
  CanvasSubscribeClientFrameV10,
  { kind: `presence.${string}` }
>;

/** Half of the time after which others stop showing a cursor nobody renews. */
const RESTING_CURSOR_REPEAT_MS = 15_000;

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
 * The task refused this person, as opposed to their sign-in having to be
 * renewed, after which the same edits are still theirs to send.
 */
function isCanvasAccessLoss(reason: StreamCloseReason): boolean {
  if (reason.kind !== "fatalError") return false;
  const { code, doorReason } = reason.details;
  return (
    code === "FORBIDDEN" ||
    code === "EPIC_ACCESS_DENIED" ||
    doorReason === "membership_removed"
  );
}

// One clock for every canvas of this app: two edits of one field always carry
// different times, so the later one wins wherever they meet.
let lastEditedAt = 0;
function stampEdit(basePosition: number): CanvasEditStamp {
  lastEditedAt = Math.max(Date.now(), lastEditedAt + 1);
  return { editedAt: lastEditedAt, basePosition };
}

/**
 * `next`, with the objects of `shown` for what it leaves as it was. Every
 * snapshot is new objects throughout, and the canvas draws what is new.
 */
function keepUnchanged(
  shown: CanvasLayoutSnapshot,
  next: CanvasLayoutSnapshot,
): CanvasLayoutSnapshot {
  const kept = replaceEqualDeep(shown, next);
  // That ignores the order of keys, and of two notes the later is on top.
  const ids = Object.keys(next.notes);
  if (Object.keys(kept.notes).every((id, index) => id === ids[index]))
    return kept;
  return {
    ...kept,
    notes: Object.fromEntries(ids.map((id) => [id, kept.notes[id]])),
  };
}

/**
 * Records-backed implementation of {@link CanvasLayoutStorePort} driven over
 * `canvas.subscribe`, which the task's current peer serves. The peer owns the
 * records client and passing task presence. This store shows server snapshots
 * with the edits the peer has not answered on top, takes those edits to the
 * next peer when this one goes away, and keeps the undo history.
 *
 * A `@1.0` peer answers no edits, so with one nothing is kept: the canvas is
 * read-only while it is disconnected, and undo is the peer's.
 */
export class RecordsCanvasLayoutStore implements CanvasLayoutStorePort {
  private client: CanvasStreamClient | null = null;
  /** The peer `client` reaches: a computer, or the pool. */
  private hostId = "";
  private session: IStreamSession | null = null;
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
  /** The peer's last snapshot, without the outstanding edits. */
  private served = { layout: EMPTY_LAYOUT, canUndo: false, canRedo: false };
  private presenceState: CanvasPresenceSnapshot = EMPTY_PRESENCE;
  private ready = false;
  private disposed = false;
  private hostReadOnly = false;
  /** The current open has delivered its first snapshot. */
  private live = false;
  private held = false;
  /** Set while the stream has ended for good. */
  private closed: CanvasStreamClose | null = null;
  /** Whether the peer that served the last snapshot numbers edits. */
  private numbered = false;
  private position = 0;
  /** The restore epoch of the store that `position` counts in. */
  private restoreEpoch: string | null = null;
  private lastEditSeq = 0;
  /** The highest edit of this open that the peer has saved. */
  private savedEditSeq = 0;
  private readonly outstanding = new CanvasOutstandingCommands();
  private readonly history = new CanvasUndoHistory();
  private sendText: ((change: CanvasRetypeChange) => void) | null = null;
  private cursorSeq = 0;
  private dragSeq = 0;
  private cursorPublished = false;
  /** Where the pointer is on the canvas. Null once it has left. */
  private cursor: Omit<CanvasRemoteCursor, "key"> | null = null;
  private cursorRepeat: number | null = null;
  private activeDragPage: string | null = null;

  readonly presence: CanvasRecordsPresencePort;

  constructor(
    private readonly epicId: string,
    private readonly artifactId: string,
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
        if (this.disposed) return;
        this.cursor = { page, x, y, user };
        this.sendCursor();
        this.cursorRepeat ??= window.setInterval(() => {
          if (!this.held) this.sendCursor();
        }, RESTING_CURSOR_REPEAT_MS);
      },
      clearCursor: (): void => {
        this.cursor = null;
        if (this.cursorRepeat !== null) window.clearInterval(this.cursorRepeat);
        this.cursorRepeat = null;
        if (this.disposed || !this.cursorPublished) return;
        this.cursorPublished = false;
        this.cursorSeq += 1;
        this.sendPresence({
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
        if (!this.canSend() || this.state.readOnly || items.length === 0)
          return;
        this.dragSeq += 1;
        this.activeDragPage = page;
        this.sendPresence({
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
        this.sendPresence({
          kind: "presence.drag.end",
          hasBinaryPayload: false,
          page: targetPage || page,
          sessionId: this.sessionId,
          seq: this.dragSeq,
        });
      },
    };
  }

  /** Follow the peer that now serves the task, null while there is none. */
  setPeer(
    peer: {
      readonly hostId: string;
      readonly client: CanvasStreamClient;
    } | null,
  ): void {
    const client = peer?.client ?? null;
    if (this.disposed || client === this.client) return;
    const previous = this.session;
    this.client = client;
    this.hostId = peer?.hostId ?? "";
    this.session = null;
    previous?.close();
    this.closed = null;
    this.endOpen();
    if (client !== null) this.open(client);
    this.publish();
  }

  /** Try the current peer again after it ended the stream for good. */
  reopenIfClosed(): void {
    if (this.disposed || this.client === null || this.closed === null) return;
    this.closed = null;
    this.open(this.client);
    this.publish();
  }

  private open(client: CanvasStreamClient): void {
    const session = client.subscribeWithParamsProvider(
      CANVAS_SUBSCRIBE_METHOD,
      () => ({
        epicId: this.epicId,
        artifactId: this.artifactId,
        seenPosition: this.position,
        restoreEpoch: this.restoreEpoch,
      }),
    );
    this.session = session;
    session.onServerFrame((envelope) => {
      if (this.session !== session) return;
      const version = session.getNegotiatedSchemaVersion();
      const numbered =
        version !== null &&
        version.minor >= CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR;
      const parsed = numbered
        ? canvasSubscribeServerFrameSchemaV11.safeParse(envelope)
        : canvasSubscribeServerFrameSchemaV10.safeParse(envelope);
      if (parsed.success) this.receive(parsed.data);
    });
    session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (this.session !== session) return;
      this.handleStreamStatus(status, reason, continuity);
    });
  }

  private receive(
    frame: CanvasSubscribeServerFrameV10 | CanvasSubscribeServerFrameV11,
  ): void {
    if (frame.kind === "snapshot") {
      this.receiveSnapshot(frame);
      return;
    }
    if (frame.kind === "presence") {
      this.receivePresence(frame);
      return;
    }
    if (frame.kind !== "writeRefused") return;
    if ("editSeq" in frame) this.outstanding.refused(frame.editSeq);
    else this.outstanding.clear();
    if (!frame.auto) {
      this.state = {
        ...this.state,
        writeRefusal: {
          reason: frame.reason,
          commandKind: frame.commandKind,
          message: frame.message,
        },
      };
    }
    this.publish();
  }

  private receiveSnapshot(
    frame: Extract<
      CanvasSubscribeServerFrameV10 | CanvasSubscribeServerFrameV11,
      { kind: "snapshot" }
    >,
  ): void {
    const firstOfOpen = !this.live;
    this.ready = true;
    this.live = true;
    this.hostReadOnly = frame.readOnly;
    this.served = {
      layout: frame.snapshot,
      canUndo: frame.canUndo,
      canRedo: frame.canRedo,
    };
    if ("position" in frame) {
      this.numbered = true;
      // A restored store counts anew, so its position can be lower.
      this.position =
        frame.restoreEpoch === this.restoreEpoch
          ? Math.max(this.position, frame.position)
          : frame.position;
      this.restoreEpoch = frame.restoreEpoch;
      this.savedEditSeq = frame.savedEditSeq;
      this.outstanding.answeredThrough(frame.answeredEditSeq);
    } else {
      this.numbered = false;
      // What this peer was sent before is in the snapshot, or lost.
      if (!firstOfOpen) this.outstanding.clear();
    }
    if (this.hostReadOnly) this.outstanding.clear();
    else if (firstOfOpen) this.sendOutstanding();
    if (firstOfOpen) this.sendCursor();
    this.state = {
      ...this.state,
      tooLarge: frame.tooLarge,
      byteLength: frame.byteLength,
      writeRefusal: frame.tooLarge ? this.state.writeRefusal : null,
    };
    this.publish();
  }

  private receivePresence(
    frame: Extract<CanvasSubscribeServerFrameV10, { kind: "presence" }>,
  ): void {
    const cursors = frame.cursors
      .filter((entry) => !(entry.local && entry.sessionId === this.sessionId))
      .map((entry) => ({
        key: `${entry.hostId}:${entry.sessionId}`,
        page: entry.page,
        x: entry.x,
        y: entry.y,
        user: entry.user,
      }));
    const drags = frame.drags
      .filter((entry) => !(entry.local && entry.sessionId === this.sessionId))
      .map((entry) => ({
        key: `${entry.hostId}:${entry.sessionId}`,
        page: entry.page,
        user: entry.user,
        items: entry.items,
        updatedAtMs: entry.updatedAtMs,
      }));
    // The editor subscribes to drags, so cursor moves need a stable empty list.
    this.presenceState = {
      cursors,
      drags: drags.length === 0 ? EMPTY_PRESENCE.drags : drags,
    };
    this.notifyPresence();
  }

  private handleStreamStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ): void {
    if (status === "open") {
      const resumed = this.held && continuity === "continued";
      if (this.held && !resumed) this.endOpen();
      this.held = false;
      if (resumed) this.sendCursor();
    } else if (status === "reconnecting" && continuity === "held") {
      // The peer keeps this open, and what is sent now reaches it on resume.
      this.held = true;
    } else {
      this.endOpen();
      if (status === "closed") {
        const ended = this.session;
        this.session = null;
        this.closed = { reason };
        ended?.close();
        if (reason !== null && isCanvasAccessLoss(reason)) {
          this.hostReadOnly = true;
          this.outstanding.clear();
        }
      }
    }
    this.publish();
  }

  /** The peer no longer has this open, and its edit numbers mean nothing. */
  private endOpen(): void {
    this.live = false;
    this.held = false;
    this.lastEditSeq = 0;
    this.savedEditSeq = 0;
    if (this.numbered) this.outstanding.endOpen();
    else this.outstanding.clear();
    this.cursorPublished = false;
    this.activeDragPage = null;
    if (
      this.presenceState.cursors.length > 0 ||
      this.presenceState.drags.length > 0
    ) {
      this.presenceState = EMPTY_PRESENCE;
      this.notifyPresence();
    }
  }

  private publish(): void {
    const readOnly =
      this.hostReadOnly ||
      this.closed?.reason?.kind === "fatalError" ||
      (!this.numbered && !this.canSend());
    const { canUndo, canRedo } = this.numbered
      ? this.history
      : {
          canUndo: this.live && this.served.canUndo,
          canRedo: this.live && this.served.canRedo,
        };
    this.state = {
      ...this.state,
      layout: keepUnchanged(
        this.state.layout,
        this.outstanding.over(this.served.layout),
      ),
      canUndo,
      canRedo,
      readOnly,
    };
    for (const listener of this.listeners) listener();
  }

  private notifyPresence(): void {
    for (const listener of this.presenceListeners) listener();
  }

  private canSend(): boolean {
    return !this.disposed && this.live && (this.numbered || !this.held);
  }

  private canEdit(): boolean {
    return (
      !this.disposed &&
      this.ready &&
      !this.hostReadOnly &&
      (this.numbered || this.canSend())
    );
  }

  private sendPresence(frame: PresenceFrame): void {
    if (this.canSend()) this.session?.sendClientFrame(frame, null);
  }

  private sendCursor(): void {
    if (
      this.cursor === null ||
      // The person has left, although the pointer never did.
      document.visibilityState === "hidden" ||
      !this.canSend()
    )
      return;
    this.cursorSeq += 1;
    this.cursorPublished = true;
    this.sendPresence({
      kind: "presence.cursor",
      hasBinaryPayload: false,
      sessionId: this.sessionId,
      seq: this.cursorSeq,
      ...this.cursor,
    });
  }

  private nextEditSeq(): number {
    this.lastEditSeq += 1;
    return this.lastEditSeq;
  }

  private sendEdit(
    frame: CanvasEditFrame,
    editSeq: number,
    stamp: CanvasEditStamp,
  ): void {
    if (!this.numbered) {
      this.session?.sendClientFrame(frame, null);
      return;
    }
    const numberedFrame: CanvasSubscribeClientFrameV11 = {
      ...frame,
      ...stamp,
      editSeq,
    };
    this.session?.sendClientFrame(numberedFrame, null);
  }

  /** Once per open, after its first snapshot. */
  private sendOutstanding(): void {
    const commands = this.outstanding.startOpen(
      this.hostId,
      this.served.layout,
      () => this.nextEditSeq(),
    );
    for (const { frame, editSeq, stamp } of commands)
      this.sendEdit(frame, editSeq, {
        ...stamp,
        // Higher only when the store was restored after the edit was made.
        basePosition: Math.min(stamp.basePosition, this.position),
      });
  }

  /** An edit of its own, a step in the undo history. */
  private edit(frame: CanvasEditFrame): boolean {
    const before = this.state.layout;
    if (!this.write(frame)) return false;
    if (this.numbered) this.history.record(before, frame);
    this.publish();
    return true;
  }

  /** Shows an edit and sends it, now or on the next peer. */
  private write(frame: CanvasEditFrame): boolean {
    if (!this.canEdit()) return false;
    const editSeq = this.canSend() ? this.nextEditSeq() : null;
    const stamp = stampEdit(this.position);
    this.outstanding.add(
      { editSeq, stamp, frame },
      editSeq === null ? null : [this.served.layout, this.state.layout],
    );
    if (editSeq !== null) this.sendEdit(frame, editSeq, stamp);
    const isAutomatic = "auto" in frame && frame.auto;
    if (!isAutomatic) this.state = { ...this.state, writeRefusal: null };
    this.publish();
    return true;
  }

  /** The view measured this size, and does again if this peer misses it. */
  private fit(frame: CanvasEditFrame): boolean {
    return this.canSend() && this.edit(frame);
  }

  readonly isReady = (): boolean => this.ready;
  readonly isActive = (): boolean => !this.disposed;
  readonly getSnapshot = (): CanvasLayoutState => this.state;
  /** The stream ended before it delivered the canvas once. */
  readonly openFailure = (): CanvasStreamClose | null =>
    this.ready ? null : this.closed;
  readonly hasUnsentEdits = (): boolean =>
    this.numbered && this.outstanding.hasEdits;
  readonly hasUnsavedEdits = (): boolean =>
    this.numbered && this.outstanding.hasEditsAfter(this.savedEditSeq);
  readonly getLatestLayout = (): CanvasLayoutSnapshot => this.state.layout;

  readonly subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  /** The person chose to lose these edits. */
  readonly discardUnsentEdits = (): void => {
    if (!this.outstanding.hasEdits) return;
    this.outstanding.clear();
    this.publish();
  };

  readonly dismissWriteRefusal = (): void => {
    if (this.state.writeRefusal === null) return;
    this.state = { ...this.state, writeRefusal: null };
    this.publish();
  };

  readonly renameBoard = (boardPath: string, title: string): void => {
    this.edit({
      kind: "setBoardMetadata",
      hasBinaryPayload: false,
      boardPath,
      patch: { title },
    });
  };

  readonly resizeBoard = (
    boardPath: string,
    { x, y, w, h }: CanvasBoardFrame,
    auto: boolean,
  ): boolean => {
    if (!Object.hasOwn(this.state.layout.boards, boardPath)) return false;
    const frame = {
      kind: "resizeBoard" as const,
      hasBinaryPayload: false as const,
      boardPath,
      x,
      y,
      w,
      h,
      auto,
    };
    return auto ? this.fit(frame) : this.edit(frame);
  };

  readonly moveItems = (
    boards: readonly CanvasBoardMoveWire[],
    notes: readonly CanvasNoteMoveWire[],
  ): void => {
    if (boards.length === 0 && notes.length === 0) return;
    this.edit({
      kind: "moveItems",
      hasBinaryPayload: false,
      boards: [...boards],
      notes: [...notes],
    });
  };

  readonly addNote = (noteId: string, note: CanvasNote): void => {
    this.edit({ kind: "addNote", hasBinaryPayload: false, noteId, note });
  };

  readonly setNoteText = (noteId: string, text: string): void => {
    const { notes } = this.state.layout;
    if (Object.hasOwn(notes, noteId) && notes[noteId].text !== text)
      this.updateNote(noteId, { text }, false);
  };

  readonly updateNote = (
    noteId: string,
    patch: CanvasNote,
    auto: boolean,
  ): void => {
    if (!Object.hasOwn(this.state.layout.notes, noteId)) return;
    const frame = {
      kind: "updateNote" as const,
      hasBinaryPayload: false as const,
      noteId,
      patch,
      auto,
    };
    if (auto) this.fit(frame);
    else this.edit(frame);
  };

  readonly removeNotes = (noteIds: readonly string[]): void => {
    if (noteIds.length === 0) return;
    this.edit({
      kind: "removeNotes",
      hasBinaryPayload: false,
      noteIds: [...noteIds],
    });
  };

  readonly addPage = (pageId: string, name: string): void => {
    this.edit({
      kind: "addPage",
      hasBinaryPayload: false,
      pageId,
      name,
      pos: null,
    });
  };

  readonly renamePage = (pageId: string, name: string): void => {
    this.edit({ kind: "renamePage", hasBinaryPayload: false, pageId, name });
  };

  readonly removePage = (pageId: string): void => {
    this.edit({ kind: "removePage", hasBinaryPayload: false, pageId });
  };

  readonly undo = (): void => this.step("undo");
  readonly redo = (): void => this.step("redo");

  private step(kind: "undo" | "redo"): void {
    if (!this.canEdit()) return;
    if (this.numbered) {
      const step = this.history[kind](this.state.layout);
      if ("edit" in step) this.sendText?.(step);
      else for (const frame of step) this.write(frame);
      this.publish();
      return;
    }
    this.session?.sendClientFrame({ kind, hasBinaryPayload: false }, null);
    this.dismissWriteRefusal();
  }

  readonly recordText = (sent: CanvasRetypeChange): void => {
    if (!this.numbered) return;
    this.history.recordText(sent);
    this.publish();
  };

  readonly settleText = (
    sent: CanvasRetypeChange,
    tid: string | null,
  ): void => {
    this.history.settleText(sent, tid);
    this.publish();
  };

  readonly putBackText = (sent: CanvasRetypeChange): void => {
    this.history.putBackText(sent);
    this.publish();
  };

  readonly sendTextsWith = (
    send: (change: CanvasRetypeChange) => void,
  ): (() => void) => {
    this.sendText = send;
    return () => {
      this.sendText = null;
    };
  };

  /** No view shows this canvas any more: its cursor and undo history end. */
  leave(): void {
    this.history.clear();
    this.presence.clearCursor();
    this.presence.endDrag("");
  }

  dispose(): void {
    if (this.disposed) return;
    this.leave();
    this.disposed = true;
    this.session?.close();
    this.session = null;
    this.listeners.clear();
    this.presenceListeners.clear();
  }
}
