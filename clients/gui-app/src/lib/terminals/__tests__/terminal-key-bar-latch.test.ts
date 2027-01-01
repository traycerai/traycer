import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTerminalKeyBarLatchToTypedInput,
  consumeTerminalKeyBarModifiers,
  getTerminalKeyBarModifiers,
  resetTerminalKeyBarLatchForTests,
  subscribeTerminalKeyBarModifiers,
  toggleTerminalKeyBarModifier,
} from "@/lib/terminals/terminal-key-bar-latch";

beforeEach(() => {
  resetTerminalKeyBarLatchForTests();
});

describe("terminal key bar latch", () => {
  it("toggles on and off and notifies subscribers", () => {
    const listener = vi.fn();
    subscribeTerminalKeyBarModifiers(listener);
    toggleTerminalKeyBarModifier("tile", "ctrl");
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(true);
    toggleTerminalKeyBarModifier("tile", "ctrl");
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("consume returns the latch once and clears it", () => {
    toggleTerminalKeyBarModifier("tile", "ctrl");
    toggleTerminalKeyBarModifier("tile", "shift");
    expect(consumeTerminalKeyBarModifiers("tile")).toEqual({
      ctrl: true,
      alt: false,
      shift: true,
    });
    expect(consumeTerminalKeyBarModifiers("tile")).toEqual({
      ctrl: false,
      alt: false,
      shift: false,
    });
  });

  it("passes typed input through untouched when nothing is latched", () => {
    expect(applyTerminalKeyBarLatchToTypedInput("hello", "tile")).toBe("hello");
    expect(applyTerminalKeyBarLatchToTypedInput("\x1b[A", "tile")).toBe(
      "\x1b[A",
    );
  });

  it("transforms the next single typed character and clears the latch", () => {
    toggleTerminalKeyBarModifier("tile", "ctrl");
    expect(applyTerminalKeyBarLatchToTypedInput("c", "tile")).toBe("\x03");
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(false);
    expect(applyTerminalKeyBarLatchToTypedInput("c", "tile")).toBe("c");
  });

  it("keeps the latch armed across multi-character chunks", () => {
    toggleTerminalKeyBarModifier("tile", "ctrl");
    // Engine-synthesized reports (focus-in) and pastes are not keystrokes.
    expect(applyTerminalKeyBarLatchToTypedInput("\x1b[I", "tile")).toBe(
      "\x1b[I",
    );
    expect(applyTerminalKeyBarLatchToTypedInput("pasted text", "tile")).toBe(
      "pasted text",
    );
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(true);
    expect(applyTerminalKeyBarLatchToTypedInput("c", "tile")).toBe("\x03");
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(false);
  });

  it("passes through characters with no control mapping", () => {
    toggleTerminalKeyBarModifier("tile", "ctrl");
    expect(applyTerminalKeyBarLatchToTypedInput("1", "tile")).toBe("1");
    expect(getTerminalKeyBarModifiers("tile").ctrl).toBe(false);
  });
});
