import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import {
  worktreeBindingWorkspaceModeSchema,
  worktreeIntentSchema,
} from "@traycer/protocol/host/worktree-schemas";

/**
 * Where the first message is being written: the Start page, whose task does
 * not exist yet (`new_task`), or a new chat inside an existing task
 * (`task_chat`, with the parent the create will name).
 */
export const chatDraftPrestartTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("new_task") }),
    z.strictObject({
      kind: z.literal("task_chat"),
      parentId: z.string().min(1).nullable(),
    }),
  ]),
);

/**
 * A new chat's first message being written. While the stream is open the
 * host keeps one agent started for the task and chat ids it names, which
 * that chat's first turn may take over; closing the stream before a create
 * names the ids releases it. The settings, workspace mode, worktree intent
 * and folders (primary first) are the ones the draft's Send would put on
 * the create. Nothing is created for the ids.
 */
export const chatDraftPrestartSubscribeOpenRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.uuid(),
    chatId: z.uuid(),
    target: chatDraftPrestartTargetSchema,
    settings: chatRunSettingsSchema,
    workspaceMode: worktreeBindingWorkspaceModeSchema,
    worktreeIntent: worktreeIntentSchema.nullable(),
    workspaceFolders: z.array(z.string().min(1)),
  }),
);
export type ChatDraftPrestartSubscribeOpenRequest = z.infer<
  typeof chatDraftPrestartSubscribeOpenRequestSchema
>;

/**
 * `starting`: the agent is being started. `ready`: its process is started.
 * `failed`: it did not start. `ended`: the host released it (`idle` is the
 * ordinary idle limit). `unsupported`: nothing is started for this draft.
 * `already_sent`: the ids name a task or chat that exists or is being created.
 * Reasons are bounded codes, never provider text.
 */
export const chatDraftPrestartStateSchema = lazySchema(() =>
  z.enum([
    "starting",
    "ready",
    "failed",
    "ended",
    "unsupported",
    "already_sent",
  ]),
);
export type ChatDraftPrestartState = z.infer<
  typeof chatDraftPrestartStateSchema
>;

export const chatDraftPrestartReasonSchema = lazySchema(() =>
  z.enum([
    "harness",
    "sandbox_host",
    "worktree",
    "folders",
    "account",
    "folder_exists",
    "not_a_person",
    "catalog_unavailable",
    "task_unavailable",
    "start_failed",
    "idle",
    "evicted",
    "released",
  ]),
);
export type ChatDraftPrestartReason = z.infer<
  typeof chatDraftPrestartReasonSchema
>;

export const chatDraftPrestartSubscribeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("state"),
    hasBinaryPayload: z.literal(false),
    state: chatDraftPrestartStateSchema,
    reason: chatDraftPrestartReasonSchema.nullable(),
  }),
);
export type ChatDraftPrestartSubscribeServerFrame = z.infer<
  typeof chatDraftPrestartSubscribeServerFrameSchema
>;

/** The stream carries no request after its open; the host ignores a ping. */
export const chatDraftPrestartSubscribeClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("ping"),
    hasBinaryPayload: z.literal(false),
  }),
);

export const chatDraftPrestartSubscribeV10 = defineStreamRpcContract({
  method: "chat.draftPrestart.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: chatDraftPrestartSubscribeOpenRequestSchema,
  serverFrameSchema: chatDraftPrestartSubscribeServerFrameSchema,
  clientFrameSchema: chatDraftPrestartSubscribeClientFrameSchema,
});
