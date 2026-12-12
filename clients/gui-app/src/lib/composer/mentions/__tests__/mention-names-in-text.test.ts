import { describe, expect, it } from "vitest";
import {
  mentionedEpicIds,
  mentionNamesInText,
  type MentionNameLookup,
} from "@/lib/composer/mentions/mention-names-in-text";

const LOOKUP: MentionNameLookup = {
  chatTitle: (epicId, chatId) =>
    epicId === "e1" && chatId === "c1" ? "Release helper" : null,
  artifactTitle: (epicId, artifactId) =>
    epicId === "e1" && artifactId === "a1" ? "Launch spec" : null,
  taskTitle: (epicId) => (epicId === "e1" ? "Launch" : null),
};

describe("mentionNamesInText", () => {
  it.each([
    ["a known chat", "@chat:e1/c1", "@Release helper"],
    ["an unknown chat, never its id", "@chat:e2/c9", "@agent"],
    [
      "a legacy terminal-agent token",
      "@terminal-agent:e1/c1",
      "@Release helper",
    ],
    ["a known task", "@epic:e1", "@Launch"],
    ["an unknown task", "@epic:e2", "@task"],
    ["a known artifact", "@spec:e1/a1", "@Launch spec"],
    ["an unknown artifact", "@spec:e1/a9", "@artifact"],
    ["a terminal", "@terminal:e1/t1", "@terminal"],
    ["a bot", "@bot:e1", "@bot"],
    ["a browser tab", "@browser-tab:Docs", "@tab"],
    ["a file", "@src/app/main.ts", "@main.ts"],
    ["a folder", "@src/lib/", "@lib"],
    ["a GitHub pull request", "@github-pr:acme/widgets#12", "@widgets#12"],
    ["a git branch", "@git:branch:feature/x", "@feature/x"],
    ["a git commit", "@git:commit:0123456789abcdef", "@0123456"],
    ["the working tree", "@git:working-tree", "@uncommitted changes"],
  ])("reads %s as its name", (_what, token, name) => {
    expect(mentionNamesInText(token, LOOKUP)).toBe(name);
  });

  it("keeps the text and spacing around each token", () => {
    expect(
      mentionNamesInText("see @chat:e1/c1 and  @src/app/main.ts, ok", LOOKUP),
    ).toBe("see @Release helper and  @main.ts, ok");
  });

  it("returns text without a mention unchanged", () => {
    expect(mentionNamesInText("nothing here", LOOKUP)).toBe("nothing here");
    expect(mentionNamesInText("write to a@b.com", LOOKUP)).toBe(
      "write to a@b.com",
    );
  });
});

describe("mentionedEpicIds", () => {
  it("lists each task a mention belongs to once", () => {
    expect(
      mentionedEpicIds("@chat:e1/c1 @epic:e1 @spec:e2/a1 @src/main.ts"),
    ).toEqual(["e1", "e2"]);
  });
});
