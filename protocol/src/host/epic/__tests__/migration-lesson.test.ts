import { describe, expect, it } from "vitest";
import {
  closeMigrationLessonRequestSchema,
  closeMigrationLessonResponseSchema,
  migrationLessonSettingsRequestSchema,
  migrationLessonSettingsResponseSchema,
} from "../migration-lesson";

describe("migration lesson calls", () => {
  it("keeps an omitted close tick omitted", () => {
    const request = closeMigrationLessonRequestSchema.parse({
      epicId: "epic-1",
      migratedAt: 10,
    });
    expect(request).not.toHaveProperty("hideForOtherTasks");
  });

  it("reads an unknown refusal reason as other", () => {
    expect(
      closeMigrationLessonResponseSchema.parse({
        outcome: "refused",
        reason: "future-reason",
      }),
    ).toEqual({ outcome: "refused", reason: "other" });
  });

  it.each(["on", "off", "unset"])(
    "keeps the answered Settings tick %s and task history",
    (hideForOtherTasks) => {
      expect(
        migrationLessonSettingsResponseSchema.parse({
          outcome: "answered",
          hasMigratedTask: true,
          hideForOtherTasks,
        }),
      ).toEqual({
        outcome: "answered",
        hasMigratedTask: true,
        hideForOtherTasks,
      });
    },
  );

  it("reads an unknown Settings refusal reason as other", () => {
    expect(
      migrationLessonSettingsResponseSchema.parse({
        outcome: "refused",
        reason: "future-reason",
      }),
    ).toEqual({ outcome: "refused", reason: "other" });
  });

  it("refuses a Settings set without a tick", () => {
    expect(
      migrationLessonSettingsRequestSchema.safeParse({ action: "set" }).success,
    ).toBe(false);
  });
});
