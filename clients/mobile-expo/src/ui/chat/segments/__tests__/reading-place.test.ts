import { afterEach, describe, expect, it } from "vitest";
import { leavePlace, placeOf, type Place } from "../reading-place";

const place: Place = { key: "key-1", rowId: "row-1", blockId: null, y: 10 };
const chats = Array.from({ length: 61 }, (_, index) => `chat-${index}`);

describe("reading places", () => {
  afterEach(() => {
    for (const chat of chats) leavePlace(chat, null);
  });

  it("keeps 60 and drops the one left longest ago", () => {
    for (const chat of chats.slice(0, 60)) leavePlace(chat, place);
    expect(placeOf("chat-0")).toEqual(place);

    // Leaving a chat again makes it the newest.
    leavePlace("chat-0", place);
    leavePlace("chat-60", place);

    expect(placeOf("chat-1")).toBeNull();
    expect(chats.filter((chat) => placeOf(chat) !== null)).toHaveLength(60);
    expect(placeOf("chat-0")).toEqual(place);
  });
});
