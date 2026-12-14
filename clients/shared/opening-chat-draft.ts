import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { parseMirroredDraftRow } from "./landing-send-operations";

const id = z.string().min(1).max(512);
const sequence = z.number().int().nonnegative();
const selection = z.strictObject({ from: sequence, to: sequence });
const destination = z.strictObject({
  accountId: id,
  environmentId: id.nullable(),
  hostId: id,
  epicId: id,
  chatId: id,
  ownerUserId: id,
  // The tile's prior local ownership proof, captured before this grant.
  // Merely knowing the new destination does not identify a device-wide row.
  baseOwnerUserId: id.nullable().optional(),
});
export type DraftDestination = z.infer<typeof destination>;

export function destinationKey(scope: DraftDestination): string {
  return JSON.stringify([
    scope.accountId,
    scope.environmentId,
    scope.hostId,
    scope.epicId,
    scope.chatId,
    scope.ownerUserId,
  ]);
}

/** Local provenance follows a draft across tiles, never the chat's current grant. */
export function draftDestinationId(scope: DraftDestination): string {
  return bytesToHex(sha256(utf8ToBytes(destinationKey(scope))));
}

export function ownsOpeningDraftRow(
  scope: DraftDestination,
  row: {
    readonly draftDestinationId?: unknown;
    readonly ownerHostId?: unknown;
    readonly origin?: unknown;
  },
): boolean {
  if (
    row.origin === "replica" ||
    (row.ownerHostId !== null && row.ownerHostId !== scope.hostId)
  )
    return false;
  if (row.draftDestinationId !== undefined)
    return row.draftDestinationId === draftDestinationId(scope);
  return (
    scope.baseOwnerUserId === scope.accountId &&
    row.ownerHostId === scope.hostId
  );
}

const edit = z.strictObject({
  text: z.string(),
  selection: selection.nullable(),
  sequence,
  edited: z.boolean(),
});
const note = edit.extend({
  epoch: id,
  draftId: id,
  baseDraftId: id.nullable(),
  baseToken: id.nullable(),
  separate: z.boolean(),
  unverified: z.boolean().optional(),
  released: z.boolean().optional(),
});
export type OpeningNote = z.infer<typeof note>;

export const openingDraftRequestSchema = z.strictObject({
  scope: destination,
  writer: id,
  epoch: id,
  action: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("begin"), draftId: id }),
    z.strictObject({ kind: z.literal("save"), edit }),
    z.strictObject({ kind: z.literal("finish"), sequence, draftId: id }),
    z.strictObject({ kind: z.literal("keep"), sequence, draftId: id }),
    z.strictObject({ kind: z.literal("recover") }),
    z.strictObject({ kind: z.literal("release") }),
    z.strictObject({ kind: z.literal("withdraw") }),
  ]),
});
export type OpeningDraftRequest = z.infer<typeof openingDraftRequestSchema>;
export const openingDraftPurgeSchema = z.strictObject({
  purge: z.literal(true),
  scope: destination.pick({ accountId: true, epicId: true }),
  chat: destination.pick({ hostId: true, chatId: true }).nullable(),
});
export type OpeningDraftPurge = z.infer<typeof openingDraftPurgeSchema>;
export type DesktopOpeningDraftRequest = (
  | OpeningDraftRequest
  | OpeningDraftPurge
) & {
  readonly clearRevision: number;
  readonly admissionId: number;
};
export type OpeningDraftResult =
  | {
      readonly kind: "opened";
      readonly note: OpeningNote;
      readonly otherNotes?: boolean;
    }
  | { readonly kind: "recovered"; readonly notes: readonly string[] }
  | {
      readonly kind: "saved" | "unchanged" | "conflict" | "stale" | "withdrawn";
    }
  | { readonly kind: "adopted"; readonly draftId: string };

const receipt = z.strictObject({
  epoch: id,
  sequence,
  draftId: id,
  adoptedId: id,
});
export const openingDraftPartitionSchema = z.record(
  z.string(),
  z.record(z.string(), z.union([note, receipt])),
);
export type OpeningDraftPartition = z.infer<typeof openingDraftPartitionSchema>;

const plainDocument = z.strictObject({
  type: z.literal("doc"),
  content: z
    .array(
      z.strictObject({
        type: z.literal("paragraph"),
        content: z
          .tuple([
            z.strictObject({
              type: z.literal("text"),
              text: z
                .string()
                .min(1)
                .regex(/^[^\r\n]*$/),
            }),
          ])
          .optional(),
      }),
    )
    .min(1),
});

/** Only a document we can reconstruct exactly has a plain-text seed. */
export function openingDraftText(content: unknown): string | null {
  const parsed = plainDocument.safeParse(content);
  return parsed.success
    ? parsed.data.content.map((p) => p.content?.[0].text ?? "").join("\n")
    : null;
}

export function openingDraftDocument(text: string): JsonContent {
  return {
    type: "doc",
    content: text
      .split("\n")
      .map((line) =>
        line.length === 0
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] },
      ),
  };
}

const plainRow = z.strictObject({
  content: plainDocument,
  selection: selection.nullable(),
  browserAnnotations: z.tuple([]),
  resetEpoch: sequence,
  revision: sequence,
  draftId: id.nullable(),
  hostRevision: sequence,
  lastTouchedAt: z.number(),
  generation: sequence,
  syncedGeneration: sequence,
  ownerHostId: id.nullable(),
  origin: z.enum(["own", "replica"]).nullable(),
  supersedes: id.nullable(),
  publication: z.unknown(),
  chatTitle: z.string().nullable(),
  epicTitle: z.string().nullable(),
  draftEditId: id.optional(),
  draftDestinationId: id.optional(),
  returnedDraftDeliveries: z.tuple([]).optional(),
});

export interface OpeningDraftBase {
  /** null is confirmed absence. Undefined means no exclusive owner. */
  readonly row: string | null | undefined;
  /** The destination's isolated device slot, when present. */
  readonly isolatedRow?: unknown;
  readonly sidecars: readonly string[];
  readonly active?: (writer: string, note: OpeningNote) => boolean;
  /** In-memory fence for a writer with no durable edit yet. */
  readonly initial?: OpeningNote | undefined;
}

function readBase(scope: DraftDestination, base: OpeningDraftBase) {
  const raw = parseMirroredDraftRow(base.row);
  const row = plainRow.safeParse(raw).data;
  const hasIsolated =
    base.isolatedRow !== undefined && base.isolatedRow !== null;
  const token =
    base.row === undefined
      ? null
      : bytesToHex(
          sha256(
            utf8ToBytes(
              JSON.stringify(
                hasIsolated
                  ? [
                      destinationKey(scope),
                      base.row,
                      base.isolatedRow,
                      base.sidecars,
                    ]
                  : [destinationKey(scope), base.row, base.sidecars],
              ),
            ),
          ),
        );
  const unverified =
    base.row !== null && (raw === null || !ownsOpeningDraftRow(scope, raw));
  const known = !unverified && row !== undefined;
  const separate =
    hasIsolated || base.sidecars.length !== 0 || (base.row !== null && !known);
  return {
    row,
    token,
    unverified,
    separate,
    draftId: typeof raw?.draftId === "string" ? raw.draftId : null,
  };
}

export interface OpeningDraftChange {
  readonly result: OpeningDraftResult;
  readonly partition: OpeningDraftPartition;
  /** Only adoption writes a normal row. */
  readonly adopted?: string;
}

/** Apply inside the draft owner's serialized turn. No private edits enter normal projections. */
export function changeOpeningDraft(
  partition: OpeningDraftPartition,
  request: OpeningDraftRequest,
  base: OpeningDraftBase,
): OpeningDraftChange {
  const { scope, writer, epoch, action } = request;
  const key = destinationKey(scope);
  const writers = partition[key] ?? {};
  const saved = writers[writer];
  const held =
    base.initial && saved?.epoch !== base.initial.epoch ? base.initial : saved;
  const stale: OpeningDraftChange = { partition, result: { kind: "stale" } };
  if (scope.accountId !== scope.ownerUserId) return stale;
  if (action.kind === "withdraw") {
    const next = { ...partition };
    delete next[key];
    return { partition: next, result: { kind: "withdrawn" } };
  }
  const put = (
    value: OpeningNote | z.infer<typeof receipt>,
  ): OpeningDraftPartition => ({
    ...partition,
    [key]: { ...writers, [writer]: value },
  });
  const otherNotes = () =>
    Object.entries(writers).flatMap(([id, note]) =>
      id !== writer &&
      "text" in note &&
      note.edited &&
      note.text !== "" &&
      base.active?.(id, note) === false
        ? [note.text]
        : [],
    );
  if (action.kind === "begin") {
    const current = readBase(scope, base);
    const existing = held !== undefined && "text" in held && held.edited;
    const opened: OpeningNote = existing
      ? {
          ...held,
          epoch,
          released: false,
          unverified: current.unverified,
          separate:
            held.separate ||
            current.separate ||
            held.baseToken !== current.token,
        }
      : {
          epoch,
          draftId: action.draftId,
          baseDraftId: current.draftId,
          baseToken: current.token,
          separate: current.separate,
          unverified: current.unverified,
          sequence: 0,
          edited: false,
          text: current.separate
            ? ""
            : (openingDraftText(current.row?.content) ?? ""),
          selection: current.separate ? null : (current.row?.selection ?? null),
        };
    return {
      partition: put(opened),
      result: {
        kind: "opened",
        note: opened,
        otherNotes: otherNotes().length > 0,
      },
    };
  }
  if (held === undefined || held.epoch !== epoch) return stale;
  if (action.kind === "recover") {
    if (!("text" in held) || held.released) return stale;
    return { partition, result: { kind: "recovered", notes: otherNotes() } };
  }
  if (action.kind === "release") {
    return {
      partition:
        "text" in held && held.edited
          ? put({ ...held, released: true })
          : partition,
      result: { kind: "unchanged" },
    };
  }
  if ("adoptedId" in held) {
    // A committed IME word can arrive while the desktop receipt is in flight.
    // Keep the newer text for explicit recovery. Never adopt that edit again.
    if (
      action.kind === "save" &&
      action.edit.edited &&
      action.edit.sequence > held.sequence
    )
      return {
        partition: put({
          ...action.edit,
          epoch,
          draftId: held.draftId,
          baseDraftId: held.adoptedId,
          baseToken: null,
          separate: true,
        }),
        result: { kind: "saved" },
      };
    return action.kind === "finish" &&
      held.sequence === action.sequence &&
      held.draftId === action.draftId
      ? { partition, result: { kind: "adopted", draftId: held.adoptedId } }
      : stale;
  }
  if (action.kind === "save") {
    if (
      action.edit.sequence <= held.sequence ||
      (held.edited && !action.edit.edited)
    )
      return stale;
    return {
      partition: put({ ...held, ...action.edit }),
      result: { kind: "saved" },
    };
  }
  if (action.sequence !== held.sequence || action.draftId !== held.draftId)
    return stale;
  if (!held.edited) {
    const next = { ...writers };
    delete next[writer];
    return {
      partition: { ...partition, [key]: next },
      result: { kind: "unchanged" },
    };
  }
  if (action.kind === "keep") {
    return {
      partition: held.separate ? partition : put({ ...held, separate: true }),
      result: { kind: "saved" },
    };
  }
  const current = readBase(scope, base);
  if (
    held.separate ||
    current.separate ||
    held.baseToken === null ||
    held.baseToken !== current.token ||
    held.baseDraftId !== current.draftId
  )
    return { partition, result: { kind: "conflict" } };
  const draftId = held.baseDraftId ?? held.draftId;
  const row = current.row;
  const adopted = JSON.stringify({
    browserAnnotations: [],
    hostRevision: 0,
    syncedGeneration: 0,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
    ...row,
    ownerHostId: scope.hostId,
    draftDestinationId: draftDestinationId(scope),
    draftId,
    draftEditId: epoch,
    content: openingDraftDocument(held.text),
    selection: held.selection,
    lastTouchedAt: Date.now(),
    generation: (row?.generation ?? 0) + 1,
    revision: (row?.revision ?? 0) + 1,
    resetEpoch: (row?.resetEpoch ?? 0) + 1,
  });
  return {
    partition: put({
      epoch,
      sequence: held.sequence,
      draftId: held.draftId,
      adoptedId: draftId,
    }),
    result: { kind: "adopted", draftId },
    adopted,
  };
}

/** A revoked task includes inactive panes. Chat withdrawal is host-specific.
 * The keys alone suffice, so a purge never materializes drafts in another window. */
export function purgesOpeningKey(
  request: OpeningDraftPurge,
  key: string,
): boolean {
  const parts: unknown = JSON.parse(key);
  if (!Array.isArray(parts) || parts.length !== 6) return false;
  return (
    parts[0] === request.scope.accountId &&
    parts[3] === request.scope.epicId &&
    parts[5] === request.scope.accountId &&
    (request.chat === null ||
      (parts[2] === request.chat.hostId && parts[4] === request.chat.chatId))
  );
}
