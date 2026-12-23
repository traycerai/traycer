import { beforeEach, describe, expect, it, vi } from "vitest";
import { shortcutMatches } from "@/lib/keybindings/shortcut-search";

const platform = vi.hoisted(() => ({ mac: false }));

vi.mock("@/lib/keybindings/platform", async (original) => ({
  ...(await original<typeof import("@/lib/keybindings/platform")>()),
  isMac: () => platform.mac,
  modLabel: () => (platform.mac ? "⌘" : "Ctrl"),
  shiftLabel: () => (platform.mac ? "⇧" : "Shift"),
  altLabel: () => (platform.mac ? "⌥" : "Alt"),
}));

describe("shortcutMatches", () => {
  beforeEach(() => {
    platform.mac = false;
  });

  it.each([
    [true, "⌘⇧K", "mod+shift+k"],
    [true, "⌘⌥↑", "mod+alt+arrowup"],
    [false, "Ctrl+Shift+K", "mod+shift+k"],
  ])("finds a chord typed as drawn (mac %j): %j", (mac, query, chord) => {
    platform.mac = mac;

    expect(shortcutMatches(query, "New task", chord)).toBe(true);
  });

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
    ["c", "New task", "mod+k", false],
  ])("answers %j for %j on %j with %j", (query, label, chord, expected) => {
    expect(shortcutMatches(query, label, chord)).toBe(expected);
  });
});
