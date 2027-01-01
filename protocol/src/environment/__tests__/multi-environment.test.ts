import { describe, expect, it } from "vitest";
import { authenticatedUserResponseRecordV300 } from "@traycer/protocol/auth/registry";
import { createEpicRequestSchema } from "@traycer/protocol/host/epic/unary-schemas";
import {
  authenticatedUser31Schema,
  environmentStandingSchema,
  targetedOperationSchema,
} from "../multi-environment";
import {
  editorBytes,
  targetBytes,
  user30Bytes,
  user31Bytes,
  viewerBytes,
} from "./multi-environment-fixtures";

describe("multi-environment protocol compatibility", () => {
  it("drops an unknown directory for 3.0 while 3.1 preserves missing and empty distinctly", () => {
    const user30: unknown = JSON.parse(user30Bytes);
    const user31: unknown = JSON.parse(user31Bytes);

    expect(
      authenticatedUserResponseRecordV300.schema.parse(user31).environments,
    ).not.toHaveProperty("directory");
    const parsedUser31 = authenticatedUser31Schema.parse(user31);
    const parsedUser30 = authenticatedUser31Schema.parse(user30);
    expect(parsedUser31.environments.directory).toMatchObject({
      authorized: [
        {
          name: "Default",
          environmentId: "env_00000000000000000000000001",
          role: "viewer",
          capabilities: ["read"],
        },
      ],
      owners: [{ total: 2, directoryRevision: "4" }],
      nextCursor: null,
    });
    expect(parsedUser30.environments).not.toHaveProperty("directory");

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

  it("keeps environment standing roles independent of the legacy user record", () => {
    const user30: unknown = JSON.parse(user30Bytes);
    const user31: unknown = JSON.parse(user31Bytes);
    const legacyUser30 =
      authenticatedUserResponseRecordV300.schema.parse(user30);
    const legacyUser31 =
      authenticatedUserResponseRecordV300.schema.parse(user31);
    const viewerFixture: unknown = JSON.parse(viewerBytes);
    const editorFixture: unknown = JSON.parse(editorBytes);
    const viewer = environmentStandingSchema.parse(viewerFixture);
    const editor = environmentStandingSchema.parse(editorFixture);

    expect(legacyUser31.user).toEqual(legacyUser30.user);
    expect(viewer.subject.personId).toBe(editor.subject.personId);
    expect(viewer.seatId).toBe(editor.seatId);
    expect(viewer.authority.kind).toBe("granted");
    expect(editor.authority.kind).toBe("granted");
    if (
      viewer.authority.kind !== "granted" ||
      editor.authority.kind !== "granted"
    ) {
      throw new Error("standing fixtures must contain granted authority");
    }
    expect(viewer.authority.role).toBe("viewer");
    expect(editor.authority.role).toBe("editor");
    expect(
      environmentStandingSchema.safeParse({
        ...viewer,
        subject: { ...viewer.subject, lastCut: viewer.authority.grantRevision },
      }).success,
    ).toBe(false);
  });
});
