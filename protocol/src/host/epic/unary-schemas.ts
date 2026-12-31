import { taskKindFactsSchema } from "./task-kind";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";
import {
  chatRunSettingsSchema,
  chatRunSettingsSchemaPreProfileBinding,
  chatRunSettingsStrictSchema,
} from "@traycer/protocol/persistence/epic/foundation";
import { browserAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/messages";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";
/**
 * Host ↔ client wire shapes for the `epic.*` RPC surface.
 *
 * Scope: this module hosts all schemas used by the host's `epic.*` RPC
 * methods - read operations (`epic.listTasks`, `epic.create`,
 * `epic.listCollaborators`) and the full mutation surface (artifact
 * create/delete/status/rename, chat create/rename/delete, epic title update,
 * collaborator grant/update-roles/revoke). Other CloudData schemas still live
 * in `packages/common/src/clients/cloud-data-client/schemas.ts` where the
 * CloudDataClient HTTP surface consumes them; that file re-exports the
 * symbols defined here so the versioned RPC registry and the legacy HTTP
 * types resolve to the **same** zod instances (a hard invariant enforced by
 * the instance-identity tests under `protocol/host/__tests__`).
 *
 * Allowed dependencies: `zod` and other protocol modules only - this file
 * must stay browser-safe.
 */
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { artifactMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
import {
  commonRecordRegistry,
  EpicArtifactKindSchemaPreHtml,
  TicketStatusSchemaPreCancelled,
} from "@traycer/protocol/common/registry";
import { accountContextSchema } from "@traycer/protocol/common/schemas";
import type { GrantedPermissionRole } from "@traycer/protocol/common/permission-role";
import { opencodeLineSchema } from "@traycer/protocol/common/opencode-line";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import {
  worktreeBindingWorkspaceModeSchema,
  worktreeIntentSchema,
} from "@traycer/protocol/host/worktree-schemas";
import {
  SEARCH_TEXT_PREVIEW_MAX_BYTES,
  searchTextPreviewRangeSchema,
} from "@traycer/protocol/host/search-text-preview-schema";
import {
  chatRunSettingsSchemaPreUltracode,
  userMessageSenderSchema,
} from "@traycer/protocol/persistence/epic/schemas";
import { z } from "zod";
import {
  imageSha256HexSchema,
  supportedImageMediaTypeSchema,
} from "@traycer/protocol/persistence/epic/images";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { organizationVersionSchema } from "@traycer/protocol/host/organization/version-schema";

const latestEpicArtifactKindSchema = getRecordSchema(
  commonRecordRegistry,
  "epic-artifact-kind",
  "latest",
);
// The unused artifact-light schemas below remain on the released four-kind leaf.

export const LatestJsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);
export const LatestPermissionRoleSchema = getRecordSchema(
  commonRecordRegistry,
  "permission-role",
  "latest",
);

// ─── Enums ────────────────────────────────────────────────────────────────────

/**
 * A role as it arrives: every value {@link LatestPermissionRoleSchema}
 * decodes, `viewer` among them. Only a decoder reads this type.
 * Turn it into access with `grantedRole` (`protocol/common/permission-role`),
 * which is the one place a role becomes access: `viewer` as `editor`.
 */
export type WirePermissionRole = z.infer<typeof LatestPermissionRoleSchema>;

/**
 * A role somebody HOLDS: owner or editor.
 *
 * Deliberately narrower than what the wire decodes, so a payload's role
 * cannot reach a gate, a label or a grant without passing `grantedRole`
 * first - the compiler shows every such crossing.
 */
export type PermissionRole = GrantedPermissionRole;

export const accessTypeSchema = lazySchema(() =>
  z.enum(["direct", "link", "organization"]),
);
export type AccessType = z.infer<typeof accessTypeSchema>;

export const taskTypeSchema = lazySchema(() => z.enum(["epic", "phase"]));
export type TaskType = z.infer<typeof taskTypeSchema>;

export const taskRepoMatchModeSchema = lazySchema(() => z.enum(["any", "all"]));
export type TaskRepoMatchMode = z.infer<typeof taskRepoMatchModeSchema>;

export const taskOwnershipScopeSchema = lazySchema(() =>
  z.enum(["mine", "shared"]),
);
export type TaskOwnershipScope = z.infer<typeof taskOwnershipScopeSchema>;

export const listTasksSortSchemaV11 = lazySchema(() =>
  z.enum(["recent", "oldest", "title-asc", "title-desc", "relevance"]),
);
export const listTasksSortSchemaPre110 = lazySchema(() =>
  z.enum([...listTasksSortSchemaV11.options, "last-viewed"]),
);
/**
 * `created-desc` (`epic.listTasks@1.10`) orders by when the task was created,
 * newest first. `oldest` is unrelated despite the name: it is least recently
 * UPDATED, the reverse of the task-edit half of `recent`.
 */
export const listTasksSortSchema = lazySchema(() =>
  z.enum([...listTasksSortSchemaPre110.options, "created-desc"]),
);
export type ListTasksSort = z.infer<typeof listTasksSortSchema>;

// ─── Common shapes ────────────────────────────────────────────────────────────

export const tiptapCollabTokenSchema = lazySchema(() =>
  z.object({
    token: z.string(),
    expiresAtMs: z.number(),
  }),
);
export type TiptapCollabToken = z.infer<typeof tiptapCollabTokenSchema>;

export const tiptapRoomInfoSchema = lazySchema(() =>
  z.object({
    roomId: z.string(),
    webSocketUrl: z.string(),
    token: tiptapCollabTokenSchema.nullable(),
  }),
);
export type TiptapRoomInfo = z.infer<typeof tiptapRoomInfoSchema>;

export const taskRefSchema = lazySchema(() =>
  z.object({
    taskId: z.string(),
    taskType: taskTypeSchema,
  }),
);
export type TaskRef = z.infer<typeof taskRefSchema>;

export const permissionDtoSchema = lazySchema(() =>
  z.object({
    role: LatestPermissionRoleSchema,
    accessType: accessTypeSchema,
    userId: z.string().optional(),
    organizationId: z.string().optional(),
    grantedBy: z.string(),
    grantedAt: z.number(),
  }),
);
export type PermissionDto = z.infer<typeof permissionDtoSchema>;

export const taskRepoIdentifierSchema = lazySchema(() =>
  z.object({
    owner: z.string(),
    repo: z.string(),
  }),
);
export type TaskRepoIdentifier = z.infer<typeof taskRepoIdentifierSchema>;

/** Canonical `owner/repo` string form. The wire shape is structured; this is for keys, labels, and IDs. */
export function formatRepoIdentifier(repo: TaskRepoIdentifier): string {
  return `${repo.owner}/${repo.repo}`;
}

export const taskWorkspaceIdentifierSchema = lazySchema(() =>
  z.object({
    hostId: z.string(),
    workspacePath: z.string(),
  }),
);
export type TaskWorkspaceIdentifier = z.infer<
  typeof taskWorkspaceIdentifierSchema
>;

export const createEpicWorkspaceIdentifierSchema = lazySchema(() =>
  z.object({
    workspacePath: z.string(),
  }),
);
export type CreateEpicWorkspaceIdentifier = z.infer<
  typeof createEpicWorkspaceIdentifierSchema
>;

export const taskRepoAssociationSchema = lazySchema(() =>
  z.object({
    task: taskRefSchema.nullable(),
    repoIdentifier: taskRepoIdentifierSchema.nullable(),
    createdAt: z.number(),
    createdBy: z.string(),
  }),
);
export type TaskRepoAssociation = z.infer<typeof taskRepoAssociationSchema>;

export const userTaskWorkspaceSchema = lazySchema(() =>
  z.object({
    task: taskRefSchema.nullable(),
    hostId: z.string(),
    workspacePath: z.string(),
    createdAt: z.number(),
  }),
);
export type UserTaskWorkspace = z.infer<typeof userTaskWorkspaceSchema>;

export interface TaskAssociations {
  repos: TaskRepoAssociation[];
  workspaces: UserTaskWorkspace[];
}

// The pre-@1.3 filter shape, shared by every minor from @1.0 through @1.2 -
// they must all resolve to the SAME schema instance, or the registry's
// compatibility validator reads the newer field as one an older minor
// "drops". `hostId` here is the WORKSPACE-association
// host (it pairs with `workspacePath`), NOT the chat-host filter added in
// @1.3 - the two dimensions answer different questions and must stay distinct.
export const taskFiltersSchemaPre13 = lazySchema(() =>
  z.object({
    query: z.string().optional(),
    taskType: taskTypeSchema.optional(),
    repoIdentifier: z.string().optional(),
    repoIdentifiers: z.array(taskRepoIdentifierSchema).optional(),
    repoMatchMode: taskRepoMatchModeSchema.optional(),
    workspaceIdentifiers: z.array(taskWorkspaceIdentifierSchema).optional(),
    workspaceMatchMode: taskRepoMatchModeSchema.optional(),
    ownershipScopes: z.array(taskOwnershipScopeSchema).optional(),
    workspacePath: z.string().optional(),
    hostId: z.string().optional(),
    organizationId: z.string().optional(),
  }),
);
export type TaskFiltersPre13 = z.infer<typeof taskFiltersSchemaPre13>;

/**
 * `chatHostIds` filters tasks by the hosts that own CHATS in them
 * (`chats.owner_host_id`), which is what "this task is on that machine" means
 * to a person: agents live on a host, and a task acquires a host when a chat
 * is created there. Deliberately not the workspace association above - a
 * workspace is bound at create and never follows the work.
 *
 * Scoped to the caller's OWN live chats. A collaborator's host is a machine
 * the caller cannot name - their host directory has never seen it - and
 * surfacing which machine a teammate works on is an association nothing else
 * in the product exposes. It also sidesteps duplicate chat ids, which the
 * real readers resolve by an owner-precedence tiebreak that an aggregate
 * cannot reproduce.
 */
export const taskFiltersSchema = lazySchema(() =>
  taskFiltersSchemaPre13.extend({
    chatHostIds: z.array(z.string()).optional(),
    chatHostMatchMode: taskRepoMatchModeSchema.optional(),
  }),
);
export type TaskFilters = z.infer<typeof taskFiltersSchema>;

// ─── Epic / phase light (with permission) ─────────────────────────────────────

// Only the task picker reads new-kind counts, through listTasks 1.8. Other
// released methods keep this copy (and the delta below); a method gains the
// counts when a consumer on that method reads them.
export const epicLightSchemaPreHtml = lazySchema(() =>
  z.object({
    id: z.string(),
    title: z.string(),
    initialUserPrompt: z.string(),
    ticketCount: z.number(),
    specCount: z.number(),
    storyCount: z.number(),
    reviewCount: z.number(),
    status: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
    createdBy: z.string(),
    version: z.string(),
  }),
);
/** Optional counts for HTML, canvas and file artifacts on the new line. */
export const epicLightSchema = lazySchema(() =>
  epicLightSchemaPreHtml.extend({
    htmlCount: z.number().optional(),
    canvasCount: z.number().optional(),
    fileCount: z.number().optional(),
  }),
);
export type EpicLight = z.infer<typeof epicLightSchema>;

export const epicLightWithPermissionSchemaPreHtml = lazySchema(() =>
  z.object({
    light: epicLightSchemaPreHtml.nullable(),
    permission: permissionDtoSchema.nullable(),
    repos: z.array(taskRepoAssociationSchema),
    workspaces: z.array(userTaskWorkspaceSchema),
    roomInfo: tiptapRoomInfoSchema.nullable(),
  }),
);
/** Optional counts for HTML, canvas and file artifacts on the new line. */
export const epicLightWithPermissionSchema = lazySchema(() =>
  epicLightWithPermissionSchemaPreHtml.extend({
    light: epicLightSchema.nullable(),
  }),
);
export type EpicLightWithPermission = z.infer<
  typeof epicLightWithPermissionSchema
>;

export const phaseLightSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    title: z.string(),
    userQuery: z.string(),
    phaseLength: z.number(),
    status: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
    createdBy: z.string(),
    version: z.string(),
  }),
);
export type PhaseLight = z.infer<typeof phaseLightSchema>;

export const phaseLightWithPermissionSchema = lazySchema(() =>
  z.object({
    light: phaseLightSchema.nullable(),
    permission: permissionDtoSchema.nullable(),
    repos: z.array(taskRepoAssociationSchema),
    workspaces: z.array(userTaskWorkspaceSchema),
    roomInfo: tiptapRoomInfoSchema.nullable(),
  }),
);
export type PhaseLightWithPermission = z.infer<
  typeof phaseLightWithPermissionSchema
>;

// ─── Epic light delta / update (epic.updateTitle@1.0 and epic.update@1.0) ────
// Defined here so hostRpcRegistry["epic.updateTitle"] and
// cloudDataRpcRegistry["epic.update"] resolve to the same zod instances
// (enforced by epic-update-title-instance-identity.test.ts).

export const epicLightDeltaSchemaPreHtml = lazySchema(() =>
  z.object({
    id: z.string(),
    title: z.string().optional(),
    ticketCount: z.number().optional(),
    specCount: z.number().optional(),
    storyCount: z.number().optional(),
    reviewCount: z.number().optional(),
    status: z.string().optional(),
    updatedAt: z.number(),
    initialUserPrompt: z.string().optional(),
  }),
);
/** Optional counts for HTML, canvas and file artifacts on the new line. */
export const epicLightDeltaSchema = lazySchema(() =>
  epicLightDeltaSchemaPreHtml.extend({
    htmlCount: z.number().optional(),
    canvasCount: z.number().optional(),
    fileCount: z.number().optional(),
  }),
);
export type EpicLightDelta = z.infer<typeof epicLightDeltaSchema>;

export const updateEpicRequestSchema = lazySchema(() =>
  z.object({ epicDelta: epicLightDeltaSchemaPreHtml.nullable() }),
);
export type UpdateEpicRequest = z.infer<typeof updateEpicRequestSchema>;

export const updateEpicResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type UpdateEpicResponse = z.infer<typeof updateEpicResponseSchema>;

// ─── Title generation (server-backed, no credit consumption) ────────────────

export const generateTitleTargetSchema = lazySchema(() =>
  z.enum(["epic", "chat", "tuiAgent"]),
);
export type GenerateTitleTarget = z.infer<typeof generateTitleTargetSchema>;
export const GENERATE_TITLE_SOURCE_TEXT_MAX_CHARS = 4_000;

export const generateTitleRequestSchema = lazySchema(() =>
  z.discriminatedUnion("target", [
    z.object({
      target: z.literal("epic"),
      sourceText: z.string().max(GENERATE_TITLE_SOURCE_TEXT_MAX_CHARS),
    }),
    z.object({
      target: z.literal("chat"),
      sourceText: z.string().max(GENERATE_TITLE_SOURCE_TEXT_MAX_CHARS),
    }),
    z.object({
      target: z.literal("tuiAgent"),
      sourceText: z.string().max(GENERATE_TITLE_SOURCE_TEXT_MAX_CHARS),
    }),
  ]),
);
export type GenerateTitleRequest = z.infer<typeof generateTitleRequestSchema>;

export const generateTitleResponseSchema = lazySchema(() =>
  z.object({
    title: z.string(),
  }),
);
export type GenerateTitleResponse = z.infer<typeof generateTitleResponseSchema>;

// ─── Epic delete (HTTP wire shape) ───────────────────────────────────────────
// Used by the legacy `cloudDataRpcRegistry["epic.delete"]` HTTP contract and
// the Fastify `DELETE /api/epics/:id` route. The host RPC layer routes
// single-row deletions through `epic.batchDelete` instead.

export const deleteEpicRequestSchema = lazySchema(() =>
  z.object({ id: z.string() }),
);
export type DeleteEpicRequest = z.infer<typeof deleteEpicRequestSchema>;

export const deleteEpicResponseSchema = lazySchema(() =>
  z.object({ success: z.boolean() }),
);
export type DeleteEpicResponse = z.infer<typeof deleteEpicResponseSchema>;

/**
 * Durable home for an epic as known by the host local-room registry.
 * Optional wherever it appears, so released clients and older hosts ignore
 * absence - and absence is always "this host cannot say", never a default.
 *
 * - `local`: unpromoted / mid-promotion; synthesized from the home registry
 * - `cloud`: the epic's durable copy is the account's
 *
 * Support-facing fact: unpromoted (`home: "local"`) epics exist only on this
 * device's host. Cloud tooling (platform UI, support reports, server
 * listTasks) cannot see them until promotion flips home to cloud.
 *
 * Declared HERE, well above its first use, because three surfaces now carry
 * it and the earliest (`epic.batchDelete@1.1`'s row) is declared above where
 * this used to sit - a const referenced before its initializer is a
 * module-load throw, not a type error. One vocabulary for one fact: do not
 * spell a second `z.enum(["local","cloud"])` anywhere in this file.
 */
export const epicListHomeSchema = lazySchema(() => z.enum(["local", "cloud"]));
export type EpicListHome = z.infer<typeof epicListHomeSchema>;

// ─── Batch delete (epic.batchDelete@1.0 wire shape) ──────────────────────────
// Defined here so hostRpcRegistry["epic.batchDelete"] and
// cloudDataClient.batchDelete resolve to the same zod instances.

export const batchDeleteRequestSchema = lazySchema(() =>
  z.object({
    ids: z.array(z.string()),
  }),
);
export type BatchDeleteRequest = z.infer<typeof batchDeleteRequestSchema>;

// `epic.batchDelete@1.0` row - FROZEN. Its own literal object; the live row
// below extends it.
export const batchDeleteItemResultSchemaPre11 = lazySchema(() =>
  z.object({
    taskId: z.string(),
    success: z.boolean(),
    errorMessage: z.string().optional(),
  }),
);
export type BatchDeleteItemResultPre11 = z.infer<
  typeof batchDeleteItemResultSchemaPre11
>;

/**
 * Latest row: `@1.1` states the durability `home` each deletion landed in.
 *
 * A delete's TOMBSTONE has to be scoped to whatever the deletion was scoped
 * to, and only the host knows which that was. A cloud-homed epic is deleted
 * from the account, so every host scope must stop showing it; a local-homed
 * one exists on one machine, and tombstoning it account-wide would hide a row
 * that is still there for a sibling host to serve. A `@1.0` response says only
 * `success`, so the client had no choice but to tombstone in the scope that
 * ISSUED the delete - correct for local, too narrow for cloud, and the
 * cloud-homed epic reappears on every other host until its own cache turns
 * over.
 *
 * Optional, per row rather than per response: a batch can mix homes, and the
 * whole point is to tell them apart. Absence keeps the released reading -
 * "this host cannot say" - and must not be read as `"cloud"`, because the
 * account-wide tombstone is the DESTRUCTIVE direction and an old host is
 * exactly the peer with no evidence to license it.
 */
export const batchDeleteItemResultSchema = lazySchema(() =>
  batchDeleteItemResultSchemaPre11.extend({
    home: epicListHomeSchema.optional(),
  }),
);
export type BatchDeleteItemResult = z.infer<typeof batchDeleteItemResultSchema>;

// `epic.batchDelete@1.0` response - FROZEN over the frozen row above.
export const batchDeleteResponseSchemaPre11 = lazySchema(() =>
  z.object({
    results: z.array(batchDeleteItemResultSchemaPre11),
  }),
);
export type BatchDeleteResponsePre11 = z.infer<
  typeof batchDeleteResponseSchemaPre11
>;

export const batchDeleteResponseSchema = lazySchema(() =>
  z.object({
    results: z.array(batchDeleteItemResultSchema),
  }),
);
export type BatchDeleteResponse = z.infer<typeof batchDeleteResponseSchema>;

// ─── Epic create (epic.create@1.0 wire shape) ────────────────────────────────

/**
 * The first message carried on a create (`epic.create`'s folded chat or
 * `epic.createChat`) so the host can schedule the provider turn immediately
 * (turn-overlap). Reuses the exact send-frame value schemas;
 * `messageId`/`clientActionId` are shared with any fallback `send` frame so the
 * host's idempotency gate dedupes.
 */
export const createChatInitialMessageSchema = lazySchema(() =>
  z.object({
    messageId: z.string(),
    clientActionId: z.string(),
    content: getRecordSchema(commonRecordRegistry, "json-content", "latest"),
    sender: userMessageSenderSchema,
    settings: chatRunSettingsSchemaPreUltracode,
    // Billing/account context the initial turn runs under. Global app-wide
    // selection (not per-chat), stamped at create time.
    accountContext: accountContextSchema,
  }),
);
export type CreateChatInitialMessage = z.infer<
  typeof createChatInitialMessageSchema
>;

/**
 * The first chat folded into `epic.create`. The host seeds this chat into the
 * same in-memory Y.Doc it seeds the epic into, so the create is atomic and a
 * racing `chat.subscribe` never opens the epic before the chat exists. Carries
 * everything `epic.createChat` would (minus `epicId`, which is `epic.id`).
 */
export const createEpicChatSeedSchema = lazySchema(() =>
  z.object({
    chatId: z.string(),
    parentId: z.string().nullable(),
    hostId: z.string(),
    title: z.string(),
    workspaceMode: worktreeBindingWorkspaceModeSchema.optional(),
    worktreeIntent: worktreeIntentSchema.nullable(),
    initialMessage: createChatInitialMessageSchema.nullable(),
  }),
);
export type CreateEpicChatSeed = z.infer<typeof createEpicChatSeedSchema>;

export const createEpicRequestSchema = lazySchema(() =>
  z.object({
    epic: epicLightSchemaPreHtml,
    repoIdentifiers: z.array(taskRepoIdentifierSchema),
    workspaces: z.array(createEpicWorkspaceIdentifierSchema),
    // The first chat, folded into the epic create so it is seeded into the same
    // in-memory Y.Doc atomically and the provider turn can be scheduled without an
    // extra create-chat round trip. Absent / `null` for epic-only creates
    // (terminal agents, migrations) and for cloud REST callers that share this
    // request type (the cloud record is created from epic/repos/workspaces; the
    // chat reaches the cloud via Yjs room sync).
    chat: createEpicChatSeedSchema.nullable().optional(),
  }),
);
export type CreateEpicRequest = z.infer<typeof createEpicRequestSchema>;

/**
 * The RELEASED `epic.create@1.0` response. Frozen as its own literal object -
 * not an alias over the live schema, which would make the freeze move every
 * time the live line grows.
 */
export const createEpicResponseSchemaPre11 = lazySchema(() =>
  z.object({
    roomInfo: tiptapRoomInfoSchema.nullable(),
    // Full list-shape `TaskLight` for the freshly-created epic so the GUI can
    // ingest it into the cloud-tasks history cache without round-tripping
    // through `epic.listTasks`. `null` when the cloud-side create step did not
    // synthesize a list row (e.g. legacy/migration paths that pre-date this
    // field - clients fall back to a manual refresh in that case).
    task: z
      .lazy(() => taskLightSchemaPreHtml)
      .nullable()
      .optional(),
    // True when the host confirmed the provider turn started from the folded
    // chat's `initialMessage`. The renderer uses this to skip the redundant
    // `send` frame. Detached epic-create starts return `false` so the
    // stream-driven fallback remains armed. Absent / `null` when no chat was
    // folded.
    initialTurnStarted: z.boolean().nullable().optional(),
  }),
);
export type CreateEpicResponsePre11 = z.infer<
  typeof createEpicResponseSchemaPre11
>;

/**
 * Why a create can be REFUSED rather than failing.
 *
 * An enum rather than a free string because the client BRANCHES on it: the
 * remedy for a local store this host cannot open is a rebind, and offering
 * that action for some future refusal kind would be worse than offering
 * nothing.
 *
 * WHAT THE PARSER ACTUALLY DOES with a kind it does not know: it REFUSES the
 * payload. `z.enum` rejects the unknown value, that failure propagates out of
 * the enclosing `refusal` object, and because a present-but-invalid `refusal`
 * is not the same as an ABSENT one, the whole `epic.create` response fails to
 * parse. So a client on this line does NOT fall back to rendering `message`
 * and `remedy` - it gets a parse error instead of a refusal.
 *
 * The additivity that makes this line safe is therefore about the KEY, not
 * about this enum's future values: a peer below `@1.1` strips `refusal`
 * entirely, which is the compat this minor was designed for.
 *
 * BUT THE STRIP IS ONLY SAFE BECAUSE THE EMITTER GATES. Read on its own,
 * "an old peer strips `refusal`" sounds like graceful degradation; it is the
 * opposite. Strip the key from a refusal response and what is left is
 * `{ roomInfo: null }` - which is not a refusal at all, it is a SUCCESS shape
 * carrying no room, and a legacy client reads it as one. So the host must
 * emit `refusal` only when the negotiated minor can carry it
 * (`ctx.schemaVersion.minor >= EPIC_CREATE_REFUSAL_MINOR` in
 * `epic-create-resolver.ts`) and THROW for every older peer, which is the
 * honest error that peer already knows how to show. That gate is load-bearing,
 * not defensive: removing it converts a refusal into a silent success on
 * exactly the clients that cannot understand it.
 *
 * Adding a refusal KIND is a separate question and costs
 * its own minor, since every client already on `@1.1` rejects the new value.
 * If that becomes the wrong trade, the deliberate fix is to parse `kind` as a
 * bounded string and expose a `isKnownEpicCreateRefusalKind` guard so an
 * unrecognised kind degrades to text - a shape change, not a comment change.
 *
 * THAT MINOR HAS BEEN SPENT ONCE, and this instance did not move: `@1.2` has
 * its own `epicCreateRefusalKindSchemaV12` with a second kind. This one stays a
 * one-value enum forever, which is what keeps `@1.0`/`@1.1` peers - and the
 * cloud line that pins `createEpicResponseSchema` by name - reading exactly
 * what they were released against. The identity test pins the count.
 */
export const epicCreateRefusalKindSchema = lazySchema(() =>
  z.enum(["local-store-unavailable"]),
);
export type EpicCreateRefusalKind = z.infer<typeof epicCreateRefusalKindSchema>;

/**
 * A create the host declined to attempt, carried as DATA.
 *
 * The host already knew all three of these facts and was flattening them into
 * a thrown `RPC_ERROR` string - `LOCAL_STORE_UNAVAILABLE` is not an
 * `RPC_ERROR_CODES` member, so the client could not recover the remedy from
 * the prose and could only show the sentence. The open path has carried the
 * same fact as data for a while (`SnapshotFetchError.localStoreRemedy`), and
 * `host.rebindLocalStore` already answers with a `status: "refused"` arm
 * carrying `message` + `remedy`; this is that shape, one method over.
 */
export const epicCreateRefusalSchema = lazySchema(() =>
  z.object({
    kind: epicCreateRefusalKindSchema,
    /** Human-readable statement of what happened. Safe to show verbatim. */
    message: z.string().min(1),
    /** What the user can DO about it, e.g. stop the other host and rebind. */
    remedy: z.string().min(1),
  }),
);
export type EpicCreateRefusal = z.infer<typeof epicCreateRefusalSchema>;

/**
 * `epic.create@1.1` - the released `@1.0` body plus an optional `refusal`.
 *
 * ADDITIVE, deliberately, rather than the discriminated `status` union
 * `host.rebindLocalStore` uses. That union is the nicer type, but it is a
 * response SHAPE change on a released method, so it would need a new MAJOR -
 * and a `2 -> 1` downgrade could not represent a refusal at all, turning a
 * legacy peer's honest error into a confusing
 * downgrade failure. An optional key keeps the whole thing inside minor
 * `@1.1`, where a `@1.0` peer's frozen schema simply strips it.
 *
 * Stripping is why the HOST gates emission on the negotiated minor instead of
 * relying on the parse: a stripped refusal would reach a `@1.0` client as
 * `{ roomInfo: null }`, i.e. a SUCCESSFUL create with no room - the one
 * reading of this payload that is a lie. Below `@1.1` the host still throws,
 * so a legacy peer keeps exactly today's error and never sees this key.
 *
 * `refusal` present and `roomInfo` non-null is therefore not a state the host
 * ever emits; the two are mutually exclusive by construction at the emitter,
 * which is the cost of staying additive.
 */
export const createEpicResponseSchema = lazySchema(() =>
  createEpicResponseSchemaPre11.extend({
    refusal: epicCreateRefusalSchema.optional(),
  }),
);
export type CreateEpicResponse = z.infer<typeof createEpicResponseSchema>;

// ─── Epic create / create-chat `@1.2` (images by reference, deferred
//     worktree provisioning) ───────────────────────────────────────────────
//
// THE `@1.2` LINE IS A FORK DOWN TO THE LEAF, and every instance above keeps
// its name AND its definition. That is not tidiness, it is the only shape that
// leaves the released lines frozen:
//
//   - `createChatInitialMessageSchema` is embedded by `createEpicChatSeedSchema`
//     -> `createEpicRequestSchema` (pinned to `epic.create` @1.0 AND @1.1) and
//     by `createChatRequestSchema` / `createChatRequestSchemaV11`
//     (`epic.createChat` @1.0 and @1.1). FOUR released request lines share that
//     one object, so adding a key to it in place widens all four at versions
//     released peers already speak - and it also makes the older-minor STRIP a
//     no-op, because `prepareRequestPayload` strips by parsing against the older
//     minor's own request schema (`ws-rpc-client.ts`). A field that survives the
//     strip reaches a peer that never negotiated it.
//   - `createEpicResponseSchema` is additionally pinned BY NAME as the cloud
//     `epic.create@1.0` response in the internal repo's cloud-data registry, so
//     re-pointing that name at a widened schema would move a cloud line with
//     every test still green.
//
// So `@1.2` takes new `…V12` instances at every level it touches, and the
// identity test pins the leaf by SHAPE (no `attachmentsByHash` key on the
// released initial message, no `deferWorktreeProvisioning` on the released
// seed, a one-value released refusal enum) rather than only by reference.

/**
 * `@1.2`'s initial message: the released leaf plus `attachmentsByHash`.
 *
 * WHAT DECIDES IT: the DISPATCHED DOCUMENT, not a caller's preference. Both
 * create surfaces derive it - true iff `content` still carries hash-only
 * `imageAttachment` nodes once the confirmed-upload set has been subtracted
 * (`draftImageInliningNeeded`) - so it is a function of the bytes actually
 * being sent, never a mode chosen apart from them.
 *
 * The wire meaning is unchanged by that, and is the only thing a host may read
 * it as: THIS DOCUMENT CARRIES HASH-ONLY NODES THE HOST MUST RESOLVE. The host
 * resolves those hashes from the REQUESTER's staging tier and installs them
 * into the epic's attachment store before anything references them. Deriving
 * rather than electing is what makes the flag and the content agree by
 * construction; a surface that set it independently could send one without the
 * other, and the mismatched direction is the refusal described next.
 *
 * ABSENT MEANS `false`, and `false` means today's behaviour exactly: the host
 * does no resolution and hash-only nodes reach the dangling-hash guard, which
 * refuses them. `.optional()` rather than `.default(false)` deliberately -
 * a default would make the key REQUIRED in the inferred request type (zod
 * infers the OUTPUT type), i.e. every existing caller of the latest contract
 * would have to name a field it does not care about.
 *
 * THE FLAG AND THE MINOR TRAVEL TOGETHER, and only their conjunction licenses
 * resolution. A client on a `@1.1` host has this key stripped on the request
 * leg while the hash-only nodes survive (the message content is untyped
 * `attrs` on the wire), so the host must never infer the intent from the
 * content: without `(minor >= 1.2 AND flag)` a hash-only message keeps today's
 * loud failure instead of silently persisting a dangling reference.
 *
 * That the SENDER derives the flag from the content is not the same rule with
 * the sides swapped. The sender knows which hashes it just uploaded and which
 * minor it negotiated, and below `@1.2` it inlines instead of deriving a flag
 * that would be stripped anyway. The host knows neither, so the asymmetry is
 * the point rather than something the client side has since broken.
 */
export const createChatInitialMessageSchemaV12 = lazySchema(() =>
  createChatInitialMessageSchema.extend({
    attachmentsByHash: z.boolean().optional(),
    /**
     * The host id of the machine the creating app runs on - its LOCAL host,
     * never the chat's `hostId` - stamped at create time exactly as the
     * `chat.subscribe` `send` frame stamps its `sentFromHostId`, and read for
     * the same one purpose: a routed browser realm born on the first turn is
     * placed on the machine the message was sent from. `null` from web and
     * mobile and from an app with no local host; filled `null` for a `@1.1`
     * caller by the upgrade path, since it names no machine.
     *
     * Grown on the `@1.2` leaf in place: `epic.create@1.2` and
     * `epic.createChat@1.2` are unreleased (`host-v1.3.1` registers `@1.0`
     * and `@1.1`), and the released `@1.0`/`@1.1` initial message above is
     * untouched.
     */
    sentFromHostId: z.string().nullable().default(null),
  }),
);
export type CreateChatInitialMessageV12 = z.infer<
  typeof createChatInitialMessageSchemaV12
>;

/**
 * `@1.2`'s folded chat seed: the released seed over the `@1.2` initial message,
 * plus `deferWorktreeProvisioning`.
 *
 * WHO MAY SET IT: a client that owns a RESEND and renders a setup card for the
 * chat it is creating - i.e. one that can carry the user through a worktree
 * that is created after the response instead of inside it. Everything else
 * (fork/clone with no initial message, a host-agent caller, a `@1.1` GUI)
 * leaves it absent and is provisioned synchronously, byte-identically to today.
 *
 * ABSENT MEANS `false`, same reading and same `.optional()` reasoning as the
 * sibling above. The host additionally requires an initial message, a
 * worktree-kind intent and a normalised hash-only message before it takes the
 * deferred path at all, so this field is an OPT-IN, never an instruction.
 */
export const createEpicChatSeedSchemaV12 = lazySchema(() =>
  createEpicChatSeedSchema.extend({
    initialMessage: createChatInitialMessageSchemaV12.nullable(),
    deferWorktreeProvisioning: z.boolean().optional(),
  }),
);
export type CreateEpicChatSeedV12 = z.infer<typeof createEpicChatSeedSchemaV12>;

export const createEpicRequestSchemaV12 = lazySchema(() =>
  createEpicRequestSchema.extend({
    chat: createEpicChatSeedSchemaV12.nullable().optional(),
  }),
);
export type CreateEpicRequestV12 = z.infer<typeof createEpicRequestSchemaV12>;

/**
 * Who owns a new epic: the person creating it, or a team the person belongs
 * to. The same two arms as the cloud create body's `owner` (common's
 * `createEpicRequestSchema`), which refuses a team the caller is not in.
 */
export const epicCreateOwnerSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("person") }),
    z.strictObject({
      kind: z.literal("team"),
      teamId: z.string().min(1).max(64),
    }),
  ]),
);
export type EpicCreateOwner = z.infer<typeof epicCreateOwnerSchema>;

/**
 * `@1.3`'s request: `@1.2`'s plus `owner`. `null` (and an absent key, which
 * parses to `null`) is the person, exactly what every older caller meant.
 *
 * A `@1.2` host's frozen request STRIPS the key, so a team create sent to it
 * would land as a personal epic: a caller that sends a team owner requires
 * `epic.create@1.3` of the host before any frame (`requiredHostMethodVersion`).
 */
export const createEpicRequestSchemaV13 = lazySchema(() =>
  createEpicRequestSchemaV12.extend({
    owner: epicCreateOwnerSchema.nullable().default(null),
  }),
);
export type CreateEpicRequestV13 = z.infer<typeof createEpicRequestSchemaV13>;

/**
 * `@1.2`'s refusal kinds - a NEW enum instance, never a value added to
 * `epicCreateRefusalKindSchema`.
 *
 * The released enum's own doc spells out why: a `z.enum` REFUSES a value it
 * does not know, that failure propagates out of the enclosing `refusal` object,
 * and a present-but-invalid `refusal` fails the whole response parse. So every
 * client already on `@1.1` would turn a `missing-attachment-bytes` refusal into
 * a parse error rather than a message it could render. Adding the kind costs
 * its own minor, and the minor costs its own instance - the released one stays
 * a one-value enum, which the instance-identity test pins.
 *
 * `missing-attachment-bytes`: the host could not find bytes for a hash the
 * request's content referenced, in the epic store or in the requester's
 * staging tier. Refused BEFORE the commit point, so nothing was seeded; the
 * hashes this call installed are unlinked. The remedy is a re-upload and a
 * retry under the same idempotency key, which the client owns - so unlike
 * `local-store-unavailable` there is no repair action for a person to take.
 *
 * EMITTED ONLY AT NEGOTIATED MINOR >= 2 (`CREATE_ATTACHMENT_REFUSAL_MINOR` on
 * the host). Below it the resolver throws, exactly as the released refusal gate
 * does, because a stripped `refusal` key reads to an older peer as a SUCCESSFUL
 * create with no room.
 */
export const epicCreateRefusalKindSchemaV12 = lazySchema(() =>
  z.enum(["local-store-unavailable", "missing-attachment-bytes"]),
);
export type EpicCreateRefusalKindV12 = z.infer<
  typeof epicCreateRefusalKindSchemaV12
>;

/** `epicCreateRefusalSchema` over the `@1.2` kind enum. Same three fields. */
export const epicCreateRefusalSchemaV12 = lazySchema(() =>
  z.object({
    kind: epicCreateRefusalKindSchemaV12,
    /** Human-readable statement of what happened. Safe to show verbatim. */
    message: z.string().min(1),
    /** What the user can DO about it, e.g. stop the other host and rebind. */
    remedy: z.string().min(1),
  }),
);
export type EpicCreateRefusalV12 = z.infer<typeof epicCreateRefusalSchemaV12>;

/**
 * `epic.create@1.2`'s response - the `@1.1` body with the refusal re-typed onto
 * the `@1.2` kind enum. No other key moves.
 */
export const createEpicResponseSchemaV12 = lazySchema(() =>
  createEpicResponseSchemaPre11.extend({
    refusal: epicCreateRefusalSchemaV12.optional(),
  }),
);
export type CreateEpicResponseV12 = z.infer<typeof createEpicResponseSchemaV12>;

// ─── Local workspace folders ────────────────────────────────────────────────

export const preparedWorkspaceFolderSchema = lazySchema(() =>
  z.object({
    workspacePath: z.string(),
    workspaceName: z.string(),
    repoIdentifier: taskRepoIdentifierSchema.nullable(),
    repoUrl: z.string().nullable(),
  }),
);
export type PreparedWorkspaceFolder = z.infer<
  typeof preparedWorkspaceFolderSchema
>;

export const prepareWorkspaceFoldersRequestSchema = lazySchema(() =>
  z.object({
    folderPaths: z.array(z.string()),
  }),
);
export type PrepareWorkspaceFoldersRequest = z.infer<
  typeof prepareWorkspaceFoldersRequestSchema
>;

export const prepareWorkspaceFoldersResponseSchema = lazySchema(() =>
  z.object({
    folders: z.array(preparedWorkspaceFolderSchema),
    repoIdentifiers: z.array(taskRepoIdentifierSchema),
  }),
);
export type PrepareWorkspaceFoldersResponse = z.infer<
  typeof prepareWorkspaceFoldersResponseSchema
>;

export const removeEpicRepoRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    repoIdentifier: taskRepoIdentifierSchema,
  }),
);
export type RemoveEpicRepoRequest = z.infer<typeof removeEpicRepoRequestSchema>;

export const removeEpicRepoResponseSchema = lazySchema(() =>
  z.object({
    success: z.boolean(),
  }),
);
export type RemoveEpicRepoResponse = z.infer<
  typeof removeEpicRepoResponseSchema
>;

// ─── Collaborators (epic.listCollaborators@1.0 wire shape) ───────────────────

export const collaboratorProfileSchema = lazySchema(() =>
  z.object({
    displayName: z.string(),
    avatarUrl: z.string(),
    email: z.string(),
    handle: z.string(),
  }),
);
export type CollaboratorProfile = z.infer<typeof collaboratorProfileSchema>;

export const userCollaboratorSchema = lazySchema(() =>
  z.object({
    userId: z.string(),
    profile: collaboratorProfileSchema.nullable(),
  }),
);
export type UserCollaborator = z.infer<typeof userCollaboratorSchema>;

const teamCollaboratorSchemaPre12 = lazySchema(() =>
  z.object({
    teamId: z.string(),
    teamName: z.string(),
    teamMembers: z.array(userCollaboratorSchema),
  }),
);
export const teamCollaboratorSchema = lazySchema(() =>
  teamCollaboratorSchemaPre12.extend({
    // An environment host gets no member lookup. Older peers omit the
    // distinction between a missing lookup and a completed empty list.
    teamMembersAvailable: z.boolean().optional(),
  }),
);
export type TeamCollaborator = z.infer<typeof teamCollaboratorSchema>;

/**
 * One "People with access" row as `epic.listCollaborators@1.1` and the three
 * collaborator mutations' 1.1 responses carry it. `environmentId` names the
 * environment whose principal OWNS the task (Tracy Bots): set only on the
 * owner row of a task a bot spun, which arrives as the owning team's
 * `organization` grant; `null` on every other row. It is what tells that
 * Owner row from a plain team share - a client never infers it from names
 * or roles.
 */
const collaboratorEntrySchemaPre12 = lazySchema(() =>
  z.object({
    role: LatestPermissionRoleSchema,
    accessType: accessTypeSchema,
    environmentId: z.string().nullable(),
    grantedAt: z.number(),
    grantedBy: z.string(),
    user: userCollaboratorSchema.nullable().optional(),
    team: teamCollaboratorSchemaPre12.nullable().optional(),
  }),
);
export const collaboratorEntrySchema = lazySchema(() =>
  collaboratorEntrySchemaPre12.extend({
    team: teamCollaboratorSchema.nullable().optional(),
  }),
);
export type CollaboratorEntry = z.infer<typeof collaboratorEntrySchema>;

/**
 * The collaborator row as released at 1.0 - a hand-frozen copy, never derived
 * from {@link collaboratorEntrySchema}, so a later field cannot reach the
 * released shape. `epic.listCollaborators@1.0` and the 1.0 responses of
 * `epic.grantAccess`, `epic.batchUpdateRoles` and `epic.revokeCollaborator`.
 */
export const collaboratorEntrySchemaPre11 = lazySchema(() =>
  z.object({
    role: LatestPermissionRoleSchema,
    accessType: accessTypeSchema,
    grantedAt: z.number(),
    grantedBy: z.string(),
    user: userCollaboratorSchema.nullable().optional(),
    team: teamCollaboratorSchemaPre12.nullable().optional(),
  }),
);
export type CollaboratorEntryPre11 = z.infer<
  typeof collaboratorEntrySchemaPre11
>;

export const listEpicCollaboratorsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
  }),
);
export type ListEpicCollaboratorsRequest = z.infer<
  typeof listEpicCollaboratorsRequestSchema
>;

export const listEpicCollaboratorsResponseSchemaPre12 = lazySchema(() =>
  z.object({
    collaborators: z.array(collaboratorEntrySchemaPre12),
    collaboratorsAvailable: z.boolean(),
  }),
);

export const listEpicCollaboratorsResponseSchema = lazySchema(() =>
  z.object({
    collaborators: z.array(collaboratorEntrySchema),
    collaboratorsAvailable: z.boolean(),
  }),
);
export type ListEpicCollaboratorsResponse = z.infer<
  typeof listEpicCollaboratorsResponseSchema
>;

/** The 1.0 collaborator list, hand-frozen with {@link collaboratorEntrySchemaPre11}. */
export const listEpicCollaboratorsResponseSchemaPre11 = lazySchema(() =>
  z.object({
    collaborators: z.array(collaboratorEntrySchemaPre11),
    collaboratorsAvailable: z.boolean(),
  }),
);
export type ListEpicCollaboratorsResponsePre11 = z.infer<
  typeof listEpicCollaboratorsResponseSchemaPre11
>;

// ─── Task list (versioned epic.listTasks wire shapes) ───────────────────────

export const taskLightSchemaPreHtml = lazySchema(() =>
  z.object({
    epic: epicLightWithPermissionSchemaPreHtml.nullable().optional(),
    phase: phaseLightWithPermissionSchema.nullable().optional(),
  }),
);
/** Optional counts for HTML, canvas and file artifacts on the new line. */
export const taskLightSchema = lazySchema(() =>
  taskLightSchemaPreHtml.extend({
    epic: epicLightWithPermissionSchema.nullable().optional(),
  }),
);
export type TaskLight = z.infer<typeof taskLightSchema>;

export const listTaskLightSchemaPre13 = lazySchema(() =>
  taskLightSchemaPreHtml.extend({
    pinned: z.boolean().optional(),
  }),
);
export type ListTaskLightPre13 = z.infer<typeof listTaskLightSchemaPre13>;

/**
 * `chatHostIds` are the hosts owning the CALLER'S OWN live chats in this task
 * - the same scope the `chatHostIds` filter and the `chatHosts` facet apply,
 * evaluated per row. It is what lets a client re-apply the host filter
 * locally: to cached rows while a request is in flight, and to rows it fetched
 * by id (which never passed through the server's filter at all).
 *
 * Absent, not `[]`, on a row from a peer that predates the field - the
 * distinction matters, because `[]` is a truthful "none of my chats anywhere"
 * and would let a local predicate confidently filter the row OUT.
 */
export const listTaskLightSchemaPre14 = lazySchema(() =>
  listTaskLightSchemaPre13.extend({
    chatHostIds: z.array(z.string()).optional(),
  }),
);
export type ListTaskLightPre14 = z.infer<typeof listTaskLightSchemaPre14>;

// `epic.listTasks@1.4` list row: @1.3's chat-host dimension plus the optional
// durability home.
export const listTaskLightSchemaPre15 = lazySchema(() =>
  listTaskLightSchemaPre14.extend({
    home: epicListHomeSchema.optional(),
  }),
);
export type ListTaskLightPre15 = z.infer<typeof listTaskLightSchemaPre15>;

/**
 * Why a row survived a deletion, on a row the client would otherwise never
 * see - `s5-orphaned-epic-recovery`.
 *
 * `orphaned-local-edits` is the listable half of
 * `orphaned-local-edits-after-cloud-delete`: completion was refused to protect
 * never-uploaded bytes, so the epic is cloud-homed, absent from the server's
 * own list, and 404s on a known-id cloud open. Before this marker there was no
 * surface a pause badge could render on - the epic was durably recorded and
 * permanently unreachable.
 *
 * A closed enum with one member on purpose. The other two `@1.6` delete-path
 * pause reasons are informational states of an epic the user can already see;
 * only this one describes an epic that has to be RE-ADMITTED to discovery.
 */
export const epicListPreservationSchema = lazySchema(() =>
  z.enum(["orphaned-local-edits"]),
);
export type EpicListPreservation = z.infer<typeof epicListPreservationSchema>;

// `epic.listTasks@1.5` list row: adds the preservation marker.
export const listTaskLightSchemaPre17 = lazySchema(() =>
  listTaskLightSchemaPre15.extend({
    preservation: epicListPreservationSchema.optional(),
  }),
);
export type ListTaskLightPre17 = z.infer<typeof listTaskLightSchemaPre17>;

// `epic.listTasks@1.7` adds the per-viewer activity key. `updatedAt` inside
// the Epic/Phase light remains the task document edit time. FROZEN - `@1.8`
// adds a row key this schema would strip.
export const listTaskLightSchemaPre18 = lazySchema(() =>
  listTaskLightSchemaPre17.extend({
    recentAt: z.number().optional(),
  }),
);
export type ListTaskLightPre18 = z.infer<typeof listTaskLightSchemaPre18>;

/**
 * `epic.listTasks@1.8`: optional counts for HTML, canvas and file artifacts on
 * the new line. FROZEN - `@1.9` adds `ownerEnvironmentId` to the row.
 */
export const listTaskLightSchemaPre19 = lazySchema(() =>
  listTaskLightSchemaPre18.extend({
    epic: epicLightWithPermissionSchema.nullable().optional(),
  }),
);
export type ListTaskLightPre19 = z.infer<typeof listTaskLightSchemaPre19>;

/**
 * `epic.listTasks@1.9` names the environment that owns the task, when one
 * does: a task a team's environment created rather than a person. DISPLAY
 * metadata only, so a row can say whose it is. It is never an authorization
 * input: what the viewer may do with the row is its `permission`, which the
 * server computed under the viewer's own bearer.
 *
 * Absent, not `null`, for a task no environment owns and on a row from a
 * peer that predates the key - both read as "no environment to name".
 * FROZEN - `@1.11` adds the task's kind and look.
 */
export const listTaskLightSchemaPre111 = lazySchema(() =>
  listTaskLightSchemaPre19.extend({
    ownerEnvironmentId: z.string().optional(),
  }),
);

/**
 * `epic.listTasks@1.11`: whether the task is a plain task or a factory, and its
 * look. Optional because a host or server that predates the keys omits them:
 * an absent `kind` is not known (a reader draws the row as a task and offers
 * no change of kind), and an absent `appearance` is none.
 */
export const listTaskLightSchema = lazySchema(() =>
  listTaskLightSchemaPre111.extend(taskKindFactsSchema.partial().shape),
);
export type ListTaskLight = z.infer<typeof listTaskLightSchema>;

export const listTasksRequestSchemaV11 = lazySchema(() =>
  z.object({
    limit: z.number(),
    cursor: z.string().optional(),
    filters: taskFiltersSchemaPre13.nullable(),
    sort: listTasksSortSchemaV11.optional(),
    extensionPhaseVersion: z.string(),
    extensionEpicVersion: z.string(),
  }),
);
export const listTasksRequestSchemaPre13 = lazySchema(() =>
  listTasksRequestSchemaV11.extend({
    sort: listTasksSortSchemaPre110.optional(),
  }),
);
export type ListTasksRequestPre13 = z.infer<typeof listTasksRequestSchemaPre13>;

export const listTasksRequestSchemaPre16 = lazySchema(() =>
  listTasksRequestSchemaPre13.extend({
    filters: taskFiltersSchema.nullable(),
  }),
);
export type ListTasksRequestPre16 = z.infer<typeof listTasksRequestSchemaPre16>;

/**
 * A two-response local-first read. `initial` asks a capable host to return
 * its locally provable rows without waiting for cloud; `revalidate` is the
 * single bounded follow-up that obtains and merges the cloud page.
 *
 * This is deliberately an explicit phase rather than a boolean. A cloud page
 * that arrives after a local deletion must be merged against a fresh local
 * projection, which is work only the revalidation phase needs to request.
 */
export const listTasksRequestSchemaPre110 = lazySchema(() =>
  listTasksRequestSchemaPre16.extend({
    localFirstPhase: z.enum(["initial", "revalidate"]).optional(),
  }),
);
export type ListTasksRequestPre110 = z.infer<
  typeof listTasksRequestSchemaPre110
>;

export const listTasksRequestSchemaPre113 = lazySchema(() =>
  listTasksRequestSchemaPre110.extend({
    sort: listTasksSortSchema.optional(),
  }),
);

/** A background refresh can keep the counts already shown for this page. */
export const listTasksRequestSchema = lazySchema(() =>
  listTasksRequestSchemaPre113.extend({
    omitFacets: z.literal("all").optional(),
  }),
);
export type ListTasksRequest = z.infer<typeof listTasksRequestSchema>;

// The pre-@1.3 facet shape, shared by @1.0/@1.1/@1.2 - see the filter note
// above on why every older minor must point at this one instance.
export const listTasksFacetsSchemaPre13 = lazySchema(() =>
  z.object({
    repos: z.array(
      z.object({
        repoIdentifier: taskRepoIdentifierSchema,
        count: z.number(),
      }),
    ),
    workspaces: z.array(
      z.object({
        workspaceIdentifier: taskWorkspaceIdentifierSchema,
        count: z.number(),
      }),
    ),
    ownershipScopes: z.array(
      z.object({
        value: taskOwnershipScopeSchema,
        count: z.number(),
      }),
    ),
  }),
);
export type ListTasksFacetsPre13 = z.infer<typeof listTasksFacetsSchemaPre13>;

export const listTasksFacetsSchema = lazySchema(() =>
  listTasksFacetsSchemaPre13.extend({
    // Optional rather than required: the whole facets object is already
    // first-page-only, and a host that upgrades ahead of the cloud tier would
    // otherwise fail the response parse instead of degrading to "no counts".
    chatHosts: z
      .array(
        z.object({
          hostId: z.string(),
          count: z.number(),
        }),
      )
      .optional(),
  }),
);
export type ListTasksFacets = z.infer<typeof listTasksFacetsSchema>;

export const listTasksResponseSchemaPre13 = lazySchema(() =>
  z.object({
    tasks: z.array(listTaskLightSchemaPre13),
    nextCursor: z.string().optional(),
    hasMore: z.boolean(),
    facets: listTasksFacetsSchemaPre13.optional(),
  }),
);
export type ListTasksResponsePre13 = z.infer<
  typeof listTasksResponseSchemaPre13
>;

// BOTH members move to their @1.3 shapes. Extending only `facets` leaves
// `tasks` on the frozen pre-1.3 row, and since zod STRIPS unknown keys, every
// row's `chatHostIds` would be silently discarded at response validation -
// the field would simply never arrive, with nothing failing.
//
// FROZEN at @1.3 - `@1.4` adds a row key this schema would strip. `facets`
// names the live schema on purpose: the facet shape does not move again on
// this line, so freezing it would only add a name. Freeze it here the moment
// a later minor extends `listTasksFacetsSchema`.
export const listTasksResponseSchemaPre14 = lazySchema(() =>
  listTasksResponseSchemaPre13.extend({
    tasks: z.array(listTaskLightSchemaPre14),
    facets: listTasksFacetsSchema.optional(),
  }),
);
export type ListTasksResponsePre14 = z.infer<
  typeof listTasksResponseSchemaPre14
>;

// `epic.listTasks@1.4` response: @1.3's rows plus the optional host-side home
// marker. FROZEN - `@1.5` adds keys this schema would strip.
export const listTasksResponseSchemaPre15 = lazySchema(() =>
  listTasksResponseSchemaPre14.extend({
    tasks: z.array(listTaskLightSchemaPre15),
  }),
);
export type ListTasksResponsePre15 = z.infer<
  typeof listTasksResponseSchemaPre15
>;

/**
 * How complete this page actually is - `s5-offline-history` C6.
 *
 * Through `@1.4` a page that had lost its cloud leg was indistinguishable from
 * a complete one: the host swallowed the failure, fell back to an empty body,
 * prepended the local rows, and the client rendered the result under whatever
 * filter chips and sort the user had picked. There was no key on the wire that
 * could say otherwise, so the renderer's only honest option was one it had no
 * evidence for.
 *
 * Each member is a POSITIVE statement, not a flag:
 *
 * - `cloudPage` - whether the server's own page was read. `unavailable` means
 *   the cloud leg failed or ran out of budget, so anything the server alone
 *   knows (other devices' epics, cursors, totals) is missing from this answer.
 * - `facets` - `server` when the counts came from the server's own faceting
 *   over its own result set; `partial` the moment host rows were injected
 *   beside them or the cloud page is missing, because the counts then describe
 *   a different set than the rows do.
 * - `localRows` - whether host-synthesized rows are present, absent because
 *   there were none, TRUNCATED because rows that may have belonged on this
 *   page were dropped from it, or SUPPRESSED because the request carried a
 *   filter term this host cannot prove against durable state. The last two
 *   are the ones worth naming: `truncated` is the difference between "these
 *   are your offline tasks" and "these are the first N of them" (a silent cap
 *   reads as covered-everything - the defect this key exists to prevent), and
 *   `suppressed-unprovable-filter` is the difference between "you have no
 *   local epics matching" and "this filter cannot be answered locally" -
 *   collapsing that one is how a filtered offline History came to look
 *   empty-but-authoritative.
 *
 *   `truncated` has THREE producers and a client must not read it as the cap
 *   alone. The first is the page-injection cap trimming admissible mirror
 *   rows. The second is a repo/workspace filter meeting a row that carries no
 *   association evidence to be judged against - an ordinary cloud mirror, or a
 *   local epic created before those associations were retained. The third is a
 *   text query judged against a row whose root document could not be read, so
 *   the only title available was the immutable creation payload: an epic
 *   renamed after creation is then dropped from a search for its CURRENT name
 *   on evidence that is known stale, which is a drop the host cannot prove and
 *   must not report as proven.
 *
 *   All three leave the page missing rows for a reason the client cannot see,
 *   which is the only distinction this member is asked to carry; the
 *   differences between them are diagnostic and live in the host log.
 *
 *   The producers are deliberately not distinguished on the wire, and the
 *   count above is documentation rather than contract - a client that branches
 *   on WHICH producer fired is reading a distinction this member does not
 *   carry, and will break when a fourth is added.
 * - `sort` - `server` when the returned order is the server's evaluation of
 *   the requested sort; `loaded-union` when host rows were merged in, so the
 *   order holds over the rows present and is not a global ranking.
 */
export const listTasksCompletenessSchemaPre16 = lazySchema(() =>
  z.object({
    cloudPage: z.enum(["settled", "unavailable"]),
    facets: z.enum(["server", "partial"]),
    localRows: z.enum([
      "present",
      "none",
      "truncated",
      "suppressed-unprovable-filter",
    ]),
    sort: z.enum(["server", "loaded-union"]),
  }),
);
export type ListTasksCompletenessPre16 = z.infer<
  typeof listTasksCompletenessSchemaPre16
>;

// `epic.listTasks@1.6` adds the in-flight state. A `pending` page is a
// renderable local snapshot, never a cloud failure or a claim of completeness.
export const listTasksCompletenessSchema = lazySchema(() =>
  listTasksCompletenessSchemaPre16.extend({
    cloudPage: z.enum(["settled", "unavailable", "pending"]),
  }),
);
export type ListTasksCompleteness = z.infer<typeof listTasksCompletenessSchema>;

// `epic.listTasks@1.5` row alias - FROZEN, and NOT a redundant second name for
// the live row.
//
// The bare `listTaskLightSchema` is a MOVING TARGET by this file's own
// convention: the unsuffixed name always means the latest row, so the minor
// that adds the next row key REBINDS it, and every site that named it by
// identifier adopts the new shape without anyone editing that site. The two
// values are the same object today; the alias is what keeps them from
// diverging silently tomorrow.
//
// That is not hypothetical here - it is how `taskContextResolutionSchema`
// below picked up `home` and `preservation` at an ALREADY-RELEASED `@1.2`,
// with nobody touching a getTaskContexts schema, and the released-baseline
// gate reported it as a BREAKING structural change at a shipped version.
export const listTaskLightSchemaPre16 = listTaskLightSchemaPre17;
export type ListTaskLightPre16 = z.infer<typeof listTaskLightSchemaPre16>;

// `epic.listTasks@1.5` response: `@1.4`'s rows plus the preservation marker and
// the pre-local-first `completeness` statement. FROZEN - `@1.6` widens
// `completeness.cloudPage`.
export const listTasksResponseSchemaPre16 = lazySchema(() =>
  listTasksResponseSchemaPre15.extend({
    tasks: z.array(listTaskLightSchemaPre16),
    completeness: listTasksCompletenessSchemaPre16.optional(),
  }),
);
export type ListTasksResponsePre16 = z.infer<
  typeof listTasksResponseSchemaPre16
>;

// Latest listTasks response: `@1.6` adds the negotiated local-first
// `pending` completeness value. Both keys stay optional so an older HOST on
// this line simply omits them; absence remains "this host cannot say", never
// "complete". The `tasks` redeclaration below carries the LIVE row and is the
// one place on this line that should.
export const listTasksResponseSchemaPre17 = lazySchema(() =>
  listTasksResponseSchemaPre16.extend({
    tasks: z.array(listTaskLightSchemaPre17),
    completeness: listTasksCompletenessSchema.optional(),
  }),
);
export type ListTasksResponsePre17 = z.infer<
  typeof listTasksResponseSchemaPre17
>;

// `epic.listTasks@1.7` response: the per-viewer activity key. FROZEN - `@1.8`
// adds a row key.
export const listTasksResponseSchemaPre18 = lazySchema(() =>
  listTasksResponseSchemaPre17.extend({
    tasks: z.array(listTaskLightSchemaPre18),
  }),
);
export type ListTasksResponsePre18 = z.infer<
  typeof listTasksResponseSchemaPre18
>;

// The `epic.listTasks@1.11` response: the `@1.7` page with the live row.
export const listTasksResponseSchemaPre112 = lazySchema(() =>
  listTasksResponseSchemaPre18.extend({
    tasks: z.array(listTaskLightSchema),
  }),
);
export const listTasksResponseSchema = lazySchema(() =>
  listTasksResponseSchemaPre112.extend({
    syncPendingTaskIds: z.array(z.string()).optional(),
  }),
);
export type ListTasksResponse = z.infer<typeof listTasksResponseSchema>;

// ─── Personal history pinning (epic.setPinned@1.0, @1.1) ────────────────────

// Unchanged across the line: `@1.1` grows only the RESPONSE.
export const setEpicPinnedRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    pinned: z.boolean(),
  }),
);
export type SetEpicPinnedRequest = z.infer<typeof setEpicPinnedRequestSchema>;

// `epic.setPinned@1.0` response - FROZEN. Written as its own literal object
// rather than aliasing the live schema below: an alias over a moving target is
// not a freeze, and this file has already been bitten by one
// (see `listTaskLightSchemaPre16`'s note). Adding a key here is editing a
// released line, and should read that way at the call site.
export const setEpicPinnedResponseSchemaPre11 = lazySchema(() =>
  z.object({
    pinned: z.boolean(),
  }),
);
export type SetEpicPinnedResponsePre11 = z.infer<
  typeof setEpicPinnedResponseSchemaPre11
>;

// Latest `epic.setPinned` response: `@1.1` adds the durability `home` of the
// epic whose pin was just written.
//
// The pin is a PERSONAL preference, and where it is stored follows the epic's
// home: a cloud-homed pin is an account fact that every host sees, while a
// local-homed pin lives on the one machine that holds the epic. A `@1.0`
// response cannot state which, so a client had to assume "cloud" - which is
// why the released pin control refuses a local-homed row outright rather than
// pinning it into a scope it cannot name.
//
// Optional, so an older HOST on this line simply omits it. Absence keeps its
// released reading, "this host cannot say", and must never be read as
// `"cloud"`: the whole point of the key is that the assumption was the defect.
export const setEpicPinnedResponseSchema = lazySchema(() =>
  setEpicPinnedResponseSchemaPre11.extend({
    home: epicListHomeSchema.optional(),
  }),
);
export type SetEpicPinnedResponse = z.infer<typeof setEpicPinnedResponseSchema>;

// ─── Pinned tasks list & saved order (epic.listPinned@1.0, epic.reorderPinned@1.0)

export const PINNED_TASKS_MAX = 1000;

export const listPinnedTasksRequestSchema = lazySchema(() =>
  z.object({
    extensionPhaseVersion: z.string(),
    extensionEpicVersion: z.string(),
  }),
);
export type ListPinnedTasksRequest = z.infer<
  typeof listPinnedTasksRequestSchema
>;

export const listPinnedTasksResponseSchema = lazySchema(() =>
  z.object({
    version: organizationVersionSchema,
    tasks: z.array(listTaskLightSchema).max(PINNED_TASKS_MAX),
  }),
);
export type ListPinnedTasksResponse = z.infer<
  typeof listPinnedTasksResponseSchema
>;

export const reorderPinnedTasksRequestSchema = lazySchema(() =>
  z.object({
    taskIds: z.array(z.string().min(1).max(36)).min(1).max(PINNED_TASKS_MAX),
    expectedVersion: organizationVersionSchema,
  }),
);
export type ReorderPinnedTasksRequest = z.infer<
  typeof reorderPinnedTasksRequestSchema
>;

export const reorderPinnedTasksResponseSchema = lazySchema(() =>
  z.discriminatedUnion("saved", [
    z.object({ saved: z.literal(true), version: organizationVersionSchema }),
    z.object({ saved: z.literal(false) }),
  ]),
);
export type ReorderPinnedTasksResponse = z.infer<
  typeof reorderPinnedTasksResponseSchema
>;

// ─── Personal task view recency (epic.recordViewed@1.0) ─────────────────────

export const recordEpicViewedRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
  }),
);
export type RecordEpicViewedRequest = z.infer<
  typeof recordEpicViewedRequestSchema
>;

export const recordEpicViewedResponseSchema = lazySchema(() =>
  z.object({
    viewedAt: z.number(),
  }),
);
export type RecordEpicViewedResponse = z.infer<
  typeof recordEpicViewedResponseSchema
>;

// ─── Batch task context (epic.getTaskContexts@1.5) ───────────────────────────
// Optional (non-floor) capability: resolve a small set of task ids to list-row
// shapes for title/context (e.g. worktree owner titles). Old hosts fail only
// this call with E_HOST_UNSUPPORTED; callers degrade to cache-only resolution.
//
// A row says which of a deleted task, an inaccessible task and a failed cloud
// lookup it is. Its `unknown` arm deliberately preserves uncertainty rather
// than licensing destructive client reconciliation.

export const GET_TASK_CONTEXTS_MAX_IDS = 50;

export const getTaskContextsRequestSchema = lazySchema(() =>
  z.object({
    taskIds: z.array(z.string()).max(GET_TASK_CONTEXTS_MAX_IDS),
  }),
);
export type GetTaskContextsRequest = z.infer<
  typeof getTaskContextsRequestSchema
>;

export const taskContextUnknownReasonSchema = lazySchema(() =>
  z.enum([
    "not-found-or-not-permitted",
    "transport",
    "server",
    "auth",
    "denied",
    "unexpected-response",
  ]),
);
export type TaskContextUnknownReason = z.infer<
  typeof taskContextUnknownReasonSchema
>;

// Exhaustive on purpose: accepting the all-optional list-row shape would let a
// malformed arm parse as an empty task.
export const taskContextResolutionSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("found"),
      // Pinned to the `epic.listTasks@1.3` row, NOT the live
      // `listTaskLightSchema`. Pointing it at the live row would silently
      // reshape this method whenever `epic.listTasks` grows a row key - a
      // different method, on its own minor line, whose authors have no reason
      // to look here. What this method adds about a task goes in a sibling
      // map on the response (`localHomedTaskIds`, `recentAtByTaskId`,
      // `taskKindByTaskId`), never in this record's value.
      task: listTaskLightSchemaPre14,
    }),
    z.object({
      status: z.literal("confirmed-absent"),
    }),
    z.object({
      status: z.literal("unknown"),
      reason: taskContextUnknownReasonSchema,
    }),
  ]),
);
export type TaskContextResolution = z.infer<typeof taskContextResolutionSchema>;
export type TaskContextResult = TaskContextResolution;

export function isFoundTaskContext(
  result: TaskContextResult | undefined,
): result is Extract<TaskContextResolution, { status: "found" }> {
  return result?.status === "found";
}

export function isConfirmedAbsentTaskContext(
  result: TaskContextResult | undefined,
): result is Extract<TaskContextResolution, { status: "confirmed-absent" }> {
  return result?.status === "confirmed-absent";
}

/** Frozen `@1.5` response schema for `epic.getTaskContexts` (pre-`ownerEnvironmentIdByTaskId`). */
export const getTaskContextsResponseSchemaPre16 = lazySchema(() =>
  z.object({
    tasks: z.record(z.string(), taskContextResolutionSchema),
    /**
     * Which of the returned ids are local-homed. The tab strip learns about
     * its epics through this method alone, so without it a local epic would
     * be offered a cloud-only pin action.
     *
     * A sibling id list rather than `home` on the row: `tasks` is a
     * `z.record`, which the additivity gate compares structurally as an
     * opaque node, so growing its VALUE schema is a compatibility violation
     * even when the added key is optional.
     *
     * Absence means the answerer did not say (the pool, which cannot know)
     * and must be read as cloud-or-unknown, never as local.
     */
    localHomedTaskIds: z.array(z.string()).optional(),
    /** The viewer's recent activity per found task. */
    recentAtByTaskId: z.record(z.string(), z.number()).optional(),
    /**
     * Each found task's kind and look, as the `epic.listTasks` row carries
     * them. No entry - a row that named no kind - leaves the kind unknown.
     */
    taskKindByTaskId: z.record(z.string(), taskKindFactsSchema).optional(),
  }),
);

/** Frozen `@1.6` response schema for `epic.getTaskContexts` (pre-`syncPendingTaskIds`). */
export const getTaskContextsResponseSchemaPre17 = lazySchema(() =>
  z.object({
    tasks: z.record(z.string(), taskContextResolutionSchema),
    localHomedTaskIds: z.array(z.string()).optional(),
    recentAtByTaskId: z.record(z.string(), z.number()).optional(),
    taskKindByTaskId: z.record(z.string(), taskKindFactsSchema).optional(),
    /**
     * Authoritative server-resolved owner environment ID per found cloud task,
     * as `POST /api/tasks/context` returns it (`ownerEnvironmentId` — explicit
     * owner environment or the caller's personal environment for direct-owned
     * tasks). Present as a record (including `{}`) on `@1.6` peers so clients
     * distinguish "no resolved owner environment" (legacy grant placement) from
     * an older peer that did not send ownership facts at all (`undefined`).
     */
    ownerEnvironmentIdByTaskId: z.record(z.string(), z.string()).optional(),
  }),
);

export const getTaskContextsResponseSchema = lazySchema(() =>
  getTaskContextsResponseSchemaPre17.extend({
    syncPendingTaskIds: z.array(z.string()).optional(),
  }),
);
export type GetTaskContextsResponse = z.infer<
  typeof getTaskContextsResponseSchema
>;

// ─── Epic/entity mentions ────────────────────────────────────────────────────

export const epicMentionEpicsRequestSchema = lazySchema(() =>
  z.object({
    query: z.string(),
    limit: z.number().int().min(1).max(100),
  }),
);
export type EpicMentionEpicsRequest = z.infer<
  typeof epicMentionEpicsRequestSchema
>;

export const epicMentionArtifactsRequestSchema = lazySchema(() =>
  z.object({
    query: z.string(),
    limit: z.number().int().min(1).max(100),
  }),
);
export type EpicMentionArtifactsRequest = z.infer<
  typeof epicMentionArtifactsRequestSchema
>;

export const epicMentionEpicSuggestionSchema = lazySchema(() =>
  z.object({
    kind: z.literal("epic"),
    id: z.string(),
    token: z.string(),
    epicId: z.string(),
    label: z.string(),
    description: z.string(),
    status: z.string(),
    updatedAt: z.number(),
  }),
);
export type EpicMentionEpicSuggestion = z.infer<
  typeof epicMentionEpicSuggestionSchema
>;

function epicMentionArtifactSuggestionSchemaFor<
  const Kind extends EpicArtifactKind,
>(kind: Kind) {
  return z.object({
    kind: z.literal("epic-artifact"),
    id: z.string(),
    token: z.string(),
    epicId: z.string(),
    epicTitle: z.string(),
    artifactId: z.string(),
    artifactType: z.literal(kind),
    label: z.string(),
    description: z.string(),
    status: z.number().nullable(),
    // Last-updated epoch-ms, used by the GUI to sort the @-mention list by
    // recency. Optional so a newer renderer talking to an older (remote)
    // host that doesn't emit it still validates the response (the GUI treats
    // a missing value as 0 / least-recent).
    updatedAt: z.number().optional(),
  });
}

export const epicMentionSpecSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("spec"),
);
export type EpicMentionSpecSuggestion = z.infer<
  typeof epicMentionSpecSuggestionSchema
>;

export const epicMentionTicketSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("ticket"),
);
export type EpicMentionTicketSuggestion = z.infer<
  typeof epicMentionTicketSuggestionSchema
>;

export const epicMentionStorySuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("story"),
);
export type EpicMentionStorySuggestion = z.infer<
  typeof epicMentionStorySuggestionSchema
>;

export const epicMentionReviewSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("review"),
);
export type EpicMentionReviewSuggestion = z.infer<
  typeof epicMentionReviewSuggestionSchema
>;

// HTML artifacts, canvases and files carry no status; `status` is always null.
export const epicMentionHtmlArtifactSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("html"),
);
export type EpicMentionHtmlArtifactSuggestion = z.infer<
  typeof epicMentionHtmlArtifactSuggestionSchema
>;

export const epicMentionCanvasSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("canvas"),
);
export type EpicMentionCanvasSuggestion = z.infer<
  typeof epicMentionCanvasSuggestionSchema
>;

export const epicMentionFileArtifactSuggestionSchema = lazySchema(() =>
  epicMentionArtifactSuggestionSchemaFor("file"),
);
export type EpicMentionFileArtifactSuggestion = z.infer<
  typeof epicMentionFileArtifactSuggestionSchema
>;

export const epicMentionArtifactSuggestionSchema = lazySchema(() =>
  z.discriminatedUnion("artifactType", [
    epicMentionSpecSuggestionSchema,
    epicMentionTicketSuggestionSchema,
    epicMentionStorySuggestionSchema,
    epicMentionReviewSuggestionSchema,
    epicMentionHtmlArtifactSuggestionSchema,
    epicMentionCanvasSuggestionSchema,
    epicMentionFileArtifactSuggestionSchema,
  ]),
);
export type EpicMentionArtifactSuggestion = z.infer<
  typeof epicMentionArtifactSuggestionSchema
>;

/**
 * Canonical `@`-mention id/token format for an epic artifact. Shared by the
 * host resolver (buildArtifactSuggestion) and the GUI's local-artifact
 * builder so the cloud and local copies of the same artifact produce identical
 * ids and de-dupe to a single mention entry. Keep the two formats in lock-step
 * here rather than hand-rolling the template strings at each call site.
 *
 * Both are prefixed with the kind's mention context type rather than the kind
 * itself: the token becomes the chip's `path`, which the legacy parser reads
 * back, and a file artifact spells itself `file-artifact` there.
 */
export function epicArtifactMentionId(
  kind: EpicArtifactKind,
  epicId: string,
  artifactId: string,
): string {
  return `${artifactMentionContextType(kind)}:${epicId}:${artifactId}`;
}

export function epicArtifactMentionToken(
  kind: EpicArtifactKind,
  epicId: string,
  artifactId: string,
): string {
  return `${artifactMentionContextType(kind)}:${epicId}/${artifactId}`;
}

export const epicMentionSuggestionSchema = lazySchema(() =>
  z.union([
    epicMentionEpicSuggestionSchema,
    epicMentionArtifactSuggestionSchema,
  ]),
);
export type EpicMentionSuggestion = z.infer<typeof epicMentionSuggestionSchema>;

export const epicMentionEpicsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionEpicSuggestionSchema),
  }),
);
export type EpicMentionEpicsResponse = z.infer<
  typeof epicMentionEpicsResponseSchema
>;

export const epicMentionSpecsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionSpecSuggestionSchema),
  }),
);
export type EpicMentionSpecsResponse = z.infer<
  typeof epicMentionSpecsResponseSchema
>;

export const epicMentionTicketsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionTicketSuggestionSchema),
  }),
);
export type EpicMentionTicketsResponse = z.infer<
  typeof epicMentionTicketsResponseSchema
>;

export const epicMentionStoriesResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionStorySuggestionSchema),
  }),
);
export type EpicMentionStoriesResponse = z.infer<
  typeof epicMentionStoriesResponseSchema
>;

export const epicMentionReviewsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionReviewSuggestionSchema),
  }),
);
export type EpicMentionReviewsResponse = z.infer<
  typeof epicMentionReviewsResponseSchema
>;

/**
 * `epic.mentionArtifacts` answers with any artifact kind. Today it serves the
 * kinds the four per-kind methods above do not (html, canvas, file); the
 * discriminated union leaves room for those four to fold into it.
 */
export const epicMentionArtifactsResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(epicMentionArtifactSuggestionSchema),
  }),
);
export type EpicMentionArtifactsResponse = z.infer<
  typeof epicMentionArtifactsResponseSchema
>;

// ─── Collaborator mutation primitives ────────────────────────────────────────
// Moved here from `packages/common/src/clients/cloud-data-client/schemas.ts`
// so these Zod instances are owned by the protocol layer and re-exported
// back to the HTTP-client layer (preserving instance identity).

export const identifierTypeSchema = lazySchema(() =>
  z.enum(["email", "github_handle"]),
);
export type IdentifierType = z.infer<typeof identifierTypeSchema>;

export const collaboratorInviteEntrySchema = lazySchema(() =>
  z.object({
    identifier: z.string(),
    identifierType: identifierTypeSchema,
    role: LatestPermissionRoleSchema,
  }),
);
export type CollaboratorInviteEntry = z.infer<
  typeof collaboratorInviteEntrySchema
>;

export const collaboratorRoleChangeSchema = lazySchema(() =>
  z.object({
    userId: z.string().optional(),
    teamId: z.string().optional(),
    newRole: LatestPermissionRoleSchema,
  }),
);
export type CollaboratorRoleChange = z.infer<
  typeof collaboratorRoleChangeSchema
>;

export const collaboratorRoleUpdateIntentSchema = lazySchema(() =>
  z.enum(["invite", "direct"]),
);
export type CollaboratorRoleUpdateIntent = z.infer<
  typeof collaboratorRoleUpdateIntentSchema
>;

export const userInviteGrantSchema = lazySchema(() =>
  z.object({
    invites: z.array(collaboratorInviteEntrySchema),
  }),
);
export type UserInviteGrant = z.infer<typeof userInviteGrantSchema>;

export const teamShareGrantSchema = lazySchema(() =>
  z.object({
    teamId: z.string(),
    role: LatestPermissionRoleSchema,
  }),
);
export type TeamShareGrant = z.infer<typeof teamShareGrantSchema>;

// ─── Artifact CRUD (epic.createArtifact / deleteArtifact / updateArtifactStatus / renameArtifact) ──

export const createArtifactRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    parentId: z.string().nullable(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    title: z.string(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const createArtifactRequestSchema = lazySchema(() =>
  createArtifactRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type CreateArtifactRequest = z.infer<typeof createArtifactRequestSchema>;

/**
 * The final Records sequence of the batch this call sent that changed the
 * list, whether this call or an earlier attempt at the same batch wrote it.
 * A page whose published revision reaches it contains that change or a newer
 * one for the same field. A deletion covers the artifact and its descendants.
 * Null covers a repeat of a completed write, a delete that finds nothing,
 * other writes that changed nothing, queued writes, and writes on a computer.
 */
const artifactWriteCommittedSequenceSchema = lazySchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
);

export const createArtifactResponseSchema = lazySchema(() =>
  z.object({
    artifactId: z.string(),
  }),
);
export type CreateArtifactResponse = z.infer<
  typeof createArtifactResponseSchema
>;

export const createArtifactResponseSchemaV12 = lazySchema(() =>
  createArtifactResponseSchema.extend({
    committedSeq: artifactWriteCommittedSequenceSchema,
  }),
);

export const deleteArtifactRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactId: z.string(),
  }),
);
export type DeleteArtifactRequest = z.infer<typeof deleteArtifactRequestSchema>;

export const deleteArtifactResponseSchema = lazySchema(() =>
  z.object({ deleted: z.boolean() }),
);
export type DeleteArtifactResponse = z.infer<
  typeof deleteArtifactResponseSchema
>;

export const deleteArtifactResponseSchemaV11 = lazySchema(() =>
  deleteArtifactResponseSchema.extend({
    committedSeq: artifactWriteCommittedSequenceSchema,
  }),
);

// `updateArtifactStatus` is only valid for ticket and story artifacts - specs
// and reviews have no status field.
export const artifactStatusKindSchema = lazySchema(() =>
  z.enum(["ticket", "story"]),
);

export const updateArtifactStatusRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactId: z.string(),
    artifactType: artifactStatusKindSchema,
    status: TicketStatusSchemaPreCancelled,
  }),
);
export type UpdateArtifactStatusRequest = z.infer<
  typeof updateArtifactStatusRequestSchema
>;

export const updateArtifactStatusResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);
export type UpdateArtifactStatusResponse = z.infer<
  typeof updateArtifactStatusResponseSchema
>;

export const updateArtifactStatusResponseSchemaV11 = lazySchema(() =>
  updateArtifactStatusResponseSchema.extend({
    committedSeq: artifactWriteCommittedSequenceSchema,
  }),
);

export const renameArtifactRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactId: z.string(),
    title: z.string(),
  }),
);
export type RenameArtifactRequest = z.infer<typeof renameArtifactRequestSchema>;

export const renameArtifactResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type RenameArtifactResponse = z.infer<
  typeof renameArtifactResponseSchema
>;

export const renameArtifactResponseSchemaV11 = lazySchema(() =>
  renameArtifactResponseSchema.extend({
    committedSeq: artifactWriteCommittedSequenceSchema,
  }),
);

export const reparentArtifactRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactId: z.string(),
    newParentId: z.string().nullable(),
  }),
);
export type ReparentArtifactRequest = z.infer<
  typeof reparentArtifactRequestSchema
>;

export const reparentArtifactResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);
export type ReparentArtifactResponse = z.infer<
  typeof reparentArtifactResponseSchema
>;

export const reparentArtifactResponseSchemaV11 = lazySchema(() =>
  reparentArtifactResponseSchema.extend({
    committedSeq: artifactWriteCommittedSequenceSchema,
  }),
);

// ─── Chat CRUD (epic.createChat / renameChat / deleteChat) ───────────────────

export const createChatForkSourceSchema = lazySchema(() =>
  z.object({
    sourceChatId: z.string(),
    assistantMessageId: z.string(),
    // Legacy wire fields retained on frozen released `epic.createChat` schemas
    // (`released-baseline-surface.json`). Newly constructed assistant-message
    // forks send `null` and `"settled"`, and current hosts settle any pending
    // interview blocks at the fork boundary unconditionally.
    interviewBlockId: z.string().nullish(),
    carriedInterviews: z.enum(["pending", "settled"]).nullish(),
  }),
);
export type CreateChatForkSource = z.infer<typeof createChatForkSourceSchema>;

/**
 * v1.1 fork source: the same precise-boundary shape as v1.0, tagged with an
 * explicit `boundary` discriminant so it can sit in a union beside the new
 * latest-checkpoint variant below. NOT a replacement for
 * {@link createChatForkSourceSchema} - that name stays byte-identical
 * forever, since `epic.createChat@1.0` is already in released hosts (see
 * `epicCreateChatV11`'s own doc in `contracts.ts` for why this is a new
 * minor rather than an in-place edit).
 *
 * Carries the same `sourceOwnerUserId` hint the latest-checkpoint variant
 * below has had since ticket 37, for the CROSS-HOST fork: the target host of
 * a cross-host fork holds no local registry facts about the source chat, so
 * the cloud tier's anti-squatting guard (ticket 34 B2) has nothing to check
 * the resolved publication's owner against and refuses to seed.
 *
 * A HINT, never an authority, with UNLOCK-ONLY semantics: the host prefers
 * its own registry facts and REFUSES the cloud tier outright when the two
 * disagree - the registry outranks the client, and a disagreement is
 * suspicious rather than a tiebreak to resolve. The hint only unlocks the
 * case where the host holds no facts of its own. See
 * `resolveExpectedForkOwner` / `chat-fork-cloud-source.ts`.
 *
 * NULLABLE WITH A `null` DEFAULT, unlike the latest-checkpoint variant: that
 * one was a brand-new arm with no producers to be compatible with, so it can
 * demand the field explicitly. This shape's other producers - every
 * message-level fork the dialog already sends - predate the field, so the
 * default makes an omitting payload parse to the honest `null` instead of
 * failing validation outright. `null` stays the honest value for "the client
 * genuinely does not know who owns this", which must never be fabricated
 * into a guess the host would then trust.
 */
export const createChatForkSourceAssistantBoundarySchema = lazySchema(() =>
  z.object({
    boundary: z.literal("assistantMessage"),
    sourceChatId: z.string(),
    assistantMessageId: z.string(),
    interviewBlockId: z.string().nullish(),
    carriedInterviews: z.enum(["pending", "settled"]).nullish(),
    sourceOwnerUserId: z.string().min(1).nullable().default(null),
  }),
);
export type CreateChatForkSourceAssistantBoundary = z.infer<
  typeof createChatForkSourceAssistantBoundarySchema
>;

/**
 * v1.1's other fork source: fork through the source chat's LATEST available
 * assistant checkpoint, naming only the chat. Exists because a client that
 * cannot READ the source (an unreachable-owner chat viewed through the
 * doc-replica fallback, ticket 34A) cannot name a specific
 * `assistantMessageId` the way the precise-boundary variant requires - it
 * can only say "this chat, whatever it last landed on". The host resolves the
 * boundary itself via `buildLatestCheckpointForkSeed` against the
 * best-available transcript (store first, doc second - see `chat-fork-seed.ts`).
 */
export const createChatForkSourceLatestCheckpointBoundarySchema = lazySchema(
  () =>
    z.object({
      boundary: z.literal("latest"),
      sourceChatId: z.string(),
      /**
       * The owner the CLIENT was showing for this chat when the user clicked
       * Clone (chat-sync-v2 ticket 37).
       *
       * The clone's cloud tier refuses to seed unless the host can check the
       * resolved publication's owner against an expectation it holds locally -
       * the anti-squatting guard from ticket 34 B2, which stops a caller
       * naming somebody else's `chatId` and being handed their transcript.
       * When local registry facts are absent (a post-restart swept chat, a
       * fresh identity) the guard refuses correctly and the clone degrades to
       * settings-only, losing the history. But the client knew the owner all
       * along: it is on the sidebar row / published ref it just rendered.
       *
       * A HINT, never an authority. The host prefers its own registry facts and
       * REFUSES the cloud tier outright when the two disagree - the registry
       * outranks the client, and a disagreement is suspicious rather than a
       * tiebreak to resolve. See `chat-fork-cloud-source.ts`.
       *
       * NULLABLE, NOT OPTIONAL: producers pass it explicitly, and `null` is the
       * honest value for "the client genuinely does not know who owns this" -
       * which must never be fabricated into a guess the host would then trust.
       */
      sourceOwnerUserId: z.string().min(1).nullable(),
    }),
);
export type CreateChatForkSourceLatestCheckpointBoundary = z.infer<
  typeof createChatForkSourceLatestCheckpointBoundarySchema
>;

export const createChatForkSourceSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("boundary", [
    createChatForkSourceAssistantBoundarySchema,
    createChatForkSourceLatestCheckpointBoundarySchema,
  ]),
);
export type CreateChatForkSourceV11 = z.infer<
  typeof createChatForkSourceSchemaV11
>;

export const createChatRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    parentId: z.string().nullable(),
    // Device the chat is bound to. Persisted on the chat artifact so the
    // tab carries its host binding for life (mirrors the
    // `tuiAgentSchema.hostId` contract).
    hostId: z.string(),
    title: z.string(),
    workspaceMode: worktreeBindingWorkspaceModeSchema.optional(),
    // Client-supplied. The host resolver is idempotent on this id.
    chatId: z.string(),
    // Optional per-chat run settings to stamp on the new chat. Existing callers
    // omit this and let the chat start with host defaults; fork creation passes
    // the user's modal-selected provider/model settings.
    settings: chatRunSettingsSchemaPreUltracode.nullable().optional(),
    // Optional intent - when present the host orchestrator resolves it into a
    // local SQLite WorktreeBinding row for this chat before the first
    // chat.subscribe send is processed. Intent only carries mode + entries; the
    // host authors all setup state.
    worktreeIntent: worktreeIntentSchema.nullable().optional(),
    // Optional first message. When present (the landing → epic create flow), the
    // host starts the provider turn immediately after creating the chat, so the
    // ~3s cold-start overlaps the renderer's chat.subscribe round-trip instead of
    // running strictly after it.
    initialMessage: createChatInitialMessageSchema.nullable().optional(),
    // Optional manual fork source. The host copies source chat history through
    // the selected completed assistant message and records a `chat.forked` event
    // for the forked chat's provenance divider.
    forkSource: createChatForkSourceSchema.nullable().optional(),
  }),
);
export type CreateChatRequest = z.infer<typeof createChatRequestSchema>;

/**
 * v1.1 request: `forkSource` widened to the discriminated union above so a
 * caller can name a latest-checkpoint fork alongside the existing precise
 * boundary. Every other field is identical to v1.0.
 */
export const createChatRequestSchemaV11 = lazySchema(() =>
  createChatRequestSchema.extend({
    forkSource: createChatForkSourceSchemaV11.nullable().optional(),
  }),
);
export type CreateChatRequestV11 = z.infer<typeof createChatRequestSchemaV11>;

/**
 * v1.2 request: `initialMessage` re-typed onto the `@1.2` leaf
 * (`attachmentsByHash`) and `deferWorktreeProvisioning` beside it - the same
 * two fields `epic.create@1.2` grows, with the same meanings and the same
 * "absent means false" reading. See `createChatInitialMessageSchemaV12`.
 *
 * DERIVED FROM `createChatRequestSchemaV11`, NOT from the `@1.0` base: `@1.1`'s
 * whole content is the widened `forkSource` union, and extending the base would
 * silently drop it - re-narrowing `epic.createChat@1.2` to the precise-boundary
 * fork shape that `@1.1` exists to widen.
 */
export const createChatRequestSchemaV12 = lazySchema(() =>
  createChatRequestSchemaV11.extend({
    initialMessage: createChatInitialMessageSchemaV12.nullable().optional(),
    deferWorktreeProvisioning: z.boolean().optional(),
  }),
);
export type CreateChatRequestV12 = z.infer<typeof createChatRequestSchemaV12>;

/**
 * v1.3 request: the OpenCode line the new chat is bound to from birth, for
 * "Continue on OpenCode 2". Absent means the chat binds at its first send from
 * the selection then, like every other new chat. A new optional key, so a host
 * below `@1.3` strips it on the within-major re-parse.
 */
export const createChatRequestSchemaV13 = lazySchema(() =>
  createChatRequestSchemaV12.extend({
    opencodeLine: opencodeLineSchema.optional(),
  }),
);
export type CreateChatRequestV13 = z.infer<typeof createChatRequestSchemaV13>;

export const createChatResponseSchema = lazySchema(() =>
  z.object({
    chatId: z.string(),
    // True when the host kicked the provider turn from `initialMessage`. The
    // renderer uses this to skip the redundant `send` frame; `false`/absent means
    // it must fall back to sending the message after chat.subscribe.
    initialTurnStarted: z.boolean().optional(),
  }),
);
export type CreateChatResponse = z.infer<typeof createChatResponseSchema>;

/**
 * `epic.createChat@1.2`'s response - the released body plus a `refusal` key it
 * has never had, over the SAME `@1.2` refusal instance `epic.create@1.2` uses.
 *
 * The two methods now share a failure mode (a hash whose bytes the host cannot
 * find), so they share its vocabulary; a second enum would let the same
 * condition be spelled two ways.
 *
 * The emission rule the released `epic.create` refusal already carries applies
 * here with more force, because `@1.0`/`@1.1` have no `refusal` key AT ALL: a
 * stripped refusal leaves `{ chatId }`, which reads as a chat that was created.
 * So the host emits `refusal` only at negotiated minor >= 2 and throws below
 * it, and a `@1.2` client must read `refusal` BEFORE treating the body as a
 * created chat.
 */
export const createChatResponseSchemaV12 = lazySchema(() =>
  createChatResponseSchema.extend({
    refusal: epicCreateRefusalSchemaV12.optional(),
  }),
);
export type CreateChatResponseV12 = z.infer<typeof createChatResponseSchemaV12>;

export const renameChatRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    title: z.string(),
  }),
);
export type RenameChatRequest = z.infer<typeof renameChatRequestSchema>;

export const renameChatResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type RenameChatResponse = z.infer<typeof renameChatResponseSchema>;

// Persists a chat's run settings (harness/model/profile/…) WITHOUT sending a
// message. Composer selection changes call this so the durable per-chat
// settings — the ones a headless turn (e.g. an incoming agent-to-agent
// message) resolves its provider profile from — never lag behind the UI.
// Optional (non-floor) capability: old hosts fail only this call with
// E_HOST_UNSUPPORTED and the renderer degrades to the legacy
// persist-on-next-send behavior.
//
// `settings` is the wire-strict tuple (every field required, no zod
// defaults): this method is a whole-tuple WYSIWYG replace, and the strict
// schema makes a subset-field "patch" a validation error instead of a silent
// null-clobber of omitted fields. Profile-only changes belong on
// `epic.updateChatProfile` below.
export const updateChatRunSettingsRequestSchemaV13 = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    settings: chatRunSettingsStrictSchema,
  }),
);
export type UpdateChatRunSettingsRequestV13 = z.infer<
  typeof updateChatRunSettingsRequestSchemaV13
>;

export const updateChatRunSettingsResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);
export type UpdateChatRunSettingsResponse = z.infer<
  typeof updateChatRunSettingsResponseSchema
>;

// Narrow, safe-by-construction field update: move a chat onto another
// logged-in profile (subscription) of its CURRENT harness without touching
// the rest of the tuple. The host patches its own authoritative persisted
// record, so callers never rebuild (and possibly stale-patch) the full
// tuple client-side. `null` = the ambient/host login. There is deliberately
// no sibling `epic.updateChatModel`: a model change invalidates the
// reasoning/thinking/tier selection and is only expressible as a full
// reconfigure (`agent.configure` / `epic.updateChatRunSettings`).
// Optional (non-floor) capability: old hosts fail only this call with
// E_HOST_UNSUPPORTED and the renderer degrades to persist-on-next-send.
export const updateChatProfileRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    profileId: z.string().nullable(),
  }),
);
export type UpdateChatProfileRequest = z.infer<
  typeof updateChatProfileRequestSchema
>;

// `updated` is false when the chat has no persisted run settings yet (a
// never-configured chat has no tuple to patch; its first send will stamp
// the composer's full tuple, profile included).
export const updateChatProfileResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);
export type UpdateChatProfileResponse = z.infer<
  typeof updateChatProfileResponseSchema
>;

export const deleteChatRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
  }),
);
export type DeleteChatRequest = z.infer<typeof deleteChatRequestSchema>;

/** Frozen response for released epic.deleteChat@1.0 peers. */
export const deleteChatResponseSchemaV10 = lazySchema(() =>
  z.object({ deleted: z.boolean() }),
);

/**
 * Frozen response for released epic.deleteChat@1.1 peers.
 *
 * Hand-pinned field-for-field rather than derived from the live schema via
 * `.omit()` - a field added to the live shape must not silently leak back into
 * this contract, which is the failure a freeze exists to prevent.
 */
export const deleteChatResponseSchemaV11 = lazySchema(() =>
  z.object({
    deleted: z.boolean(),
    publicationChatId: z.string().nullable(),
  }),
);

/**
 * Which branch the RECEIVING host took for an archive or delete of an agent
 * record (`epic.deleteChat@1.2`, `epic.setChatArchived@1.1`).
 *
 * - `applied`: the host that runs the record enacted the change on its own
 *   record.
 * - `requested`: this host is not the record's owner. It wrote the change to
 *   the cloud row, and the owner finishes it when it is back; viewers see the
 *   cloud value at once.
 *
 * Only the receiving host knows which branch it took. A client must read this
 * field and never infer it from where it routed the call: ownership can move
 * between what the client last saw and what the host holds. A peer on an
 * earlier minor only ever enacts locally, so its answer upgrades to `applied`.
 */
export const agentRecordWriteOutcomeSchema = lazySchema(() =>
  z.enum(["applied", "requested"]),
);

/**
 * On a `requested` answer, the host the answering host filed the request
 * for: the record's owner as the answering host's own copy names it.
 * Ownership can move after the client read the row, so this, not the row the
 * client routed from, is the owner whose record the cloud write changed.
 * Absent on `applied` (the answering host is the owner) and from a peer that
 * predates the field; a client then keys the owner to the record it routed.
 */
export const agentRecordWriteOwnerHostIdSchema = lazySchema(() =>
  z.string().min(1).optional(),
);
export type AgentRecordWriteOutcome = z.infer<
  typeof agentRecordWriteOutcomeSchema
>;

export const deleteChatResponseSchema = lazySchema(() =>
  z.object({
    deleted: z.boolean(),
    // Captured by the owning host before deletion. Null means the peer cannot
    // report publication identity, not that the local id is the cloud id.
    publicationChatId: z.string().nullable(),
    // @1.2: see `agentRecordWriteOutcomeSchema`.
    outcome: agentRecordWriteOutcomeSchema,
    ownerHostId: agentRecordWriteOwnerHostIdSchema,
  }),
);
export type DeleteChatResponse = z.infer<typeof deleteChatResponseSchema>;

/**
 * Deletes a chat and every chat under it, at any depth: a bot with its threads
 * and all their workers, a thread or a worker with the workers under it. A
 * thread belongs to its bot, not to the thread it was started from.
 *
 * The host refuses, and writes nothing, while a chat of the group that it runs
 * itself is working (the message starts with `AGENT_BUSY:`), and when the
 * group holds another bot or a chat of another person.
 */
export const deleteChatGroupRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
  }),
);
export type DeleteChatGroupRequest = z.infer<
  typeof deleteChatGroupRequestSchema
>;

/**
 * The answer is about the NAMED chat, with the meaning each field has in
 * `epic.deleteChat@1.2`: on `requested` its cloud row is deleted, and the host
 * that owns it removes its own copy later. When this request deleted the chat,
 * the rest of the group is durably owed before the answer, and the answering
 * host removes it afterwards, across its restarts. For a chat that was already
 * deleted, the answer says nothing about the chats under it.
 */
export const deleteChatGroupResponseSchema = lazySchema(() =>
  z.object({
    deleted: z.boolean(),
    publicationChatId: z.string().nullable(),
    outcome: agentRecordWriteOutcomeSchema,
    ownerHostId: agentRecordWriteOwnerHostIdSchema,
  }),
);
export type DeleteChatGroupResponse = z.infer<
  typeof deleteChatGroupResponseSchema
>;

// Optional (non-floor) capability: durable host-backed archive toggle. Sets or
// clears `archivedAt` on a single chat OR terminal-agent record, resolved by
// `chatId` (one method keyed by id covers both the `chats` and `tuiAgents`
// maps). Idempotent - archiving an already-archived record, or unarchiving an
// active one, is a no-op. Old hosts lack it; callers get E_HOST_UNSUPPORTED for
// this call only and hide the archive affordance.
export const setChatArchivedRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    // Names either a chat (in `chats`) or a terminal-agent (in `tuiAgents`)
    // record; the host resolves the id across both maps.
    chatId: z.string(),
    archived: z.boolean(),
  }),
);
export type SetChatArchivedRequest = z.infer<
  typeof setChatArchivedRequestSchema
>;

// `updated` is true when the record's `archivedAt` actually changed; false when
// the record was already in the requested state (idempotent no-op) or no record
// matched the id.
/** Frozen response for released epic.setChatArchived@1.0 peers. */
export const setChatArchivedResponseSchemaV10 = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);

export const setChatArchivedResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
    // @1.1: see `agentRecordWriteOutcomeSchema`. On `requested`, `updated`
    // says the cloud write was accepted, not that the flag moved: the cloud
    // route is idempotent and does not report it. A missing record is
    // `RECORD_NOT_FOUND:` on that arm, never `updated: false`.
    outcome: agentRecordWriteOutcomeSchema,
    ownerHostId: agentRecordWriteOwnerHostIdSchema,
  }),
);
export type SetChatArchivedResponse = z.infer<
  typeof setChatArchivedResponseSchema
>;

/**
 * Publication coverage for a chat this host OWNS, asked on demand.
 *
 * The fork dialog needs to know, BEFORE it lets a user fork a chat onto another
 * machine, whether the target will be able to read the transcript at all: a
 * cross-host fork is served from the chat's cloud publication, so a chat that
 * has never been published cannot be pulled, and a boundary the published head
 * does not yet cover would slice against a transcript that stops short of it.
 *
 * Answered from the publisher's own acknowledged receipt rather than from
 * maintained state: no registry-row write path, no outbox interaction, no cloud
 * schema, and no per-chat churn on the record plane.
 *
 * `boundaryMessageId` is the fork boundary the caller intends to use. It is
 * OPTIONAL because the same question is worth asking without one ("is this chat
 * backed up at all?"); when it is absent the host answers `boundaryCovered:
 * null`, which means NOT ASKED and must never be read as "not covered".
 */
export const chatPublicationStateRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    boundaryMessageId: z.string().nullish(),
  }),
);
export type ChatPublicationStateRequest = z.infer<
  typeof chatPublicationStateRequestSchema
>;

/**
 * `boundaryCovered` is decided by MESSAGE IDENTITY, never by clock comparison:
 * it is true iff the UPSERT that carries the named message is at or below the
 * acknowledged receipt's `through_seq` in this host's own op log. That is
 * exact, and it is why no timestamp reasoning exists anywhere in this feature -
 * forked and cloned chats carry foreign-minted timestamps and per-chat
 * timestamps are not monotonic, so a "boundary newer than the watermark" test
 * would be wrong in both directions.
 *
 * UPSERT-ONLY, deliberately. A local removal of the boundary message does NOT
 * make this `false`, and that is the correct answer rather than a gap: coverage
 * asks what a TARGET host could pull from the published head, and an
 * unpublished deletion has not changed that. Answering `false` would tell the
 * user to retry, and retrying is precisely what makes an unpublished removal
 * fail permanently. Do not build "the boundary is gone if it was deleted" on
 * this field - it does not answer that question and is not intended to.
 *
 * `publishedThroughTs` is DISPLAY METADATA ONLY ("backed up as of …"). It must
 * never be gated on. It is nullable because a chat with no acknowledged receipt
 * has no such moment to report.
 *
 * The tri-state on `boundaryCovered` is load-bearing:
 * - `true`  - the boundary is inside the published head.
 * - `false` - it is not, YET. This clears on its own within a publish sweep, so
 *   callers should treat it as retryable rather than terminal.
 * - `null`  - NO ANSWER WAS COMPUTED. Two causes, and `published` is what
 *   distinguishes them: no boundary was named (`published: true`), or the chat
 *   has never been published at all (`published: false`), in which case `null`
 *   comes back even though a boundary WAS named - there is no head to measure
 *   against. So never branch on `boundaryCovered` alone: read `published`
 *   first, which is decisive by itself. A caller that collapses `null` to
 *   `false` blocks a fork on a question that was never answered, and one that
 *   reads `null` as "not asked" mislabels a never-published chat.
 *
 * One deliberate indistinguishability, so a future reader does not treat it as
 * a leak to be fixed: a boundary withheld by fork arbitration reports
 * `{ published: true, boundaryCovered: false }`, exactly like a boundary the
 * sweep has not reached yet. Both are retryable and the client's action is the
 * same, so distinguishing them would leak host-side arbitration state for no
 * behavioural gain. This holds only while the condition really is transient -
 * a lineage that has been SUPERSEDED is not, and reports through `definitive`
 * below rather than hiding here.
 */
export const chatPublicationStateResponseSchema = lazySchema(() =>
  z.object({
    published: z.boolean(),
    boundaryCovered: z.boolean().nullable(),
    publishedThroughTs: z.number().nullable(),
    /**
     * Set when waiting CANNOT change this answer. `null` means the ordinary
     * reading applies and the state may still move on its own.
     *
     * ## Why a separate field rather than more values on the other three
     *
     * Every other answer here is a snapshot of a moving process, and the client
     * polls precisely because it expects movement. Nothing in `published` /
     * `boundaryCovered` can express "stop asking": `published: false` is what a
     * chat mid-first-sweep reports, and it is also what a chat whose publication
     * halted on an unresolvable conflict reports. The client cannot tell them
     * apart, so it re-asks every 30s forever and tells the user "it backs up
     * automatically - try again shortly", which is false and never resolves.
     *
     * A caller MUST stop polling when this is non-null and MUST NOT present the
     * state as transient. Treating an unrecognised reason as terminal-but-
     * unexplained is correct and forward-compatible; treating it as `null` is
     * not, and reintroduces the infinite wait.
     *
     * - `chat-deleted` - the source chat is a tombstone on its own host. It will
     *   not come back, and the fork would be refused anyway.
     * - `lineage-superseded` - this chat lost an arbitrated fork, so its
     *   publications now land under a different cloud identity. The receipt this
     *   host holds describes a row a fork of THIS id will never fetch.
     * - `backup-halted` - publication stopped for a reason the sweep does not
     *   retry within the process lifetime (an unresolvable conflict, an
     *   escalation, an unprovable head). A host restart may clear it; waiting on
     *   this connection will not.
     */
    definitive: z
      .enum(["chat-deleted", "lineage-superseded", "backup-halted"])
      .nullable()
      .default(null),
  }),
);
export type ChatPublicationStateResponse = z.infer<
  typeof chatPublicationStateResponseSchema
>;

// Optional two-phase artifact-image ingest. Prepare validates and retains
// recoverable bytes; finish commits the artifact reference index or aborts.
export const MAX_ARTIFACT_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_ARTIFACT_IMAGE_BASE64_LENGTH =
  4 * Math.ceil(MAX_ARTIFACT_IMAGE_BYTES / 3);
/** `+`, `/`, `0-9`, `A-Z` and `a-z`, by char code. */
function isBase64Digit(code: number): boolean {
  return (
    code === 43 ||
    (code >= 47 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

/**
 * Padded standard base64: whole groups of four digits, the last of which may
 * end in `=` or `==`. One pass over the characters. A regex with a quantified
 * group (`(?:[A-Za-z0-9+/]{4})*`) backtracks per group and overflows V8's
 * regex stack on a few MB, which an image of up to 30 MB reaches.
 */
function isPaddedBase64(value: string): boolean {
  const { length } = value;
  if (length % 4 !== 0) return false;
  let digits = length;
  if (length > 0 && value.charCodeAt(length - 1) === 61) {
    digits = value.charCodeAt(length - 2) === 61 ? length - 2 : length - 1;
  }
  for (let index = 0; index < digits; index += 1) {
    if (!isBase64Digit(value.charCodeAt(index))) return false;
  }
  return true;
}

/**
 * The pattern 1.0 was released with. JSON Schema readers (the released
 * surface, the compat gate) still see it, as metadata; parsing never runs
 * it, since it overflows on a large image (see `isPaddedBase64`).
 */
const RELEASED_ARTIFACT_IMAGE_BASE64_PATTERN =
  "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";

const artifactImageBase64Schema = lazySchema(() =>
  z
    .string()
    .max(MAX_ARTIFACT_IMAGE_BASE64_LENGTH)
    .meta({ pattern: RELEASED_ARTIFACT_IMAGE_BASE64_PATTERN })
    .refine(isPaddedBase64, { message: "Expected padded base64" }),
);

export const prepareArtifactImageRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("bytes"), base64: artifactImageBase64Schema }),
      z.object({ kind: z.literal("remote"), url: z.string().url() }),
    ]),
  }),
);
export type PrepareArtifactImageRequest = z.infer<
  typeof prepareArtifactImageRequestSchema
>;

const artifactImageIngestErrorStateSchema = lazySchema(() =>
  z.enum([
    "invalid-path",
    "blocked-path",
    "consent-required",
    "oversized",
    "invalid-image",
    "not-found",
    "budget-exceeded",
    "io-error",
  ]),
);
export const prepareArtifactImageResponseSchema = lazySchema(() =>
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      operationId: z.string(),
      attachmentHash: imageSha256HexSchema,
      mediaType: supportedImageMediaTypeSchema,
      src: z.string(),
    }),
    z.object({
      ok: z.literal(false),
      state: artifactImageIngestErrorStateSchema,
      message: z.string(),
    }),
  ]),
);
export type PrepareArtifactImageResponse = z.infer<
  typeof prepareArtifactImageResponseSchema
>;

const finishArtifactImageRequestBaseSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactId: z.string(),
    operationId: z.string(),
  }),
);
export const finishArtifactImageRequestSchema = lazySchema(() =>
  z.discriminatedUnion("commit", [
    finishArtifactImageRequestBaseSchema.extend({ commit: z.literal(true) }),
    finishArtifactImageRequestBaseSchema.extend({ commit: z.literal(false) }),
  ]),
);
export type FinishArtifactImageRequest = z.infer<
  typeof finishArtifactImageRequestSchema
>;

export const artifactImageFinishResponseFixtures = {
  commit: {
    committed: { committed: true },
    notYetConverged: { status: "not-yet-converged" },
    unknownOperation: { status: "unknown-operation" },
  },
  abort: {
    aborted: { status: "aborted" },
    unknownOperation: { status: "unknown-operation" },
  },
} as const;

export const commitArtifactImageResponseSchema = lazySchema(() =>
  z.union([
    z.object({
      committed: z.literal(
        artifactImageFinishResponseFixtures.commit.committed.committed,
      ),
    }),
    z.object({
      status: z.literal(
        artifactImageFinishResponseFixtures.commit.notYetConverged.status,
      ),
    }),
    z.object({
      status: z.literal(
        artifactImageFinishResponseFixtures.commit.unknownOperation.status,
      ),
    }),
  ]),
);
export type CommitArtifactImageResponse = z.infer<
  typeof commitArtifactImageResponseSchema
>;

export const abortArtifactImageResponseSchema = lazySchema(() =>
  z.union([
    z.object({
      status: z.literal(
        artifactImageFinishResponseFixtures.abort.aborted.status,
      ),
    }),
    z.object({
      status: z.literal(
        artifactImageFinishResponseFixtures.abort.unknownOperation.status,
      ),
    }),
  ]),
);
export type AbortArtifactImageResponse = z.infer<
  typeof abortArtifactImageResponseSchema
>;

export const finishArtifactImageResponseSchema = lazySchema(() =>
  z.union([
    commitArtifactImageResponseSchema,
    abortArtifactImageResponseSchema,
  ]),
);
export type FinishArtifactImageResponse = z.infer<
  typeof finishArtifactImageResponseSchema
>;

export const reparentChatRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    newParentId: z.string().nullable(),
  }),
);
export const reparentChatRequestSchema = lazySchema(() =>
  z.object({
    threadAction: z.enum(["move", "promote"]).optional(),
    epicId: z.string(),
    chatId: z.string(),
    newParentId: z.string().nullable(),
  }),
);
export type ReparentChatRequest = z.infer<typeof reparentChatRequestSchema>;

export const reparentChatResponseSchema = lazySchema(() =>
  z.object({ updated: z.boolean() }),
);
export type ReparentChatResponse = z.infer<typeof reparentChatResponseSchema>;

// ─── Collaborator mutations (epic.grantAccess / batchUpdateRoles / revokeCollaborator) ──
// All three requests use an `{ epicId, input }` wrapper. Grant and revoke use
// a discriminated union on `kind` ("users" | "team"); batch-update uses a flat
// changes array. Responses carry `listEpicCollaboratorsResponseSchema`, so the
// caller always gets a fresh collaborator list back.

export const grantAccessInputSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("users"),
      invites: z.array(collaboratorInviteEntrySchema),
    }),
    z.object({
      kind: z.literal("team"),
      teamId: z.string(),
      role: LatestPermissionRoleSchema,
    }),
  ]),
);
export type GrantAccessInput = z.infer<typeof grantAccessInputSchema>;

export const grantEpicAccessRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    input: grantAccessInputSchema,
  }),
);
export type GrantEpicAccessRequest = z.infer<
  typeof grantEpicAccessRequestSchema
>;

export const grantEpicAccessResponseSchema =
  listEpicCollaboratorsResponseSchema;

/**
 * `epic.grantAccess@1.3`: the list, and for a `users` grant
 * `missedInviteIndices`, the positions in `input.invites` that match no
 * account. Every other position was granted, whatever the list beside it says:
 * that list can be unavailable or lack a row. Nothing is granted or sent for a
 * missed position.
 *
 * Absent on a `team` grant, from a peer or cloud that predates it, and when
 * the cloud could not account for every entry. The list is then all there is
 * to go by, and a missing row does not prove a missing account.
 */
export const grantEpicAccessResponseSchemaV13 = lazySchema(() =>
  grantEpicAccessResponseSchema.extend({
    missedInviteIndices: z.array(z.number().int().nonnegative()).optional(),
  }),
);
export type GrantEpicAccessResponse = z.infer<
  typeof grantEpicAccessResponseSchemaV13
>;

export const batchUpdateRolesInputSchema = lazySchema(() =>
  z.object({
    changes: z.array(collaboratorRoleChangeSchema),
    intent: collaboratorRoleUpdateIntentSchema.optional(),
  }),
);
export type BatchUpdateRolesInput = z.infer<typeof batchUpdateRolesInputSchema>;

export const batchUpdateEpicRolesRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    input: batchUpdateRolesInputSchema,
  }),
);
export type BatchUpdateEpicRolesRequest = z.infer<
  typeof batchUpdateEpicRolesRequestSchema
>;

export const batchUpdateEpicRolesResponseSchema =
  listEpicCollaboratorsResponseSchema;
export type BatchUpdateEpicRolesResponse = z.infer<
  typeof batchUpdateEpicRolesResponseSchema
>;

export const revokeInputSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("users"), userId: z.string() }),
    z.object({ kind: z.literal("team"), teamId: z.string() }),
  ]),
);
export type RevokeInput = z.infer<typeof revokeInputSchema>;

export const revokeEpicCollaboratorRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    input: revokeInputSchema,
  }),
);
export type RevokeEpicCollaboratorRequest = z.infer<
  typeof revokeEpicCollaboratorRequestSchema
>;

export const revokeEpicCollaboratorResponseSchema =
  listEpicCollaboratorsResponseSchema;
export type RevokeEpicCollaboratorResponse = z.infer<
  typeof revokeEpicCollaboratorResponseSchema
>;

// ─── Artifact sharing (epic.getArtifactShare / updateArtifactShare) ──────────
// One artifact, read-only, for people outside its task. The answer's `audience`
// says who a link opens for:
// - `personal`: whoever the task's owner lets in, by a public link and by
//   invited email addresses;
// - `team`: signed-in members who can already read the task. Nothing to change;
// - `none`: `reason` says why there is nothing to offer. An update that answers
//   it changed nothing.

export const getArtifactShareRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
);
export type GetArtifactShareRequest = z.infer<
  typeof getArtifactShareRequestSchema
>;

export const updateArtifactShareRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    /**
     * `rotate` replaces a link that is on, so the old one stops working, and
     * leaves one that is off as it is. Null changes nothing.
     */
    publicLink: z.enum(["on", "off", "rotate"]).nullable(),
    /** Null changes nothing. */
    commentingEnabled: z.boolean().nullable(),
    /**
     * Each address not yet invited is sent an email, unless it had one about
     * this artifact in the last 24 hours or the caller has reached the daily
     * limit. It is invited either way.
     */
    addInvites: z.array(z.string()),
    /** Applied before `addInvites`. */
    removeInvites: z.array(z.string()),
  }),
);
export type UpdateArtifactShareRequest = z.infer<
  typeof updateArtifactShareRequestSchema
>;

const personalArtifactShareSchema = lazySchema(() =>
  z.object({
    audience: z.literal("personal"),
    /** False where the cloud cannot make public links at all. */
    publicLinkAvailable: z.boolean(),
    /** Null while the public link is off, or not available. */
    publicUrl: z.string().nullable(),
    /**
     * Where an invited person reads it, once signed in. It carries no token.
     * Absent when the cloud does not say.
     */
    url: z.string().optional(),
    commentingEnabled: z.boolean(),
    invites: z.array(
      z.object({
        /** As it was typed. */
        email: z.string(),
        invitedAt: z.number().int().nonnegative(),
      }),
    ),
  }),
);
export type PersonalArtifactShare = z.infer<typeof personalArtifactShareSchema>;

const artifactShareUnavailableReasonSchema = lazySchema(() =>
  z.enum([
    /** The caller can open the personal task and does not own it. */
    "not-owner",
    /** The task has no such artifact, or it was deleted. */
    "artifact-missing",
    /** This kind of artifact cannot be shared. */
    "kind-unsupported",
  ]),
);

export const getArtifactShareResponseSchema = lazySchema(() =>
  z.discriminatedUnion("audience", [
    personalArtifactShareSchema,
    z.object({ audience: z.literal("team"), url: z.string() }),
    z.object({
      audience: z.literal("none"),
      reason: artifactShareUnavailableReasonSchema,
    }),
  ]),
);
export type GetArtifactShareResponse = z.infer<
  typeof getArtifactShareResponseSchema
>;

export const updateArtifactShareResponseSchema = lazySchema(() =>
  z.discriminatedUnion("audience", [
    personalArtifactShareSchema.extend({
      /**
       * How many addresses this change invited without an email because the
       * caller has reached the daily limit. Absent when the cloud does not say.
       */
      invitesNotEmailed: z.number().int().nonnegative().optional(),
    }),
    z.object({
      audience: z.literal("none"),
      reason: z.enum([
        ...artifactShareUnavailableReasonSchema.options,
        /** A team task's link has no settings. */
        "team-task",
      ]),
    }),
  ]),
);
export type UpdateArtifactShareResponse = z.infer<
  typeof updateArtifactShareResponseSchema
>;

export const createCommentThreadRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    content: LatestJsonContentSchema,
    quotedText: z.string(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const createCommentThreadRequestSchemaPreAnchor = lazySchema(() =>
  createCommentThreadRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
/** Durable HTML/canvas anchors; offsets refer to normalized element text. */
export const commentAnchorSchemaPreCanvasPoint = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("artifact") }),
    z.object({
      kind: z.literal("element"),
      artboard: z.string(),
      elementId: z.string(),
      label: z.string(),
    }),
    z
      .object({
        kind: z.literal("text"),
        artboard: z.string(),
        elementId: z.string(),
        startOffset: z.number().int().nonnegative(),
        endOffset: z.number().int().nonnegative(),
        label: z.string(),
      })
      .refine((anchor) => anchor.endOffset >= anchor.startOffset, {
        message: "Text anchor end must not precede its start",
        path: ["endOffset"],
      }),
  ]),
);
const elementAnchorSchema = lazySchema(() =>
  z.object({
    kind: z.literal("element"),
    artboard: z.string(),
    elementId: z.string(),
    label: z.string(),
  }),
);
const textAnchorSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("text"),
      artboard: z.string(),
      elementId: z.string(),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().nonnegative(),
      label: z.string(),
    })
    .refine((anchor) => anchor.endOffset >= anchor.startOffset, {
      message: "Text anchor end must not precede its start",
      path: ["endOffset"],
    }),
);
const canvasPointAnchorSchemaPreNoteId = lazySchema(() =>
  z.object({
    kind: z.literal("canvas-point"),
    page: z.string(),
    x: z.number().finite(),
    y: z.number().finite(),
    label: z.string(),
  }),
);
/**
 * `noteId` is the drawn item the comment is on: its key under `notes` in the
 * canvas's layout. `x` and `y` stay the spot that was clicked, which is all a
 * reader without the item, or without this field, has to go by.
 */
const canvasPointAnchorSchemaPreBoardSpot = lazySchema(() =>
  canvasPointAnchorSchemaPreNoteId.extend({ noteId: z.string().optional() }),
);
/**
 * A spot on a board: its key under `boards` in the canvas's layout, and the
 * offset from its top left corner, so that the spot moves with the board. `x`
 * and `y` stay the spot that was clicked, for a reader without these fields.
 */
const boardSpotShape = {
  board: z.string().optional(),
  boardX: z.number().finite().optional(),
  boardY: z.number().finite().optional(),
};
/**
 * 1.3 adds `canvas-point`: a spot pinned on a canvas page outside every
 * board, in canvas-space coordinates. 1.2 keeps its frozen anchor union.
 */
const commentAnchorSchemaPreNoteId = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("artifact") }),
    canvasPointAnchorSchemaPreNoteId,
    elementAnchorSchema,
    textAnchorSchema,
  ]),
);
/** The words on each side of a quote, "" at an end of the page. */
const besideQuoteShape = {
  before: z.string().optional(),
  after: z.string().optional(),
};
/**
 * The anchor a thread stores, with the drawn item or board a point is on. A comment on
 * no element can name the HTML page it is about as `artboard`. With the words
 * beside its quote it is marked there, for as long as the page has them once.
 */
export const commentAnchorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("artifact"),
      artboard: z.string().optional(),
      ...besideQuoteShape,
    }),
    canvasPointAnchorSchemaPreBoardSpot.extend(boardSpotShape),
    elementAnchorSchema,
    textAnchorSchema,
  ]),
);
export type CommentAnchor = z.infer<typeof commentAnchorSchema>;

/** 1.2 adds anchors; negotiation keeps anchored writes off older hosts. */
export const createCommentThreadRequestSchemaPreCanvasPoint = lazySchema(() =>
  createCommentThreadRequestSchemaPreAnchor.extend({
    anchor: commentAnchorSchemaPreCanvasPoint.optional(),
  }),
);
/** 1.3 adds the canvas-point anchor; 1.2 keeps its frozen union. */
export const createCommentThreadRequestSchemaPreIds = lazySchema(() =>
  createCommentThreadRequestSchemaPreAnchor.extend({
    anchor: commentAnchorSchemaPreNoteId.optional(),
  }),
);

const commentClientIdSchema = lazySchema(() => z.uuid());

/**
 * Writes `anchor.elementId` as the `data-tid` of the element at this position,
 * in the same call as the comment. The position is read against the board
 * bytes that hash to `servedSha256`.
 */
export const commentAnchorInsertSchema = lazySchema(() =>
  z.object({
    boardPath: artifactManifestPathSchema,
    servedSha256: z.string().regex(/^[0-9a-f]{64}$/),
    startTagOffset: z.number().int().nonnegative(),
    tagName: z.string().min(1),
  }),
);
export type CommentAnchorInsert = z.infer<typeof commentAnchorInsertSchema>;

/** An id that is already in the board may have any form; one to be written is a UUID. */
function insertedElementIdIsUuid(anchor: {
  readonly elementId: string;
  readonly insert?: CommentAnchorInsert | undefined;
}): boolean {
  return (
    anchor.insert === undefined ||
    commentClientIdSchema.safeParse(anchor.elementId).success
  );
}
const INSERTED_ELEMENT_ID_ISSUE = {
  message: "An element id to insert must be a UUID",
  path: ["elementId"],
};

/** The comment points at `artboard`, so its id is written there and nowhere else. */
function insertIsOnAnchorBoard(anchor: {
  readonly artboard: string;
  readonly insert?: CommentAnchorInsert | undefined;
}): boolean {
  return (
    anchor.insert === undefined || anchor.insert.boardPath === anchor.artboard
  );
}
const INSERT_BOARD_ISSUE = {
  message: "An element id must be inserted in the board the anchor names",
  path: ["insert", "boardPath"],
};

const insertableElementAnchorSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("element"),
      artboard: z.string(),
      elementId: z.string(),
      label: z.string(),
      insert: commentAnchorInsertSchema.optional(),
    })
    .refine(insertedElementIdIsUuid, INSERTED_ELEMENT_ID_ISSUE)
    .refine(insertIsOnAnchorBoard, INSERT_BOARD_ISSUE),
);
const insertableTextAnchorSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("text"),
      artboard: z.string(),
      elementId: z.string(),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().nonnegative(),
      label: z.string(),
      insert: commentAnchorInsertSchema.optional(),
    })
    .refine((anchor) => anchor.endOffset >= anchor.startOffset, {
      message: "Text anchor end must not precede its start",
      path: ["endOffset"],
    })
    .refine(insertedElementIdIsUuid, INSERTED_ELEMENT_ID_ISSUE)
    .refine(insertIsOnAnchorBoard, INSERT_BOARD_ISSUE),
);
/** The anchor a 1.4 create sends; 1.5 adds the drawn item a point is on. */
const createCommentThreadAnchorSchemaPreNoteId = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("artifact") }),
    canvasPointAnchorSchemaPreNoteId,
    insertableElementAnchorSchema,
    insertableTextAnchorSchema,
  ]),
);
/**
 * The anchor a create sends: {@link commentAnchorSchema} plus `insert`, and
 * without the places that only a comment from the shared page has.
 * `insert` is an instruction for the call, never part of the stored anchor.
 */
export const createCommentThreadAnchorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("artifact") }),
    canvasPointAnchorSchemaPreBoardSpot,
    insertableElementAnchorSchema,
    insertableTextAnchorSchema,
  ]),
);
export type CreateCommentThreadAnchor = z.infer<
  typeof createCommentThreadAnchorSchema
>;

function insertHasIds(request: {
  readonly anchor?: CreateCommentThreadAnchor | undefined;
  readonly ids?: object | undefined;
}): boolean {
  const { anchor, ids } = request;
  return (
    ids !== undefined ||
    anchor === undefined ||
    !("insert" in anchor) ||
    anchor.insert === undefined
  );
}

const createCommentIdsSchema = lazySchema(() =>
  z.object({
    threadId: commentClientIdSchema,
    commentId: commentClientIdSchema,
  }),
);
const INSERT_IDS_ISSUE = {
  message: "Inserting an element id needs the caller's ids",
  path: ["ids"],
};
/**
 * 1.4 lets the caller choose the thread and comment ids, which make a repeated
 * create of the same comment write nothing, and insert the element's id.
 * `insert` is refused without `ids`: a create that writes the page must be one
 * its repeat can be matched to.
 */
export const createCommentThreadRequestSchemaPreNoteId = lazySchema(() =>
  createCommentThreadRequestSchemaPreAnchor
    .extend({
      anchor: createCommentThreadAnchorSchemaPreNoteId.optional(),
      ids: createCommentIdsSchema.optional(),
    })
    .refine(insertHasIds, INSERT_IDS_ISSUE),
);
/** 1.5 adds the drawn item a canvas-point anchor is on; 1.4 stays frozen. */
export const createCommentThreadRequestSchema = lazySchema(() =>
  createCommentThreadRequestSchemaPreAnchor
    .extend({
      anchor: createCommentThreadAnchorSchema.optional(),
      ids: createCommentIdsSchema.optional(),
    })
    .refine(insertHasIds, INSERT_IDS_ISSUE),
);
export type CreateCommentThreadRequest = z.infer<
  typeof createCommentThreadRequestSchema
>;

export const createCommentThreadResponseSchemaPreIds = lazySchema(() =>
  z.object({
    threadId: z.string(),
  }),
);
/**
 * 1.4 names the comment. `board` is present when this call inserted the
 * element's id, with the hash of the board it wrote.
 */
export const createCommentThreadResponseSchema = lazySchema(() =>
  createCommentThreadResponseSchemaPreIds.extend({
    /** Empty when the peer is below 1.4 and did not report it. */
    commentId: z.string(),
    board: z
      .object({ sha256After: z.string().regex(/^[0-9a-f]{64}$/) })
      .optional(),
  }),
);
export type CreateCommentThreadResponse = z.infer<
  typeof createCommentThreadResponseSchema
>;

export const replyToCommentThreadRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    threadId: z.string(),
    content: LatestJsonContentSchema,
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const replyToCommentThreadRequestSchema = lazySchema(() =>
  replyToCommentThreadRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type ReplyToCommentThreadRequest = z.infer<
  typeof replyToCommentThreadRequestSchema
>;

export const replyToCommentThreadResponseSchema = lazySchema(() =>
  z.object({
    ok: z.literal(true),
  }),
);
export type ReplyToCommentThreadResponse = z.infer<
  typeof replyToCommentThreadResponseSchema
>;

export const editCommentRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    threadId: z.string(),
    commentId: z.string(),
    content: LatestJsonContentSchema,
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const editCommentRequestSchema = lazySchema(() =>
  editCommentRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type EditCommentRequest = z.infer<typeof editCommentRequestSchema>;

export const editCommentResponseSchema = lazySchema(() =>
  z.object({ ok: z.literal(true) }),
);
export type EditCommentResponse = z.infer<typeof editCommentResponseSchema>;

export const deleteCommentRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    threadId: z.string(),
    commentId: z.string(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const deleteCommentRequestSchema = lazySchema(() =>
  deleteCommentRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type DeleteCommentRequest = z.infer<typeof deleteCommentRequestSchema>;

export const deleteCommentResponseSchema = lazySchema(() =>
  z.object({ ok: z.literal(true) }),
);
export type DeleteCommentResponse = z.infer<typeof deleteCommentResponseSchema>;

export const setCommentThreadResolvedRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    threadId: z.string(),
    resolved: z.boolean(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const setCommentThreadResolvedRequestSchema = lazySchema(() =>
  setCommentThreadResolvedRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type SetCommentThreadResolvedRequest = z.infer<
  typeof setCommentThreadResolvedRequestSchema
>;

export const setCommentThreadResolvedResponseSchema = lazySchema(() =>
  z.object({
    ok: z.literal(true),
  }),
);
export type SetCommentThreadResolvedResponse = z.infer<
  typeof setCommentThreadResolvedResponseSchema
>;

export const deleteCommentThreadRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    threadId: z.string(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const deleteCommentThreadRequestSchema = lazySchema(() =>
  deleteCommentThreadRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type DeleteCommentThreadRequest = z.infer<
  typeof deleteCommentThreadRequestSchema
>;

export const deleteCommentThreadResponseSchema = lazySchema(() =>
  z.object({
    ok: z.literal(true),
  }),
);
export type DeleteCommentThreadResponse = z.infer<
  typeof deleteCommentThreadResponseSchema
>;

// Mirror of `clients/shared/collaboration/comment.ts` types - kept in
// the protocol layer so the host read RPC and gui-app deserialize through
// the same zod instances. The shared TS interfaces re-export this type so
// consumers continue to import from `@traycer/host/collaboration`.

export const commentUserSchema = lazySchema(() =>
  z.object({
    userId: z.string(),
    fallbackHandle: z.string().nullable(),
  }),
);

export const commentEntrySchema = lazySchema(() =>
  z.object({
    commentId: z.string(),
    content: LatestJsonContentSchema,
    createdAt: z.number(),
    updatedAt: z.number().nullable(),
    author: commentUserSchema,
  }),
);

export const commentThreadDataSchemaPreAnchor = lazySchema(() =>
  z.object({
    createdByUserId: z.string(),
    createdByHandle: z.string().nullable().optional(),
    quotedText: z.string().optional(),
  }),
);

export const commentThreadDataSchemaPreCanvasPoint = lazySchema(() =>
  commentThreadDataSchemaPreAnchor.extend({
    anchorKind: z.enum(["artifact", "element", "text"]).optional(),
    artboard: z.string().optional(),
    elementId: z.string().optional(),
    startOffset: z.number().int().nonnegative().optional(),
    endOffset: z.number().int().nonnegative().optional(),
    label: z.string().optional(),
  }),
);
/** 1.3 adds the canvas-point anchor kind; 1.2 keeps its frozen enum. */
const commentThreadDataSchemaPreNoteId = lazySchema(() =>
  commentThreadDataSchemaPreCanvasPoint.extend({
    anchorKind: z
      .enum(["artifact", "canvas-point", "element", "text"])
      .optional(),
    /** A canvas-point anchor's page and canvas-space position. */
    page: z.string().optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  }),
);
/** 1.4 adds the drawn item a canvas-point anchor is on; 1.3 stays frozen. */
const commentThreadDataSchemaPreBesideQuote = lazySchema(() =>
  commentThreadDataSchemaPreNoteId.extend({ noteId: z.string().optional() }),
);
/** 1.5 adds the words beside the quote of an artifact anchor; 1.4 stays frozen. */
const commentThreadDataSchemaPreBoardSpot = lazySchema(() =>
  commentThreadDataSchemaPreBesideQuote.extend(besideQuoteShape),
);
/** 1.6 adds the board a canvas-point anchor is on; 1.5 stays frozen. */
export const commentThreadDataSchema = lazySchema(() =>
  commentThreadDataSchemaPreBoardSpot.extend(boardSpotShape),
);

export const commentThreadWireSchemaPreAnchor = lazySchema(() =>
  z.object({
    threadId: z.string(),
    resolved: z.boolean(),
    createdAt: z.number(),
    comments: z.array(commentEntrySchema),
    data: commentThreadDataSchemaPreAnchor,
  }),
);
export const commentThreadWireSchemaPreCanvasPoint = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({
    data: commentThreadDataSchemaPreCanvasPoint,
  }),
);
export const commentThreadWireSchemaPreNoteId = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({
    data: commentThreadDataSchemaPreNoteId,
  }),
);
export const commentThreadWireSchemaPreBesideQuote = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({
    data: commentThreadDataSchemaPreBesideQuote,
  }),
);
export const commentThreadWireSchemaPreBoardSpot = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({
    data: commentThreadDataSchemaPreBoardSpot,
  }),
);
export const commentThreadWireSchema = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({ data: commentThreadDataSchema }),
);
export type CommentThreadWire = z.infer<typeof commentThreadWireSchema>;

export const listCommentThreadsRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    artifactType: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const listCommentThreadsRequestSchema = lazySchema(() =>
  listCommentThreadsRequestSchemaPreHtml.extend({
    artifactType: latestEpicArtifactKindSchema,
  }),
);
export type ListCommentThreadsRequest = z.infer<
  typeof listCommentThreadsRequestSchema
>;

export const listCommentThreadsResponseSchemaPreAnchor = lazySchema(() =>
  z.object({
    threads: z.array(commentThreadWireSchemaPreAnchor),
  }),
);
export const listCommentThreadsResponseSchemaPreCanvasPoint = lazySchema(() =>
  listCommentThreadsResponseSchemaPreAnchor.extend({
    threads: z.array(commentThreadWireSchemaPreCanvasPoint),
  }),
);
/** 1.3 adds the canvas-point anchor kind; 1.2 keeps its frozen enum. */
export const listCommentThreadsResponseSchemaPreNoteId = lazySchema(() =>
  listCommentThreadsResponseSchemaPreAnchor.extend({
    threads: z.array(commentThreadWireSchemaPreNoteId),
  }),
);
/** 1.4 adds the drawn item a canvas-point anchor is on; 1.3 stays frozen. */
export const listCommentThreadsResponseSchemaPreBesideQuote = lazySchema(() =>
  listCommentThreadsResponseSchemaPreAnchor.extend({
    threads: z.array(commentThreadWireSchemaPreBesideQuote),
  }),
);
/** 1.5 adds the words beside the quote of an artifact anchor; 1.4 stays frozen. */
export const listCommentThreadsResponseSchemaPreBoardSpot = lazySchema(() =>
  listCommentThreadsResponseSchemaPreAnchor.extend({
    threads: z.array(commentThreadWireSchemaPreBoardSpot),
  }),
);
/** 1.6 adds the board a canvas-point anchor is on; 1.5 stays frozen. */
export const listCommentThreadsResponseSchema = lazySchema(() =>
  listCommentThreadsResponseSchemaPreAnchor.extend({
    threads: z.array(commentThreadWireSchema),
  }),
);
export type ListCommentThreadsResponse = z.infer<
  typeof listCommentThreadsResponseSchema
>;

// ─── Resolve artifact by path (epic.resolveArtifactByPath@1.0 wire shape) ────
// Read-only RPC mapping an artifact `index.md` filesystem path to its stable
// `{ artifactId, kind }`. `filePath` is an ABSOLUTE path that may have been
// authored on another machine/user (a different home prefix); the daemon
// resolver locates the `epics/<epicId>/artifacts/<chain>/index.md` subsequence
// structurally, so resolution is independent of the local disk root. A `null`
// response means "not an artifact / not yet minted / unresolved chain" - the
// GUI degrades to opening the raw file as a workspace-file preview.

export const resolveArtifactByPathRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    filePath: z.string(),
  }),
);
export type ResolveArtifactByPathRequest = z.infer<
  typeof resolveArtifactByPathRequestSchema
>;

export const resolveArtifactByPathResultSchemaPreHtml = lazySchema(() =>
  z.object({
    artifactId: z.string(),
    kind: EpicArtifactKindSchemaPreHtml,
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const resolveArtifactByPathResultSchema = lazySchema(() =>
  resolveArtifactByPathResultSchemaPreHtml.extend({
    kind: latestEpicArtifactKindSchema,
  }),
);
export type ResolveArtifactByPathResult = z.infer<
  typeof resolveArtifactByPathResultSchema
>;

// `artifact` is `null` for "not an artifact / not yet minted / unresolved
// chain". The wrapper object is intentional: the versioned-RPC fingerprint
// rejects a top-level nullable response, so the nullable lives on a field
// (mirroring `epicLightWithPermissionSchema.light`).
export const resolveArtifactByPathResponseSchemaPreHtml = lazySchema(() =>
  z.object({
    artifact: resolveArtifactByPathResultSchemaPreHtml.nullable(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const resolveArtifactByPathResponseSchema = lazySchema(() =>
  resolveArtifactByPathResponseSchemaPreHtml.extend({
    artifact: resolveArtifactByPathResultSchema.nullable(),
  }),
);
export type ResolveArtifactByPathResponse = z.infer<
  typeof resolveArtifactByPathResponseSchema
>;

// ─── Search artifacts (epic.searchArtifacts@1.0 wire shape) ──────────────────
// Epic-scoped artifact search. `epicId` is ALWAYS required: the protocol cannot
// represent an omitted epic, an "all epics" sentinel, or a cross-epic scope, so
// artifact search can never grow into a cloud-wide index (search decision log,
// "Context-derived search scope"). `fields` selects which of title / relative
// path / Markdown body are searched; title/path are Fuse-ranked over authoritative
// artifact metadata, body is ripgrep-matched over the epic's on-disk Markdown
// mirror. All paths returned are RELATIVE to the epic's artifact root - a
// host-absolute path is never exposed.

/** Which of the artifact's searchable surfaces a query is run against. */
export const searchArtifactsFieldsSchema = lazySchema(() =>
  z.object({
    title: z.boolean(),
    path: z.boolean(),
    body: z.boolean(),
  }),
);
export type SearchArtifactsFields = z.infer<typeof searchArtifactsFieldsSchema>;

/**
 * Server-side filters composed with the query. `kinds`/`statuses` restrict by
 * artifact metadata; `subtreePath` restricts to a subtree of the artifact tree,
 * expressed as a POSIX path RELATIVE to the epic artifact root (never an
 * absolute filesystem root - the host derives and authorizes the real root
 * internally). A `null` field means "no restriction on this axis".
 */
export const searchArtifactsFiltersSchemaPreHtml = lazySchema(() =>
  z.object({
    kinds: z.array(EpicArtifactKindSchemaPreHtml).nullable(),
    statuses: z.array(z.number().int()).nullable(),
    subtreePath: z
      .string()
      .min(1)
      .refine(
        (path) =>
          !path.startsWith("/") &&
          path
            .split("/")
            .every(
              (segment) =>
                segment !== "" && segment !== "." && segment !== "..",
            ),
        "subtreePath must be a non-empty relative POSIX path without traversal",
      )
      .nullable(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const searchArtifactsFiltersSchema = lazySchema(() =>
  searchArtifactsFiltersSchemaPreHtml.extend({
    kinds: z.array(latestEpicArtifactKindSchema).nullable(),
  }),
);
export type SearchArtifactsFilters = z.infer<
  typeof searchArtifactsFiltersSchema
>;

export const searchArtifactsRequestSchemaPreHtml = lazySchema(() =>
  z.object({
    epicId: z.string(),
    query: z.string(),
    fields: searchArtifactsFieldsSchema,
    filters: searchArtifactsFiltersSchemaPreHtml,
    limit: z.number().int().min(1).max(1_000),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const searchArtifactsRequestSchema = lazySchema(() =>
  searchArtifactsRequestSchemaPreHtml.extend({
    filters: searchArtifactsFiltersSchema,
  }),
);
export type SearchArtifactsRequest = z.infer<
  typeof searchArtifactsRequestSchema
>;

/** Which surface produced a hit. A hit may carry more than one source. */
export const searchArtifactMatchSourceSchema = lazySchema(() =>
  z.enum(["title", "path", "body"]),
);
export type SearchArtifactMatchSource = z.infer<
  typeof searchArtifactMatchSourceSchema
>;

/**
 * Maximum size, in UTF-8 bytes, of a single {@link searchArtifactSnippetSchema}
 * `text`. The host enforces this bound (ripgrep's `--max-columns` does NOT bound
 * the JSON `lines.text` payload), truncating on a UTF-8 character boundary and
 * clamping/dropping highlight ranges so every returned range still addresses the
 * returned text. Bounds response weight against a pathological single-line body.
 */
export const SEARCH_ARTIFACT_SNIPPET_MAX_BYTES = SEARCH_TEXT_PREVIEW_MAX_BYTES;

/**
 * One body-match line. `ranges` are BYTE offsets into the UTF-8 encoding of
 * `text` (ripgrep submatch offsets), not UTF-16/JS string indices, so a
 * consumer that wants character indices converts deliberately. `text` is bounded
 * to {@link SEARCH_ARTIFACT_SNIPPET_MAX_BYTES} bytes host-side; a highlight for a
 * match past that bound is dropped rather than pointing outside `text`.
 */
export const searchArtifactSnippetSchema = lazySchema(() =>
  z.object({
    lineNumber: z.number().int().positive(),
    text: z.string(),
    ranges: z.array(searchTextPreviewRangeSchema),
  }),
);
export type SearchArtifactSnippet = z.infer<typeof searchArtifactSnippetSchema>;

/**
 * One ranked artifact hit. `artifactId`/`kind`/`title` are authoritative
 * (resolved against the epic's Y.Doc index, so a stale disk entry for a deleted
 * artifact never appears); `status` is read from the trusted disk mirror.
 * `relativePath` and `breadcrumb` are relative to the epic artifact root. The
 * hit is NOT authoritative for opening: the caller re-resolves the path through
 * the existing `epic.resolveArtifactByPath` route so a stale disk result cannot
 * mutate or resurrect deleted state.
 */
export const searchArtifactHitSchemaPreHtml = lazySchema(() =>
  z.object({
    artifactId: z.string(),
    kind: EpicArtifactKindSchemaPreHtml,
    title: z.string(),
    status: z.number().int().nullable(),
    relativePath: z.string(),
    breadcrumb: z.array(z.string()),
    sources: z.array(searchArtifactMatchSourceSchema),
    score: z.number(),
    snippets: z.array(searchArtifactSnippetSchema),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const searchArtifactHitSchema = lazySchema(() =>
  searchArtifactHitSchemaPreHtml.extend({
    kind: latestEpicArtifactKindSchema,
  }),
);
export type SearchArtifactHit = z.infer<typeof searchArtifactHitSchema>;

/**
 * `ready` = the mirror was searched (an empty `results` is a legitimate
 * zero-match). `mirror-unavailable` = the epic's on-disk mirror does not exist
 * yet / is not a directory - a DISTINCT typed condition from zero matches, so a
 * caller can tell "nothing matched" apart from "nothing to search yet".
 */
export const searchArtifactsOutcomeSchema = lazySchema(() =>
  z.enum(["ready", "mirror-unavailable"]),
);
export type SearchArtifactsOutcome = z.infer<
  typeof searchArtifactsOutcomeSchema
>;

export const searchArtifactsResponseSchemaPreHtml = lazySchema(() =>
  z.object({
    outcome: searchArtifactsOutcomeSchema,
    results: z.array(searchArtifactHitSchemaPreHtml),
    truncated: z.boolean(),
  }),
);
/** 1.1 adds the new artifact kinds; 1.0 stays frozen. */
export const searchArtifactsResponseSchema = lazySchema(() =>
  searchArtifactsResponseSchemaPreHtml.extend({
    results: z.array(searchArtifactHitSchema),
  }),
);
export type SearchArtifactsResponse = z.infer<
  typeof searchArtifactsResponseSchema
>;

// ─── epic.continueSubagent@1.0 / @1.1 ────────────────────────────────────────
//
// Carries a native subagent's conversation on as a chat of its own. The GUI
// names the subagent by the CARD it is looking at - the parent chat and the
// `subagent` block id - and the host derives everything else from the parent
// chat's record and that block: which harness, which provider session, and
// where the chat lands (the parent's epic, nested under the parent, bound to
// the parent's workspace). No provider session id crosses the wire.
//
// The result is a COPY made through session import: messages sent to it reach
// neither the running subagent nor the parent. A second request for the same
// subagent answers `existing` with the chat the first one made.

export const continueSubagentRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    blockId: z.string().min(1),
  }),
);
export type ContinueSubagentRequest = z.infer<
  typeof continueSubagentRequestSchema
>;

/**
 * Why a subagent could not be continued. Closed, so the GUI can word each:
 *
 * - `unsupported_harness`  - this version does not continue subagents of that
 *                            harness (1.0 continues Codex and Claude; 1.1 adds
 *                            Antigravity);
 * - `block_not_subagent`   - the block is not a subagent card the host holds;
 * - `still_running`        - the subagent has not finished; its conversation
 *                            is still being written;
 * - `session_unreadable`   - the provider's record of the subagent could not
 *                            be read (gone, truncated, or the provider refused);
 * - `creation_failed`      - the chat could not be created in the parent's
 *                            epic.
 */
export const continueSubagentRefusalReasonSchema = lazySchema(() =>
  z.enum([
    "unsupported_harness",
    "block_not_subagent",
    "still_running",
    "session_unreadable",
    "creation_failed",
  ]),
);
export type ContinueSubagentRefusalReason = z.infer<
  typeof continueSubagentRefusalReasonSchema
>;

export const continueSubagentResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("created"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("existing"),
      epicId: z.string().min(1),
      chatId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("refused"),
      reason: continueSubagentRefusalReasonSchema,
      // For the person reading it; the host logs it too.
      detail: z.string(),
    }),
  ]),
);
export type ContinueSubagentResponse = z.infer<
  typeof continueSubagentResponseSchema
>;

/** The opening and the chat record carry the same per-chat request. */
export const createChatInitialMessageSchemaV14 = lazySchema(() =>
  createChatInitialMessageSchemaV12.extend({
    settings: chatRunSettingsSchemaPreProfileBinding,
  }),
);
export type CreateChatInitialMessageV14 = z.infer<
  typeof createChatInitialMessageSchemaV14
>;
export const createChatRequestSchemaV14 = lazySchema(() =>
  createChatRequestSchemaV13.extend({
    settings: chatRunSettingsSchemaPreProfileBinding.nullable().optional(),
    initialMessage: createChatInitialMessageSchemaV14.nullable().optional(),
  }),
);
export type CreateChatRequestV14 = z.infer<typeof createChatRequestSchemaV14>;
export const createEpicChatSeedSchemaV14 = lazySchema(() =>
  createEpicChatSeedSchemaV12.extend({
    initialMessage: createChatInitialMessageSchemaV14.nullable(),
  }),
);
export type CreateEpicChatSeedV14 = z.infer<typeof createEpicChatSeedSchemaV14>;
export const createEpicRequestSchemaV14 = lazySchema(() =>
  createEpicRequestSchemaV13.extend({
    chat: createEpicChatSeedSchemaV14.nullable().optional(),
  }),
);
export type CreateEpicRequestV14 = z.infer<typeof createEpicRequestSchemaV14>;

/**
 * `@1.5`'s initial message: the composer's browser-annotation sidecar rides
 * on the create exactly as it rides on a `chat.subscribe` `send` frame, so an
 * element sent to a chat that does not exist yet arrives with the same card.
 * The crop bytes travel as the content's image attachments, by hash or inline,
 * on the same path every other image on a create takes; a record's `imageHash`
 * names one of them. ABSENT MEANS NONE: `.optional()` rather than the send
 * frame's `.default([])`, for the reason `attachmentsByHash` gives above - a
 * default would make the key required in the inferred request type, and
 * every create surface that carries no sidecar would have to name it.
 */
export const createChatInitialMessageSchemaV15 = lazySchema(() =>
  createChatInitialMessageSchemaV14.extend({
    settings: chatRunSettingsSchema,
    browserAnnotations: z.array(browserAnnotationRecordSchema).optional(),
  }),
);
export type CreateChatInitialMessageV15 = z.infer<
  typeof createChatInitialMessageSchemaV15
>;
export const createChatRequestSchemaV15 = lazySchema(() =>
  createChatRequestSchemaV14.extend({
    settings: chatRunSettingsSchema.nullable().optional(),
    initialMessage: createChatInitialMessageSchemaV15.nullable().optional(),
  }),
);
export type CreateChatRequestV15 = z.infer<typeof createChatRequestSchemaV15>;

/**
 * Opens the new chat as one thread of a bot chat in the same task.
 * `anchorMessageId` is the content-block id of the bot message it was branched
 * from, at most 128 characters (null for a fresh thread), and `anchorAt` is
 * that message's time. A thread with no `forkSource` starts with no
 * transcript; one with a `forkSource` is a fork of the bot or of another
 * thread of that bot, with its transcript and provider session. The host
 * refuses, before creating anything, a `botChatId` that is not a bot of this
 * task, an `anchorMessageId` longer than 128 characters, and a `forkSource`
 * that is neither the bot nor one of its threads.
 */
export const createChatThreadSchema = lazySchema(() =>
  z.object({
    botChatId: z.string().min(1),
    anchorMessageId: z.string().min(1).nullable(),
    anchorAt: z.number().int().nonnegative().nullable(),
  }),
);
export type CreateChatThread = z.infer<typeof createChatThreadSchema>;
export const createChatRequestSchemaV16 = lazySchema(() =>
  createChatRequestSchemaV15.extend({
    thread: createChatThreadSchema.nullable().optional(),
  }),
);
export type CreateChatRequestV16 = z.infer<typeof createChatRequestSchemaV16>;
export const createEpicChatSeedSchemaV15 = lazySchema(() =>
  createEpicChatSeedSchemaV14.extend({
    initialMessage: createChatInitialMessageSchemaV15.nullable(),
  }),
);
export type CreateEpicChatSeedV15 = z.infer<typeof createEpicChatSeedSchemaV15>;
export const createEpicRequestSchemaV15 = lazySchema(() =>
  createEpicRequestSchemaV14.extend({
    chat: createEpicChatSeedSchemaV15.nullable().optional(),
  }),
);
export type CreateEpicRequestV15 = z.infer<typeof createEpicRequestSchemaV15>;

const createRefusal = lazySchema(() =>
  z.union([
    epicCreateRefusalSchemaV12,
    epicCreateRefusalSchemaV12.extend({
      kind: z.literal("mismatch"),
      destination: z
        .object({ epicId: z.string().min(1), chatId: z.string().min(1) })
        .nullable(),
    }),
  ]),
);
export const createEpicResponseSchemaV16 = lazySchema(() =>
  createEpicResponseSchemaV12.extend({ refusal: createRefusal.optional() }),
);
export const createChatResponseSchemaV17 = lazySchema(() =>
  createChatResponseSchemaV12.extend({ refusal: createRefusal.optional() }),
);
export type CreateEpicResponseV16 = z.infer<typeof createEpicResponseSchemaV16>;
export type CreateChatResponseV17 = z.infer<typeof createChatResponseSchemaV17>;
export const CHAT_SETTINGS_OVERRIDE_MASK_KEYS = [
  "harnessId",
  "model",
  "permissionMode",
  "reasoningEffort",
  "serviceTier",
  "agentMode",
  "profileId",
  "ultracode",
] as const;

// Every choice is explicit: false inherits the bot's value, true uses the
// submitted value (including null or false). profileBinding follows profileId.
export const chatSettingsOverrideMaskSchema = lazySchema(() =>
  z.record(z.enum(CHAT_SETTINGS_OVERRIDE_MASK_KEYS), z.boolean()),
);
export type ChatSettingsOverrideMask = z.infer<
  typeof chatSettingsOverrideMaskSchema
>;

export const chatRunSettingsOverrideValuesSchema = lazySchema(() =>
  chatRunSettingsStrictSchema.partial(),
);
export type ChatRunSettingsOverrideValues = z.infer<
  typeof chatRunSettingsOverrideValuesSchema
>;

export const createChatInitialMessageSchemaV18 = lazySchema(() =>
  createChatInitialMessageSchemaV15.extend({
    settings: chatRunSettingsOverrideValuesSchema.nullable().optional(),
  }),
);
export type CreateChatInitialMessageV18 = z.infer<
  typeof createChatInitialMessageSchemaV18
>;

// Keep the exact 1.7 union arms for additivity. Parse the partial tuples
// first so persisted-record defaults never fill in an inherited setting.
export const createChatRequestSchemaV18 = lazySchema(() =>
  createChatRequestSchemaV16.extend({
    settings: z
      .union([chatRunSettingsOverrideValuesSchema, chatRunSettingsSchema])
      .nullable()
      .optional(),
    initialMessage: z
      .union([
        createChatInitialMessageSchemaV18,
        createChatInitialMessageSchemaV15,
      ])
      .nullable()
      .optional(),
    overrideMask: chatSettingsOverrideMaskSchema.optional(),
  }),
);
export type CreateChatRequestV18 = z.infer<typeof createChatRequestSchemaV18>;

// For appended and reopened, the response chatId is the existing thread
// that received the message, not the proposed id used for retries.
export const createChatResolutionSchema = lazySchema(() =>
  z.enum(["created", "appended", "reopened"]),
);
export type CreateChatResolution = z.infer<typeof createChatResolutionSchema>;

export const createChatResponseSchemaV18 = lazySchema(() =>
  createChatResponseSchemaV17.extend({
    resolution: createChatResolutionSchema.optional(),
  }),
);
export type CreateChatResponseV18 = z.infer<typeof createChatResponseSchemaV18>;
export const epicCreateIntentRetryReasonSchema = lazySchema(() =>
  z.enum([
    "service-unavailable",
    "transport",
    "server",
    "unexpected-response",
    "not-found-or-not-permitted",
    "permission-pending",
  ]),
);
export type EpicCreateIntentRetryReason = z.infer<
  typeof epicCreateIntentRetryReasonSchema
>;

export const epicCreateIntentRetrySchema = lazySchema(() =>
  z.object({
    reason: epicCreateIntentRetryReasonSchema,
    message: z.string().min(1),
  }),
);
export type EpicCreateIntentRetry = z.infer<typeof epicCreateIntentRetrySchema>;

/**
 * Opening draft payload carried on terminal non-delivered outcomes so the
 * submitting caller can restore its opening intact without a task or chat.
 * Null for agent-authored openings. The task, chat and message IDs live on the
 * enclosing {@link EpicCreateIntentSummary}.
 */
export const epicCreateIntentDraftRecoverySchema = lazySchema(() =>
  z.object({
    content: getRecordSchema(commonRecordRegistry, "json-content", "latest"),
    browserAnnotations: z.array(browserAnnotationRecordSchema),
    settings: chatRunSettingsSchema,
    accountContext: accountContextSchema,
    worktreeIntent: worktreeIntentSchema.nullable(),
    workspaces: z.array(createEpicWorkspaceIdentifierSchema),
    repoIdentifiers: z.array(taskRepoIdentifierSchema),
    owner: epicCreateOwnerSchema.nullable(),
    missingHashes: z.array(z.string()),
  }),
);
export type EpicCreateIntentDraftRecovery = z.infer<
  typeof epicCreateIntentDraftRecoverySchema
>;

export const epicCreateIntentBackendKindSchema = lazySchema(() =>
  z.enum(["records", "legacy-team", "legacy-local"]),
);
export type EpicCreateIntentBackendKind = z.infer<
  typeof epicCreateIntentBackendKindSchema
>;

export const epicCreateTaskRefusedCodeSchema = lazySchema(() =>
  z.enum([
    "denied",
    "conflict",
    "local-store-unavailable",
    "worktree-create-failed",
    "invalid-argument",
  ]),
);
export type EpicCreateTaskRefusedCode = z.infer<
  typeof epicCreateTaskRefusedCodeSchema
>;

export const epicCreateStoppedReasonSchema = lazySchema(() =>
  z.enum(["user-stopped"]),
);
export type EpicCreateStoppedReason = z.infer<
  typeof epicCreateStoppedReasonSchema
>;

export const epicCreateOpeningRefusedCodeSchema = lazySchema(() =>
  z.enum([
    "PERMISSION_DENIED",
    "PUBLICATION_CONFLICT",
    "AGENT_CHAT_READ_ONLY",
    "CHAT_BEING_UPDATED",
    "CHAT_NOT_CHECKED",
    "PROFILE_ELIGIBILITY_PROFILE_DISABLED",
    "PROFILE_NOT_FOUND",
    "MISSING_ATTACHMENT_BYTES",
    "UNSUPPORTED_IMAGES",
    "TOO_MANY_ATTACHMENTS",
    "SESSION_RESET_COMMAND_UNSUPPORTED",
  ]),
);
export type EpicCreateOpeningRefusedCode = z.infer<
  typeof epicCreateOpeningRefusedCodeSchema
>;

export const epicCreatePreparationFailedCodeSchema = lazySchema(() =>
  z.enum([
    "ARTIFACT_MENTION_RESOLUTION_FAILED",
    "WORKSPACE_BINDING_REQUIRED",
    "WORKTREE_BINDING_REFRESH_FAILED",
    "WORKTREE_MISSING",
    "WORKTREE_CREATE_FAILED",
    "QUEUED_PROMPT_PREPARATION_FAILED",
    "MESSAGE_START_FAILED",
    "MESSAGE_PREPARATION_INTERRUPTED",
  ]),
);
export type EpicCreatePreparationFailedCode = z.infer<
  typeof epicCreatePreparationFailedCodeSchema
>;

export const epicCreateAbandonedReasonSchema = lazySchema(() =>
  z.enum(["epoch-replaced", "create-failed"]),
);
export type EpicCreateAbandonedReason = z.infer<
  typeof epicCreateAbandonedReasonSchema
>;

export const epicCreateIntentPermissionStateSchema = lazySchema(() =>
  z.enum(["pending", "verified"]),
);
export type EpicCreateIntentPermissionState = z.infer<
  typeof epicCreateIntentPermissionStateSchema
>;

export const epicCreateIntentStepSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("creating-task"),
      backend: epicCreateIntentBackendKindSchema,
      retry: epicCreateIntentRetrySchema.nullable(),
    }),
    z.object({
      kind: z.literal("committing-chat"),
      backend: epicCreateIntentBackendKindSchema,
      task: taskLightSchemaPreHtml,
      retry: epicCreateIntentRetrySchema.nullable(),
    }),
    z.object({
      kind: z.literal("awaiting-sign-in"),
      chatKind: chatKindSchema.nullable(),
    }),
    z.object({
      kind: z.literal("task-refused"),
      code: epicCreateTaskRefusedCodeSchema,
      message: z.string().min(1),
      remedy: z.string().min(1).nullable(),
      reportable: z.boolean(),
      draftRecovery: epicCreateIntentDraftRecoverySchema.nullable(),
    }),
    z.object({
      kind: z.literal("chat-committed"),
      chatKind: chatKindSchema,
      task: taskLightSchemaPreHtml,
      permissionState: epicCreateIntentPermissionStateSchema,
      retry: epicCreateIntentRetrySchema.nullable(),
    }),
    z.object({
      kind: z.literal("delivered"),
      chatKind: chatKindSchema,
      turnId: z.string().min(1),
      assistantMessageId: z.string().min(1),
      task: taskLightSchemaPreHtml,
    }),
    z.object({
      kind: z.literal("stopped"),
      chatKind: chatKindSchema,
      reason: epicCreateStoppedReasonSchema,
      message: z.string().min(1),
      draftRecovery: epicCreateIntentDraftRecoverySchema.nullable(),
    }),
    z.object({
      kind: z.literal("refused"),
      chatKind: chatKindSchema,
      code: epicCreateOpeningRefusedCodeSchema,
      reason: z.string().min(1),
      draftRecovery: epicCreateIntentDraftRecoverySchema.nullable(),
    }),
    z.object({
      kind: z.literal("preparation-failed"),
      chatKind: chatKindSchema,
      code: epicCreatePreparationFailedCodeSchema,
      reason: z.string().min(1),
      draftRecovery: epicCreateIntentDraftRecoverySchema.nullable(),
    }),
    z.object({
      kind: z.literal("abandoned"),
      reason: epicCreateAbandonedReasonSchema,
      message: z.string().min(1),
      draftRecovery: epicCreateIntentDraftRecoverySchema.nullable(),
    }),
  ]),
);
export type EpicCreateIntentStep = z.infer<typeof epicCreateIntentStepSchema>;

/**
 * Shared single-source-of-truth classifier for whether a durable create-intent
 * step means a task and initial conversation have already been committed.
 * `awaiting-sign-in` with `chatKind !== null` was parked after chat commit.
 */
export function isEpicCreateIntentChatCommitted(
  step: EpicCreateIntentStep,
): boolean {
  switch (step.kind) {
    case "chat-committed":
    case "delivered":
    case "stopped":
    case "refused":
    case "preparation-failed":
      return true;
    case "awaiting-sign-in":
      return step.chatKind !== null;
    case "creating-task":
    case "committing-chat":
    case "task-refused":
    case "abandoned":
      return false;
  }
}

export type EpicCreateIntentPreChatPendingStep =
  | Extract<
      EpicCreateIntentStep,
      { readonly kind: "creating-task" | "committing-chat" }
    >
  | (Extract<EpicCreateIntentStep, { readonly kind: "awaiting-sign-in" }> & {
      readonly chatKind: null;
    });

/**
 * True only for non-terminal pre-chat steps (no conversation committed yet).
 */
export function isEpicCreateIntentPreChatPending(
  step: EpicCreateIntentStep,
): step is EpicCreateIntentPreChatPendingStep {
  return (
    step.kind === "creating-task" ||
    step.kind === "committing-chat" ||
    (step.kind === "awaiting-sign-in" && step.chatKind === null)
  );
}

export const epicCreateIntentSummarySchema = lazySchema(() =>
  z.object({
    intentId: z.string().min(1),
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    messageId: z.string().min(1),
    revision: z.number().int().positive(),
    step: epicCreateIntentStepSchema,
  }),
);
export type EpicCreateIntentSummary = z.infer<
  typeof epicCreateIntentSummarySchema
>;

/**
 * `epic.create@1.7` response contract:
 * - `intent` is present for every opening-bearing create (`chat.initialMessage`
 *   non-null) once pre-intent checks pass (`refusal` is absent), and
 *   `intent.step` is the single source of truth for its progress or outcome.
 * - `intent` is absent on task-only / message-free creates, on pre-intent
 *   refusals (`refusal` is present: `mismatch`, `missing-attachment-bytes`, or
 *   `local-store-unavailable`), and when talking to a host below `@1.7`.
 * `refusal` and `intent` are never both present.
 */
export const createEpicResponseSchemaV17 = lazySchema(() =>
  createEpicResponseSchemaV16.extend({
    intent: epicCreateIntentSummarySchema.optional(),
  }),
);
export type CreateEpicResponseV17 = z.infer<typeof createEpicResponseSchemaV17>;
