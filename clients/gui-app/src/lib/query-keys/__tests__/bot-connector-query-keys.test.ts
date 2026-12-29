import { describe, expect, it } from "vitest";
import { botConnectorQueryKeys } from "@/lib/query-keys";

describe("counts keys", () => {
  const scope = { client: {}, signIn: null };
  const bot = { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" };
  const key = (filters: {
    readonly serviceIds?: readonly string[];
    readonly priorityIds?: readonly string[];
  }) =>
    botConnectorQueryKeys.counts(scope, bot, {
      provider: "pagerduty",
      installKey: "P1",
      scopeKeys: ["all"],
      want: "week",
      ...filters,
    });

  it("keeps counts narrowed to other services or priorities apart", () => {
    expect(key({ serviceIds: ["a"] })).not.toEqual(key({ serviceIds: ["b"] }));
    expect(key({ priorityIds: ["a"] })).not.toEqual(
      key({ priorityIds: ["b"] }),
    );
    expect(key({ serviceIds: ["a"] })).not.toEqual(key({ priorityIds: ["a"] }));
    expect(key({ serviceIds: ["b", "a", "b"] })).toEqual(
      key({ serviceIds: ["a", "b"] }),
    );
  });
});
