import {
  jsonReader,
  preserved,
  utf8Writer,
  writeJson,
} from "./markdown-revision-json";
import {
  MAX_MARKDOWN_REVISION_BYTES,
  MarkdownRevisionSizeError,
} from "./markdown-revision-limits";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import {
  commonRecordRegistry,
  TicketStatusSchemaPreCancelled,
} from "@traycer/protocol/common/registry";
import type { ArtifactRevisionKind } from "@traycer/protocol/persistence/epic/artifact-revision";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";

/**
 * One revision of a markdown artifact's body: an immutable object in the
 * cloud, named by the sha256 of its canonical bytes. The index entry's head
 * names the current one (`head.files[MARKDOWN_REVISION_HEAD_PATH]`, the same
 * shape as an html head with one file), and the cloud moves that head only by
 * compare-and-swap against the revision the new one names as its parent.
 *
 * The hash covers the whole envelope: the rich document, its markdown
 * rendering, the frontmatter scalars and the manifest. So a markdown body and
 * a rich document from different revisions can never be paired, and the
 * revision id is the object's content address (the object's sha256 IS the
 * revision hash; the manifest does not carry its own hash, since nothing can).
 *
 * Every object here is strict and the envelope carries a format number. A
 * reader that met a newer writer's field would otherwise strip it, and since
 * the bytes are the address, anything it re-encoded would be a different
 * revision with the field lost; refusing is the only safe answer.
 */

export const MARKDOWN_REVISION_FORMAT = 1;

export {
  MAX_MARKDOWN_STRING_UNITS,
  MAX_MARKDOWN_REVISION_BYTES,
} from "./markdown-revision-limits";

/** The one file of a markdown head: the revision envelope. */
export const MARKDOWN_REVISION_HEAD_PATH = "revision.json";
export const MARKDOWN_REVISION_MEDIA_TYPE = "application/json";
/**
 * The cloud chain position of the revision a markdown head names, a leaf on
 * the head's per-file object generation beside `sha256`. Lets a reader of the
 * index tell a newer projection from an older one without asking the cloud.
 */
export const MARKDOWN_REVISION_HEAD_SEQ_FIELD = "seq";
/**
 * The frontmatter scalars of the revision a markdown head names, a leaf on the
 * same generation. They travel with the revision: concurrent projections on
 * two replicas settle each map key on its own, so scalars written beside the
 * head could end up paired with the other write's revision, while the
 * generation is replaced whole. The entry's own `kind`, `title`, `assignee`
 * and `status` are a projection of these.
 */
export const MARKDOWN_REVISION_HEAD_SCALARS_FIELD = "scalars";

export const markdownRevisionHashSchema = lazySchema(() =>
  z
    .string()
    .regex(/^[0-9a-f]{64}$/u, "Expected a lowercase hex sha256 revision hash"),
);

/**
 * Who wrote the revision. A merge is attributed to the host's merging actor.
 * `migration` is a body the host extracted from the artifact's old shared
 * room when the artifact's body moved onto the revision chain: the first
 * revision of every artifact that had a room, with no parent, and any
 * re-extraction the migration publishes on top of it after the room moved.
 */
export const markdownRevisionAuthorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("person"), userId: z.string().min(1) }).strict(),
    z.object({ kind: z.literal("agent"), chatId: z.string().min(1) }).strict(),
    z
      .object({
        kind: z.literal("system"),
        // An external save has no editor session or known person. Absence
        // preserves the original meaning and bytes of system captures.
        source: z.literal("watcher").optional(),
      })
      .strict(),
    z.object({ kind: z.literal("migration") }).strict(),
  ]),
);
export type MarkdownRevisionAuthor = z.infer<
  typeof markdownRevisionAuthorSchema
>;

/**
 * A merge revision's audit: the base its three-way merge diffed from, and the
 * revisions whose overlapping hunks it dropped. A set (sorted, no duplicates),
 * not one revision: an ingest and a refused republish can both supersede
 * before one publish lands. Empty when the merge combined without dropping
 * anything. `base` is a reference, not a dependency: the merging host diffs
 * from the base document in its own local copy and never fetches it, so it
 * may name a revision whose object expiry has removed.
 */
export const markdownRevisionMergeSchema = lazySchema(() =>
  z
    .object({
      base: markdownRevisionHashSchema,
      superseded: z
        .array(markdownRevisionHashSchema)
        .refine(
          (hashes) =>
            hashes.every(
              (hash, index) => index === 0 || hashes[index - 1] < hash,
            ),
          "superseded revisions must be sorted and distinct",
        ),
    })
    .strict(),
);
export type MarkdownRevisionMerge = z.infer<typeof markdownRevisionMergeSchema>;

export const markdownRevisionManifestSchema = lazySchema(() =>
  z
    .object({
      artifactId: z.string().min(1),
      /** The head this revision replaces; `null` only for an artifact's first. */
      parent: markdownRevisionHashSchema.nullable(),
      merge: markdownRevisionMergeSchema.nullable(),
      author: markdownRevisionAuthorSchema,
      hostId: z.string().min(1),
      /** The editor session that produced it; `null` for a write with no editor. */
      editorSessionId: z.string().min(1).nullable(),
      createdAt: z.number().int().nonnegative(),
      /**
       * An intermediate revision of one editor session. Expiry may later drop
       * its object (never its manifest) when its parent and child are both
       * transient revisions of the same session. Merges and agent writes are
       * never transient.
       */
      transient: z.boolean(),
    })
    .strict()
    .superRefine((manifest, ctx) => {
      if (
        manifest.author.kind === "system" &&
        manifest.author.source === "watcher" &&
        (manifest.parent === null ||
          manifest.editorSessionId !== null ||
          (manifest.merge !== null && manifest.merge.superseded.length !== 0))
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "a watcher save updates tracked Markdown outside an editor session",
          path: ["author", "source"],
        });
      }
      if (manifest.merge !== null && manifest.parent === null) {
        ctx.addIssue({
          code: "custom",
          message: "a merge revision has a parent",
          path: ["merge"],
        });
      }
      if (manifest.author.kind === "migration" && manifest.merge !== null) {
        ctx.addIssue({
          code: "custom",
          message: "a migration revision is never a merge",
          path: ["merge"],
        });
      }
      if (!manifest.transient) return;
      if (manifest.merge !== null) {
        ctx.addIssue({
          code: "custom",
          message: "a merge revision is never transient",
          path: ["transient"],
        });
      }
      if (manifest.author.kind !== "person") {
        ctx.addIssue({
          code: "custom",
          message: "only a person's editor revision is transient",
          path: ["transient"],
        });
      }
      if (manifest.editorSessionId === null) {
        ctx.addIssue({
          code: "custom",
          message: "a transient revision names its editor session",
          path: ["editorSessionId"],
        });
      }
    }),
);
export type MarkdownRevisionManifest = z.infer<
  typeof markdownRevisionManifestSchema
>;

const ticketStatusSchema = getRecordSchema(
  commonRecordRegistry,
  "ticket-status",
  "latest",
);

function markdownRevisionScalarsWith<Fields extends z.ZodRawShape>(
  fields: Fields,
) {
  return z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.enum(["spec", "review"]),
        title: z.string(),
      })
      .strict(),
    z
      .object({
        kind: z.enum(["ticket", "story"]),
        title: z.string(),
        ...fields,
      })
      .strict(),
  ]);
}

/**
 * The frontmatter fields the index entry carries, so lists and tiles read a
 * revision without parsing its body.
 */
export const markdownRevisionScalarsSchema = lazySchema(() =>
  markdownRevisionScalarsWith({ status: ticketStatusSchema }),
);
/**
 * The scalars of the epic and state lines that predate Cancelled, which require
 * an assignee.
 */
export const markdownRevisionScalarsSchemaPreCancelled = lazySchema(() =>
  markdownRevisionScalarsWith({
    assignee: z.string(),
    status: TicketStatusSchemaPreCancelled,
  }),
);
export type MarkdownRevisionScalars = z.infer<
  typeof markdownRevisionScalarsSchema
>;

/** Scalars as stored: those of a ticket or a story can still name an assignee. */
export const markdownRevisionScalarsAsStoredSchema = lazySchema(() =>
  markdownRevisionScalarsWith({
    assignee: z.string().optional(),
    status: ticketStatusSchema,
  }),
);

export function withoutStoredAssignee(
  scalars: z.infer<typeof markdownRevisionScalarsAsStoredSchema>,
): MarkdownRevisionScalars {
  return "status" in scalars
    ? { kind: scalars.kind, title: scalars.title, status: scalars.status }
    : scalars;
}

/** Only of scalars with a status: the strict schema refuses one on any other. */
function dropAssignee(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || !("assignee" in raw))
    return raw;
  const { assignee, ...rest } = raw;
  return typeof assignee === "string" && "status" in rest ? rest : raw;
}

/**
 * Reads scalars that were stored, less the assignee they can name. The JSON
 * Schema of a preprocess says optional, and a head must have its scalars.
 */
export const markdownRevisionScalarsFromStoredSchema = lazySchema(() =>
  z.nonoptional(z.preprocess(dropAssignee, markdownRevisionScalarsSchema)),
);

const jsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

export const markdownRevisionEnvelopeSchema = lazySchema(() =>
  z
    .object({
      format: z.literal(MARKDOWN_REVISION_FORMAT),
      /**
       * The artifact revision chain's discriminator (`artifact-revision.ts`):
       * a markdown chain decodes only a markdown envelope.
       */
      kind: z.literal("markdown" satisfies ArtifactRevisionKind),
      /**
       * ProseMirror JSON in the artifact document schema, anchor marks
       * included: the seed for an editor doc and the unit of a three-way
       * merge. A markdown-only object would drop the thread anchors.
       */
      document: jsonContentSchema.refine(
        (document) => document.type === "doc",
        "the document is a doc node",
      ),
      /** `document` rendered as the artifact's markdown body, byte for byte. */
      markdown: z.string(),
      scalars: markdownRevisionScalarsSchema,
      manifest: markdownRevisionManifestSchema,
    })
    .strict(),
);
export type MarkdownRevisionEnvelope = z.infer<
  typeof markdownRevisionEnvelopeSchema
>;

/** An envelope as its stored bytes hold it, which are checked before a name is dropped. */
const envelopeAsStoredSchema = lazySchema(() =>
  markdownRevisionEnvelopeSchema.extend({
    scalars: markdownRevisionScalarsAsStoredSchema,
  }),
);

function envelopeFromStored(
  stored: z.infer<typeof envelopeAsStoredSchema>,
): MarkdownRevisionEnvelope {
  return { ...stored, scalars: withoutStoredAssignee(stored.scalars) };
}

export class InvalidMarkdownRevisionError extends Error {
  constructor(reason: string) {
    super(`Invalid markdown revision: ${reason}`);
    this.name = "InvalidMarkdownRevisionError";
  }
}

/**
 * The envelope's canonical bytes: keys sorted at every depth, no whitespace,
 * UTF-8. The same envelope always encodes to the same bytes, which is what
 * makes its sha256 a stable revision id.
 *
 * Refuses an envelope the schema would not keep whole. The document schema
 * strips keys it does not know (an unknown node or mark field, an own
 * `__proto__` in attrs), so encoding the parse would hash a value other than
 * the caller's, and encoding the argument would store bytes a reader parses
 * to less. Either way the id would not name the envelope that was written.
 */
export function writeMarkdownRevision(
  envelope: MarkdownRevisionEnvelope,
  send: (bytes: Uint8Array) => void,
): void {
  if (!isJsonValue(envelope)) {
    throw new InvalidMarkdownRevisionError("not a JSON value");
  }
  const parsed = markdownRevisionEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) {
    throw new InvalidMarkdownRevisionError(parsed.error.message);
  }
  if (!isJsonValue(parsed.data) || !preserved(envelope, parsed.data))
    throw new InvalidMarkdownRevisionError(
      "the schema does not keep every field",
    );
  let size = 0;
  const out = utf8Writer((bytes) => {
    size += bytes.length;
    if (size > MAX_MARKDOWN_REVISION_BYTES)
      throw new MarkdownRevisionSizeError();
    send(bytes);
  });
  writeJson(parsed.data, out.write, null);
  out.flush();
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * The envelope's canonical bytes: keys sorted at every depth, no whitespace,
 * UTF-8. The same envelope always encodes to the same bytes, which is what
 * makes its sha256 a stable revision id.
 *
 * Refuses an envelope the schema would not keep whole. The document schema
 * strips keys it does not know (an unknown node or mark field, an own
 * `__proto__` in attrs), so encoding the parse would hash a value other than
 * the caller's, and encoding the argument would store bytes a reader parses
 * to less. Either way the id would not name the envelope that was written.
 */
export function encodeMarkdownRevision(
  envelope: MarkdownRevisionEnvelope,
): Uint8Array {
  if (!isJsonValue(envelope)) {
    throw new InvalidMarkdownRevisionError("not a JSON value");
  }
  const parsed = markdownRevisionEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) {
    throw new InvalidMarkdownRevisionError(parsed.error.message);
  }
  const canonical = canonicalJsonStringify(envelope);
  if (
    !isJsonValue(parsed.data) ||
    canonicalJsonStringify(parsed.data) !== canonical
  ) {
    throw new InvalidMarkdownRevisionError(
      "the schema does not keep every field",
    );
  }
  return encoder.encode(canonical);
}

/**
 * Parses stored bytes back into an envelope. Refuses bytes that are not the
 * canonical encoding of what they parse to: such bytes would hash to a
 * different id than the envelope they carry, so the id would not name it.
 */
function decodeInMemory(bytes: Uint8Array): MarkdownRevisionEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new InvalidMarkdownRevisionError("not UTF-8 JSON");
  }
  const parsed = envelopeAsStoredSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidMarkdownRevisionError(parsed.error.message);
  }
  if (!isJsonValue(parsed.data)) {
    throw new InvalidMarkdownRevisionError("not a JSON value");
  }
  const canonical = encoder.encode(canonicalJsonStringify(parsed.data));
  if (
    canonical.byteLength !== bytes.byteLength ||
    canonical.some((byte, index) => byte !== bytes[index])
  ) {
    throw new InvalidMarkdownRevisionError("not canonically encoded");
  }
  return envelopeFromStored(parsed.data);
}

export function decodeMarkdownRevision(
  bytes: Uint8Array,
): MarkdownRevisionEnvelope {
  if (bytes.byteLength <= 64 * 1024 * 1024) return decodeInMemory(bytes);
  if (bytes.byteLength > MAX_MARKDOWN_REVISION_BYTES)
    throw new MarkdownRevisionSizeError();
  const reader = jsonReader([bytes]);
  let raw: unknown;
  try {
    raw = reader.value();
    if (!reader.end())
      throw new InvalidMarkdownRevisionError("not canonically encoded");
  } catch (error) {
    if (
      error instanceof MarkdownRevisionSizeError ||
      error instanceof InvalidMarkdownRevisionError
    )
      throw error;
    if (error instanceof SyntaxError && error.message.includes("canonical"))
      throw new InvalidMarkdownRevisionError("not canonically encoded");
    throw new InvalidMarkdownRevisionError("not UTF-8 JSON");
  } finally {
    reader.close();
  }
  const parsed = envelopeAsStoredSchema.safeParse(raw);
  if (!parsed.success)
    throw new InvalidMarkdownRevisionError(parsed.error.message);
  if (!reader.ordered() || !preserved(raw, parsed.data))
    throw new InvalidMarkdownRevisionError("not canonically encoded");
  return envelopeFromStored(parsed.data);
}

/** The revision id: lowercase hex sha256 of the envelope's canonical bytes. */
export async function markdownRevisionHash(bytes: Uint8Array): Promise<string> {
  // Copied into an ArrayBuffer-backed buffer: WebCrypto takes a BufferSource,
  // which a Uint8Array over a possibly shared buffer is not.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", copy),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
