import { describe, expect, it } from "vitest";
import {
  chatMascot,
  MASCOT_AT_REST,
  mascotFills,
} from "@/lib/task-bots/mascot-mark";

function fillsIn(color: string) {
  return mascotFills(
    chatMascot("chat-1", { mark: null, color }),
    MASCOT_AT_REST,
  );
}

describe("a saved mascot colour", () => {
  it("is drawn in its own colour, and differently from another", () => {
    expect(fillsIn("#ff0000")).not.toEqual(fillsIn("#0000ff"));
  });

  it("draws the same after many other colours have been drawn", () => {
    const first = fillsIn("#000001");
    const firstLook = chatMascot("chat-1", { mark: null, color: "#000001" });

    // Far more distinct colours than the module keeps worked out.
    for (let index = 2; index < 302; index++) {
      fillsIn(`#${index.toString(16).padStart(6, "0")}`);
    }

    expect(fillsIn("#000001")).toEqual(first);
    expect(chatMascot("chat-1", { mark: null, color: "#000001" })).toEqual(
      firstLook,
    );
  });
});
