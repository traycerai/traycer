/**
 * The live allows on a host, for Settings > Permissions.
 *
 * Three methods:
 *
 * - `permissionAllows.list` - every live allow on this host that the caller
 *   may act on, once each: an "Allow in this chat" on the chat that minted
 *   it, and (@1.1) each "Always allow" rule the caller saved.
 * - `permissionAllows.remove` - takes an "Allow in this chat" back.
 * - `permissionAllows.removeRule` - removes one of the caller's rules.
 *
 * All are OPTIONAL capabilities. None is in `RELEASED_FLOOR_METHOD_NAMES`
 * and none may ever enter it: the floor is fail-closed on the name UNION,
 * so a name present on only one peer would make the whole connection
 * incompatible. Each declares `degrade: { kind: "unsupported" }` in the
 * registry and the renderer feature-detects: a host that predates the list
 * advertises none, and the tab says the host is too old; a host that
 * predates rules advertises no `removeRule` and lists none.
 */
import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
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
 * Where an allowed command runs, for display only (@1.1); absent for any
 * other tool and for a file edit, whose paths are its subject.
 *
 * - `folder`: inside a worktree of the repo; `rel` is the folder relative to
 *   the worktree's root (`""` for the root), the same in every worktree of
 *   the checkout.
 * - `path`: an absolute folder on the host outside every worktree.
 * - `anywhere`: its agent names no folder. A rule covers the exact text
 *   anywhere in its repo; a chat allow covers it in its own chat only.
 */
export const permissionAllowPlaceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("folder"), rel: z.string() }),
    z.object({ kind: z.literal("path"), path: z.string().min(1) }),
    z.object({ kind: z.literal("anywhere") }),
  ]),
);
export type PermissionAllowPlace = z.infer<typeof permissionAllowPlaceSchema>;

/**
 * An "Allow in this chat" pass.
 *
 * - `chatTitle`: the minting chat's title, `""` when it has none.
 * - `allowedAt`: ISO-8601 time of the allow.
 * - `always`: `true` only from a host that predates saved rules, where
 *   "Always allow" minted this pass; a host that saves rules lists those as
 *   `kind: "rule"` and sends `false` here.
 * - `alsoCovers`: how many other chats of the minting chat's family the allow
 *   also lets through.
 * - `fromAgentChat`: the minting chat is an agent's, started by another chat.
 */
const permissionChatAllowSchema = lazySchema(() =>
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
);

/** One live allow as `permissionAllows.list@1.0` speaks it: chat passes only. */
export const permissionAllowSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [permissionChatAllowSchema]),
);

/** A chat pass at @1.1: the @1.0 row and where it runs. */
const permissionChatAllowSchemaV11 = lazySchema(() =>
  permissionChatAllowSchema.extend({
    place: permissionAllowPlaceSchema.optional(),
  }),
);
export type PermissionAllowV10 = z.infer<typeof permissionAllowSchemaV10>;

/**
 * An "Always allow" rule the caller saved (@1.1). A rule lets the exact call
 * through without the judge or a card in every chat the caller created that
 * works in `repo`.
 *
 * - `ruleId`: the handle `permissionAllows.removeRule` takes.
 * - `repo`: the checkout on this computer the rule holds in, as an absolute
 *   path; its worktrees count as it.
 * - `allowedAt`: ISO-8601 time the rule was saved.
 * - `place`: where it runs ({@link permissionAllowPlaceSchema}).
 */
const permissionRuleAllowSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("rule"),
    ruleId: z.string().min(1),
    repo: z.string().min(1),
    subject: permissionAllowSubjectSchema,
    allowedAt: z.string().min(1),
    place: permissionAllowPlaceSchema.optional(),
  }),
);

/** One live allow as `permissionAllows.list@1.1` speaks it. */
const permissionAllowSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    permissionChatAllowSchemaV11,
    permissionRuleAllowSchemaV11,
  ]),
);

/**
 * One live allow: a chat pass or a saved rule. A rule at @1.2 also says
 * where it applies.
 *
 * - `synced`: `true` for a rule on the caller's account, which applies on
 *   every personal computer they use; its `repo` is then the repository's
 *   `<host>/<owner>/<name>` (its git remote's site, owner and name, for
 *   example `github.com/acme/app`), and any checkout of that repository counts as it. `false`
 *   for a rule on this computer only, whose `repo` is an absolute path as at
 *   @1.1. Absent from a host that predates synced rules, which cannot say.
 */
export const permissionAllowSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    permissionChatAllowSchemaV11,
    permissionRuleAllowSchemaV11.extend({ synced: z.boolean().optional() }),
  ]),
);
export type PermissionAllow = z.infer<typeof permissionAllowSchema>;

export const permissionAllowsListRequestSchema = lazySchema(() => z.object({}));
export type PermissionAllowsListRequest = z.infer<
  typeof permissionAllowsListRequestSchema
>;

/**
 * Newest first. `complete` is `false` while the host is still reading the
 * chats nobody has opened since it started, or (@1.1) cannot read its saved
 * rules; a later read may list more.
 */
export const permissionAllowsListResponseSchemaV10 = lazySchema(() =>
  z.object({
    allows: z.array(permissionAllowSchemaV10),
    complete: z.boolean(),
  }),
);
export type PermissionAllowsListResponseV10 = z.infer<
  typeof permissionAllowsListResponseSchemaV10
>;

const permissionAllowsListResponseSchemaV11 = lazySchema(() =>
  z.object({
    allows: z.array(permissionAllowSchemaV11),
    complete: z.boolean(),
  }),
);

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
  responseSchema: permissionAllowsListResponseSchemaV10,
});

export const permissionAllowsListV11 = defineRpcContract({
  method: "permissionAllows.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: permissionAllowsListRequestSchema,
  responseSchema: permissionAllowsListResponseSchemaV11,
});

export const permissionAllowsListV12 = defineRpcContract({
  method: "permissionAllows.list",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: permissionAllowsListRequestSchema,
  responseSchema: permissionAllowsListResponseSchema,
});

/** A `1.0` host's answer read as `1.1`: it lists no rules, so it passes through. */
export const permissionAllowsListUpgradeV10ToV11 = defineUpgradePath<
  typeof permissionAllowsListV10,
  typeof permissionAllowsListV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** A `1.1` host's answer read as `1.2`: its rules carry no `synced`, so it passes through. */
export const permissionAllowsListUpgradeV11ToV12 = defineUpgradePath<
  typeof permissionAllowsListV11,
  typeof permissionAllowsListV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * What a `1.0` caller is served (`projectResponseWithinMajor`): the chat
 * passes without their place, and none of the rules it has no row for.
 */
export function projectPermissionAllowsListResponseToV10(
  response: PermissionAllowsListResponse,
): PermissionAllowsListResponseV10 {
  return {
    allows: response.allows.flatMap((allow): PermissionAllowV10[] => {
      if (allow.kind !== "chat") return [];
      const { place: _place, ...row } = allow;
      return [row];
    }),
    complete: response.complete,
  };
}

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

export const permissionAllowsRemoveRuleRequestSchema = lazySchema(() =>
  z.object({ ruleId: z.string().min(1) }),
);
export type PermissionAllowsRemoveRuleRequest = z.infer<
  typeof permissionAllowsRemoveRuleRequestSchema
>;

/**
 * Removes one of the caller's own rules; the next call it covered asks again.
 * `removed: false` for an unknown id, a rule already removed, and another
 * person's rule (answered alike, so a caller learns of no one else's). A host
 * that cannot read or write its rules answers an error.
 */
export const permissionAllowsRemoveRuleV10 = defineRpcContract({
  method: "permissionAllows.removeRule",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: permissionAllowsRemoveRuleRequestSchema,
  responseSchema: permissionAllowsRemoveResponseSchema,
});
