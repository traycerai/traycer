/**
 * `canvas.subscribe@1.0` - per-canvas layout and live presence stream on records.
 *
 * Replaces Yjs `artifact.subscribe` for canvas artifacts when the host runs
 * with the records + push hub switch enabled. The host owns the
 * `RecordsHostClient` read/write state, per-session undo/redo history, and
 * passing task presence (live cursors and live drag positions).
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { epicLaneTextFrameFields } from "@traycer/protocol/host/epic/lane-cursor";
import {
  canvasBoardFrameSchema,
  canvasBoardSchema,
  canvasLayoutSnapshotSchema,
  canvasNoteSchema,
} from "@traycer/protocol/persistence/epic/canvas-layout";

export const CANVAS_SUBSCRIBE_METHOD = "canvas.subscribe" as const;
export const CANVAS_PRESENCE_MAX_DRAG_ITEMS = 200;
export const CANVAS_PRESENCE_USER_NAME_MAX_CHARS = 200;

const finiteNumberSchema = lazySchema(() => z.number().finite());

export const canvasPresenceUserWireSchema = lazySchema(() =>
  z.object({
    name: z.string().max(CANVAS_PRESENCE_USER_NAME_MAX_CHARS),
    color: z.string().regex(/^#[\da-f]{6}$/i),
  }),
);
export type CanvasPresenceUserWire = z.infer<
  typeof canvasPresenceUserWireSchema
>;

export const canvasDragItemWireSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["board", "note"]),
    id: z.string().min(1),
    x: finiteNumberSchema,
    y: finiteNumberSchema,
    w: finiteNumberSchema.optional(),
    h: finiteNumberSchema.optional(),
    x2: finiteNumberSchema.optional(),
    y2: finiteNumberSchema.optional(),
  }),
);
export type CanvasDragItemWire = z.infer<typeof canvasDragItemWireSchema>;

export const canvasPresenceCursorWireSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    local: z.boolean(),
    sessionId: z.string().min(1),
    page: z.string(),
    x: finiteNumberSchema,
    y: finiteNumberSchema,
    user: canvasPresenceUserWireSchema,
    updatedAtMs: z.number().finite(),
  }),
);
export type CanvasPresenceCursorWire = z.infer<
  typeof canvasPresenceCursorWireSchema
>;

export const canvasPresenceDragWireSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    local: z.boolean(),
    sessionId: z.string().min(1),
    page: z.string(),
    user: canvasPresenceUserWireSchema,
    items: z
      .array(canvasDragItemWireSchema)
      .max(CANVAS_PRESENCE_MAX_DRAG_ITEMS),
    updatedAtMs: z.number().finite(),
  }),
);
export type CanvasPresenceDragWire = z.infer<
  typeof canvasPresenceDragWireSchema
>;

export const canvasBoardMetadataPatchWireSchema = lazySchema(() =>
  z.object({
    title: z.string().optional(),
    is_interactive: z.boolean().optional(),
    radius: finiteNumberSchema.optional(),
  }),
);
export type CanvasBoardMetadataPatchWire = z.infer<
  typeof canvasBoardMetadataPatchWireSchema
>;

export const canvasBoardMoveWireSchema = lazySchema(() =>
  z.object({
    boardPath: z.string().min(1),
    x: finiteNumberSchema,
    y: finiteNumberSchema,
  }),
);
export type CanvasBoardMoveWire = z.infer<typeof canvasBoardMoveWireSchema>;

export const canvasNoteMoveWireSchema = lazySchema(() =>
  z.object({
    noteId: z.string().min(1),
    x: finiteNumberSchema,
    y: finiteNumberSchema,
    x2: finiteNumberSchema.optional(),
    y2: finiteNumberSchema.optional(),
  }),
);
export type CanvasNoteMoveWire = z.infer<typeof canvasNoteMoveWireSchema>;

export const canvasWriteRefusalReasonSchema = lazySchema(() =>
  z.enum(["tooLarge"]),
);
export type CanvasWriteRefusalReason = z.infer<
  typeof canvasWriteRefusalReasonSchema
>;

export const canvasSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
);
export type CanvasSubscribeOpenRequestV10 = z.infer<
  typeof canvasSubscribeOpenRequestSchemaV10
>;

export const canvasSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...epicLaneTextFrameFields,
      artifactId: z.string().min(1),
      snapshot: canvasLayoutSnapshotSchema,
      canUndo: z.boolean(),
      canRedo: z.boolean(),
      revision: z.number().int().nonnegative(),
      byteLength: z.number().int().nonnegative(),
      tooLarge: z.boolean(),
      readOnly: z.boolean(),
    }),
    z.object({
      kind: z.literal("presence"),
      ...epicLaneTextFrameFields,
      artifactId: z.string().min(1),
      cursors: z.array(canvasPresenceCursorWireSchema),
      drags: z.array(canvasPresenceDragWireSchema),
    }),
    z.object({
      kind: z.literal("writeRefused"),
      ...epicLaneTextFrameFields,
      artifactId: z.string().min(1),
      reason: canvasWriteRefusalReasonSchema,
      commandKind: z.string().min(1),
      auto: z.boolean(),
      message: z.string(),
    }),
    z.object({
      kind: z.literal("pong"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type CanvasSubscribeServerFrameV10 = z.infer<
  typeof canvasSubscribeServerFrameSchemaV10
>;

export const canvasSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...epicLaneTextFrameFields,
    }),
    z.object({
      kind: z.literal("setTitle"),
      ...epicLaneTextFrameFields,
      title: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("addPage"),
      ...epicLaneTextFrameFields,
      pageId: z.string().min(1),
      name: z.string(),
      pos: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("renamePage"),
      ...epicLaneTextFrameFields,
      pageId: z.string().min(1),
      name: z.string(),
    }),
    z.object({
      kind: z.literal("removePage"),
      ...epicLaneTextFrameFields,
      pageId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("reorderPages"),
      ...epicLaneTextFrameFields,
      orderedPageIds: z.array(z.string().min(1)),
    }),
    z.object({
      kind: z.literal("addBoard"),
      ...epicLaneTextFrameFields,
      boardPath: z.string().min(1),
      frame: canvasBoardFrameSchema,
    }),
    z.object({
      kind: z.literal("moveBoards"),
      ...epicLaneTextFrameFields,
      moves: z.array(canvasBoardMoveWireSchema),
    }),
    z.object({
      kind: z.literal("moveItems"),
      ...epicLaneTextFrameFields,
      boards: z.array(canvasBoardMoveWireSchema),
      notes: z.array(canvasNoteMoveWireSchema),
    }),
    z.object({
      kind: z.literal("resizeBoard"),
      ...epicLaneTextFrameFields,
      boardPath: z.string().min(1),
      x: finiteNumberSchema,
      y: finiteNumberSchema,
      w: finiteNumberSchema,
      h: finiteNumberSchema,
      auto: z.boolean(),
    }),
    z.object({
      kind: z.literal("setBoardMetadata"),
      ...epicLaneTextFrameFields,
      boardPath: z.string().min(1),
      patch: canvasBoardMetadataPatchWireSchema,
    }),
    z.object({
      kind: z.literal("assignBoardsPage"),
      ...epicLaneTextFrameFields,
      boardPaths: z.array(z.string().min(1)),
      pageId: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("removeBoard"),
      ...epicLaneTextFrameFields,
      boardPath: z.string().min(1),
    }),
    z.object({
      kind: z.literal("reorderBoards"),
      ...epicLaneTextFrameFields,
      orderedBoardPaths: z.array(z.string().min(1)),
    }),
    z.object({
      kind: z.literal("addNote"),
      ...epicLaneTextFrameFields,
      noteId: z.string().min(1),
      note: canvasNoteSchema,
    }),
    z.object({
      kind: z.literal("updateNote"),
      ...epicLaneTextFrameFields,
      noteId: z.string().min(1),
      patch: canvasNoteSchema,
      auto: z.boolean(),
    }),
    z.object({
      kind: z.literal("removeNote"),
      ...epicLaneTextFrameFields,
      noteId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("removeNotes"),
      ...epicLaneTextFrameFields,
      noteIds: z.array(z.string().min(1)).min(1),
    }),
    z.object({
      kind: z.literal("undo"),
      ...epicLaneTextFrameFields,
    }),
    z.object({
      kind: z.literal("redo"),
      ...epicLaneTextFrameFields,
    }),
    z.object({
      kind: z.literal("presence.cursor"),
      ...epicLaneTextFrameFields,
      page: z.string(),
      sessionId: z.string().min(1),
      seq: z.number().int().nonnegative(),
      x: finiteNumberSchema,
      y: finiteNumberSchema,
      user: canvasPresenceUserWireSchema,
    }),
    z.object({
      kind: z.literal("presence.cursor.clear"),
      ...epicLaneTextFrameFields,
      sessionId: z.string().min(1),
      seq: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("presence.drag"),
      ...epicLaneTextFrameFields,
      page: z.string(),
      sessionId: z.string().min(1),
      seq: z.number().int().nonnegative(),
      user: canvasPresenceUserWireSchema,
      items: z
        .array(canvasDragItemWireSchema)
        .max(CANVAS_PRESENCE_MAX_DRAG_ITEMS),
    }),
    z.object({
      kind: z.literal("presence.drag.end"),
      ...epicLaneTextFrameFields,
      page: z.string(),
      sessionId: z.string().min(1),
      seq: z.number().int().nonnegative(),
    }),
  ]),
);
export type CanvasSubscribeClientFrameV10 = z.infer<
  typeof canvasSubscribeClientFrameSchemaV10
>;

export const canvasSubscribeV10 = defineStreamRpcContract({
  method: CANVAS_SUBSCRIBE_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: canvasSubscribeOpenRequestSchemaV10,
  serverFrameSchema: canvasSubscribeServerFrameSchemaV10,
  clientFrameSchema: canvasSubscribeClientFrameSchemaV10,
});

// ─── `canvas.subscribe@1.1` - additive: numbered edits and positions ──────
//
// A canvas can move from one server to another while edits are on their way.
// `@1.1` lets the client tell which of its edits were answered, send the rest
// again on the next server, and refuse a server that is behind what it has
// already shown. @1.0 stays installed and FROZEN: a producer gates on the
// negotiated minor.

/** The minor at which edits are numbered and snapshots carry a position. */
export const CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR = 1;

/** Changes when the server's store is restored. */
const canvasRestoreEpochSchema = lazySchema(() => z.string().min(1));

/** A Records sequence of the task. 0 means nothing seen. */
const canvasPositionSchema = lazySchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
);

/** Starts at 1 on every open and rises by one with every edit. */
const canvasEditSeqSchema = lazySchema(() =>
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
);

/**
 * Every frame that changes the canvas. `editedAt` and `basePosition` describe the first time the edit was made and stay the same
 * when it is sent again. `editSeq` belongs to the open it is sent on.
 */
const canvasEditFrameFields = {
  editSeq: canvasEditSeqSchema,
  /** The client's clock at the edit, strictly rising between its edits. */
  editedAt: lazySchema(() =>
    z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  ),
  /** The `position` of the snapshot the edit was made on. */
  basePosition: canvasPositionSchema,
} as const;

/**
 * Names the record that a restored item gets, new for each restore. The item
 * keeps its own id. Without it the item's id names the record.
 */
const canvasRecordIdSchema = lazySchema(() => z.uuid().optional());

export const canvasSubscribeOpenRequestSchemaV11 = lazySchema(() =>
  canvasSubscribeOpenRequestSchemaV10.extend({
    /**
     * The highest `position` the client has seen for this canvas, 0 for none.
     * No snapshot below it is sent and no edit is applied before it.
     */
    seenPosition: canvasPositionSchema,
    /**
     * The `restoreEpoch` that came with `seenPosition`, null for none. A server
     * with another epoch ignores the position: it counts in a replaced store.
     */
    restoreEpoch: canvasRestoreEpochSchema.nullable(),
  }),
);
export type CanvasSubscribeOpenRequestV11 = z.infer<
  typeof canvasSubscribeOpenRequestSchemaV11
>;

export const canvasSubscribeServerFrameSchemaV11 = lazySchema(() => {
  // Read inside the thunk: a module-scope `.options` read builds `@1.0`'s
  // union at import.
  const [snapshot, presence, writeRefused, pong] =
    canvasSubscribeServerFrameSchemaV10.options;
  return z.discriminatedUnion("kind", [
    snapshot.extend({
      /** The Records sequence this snapshot has reached. */
      position: canvasPositionSchema,
      /** The restore epoch of the store that `position` counts in. */
      restoreEpoch: canvasRestoreEpochSchema,
      /**
       * The highest `editSeq` of this open for which it and every earlier one
       * were answered, 0 for none. Accepted, refused, lost to a later edit,
       * without effect and aimed at a removed item all count as answered.
       */
      answeredEditSeq: canvasPositionSchema,
      /**
       * The same for edits this server has saved, never below
       * `answeredEditSeq`. A computer saves an edit before the cloud answers,
       * and sends it on later by itself.
       */
      savedEditSeq: canvasPositionSchema,
    }),
    presence,
    writeRefused.extend({ editSeq: canvasEditSeqSchema }),
    pong,
  ]);
});
export type CanvasSubscribeServerFrameV11 = z.infer<
  typeof canvasSubscribeServerFrameSchemaV11
>;

export const canvasSubscribeClientFrameSchemaV11 = lazySchema(() => {
  const [
    ping,
    setTitle,
    addPage,
    renamePage,
    removePage,
    reorderPages,
    addBoard,
    moveBoards,
    moveItems,
    resizeBoard,
    setBoardMetadata,
    assignBoardsPage,
    removeBoard,
    reorderBoards,
    addNote,
    updateNote,
    removeNote,
    removeNotes,
    undo,
    redo,
    ...presence
  ] = canvasSubscribeClientFrameSchemaV10.options;
  return z.discriminatedUnion("kind", [
    ping,
    setTitle.extend(canvasEditFrameFields),
    addPage.extend({
      ...canvasEditFrameFields,
      recordId: canvasRecordIdSchema,
    }),
    renamePage.extend(canvasEditFrameFields),
    removePage.extend(canvasEditFrameFields),
    reorderPages.extend(canvasEditFrameFields),
    addBoard.extend(canvasEditFrameFields),
    moveBoards.extend(canvasEditFrameFields),
    moveItems.extend(canvasEditFrameFields),
    resizeBoard.extend(canvasEditFrameFields),
    setBoardMetadata.extend({
      ...canvasEditFrameFields,
      patch: canvasBoardMetadataPatchWireSchema.extend(
        canvasBoardFrameSchema.partial().shape,
      ),
      /** Fields to remove, as an undo of their first value does. */
      clear: z.array(canvasBoardSchema.keyof()).optional(),
    }),
    assignBoardsPage.extend(canvasEditFrameFields),
    removeBoard.extend(canvasEditFrameFields),
    reorderBoards.extend(canvasEditFrameFields),
    addNote.extend({
      ...canvasEditFrameFields,
      recordId: canvasRecordIdSchema,
    }),
    updateNote.extend({
      ...canvasEditFrameFields,
      /** As on `setBoardMetadata`. */
      clear: z.array(canvasNoteSchema.keyof()).optional(),
    }),
    removeNote.extend(canvasEditFrameFields),
    removeNotes.extend(canvasEditFrameFields),
    // The history lives in the client. A minor cannot drop a frame, so these
    // two stay and do nothing, as `canUndo` and `canRedo` stay false.
    undo,
    redo,
    ...presence,
  ]);
});
export type CanvasSubscribeClientFrameV11 = z.infer<
  typeof canvasSubscribeClientFrameSchemaV11
>;

export const canvasSubscribeV11 = defineStreamRpcContract({
  method: CANVAS_SUBSCRIBE_METHOD,
  schemaVersion: {
    major: 1,
    minor: CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR,
  },
  openRequestSchema: canvasSubscribeOpenRequestSchemaV11,
  serverFrameSchema: canvasSubscribeServerFrameSchemaV11,
  clientFrameSchema: canvasSubscribeClientFrameSchemaV11,
});
