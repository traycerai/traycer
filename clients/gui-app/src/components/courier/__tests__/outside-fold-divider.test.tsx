import { describe, expect, it } from "vitest";
import {
  previewConversations,
  type ActivityLine,
  type Conversation,
} from "@/components/courier/outside-activity";

function conversation(
  id: string,
  state: "failed" | "active" | "answered" | "unanswered",
): Conversation {
  return {
    id,
    place: `place-${id}`,
    name: id,
    provider: "slack",
    parts: [],
    at: Number(id),
    count: 1,
    answered: state === "answered" ? 1 : 0,
    unanswered: state === "unanswered" ? 1 : 0,
    active: state === "active" ? 1 : 0,
    failed: state === "failed" ? 1 : 0,
  };
}

function line(conversations: ReadonlyArray<Conversation>): ActivityLine {
  return {
    id: "line-1",
    day: 1,
    providers: ["slack"],
    name: "Slack",
    counts: [],
    conversations: [...conversations],
    answered: conversations.reduce((total, item) => total + item.answered, 0),
    unanswered: conversations.reduce(
      (total, item) => total + item.unanswered,
      0,
    ),
    count: conversations.reduce((total, item) => total + item.count, 0),
    active: conversations.reduce((total, item) => total + item.active, 0),
    failed: conversations.reduce((total, item) => total + item.failed, 0),
    complete: true,
  };
}

describe("activity line previews", () => {
  it("keeps failed and active posts ahead of ordinary conversation previews", () => {
    const activity = line([
      conversation("3", "failed"),
      conversation("4", "active"),
      conversation("1", "answered"),
      conversation("2", "unanswered"),
      conversation("5", "answered"),
    ]);

    expect(
      previewConversations(activity, new Set()).map((item) => item.id),
    ).toEqual(["3", "4", "1", "5"]);
  });

  it("retains an opened unanswered conversation in the previews", () => {
    const activity = line([
      conversation("1", "answered"),
      conversation("2", "answered"),
      conversation("3", "answered"),
      conversation("4", "answered"),
      conversation("5", "unanswered"),
    ]);

    expect(
      previewConversations(activity, new Set(["5"])).map((item) => item.id),
    ).toContain("5");
  });
});
