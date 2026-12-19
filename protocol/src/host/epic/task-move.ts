import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { taskRepoIdentifierSchema } from "@traycer/protocol/host/epic/unary-schemas";

/**
 * # The task move's host methods
 *
 * What the move overview asks each computer that holds the task's chats, the
 * nudge that makes a computer catch up with the moves it takes part in, and
 * the delete of the copy a move left on the computer it moved away from.
 * All are OPTIONAL (`degrade: unsupported`). A computer without the nudge
 * cannot take part: the overview names it, and its agents move from the copy
 * the cloud last received.
 *
 * Only what no other read answers rides here. A chat's tree link, kind,
 * visibility and owner come from the chat records; whether a target holds a
 * clone of a repo from `workspace.resolvePathsByRepoIdentifiers`; whether it
 * is a sandbox from the host inventory; its provider accounts from
 * `providers.list`.
 */

const idSchema = lazySchema(() => z.string().min(1).max(255));
const pathSchema = lazySchema(() => z.string().min(1).max(2_048));
const countSchema = lazySchema(() => z.number().int().nonnegative());
const MAX_ITEMS = 1_000;

export const epicMoveSourceFactsRequestSchema = lazySchema(() =>
  z.object({ epicId: idSchema }),
);
export type EpicMoveSourceFactsRequest = z.infer<
  typeof epicMoveSourceFactsRequestSchema
>;

/**
 * One chat of the task this computer runs. `busy`: a turn is running now, so
 * the move waits for it (or for Stop now). `folderPaths`: the folders it works
 * in, each a `folderPath` of `folders`; empty when it uses none.
 */
const epicMoveSourceChatSchema = lazySchema(() =>
  z.object({
    chatId: idSchema,
    busy: z.boolean(),
    folderPaths: z.array(pathSchema).max(64),
  }),
);
export type EpicMoveSourceChat = z.infer<typeof epicMoveSourceChatSchema>;

/**
 * What a folder holds that its code package cannot carry, each named in the
 * overview. Packing refuses a folder with `unresolved-conflicts` or
 * `operation-in-progress` (a merge, rebase, cherry-pick or revert) until it
 * is finished; the rest stay behind: Git LFS files of unpushed commits,
 * changes inside submodules, stashes, and a sparse checkout's settings.
 * `not-checked`: counting its unpushed work failed or timed out, so its three
 * counts say nothing; it never reads as "nothing unpushed".
 */
const epicMoveFolderLimitSchema = lazySchema(() =>
  z.enum([
    "lfs",
    "submodules",
    "stashes",
    "sparse-checkout",
    "operation-in-progress",
    "unresolved-conflicts",
    "not-checked",
  ]),
);
export type EpicMoveFolderLimit = z.infer<typeof epicMoveFolderLimitSchema>;

/**
 * One folder those chats use. `folderPath` is the directory an agent works
 * in on this computer (its worktree, or the workspace itself), the key the
 * move plan names it by; two worktrees of one workspace are two folders.
 * `workspacePath`: the workspace the task registered that it belongs to,
 * equal to `folderPath` when the agent works in the workspace itself. `repo`: the repo its remote names, `null`
 * when it has no remote (the person copies it or leaves it). `branch`: the
 * checked-out branch, `null` when detached.
 *
 * The three counts are the work no remote holds, which travels with the move
 * when the person ticks it: commits, edited files, new files (ignored files
 * never count).
 */
const epicMoveSourceFolderSchema = lazySchema(() =>
  z.object({
    folderPath: pathSchema,
    workspacePath: pathSchema,
    repo: taskRepoIdentifierSchema.nullable(),
    branch: z.string().min(1).max(255).nullable(),
    unpushedCommits: countSchema,
    editedFiles: countSchema,
    newFiles: countSchema,
    limits: z.array(epicMoveFolderLimitSchema).max(7),
  }),
);
export type EpicMoveSourceFolder = z.infer<typeof epicMoveSourceFolderSchema>;

export const epicMoveSourceFactsResponseSchema = lazySchema(() =>
  z.object({
    chats: z.array(epicMoveSourceChatSchema).max(MAX_ITEMS),
    folders: z.array(epicMoveSourceFolderSchema).max(MAX_ITEMS),
  }),
);
export type EpicMoveSourceFactsResponse = z.infer<
  typeof epicMoveSourceFactsResponseSchema
>;

/**
 * Asks the computer to settle what it owes the task's move now instead of at
 * its next timer. Idempotent; the answer says nothing about the move, which
 * the app reads from Traycer cloud.
 */
export const epicMoveNudgeRequestSchema = lazySchema(() =>
  z.object({ epicId: idSchema }),
);
export type EpicMoveNudgeRequest = z.infer<typeof epicMoveNudgeRequestSchema>;

export const epicMoveNudgeResponseSchema = lazySchema(() => z.object({}));
export type EpicMoveNudgeResponse = z.infer<typeof epicMoveNudgeResponseSchema>;

export const epicMoveSourceFactsV10 = defineRpcContract({
  method: "epic.move.sourceFacts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMoveSourceFactsRequestSchema,
  responseSchema: epicMoveSourceFactsResponseSchema,
});

export const epicMoveNudgeV10 = defineRpcContract({
  method: "epic.move.nudge",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMoveNudgeRequestSchema,
  responseSchema: epicMoveNudgeResponseSchema,
});
