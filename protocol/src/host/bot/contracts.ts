import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  botListChangedClientFrameSchema,
  botListChangedOpenRequestSchema,
  botListChangedServerFrameSchema,
  botMemorySubscribeClientFrameSchema,
  botMemorySubscribeOpenRequestSchema,
  botMemorySubscribeServerFrameSchema,
  botSubscribeClientFrameSchema,
  botSubscribeOpenRequestSchema,
  botSubscribeServerFrameSchema,
  botSubscribeServerFrameSchemaV10,
  botSubscribeServerFrameSchemaV11,
  botSubscribeServerFrameSchemaV12,
  botSubscribeServerFrameSchemaV13,
  botSubscribeServerFrameSchemaV14,
  botSubscribeServerFrameSchemaV15,
} from "./schemas";

/**
 * The `bot.*` streams stay registered because released hosts advertise them
 * in their `/stream` manifest. No client in this tree opens them.
 */

/**
 * `bot.subscribe@1.0` - the bot row, its task list with cadence and last
 * check-in, the open-request count and the bound host, as one snapshot
 * re-sent on change, and what the bot's running chats are doing, one entry
 * per change. Replaces polling for Home and the bot tab.
 */
export const botSubscribeV10 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV10,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.1` (T69): an activity entry says why its session is
 * `failed` or `parked` (`reason`). A 1.0 subscriber's frames carry none.
 */
export const botSubscribeV11 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV11,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.2` (T84): the snapshot names the bot's chats subscribed to
 * the person's notification feed (`notificationSubscriptions`). A 1.1
 * subscriber's snapshot carries none.
 */
export const botSubscribeV12 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV12,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.3` (T82): each task entry says where the task came from:
 * whether the bot spun it, its label, the request it was set up for and the
 * thread that set it up. A 1.2 subscriber's entries carry none.
 */
export const botSubscribeV13 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV13,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.4`: each notification subscription carries when it started
 * (`since`). A 1.3 subscriber's snapshot omits that field. Each
 * task entry's pause, stop and pending Run now, each subscription's digests,
 * and the stopped watches all default to `null`.
 */
export const botSubscribeV14 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV14,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.5` (T89): each task entry carries what its agents wait on
 * a person for (`inputNeeded`), and the snapshot this subscriber's own
 * answers and decisions still on their way to a task's host
 * (`surfaceActions`). A 1.4 subscriber's snapshot carries neither.
 */
export const botSubscribeV15 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchemaV15,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.subscribe@1.6` (T71): a failed turn's reason may offer
 * `update-provider`, which updates the provider's command-line tool on the
 * bot's host. A 1.5 subscriber's frames carry `none` in its place.
 */
export const botSubscribeV16 = defineStreamRpcContract({
  method: "bot.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: botSubscribeOpenRequestSchema,
  serverFrameSchema: botSubscribeServerFrameSchema,
  clientFrameSchema: botSubscribeClientFrameSchema,
});

/**
 * `bot.listChanged@1.0` - a payload-free `changed` frame each time the bot
 * list of one of the subscriber's environments moves elsewhere (a teammate's
 * create, rename, run-settings change, claim or delete), so Home and the bot
 * tab refetch `bot.list` without waiting for focus. The host learns of it
 * from the environment room's bots doorbell; focus stays the backup.
 */
export const botListChangedV10 = defineStreamRpcContract({
  method: "bot.listChanged",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: botListChangedOpenRequestSchema,
  serverFrameSchema: botListChangedServerFrameSchema,
  clientFrameSchema: botListChangedClientFrameSchema,
});

/**
 * `bot.memory.subscribe@1.0` (T87) - what a bot knows: the entries of the
 * environment's memory pool tagged the bot or `all`, whole, on open and
 * after every change to the pool. Read-only: nothing on the stream changes
 * an entry; the bot writes them through its memory tool.
 */
export const botMemorySubscribeV10 = defineStreamRpcContract({
  method: "bot.memory.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: botMemorySubscribeOpenRequestSchema,
  serverFrameSchema: botMemorySubscribeServerFrameSchema,
  clientFrameSchema: botMemorySubscribeClientFrameSchema,
});
