import { describe, expect, it } from "vitest";
import {
  connectorChatMentionText,
  matchesConnectorMention,
  matchesMentionName,
} from "../connector-mention-text";

describe("matchesConnectorMention", () => {
  it.each([
    "@traycerai Helper, please help",
    "  @TRAYCERAI   Helper, please help",
    "@traycerai Helper",
    "@traycerai Helper: please help",
    "@traycerai Helper Ops, please help",
  ])("matches the addressed name at the start of %s", (text) => {
    expect(matchesConnectorMention(text, "Helper")).toBe(true);
  });

  it.each([
    "Helper, please help",
    "Please ask @traycerai Helper, please help",
    "@traycerai Helperish, please help",
    "@traycerai\nHelper, please help",
  ])("rejects a comment without the anchored full name: %s", (text) => {
    expect(matchesConnectorMention(text, "Helper")).toBe(false);
  });

  it("collapses horizontal whitespace in bot names and rejects empty names", () => {
    expect(
      matchesConnectorMention("@traycerai Cloud Ops, help", "Cloud   Ops"),
    ).toBe(true);
    expect(matchesConnectorMention("@traycerai Cloud Ops, help", " \t ")).toBe(
      false,
    );
  });
});

describe("matchesMentionName", () => {
  it.each(["", ",", ":", ".", "!", "?", ";", "\nplease help"])(
    "matches a multiword name followed by %j",
    (ending) => {
      expect(
        matchesMentionName(`  swift   CHECK${ending}`, "Swift Check"),
      ).toBe(true);
    },
  );

  it("matches a shorter name too, leaving callers to take the longest", () => {
    for (const name of ["Swift", "Swift Check"])
      expect(matchesMentionName("Swift Check, hi", name)).toBe(true);
  });

  it.each([
    ["Swift Test, hi", "Swift Check"],
    ["hi Swift Check", "Swift Check"],
    ["Swift Checker", "Swift Check"],
    ["@traycerai Swift Check", "Swift Check"],
    ["Swift Check", " \t "],
    ["Swift\nCheck", "Swift\nCheck"],
  ])("rejects %j for the name %j", (text, name) => {
    expect(matchesMentionName(text, name)).toBe(false);
  });
});

describe("connectorChatMentionText", () => {
  it.each([
    ["teams", "@Traycer Swift Check"],
    ["discord", "/traycer, then pick Swift Check"],
  ] as const)("says how to reach a bot on %s", (provider, expected) => {
    expect(connectorChatMentionText(provider, "Swift Check")).toBe(expected);
  });
});
