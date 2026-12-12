import { describe, expect, it } from "vitest";
import {
  mentionedEpicIds,
  mentionNamesInText,
  type MentionNameLookup,
} from "@/lib/composer/mentions/mention-names-in-text";

const LOOKUP: MentionNameLookup = {
  chatTitle: (epicId, chatId) =>
    epicId === "e1" && chatId === "c1"
      ? "Release helper"
      : epicId === "e1" && chatId === "c2."
        ? "Second helper"
        : epicId === "e1" && chatId === "c3"
          ? "release_helper"
          : epicId === "e1" && chatId === "c9_"
            ? "Ends_in_underscore"
            : null,
  artifactTitle: (epicId, artifactId) =>
    epicId === "e1" && artifactId === "a1" ? "Launch spec" : null,
  taskTitle: (epicId) =>
    epicId === "e1" ? "Launch" : epicId === "t1" ? "Task one" : null,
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
    ["a GitHub pull request", "@github-pr:acme/widgets#12", "@widgets#12"],
    ["a git branch", "@git:branch:feature/x", "@feature/x"],
    ["a git commit", "@git:commit:0123456789abcdef", "@0123456"],
    ["the working tree", "@git:working-tree", "@uncommitted changes"],
  ])("reads %s as its name", (_what, token, name) => {
    expect(mentionNamesInText(token, LOOKUP, "kept")).toBe(name);
  });

  it("keeps the text and spacing around each token", () => {
    expect(
      mentionNamesInText(
        "see @chat:e1/c1 and  @git:commit:0123456, ok",
        LOOKUP,
        "kept",
      ),
    ).toBe("see @Release helper and  @0123456, ok");
  });

  it.each([
    "bump @types/node",
    "@src/app/main.ts",
    "@src/lib/",
    "@src/app.ts.",
    "@src/a(1)",
  ])("leaves the word %s as written", (text) => {
    expect(mentionNamesInText(text, LOOKUP, "kept")).toBe(text);
  });

  it("returns text without a mention unchanged", () => {
    expect(mentionNamesInText("nothing here", LOOKUP, "kept")).toBe(
      "nothing here",
    );
    expect(mentionNamesInText("write to a@b.com", LOOKUP, "kept")).toBe(
      "write to a@b.com",
    );
  });
});

describe("mentionNamesInText: punctuation after a token", () => {
  it.each([
    ["a comma", "ask @chat:e1/c1, please", "ask @Release helper, please"],
    ["a bracket and a full stop", "@chat:e1/c1).", "@Release helper)."],
    [
      "an id found with its own full stop",
      "@chat:e1/c2. ok",
      "@Second helper ok",
    ],
    ["an unknown chat", "@chat:e2/c9,", "@agent,"],
    ["a task", "@epic:t1!", "@Task one!"],
    ["a pull request", "@github-pr:acme/widgets#12, ok", "@widgets#12, ok"],
    ["a known task", "@epic:e1;", "@Launch;"],
    ["a git branch", "@git:branch:release-1.2.", "@release-1.2."],
  ])("keeps %s as text after the name", (_what, text, read) => {
    expect(mentionNamesInText(text, LOOKUP, "kept")).toBe(read);
  });
});

describe("mentionNamesInText: outside", () => {
  it("rewrites the text around a name and an unread word, never the name", () => {
    expect(
      mentionNamesInText(
        "**ask** @chat:e1/c3 about @my_file",
        LOOKUP,
        "dropped",
      ),
    ).toBe("ask @release_helper about @my_file");
  });

  it("rewrites an unread word's marks, and with no rewrite leaves it as written", () => {
    expect(mentionNamesInText("**ping @alice**", LOOKUP, "dropped")).toBe(
      "ping @alice",
    );
    expect(mentionNamesInText("**ping @alice**", LOOKUP, "kept")).toBe(
      "**ping @alice**",
    );
  });

  it("takes a git token's closing marks as text", () => {
    expect(
      mentionNamesInText("**bold** @git:branch:feat/x**", LOOKUP, "dropped"),
    ).toBe("bold @feat/x");
  });
});

describe("mentionNamesInText: a possessive after a token", () => {
  it.each([
    ["a straight apostrophe", "@chat:e1/c1's plan", "@Release helper's plan"],
    [
      "a curly apostrophe",
      "@chat:e1/c1\u2019s plan",
      "@Release helper\u2019s plan",
    ],
    ["an unknown chat", "@chat:e2/c9's plan", "@agent's plan"],
  ])("writes %s back after the name", (_what, text, read) => {
    expect(mentionNamesInText(text, LOOKUP, "kept")).toBe(read);
  });
});

describe("mentionNamesInText: a token inside marks and brackets", () => {
  it.each([
    ["a bracket", "(@chat:e1/c1)", "(@Release helper)", "(@Release helper)"],
    ["bold", "**@chat:e1/c1**", "**@Release helper**", "@Release helper"],
    ["emphasis", "_@chat:e1/c1_", "_@Release helper_", "@Release helper"],
    [
      "double underscores",
      "__ask @chat:e1/c1__",
      "__ask @Release helper__",
      "ask @Release helper",
    ],
    ["backticks", "`@chat:e1/c1`", "`@Release helper`", "@Release helper"],
    [
      "backticks in a bracket",
      "(`@chat:e1/c1`)",
      "(`@Release helper`)",
      "(@Release helper)",
    ],
  ])("reads a token in %s", (_what, text, kept, dropped) => {
    expect(mentionNamesInText(text, LOOKUP, "kept")).toBe(kept);
    expect(mentionNamesInText(text, LOOKUP, "dropped")).toBe(dropped);
  });

  it("resolves an id that really ends in an underscore whole", () => {
    expect(
      mentionNamesInText(
        "id ends in underscore @chat:e1/c9_ ok",
        LOOKUP,
        "kept",
      ),
    ).toBe("id ends in underscore @Ends_in_underscore ok");
  });

  it.each([
    [
      "a path's underscore",
      "see @src/release_helper.ts",
      "see @src/release_helper.ts",
    ],
    [
      "a path's underscore in bold",
      "**see @src/release_helper.ts**",
      "see @src/release_helper.ts",
    ],
    ["a URL's underscore", "see @https://x.com/a_b", "see @https://x.com/a_b"],
    [
      "a package name in backticks",
      "`npm i @my_org/my_pkg`",
      "npm i @my_org/my_pkg",
    ],
  ])("keeps %s when marks are dropped", (_what, text, dropped) => {
    expect(mentionNamesInText(text, LOOKUP, "dropped")).toBe(dropped);
  });
});

describe("mentionedEpicIds", () => {
  it("lists each task a mention belongs to once", () => {
    expect(
      mentionedEpicIds("@chat:e1/c1 @epic:e1 @spec:e2/a1 @src/main.ts"),
    ).toEqual(["e1", "e2"]);
  });

  it("finds a task whose token sits inside marks", () => {
    expect(mentionedEpicIds("**@chat:e1/c1**")).toContain("e1");
  });

  it("finds a task whose token ends in sentence punctuation", () => {
    expect(mentionedEpicIds("@epic:t1,")).toContain("t1");
  });
});
