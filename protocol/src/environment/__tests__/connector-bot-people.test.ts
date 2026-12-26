import { describe, expect, it } from "vitest";
import {
  connectorBotPeopleResponseReaderSchema,
  connectorBotPeopleResponseSchema,
  connectorBotPersonRemoveQuerySchema,
  connectorBotPersonWriteSchema,
} from "@traycer/protocol/environment/connector-bot-people";

const remove = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "bot-chat-1",
  provider: "slack",
  person: "person-1",
  version: "version-1",
} as const;
const write = { ...remove, answer: "no" } as const;
const listed = {
  person: "person-1",
  displayName: "Lee",
  username: null,
  answer: "yes",
  answeredAt: null,
  version: "version-1",
} as const;

describe("connector bot people schemas", () => {
  it("carry an entry's version from the list to a change of it", () => {
    const people = { people: [listed] };
    expect(connectorBotPeopleResponseSchema.parse(people)).toEqual(people);
    expect(connectorBotPeopleResponseReaderSchema.parse(people)).toEqual(
      people,
    );
    expect(connectorBotPersonWriteSchema.parse(write)).toEqual(write);
    expect(connectorBotPersonRemoveQuerySchema.parse(remove)).toEqual(remove);
  });

  it.each([undefined, null, ""])("refuse %j as a version", (version) => {
    const refused = [
      connectorBotPeopleResponseReaderSchema.safeParse({
        people: [{ ...listed, version }],
      }),
      connectorBotPersonWriteSchema.safeParse({ ...write, version }),
      connectorBotPersonRemoveQuerySchema.safeParse({ ...remove, version }),
    ];
    expect(refused.map(({ success }) => success)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
