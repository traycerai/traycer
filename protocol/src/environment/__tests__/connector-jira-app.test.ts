import { describe, expect, it } from "vitest";
import {
  jiraAppBotsResponseReaderSchema,
  jiraAppResponseReaderSchema,
  jiraAppResponseSchema,
} from "../connector-jira-app";

const UNKNOWN = { state: "migrating", installKey: "a-later-fact" };
const NONE = { state: "none", refusal: null };
const CREATING = {
  state: "creating",
  installKey: "44444444-4444-4444-8444-444444444444",
};

function bot(id: string, jiraApp: object) {
  return {
    taskId: `task-${id}`,
    botOwnerKey: `owner-${id}`,
    botChatId: `chat-${id}`,
    title: id,
    canEdit: true,
    jiraApp,
  };
}

describe("a bot in a state this build doesn't know", () => {
  it("is unavailable in the list, and the other bots stay as they are", () => {
    expect(
      jiraAppBotsResponseReaderSchema.parse({
        available: true,
        bots: [bot("a", NONE), bot("b", UNKNOWN), bot("c", CREATING)],
      }),
    ).toEqual({
      available: true,
      bots: [
        bot("a", NONE),
        bot("b", { state: "unavailable" }),
        bot("c", CREATING),
      ],
    });
  });

  it("is unavailable when read alone", () => {
    expect(jiraAppResponseReaderSchema.parse({ jiraApp: UNKNOWN })).toEqual({
      jiraApp: { state: "unavailable" },
    });
  });

  it("is refused by the strict answer", () => {
    expect(
      jiraAppResponseSchema.safeParse({ jiraApp: { state: "migrating" } })
        .success,
    ).toBe(false);
  });
});
