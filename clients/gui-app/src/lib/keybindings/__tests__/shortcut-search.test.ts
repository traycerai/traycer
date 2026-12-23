import { describe, expect, it } from "vitest";
import { shortcutMatches } from "@/lib/keybindings/shortcut-search";

describe("shortcutMatches", () => {
  it.each([
    ["new task", "New task", null, true],
    ["task new", "New task", null, true],
    ["shift+t", "New task", "alt+shift+t", true],
    ["option t", "New task", "alt+shift+t", true],
    ["shift k", "New task", "alt+shift+t", false],
    // A letter names a whole key, so "b" is not Backspace.
    ["b", "Clear", "alt+backspace", false],
    ["back", "Clear", "alt+backspace", true],
    ["alt", "New task", null, false],
  ])("answers %j for %j on %j with %j", (query, label, chord, expected) => {
    expect(shortcutMatches(query, label, chord)).toBe(expected);
  });
});
