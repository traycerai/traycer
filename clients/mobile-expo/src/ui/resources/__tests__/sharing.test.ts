import type {
  EpicCollaboratorsView,
  EpicCollaboratorView,
  EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { inviteKey, type QueuedInvite } from "@/lib/epic-invites";
import { describe, expect, it } from "vitest";
import type { AccessChange } from "../sharing/access";
import { sendInvites } from "../sharing/invites";
import { teamRows, type ShareableTeam } from "../sharing/teams";

const person = (userId: string): EpicCollaboratorView => ({
  key: userId,
  userId,
  displayName: userId,
  email: `${userId}@example.com`,
  handle: `${userId}-handle`,
  avatarUrl: null,
  role: "editor",
  accessSource: "direct-user",
  teamId: null,
  teamName: null,
});
const view = (
  directUsers: readonly EpicCollaboratorView[],
): EpicCollaboratorsView => ({
  directUsers,
  teams: [],
  ownerTeam: null,
  flatRows: directUsers,
});

describe("sendInvites", () => {
  const byEmail: QueuedInvite = {
    identifier: "Known@example.com",
    identifierType: "email",
    role: "editor",
  };
  const byHandle: QueuedInvite = {
    identifier: "known-handle",
    identifierType: "github_handle",
    role: "editor",
  };
  const newcomer: QueuedInvite = {
    identifier: "newcomer@example.com",
    identifierType: "email",
    role: "editor",
  };
  const queue = [byEmail, byHandle, newcomer];
  const people = [person("known")];
  const answer = view([person("known"), person("newcomer")]);

  async function send(refuse: AccessChange["method"] | null, unknown: boolean) {
    const calls: AccessChange[] = [];
    const outcome = await sendInvites({
      queue,
      people,
      change: async (next) => {
        calls.push(next);
        if (next.method === refuse) throw new Error("no");
        return answer;
      },
      onFailure: () => unknown,
    });
    return { calls, outcome };
  }

  it("sends one change for an email and a handle naming one person", async () => {
    const { calls, outcome } = await send(null, false);
    expect(calls[0]).toEqual({
      method: "epic.batchUpdateRoles",
      input: {
        intent: "invite",
        changes: [{ userId: "known", newRole: "editor" }],
      },
    });
    expect(outcome.sent).toEqual(new Set(queue.map(inviteKey)));
    expect(outcome.updated).toEqual([byEmail]);
    expect(outcome.invited).toEqual([newcomer]);
    expect(outcome.failed).toEqual([]);
  });

  it("reports a refused call as failed and still sends the next one", async () => {
    const { calls, outcome } = await send("epic.batchUpdateRoles", false);
    expect(calls.map((call) => call.method)).toEqual([
      "epic.batchUpdateRoles",
      "epic.grantAccess",
    ]);
    expect(outcome.failed).toEqual([byEmail, byHandle]);
    expect(outcome.sent).toEqual(new Set([inviteKey(newcomer)]));
  });

  it("keeps an unknown outcome queued without calling it failed", async () => {
    const { outcome } = await send("epic.batchUpdateRoles", true);
    expect(outcome.failed).toEqual([]);
    expect(outcome.sent).toEqual(new Set([inviteKey(newcomer)]));
  });
});

describe("teamRows", () => {
  const shared: EpicTeamCollaboratorView = {
    key: "t-shared",
    teamId: "shared",
    teamName: "Shared team",
    role: "editor",
    members: [person("known")],
  };
  const owner: EpicTeamCollaboratorView = {
    ...shared,
    key: "t-owner",
    teamId: "owner",
  };
  const own: readonly ShareableTeam[] = [
    "shared",
    "owner",
    "other",
    "movable",
  ].map((teamId) => ({ teamId, slug: `${teamId}-slug`, avatarUrl: null }));
  const access = { teams: [shared], ownerTeam: owner };

  it("offers only teams that neither own nor already have the task", () => {
    expect(
      teamRows(access, own, true, new Set()).map((row) => [
        row.teamId,
        row.shared,
      ]),
    ).toEqual([
      ["shared", { role: "editor", members: 1 }],
      ["other", null],
      ["movable", null],
    ]);
  });

  it("lists only the teams the task can move to when it cannot be shared", () => {
    const movable = new Set(["shared", "owner", "movable"]);
    expect(
      teamRows(access, own, false, movable).map((row) => row.teamId),
    ).toEqual(["shared", "movable"]);
  });
});
