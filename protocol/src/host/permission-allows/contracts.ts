/**
 * The live "Allow in this chat" passes on a host, for Settings > Permissions.
 *
 * Two methods:
 *
 * - `permissionAllows.list` - every live allow on this host that the caller
 *   may act on, once each, on the chat that minted it.
 * - `permissionAllows.remove` - takes one back.
 *
 * Both are OPTIONAL capabilities. Neither is in `RELEASED_FLOOR_METHOD_NAMES`
 * and neither may ever enter it: the floor is fail-closed on the name UNION,
 * so a name present on only one peer would make the whole connection
 * incompatible. Each declares `degrade: { kind: "unsupported" }` in the
 * registry and the renderer feature-detects: a host that predates the list
 * advertises neither, and the tab says the host is too old.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The longest command or input summary an allow carries; the host cuts to it. */
export const PERMISSION_ALLOW_TEXT_MAX_CHARS = 200;

/**
 * What an allow lets the agent do, redacted by the host: a command, a file
 * edit by its paths, or any other tool by its name and a one-line summary of
 * its input.
 */
export const permissionAllowSubjectSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("command"),
      command: z.string().max(PERMISSION_ALLOW_TEXT_MAX_CHARS),
    }),
    z.object({ kind: z.literal("edit"), paths: z.array(z.string()) }),
    z.object({
      kind: z.literal("tool"),
      toolName: z.string().min(1),
      inputSummary: z.string().max(PERMISSION_ALLOW_TEXT_MAX_CHARS),
    }),
  ]),
);
export type PermissionAllowSubject = z.infer<
  typeof permissionAllowSubjectSchema
>;

/**
 * One live allow. `kind: "chat"` is the only kind; the union leaves room for
 * another without a new line.
 *
 * - `chatTitle`: the minting chat's title, `""` when it has none.
 * - `allowedAt`: ISO-8601 time of the allow.
 * - `always`: the person chose "Allow from now on"; this pass covers the
 *   chat until the rule they save takes over, and removing it leaves any
 *   saved rule alone.
 * - `alsoCovers`: how many other chats of the minting chat's family the allow
 *   also lets through.
 * - `fromAgentChat`: the minting chat is an agent's, started by another chat.
 */
export const permissionAllowSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("chat"),
      requestId: z.string().min(1),
      taskId: z.string().min(1),
      chatId: z.string().min(1),
      chatTitle: z.string(),
      subject: permissionAllowSubjectSchema,
      allowedAt: z.string().min(1),
      always: z.boolean(),
      alsoCovers: z.number().int().nonnegative(),
      fromAgentChat: z.boolean(),
    }),
  ]),
);
export type PermissionAllow = z.infer<typeof permissionAllowSchema>;

export const permissionAllowsListRequestSchema = lazySchema(() => z.object({}));
export type PermissionAllowsListRequest = z.infer<
  typeof permissionAllowsListRequestSchema
>;

/**
 * Newest first. `complete` is `false` while the host is still reading the
 * chats nobody has opened since it started; a later read may list more.
 */
export const permissionAllowsListResponseSchema = lazySchema(() =>
  z.object({
    allows: z.array(permissionAllowSchema),
    complete: z.boolean(),
  }),
);
export type PermissionAllowsListResponse = z.infer<
  typeof permissionAllowsListResponseSchema
>;

export const permissionAllowsListV10 = defineRpcContract({
  method: "permissionAllows.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: permissionAllowsListRequestSchema,
  responseSchema: permissionAllowsListResponseSchema,
});

export const permissionAllowsRemoveRequestSchema = lazySchema(() =>
  z.object({
    taskId: z.string().min(1),
    chatId: z.string().min(1),
    requestId: z.string().min(1),
  }),
);
export type PermissionAllowsRemoveRequest = z.infer<
  typeof permissionAllowsRemoveRequestSchema
>;

/**
 * `removed: false` when there was nothing live to take back: a second click,
 * an allow that already ended, an archived or deleted chat, an unknown id, or
 * a chat the caller may not act on (answered alike, so a caller learns no
 * chat exists). A host that cannot open the chat now answers an error.
 */
export const permissionAllowsRemoveResponseSchema = lazySchema(() =>
  z.object({ removed: z.boolean() }),
);
export type PermissionAllowsRemoveResponse = z.infer<
  typeof permissionAllowsRemoveResponseSchema
>;

export const permissionAllowsRemoveV10 = defineRpcContract({
  method: "permissionAllows.remove",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: permissionAllowsRemoveRequestSchema,
  responseSchema: permissionAllowsRemoveResponseSchema,
});
