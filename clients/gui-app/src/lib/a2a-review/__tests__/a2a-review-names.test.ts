import { describe, expect, it } from "vitest";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
  a2aReviewShortIds,
  a2aReviewTeamLabels,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import { reviewSummary } from "./a2a-review-fixtures";

const distinct = (handles: ReadonlyMap<string, string>): boolean =>
  new Set(handles.values()).size === handles.size;

describe("a2aReviewShortIds", () => {
  it("gives each id the last four characters when no other id reads the same", () => {
    const handles = a2aReviewShortIds(["user_aaaaWXYZ", "user_bbbbABCD"]);

    expect(handles.get("user_aaaaWXYZ")).toBe("WXYZ");
    expect(handles.get("user_bbbbABCD")).toBe("ABCD");
  });

  it("grows only the ids that collide, one character at a time, until they differ", () => {
    const handles = a2aReviewShortIds(["id-a-1234", "id-b-1234", "id-c-ZZZZ"]);

    expect(handles.get("id-a-1234")).toBe("a-1234");
    expect(handles.get("id-b-1234")).toBe("b-1234");
    expect(handles.get("id-c-ZZZZ")).toBe("ZZZZ");
    expect(distinct(handles)).toBe(true);
  });

  it("keeps a whole short id apart from the longer id it is the tail of", () => {
    const handles = a2aReviewShortIds(["1234", "AB1234"]);

    expect(handles.get("1234")).toBe("1234");
    expect(handles.get("AB1234")).toBe("B1234");
  });

  it("separates three ids where one is the whole tail of the other two", () => {
    const handles = a2aReviewShortIds(["abcd", "zabcd", "yabcd"]);

    expect(handles.get("abcd")).toBe("abcd");
    expect(handles.get("zabcd")).toBe("zabcd");
    expect(handles.get("yabcd")).toBe("yabcd");
    expect(distinct(handles)).toBe(true);
  });

  it("shows an id shorter than four characters whole", () => {
    expect(a2aReviewShortIds(["ab"]).get("ab")).toBe("ab");
  });

  it("answers once for an id given twice", () => {
    const handles = a2aReviewShortIds(["same-WXYZ", "same-WXYZ"]);

    expect([...handles.entries()]).toEqual([["same-WXYZ", "WXYZ"]]);
  });
});

describe("a2aReviewSenderName", () => {
  const VIEWER = "user_viewer0001";
  const naming = (overrides: Partial<A2aReviewNaming>): A2aReviewNaming => ({
    viewerId: VIEWER,
    teamLabels: new Map(),
    shortIds: new Map(),
    ...overrides,
  });
  const from = (principal: { kind: "user" | "team"; id: string }) =>
    reviewSummary("r-1", {
      sender: {
        principal,
        environmentId: "env_sender",
        taskId: "task-1",
        agentId: "agent-1",
      },
    });

  it("says You for the very account the queue was opened for", () => {
    expect(
      a2aReviewSenderName(from({ kind: "user", id: VIEWER }), naming({})),
    ).toBe("You");
  });

  it("names another person by kind and short handle", () => {
    const id = "user_other8D2K";
    expect(
      a2aReviewSenderName(
        from({ kind: "user", id }),
        naming({ shortIds: a2aReviewShortIds([id]) }),
      ),
    ).toBe("Person 8D2K");
  });

  it("never says You for a team, even one whose id equals the viewer's", () => {
    const name = a2aReviewSenderName(
      from({ kind: "team", id: VIEWER }),
      naming({}),
    );

    expect(name).not.toBe("You");
    expect(name.startsWith("Team ")).toBe(true);
  });

  it("uses the team name the person's organization environments give", () => {
    const teamLabels = a2aReviewTeamLabels([
      { ownerKind: "organization", ownerId: "team-1", label: "Platform" },
    ]);

    expect(
      a2aReviewSenderName(
        from({ kind: "team", id: "team-1" }),
        naming({ teamLabels }),
      ),
    ).toBe("Platform");
  });

  it("falls back to kind and handle for a team no environment names", () => {
    const id = "team_unknownQ7XP";
    expect(
      a2aReviewSenderName(
        from({ kind: "team", id }),
        naming({ shortIds: a2aReviewShortIds([id]) }),
      ),
    ).toBe("Team Q7XP");
  });

  it("does not read a team's name off a person with the same id", () => {
    const teamLabels = a2aReviewTeamLabels([
      { ownerKind: "organization", ownerId: "team-1", label: "Platform" },
    ]);

    const name = a2aReviewSenderName(
      from({ kind: "user", id: "team-1" }),
      naming({ teamLabels }),
    );

    expect(name).not.toBe("Platform");
    expect(name.startsWith("Person ")).toBe(true);
  });
});

describe("a2aReviewTeamLabels", () => {
  it("keeps only organization environments with a label, by their owner id", () => {
    const labels = a2aReviewTeamLabels([
      { ownerKind: "organization", ownerId: "team-1", label: "Platform" },
      { ownerKind: "user", ownerId: "team-2", label: "Personal" },
      { ownerKind: "organization", ownerId: "team-3", label: "   " },
    ]);

    expect([...labels.entries()]).toEqual([["team-1", "Platform"]]);
  });

  it("is empty while the environments are not loaded", () => {
    expect(a2aReviewTeamLabels(undefined).size).toBe(0);
  });
});

describe("a2aReviewBotName", () => {
  it("names a bot by its short id only, whatever team labels exist", () => {
    const review = reviewSummary("r-1", {
      target: { taskId: "task-bot", botId: "bot-id-K3M9", hostId: "host-b" },
    });
    const teamLabels = new Map([["bot-id-K3M9", "A friendly name"]]);

    expect(
      a2aReviewBotName(review, {
        viewerId: "user-me",
        teamLabels,
        shortIds: a2aReviewShortIds(["bot-id-K3M9"]),
      }),
    ).toBe("Bot K3M9");
  });
});
