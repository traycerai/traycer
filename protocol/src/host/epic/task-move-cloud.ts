import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { taskRepoIdentifierSchema } from "@traycer/protocol/host/epic/unary-schemas";

/**
 * # The task move's cloud routes, as the app calls them
 *
 * A task move changes a task's owner: a person's own task to a team, one team
 * to another, or a team's task to one of its members. Traycer cloud holds the
 * move; the app reads it, starts it, answers its choices and cancels it
 * through `/api/tasks/move/*`, and the server validates the same schemas.
 * What the computers report to the cloud is not here: no app reads it.
 *
 * The routes carry no version. An answer's closed sets (refusal codes,
 * states, end reasons) read a value this build does not know as `unknown` /
 * `UNKNOWN`, so a newer server never fails an older app's whole parse.
 */

const idSchema = lazySchema(() => z.string().min(1).max(255));
const pathSchema = lazySchema(() => z.string().min(1).max(2_048));
/** The most agents a task can have and still move: every answer list holds this many. */
export const TASK_MOVE_MAX_ITEMS = 1_000;
const MAX_ITEMS = TASK_MOVE_MAX_ITEMS;

/** Reads an answer's value outside `values` as `fallback`. */
function lenient<
  const T extends readonly [string, ...string[]],
  F extends string,
>(values: T, fallback: F) {
  return z.enum([...values, fallback]).catch(fallback);
}

/**
 * The error code of every task write refused while the task moves (HTTP 409),
 * and of a person's write a computer refuses for the same reason. The write
 * is not lost: it can be made again when the move finishes.
 */
export const TASK_MOVING_CODE = "TASK_MOVING";

/** A move's id, minted by the app that starts it so a repeated start is one move. */
export const taskMoveIdSchema = lazySchema(() => z.string().uuid());

/** Any other `kind` a newer server sends, read as `unknown`. */
const unknownKindSchema = lazySchema(() =>
  z
    .object({ kind: z.string() })
    .transform(() => ({ kind: "unknown" as const })),
);

/**
 * Where a task lives: a person's own (`userId`) or a team's (`environmentId`);
 * a place this build does not know reads as `unknown`.
 */
export const taskMovePlaceSchema = lazySchema(() =>
  z.union([
    z.object({ kind: z.literal("personal"), userId: idSchema }),
    z.object({ kind: z.literal("team"), environmentId: idSchema }),
    unknownKindSchema,
  ]),
);
export type TaskMovePlace = z.infer<typeof taskMovePlaceSchema>;

const TASK_MOVE_STATES = [
  "requested",
  "preparing",
  "committed",
  "done",
  "rolling_back",
  "cancelled",
] as const;
/**
 * - `requested`: a team asked a member to take the task; nothing is frozen.
 * - `preparing`: the task is frozen and copied; cancel puts it back as it was.
 * - `committed`: the owner changed; the move can only finish.
 * - `done`, `cancelled`: ended, with an end reason.
 * - `rolling_back`: cancelled, copies being removed.
 */
export const taskMoveStateSchema = lazySchema(() => z.enum(TASK_MOVE_STATES));
export type TaskMoveState = z.infer<typeof taskMoveStateSchema>;

const TASK_MOVE_END_REASONS = [
  "moved",
  "cancelled",
  "declined",
  "expired",
  "auto-cancelled",
] as const;
/**
 * Why a move ended. `auto-cancelled`: the move ended itself, for no progress
 * in 24 hours, a code package that expired before it was applied, or a
 * precondition lost on the way (a seat, the team's plan).
 */
export const taskMoveEndReasonSchema = lazySchema(() =>
  z.enum(TASK_MOVE_END_REASONS),
);
export type TaskMoveEndReason = z.infer<typeof taskMoveEndReasonSchema>;

/** Where one moving chat is: sent from its computer, copied, taken by the target, re-owned. */
const TASK_MOVE_CHAT_STATES = [
  "pending",
  "published",
  "copying",
  "copied",
  "adopted",
  "rekeyed",
] as const;

/** Where one moving folder is. `skipped`: its agents move without its code. */
const TASK_MOVE_FOLDER_STATES = [
  "pending",
  "packed",
  "ready",
  "failed",
  "skipped",
] as const;

/**
 * Why a task cannot move now, or why a move route refused. Every code is the
 * whole answer to the person:
 * - `NOT_OWNER`: only the task's owner moves a personal task.
 * - `ADMIN_REQUIRED`: only a team Admin moves a team's task.
 * - `SEAT_REQUIRED`: the mover needs an Admin or Editor seat in the target team.
 * - `PLAN_REQUIRED`: the target team has no paid plan.
 * - `CO_OWNER_OUTSIDE_TEAM`: a co-owner is not in the target team.
 * - `TASK_MOVING`: another move of this task is running.
 * - `TASK_LOCAL_ONLY`: the task is not in Traycer cloud yet.
 * - `TARGET_HOST_INVALID`: the chosen computer cannot take the task.
 * - `CANCEL_NOT_ALLOWED`: the owner already changed, or the caller may not
 *   cancel this move.
 * - `NOT_RECIPIENT`: only the member asked answers a request.
 * - `MOVE_ENDED`: the move or request already ended.
 * - `FEATURE_OFF`: moving tasks is not available.
 * - `CHAT_NOT_MOVABLE`: a chat that must move cannot now; the preview names
 *   it and why.
 * - `TOO_MANY_CHATS`: the task has more agents than one move can carry.
 */
const TASK_MOVE_REFUSAL_CODES = [
  "NOT_OWNER",
  "ADMIN_REQUIRED",
  "SEAT_REQUIRED",
  "PLAN_REQUIRED",
  "CO_OWNER_OUTSIDE_TEAM",
  TASK_MOVING_CODE,
  "TASK_LOCAL_ONLY",
  "TARGET_HOST_INVALID",
  "CANCEL_NOT_ALLOWED",
  "NOT_RECIPIENT",
  "MOVE_ENDED",
  "FEATURE_OFF",
  "CHAT_NOT_MOVABLE",
  "TOO_MANY_CHATS",
] as const;
/** A refusal as an answer reads it: an unknown code is `UNKNOWN`. */
export const taskMoveRefusalCodeSchema = lazySchema(() =>
  lenient(TASK_MOVE_REFUSAL_CODES, "UNKNOWN"),
);
export type TaskMoveRefusalCode = z.infer<typeof taskMoveRefusalCodeSchema>;

/**
 * A chat that cannot change owner now. A shared chat here blocks the move,
 * since no chat that should move is ever left behind; a private one here
 * cannot be ticked.
 * - `too-large`: its history (`historyBytes`) is over what a computer can
 *   take in one move.
 * - `kind-unsettled`: its computer has not said yet what kind of chat it is.
 * - `transfer-open`, `repair-open`, `quarantined`: the cloud is still
 *   settling the chat itself.
 * - `owner-clash`: the new owner already holds a chat with this id in the
 *   task.
 * - `no-synced-copy`: chosen to move from its last synced copy, but its
 *   computer never synced it; turn that computer on, or leave it.
 * - `on-target-computer`: it already runs on the computer the move would
 *   bring it to; pick another computer.
 *
 * A plain union, not a discriminated one: a reason this build does not know
 * must read as `unknown`, never fail the whole preview.
 */
const taskMoveBlockingChatSchema = lazySchema(() =>
  z.union([
    z.object({
      chatId: idSchema,
      reason: z.literal("too-large"),
      historyBytes: z.number().int().nonnegative(),
    }),
    z.object({
      chatId: idSchema,
      reason: lenient(
        [
          "kind-unsettled",
          "transfer-open",
          "repair-open",
          "quarantined",
          "owner-clash",
          "no-synced-copy",
          "on-target-computer",
        ],
        "unknown",
      ),
    }),
  ]),
);

/**
 * What the person chose in the overview. The server derives the chats and
 * folders that move from the task and these answers, never from the app:
 * - `to`: a team, or `personal`: the caller's own tasks (a team's task moves
 *   to the member who accepts its request).
 * - `targetHostId`: the one computer every agent that changes owner lands on.
 * - `privateChatIds`: private chats ticked to move (the team then sees them).
 * - `leaveChatIds`: chats on a switched-off computer left with the person.
 * - `cloudCopyChatIds`: chats that move from their last synced copy, because
 *   their computer is off or cannot take part in a move.
 * - `folders`: one answer per source folder, by its computer and its path
 *   there (`folderPath`: the directory its agents work in, a worktree or the
 *   workspace itself); `workspacePath`: the task's workspace it belongs to,
 *   as the computer reported it, which proves the folder is the task's;
 *   `repo`: the repo its remote names, `null` when it has none;
 *   `bring: false` moves its agents without its code.
 * - `bringUnpushedWork`: commits, edits and new files no remote holds travel.
 */
export const taskMovePlanSchema = lazySchema(() =>
  z.object({
    to: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("personal") }),
      z.object({ kind: z.literal("team"), environmentId: idSchema }),
    ]),
    targetHostId: idSchema,
    privateChatIds: z.array(idSchema).max(MAX_ITEMS),
    leaveChatIds: z.array(idSchema).max(MAX_ITEMS),
    cloudCopyChatIds: z.array(idSchema).max(MAX_ITEMS),
    folders: z
      .array(
        z.object({
          sourceHostId: idSchema,
          folderPath: pathSchema,
          workspacePath: pathSchema,
          repo: taskRepoIdentifierSchema.nullable(),
          bring: z.boolean(),
        }),
      )
      .max(MAX_ITEMS),
    bringUnpushedWork: z.boolean(),
  }),
);
export type TaskMovePlan = z.infer<typeof taskMovePlanSchema>;

/** `POST /api/tasks/move/preview`: the checks, with nothing written. */
export const taskMovePreviewRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema, plan: taskMovePlanSchema }),
);
export type TaskMovePreviewRequest = z.infer<
  typeof taskMovePreviewRequestSchema
>;

/**
 * Someone who can open the task now and cannot once it has moved; a kind this
 * build does not know reads as `unknown`.
 */
const taskMoveAccessLossSchema = lazySchema(() =>
  z.union([
    z.object({ kind: z.literal("person"), userId: idSchema }),
    z.object({ kind: z.literal("team"), environmentId: idSchema }),
    z.object({ kind: z.literal("organization"), organizationId: idSchema }),
    z.object({ kind: z.literal("link") }),
    unknownKindSchema,
  ]),
);

/**
 * A folder the move does not bring, and why; a reason this build does not
 * know reads as `unknown`.
 * - `other-members-computer`: it is on a member's own computer, not the
 *   computer of the person moving the task or one of the team's.
 * - `no-remote-to-person`: a move to a person brings only repositories with a
 *   remote; this folder has none.
 * - `no-common-owner`: its computer and the target computer share no owner
 *   and no team seat between them, so no code package can be sealed from one
 *   to the other. Its unpushed work stays; its pushed code still comes by
 *   the target's own clone. A folder with no remote stays whole.
 */
const taskMoveFolderNotBroughtSchema = lazySchema(() =>
  z.object({
    sourceHostId: idSchema,
    folderPath: pathSchema,
    reason: lenient(
      ["other-members-computer", "no-remote-to-person", "no-common-owner"],
      "unknown",
    ),
  }),
);
/**
 * `refusals`: empty when the task can move. `blockingChats`: chats that
 * cannot change owner now, and why. `stayingChats`: how many chats stay with
 * their owner (unticked private ones, ones left with the person).
 * `attachmentBytes`: the moving chats' images and files, in total. `repos`:
 * per repo of a brought folder, whether the target team's GitHub connection
 * covers it; an uncovered repo's folders move without code.
 * `foldersNotBrought`: folders the plan offered that the move does not bring
 * (their agents move without the code), or, for `no-common-owner`, whose
 * unpushed work it does not bring. `reposNeededOnTarget` (a move to a
 * person only): repos the person's computer must already have; a folder of
 * one it does not have moves without its code. Both are absent from an older
 * server.
 */
export const taskMovePreviewResponseSchema = lazySchema(() =>
  z.object({
    refusals: z.array(taskMoveRefusalCodeSchema).max(MAX_ITEMS),
    losesAccess: z.array(taskMoveAccessLossSchema).max(MAX_ITEMS),
    blockingChats: z.array(taskMoveBlockingChatSchema).max(MAX_ITEMS),
    stayingChats: z.number().int().nonnegative(),
    attachmentBytes: z.number().int().nonnegative(),
    repos: z
      .array(z.object({ repo: taskRepoIdentifierSchema, covered: z.boolean() }))
      .max(MAX_ITEMS),
    foldersNotBrought: z
      .array(taskMoveFolderNotBroughtSchema)
      .max(MAX_ITEMS)
      .optional(),
    reposNeededOnTarget: z
      .array(taskRepoIdentifierSchema)
      .max(MAX_ITEMS)
      .optional(),
  }),
);
export type TaskMovePreviewResponse = z.infer<
  typeof taskMovePreviewResponseSchema
>;

/**
 * `POST /api/tasks/move/start`: freezes the task and starts the move, or
 * refuses with a {@link TaskMoveRefusalCode}. Starting again with the same
 * `moveId` answers the same move. A team member accepting a request starts
 * it with the request's `moveId`.
 */
export const taskMoveStartRequestSchema = lazySchema(() =>
  z.object({
    taskId: idSchema,
    moveId: taskMoveIdSchema,
    plan: taskMovePlanSchema,
  }),
);
export type TaskMoveStartRequest = z.infer<typeof taskMoveStartRequestSchema>;

/**
 * `POST /api/tasks/move/request`: a team Admin asks a member to take the
 * team's task. Nothing freezes until the member accepts.
 */
export const taskMoveRequestRequestSchema = lazySchema(() =>
  z.object({
    taskId: idSchema,
    moveId: taskMoveIdSchema,
    recipientUserId: idSchema,
  }),
);
export type TaskMoveRequestRequest = z.infer<
  typeof taskMoveRequestRequestSchema
>;

/**
 * `POST /api/tasks/move/cancel` and `/decline`: whoever started it or an
 * Admin of the source team cancels a request or a move before its owner
 * changes; the member asked declines a request.
 */
export const taskMoveRefRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema, moveId: taskMoveIdSchema }),
);
export type TaskMoveRefRequest = z.infer<typeof taskMoveRefRequestSchema>;

/** `POST /api/tasks/move/get`: the task's newest move, `null` when it never moved. */
export const taskMoveGetRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema }),
);
export type TaskMoveGetRequest = z.infer<typeof taskMoveGetRequestSchema>;

/**
 * `POST /api/tasks/move/problem`: the person's answer to a folder that failed
 * to move: try it again, or move its agents without its code.
 */
export const taskMoveProblemRequestSchema = lazySchema(() =>
  z.object({
    taskId: idSchema,
    moveId: taskMoveIdSchema,
    sourceHostId: idSchema,
    folderPath: pathSchema,
    answer: z.enum(["retry", "without-code"]),
  }),
);
export type TaskMoveProblemRequest = z.infer<
  typeof taskMoveProblemRequestSchema
>;

/** One move with its chats and folders, as every route above answers it. */
export const taskMoveSchema = lazySchema(() =>
  z.object({
    moveId: taskMoveIdSchema,
    from: taskMovePlaceSchema,
    to: taskMovePlaceSchema,
    targetHostId: idSchema.nullable(),
    state: lenient(TASK_MOVE_STATES, "unknown"),
    endReason: lenient(TASK_MOVE_END_REASONS, "unknown").nullable(),
    chats: z
      .array(
        z.object({
          chatId: idSchema,
          state: lenient(TASK_MOVE_CHAT_STATES, "unknown"),
          // The computer the chat moved from; `null` for a chat taken from
          // its cloud copy. Absent from an older server.
          sourceHostId: idSchema.nullable().optional(),
        }),
      )
      .max(MAX_ITEMS),
    folders: z
      .array(
        z.object({
          sourceHostId: idSchema,
          folderPath: pathSchema,
          // The task's workspace the folder belongs to, the repo its remote
          // names (`null` for none) and the branch its source had checked
          // out when it packed it (`null` before, or detached): the names
          // the folder is shown by.
          workspacePath: pathSchema,
          repo: taskRepoIdentifierSchema.nullable(),
          branch: z.string().min(1).max(255).nullable(),
          state: lenient(TASK_MOVE_FOLDER_STATES, "unknown"),
        }),
      )
      .max(MAX_ITEMS),
    /**
     * The Admin who asked a member to take a team's task; `null` for any
     * other move, and for any reader other than the person who asked and the
     * member asked. Absent from an older server.
     */
    requestedByUserId: idSchema.nullable().optional(),
    /**
     * When an open request lapses, in epoch ms: 7 days after it was made.
     * `null` once the move is not `requested`. Absent from an older server.
     */
    expiresAt: z.number().int().nonnegative().nullable().optional(),
    /**
     * Present once the move is done: the agents whose connector thread the
     * move paused, because the new owner has not connected that workspace
     * (Slack) or because a site connects to one owner at a time (Jira). A
     * service this build does not know reads as `unknown`. Carries no thread
     * title or link. Absent from an older server.
     */
    pausedThreads: z
      .array(
        z.object({
          chatId: idSchema,
          provider: lenient(["slack", "jira"], "unknown"),
        }),
      )
      .max(MAX_ITEMS)
      .optional(),
  }),
);
export type TaskMove = z.infer<typeof taskMoveSchema>;

export const taskMoveResponseSchema = lazySchema(() =>
  z.object({ move: taskMoveSchema.nullable() }),
);
export type TaskMoveResponse = z.infer<typeof taskMoveResponseSchema>;
