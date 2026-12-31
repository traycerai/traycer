import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Private Zod values for the non-recursive common-vocabulary records.
 *
 * Use `getRecordSchema(commonRecordRegistry, name, "latest")` at runtime
 * and `RecordValue<typeof commonRecordRegistry, Name>` for inferred types.
 * The recursive `json-content` schema lives in registry.ts so its required
 * named type can be public without exposing anything from `_internal/`.
 */

export const attachmentMentionAttrsSchema = lazySchema(() =>
  z.object({
    contextType: z.literal("attachment"),
    fileName: z.string(),
    b64content: z.string().optional(),
    url: z.string().optional(),
    altText: z.string().optional(),
  }),
);

export const attachmentMentionNodeSchema = lazySchema(() =>
  z.object({
    type: z.literal("mention"),
    attrs: attachmentMentionAttrsSchema,
  }),
);

/**
 * Every role value a wire payload or a persisted room may still DECODE,
 * `viewer` among them.
 *
 * `viewer` is no longer offered, but stored grants and released peers still
 * carry it, and every reader resolves it to `editor` through `grantedRole`
 * (`protocol/common/permission-role`). It stays in the vocabulary because
 * removing it would break decoding in three places at once, and a role that
 * cannot be decoded is not a role that is refused - it is a payload that
 * fails to parse:
 *
 * 1. `collaboratorRolesSchema` is a `z.record` over this schema, so a legacy
 *    room whose map still holds `viewer` would fail the whole
 *    `room-metadata` record and take the room down for everyone in it.
 * 2. Released peers down to the support floor send `viewer` on the grant and
 *    role-change requests. Parsing it is what lets the host refuse it BY NAME,
 *    with a message naming the role to choose instead, rather than failing the
 *    frame.
 * 3. A current client still opens tasks on hosts that predate the retirement,
 *    and those hosts legitimately answer `viewer` rows.
 *
 * The roles a grant may name are {@link grantedPermissionRoleSchema}. That
 * narrower type - not this one - is what the rest of the tree means by a
 * role, so the compiler shows every place a decoded value crosses into one.
 */
export const permissionRoleSchema = lazySchema(() =>
  z.enum(["owner", "editor", "viewer"]),
);

/** The statuses every line released before Cancelled knows. Frozen. */
export const ticketStatusSchemaPreCancelled = lazySchema(() =>
  z.union([z.literal(0), z.literal(1), z.literal(2)]),
);

/** Todo 0, in progress 1, complete 2, cancelled 3. */
export const ticketStatusSchema = lazySchema(() =>
  z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
);

export const markdownArtifactKindSchema = lazySchema(() =>
  z.enum(["spec", "ticket", "story", "review"]),
);

export const epicArtifactKindSchema = lazySchema(() =>
  z.enum([...markdownArtifactKindSchema.options, "html", "canvas", "file"]),
);

export const harnessIdSchemaPreReasonix = lazySchema(() =>
  z.enum([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
  ]),
);

export const harnessIdSchema = lazySchema(() =>
  z.enum([
    ...harnessIdSchemaPreReasonix.options,
    "reasonix",
    "antigravity",
    "commandcode",
  ]),
);
