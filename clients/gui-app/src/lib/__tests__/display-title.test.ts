import { describe, expect, it } from "vitest";
import {
  chatDisplayTitle,
  chatNoun,
  displayTitle,
  epicDisplayTitle,
  UNTITLED_EPIC_TITLE,
} from "@/lib/display-title";

describe("displayTitle", () => {
  it("returns the raw title when non-empty", () => {
    expect(displayTitle("My epic", "epic")).toBe("My epic");
  });

  it("falls back to the per-kind label when empty", () => {
    expect(displayTitle("", "epic")).toBe("Untitled task");
    expect(displayTitle("", "chat")).toBe("Untitled agent");
    expect(displayTitle("", "agent")).toBe("Untitled worker");
  });

  it("exposes the single-sourced empty-epic literal", () => {
    expect(UNTITLED_EPIC_TITLE).toBe("Untitled task");
  });
});

describe("epicDisplayTitle", () => {
  it("returns the raw title when non-empty (prompt ignored)", () => {
    expect(
      epicDisplayTitle({
        title: "Stored title",
        initialUserPrompt: "a prompt",
      }),
    ).toBe("Stored title");
  });

  it("derives a prompt slice when the title is empty and a prompt exists", () => {
    expect(
      epicDisplayTitle({
        title: "",
        initialUserPrompt: "Add a derived display fallback",
      }),
    ).toBe("Add a derived display fallback");
  });

  it("collapses and truncates a long multi-line prompt", () => {
    const prompt = `${"word ".repeat(40)}\n more`;
    const derived = epicDisplayTitle({ title: "", initialUserPrompt: prompt });
    expect(derived.endsWith("...")).toBe(true);
    expect(derived.length).toBe(72);
    expect(derived).not.toContain("\n");
  });

  it("falls back to 'Untitled task' when title and prompt are empty", () => {
    expect(epicDisplayTitle({ title: "", initialUserPrompt: "" })).toBe(
      "Untitled task",
    );
  });

  it("falls back to 'Untitled task' when the prompt is whitespace-only", () => {
    expect(epicDisplayTitle({ title: "", initialUserPrompt: "   \n\t " })).toBe(
      "Untitled task",
    );
  });
});

describe("chatDisplayTitle", () => {
  it("returns the raw title when non-empty (first message ignored)", () => {
    expect(
      chatDisplayTitle({ title: "Stored chat", firstUserMessage: "hello" }),
    ).toBe("Stored chat");
  });

  it("derives the first user message when the title is empty", () => {
    expect(
      chatDisplayTitle({ title: "", firstUserMessage: "How do I do X?" }),
    ).toBe("How do I do X?");
  });

  it("falls back to 'Untitled agent' when no first message is available", () => {
    expect(chatDisplayTitle({ title: "", firstUserMessage: null })).toBe(
      "Untitled agent",
    );
    expect(chatDisplayTitle({ title: "", firstUserMessage: "" })).toBe(
      "Untitled agent",
    );
  });
});

describe("chatNoun", () => {
  it("names a bot, a thread and a worker by their own word", () => {
    expect(chatNoun("bot")).toBe("bot");
    expect(chatNoun("thread")).toBe("thread");
    expect(chatNoun("agent")).toBe("worker");
  });

  it("reads a chat of unsettled kind as an agent", () => {
    expect(chatNoun("chat")).toBe("agent");
  });
});
