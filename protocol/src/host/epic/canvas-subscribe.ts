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
  openViewBindingSchema,
  openViewConfirmationSchema,
  type OpenViewCut,
} from "@traycer/protocol/host/open-view";
import {
  canvasBoardFrameSchema,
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

// A revision belongs to one ordered canvas session. The confirmation also
// names the subscriber and binding, so it cannot certify a different stream.
export function canvasOpeningCut(
  frame: Extract<CanvasSubscribeServerFrameV10, { kind: "snapshot" }>,
): OpenViewCut {
  return {
    revision: JSON.stringify([frame.artifactId, frame.revision]),
    anchor: "canvas",
    window: 0,
    empty:
      !frame.snapshot.order.length && !Object.keys(frame.snapshot.notes).length,
  };
}

export const canvasSubscribeV11 = defineStreamRpcContract({
  method: CANVAS_SUBSCRIBE_METHOD,
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: lazySchema(() =>
    canvasSubscribeOpenRequestSchemaV10.extend({
      opening: openViewBindingSchema.optional(),
    }),
  ),
  serverFrameSchema: lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...canvasSubscribeServerFrameSchemaV10.options,
      openViewConfirmationSchema,
    ]),
  ),
  clientFrameSchema: canvasSubscribeClientFrameSchemaV10,
});
