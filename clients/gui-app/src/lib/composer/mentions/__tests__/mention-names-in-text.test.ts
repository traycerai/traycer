import { describe, expect, it } from "vitest";
import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";
import {
  extractPlainTextFromComposerJSONContent,
  mentionAttrsFromAttachment,
} from "@/lib/composer/tiptap-json-content";
import REGRESSION from "@/lib/composer/mentions/__tests__/mention-names-in-text.cases.json";
import {
  mentionedEpicIds,
  mentionNamesInText,
  type MentionNameLookup,
} from "@/lib/composer/mentions/mention-names-in-text";

const LOOKUP: MentionNameLookup = {
  chatTitle: (epicId, chatId) => {
    if (epicId !== "e1") return null;
    if (chatId === "c1") return "Release helper";
    if (chatId === "c2.") return "Second helper";
    if (chatId === "c3") return "release_helper";
    if (chatId === "c9_") return "Ends_in_underscore";
    return null;
  },
  artifactTitle: (epicId, artifactId) =>
    epicId === "e1" && artifactId === "a1" ? "Launch spec" : null,
  taskTitle: (epicId) => {
    if (epicId === "e1") return "Launch";
    if (epicId === "t1") return "Task one";
    return null;
  },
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
  it.each(["Use `@chat:` to refer to a chat", "@chat:/b"])(
    "finds no task in %s, which names none",
    (text) => {
      expect(mentionedEpicIds(text)).toEqual([]);
    },
  );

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

describe("mentionNamesInText: a regression set", () => {
  const titles = (
    table: Readonly<Record<string, Readonly<Record<string, string>>>>,
    epicId: string,
    id: string,
  ): string | null =>
    Object.hasOwn(table, epicId) && Object.hasOwn(table[epicId], id)
      ? table[epicId][id]
      : null;
  const TASKS: Readonly<Record<string, string>> = REGRESSION.lookup.tasks;
  const lookup: MentionNameLookup = {
    chatTitle: (epicId, chatId) =>
      titles(REGRESSION.lookup.chats, epicId, chatId),
    artifactTitle: (epicId, artifactId) =>
      titles(REGRESSION.lookup.artifacts, epicId, artifactId),
    taskTitle: (epicId) =>
      Object.hasOwn(TASKS, epicId) ? TASKS[epicId] : null,
  };

  it("reads a task between two runs of underscores as its title", () => {
    const text = `${"_".repeat(32)}@epic:t${"_".repeat(32)}`;
    expect(mentionNamesInText(text, lookup, "kept")).toBe(
      `${"_".repeat(32)}@Task${"_".repeat(32)}`,
    );
    expect(mentionNamesInText(text, lookup, "dropped")).toBe("@Task");
  });

  it.each(REGRESSION.cases.map((row) => [row.input, row] as const))(
    "reads %j",
    (_input, row) => {
      expect(mentionNamesInText(row.input, lookup, "kept")).toBe(row.kept);
      expect(mentionNamesInText(row.input, lookup, "dropped")).toBe(
        row.dropped,
      );
    },
  );
});

describe("mentionNamesInText: long lines and caps", () => {
  const LONG_ID = "a".repeat(128);
  const LONG_BRANCH = "b".repeat(256);
  const lookup: MentionNameLookup = {
    chatTitle: (epicId, chatId) => {
      if (epicId !== "t") return null;
      if (chatId === "b") return "Ada";
      if (chatId === LONG_ID) return "Long";
      return null;
    },
    artifactTitle: () => null,
    taskTitle: () => null,
  };

  it.each([
    [
      "a word then a token at the end of 100k characters",
      `${"x".repeat(100_000)} @chat:t/b`,
      `${"x".repeat(100_000)} @Ada`,
    ],
    [
      "a token at the start of 90k characters",
      `@chat:t/b${" ok".repeat(30_000)} `,
      `@Ada${" ok".repeat(30_000)} `,
    ],
    ["2,000 tokens in a row", "@chat:t/b ".repeat(2000), "@Ada ".repeat(2000)],
  ])("reads %s", (_what, text, read) => {
    expect(mentionNamesInText(text, lookup, "kept")).toBe(read);
    expect(mentionNamesInText(text, lookup, "dropped")).toBe(read);
  });

  it.each([
    ["a scope of 129 characters", `@chat:${"s".repeat(129)}/chat-123`],
    ["a chat id of 129 characters before a full stop", `@chat:t/${LONG_ID}a.`],
    [
      "a branch of 257 characters before a comma",
      `@git:branch:${LONG_BRANCH}b,`,
    ],
    ["a pull request number of 11 digits", "@github-pr:o/r#12345678901"],
    ["a task of 129 characters", `@chat:t${"_".repeat(128)}/b`],
  ])("leaves %s as written", (_what, text) => {
    expect(mentionNamesInText(text, lookup, "kept")).toBe(text);
    expect(mentionNamesInText(text, lookup, "dropped")).toBe(text);
  });

  it.each([
    [
      "a chat id of 128 characters before a full stop",
      `@chat:t/${LONG_ID}.`,
      "@Long.",
    ],
    [
      "a branch of 256 characters before a comma",
      `@git:branch:${LONG_BRANCH},`,
      `@${LONG_BRANCH},`,
    ],
  ])("reads %s", (_what, text, read) => {
    expect(mentionNamesInText(text, lookup, "kept")).toBe(read);
  });
});

describe("mentionNamesInText: the tasks a line is read from", () => {
  const INPUTS = [
    "_@epic:t__",
    "_@epic:t_.",
    "@git:branch:main,@chat:t/b",
    `${"_".repeat(32)}@epic:t${"_".repeat(32)}`,
    "_@epic:t_ and @epic:x_",
  ];

  /** A lookup that records each task id it is asked, answering by `title`. */
  function recordingLookup(
    title: (epicId: string, askedBefore: number) => string | null,
  ): { readonly lookup: MentionNameLookup; readonly asked: string[] } {
    const asked: string[] = [];
    const ask = (epicId: string): string | null => {
      const answer = title(epicId, asked.length);
      asked.push(epicId);
      return answer;
    };
    return {
      asked,
      lookup: { chatTitle: ask, artifactTitle: ask, taskTitle: ask },
    };
  }

  const LOOKUPS: ReadonlyArray<
    readonly [string, (epicId: string, askedBefore: number) => string | null]
  > = [
    ["finds nothing", () => null],
    [
      "finds only the first task asked",
      (_epicId, askedBefore) => (askedBefore === 0 ? "First" : null),
    ],
    [
      "finds t_ and x",
      (epicId) => {
        if (epicId === "t_") return "Under";
        if (epicId === "x") return "Ex";
        return null;
      },
    ],
  ];

  it.each(
    INPUTS.flatMap((input) =>
      LOOKUPS.map(([what, title]) => [input, what, title] as const),
    ),
  )(
    "%s: every task asked for is in mentionedEpicIds when a lookup %s",
    (input, _what, title) => {
      const { lookup, asked } = recordingLookup(title);

      mentionNamesInText(input, lookup, "kept");
      mentionNamesInText(input, lookup, "dropped");

      expect(asked.length).toBeGreaterThan(0);
      const subscribed = mentionedEpicIds(input);
      for (const epicId of asked) {
        expect(subscribed).toContain(epicId);
      }
    },
  );

  it("reads the second task after one that resolves with a closing underscore", () => {
    const input = "_@epic:t_ and @epic:x_";
    const { lookup, asked } = recordingLookup((epicId) => {
      if (epicId === "t_") return "Under";
      if (epicId === "x") return "Ex";
      return null;
    });

    expect(mentionNamesInText(input, lookup, "kept")).toBe("_@Under and @Ex_");
    expect(mentionNamesInText(input, lookup, "dropped")).toBe("@Under and @Ex");
    expect(mentionedEpicIds(input)).toContain("x");
    for (const epicId of asked) {
      expect(mentionedEpicIds(input)).toContain(epicId);
    }
  });
});

describe("mentionNamesInText: a line projected from composer nodes", () => {
  const BRANCH = {
    kind: "mention" as const,
    contextType: "git" as const,
    path: "git:branch:main",
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: "main",
    description: "",
    gitType: "against_branch" as const,
    branchName: "main",
    commitHash: null,
  };
  const lookup: MentionNameLookup = {
    chatTitle: (epicId, chatId) =>
      epicId === "t" && chatId === "b" ? "Ada" : null,
    artifactTitle: () => null,
    taskTitle: () => null,
  };

  it("keeps the text between two mention nodes and reads both as names", () => {
    const line = extractPlainTextFromComposerJSONContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: mentionAttrsFromAttachment(BRANCH) },
            { type: "text", text: ",thanks " },
            {
              type: "mention",
              attrs: mentionAttrsFromAttachment(
                createLegacyMentionAttachment("chat:t/b"),
              ),
            },
          ],
        },
      ],
    });

    expect(line).toBe("@git:branch:main,thanks @chat:t/b");
    expect(mentionNamesInText(line, lookup, "kept")).toBe("@main,thanks @Ada");
    expect(mentionNamesInText(line, lookup, "dropped")).toBe(
      "@main,thanks @Ada",
    );
  });
});

describe("mentionNamesInText: long adversarial input", () => {
  const N = 100_000;
  // Each call measured 2-7 ms here; the budget leaves room for a slow machine.
  const BUDGET_MS = 250;
  const INPUTS: ReadonlyArray<readonly [string, string]> = [
    ["a chat id of underscores", `@chat:t/${"_".repeat(N)}z`],
    ["a path of underscores", `@path/${"_".repeat(N)}z`],
    ["a pull request's repository", `@github-pr:org/${"a".repeat(N)}`],
    ["a branch of underscores", `@git:branch:x${"_".repeat(N)}z`],
    ["a task id of slashes", `@epic:a${"/".repeat(N)}z`],
    ["underscores", "_".repeat(N)],
    ["asterisks", "*".repeat(N)],
    ["at signs", "@".repeat(N)],
    ["slashes", "/".repeat(N)],
    ["mixed marks", "_*@/".repeat(N / 4)],
    ["a task id of underscores", `@epic:t${"_".repeat(N)}`],
    ["a task id of underscores in emphasis", `_@epic:t${"_".repeat(N)}`],
    ["a task id of dots and underscores", `@epic:t${"._".repeat(N / 2)}`],
    ["a chat id of full stops", `@chat:t/b${".".repeat(N)}`],
    ["a branch of commas", `@git:branch:m${",".repeat(N)}`],
    ["a path before many chats", `@src/x${",@chat:t/b".repeat(N / 10)}`],
    ["a link of open brackets", `[a](${"(".repeat(N)}`],
    ["repeated angle-bracket link openers", "](< ".repeat(25_000)],
    ["an unclosed angle-bracket link", `[a](<${"x".repeat(N)}`],
    ["a scope of CJK characters", `@chat:${"\u4f60".repeat(N)}/x`],
  ];

  function elapsed(run: () => unknown): number {
    const start = performance.now();
    run();
    return performance.now() - start;
  }

  it.each(INPUTS)("is read in linear time: %s", (_what, text) => {
    expect(
      elapsed(() => mentionNamesInText(text, LOOKUP, "kept")),
    ).toBeLessThan(BUDGET_MS);
    expect(
      elapsed(() => mentionNamesInText(text, LOOKUP, "dropped")),
    ).toBeLessThan(BUDGET_MS);
    expect(elapsed(() => mentionedEpicIds(text))).toBeLessThan(BUDGET_MS);
  });
});

describe("mentionNamesInText: text with no known token", () => {
  const PIECES = [
    "a",
    "b",
    "_",
    "*",
    "@",
    "/",
    ":",
    ".",
    "#",
    "-",
    "(",
    ")",
    "[",
    "]",
    " ",
    "\n",
    "`",
    "~",
    "\u00e9",
    "\u4f60",
    "1",
    "https://",
  ];
  const KNOWN_PREFIX =
    /@(?:chat|terminal-agent|terminal|epic|bot|browser-tab|spec|ticket|story|review|html|canvas|file-artifact|github-pr|github-issue|git):/u;

  /** A small seeded generator, so the lines are the same on every run. */
  function seeded(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("is written back as it was in kept mode", () => {
    const next = seeded(20260612);
    let checked = 0;
    for (let line = 0; line < 2000; line += 1) {
      const length = 1 + Math.floor(next() * 40);
      let text = "";
      for (let at = 0; at < length; at += 1) {
        text += PIECES[Math.floor(next() * PIECES.length)];
      }
      if (KNOWN_PREFIX.test(text)) continue;
      checked += 1;
      expect(mentionNamesInText(text, LOOKUP, "kept")).toBe(text);
    }
    expect(checked).toBeGreaterThan(1500);
  });
});
