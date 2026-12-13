import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
  chatSubscribeHostHandlesPersonReaction,
  chatSubscribeSupportsPersonReaction,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  chatSubscribeV155,
  chatSubscribeV156,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

/**
 * `chat.subscribe@1.56` changes no schema: it is 1.55's, and it says the host
 * handles a person's reaction. A client offers a reaction only to a host that
 * says so, because a released host below it stores the reaction's content as
 * a typed message. The reactions' schema gate (1.53) is a different line.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

describe("chat.subscribe@1.56 registration", () => {
  it("is bound to its own contract at 56, and the head has moved past it", () => {
    expect(line.latestMinor).toBeGreaterThan(56);
    expect(line.versions[56].contract).toBe(chatSubscribeV156);
    expect(chatSubscribeV156.schemaVersion).toEqual({ major: 1, minor: 56 });
  });

  it("changes no schema: its open request, server frames and client frames are 1.55's", () => {
    expect(chatSubscribeV156.openRequestSchema).toBe(
      chatSubscribeV155.openRequestSchema,
    );
    expect(chatSubscribeV156.serverFrameSchema).toBe(
      chatSubscribeV155.serverFrameSchema,
    );
    expect(chatSubscribeV156.clientFrameSchema).toBe(
      chatSubscribeV155.clientFrameSchema,
    );
  });
});

describe("chatSubscribeHostHandlesPersonReaction", () => {
  it("names minor 56", () => {
    expect(CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR).toBe(56);
  });

  it.each([
    [null, false],
    [{ major: 1, minor: 52 }, false],
    [{ major: 1, minor: 53 }, false],
    [{ major: 1, minor: 54 }, false],
    [{ major: 1, minor: 55 }, false],
    [{ major: 2, minor: 56 }, false],
    [{ major: 1, minor: 56 }, true],
    [{ major: 1, minor: 57 }, true],
  ])("for the negotiated line %j is %s", (negotiated, expected) => {
    expect(chatSubscribeHostHandlesPersonReaction(negotiated)).toBe(expected);
  });
});

describe("the two gates", () => {
  it.each([53, 54, 55])(
    "at 1.%i the schema gate is open and the offer gate is closed",
    (minor) => {
      const negotiated = { major: 1, minor };

      expect(chatSubscribeSupportsPersonReaction(negotiated)).toBe(true);
      expect(chatSubscribeHostHandlesPersonReaction(negotiated)).toBe(false);
    },
  );

  it("are both open from 1.56, and both closed below 1.53", () => {
    expect(chatSubscribeSupportsPersonReaction({ major: 1, minor: 56 })).toBe(
      true,
    );
    expect(
      chatSubscribeHostHandlesPersonReaction({ major: 1, minor: 56 }),
    ).toBe(true);
    expect(chatSubscribeSupportsPersonReaction({ major: 1, minor: 52 })).toBe(
      false,
    );
    expect(
      chatSubscribeHostHandlesPersonReaction({ major: 1, minor: 52 }),
    ).toBe(false);
  });
});

describe("the coupling note", () => {
  it("is written in the compatibility notes, where a pin bump is decided", async () => {
    const notes = await readFile(
      resolve(__dirname, "../../../../persistence/COMPATIBILITY.md"),
      "utf8",
    );

    expect(notes).toContain(
      "Coupled to the reactions host PR in the root repository. Do not advance the root pin across this commit without it.",
    );
  });
});
