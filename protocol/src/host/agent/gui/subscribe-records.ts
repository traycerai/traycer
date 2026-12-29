import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { transcriptRowContextSchema } from "@traycer/protocol/persistence/chat-transcript/row-context";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { chatEventSchema } from "@traycer/protocol/persistence/epic/chat-events";
import { runtimeEventSchema } from "./agent-runtime";
import {
  openChatEventSchema,
  openMessageSchema,
  openRuntimeEventSchema,
} from "./open-harness-wire";
import {
  rangeRequestIdSchema,
  transcriptHeldRecordSchema,
  transcriptRecordTagSchema,
  transcriptRecordTagsSchema,
  transcriptRecordKindSchema,
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
} from "./subscribe-windowed";

const id = lazySchema(() => z.string().min(1));
const uint = lazySchema(() => z.int().nonnegative());
const base = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
  epicId: lazySchema(() => z.string()),
  chatId: lazySchema(() => z.string()),
};
const key = lazySchema(() =>
  z.object({ kind: transcriptRecordKindSchema, id }),
);
const ref = lazySchema(() => key.extend({ tag: transcriptRecordTagSchema }));
export type RecordKey = z.infer<typeof key>;
export type RecordRef = z.infer<typeof ref>;

export const turnManifestSchema = lazySchema(() =>
  z
    .object({
      turnId: id,
      dependsOn: z.array(id).optional(),
      order: z.array(ref),
      terminal: z.boolean(),
      state: z.enum(["present", "hidden", "removed"]),
      placement: z.object({
        epoch: uint,
        indexRevision: uint,
        rows: z.array(
          z
            .object({
              rowId: id,
              ordinal: uint.nullable(),
              hidden: z.boolean(),
              context: transcriptRowContextSchema,
            })
            .refine((row) => row.hidden || row.ordinal !== null),
        ),
      }),
    })
    .refine((t) => t.state === "present" || !t.order.length),
);
export type TurnManifest = z.infer<typeof turnManifestSchema>;

/** A move must retire the old owner in the same publication. */
export const turnListSchema = lazySchema(() =>
  z.array(turnManifestSchema).refine((turns) => {
    const groups = new Set<string>();
    const seen = { message: new Set<string>(), event: new Set<string>() };
    for (const t of turns) {
      if (groups.has(t.turnId) || t.dependsOn?.includes(t.turnId)) return false;
      groups.add(t.turnId);
      for (const { kind, id } of t.order) {
        if (seen[kind].has(id)) return false;
        seen[kind].add(id);
      }
    }
    return true;
  }),
);

export const recordIndexFields = { recordIndexRevision: uint };

export const turnBatchFields = {
  ...recordIndexFields,
  turns: turnListSchema,
  liveTurnIds: lazySchema(() => z.array(id)),
};

type Supplied = { recordTags: z.infer<typeof transcriptRecordTagsSchema> };
type Ownership = Record<RecordKey["kind"], Map<string, string>>;
function ownership(turns: TurnManifest[]): Ownership {
  const tags = {
    message: new Map<string, string>(),
    event: new Map<string, string>(),
  };
  for (const t of turns)
    for (const ref of t.order) tags[ref.kind].set(ref.id, ref.tag);
  return tags;
}

/** An older cold answer is still useful as an offer. Only its owner must match. */
function owned(data: Supplied, tags: Ownership): boolean {
  return (
    Object.keys(data.recordTags.messages).every((id) => tags.message.has(id)) &&
    Object.keys(data.recordTags.events).every((id) => tags.event.has(id))
  );
}

export function completeRoster(batch: {
  turns: TurnManifest[];
  liveTurnIds: string[];
  tail: Supplied;
  openingRows?: Supplied[] | undefined;
}): boolean {
  const ids = new Set(batch.turns.map((t) => t.turnId));
  const tags = ownership(batch.turns);
  return (
    batch.liveTurnIds.every((turnId) => ids.delete(turnId)) &&
    owned(batch.tail, tags) &&
    (batch.openingRows ?? []).every((run) => owned(run, tags))
  );
}

function validReply(frame: {
  turns: TurnManifest[];
  bodies: Supplied;
  answer: z.infer<typeof answer> | null;
}): boolean {
  const { turns, bodies, answer: result } = frame;
  const tags = ownership(turns);
  if (!owned(bodies, tags)) return false;
  if (!result) return true;
  if (result.status === "ok" && !turns.some((t) => t.turnId === result.turnId))
    return false;
  const hasUnavailable = result.unavailable.length > 0;
  if ((result.status === "unavailable") !== hasUnavailable) return false;
  // Each key has exactly one outcome. Removing a key catches repeated claims too.
  for (const id of Object.keys(bodies.recordTags.messages))
    tags.message.delete(id);
  for (const id of Object.keys(bodies.recordTags.events)) tags.event.delete(id);
  for (const { kind, id, tag } of result.unchanged) {
    if (tags[kind].get(id) !== tag) return false;
    tags[kind].delete(id);
  }
  return result.unavailable.every(({ kind, id }) => tags[kind].delete(id));
}
export function exactTags(data: {
  messages: readonly { messageId: string }[];
  events: readonly { eventId: string }[];
  recordTags: z.infer<typeof transcriptRecordTagsSchema>;
}) {
  const { messages, events } = data.recordTags;
  const ms = new Set(Object.keys(messages));
  const es = new Set(Object.keys(events));
  return (
    data.messages.every((m) => ms.delete(m.messageId)) &&
    data.events.every((e) => es.delete(e.eventId)) &&
    !ms.size &&
    !es.size
  );
}

const held = lazySchema(() =>
  z.array(transcriptHeldRecordSchema).max(TRANSCRIPT_RANGE_HELD_RECORDS_MAX),
);
const answer = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    turnId: id,
    status: z.enum(["ok", "unavailable", "retry"]),
    unchanged: held,
    unavailable: z.array(key),
  }),
);

export const readTurnSchema = lazySchema(() =>
  z.object({
    ...base,
    kind: z.literal("readTurn"),
    request: z.object({
      requestId: rangeRequestIdSchema,
      turnId: id,
      want: z.union([z.literal("all"), z.array(key)]),
      held,
    }),
  }),
);
export const releaseTurnSchema = lazySchema(() =>
  z.object({ ...base, kind: z.literal("releaseTurn"), turnId: id }),
);
export type ReadTurnFrame = z.infer<typeof readTurnSchema>;
export type ReleaseTurnFrame = z.infer<typeof releaseTurnSchema>;

/** Offsets are in decoded bytes of one immutable UTF-8 JSON frame. */
export const recordPartSchema = lazySchema(() =>
  z
    .object({
      ...base,
      kind: z.literal("part"),
      transferId: rangeRequestIdSchema,
      requestId: rangeRequestIdSchema.nullable(),
      frameKind: z.enum([
        "turn",
        "record",
        "snapshot",
        "openingTranscript",
        "range",
      ]),
      ref: ref.nullable(),
      offset: uint,
      totalBytes: uint.positive(),
      data: z.base64().min(1).max(699052),
    })
    .refine(({ data, offset, totalBytes }) => {
      const padding = data.endsWith("==") ? 2 : Number(data.endsWith("="));
      const bytes = (data.length / 4) * 3 - padding;
      return bytes > 0 && bytes <= 512 * 1024 && bytes <= totalBytes - offset;
    }),
);
export type PartFrame = z.infer<typeof recordPartSchema>;

function records<
  M extends z.ZodType<{ messageId: string }>,
  E extends z.ZodType<{ eventId: string }>,
  R extends z.ZodType,
>(message: M, event: E, runtime: R) {
  const body = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("message"), value: message }),
    z.object({ kind: z.literal("event"), value: event }),
  ]);
  const bodies = z
    .object({
      messages: z.array(message),
      events: z.array(event),
      recordTags: transcriptRecordTagsSchema,
    })
    .refine(exactTags);
  return [
    z
      .object({
        ...base,
        kind: z.literal("turn"),
        turns: turnListSchema,
        bodies,
        answer: answer.nullable(),
      })
      .refine(validReply),
    z.object({
      ...base,
      kind: z.literal("record"),
      turnId: id,
      recordKind: transcriptRecordKindSchema,
      id,
      from: transcriptRecordTagSchema,
      to: transcriptRecordTagSchema,
      change: z.discriminatedUnion("op", [
        z.object({ op: z.literal("delta"), event: runtime }),
        z.object({ op: z.literal("whole"), body }),
        z.object({ op: z.literal("retag") }),
        z.object({ op: z.literal("notice") }),
      ]),
    }),
  ] as const;
}

function matchesOwner(frame: {
  recordKind: string;
  id: string;
  change:
    | {
        op: "whole";
        body:
          | { kind: "message"; value: { messageId: string } }
          | { kind: "event"; value: { eventId: string } };
      }
    | { op: "delta" | "notice" | "retag" };
}) {
  if (frame.change.op !== "whole") return true;
  const b = frame.change.body;
  return (
    frame.recordKind === b.kind &&
    frame.id === (b.kind === "message" ? b.value.messageId : b.value.eventId)
  );
}

export const openRecordFrames = lazySchema(() => {
  const [turn, record] = records(
    openMessageSchema,
    openChatEventSchema,
    openRuntimeEventSchema,
  );
  return z.discriminatedUnion("kind", [
    turn,
    record.refine(matchesOwner),
    recordPartSchema,
  ]);
});
export const closedRecordFrames = lazySchema(() => {
  const [turn, record] = records(
    messageSchema,
    chatEventSchema,
    runtimeEventSchema,
  );
  return z.discriminatedUnion("kind", [
    turn,
    record.refine(matchesOwner),
    recordPartSchema,
  ]);
});
export type TurnFrame = Extract<
  z.infer<typeof openRecordFrames>,
  { kind: "turn" }
>;
export type TurnBodies = TurnFrame["bodies"];
export type RecordFrame = Extract<
  z.infer<typeof openRecordFrames>,
  { kind: "record" }
>;
