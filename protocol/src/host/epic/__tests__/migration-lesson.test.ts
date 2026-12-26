import { describe, expect, it } from "vitest";
import {
  closeMigrationLessonRequestSchema,
  closeMigrationLessonResponseSchema,
  migrationLessonSettingsRequestSchema,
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

  it("refuses a Settings set without a tick", () => {
    expect(
      migrationLessonSettingsRequestSchema.safeParse({ action: "set" }).success,
    ).toBe(false);
  });
});
