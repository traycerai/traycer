import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { frameReuseSchema } from "./frame-provenance";

const key = lazySchema(() => z.string().min(1).max(512));
const token = lazySchema(() => z.string().min(1).max(8192));
const counter = lazySchema(() => z.number().int().nonnegative());
const frame = { hasBinaryPayload: lazySchema(() => z.literal(false)) };

export const chatWindowTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("tail") }),
    z.strictObject({ kind: z.literal("message"), messageId: key }),
    z.strictObject({ kind: z.literal("block"), blockId: key }),
    z.strictObject({ kind: z.literal("event"), eventId: key }),
    z.strictObject({
      kind: z.literal("occurrence"),
      orderKey: key,
      rowId: key,
      generation: key,
    }),
  ]),
);
export type ChatWindowTarget = z.infer<typeof chatWindowTargetSchema>;

export const openViewChatLocatorSchema = lazySchema(() =>
  z.strictObject({ kind: z.enum(["block", "event", "message"]), id: key }),
);

export const openViewBindingSchema = lazySchema(() =>
  z.strictObject({ attemptId: key, viewId: key }),
);
export type OpenViewBinding = z.infer<typeof openViewBindingSchema>;

const snapshotSide = lazySchema(() =>
  z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .nullable(),
);
export const snapshotSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("segment"),
      firstBlockId: key,
      lastBlockId: key,
      filePath: token,
      beforeHash: snapshotSide,
      afterHash: snapshotSide,
    }),
    z.strictObject({
      kind: z.literal("cumulative"),
      filePaths: z.array(token).min(1).max(4096),
    }),
  ]),
);
export type SnapshotSelection = z.infer<typeof snapshotSelectionSchema>;

export const openViewResourceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("chat"),
      chatId: key,
      ownerUserId: key,
      ownerHostId: key.optional(),
      publicId: key.nullable(),
      target: chatWindowTargetSchema,
      snapshot: snapshotSelectionSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("published"),
      ownerHostId: key,
      chatId: key,
      ownerUserId: key,
      publicId: key.nullable(),
      target: chatWindowTargetSchema,
    }),
    z.strictObject({ kind: z.literal("task") }),
    z.strictObject({ kind: z.literal("graph") }),
    z.strictObject({ kind: z.literal("deleted") }),
    z.strictObject({ kind: z.literal("blank") }),
    z.strictObject({
      kind: z.literal("artifact"),
      artifactId: key,
      target: token.nullable(),
      read: z.literal(true).optional(),
      canvas: z.literal(true).optional(),
    }),
    z.strictObject({
      kind: z.literal("terminal"),
      sessionId: key,
      incarnation: key,
    }),
    z.strictObject({
      kind: z.literal("browser"),
      sessionId: key,
      incarnation: key,
    }),
    z.strictObject({
      kind: z.literal("simulator"),
      sessionId: key,
      incarnation: key,
    }),
    z.strictObject({ kind: z.literal("managed"), commandId: key }),
    z.strictObject({
      kind: z.literal("file"),
      workspaceId: token,
      path: token,
      revision: token,
      target: token.nullable(),
    }),
    z.strictObject({
      kind: z.literal("diff"),
      workspaceId: token,
      path: token,
      revision: token,
      target: token.nullable(),
    }),
    z.strictObject({
      kind: z.literal("pr"),
      workspaceId: token,
      path: token,
      revision: token,
      target: token.nullable(),
    }),
  ]),
);
export type OpenViewResource = z.infer<typeof openViewResourceSchema>;

const local = lazySchema(() =>
  z.strictObject({
    kind: z.literal("local"),
    hostId: key,
    generation: counter,
  }),
);
const cloud = lazySchema(() => z.strictObject({ kind: z.literal("cloud") }));
const projection = lazySchema(() => z.literal(1).nullable());
export const openViewRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: key,
    environmentId: key.nullable(),
    hostId: key.nullable(),
    home: z.discriminatedUnion("kind", [
      local,
      cloud,
      z.strictObject({ kind: z.literal("resolve") }),
    ]),
    windowId: key,
    paneId: key,
    generation: counter,
    resource: openViewResourceSchema,
    preview: projection,
  }),
);
export type OpenViewRequest = z.infer<typeof openViewRequestSchema>;

export const openViewCutSchema = lazySchema(() =>
  z.strictObject({
    revision: token,
    anchor: token,
    window: counter,
    empty: z.boolean(),
    anchorOrdinal: counter.optional(),
  }),
);
export type OpenViewCut = z.infer<typeof openViewCutSchema>;

// Only inert, independently versioned display data. Live chat versions and
// capabilities are adjudicated by the ordinary subscriber.
export const openViewContentSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("chat"),
      generation: key,
      atStart: z.boolean(),
      atEnd: z.boolean(),
      rows: z
        .array(
          z.strictObject({
            orderKey: key,
            rowId: key,
            locator: openViewChatLocatorSchema.optional(),
            text: z.string().max(262144),
            truncated: z.boolean(),
          }),
        )
        .max(50),
    }),
    z.strictObject({
      kind: z.enum([
        "file",
        "diff",
        "pr",
        "terminal",
        "managed",
        "graph",
        "deleted",
      ]),
      text: z.string().max(262144),
      truncated: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("artifact"),
      text: z.string().max(262144),
      truncated: z.boolean(),
      rows: z
        .array(
          z.strictObject({
            id: key,
            text: z.string().max(49152),
            x: z.number().optional(),
            y: z.number().optional(),
            w: z.number().optional(),
            h: z.number().optional(),
          }),
        )
        .min(1)
        .max(24),
    }),
    z.strictObject({ kind: z.literal("lastView"), reuse: frameReuseSchema }),
  ]),
);
export type OpenViewContent = z.infer<typeof openViewContentSchema>;
export const openViewPageSchema = lazySchema(() =>
  z.strictObject({
    cut: openViewCutSchema,
    content: openViewContentSchema,
    before: token.nullable(),
    after: token.nullable(),
  }),
);
export type OpenViewPage = z.infer<typeof openViewPageSchema>;

export const openViewReadSchema = lazySchema(() =>
  z.strictObject({
    readId: key,
    cut: openViewCutSchema,
    manifestId: token.nullable(),
  }),
);
export type OpenViewRead = z.infer<typeof openViewReadSchema>;
export const openViewMaterialSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("file"),
      text: z.string(),
      truncated: z.literal(true).optional(),
      error: z.string().min(1).optional(),
    }),
    z.strictObject({
      kind: z.literal("diff"),
      text: z.string(),
      snapshot: z
        .strictObject({
          beforeContent: z.string().nullable(),
          afterContent: z.string().nullable(),
        })
        .optional(),
    }),
    z.strictObject({ kind: z.literal("pr"), text: z.string() }),
    z.strictObject({
      kind: z.literal("artifact"),
      // An authorized object reference can open the ordinary viewer when
      // its bytes cannot be represented by the inert view.
      text: z.string().nullable(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      mediaType: z.string(),
      byteLength: counter,
    }),
    z.strictObject({ kind: z.literal("blank") }),
    z.strictObject({
      kind: z.literal("deleted"),
      text: z.string(),
      truncated: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("published"),
      head: z.string(),
      parts: z.array(
        z.strictObject({ id: key, digest: key, body: z.string() }),
      ),
    }),
  ]),
);
export type OpenViewMaterial = z.infer<typeof openViewMaterialSchema>;

const bound = { ...frame, binding: openViewBindingSchema };
export const openViewConfirmationSchema = lazySchema(() =>
  z.strictObject({
    ...bound,
    kind: z.literal("openViewConfirmed"),
    subscriberId: key,
    cut: openViewCutSchema,
    confirmationId: key,
    readId: key.nullable(),
  }),
);
export type OpenViewConfirmation = z.infer<typeof openViewConfirmationSchema>;

export const openViewServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...bound,
      kind: z.literal("reserved"),
      subscriberId: key,
      readId: key.nullable(),
      preview: projection,
    }),
    z.strictObject({ ...bound, kind: z.literal("prepared") }),
    z.strictObject({
      ...bound,
      kind: z.literal("granted"),
      sequence: counter,
      remainingMs: z.number().positive().max(15000),
      canDraft: z.boolean(),
      home: z.discriminatedUnion("kind", [local, cloud]),
      environmentId: key.nullable(),
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("offer"),
      page: openViewPageSchema,
      offerId: key,
    }),
    z.strictObject({ ...bound, kind: z.literal("absent"), window: counter }),
    z.strictObject({
      ...bound,
      kind: z.literal("read"),
      read: openViewReadSchema,
      material: openViewMaterialSchema,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("confirmed"),
      confirmation: openViewConfirmationSchema,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("ready"),
      confirmationId: key,
      canWrite: z.boolean(),
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("resync"),
      confirmationId: key.optional(),
    }),
    z.strictObject({
      ...frame,
      kind: z.literal("closed"),
      reason: z.enum([
        "unavailable",
        "withdrawn",
        "unsupported",
        "terminalEnded",
      ]),
    }),
  ]),
);
export type OpenViewServerFrame = z.infer<typeof openViewServerFrameSchema>;
export const openViewClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ ...bound, kind: z.literal("check") }),
    z.strictObject({ ...bound, kind: z.literal("renew"), sequence: counter }),
    z.strictObject({
      ...bound,
      kind: z.literal("admitted"),
      sequence: counter,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("receipt"),
      offerId: key,
      installed: z.boolean(),
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("page"),
      cursor: token,
      window: counter,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("anchor"),
      anchor: token,
      window: counter,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("installed"),
      read: openViewReadSchema,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("received"),
      confirmation: openViewConfirmationSchema,
    }),
    z.strictObject({
      ...bound,
      kind: z.literal("painted"),
      confirmation: openViewConfirmationSchema,
    }),
    z.strictObject({ ...bound, kind: z.literal("close") }),
  ]),
);
export type OpenViewClientFrame = z.infer<typeof openViewClientFrameSchema>;

export const epicOpenViewV10 = defineStreamRpcContract({
  method: "epic.openView",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: openViewRequestSchema,
  serverFrameSchema: openViewServerFrameSchema,
  clientFrameSchema: openViewClientFrameSchema,
});
