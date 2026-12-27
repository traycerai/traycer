import { describe, expect, it } from "vitest";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import { flattenCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import {
  UNRESOLVED_MEMBERS,
  type MemberResolver,
} from "@/lib/identity/member-directory";
import {
  resolvePersonIdentity,
  type PersonIdentitySources,
} from "@/lib/identity/person-identity";
import type { AuthProfile } from "@/stores/auth/auth-store";

function sources(args: {
  readonly viewer: AuthProfile | null;
  readonly collaborators: ReadonlyArray<CollaboratorEntry>;
  readonly resolveMember: MemberResolver;
}): PersonIdentitySources {
  return {
    viewer: args.viewer,
    collaborators: flattenCollaborators(args.collaborators),
    resolveMember: args.resolveMember,
  };
}

const VIEWER: AuthProfile = {
  userId: "user-1",
  userName: "Viewer Name",
  email: "viewer@example.com",
  avatarUrl: "https://example.com/viewer.png",
};

const everyoneKnown: MemberResolver = (userId) => ({
  displayName: `Member ${userId}`,
  avatarUrl: `https://example.com/member-${userId}.png`,
});

describe("resolvePersonIdentity", () => {
  it("keeps the empty chat sender list stable until a collaborator arrives", () => {
    const empty = {
      viewer: VIEWER,
      collaborators: [],
      resolveMember: everyoneKnown,
    };
    const before = sources(empty);
    const loaded = sources({ ...empty, collaborators: [] });
    expect(loaded.collaborators).toBe(before.collaborators);
    expect(resolvePersonIdentity(loaded, "user-2")?.displayName).toBe(
      "Member user-2",
    );
    const joined = sources({
      ...empty,
      collaborators: [
        collaboratorEntry("user-2", {
          displayName: "Teammate",
          avatarUrl: "https://example.com/teammate.png",
        }),
      ],
    });
    expect(resolvePersonIdentity(joined, "user-2")?.displayName).toBe(
      "Teammate",
    );
  });

  it("answers the viewer from their own profile before any list", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: VIEWER,
        collaborators: [
          collaboratorEntry("user-1", {
            displayName: "Collaborator Name",
            avatarUrl: "https://example.com/collaborator.png",
          }),
        ],
        resolveMember: everyoneKnown,
      }),
      "user-1",
    );

    expect(resolved).toEqual({
      userId: "user-1",
      displayName: "Viewer Name",
      avatarUrl: "https://example.com/viewer.png",
    });
  });

  it("answers another person from the collaborators before the members", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: VIEWER,
        collaborators: [
          collaboratorEntry("user-2", {
            displayName: "Collaborator Name",
            avatarUrl: "https://example.com/collaborator.png",
          }),
        ],
        resolveMember: everyoneKnown,
      }),
      "user-2",
    );

    expect(resolved).toEqual({
      userId: "user-2",
      displayName: "Collaborator Name",
      avatarUrl: "https://example.com/collaborator.png",
    });
  });

  it("answers from the members when no collaborator is that person", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: VIEWER,
        collaborators: [],
        resolveMember: everyoneKnown,
      }),
      "user-3",
    );

    expect(resolved).toEqual({
      userId: "user-3",
      displayName: "Member user-3",
      avatarUrl: "https://example.com/member-user-3.png",
    });
  });

  it("answers null for a person no source knows", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: null,
        collaborators: [],
        resolveMember: UNRESOLVED_MEMBERS,
      }),
      "user-9",
    );

    expect(resolved).toBeNull();
  });

  it("reads a collaborator whose wire picture is an empty string as having no picture", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: null,
        collaborators: [
          collaboratorEntry("user-2", {
            displayName: "No Picture",
            avatarUrl: "",
          }),
        ],
        resolveMember: UNRESOLVED_MEMBERS,
      }),
      "user-2",
    );

    expect(resolved).toEqual({
      userId: "user-2",
      displayName: "No Picture",
      avatarUrl: null,
    });
  });

  it("leaves the name null for a member who has none, so the caller keeps its own", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: null,
        collaborators: [],
        resolveMember: () => ({
          displayName: null,
          avatarUrl: "https://example.com/nameless.png",
        }),
      }),
      "user-4",
    );

    expect(resolved).toEqual({
      userId: "user-4",
      displayName: null,
      avatarUrl: "https://example.com/nameless.png",
    });
  });

  it("keeps searching past a collaborator row that names only the id", () => {
    const resolved = resolvePersonIdentity(
      sources({
        viewer: null,
        collaborators: [collaboratorEntry("user-2", null)],
        resolveMember: everyoneKnown,
      }),
      "user-2",
    );

    expect(resolved).toEqual({
      userId: "user-2",
      displayName: "Member user-2",
      avatarUrl: "https://example.com/member-user-2.png",
    });
  });
});
