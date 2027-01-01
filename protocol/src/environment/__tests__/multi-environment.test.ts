import { describe, expect, it } from "vitest";
import { authenticatedUserResponseRecordV300 } from "@traycer/protocol/auth/registry";
import { createEpicRequestSchema } from "@traycer/protocol/host/epic/unary-schemas";
import {
  authenticatedUser31Schema,
  environmentStandingSchema,
  targetedOperationSchema,
} from "../multi-environment";
import {
  changeBytes,
  directory,
  readBytes,
  targetBytes,
  user30Bytes,
  user31Bytes,
} from "./multi-environment-fixtures";

describe("multi-environment protocol compatibility", () => {
  it("drops an unknown directory for 3.0 while 3.1 preserves missing and empty distinctly", () => {
    const user30: unknown = JSON.parse(user30Bytes);
    const user31: unknown = JSON.parse(user31Bytes);

    const legacy = authenticatedUserResponseRecordV300.schema.parse(user31);
    // The frozen reader converts timestamp strings to Dates.
    expect(JSON.parse(JSON.stringify(legacy))).toEqual(user30);
    const parsedUser31 = authenticatedUser31Schema.parse(user31);
    const parsedUser30 = authenticatedUser31Schema.parse(user30);
    expect(parsedUser31.environments.directory).toEqual(directory);
    expect(parsedUser30).toStrictEqual(legacy);
    const withRights = (capabilities: unknown[]) => ({
      ...parsedUser31,
      environments: {
        ...parsedUser31.environments,
        directory: {
          ...directory,
          authorized: directory.authorized.map((entry) => ({
            ...entry,
            capabilities,
          })),
        },
      },
    });
    expect(
      authenticatedUser31Schema.parse(withRights(["read", "futureRight"])),
    ).toEqual(parsedUser31);
    expect(
      authenticatedUser31Schema.safeParse(withRights(["read", 4])).success,
    ).toBe(false);

    const emptyDirectoryBytes = JSON.stringify({
      ...parsedUser31,
      environments: {
        ...parsedUser31.environments,
        directory: { authorized: [], owners: [], nextCursor: null },
      },
    });
    expect(
      authenticatedUser31Schema.parse(JSON.parse(emptyDirectoryBytes))
        .environments.directory,
    ).toEqual({ authorized: [], owners: [], nextCursor: null });
  });

  it("requires an explicit target after the legacy epic decoder strips it", () => {
    const targetFixture: unknown = JSON.parse(targetBytes);
    const parsedTarget = targetedOperationSchema.parse(targetFixture);
    const legacyEpic = createEpicRequestSchema.parse({
      epic: {
        id: "epic-1",
        title: "Task",
        initialUserPrompt: "Create task",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "todo",
        createdAt: 1_000,
        updatedAt: 1_000,
        createdBy: "person",
        version: "1.0.0",
      },
      repoIdentifiers: [{ owner: "owner", repo: "repo" }],
      workspaces: [{ workspacePath: "/workspace" }],
      ...parsedTarget,
    });
    const { target: _target, ...withoutTarget } = parsedTarget;

    expect(legacyEpic).not.toHaveProperty("target");
    expect(targetedOperationSchema.safeParse(withoutTarget).success).toBe(
      false,
    );
  });

  it("preserves different rights for the same role and rejects grants at the cut", () => {
    const readFixture: unknown = JSON.parse(readBytes);
    const readStanding = environmentStandingSchema.parse(readFixture);

    expect(
      environmentStandingSchema.safeParse({
        ...readStanding,
        subject: { ...readStanding.subject, lastCut: "5" },
      }).success,
    ).toBe(false);
    const changeFixture: unknown = JSON.parse(changeBytes);
    const changeStanding = environmentStandingSchema.parse(changeFixture);
    if (
      readStanding.authority.kind !== "granted" ||
      changeStanding.authority.kind !== "granted"
    ) {
      throw new Error("standing fixtures must contain granted authority");
    }
    expect(readStanding.authority.role).toBe(changeStanding.authority.role);
    expect(readStanding.authority.capabilities).toEqual(["read"]);
    expect(changeStanding.authority.capabilities).toEqual([
      "read",
      "changeSettings",
    ]);
    expect(readStanding.subject.personId).toBe(changeStanding.subject.personId);
    expect(readStanding.binding).toEqual(changeStanding.binding);
  });

  it("rejects a malformed grant revision", () => {
    const readFixture: unknown = JSON.parse(readBytes);
    const standing = environmentStandingSchema.parse(readFixture);
    expect(
      environmentStandingSchema.safeParse({
        ...standing,
        authority: { ...standing.authority, grantRevision: "not-a-decimal" },
      }).success,
    ).toBe(false);
  });
});
