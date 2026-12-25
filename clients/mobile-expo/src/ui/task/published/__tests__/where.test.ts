import "../../__tests__/storage";
import { describe, expect, it } from "vitest";
import { cloudChat } from "../../__tests__/fixtures";
import type { Place, Places } from "../../live";
import { kindOf, onTeamComputer, opensLive } from "../where";

const onTeam = cloudChat("chat", {
  identity: { taskId: "task", chatId: "chat", ownerUserId: "env_team" },
});
const onMember = cloudChat("chat", {});

const places = (away: Place["away"]): Places =>
  new Map([["their-host", { name: "Computer", away }]]);

describe("onTeamComputer", () => {
  it("is true for a team's computer and false for a member's", () => {
    expect(onTeamComputer(onTeam)).toBe(true);
    expect(onTeamComputer(onMember)).toBe(false);
  });
});

describe("opensLive", () => {
  it.each<[Place["away"], boolean]>([
    [null, true],
    ["Asleep", true],
    ["Offline", false],
  ])("opens a team chat whose computer is away as %s: %s", (away, live) => {
    expect(opensLive(onTeam, places(away))).toBe(live);
  });

  it("does not open live on a member's computer or an unlisted one", () => {
    expect(opensLive(onMember, places(null))).toBe(false);
    expect(opensLive(onTeam, new Map())).toBe(false);
  });
});

describe("kindOf", () => {
  it("reads the stated kind, and plain chat before there is one", () => {
    expect(kindOf(onMember)).toBe("bot");
    expect(kindOf(cloudChat("chat", { chatKind: "thread" }))).toBe("thread");
    expect(kindOf(cloudChat("chat", { chatKind: undefined }))).toBe("chat");
  });
});
