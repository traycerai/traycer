import { it, expect } from "vitest";
import {
  initialSelection as initial,
  observeSelection,
  installCutoff,
} from "./chat-return-cutoff-support";

installCutoff();

it.each(["tile", "owner", "parked", "dropHeld"] as const)(
  "a change to %s alone retires continuation before the binding changes",
  async (input) => {
    const { chat, observer } = await observeSelection("current");
    observer.rerender({
      ...initial,
      [input]: input === "tile" || input === "owner" ? "another" : true,
    });
    expect(observer.result.current).toBe(false);
    observer.rerender(initial);
    expect(observer.result.current).toBe(false);
    chat.check();
  },
);
