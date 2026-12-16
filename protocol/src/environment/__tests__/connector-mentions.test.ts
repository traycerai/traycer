import { describe, expect, it } from "vitest";
import {
  connectorMentionChoiceSchema,
  connectorMentionUpdateSchema,
} from "../connector-mentions";

describe("connector mention choices", () => {
  it("accepts provider state and install-keyed scopes", () => {
    expect(
      connectorMentionChoiceSchema.parse({
        provider: "github",
        state: "narrowed",
        scopes: [
          { installKey: "primary", scopeKey: "repo:42" },
          { installKey: "secondary", scopeKey: "repo:99" },
        ],
      }),
    ).toEqual({
      provider: "github",
      state: "narrowed",
      scopes: [
        { installKey: "primary", scopeKey: "repo:42" },
        { installKey: "secondary", scopeKey: "repo:99" },
      ],
    });
  });

  it("accepts GitHub per-install updates and rejects them for other providers", () => {
    const update = {
      provider: "github",
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "bot-chat-1",
      installKey: "primary",
      scopeKeys: ["repo:42"],
      otherInstalls: [{ installKey: "secondary", scopeKeys: ["repo:99"] }],
    };

    expect(connectorMentionUpdateSchema.parse(update)).toEqual(update);
    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        provider: "linear",
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate or mixed all and narrow scopes", () => {
    const update = {
      provider: "linear",
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "bot-chat-1",
      installKey: "install-1",
      scopeKeys: ["team:team-1"],
    };

    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        scopeKeys: ["team:team-1", "team:team-1"],
      }).success,
    ).toBe(false);
    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        scopeKeys: ["all", "team:team-1"],
      }).success,
    ).toBe(false);
  });
});
