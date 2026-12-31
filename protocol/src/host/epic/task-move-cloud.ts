import { z } from "zod";
import { CONNECTOR_PROVIDER_IDS } from "@traycer/protocol/environment/connector-bindings";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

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

/**
 * - `requested`: a team asked a member to take the task; nothing is frozen.
 * - `preparing`: the task is frozen and copied; cancel puts it back as it was.
 * - `committed`: the owner changed; the move can only finish.
 * - `done`, `cancelled`: ended, with an end reason.
 * - `rolling_back`: cancelled, copies being removed.
 */
const TASK_MOVE_STATES = [
  "requested",
  "preparing",
  "committed",
  "done",
  "rolling_back",
  "cancelled",
] as const;

const TASK_MOVE_END_REASONS = [
  "moved",
  "cancelled",
  "declined",
  "expired",
  "auto-cancelled",
] as const;
/**
 * Why a move ended. `auto-cancelled`: the move ended itself, for no progress
 * in 24 hours or a precondition lost on the way (a seat, the team's plan).
 */
export const taskMoveEndReasonSchema = lazySchema(() =>
  z.enum(TASK_MOVE_END_REASONS),
);
export type TaskMoveEndReason = z.infer<typeof taskMoveEndReasonSchema>;

/** Where one moving chat is: sent from its computer, copied in the cloud, re-owned. */
const TASK_MOVE_CHAT_STATES = [
  "pending",
  "published",
  "copying",
  "copied",
  "rekeyed",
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
 * - `TASK_LOCAL_ONLY`: the task is not in Traycer cloud yet; opening it brings it there.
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
 * What the person chose in the review. The server derives the chats that move
 * from the task and these answers, never from the app:
 * - `to`: a team, or `personal`: the caller's own tasks (a team's task moves
 *   to the member who accepts its request).
 * - `targetHostId`: the one computer every agent that changes owner lands on.
 * - `privateChatIds`: private chats ticked to move (the team then sees them).
 * - `leaveChatIds`: chats on a switched-off computer left with the person.
 * - `cloudCopyChatIds`: chats that move from their last synced copy, because
 *   their computer is off or cannot take part in a move.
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
  }),
);
export type TaskMovePlan = z.infer<typeof taskMovePlanSchema>;

/** `POST /api/tasks/move/preview`: the checks, with nothing written. */
export const taskMovePreviewRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema, plan: taskMovePlanSchema }),
);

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

const taskMoveProviderSchema = lazySchema(() =>
  lenient(CONNECTOR_PROVIDER_IDS, "unknown"),
);

/**
 * One active external channel or trigger binding on a moving chat whose
 * install is outside the destination environment:
 * - `may_pause`: a matching workspace/site install could re-link at commit, or
 *   connecting Slack before moving could allow it (still provisional because
 *   shared-install grants and conversation hash collisions settle at commit).
 * - `keepsRunning`: beside `may_pause`, when the re-link is proved now. Absent
 *   from an older server. It is no `outcome` of its own because an older app
 *   reads a value it does not know as a pause.
 * - `will_pause`: a provider that never auto-relinks across environments, or
 *   an install whose workspace/site does not match.
 * - `canConnectToPrevent`: `true` when connecting or granting the provider in
 *   the destination environment before starting the move could prevent a pause
 *   (Slack without a granted matching destination install).
 */
export const taskMoveBindingImpactSchema = lazySchema(() =>
  z.object({
    chatId: idSchema,
    provider: taskMoveProviderSchema,
    scopeLabel: z.string().min(1).max(255).nullable(),
    outcome: lenient(["may_pause", "will_pause"], "unknown"),
    keepsRunning: z.boolean().optional(),
    canConnectToPrevent: z.boolean(),
  }),
);
export type TaskMoveBindingImpact = z.infer<typeof taskMoveBindingImpactSchema>;

/**
 * `refusals`: empty when the task can move. `blockingChats`: chats that
 * cannot change owner now, and why. `stayingChats`: how many chats stay with
 * their owner (unticked private ones, ones left with the person).
 * `bindingImpacts`: moving chats' active external channel and trigger bindings
 * off the destination environment that may or will pause at commit.
 */
export const taskMovePreviewResponseSchema = lazySchema(() =>
  z.object({
    refusals: z.array(taskMoveRefusalCodeSchema).max(MAX_ITEMS),
    losesAccess: z.array(taskMoveAccessLossSchema).max(MAX_ITEMS),
    blockingChats: z.array(taskMoveBlockingChatSchema).max(MAX_ITEMS),
    stayingChats: z.number().int().nonnegative(),
    bindingImpacts: z
      .array(taskMoveBindingImpactSchema)
      .max(MAX_ITEMS)
      .default([]),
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

/**
 * `POST /api/tasks/move/cancel` and `/decline`: whoever started it or an
 * Admin of the source team cancels a request or a move before its owner
 * changes; the member asked declines a request.
 */
export const taskMoveRefRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema, moveId: taskMoveIdSchema }),
);

/** `POST /api/tasks/move/get`: the task's newest move, `null` when it never moved. */
export const taskMoveGetRequestSchema = lazySchema(() =>
  z.object({ taskId: idSchema }),
);

/** One move with its chats, as every route above answers it. */
export const taskMoveSchema = lazySchema(() =>
  z.object({
    moveId: taskMoveIdSchema,
    from: taskMovePlaceSchema,
    to: taskMovePlaceSchema,
    targetHostId: idSchema.nullable(),
    state: lenient(TASK_MOVE_STATES, "unknown"),
    endReason: z
      .enum([...TASK_MOVE_END_REASONS, "unknown"])
      .catch("unknown")
      .nullable(),
    chats: z
      .array(
        z.object({
          chatId: idSchema,
          state: lenient(TASK_MOVE_CHAT_STATES, "unknown"),
          // The computer the chat moved from; `null` for a chat taken from
          // its cloud copy.
          sourceHostId: idSchema.nullable(),
          // The chat's own owner key (`chats.owner_user_id`) before the move,
          // which differs from `from` when a collaborator's shared personal
          // chat moves with the task.
          fromOwnerUserId: idSchema.nullable().optional(),
          // The chat's `owner_epoch` under its new owner once `rekeyed`, so an
          // older cached record of the same owner never outranks `targetHostId`.
          ownerEpoch: z.number().int().nonnegative().nullable().optional(),
        }),
      )
      .max(MAX_ITEMS),
    /**
     * The Admin who asked a member to take a team's task; `null` for any
     * other move, and for any reader other than the person who asked and the
     * member asked.
     */
    requestedByUserId: idSchema.nullable(),
    /**
     * When an open request lapses, in epoch ms: 7 days after it was made.
     * `null` once the move is not `requested`.
     */
    expiresAt: z.number().int().nonnegative().nullable(),
    /**
     * Once the move is done, the agents whose connector binding or thread the
     * move paused off the destination environment. A service this build does
     * not know reads as `unknown`. Empty before the move is done.
     */
    pausedThreads: z
      .array(
        z.object({
          chatId: idSchema,
          provider: taskMoveProviderSchema,
          scopeLabel: z.string().min(1).max(255).nullable().optional(),
        }),
      )
      .max(MAX_ITEMS),
  }),
);
export type TaskMove = z.infer<typeof taskMoveSchema>;

/**
 * `startsAllowed`: false while starting a move is switched off. Reading a
 * move is never refused, so a running move is still followed to its end.
 */
export const taskMoveResponseSchema = lazySchema(() =>
  z.object({ move: taskMoveSchema.nullable(), startsAllowed: z.boolean() }),
);
export type TaskMoveResponse = z.infer<typeof taskMoveResponseSchema>;
