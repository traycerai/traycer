import { afterEach, describe, expect, it } from "vitest";
import {
  __resetChatOpenExpectationsForTests,
  clearChatOpenExpectation,
  readChatOpenExpectation,
  setChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };

afterEach(() => {
  __resetChatOpenExpectationsForTests();
});

function tokenOf(address: ChatOpenAddress): string {
  const entry = readChatOpenExpectation(address);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

describe("filing an open expectation", () => {
  it("keeps an equal entry and its token, so opening the same agent again does not resubscribe an open tile", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(ADDRESS, { ...EXPECTED }, "agt-public-1");

    expect(tokenOf(ADDRESS)).toBe(first);
  });

  it.each([
    ["the asked text", EXPECTED, "AGT-PUBLIC-1"],
    ["the owner", { ...EXPECTED, ownerUserId: "owner-2" }, "agt-public-1"],
    ["the public id", { ...EXPECTED, publicId: null }, "agt-public-1"],
  ])("mints a new token when %s differs", (_name, expected, askedText) => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(ADDRESS, expected, askedText);

    expect(tokenOf(ADDRESS)).not.toBe(first);
    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      expected,
      askedText,
    });
  });

  it("keys an expectation by task, chat and host, so another host's tile for the chat id holds none", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    expect(
      readChatOpenExpectation({ ...ADDRESS, hostId: "host-sibling" }),
    ).toBeNull();
    expect(
      readChatOpenExpectation({ ...ADDRESS, epicId: "task-2" }),
    ).toBeNull();
  });

  it("forgets an expectation on request", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    clearChatOpenExpectation(ADDRESS);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});
