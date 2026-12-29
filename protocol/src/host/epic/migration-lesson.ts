/**
 * The lesson a person sees once in a task that was migrated: the word the host
 * sends about it (`lesson` on `epic.status.subscribe@1.6`), and the two calls
 * that save what the person did with it.
 *
 * The host decides whether it shows by itself. An app never decides that on the
 * tick, a date or the task's chats.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const timestampSchema = lazySchema(() => z.number().int().nonnegative());

/**
 * What the host says about the lesson, to one person, for one task:
 *
 * - `expected`: the task is migrating and this person has an old chat in it.
 *   The lesson shows during the wait.
 * - `pending`: the task was migrated and the host does not know the answer
 *   yet. A lesson that is open stays open. It never opens one.
 * - `due`: show it. `migratedAt` names the migration it is about, and
 *   `hideForOtherTasks` is the saved tick, `unset` for a person who never
 *   chose. With the tick on the word is `hidden`, so `on` is not a value here.
 * - `hidden`: the tick is on, and `lesson` is the word the host would say
 *   without it. It counts as absent, except in a window the person asked for in
 *   this task: there it counts as the word inside.
 *
 * Absent: nothing to show, tick or no tick, and an open lesson closes.
 *
 * A host sends a word only if it serves `epic.closeMigrationLesson`. The word
 * is that statement: an app needs no other proof that the close can be saved.
 */
export const epicMigrationLessonSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("expected") }),
    z.object({ state: z.literal("pending") }),
    z.object({
      state: z.literal("due"),
      migratedAt: timestampSchema,
      hideForOtherTasks: z.enum(["off", "unset"]),
    }),
    z.object({
      state: z.literal("hidden"),
      lesson: z.discriminatedUnion("state", [
        z.object({ state: z.literal("expected") }),
        z.object({ state: z.literal("pending") }),
        z.object({ state: z.literal("due"), migratedAt: timestampSchema }),
      ]),
    }),
  ]),
);
export type EpicMigrationLesson = z.infer<typeof epicMigrationLessonSchema>;

/** A tick the person set: "Don't show for other migrated tasks". */
const migrationLessonTickSchema = lazySchema(() => z.enum(["on", "off"]));

/**
 * Why nothing was saved or read. A reason this build does not know is `other`.
 *
 * - `not-own-computer`: this computer keeps no such record for the caller, as
 *   a team's computer does not. Asking again does not help.
 * - `not-known-yet`: the person's record has not reached this computer.
 * - `not-saved`: it could not be stored now. The same call may be sent again.
 */
const migrationLessonRefusedSchema = lazySchema(() =>
  z.object({
    outcome: z.literal("refused"),
    reason: z
      .enum(["not-own-computer", "not-known-yet", "not-saved", "other"])
      .catch("other"),
  }),
);

/**
 * `epic.closeMigrationLesson@1.0`: the person closed the lesson of the
 * migration `migratedAt` names, so it does not come back for that task on any
 * of their devices.
 *
 * `hideForOtherTasks` is the tick as Continue left it. Esc sends none, and the
 * saved tick stays as it was.
 *
 * `saved` means the close is stored on that computer. A second call for the
 * same close waits for that same save.
 *
 * Optional and off the released floor. A host that does not serve it sends no
 * `lesson` word. Should one do so all the same, the call is unsupported there,
 * and an app treats that as a close that was not saved, like any other.
 */
export const closeMigrationLessonRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    migratedAt: timestampSchema,
    hideForOtherTasks: migrationLessonTickSchema.optional(),
  }),
);
export type CloseMigrationLessonRequest = z.infer<
  typeof closeMigrationLessonRequestSchema
>;

export const closeMigrationLessonResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("saved") }),
    migrationLessonRefusedSchema,
  ]),
);
export type CloseMigrationLessonResponse = z.infer<
  typeof closeMigrationLessonResponseSchema
>;

export const epicCloseMigrationLessonV10 = defineRpcContract({
  method: "epic.closeMigrationLesson",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: closeMigrationLessonRequestSchema,
  responseSchema: closeMigrationLessonResponseSchema,
});

/**
 * `epic.migrationLessonSettings@1.0`: the person's own answer for Settings,
 * for no task in particular. `read` changes nothing; `set` saves the tick,
 * and the last one to arrive stands. Both answer what is saved after the call,
 * and an app shows that answer, not what it sent.
 *
 * `hasMigratedTask` is whether the person has a migrated task, whatever the
 * tick says. Optional and off the released floor.
 */
export const migrationLessonSettingsRequestSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("read") }),
    z.object({
      action: z.literal("set"),
      hideForOtherTasks: migrationLessonTickSchema,
    }),
  ]),
);
export type MigrationLessonSettingsRequest = z.infer<
  typeof migrationLessonSettingsRequestSchema
>;

export const migrationLessonSettingsResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("answered"),
      hasMigratedTask: z.boolean(),
      hideForOtherTasks: z.enum(["on", "off", "unset"]),
    }),
    migrationLessonRefusedSchema,
  ]),
);
export type MigrationLessonSettingsResponse = z.infer<
  typeof migrationLessonSettingsResponseSchema
>;

export const epicMigrationLessonSettingsV10 = defineRpcContract({
  method: "epic.migrationLessonSettings",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: migrationLessonSettingsRequestSchema,
  responseSchema: migrationLessonSettingsResponseSchema,
});
