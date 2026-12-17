import { describe, expect, it } from "vitest";
import { matchesConnectorMention } from "../connector-mention-text";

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
