import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { taskRepoIdentifierSchema } from "@traycer/protocol/host/epic/unary-schemas";

/**
 * # The task move's host methods
 *
 * What the move review asks each reachable computer that holds the task's
 * chats. It is OPTIONAL (`degrade: unsupported`): the review names an offline
 * computer without it, and its agents move from the copy the cloud last
 * received.
 *
 * Answers strictly local, read-only diagnostics:
 * - which local folders moving chats use on this computer, and whether any git
 *   folder has uncommitted files or unpushed local commits (`--no-optional-locks`,
 *   never touching the index or fetching remotes);
 * - proven per-chat secret names (settled `provided` `request_secret` blocks)
 *   and MCP tool servers observed on those chats, so the review can compare
 *   them against the destination environment without dumping unreferenced
 *   source secrets.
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
 * An MCP server observed on a chat (via MCP tool calls or connector proposal
 * blocks). `catalogueId` is set when matched to a built-in catalogue entry;
 * `url` is set when observed for a custom HTTP MCP server (without query or
 * credentials).
 */
export const epicMoveSourceMcpServerSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(255),
    catalogueId: z.string().min(1).max(128).nullable(),
    url: z.string().min(1).max(2_048).nullable(),
  }),
);
export type EpicMoveSourceMcpServer = z.infer<
  typeof epicMoveSourceMcpServerSchema
>;

/**
 * One chat of the task this computer runs.
 * - `folderPaths`: the local directories it works in, each a `folderPath` of
 *   `folders`; empty when folderless.
 * - `requestedSecrets`: secret keys settled as `provided` on `request_secret`
 *   cards in this chat (names only, never values).
 * - `mcpServers`: MCP tool servers observed in this chat's history.
 */
export const epicMoveSourceChatSchema = lazySchema(() =>
  z.object({
    chatId: idSchema,
    folderPaths: z.array(pathSchema).max(64),
    requestedSecrets: z.array(z.string().min(1).max(255)).max(128).default([]),
    mcpServers: z.array(epicMoveSourceMcpServerSchema).max(128).default([]),
  }),
);
export type EpicMoveSourceChat = z.infer<typeof epicMoveSourceChatSchema>;

/**
 * Read-only local Git warning facts for one directory a task chat works in on
 * this computer (`folderPath`: its worktree or the workspace itself;
 * `workspacePath`: the task workspace it belongs to).
 *
 * `isGitRepo`: false for a plain non-Git directory. `uncommittedFiles`: staged,
 * unstaged, untracked and unmerged paths (ignored files excluded).
 * `unpushedCommits`: local commits not reachable from any remote tracking ref
 * (or ahead of upstream), capped for bounded runtime. `checkFailed`: true when
 * the local probe failed or timed out, so the review never mistakes an
 * unchecked folder for a clean one.
 */
export const epicMoveSourceFolderSchema = lazySchema(() =>
  z.object({
    folderPath: pathSchema,
    workspacePath: pathSchema,
    repo: taskRepoIdentifierSchema.nullable(),
    branch: z.string().min(1).max(255).nullable(),
    isGitRepo: z.boolean(),
    uncommittedFiles: countSchema,
    unpushedCommits: countSchema,
    checkFailed: z.boolean(),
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

export const epicMoveSourceFactsV10 = defineRpcContract({
  method: "epic.move.sourceFacts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: epicMoveSourceFactsRequestSchema,
  responseSchema: epicMoveSourceFactsResponseSchema,
});
