/**
 * The explorer shares a workspace.subscribeFileList stream per client,
 * host and workspace. Start at the root, follow expansion and release
 * watches on close.
 *
 * ## Single level, by construction
 *
 * Each listing replaces one directory's direct children. There is no depth
 * field. Watch each directory separately to cover a subtree.
 *
 * ## No filtering
 *
 * Include readable dotfiles and ignored files. Use ignored only for display
 * and overlay Git badges from git.subscribeStatus.
 *
 * ## Path conventions
 *
 * Pass entry paths back unchanged. Use POSIX paths relative to the canonical
 * root without a leading slash. Directories end in a slash except the root
 * (empty string). The host canonicalizes paths and rejects escapes.
 *
 * ## Frame semantics
 *
 * The latest listing replaces a directory's contents. Process watch paths
 * ancestors first. Refuse children without a covered parent with pruned
 * reason "error", even if the parent failed in this batch.
 * When a child disappears from the full directory read, prune its covered
 * subtree. Truncating a listing leaves coverage intact. Unwatch also drops
 * descendants but ignores the root. Missing, unreadable or over-budget
 * paths are pruned unless the root is lost, which closes the stream.
 *
 * Server frames:
 *
 * - `listing` - the full current contents of ONE covered directory.
 * - `pruned`  - those directories are no longer covered: `"missing"` (gone from
 *               disk), `"limit"` (per-stream coverage cap), `"error"` (not
 *               readable / watchable).
 * - `pong`    - heartbeat response.
 *
 * Client frames:
 *
 * - `watch`   - extend coverage, batched; idempotent for already-covered paths.
 *               The server answers with one `listing` per newly covered path.
 * - `unwatch` - drop coverage for those paths and their covered descendants.
 * - `ping`    - heartbeat.
 *
 * ## Degrade story
 *
 * This stream is outside the released unary floor. Show the explorer as
 * unavailable if the host rejects the method as unknown.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { workspaceDirectoryEntryKindSchema } from "@traycer/protocol/host/workspace/unary-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const workspaceSubscribeFileListOpenRequestV10Schema = lazySchema(() =>
  z.object({
    // Canonicalized by the host. The server immediately covers this root's first
    // level and emits its `listing`; no client frame is needed to get started.
    workspacePath: z.string(),
  }),
);
export type WorkspaceSubscribeFileListOpenRequestV10 = z.infer<
  typeof workspaceSubscribeFileListOpenRequestV10Schema
>;

export const workspaceSubscribeFileListOpenRequestSchema =
  workspaceSubscribeFileListOpenRequestV10Schema;
export type WorkspaceSubscribeFileListOpenRequest =
  WorkspaceSubscribeFileListOpenRequestV10;

/**
 * One child of a covered directory: `path` workspace-relative and
 * trailing-slashed for directories, `name` the host-computed basename, `kind`
 * resolved through symlinks, and `ignored` true when the workspace is a git
 * work tree and git ignores the path. Outside a git work tree, or when the
 * ignore check fails, every entry reports `false`.
 */
export const workspaceFileListEntrySchema = lazySchema(() =>
  z.object({
    path: z.string(),
    name: z.string(),
    kind: workspaceDirectoryEntryKindSchema,
    ignored: z.boolean(),
  }),
);
export type WorkspaceFileListEntry = z.infer<
  typeof workspaceFileListEntrySchema
>;

/**
 * Why a directory stopped being covered. `missing` - it is gone from disk
 * (deleted or renamed away). `limit` - the stream's coverage budget is spent,
 * so the `watch` was refused. `error` - it could not be read or watched.
 */
export const workspaceFileListPruneReasonSchema = lazySchema(() =>
  z.enum(["missing", "limit", "error"]),
);
export type WorkspaceFileListPruneReason = z.infer<
  typeof workspaceFileListPruneReasonSchema
>;

export const workspaceSubscribeFileListServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("listing"),
      directoryPath: z.string(),
      entries: z.array(workspaceFileListEntrySchema),
      // The directory holds more children than the per-listing cap; `entries`
      // is a prefix of them.
      truncated: z.boolean(),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pruned"),
      directoryPaths: z.array(z.string()),
      reason: workspaceFileListPruneReasonSchema,
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type WorkspaceSubscribeFileListServerFrame = z.infer<
  typeof workspaceSubscribeFileListServerFrameSchema
>;

export const workspaceSubscribeFileListClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("watch"),
      directoryPaths: z.array(z.string()),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("unwatch"),
      directoryPaths: z.array(z.string()),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type WorkspaceSubscribeFileListClientFrame = z.infer<
  typeof workspaceSubscribeFileListClientFrameSchema
>;

export const workspaceSubscribeFileListV10 = defineStreamRpcContract({
  method: "workspace.subscribeFileList",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: workspaceSubscribeFileListOpenRequestV10Schema,
  serverFrameSchema: workspaceSubscribeFileListServerFrameSchema,
  clientFrameSchema: workspaceSubscribeFileListClientFrameSchema,
});
