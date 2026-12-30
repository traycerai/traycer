import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { Lexer } from "marked";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  createArtifactMarkdownSerializer,
  jsonContentToArtifactMarkdown as write,
  jsonContentToMarkdown as prompt,
} from "@traycer/protocol/common/json-content-serializer";
import { READERS } from "./artifact-ingest-readers";

const options = { mentionFormat: "llm", platform: "POSIX" } as const;
const fences = { bold: "**", italic: "*", strike: "~~" };
const marks = Object.keys(fences);
function text(value: string, ...types: string[]): JsonContent {
  return types.length
    ? {
        type: "text",
        text: value,
        marks: types.map((type) =>
          type === "link"
            ? { type, attrs: { href: "h", title: null } }
            : { type },
        ),
      }
    : { type: "text", text: value };
}
function paragraph(...content: JsonContent[]): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content }] };
}
function bytes(doc: JsonContent) {
  const md = write(doc, options);
  let streamed = "";
  const writer = createArtifactMarkdownSerializer(
    options,
    (part) => (streamed += part),
  );
  for (const block of doc.content ?? []) writer.block(block);
  writer.finish();
  if (streamed !== md) throw Error("Incremental mismatch " + md);
  return md;
}
function roundTrip(doc: JsonContent) {
  const md = bytes(doc);
  for (const reader of READERS) {
    const read = reader.parse(md);
    if (!isDeepStrictEqual(read, doc) || bytes(read) !== md)
      throw Error(reader.name + " " + JSON.stringify({ doc, md, read }));
  }
  return md;
}
const adjacency = [
  "a",
  "7",
  "中",
  "!",
  "€",
  "🙂",
  " ",
  "\t",
  "\u00a0",
  "\u0301",
  "\u3000",
  "𐐀",
];
it("preserves mark edges without moving outer whitespace or tabs", () => {
  const main = createHash("sha256"),
    prompts = createHash("sha256");
  // Main read these inputs with all text and marks intact.
  const exact = inflateSync(
    Buffer.from(
      "eJxjZKQuYAADMAsuAsOkylAXEHIzaXqoDUbDjTwwUsINAPyKAg4=",
      "base64",
    ),
  );
  let index = 0;
  function check(mark: string, fence: string) {
    for (const inside of adjacency)
      for (const outside of ["", ...adjacency]) {
        for (const doc of [
          paragraph(
            ...(outside ? [text("p" + outside)] : []),
            text(inside + "z", mark),
          ),
          paragraph(
            text("z" + inside, mark),
            ...(outside ? [text(outside + "p")] : []),
          ),
        ]) {
          const frozen =
            inside === "\t" ||
            outside === "\t" ||
            (!outside && /\s/.test(inside));
          const md = frozen ? bytes(doc) : roundTrip(doc);
          if (frozen) {
            const original = doc.content?.[0].content
              ?.map((n) => (n.marks ? fence + n.text + fence : n.text))
              .join("");
            expect(md).toBe(original);
          }
          if (exact[index++]) main.update(JSON.stringify([doc, md]));
          prompts.update(JSON.stringify([doc, prompt(doc, options)]));
        }
      }
  }
  for (const [mark, fence] of Object.entries(fences)) check(mark, fence);
  expect(index).toBe(exact.length);
  expect(exact.reduce((n, value) => n + value, 0)).toBe(525);
  expect(main.digest("hex")).toBe(
    "749800cd821ce3d0db9d35ebd15d814ddbbf31b215d810628b30f5779f464722",
  );
  expect(prompts.digest("hex")).toBe(
    "b048bc2e5520a2d9b605ca1de2226415bdfb9ad24487070508931c125cfec97c",
  );
});
it("leaves controls intact when a numeric reference would substitute another character", () => {
  const excluded: number[] = [];
  for (const n of [0, ...Array.from({ length: 32 }, (_, i) => i + 128)]) {
    const plain = text(String.fromCodePoint(n));
    const safe = READERS.every((reader) =>
      isDeepStrictEqual(reader.parse("&#" + n + ";"), paragraph(plain)),
    );
    if (!safe) excluded.push(n);
    for (const [mark, fence] of Object.entries(fences)) {
      const punct = text("!", mark);
      if (safe) {
        roundTrip(paragraph(plain, punct));
        roundTrip(paragraph(punct, plain));
      } else {
        const raw = String.fromCodePoint(n);
        expect(bytes(paragraph(plain, punct))).toBe(raw + fence + "!" + fence);
        expect(bytes(paragraph(punct, plain))).toBe(fence + "!" + fence + raw);
      }
    }
  }
  expect(excluded).toEqual([
    0, 128, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 142, 145,
    146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 158, 159,
  ]);
});
it.each(marks)("keeps %s on punctuation and blanks", (mark) => {
  for (const value of [
    " ",
    "  ",
    " ! ",
    "(note)",
    "\n",
    "\n\n",
    "\\",
    "*",
    "_",
    "~",
    "[x]",
  ])
    roundTrip(paragraph(text("word"), text(value, mark), text("word")));
  roundTrip(paragraph(text("Note:", mark), text("text")));
  roundTrip(paragraph(text("\\a"), text("!", mark)));
  roundTrip(
    paragraph(
      text("a"),
      text("!", mark),
      { type: "hardBreak" },
      text("!", mark),
      text("b"),
    ),
  );
});
it("keeps crossing and adjacent delimiter runs distinct", () => {
  const a = text("a"),
    b = text("b");
  const bold = text("!", "bold");
  expect(roundTrip(paragraph(a, bold))).toBe("&#97;**!**");
  const crossing = paragraph(
    text("a", "bold"),
    text("b", "italic", "bold"),
    text("c", "italic"),
    text("d"),
  );
  expect(roundTrip(crossing)).toBe("**a*b***_c_&#100;");
  expect(roundTrip(paragraph(a, bold, text("?", "strike"), b))).toBe(
    "&#97;__!__~~?~~&#98;",
  );
  expect(roundTrip(paragraph(text("a", "bold"), text("b", "italic")))).toBe(
    "**a***b*",
  );
  roundTrip(paragraph(bold, text("b", "italic")));
  roundTrip(
    paragraph(text("a", "bold"), text("!", "italic", "bold"), text("d")),
  );
});
function tied(value: string, order: string[], expected: string) {
  const md = bytes(paragraph(text("a"), text(value, ...order)));
  expect(md).toBe(expected);
  for (const reader of READERS) {
    const stored = reader.stored(md);
    const run = stored.content?.[0].content;
    expect(run?.map((n) => n.text)).toEqual(["a", value]);
    expect(run?.[0].marks).toBeUndefined();
    // Schema rank differs. Check the marks on each character, then the bytes
    // each schema produces from its own stored order.
    expect(run?.[1].marks?.map((m) => m.type).sort()).toEqual(
      [...order].sort(),
    );
    if (order.includes("link"))
      expect(run?.[1].marks?.find((m) => m.type === "link")?.attrs?.href).toBe(
        "h",
      );
    const again = bytes(stored);
    expect(bytes(reader.stored(again))).toBe(again);
  }
}
it.each([
  ["bold", "**"],
  ["italic", "*"],
  ["strike", "~~"],
])("uses a working order for %s with a link or code", (mark, f) => {
  for (const group of [
    [mark, "link"],
    [mark, "code"],
    [mark, "link", "code"],
  ]) {
    const label = group.includes("code") ? "`x`" : "x";
    const md = group.includes("link")
      ? "a[" + f + label + f + "](h)"
      : "&#97;" + f + label + f;
    tied("x", group, md);
    tied("x", group.slice().reverse(), md);
  }
});
it.each([
  ["bold", "**"],
  ["italic", "*"],
])(
  "keeps the three working orders of %s, strike and link and repairs the other three",
  (mark, f) => {
    for (const v of ["x", "!"]) {
      const host = "a" + f + "~~[" + v + "](h)~~" + f;
      tied(v, [mark, "strike", "link"], host);
      tied(v, [mark, "link", "strike"], host);
      tied(v, ["strike", mark, "link"], host);
      tied(v, ["strike", "link", mark], host);
      tied(
        v,
        ["link", mark, "strike"],
        "a[" + f + "~~" + v + "~~" + f + "](h)",
      );
      tied(v, ["link", "strike", mark], "a[~~" + f + v + f + "~~](h)");
      for (const pair of [
        [mark, "strike"],
        ["strike", mark],
      ])
        tied(v, pair, "a" + f + "~~" + v + "~~" + f);
    }
  },
);

it("keeps equal spans intact when whitespace or a strike separates the delimiters", () => {
  expect(bytes(paragraph(text(" ", "link", "bold")))).toBe("[** **](h)");
  tied("!", ["italic", "strike", "bold"], "a***~~!~~***");
  tied("!", ["bold", "italic"], "&#97;***!***");
});
it("keeps nesting when only one inner delimiter can open and close", () => {
  for (const [first, last] of [
    ["!", "c"],
    ["a", "!"],
    ["a ", "c"],
    ["!", " c"],
  ])
    for (const [outer, inner] of [
      ["bold", "italic"],
      ["italic", "bold"],
    ]) {
      const both = text("b", inner, outer);
      roundTrip(paragraph(text(first, outer), both, text(last, outer)));
      roundTrip(
        paragraph(
          text(first, outer),
          text("?", inner, outer),
          text(last, inner),
        ),
      );
    }
});
it("leaves whitespace at the boundaries of a marked paragraph alone", () => {
  for (const [mark, fence] of Object.entries(fences))
    for (const value of [" ", "\n", "\n\n", "  lead  ", "tail  "])
      expect(bytes(paragraph(text(value, mark)))).toBe(fence + value + fence);
});
it("keeps the first run of headings, lists and cells", () => {
  const content = [text("Note:", "bold"), text("text")];
  const line = { type: "paragraph", content };
  for (const block of [
    { type: "heading", attrs: { level: 2 }, content },
    { type: "bulletList", content: [{ type: "listItem", content: [line] }] },
  ])
    roundTrip({ type: "doc", content: [block] });
  const cell = {
    type: "paragraph",
    content: [text("a"), text("|", "bold"), text("b")],
  };
  const table = {
    type: "table",
    content: ["tableHeader", "tableCell"].map((type) => ({
      type: "tableRow",
      content: [
        { type, content: [cell] },
        { type, content: [line] },
      ],
    })),
  };
  roundTrip({ type: "doc", content: [table] });
});

it("keeps references distinct from adjacent escapes, ampersands and digits", () => {
  for (const [mark, fence] of Object.entries(fences)) {
    for (const [count, written] of [0, 1, 3, 5, 7].entries()) {
      const prefix = "x" + "\\".repeat(count);
      const marked = text(prefix + " ", mark);
      expect(bytes(paragraph(marked))).toBe(
        fence + "x" + "\\".repeat(written) + " " + fence,
      );
      roundTrip(paragraph(marked, text("a1;")));
      roundTrip(paragraph(text(prefix + "a"), text("!", mark)));
    }
    roundTrip(paragraph(text("x& ", mark), text("a1;")));
    roundTrip(paragraph(text("&a"), text("!", mark), text("b1;")));
  }
});

function storedRun(doc: JsonContent, expected: string | undefined) {
  const md = bytes(doc);
  if (expected !== undefined) expect(md).toBe(expected);
  for (const reader of READERS) {
    const stored = reader.stored(md);
    expect(stored).toEqual(doc);
    expect(bytes(stored)).toBe(md);
  }
}
it("pairs the whole sequence of closing and reopening marks through storage", () => {
  storedRun(
    paragraph(
      text("a", "bold"),
      text("!", "italic"),
      text("b", "bold", "strike"),
      text("c", "italic"),
    ),
    undefined,
  );
  const run = paragraph(
    text("a"),
    text("!", "bold"),
    text("b", "italic", "strike"),
  );
  storedRun(
    run,
    bytes(
      paragraph(text("a"), text("!", "bold"), text("b", "strike", "italic")),
    ),
  );
  const moved = paragraph(text("!"), text("x", "bold", "link"), text("b"));
  expect(bytes(moved)).toBe("\\![**x**](h)b");
  for (const reader of READERS)
    expect(bytes(reader.stored(bytes(moved)))).toBe(bytes(moved));
  tied("x", ["italic", "strike", "bold", "link"], "a***~~[x](h)~~***");
});

it("keeps a long chain of overlapping marks paired across punctuation", () => {
  const cycle = [["bold"], ["italic"], ["bold", "strike"], ["italic"]];
  storedRun(
    paragraph(
      ...Array.from({ length: 24 }, (_, i) =>
        text(i % 3 === 1 ? "!" : "a", ...cycle[i % cycle.length]),
      ),
    ),
    undefined,
  );
});

it("keeps working combined runs and preserves the whole edge at excluded controls", () => {
  storedRun(
    paragraph(text("a"), text("x", "bold", "italic"), text("b", "strike")),
    "a***x***~~b~~",
  );
  for (const char of ["\0", "\u0080"]) {
    expect(bytes(paragraph(text(char), text("!", "strike", "bold")))).toBe(
      char + "~~**!**~~",
    );
    expect(bytes(paragraph(text("!", "strike", "bold"), text(char)))).toBe(
      "~~**!**~~" + char,
    );
  }
});

it("preserves opaque neighbours and starts a fresh run after a hard break", () => {
  const mark = text("!", "bold");
  const mention = {
    type: "mention",
    attrs: {
      contextType: "spec",
      id: "s",
      epicId: "e",
      relPath: "dir/file.md",
    },
  };
  const image = { type: "image", attrs: { src: "assets/a.png", alt: "plot" } };
  expect(bytes(paragraph(mention, mark))).toBe("@dir/file.md**!**");
  expect(bytes(paragraph(image, mark))).toBe("![plot](assets/a.png)**!**");
  expect(bytes(paragraph(mention, { type: "hardBreak" }, mark))).toBe(
    "@dir/file.md\\\n**!**",
  );
});

it("checks the actual target, code and angle body before changing a spelling", () => {
  const target = text("x!", "bold", "italic", "link");
  const link = target.marks?.find((m) => m.type === "link");
  if (!link) throw Error("missing link");
  link.attrs = { href: "https://e.test/a(", title: null };
  const doc = paragraph(target, text("a", "bold"));
  for (const reader of READERS) {
    const stored = reader.stored(bytes(doc));
    const runs = stored.content?.[0].content;
    expect(
      runs?.map((n) => [n.text, n.marks?.map((m) => m.type).sort()]),
    ).toEqual([
      ["x!", ["bold", "italic", "link"]],
      ["a", ["bold"]],
    ]);
    expect(runs?.[0].marks?.find((m) => m.type === "link")?.attrs?.href).toBe(
      "https://e.test/a(",
    );
    expect(bytes(stored)).toBe(bytes(doc));
  }
  expect(
    bytes(paragraph(text("x\\", "bold", "code"), text("a", "strike", "code"))),
  ).toBe("**`x\\`**~~`a`~~");
  const url = "https://x.test";
  const self = { type: "link", attrs: { href: url } };
  expect(
    bytes(
      paragraph(
        { type: "text", text: url, marks: [{ type: "italic" }, self] },
        {
          type: "text",
          text: url,
          marks: [{ type: "bold" }, { type: "italic" }, self],
        },
      ),
    ),
  ).toBe("*<https://x.test**https://x.test**>*");
});

it("leaves a block alone when the readers can disagree about its nodes", () => {
  const start = [text("a"), text("!", "bold")];
  for (const tail of [" chat:e/c", "\nz", "\rz", "\u2028z", "\u2029z"])
    expect(bytes(paragraph(...start, text(tail)))).toBe("a**!**" + tail);
  expect(bytes(paragraph(...start, text("  ")))).toBe("a**!**");
  expect(bytes(paragraph(...start, text("b\\\nz")))).toBe("a**!**b\\\\\nz");
  expect(bytes(paragraph(...start, text("chat:e/c", "code")))).toBe(
    "a**!**`chat:e/c`",
  );
  expect(
    bytes(
      paragraph(...start, { type: "image", attrs: { src: "x", alt: "a" } }),
    ),
  ).toBe("a**!**![a](x)");
});

it("preserves the original bytes above the size and delimiter limits", () => {
  const long = "a".repeat(2044);
  expect(bytes(paragraph(text(long), text("!", "bold")))).toBe(long + "**!**");
  const dense = Array.from({ length: 25 }, () => [
    text("x "),
    text("x ", "bold"),
  ]).flat();
  expect(bytes(paragraph(...dense))).toBe("x **x **".repeat(25));
  const cycle = [
    text("x!", "bold", "italic"),
    text("x!", "strike"),
    text(" ", "bold", "italic"),
    text("a", "bold", "strike"),
    text("a", "bold", "italic", "strike"),
    text("a", "bold", "strike"),
  ];
  for (const times of [16, 32, 64])
    expect(
      bytes(paragraph(...Array.from({ length: times }, () => cycle).flat())),
    ).toBe("**" + "*x!***~~x!~~*** *~~a*a*a~~".repeat(times) + "**");
});

it("keeps simple repairs independent of prior checks and storage splits", () => {
  const blocks = Array.from({ length: 40 }, () => ({
    type: "paragraph",
    content: [text("word ".repeat(34) + "test", "bold"), text(".")],
  }));
  const tail = { type: "paragraph", content: [text("a"), text("!", "bold")] };
  const doc = { type: "doc", content: [...blocks, tail] };
  expect(bytes(doc).endsWith("&#97;**!**")).toBe(true);
  expect(
    bytes({
      type: "doc",
      content: doc.content.map((n) => ({
        ...n,
        content: n.content.flatMap((x) =>
          Array.from(x.text ?? "", (c) => ({ ...x, text: c })),
        ),
      })),
    }),
  ).toBe(bytes(doc));
});

it("reserves complex checks by source size without rationing single-span punctuation", () => {
  const word = "a".repeat(180);
  const complex = {
    type: "paragraph",
    content: [text(word), text("!", "italic", "bold")],
  };
  const simple = { type: "paragraph", content: [text("a"), text("!", "bold")] };
  const doc = {
    type: "doc",
    content: [...Array.from({ length: 17 }, () => complex), simple],
  };
  const output = bytes(doc).split("\n\n");
  expect(output[15]).toBe(word.slice(1) + "&#97;***!***");
  expect(output[16]).toBe(word + "***!***");
  expect(output[17]).toBe("&#97;**!**");
});

it("leaves a row alone when a code span can cross its separator", () => {
  const cell = (...content: JsonContent[]) => ({
    type: "tableCell",
    content: [{ type: "paragraph", content }],
  });
  const row = {
    type: "tableRow",
    content: [
      cell(text("a"), text("!", "bold")),
      cell({
        type: "mention",
        attrs: { contextType: "spec", id: "s", epicId: "e", relPath: "a`b.md" },
      }),
      cell(text("last", "code")),
    ],
  };
  const doc = { type: "doc", content: [{ type: "table", content: [row] }] };
  expect(bytes(doc)).toBe("| a**!** | @a`b.md | `last` |");
});

it("leaves ordinary marked words on the streaming path", () => {
  const lex = vi.spyOn(Lexer.prototype, "inlineTokens");
  try {
    bytes(paragraph(text("simple", "bold")));
    for (const mark of marks) {
      for (const after of ".,;:!?)]}\"'。—")
        bytes(
          paragraph(text("Read "), text("task progress", mark), text(after)),
        );
      for (const before of "([{\"'")
        bytes(paragraph(text(before), text("進捗", mark), text(" here")));
    }
    expect(lex).not.toHaveBeenCalled();
  } finally {
    lex.mockRestore();
  }
});

it.each<[JsonContent, string]>([
  [paragraph(text("<1"), text("word", "bold"), text(">z")), "<1**word**>z"],
  [paragraph(text("A"), text("word<3x", "italic"), text(">z")), "A*word<3x*>z"],
  [
    paragraph(
      text("<"),
      text("red", "strike"),
      text(" "),
      text("green", "bold"),
      text(" >"),
    ),
    "<~~red~~ **green** >",
  ],
  [paragraph(text("chat:e/c", "bold")), "**chat:e/c**"],
  [paragraph(text("a) "), text("!", "bold"), text("b.")), "a) **!**b."],
])(
  "preserves existing spelling outside the repair scope (%#)",
  (doc, original) => {
    expect(bytes(doc)).toBe(original);
  },
);

function bullet(...content: JsonContent[]): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content }] },
        ],
      },
    ],
  };
}

function linkedOk(href: string): JsonContent {
  return {
    type: "text",
    text: "ok",
    marks: [{ type: "link", attrs: { href, title: null } }],
  };
}

it.each([
  {
    doc: bullet(text("z"), text("!", "bold"), linkedOk("a\tb")),
    before: "- z**!**[ok](<a\tb>)",
    read: bullet(text("z**!**"), linkedOk("a b")),
    repaired: null,
  },
  {
    doc: bullet(text("z"), text("!", "bold"), text("abc\tz")),
    before: "- z**!**abc\tz",
    read: bullet(text("z**!**abc z")),
    repaired: null,
  },
  {
    doc: bullet(text("z"), text("!", "bold")),
    before: "- z**!**",
    read: bullet(text("z**!**")),
    repaired: "- &#122;**!**",
  },
])(
  "preserves list tab stops when writing $before",
  ({ doc, before, read, repaired }) => {
    const md = bytes(doc);
    expect(md).toBe(repaired ?? before);
    for (const reader of READERS) {
      expect(reader.parse(before)).toEqual(read);
      if (repaired) {
        const saved = reader.parse(md);
        expect(saved).toEqual(doc);
        expect(bytes(saved)).toBe(md);
      }
    }
  },
);

function list(type: string, content: JsonContent[]): JsonContent {
  const item =
    type === "taskList"
      ? { type: "taskItem", attrs: { checked: true }, content }
      : { type: "listItem", content };
  return { type, content: [item] };
}

type Container = (content: JsonContent[]) => JsonContent;
const containers: [string, string, string, Container][] = [
  ["paragraph", "", "", (content) => ({ type: "paragraph", content })],
  [
    "heading",
    "## ",
    "",
    (content) => ({ type: "heading", attrs: { level: 2 }, content }),
  ],
  [
    "bullet",
    "- ",
    "",
    (content) => list("bulletList", [{ type: "paragraph", content }]),
  ],
  [
    "ordered",
    "1. ",
    "",
    (content) => list("orderedList", [{ type: "paragraph", content }]),
  ],
  [
    "task",
    "- [x] ",
    "",
    (content) => list("taskList", [{ type: "paragraph", content }]),
  ],
  [
    "nested",
    "1. outer\n   - ",
    "",
    (content) =>
      list("orderedList", [
        { type: "paragraph", content: [text("outer")] },
        list("bulletList", [{ type: "paragraph", content }]),
      ]),
  ],
  [
    "quote",
    "> ",
    "",
    (content) => ({
      type: "blockquote",
      content: [{ type: "paragraph", content }],
    }),
  ],
  [
    "table",
    "| ",
    " |\n| --- |",
    (content) => ({
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [{ type: "paragraph", content }] },
          ],
        },
      ],
    }),
  ],
];
it.each(containers)(
  "respects %s boundaries when repairing punctuation",
  (name, prefix, suffix, wrap) => {
    const doc = (...runs: JsonContent[]): JsonContent => ({
      type: "doc",
      content: [wrap(runs)],
    });
    const trailing = name === "paragraph" || name === "quote";
    const padded = trailing
      ? doc(text("a"), text("!", "bold"), text("b\\ "))
      : doc(text(" a"), text("!", "bold"));
    const original = prefix + (trailing ? "a**!**b\\" : " a**!**") + suffix;
    expect(bytes(padded)).toBe(original);
    const clean = doc(text("z"), text("?", "italic"));
    const before = prefix + "z*?*" + suffix;
    for (const reader of READERS) {
      expect(reader.parse(original)).toEqual(
        doc(text(trailing ? "a**!**b\\" : "a**!**")),
      );
      expect(reader.parse(before)).toEqual(doc(text("z*?*")));
    }
    expect(roundTrip(clean)).toBe(prefix + "&#122;*?*" + suffix);
  },
);
