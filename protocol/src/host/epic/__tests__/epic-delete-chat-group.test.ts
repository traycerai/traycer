import { describe, expect, it } from "vitest";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  deleteChatGroupRequestSchema,
  deleteChatGroupResponseSchema,
  deleteChatResponseSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

describe("epic.deleteChatGroup@1.0", () => {
  it("is optional: a host without it refuses the call instead of deleting one chat", () => {
    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest["epic.deleteChatGroup"]).toEqual({
      major: 1,
      minor: 0,
    });
    expect(split.manifest["epic.deleteChatGroup"]).toBeUndefined();
    expect(hostRpcRegistry["epic.deleteChatGroup"].degrade).toEqual({
      kind: "unsupported",
    });
  });

  it("names the chat whose group goes", () => {
    const request = { epicId: "epic-1", chatId: "bot-1" };
    expect(deleteChatGroupRequestSchema.parse(request)).toEqual(request);
    expect(
      deleteChatGroupRequestSchema.safeParse({ epicId: "epic-1" }).success,
    ).toBe(false);
  });

  it.each([
    { deleted: true, publicationChatId: "clone-1", outcome: "applied" },
    { deleted: true, publicationChatId: null, outcome: "applied" },
    {
      deleted: false,
      publicationChatId: "bot-1",
      outcome: "requested",
      ownerHostId: "host-2",
    },
  ])("answers for the named chat as epic.deleteChat does: %o", (answer) => {
    expect(deleteChatGroupResponseSchema.parse(answer)).toEqual(answer);
    expect(deleteChatResponseSchema.parse(answer)).toEqual(answer);
  });
});
