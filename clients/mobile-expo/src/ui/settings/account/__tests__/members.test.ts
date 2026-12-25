import { expect, it, vi } from "vitest";
import { readTeam } from "../members";

// The screen's native UI and file modules do not load in Node.
vi.mock("react-native", () => ({}));
vi.mock("../../../../native/files", () => ({}));
vi.mock("../../controls", () => ({}));
vi.mock("../../frame", () => ({}));
vi.mock("../../../appearance", () => ({}));
vi.mock("../claimComputer", () => ({}));
vi.mock("../teamComputers", () => ({}));

function member(userId: string) {
  return {
    userId,
    displayName: null,
    avatarUrl: null,
    email: null,
    effectiveRole: "viewer" as const,
    linkedPlan: false,
    inviteState: "accepted" as const,
    invitedAddress: null,
  };
}

it("walks every page once, keeping the first page's notice fields", async () => {
  const pages: Record<string, Parameters<typeof readTeam>[0]> = {
    first: async () => ({
      members: [member("a")],
      legacyMembers: ["a"],
      legacyRoleNoticeSeenAt: 5,
      nextCursor: "second",
    }),
    second: async () => ({
      members: [member("b")],
      legacyMembers: [],
      legacyRoleNoticeSeenAt: null,
      // A cursor already walked ends the read.
      nextCursor: "second",
    }),
  };
  const read = vi.fn(async (cursor: string | null) => {
    const page = pages[cursor ?? "first"];
    if (page === undefined) throw new Error("unknown cursor");
    return page(cursor);
  });
  await expect(readTeam(read)).resolves.toEqual({
    members: [member("a"), member("b")],
    legacyMembers: ["a"],
    legacyRoleNoticeSeenAt: 5,
  });
  expect(read).toHaveBeenCalledTimes(2);
});
