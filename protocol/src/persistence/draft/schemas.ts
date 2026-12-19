import { z } from "zod";
import {
  commonRecordRegistry,
  type JsonContent,
} from "@traycer/protocol/common/registry";
import { ContextType } from "@traycer/protocol/common/json-content-serializer";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import {
  chatRunSettingsStrictSchema,
  chatRunSettingsStrictSchemaPreUltracode,
  chatRunSettingsStrictSchemaPreCommandCode,
  type ChatRunSettings,
  type ChatRunSettingsPreUltracode,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  browserAnnotationRecordSchema,
  browserAnnotationRecordSchemaPreCanvas,
} from "@traycer/protocol/persistence/epic/messages";
import { sha256HexSchema } from "@traycer/protocol/persistence/chat-sync/version";
import { draftOpeningSchema } from "@traycer/protocol/persistence/draft/opening";
import {
  DRAFT_HEAD_DIALECT,
  draftHeadSchemaVersionSchema,
  draftHeadSchemaVersionSchemaV11,
  draftHeadSchemaVersionSchemaV12,
} from "@traycer/protocol/persistence/draft/version";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const jsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

/**
 * Target linkage is DATA inside the head, never the shard key. Personal
 * `drafts` scope holds every kind; epic/chat/block identity rides here so a
 * composer draft is not stored under its epic (collaborators would see
 * unsent text). Null means "this kind has no such target".
 */
export const draftTargetSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).nullable(),
    chatId: z.string().min(1).nullable(),
    blockId: z.string().min(1).nullable(),
  }),
);
export type DraftTarget = z.infer<typeof draftTargetSchema>;

export const draftSelectionSchema = lazySchema(() =>
  z.object({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
  }),
);
export type DraftSelection = z.infer<typeof draftSelectionSchema>;

export const draftComposerModeSchema = lazySchema(() =>
  z.enum(["chat", "terminal"]),
);
export type DraftComposerMode = z.infer<typeof draftComposerModeSchema>;

/**
 * Portable composer payload: ProseMirror JSON, caret, run settings, the
 * landing chat-vs-terminal switch, and tab-strip membership (`closed`).
 * Images are referenced by sha256 (`blobHashes`); bytes live in the
 * existing content-addressed blob store, never inline in this document.
 *
 * `closed` is landing-meaningful: a start-task draft put away from the
 * tab strip stays in the store (and on the host) until an explicit
 * delete. New-chat and chat-composer writers always send `false` — those
 * surfaces keep today's buffer lifecycle. Default `false` is the open
 * state so a 1.0 head written before this field still decodes as open
 * (the drafts minor is unreleased; this is an in-place dialect edit,
 * not a SQLite column / schema_version bump).
 *
 * Run settings are the STRICT tuple: every key required, explicit nulls.
 * There are no legacy draft rows to accommodate, so `.default(null)` would
 * only hide an omitting writer as a null-clobber.
 */
export const draftComposerPortableSchema = lazySchema(() =>
  z.object({
    content: jsonContentSchema,
    selection: draftSelectionSchema.nullable(),
    runSettings: chatRunSettingsStrictSchemaPreUltracode.nullable(),
    composerMode: draftComposerModeSchema,
    blobHashes: z.array(sha256HexSchema),
    closed: z.boolean().default(false),
  }),
);
export type DraftComposerPortable = z.infer<typeof draftComposerPortableSchema>;

/**
 * Wire-freeze copy of the composer payload as the 1.5.0 tags shipped it on the
 * `drafts.*` READ lines: `runSettings` pinned to the strict tuple those peers
 * decode (`chatRunSettingsStrictSchemaPreCommandCode`, harness ids through
 * Antigravity). Hand-copied, so a field added to the live payload cannot leak
 * onto a released line.
 *
 * A WIRE freeze only. The `draft/v1` head and every write path keep the live
 * payload above; nothing stored binds this.
 */
export const draftComposerPortableSchemaPreCommandCode = lazySchema(() =>
  z.object({
    content: jsonContentSchema,
    selection: draftSelectionSchema.nullable(),
    runSettings: chatRunSettingsStrictSchemaPreCommandCode.nullable(),
    composerMode: draftComposerModeSchema,
    blobHashes: z.array(sha256HexSchema),
    closed: z.boolean().default(false),
  }),
);
export type DraftComposerPortablePreCommandCode = z.infer<
  typeof draftComposerPortableSchemaPreCommandCode
>;

/**
 * The same payload where a WRITER supplies it. The default above is a
 * reader-side courtesy to a 1.0 head written before the field existed; on
 * the write path it would silently turn an omitting client into a claim
 * that the draft is open, and because the host applies an upsert as a
 * whole-document LWW that write replaces a retained `closed: true` row.
 * Every write branch names the state explicitly.
 */
export const draftComposerPortableWriteSchema = lazySchema(() =>
  draftComposerPortableSchema.extend({
    closed: z.boolean(),
  }),
);
export type DraftComposerPortableWrite = z.infer<
  typeof draftComposerPortableWriteSchema
>;

function isHostPathMention(node: JsonContent): boolean {
  switch (node.attrs?.contextType) {
    case ContextType.File:
    case ContextType.Folder:
    case ContextType.Worktree:
    case ContextType.Spec:
    case ContextType.Ticket:
    case ContextType.Story:
    case ContextType.Review:
    case ContextType.Html:
    case ContextType.Canvas:
    case ContextType.FileArtifact:
      return true;
    case ContextType.Epic:
      return Boolean(node.attrs?.relPath);
    default:
      return false;
  }
}

const draftEnvironmentProfileBindingSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("environment-profile"),
    environmentProfileId: z.uuid(),
  }),
);
export type DraftEnvironmentProfileBinding = z.infer<
  typeof draftEnvironmentProfileBindingSchema
>;

const draftRunSettingsSchemaV11 = lazySchema(() =>
  z.strictObject({
    ...chatRunSettingsStrictSchema.shape,
    profileId: z.null(),
    profileBinding: draftEnvironmentProfileBindingSchema.optional(),
  }),
);
export type DraftRunSettingsV11 = z.infer<typeof draftRunSettingsSchemaV11>;

type DraftRunSettingsSource = ChatRunSettingsPreUltracode &
  Partial<Pick<ChatRunSettings, "ultracode" | "profileBinding">>;

export type DraftRunSettingsProjection =
  | { readonly status: "ready"; readonly settings: DraftRunSettingsV11 | null }
  | { readonly status: "unshareable-profile" };

/**
 * `confirmedBinding` comes from the authorized environment's current profile
 * list for this selection. A local profile or spend identity cannot substitute.
 * `held` belongs to the same draft.
 */
export function projectDraftRunSettingsV11(
  source: DraftRunSettingsSource | null,
  held: Pick<ChatRunSettings, "harnessId" | "ultracode"> | null,
  confirmedBinding: DraftEnvironmentProfileBinding | null,
): DraftRunSettingsProjection {
  if (source === null) return { status: "ready", settings: null };
  if (
    confirmedBinding === null &&
    (source.profileId !== null || source.profileBinding !== undefined)
  ) {
    return { status: "unshareable-profile" };
  }
  return {
    status: "ready",
    settings: {
      harnessId: source.harnessId,
      model: source.model,
      permissionMode: source.permissionMode,
      reasoningEffort: source.reasoningEffort,
      serviceTier: source.serviceTier,
      agentMode: source.agentMode,
      profileId: null,
      ...(confirmedBinding === null
        ? {}
        : { profileBinding: confirmedBinding }),
      ultracode:
        source.ultracode ??
        (source.harnessId === "claude" &&
          held?.harnessId === "claude" &&
          held.ultracode),
    },
  };
}

/** Only hash-addressed image nodes can carry attachment bytes in a whole draft. */
export const draftComposerPortableSchemaV11 = lazySchema(() =>
  z
    .strictObject({
      ...draftComposerPortableWriteSchema.shape,
      runSettings: draftRunSettingsSchemaV11.nullable(),
      annotations: z.array(browserAnnotationRecordSchema),
    })
    .superRefine((portable, ctx) => {
      const referenced = new Set<string>();
      const pending: JsonContent[] = [portable.content];
      for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        for (const child of node.content ?? []) pending.push(child);
        if (
          node.type === "fileAttachment" ||
          (node.type === "mention" &&
            node.attrs?.contextType === ContextType.Attachment)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message: "File attachments cannot be published in cloud drafts.",
          });
          return;
        }
        if (
          (node.type === "mention" && isHostPathMention(node)) ||
          (node.type === "slashCommand" && Boolean(node.attrs?.path))
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message:
              "References to files on a computer cannot be published in cloud drafts.",
          });
          return;
        }
        if (node.type !== "imageAttachment") continue;
        const hash = sha256HexSchema.safeParse(node.attrs?.hash);
        if (!hash.success || node.attrs?.b64content != null) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message:
              "Image attachments must contain a SHA-256 hash and no inline bytes.",
          });
          return;
        }
        referenced.add(hash.data);
      }
      for (const annotation of portable.annotations) {
        if (annotation.imageHash !== null) referenced.add(annotation.imageHash);
      }
      const declared = new Set(portable.blobHashes);
      if (
        declared.size !== portable.blobHashes.length ||
        declared.size !== referenced.size ||
        [...referenced].some((hash) => !declared.has(hash))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["blobHashes"],
          message:
            "List each document image and annotation crop hash exactly once.",
        });
      }
    }),
);
export type DraftComposerPortableV11 = z.infer<
  typeof draftComposerPortableSchemaV11
>;

/**
 * One interview answer as the draft carries it across devices.
 *
 * `selected` is the LABEL snapshot and is not enough on its own: labels
 * repeat, so a round-trip that keeps only labels turns an exact selection
 * into a legacy label-only row whose later settlement must be neutral
 * (`StoredInterviewDraftAnswer` documents that degradation). `questionIdentity`
 * and `selectedOptionIndices` carry the interaction-time evidence instead.
 *
 * Both are OPTIONAL because the label-only row is a REAL shape - an answer
 * drafted before indices existed - and requiring them here would force a
 * writer to manufacture evidence its row never held. The drafts minor is
 * unreleased and still pinned at {1,0}, so this is an in-place dialect edit,
 * not a new minor.
 */
export const draftInterviewAnswerSchema = lazySchema(() =>
  z.object({
    questionIdentity: z.string().min(1).optional(),
    selected: z.array(z.string()),
    selectedOptionIndices: z.array(z.number().int().nonnegative()).optional(),
    otherText: z.string(),
    otherSelected: z.boolean(),
  }),
);
export type DraftInterviewAnswer = z.infer<typeof draftInterviewAnswerSchema>;

export const draftInterviewPortableSchema = lazySchema(() =>
  z.object({
    pageIndex: z.number().int().nonnegative(),
    answers: z.array(draftInterviewAnswerSchema),
  }),
);
export type DraftInterviewPortable = z.infer<
  typeof draftInterviewPortableSchema
>;

/**
 * Stash entries are immutable by construction (save / restore-consume /
 * delete). `createdAt` is the capture time; `blobHashes` are the same
 * sha256 identity the local stash repository already uses.
 */
export const draftStashPortableSchema = lazySchema(() =>
  z.object({
    content: jsonContentSchema,
    blobHashes: z.array(sha256HexSchema),
    createdAt: z.number().int().nonnegative(),
    /**
     * Browser-annotation sidecar records captured with the prompt.
     *
     * A crop's provenance - the page, the comment, the elements it marked -
     * lives beside the content, not in it: the image node carries only a hash.
     * Stashing the prompt without these keeps the picture and loses everything
     * that made it evidence, so they travel with the entry. Their `imageHash`
     * is always one of `blobHashes`, including for a crop the content itself no
     * longer references.
     *
     * `.default([])` so entries written before this field parse cleanly, same as
     * `droppedElementCount` inside the record.
     */
    // draft-head 1.0 stays browser-only; canvas cards are not mirrored.
    annotations: z.array(browserAnnotationRecordSchemaPreCanvas).default([]),
  }),
);
export type DraftStashPortable = z.infer<typeof draftStashPortableSchema>;

/**
 * One folder in a host-tagged workspace snapshot. `hostId` is the host
 * that prepared the path; a claim by a different host drops/re-resolves
 * the snapshot rather than trusting foreign paths. Null only for a
 * legacy row that predates host stamping.
 */
export const draftWorkspaceFolderInfoSchema = lazySchema(() =>
  z.object({
    path: z.string().min(1),
    name: z.string().min(1),
    repoIdentifier: z
      .object({
        owner: z.string().min(1),
        repo: z.string().min(1),
      })
      .nullable(),
    hostId: z.string().min(1).nullable(),
  }),
);
export type DraftWorkspaceFolderInfo = z.infer<
  typeof draftWorkspaceFolderInfoSchema
>;

export const draftWorkspaceSnapshotSchema = lazySchema(() =>
  z.object({
    folders: z.array(z.string().min(1)),
    folderInfoByPath: z.record(z.string(), draftWorkspaceFolderInfoSchema),
    primaryPath: z.string().min(1).nullable(),
  }),
);
export type DraftWorkspaceSnapshot = z.infer<
  typeof draftWorkspaceSnapshotSchema
>;

/**
 * Host-local state. Meaningful on the owning host only. `workspace` is
 * the host-tagged snapshot (decision log #11); a foreign claim must not
 * project it as universal.
 *
 * `handsBackPoolEdits` is stamped by an owning host that takes back an edit
 * saved through the pool while it was offline. The server accepts a pool edit
 * of an ordinary draft only when the row's current head carries it, so a host
 * that would republish its older text over the edit never gets one. Absent on
 * every head such a host did not publish; parsers that predate it strip it.
 */
export const draftHostLocalSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    workspace: draftWorkspaceSnapshotSchema.nullable(),
    handsBackPoolEdits: z.literal(true).optional(),
  }),
);
export type DraftHostLocal = z.infer<typeof draftHostLocalSchema>;

/**
 * Dialect `kind` answers "which head codec is this", not "which screen
 * opened it". The five UI surfaces collapse to these three: landing /
 * new-chat / chat-composer are all `draft` and keep their screen identity
 * in `surfaceKind`.
 */
export const draftDialectKindSchema = lazySchema(() =>
  z.enum(["draft", "stash-entry", "interview"]),
);
export type DraftDialectKind = z.infer<typeof draftDialectKindSchema>;

export const draftSurfaceKindSchema = lazySchema(() =>
  z.enum(["landing", "new-chat", "chat-composer"]),
);
export type DraftSurfaceKind = z.infer<typeof draftSurfaceKindSchema>;

export const draftOperationIdSchema = lazySchema(() => z.string().min(1));

const draftHeadCommonFields = {
  dialect: lazySchema(() => z.literal(DRAFT_HEAD_DIALECT)),
  lastTouchedAt: lazySchema(() => z.number().int().nonnegative()),
  target: draftTargetSchema,
  hostLocal: draftHostLocalSchema,
} as const;

export const draftComposerHeadSchemaV10 = lazySchema(() =>
  z.object({
    ...draftHeadCommonFields,
    schemaVersion: draftHeadSchemaVersionSchema,
    kind: z.literal("draft"),
    surfaceKind: draftSurfaceKindSchema,
    portable: draftComposerPortableSchema,
  }),
);

/**
 * Writer-side payload: pinned `schemaVersion`, no `parts` key (that key is
 * reserved for the tenant envelope the document codec derives).
 */
export const draftHeadSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    draftComposerHeadSchemaV10,
    z.object({
      ...draftHeadCommonFields,
      schemaVersion: draftHeadSchemaVersionSchema,
      kind: z.literal("interview"),
      portable: draftInterviewPortableSchema,
    }),
    z.object({
      ...draftHeadCommonFields,
      schemaVersion: draftHeadSchemaVersionSchema,
      kind: z.literal("stash-entry"),
      portable: draftStashPortableSchema,
    }),
  ]),
);
export type DraftHeadRecord = z.infer<typeof draftHeadSchema>;

/**
 * Reader-side payload: identical to the writer. A newer minor is refused
 * at parse (`schema-rejected`), never lossily stripped.
 */
export const draftHeadReaderSchema = draftHeadSchema;
export type DraftHeadReaderRecord = DraftHeadRecord;

/** Only composer heads opt in to 1.1. Stash and interview keep their 1.0 codec. */
export const draftComposerHeadSchemaV11 = lazySchema(() =>
  z.strictObject({
    ...draftHeadCommonFields,
    schemaVersion: draftHeadSchemaVersionSchemaV11,
    kind: z.literal("draft"),
    surfaceKind: draftSurfaceKindSchema,
    portable: draftComposerPortableSchemaV11,
  }),
);
export type DraftComposerHeadV11 = z.infer<typeof draftComposerHeadSchemaV11>;

const draftAddressedChatTargetSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.null(),
  }),
);
/**
 * Ordinary computer-owned composer head at `{1, 2}`. Carries the 1.0
 * portable (file attachments included) plus a required `opening` for an
 * addressed `chat-composer` target. The pool-owned 1.1 codec stays separate.
 * `handsBackPoolEdits` is required: a pool edit of this row is only accepted
 * when the stored head hands edits back, and a 1.2 head is always published
 * that way.
 */
export const draftComposerHeadSchemaV12 = lazySchema(() =>
  z.strictObject({
    dialect: z.literal(DRAFT_HEAD_DIALECT),
    schemaVersion: draftHeadSchemaVersionSchemaV12,
    kind: z.literal("draft"),
    surfaceKind: z.literal("chat-composer"),
    lastTouchedAt: z.number().int().nonnegative(),
    target: draftAddressedChatTargetSchema,
    portable: draftComposerPortableSchema,
    hostLocal: z.strictObject({
      hostId: z.string().min(1),
      workspace: draftWorkspaceSnapshotSchema.nullable(),
      handsBackPoolEdits: z.literal(true),
    }),
    opening: draftOpeningSchema,
  }),
);
export type DraftComposerHeadV12 = z.infer<typeof draftComposerHeadSchemaV12>;
