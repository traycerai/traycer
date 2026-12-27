import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { joinComposerEdits } from "../join-composer-edits";

let editor: Editor;

beforeEach(() => {
  editor = new Editor({
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
  });
});

afterEach(() => editor.destroy());

// Run the editor's transactions, including the trailing paragraph it inserts
// after a code block, quote or list.
function doc(html: string): JsonContent {
  editor.commands.setContent(html);
  return editor.getJSON();
}

function plainText(content: JsonContent): string {
  return (content.content ?? [])
    .map((block) =>
      (block.content ?? []).map((node) => node.text ?? "").join(""),
    )
    .join("\n");
}

const caret = (position: number): DraftSelection => ({
  from: position,
  to: position,
});

describe("joinComposerEdits", () => {
  it("keeps the saved word replacement before the local replacement", () => {
    const base = doc("start fox end");
    const local = doc("start lynx end");
    const saved = doc("start wolf end");

    const joined = joinComposerEdits(base, local, caret(11), saved);

    expect(plainText(joined.content)).toBe("start wolf lynx end");
    expect(joined.selection).toEqual(caret(16));
  });

  it("applies the same correction just once even if typing continued", () => {
    const joined = joinComposerEdits(
      doc("fix teh bug"),
      doc("fix the bug!"),
      caret(13),
      doc("fix the bug"),
    );
    expect(plainText(joined.content)).toBe("fix the bug!");
    expect(joined.selection).toEqual(caret(13));
  });

  it("keeps disjoint marked text and attachments and maps a UTF-16 caret", () => {
    const file = {
      type: "fileAttachment",
      attrs: { id: "file-a", fileName: "notes.txt", hash: "f".repeat(64) },
    } satisfies JsonContent;
    const image = {
      type: "imageAttachment",
      attrs: { id: "image-b", fileName: "photo.png", hash: "a".repeat(64) },
    } satisfies JsonContent;
    const base = doc("🙂 one two three");
    editor.commands.setContent("<p>🙂 one <em>local</em> two three!</p>");
    editor.commands.insertContentAt(1 + "🙂 one local".length, file);
    const local = editor.getJSON();
    editor.commands.setContent(
      "<p>🙂 one two <strong>REMOTE</strong> three</p>",
    );
    editor.commands.insertContentAt(1 + "🙂 one two REMOTE".length, image);
    const saved = editor.getJSON();

    const joined = joinComposerEdits(base, local, caret(25), saved);
    const inline = joined.content.content?.[0]?.content ?? [];

    expect(plainText(joined.content)).toBe("🙂 one local two REMOTE three!");
    expect(inline.find((node) => node.type === file.type)).toMatchObject(file);
    expect(inline.find((node) => node.type === image.type)).toMatchObject(
      image,
    );
    expect(inline).toContainEqual({
      type: "text",
      text: "local",
      marks: [{ type: "italic" }],
    });
    expect(inline).toContainEqual({
      type: "text",
      text: "REMOTE",
      marks: [{ type: "bold" }],
    });
    expect(joined.selection).toEqual(caret(33));
  });

  it("does not duplicate the same saved edit when it is reconciled again", () => {
    const base = doc("one two three");
    const local = doc("one two three!");
    const saved = doc("one new two three");
    const first = joinComposerEdits(base, local, caret(15), saved);

    // The first merge made the saved document the next edit base.
    const repeated = joinComposerEdits(
      saved,
      first.content,
      first.selection,
      saved,
    );

    expect(plainText(first.content)).toBe("one new two three!");
    expect(repeated).toEqual(first);
  });

  it("keeps only the local addition when the saved draft was cleared", () => {
    const base = doc("one two three");
    const local = doc("one two three!");
    const cleared = doc("");

    const joined = joinComposerEdits(base, local, caret(15), cleared);

    expect(plainText(joined.content)).toBe("!");
    expect(joined.selection).toEqual(caret(2));
  });
  it.each([
    ["see you Monday", "see you Tuesday", "Tuesday"],
    ["hello one", "hello two", "two"],
    ["fix server", "fix worker", "worker"],
  ])(
    "keeps a local word replacement after the saved draft is deleted: %s",
    (before, after, expected) => {
      const joined = joinComposerEdits(
        doc(before),
        doc(after),
        caret(1),
        doc(""),
      );
      expect(plainText(joined.content)).toBe(expected);
    },
  );

  it("keeps the caret at the start when the other device replaces the first word", () => {
    const joined = joinComposerEdits(
      doc("cat middle end"),
      doc("cat middle ending"),
      caret(1),
      doc("dog middle end"),
    );
    expect(plainText(joined.content)).toBe("dog middle ending");
    expect(joined.selection).toEqual(caret(1));
  });

  it.each([
    ["code block", "<pre><code>one</code></pre>"],
    ["quote", "<blockquote><p>one</p></blockquote>"],
    ["bullet list", "<ul><li><p>one</p></li></ul>"],
    ["ordered list", "<ol><li><p>one</p></li></ol>"],
  ])(
    "keeps the note through deletion or consecutive updates to the %s",
    (_, html) => {
      const note = "<p>unsent paragraph</p>";
      const base = doc(html);
      expect(base.content?.at(-1)).toEqual({ type: "paragraph" });
      const local = doc(html + note);
      const end = caret(editor.state.doc.content.size - 1);
      const newer = doc(html.replace("one", "second"));
      const latest = doc(html.replace("one", "third"));
      const cleared = joinComposerEdits(base, local, end, doc(""));
      expect(cleared.content).toEqual(doc(note));

      const added = joinComposerEdits(base, local, end, newer);
      expect(added.content).toEqual(doc(html.replace("one", "second") + note));
      const updated = joinComposerEdits(
        newer,
        added.content,
        added.selection,
        latest,
      );
      expect(updated.content).toEqual(doc(html.replace("one", "third") + note));
      expect(updated.selection).toEqual(
        caret(editor.state.doc.content.size - 1),
      );
    },
  );

  it.each([
    {
      label: "the local side removes an unchanged code block",
      local: "<p>keep</p>",
      saved: "<pre><code>sent code</code></pre><p>keep remote</p>",
      expected: "<p>keep remote</p>",
    },
    {
      label: "the remote side removes an unchanged code block",
      local: "<pre><code>sent code</code></pre><p>keep local</p>",
      saved: "<p>keep</p>",
      expected: "<p>keep local</p>",
    },
    {
      label: "opposite deletions would leave neither writer's text",
      local: "<p>keep</p>",
      saved: "<pre><code>sent code</code></pre>",
      expected: "<pre><code>sent code</code></pre><p>keep</p>",
    },
    {
      label: "the remote side changes a code block the local side removes",
      local: "<p>keep</p>",
      saved: "<pre><code>revised code</code></pre><p>keep remote</p>",
      expected: "<pre><code>revised code</code></pre><p>keep remote</p>",
    },
  ])(
    "respects block deletion and preservation when $label",
    ({ local, saved, expected }) => {
      const base = doc("<pre><code>sent code</code></pre><p>keep</p>");
      const joined = joinComposerEdits(base, doc(local), caret(1), doc(saved));

      expect(joined.content).toEqual(doc(expected));
    },
  );
});

it.each(["see you Monday", "red green"])(
  "joins a paragraph below an unchanged list: %s",
  (text) => {
    const list = "<ul><li><p>task</p></li></ul>";
    const changed = text === "red green" ? "blue green" : "see you Tuesday";
    const before = doc(list + "<p>" + text + "</p>");
    const after = doc(list + "<p>" + text + "!</p>");
    const end = caret(editor.state.doc.content.size - 1);
    const result = joinComposerEdits(
      before,
      after,
      end,
      doc(list + "<p>" + changed + "</p>"),
    );
    expect(result.content).toEqual(doc(list + "<p>" + changed + "!</p>"));
    expect(result.selection).toEqual(caret(editor.state.doc.content.size - 1));
  },
);
it("preserves typing at the end of a replaced paste without walking a character diff", () => {
  const pasted = "a".repeat(4096);
  const saved = "b".repeat(4096);
  const result = joinComposerEdits(
    doc(pasted),
    doc(pasted + "!"),
    caret(pasted.length + 2),
    doc(saved),
  );
  expect(plainText(result.content)).toBe(saved + "!");
  expect(result.selection).toEqual(caret(saved.length + 2));
});

it("never splices matching letters across words after a send", () => {
  const joined = joinComposerEdits(
    doc("d01 d02"),
    doc("d04 d01 d02c05"),
    null,
    doc("<p></p>"),
  );
  expect(plainText(joined.content)).toBe("d04 c05");
});

it("keeps distant changes on either side of a long marked passage separate", () => {
  const passage =
    "<strong>start</strong> " + "note ".repeat(220) + "Monday end";
  const before = doc(passage);
  const mine = doc("please " + passage + " thanks");
  const joined = joinComposerEdits(
    before,
    mine,
    caret(64),
    doc(passage.replace("Monday", "Tuesday")),
  );
  expect(joined.content).toEqual(
    doc("please " + passage.replace("Monday", "Tuesday") + " thanks"),
  );
  expect(joined.selection).toEqual(caret(64));
  expect(
    plainText(joinComposerEdits(before, mine, null, doc("")).content),
  ).toBe("please  thanks");
});

it.each([
  ["", "hello world", "dear", "dear hello world"],
  ["", "hello", "dear,", "dear,hello"],
  ["", "hello", "dear ", "dear hello"],
  ["world", "hello world", "dear world", "dear hello world"],
  [" world", "hello world", "dear world", "dear hello world"],
  ["say ", "say the", "say then", "say then the"],
  ["a b", "one two", "three four", "three four one two"],
])("keeps separate phrases typed over %s", (base, local, saved, expected) => {
  expect(
    plainText(
      joinComposerEdits(textDoc(base), textDoc(local), null, textDoc(saved))
        .content,
    ),
  ).toBe(expected);
});

function textDoc(text: string): JsonContent {
  const content = text ? [{ type: "text", text }] : [];
  return { type: "doc", content: [{ type: "paragraph", content }] };
}

it.each([0, 3, 220, 1100, 5000, "unbroken"] as const)(
  "keeps word joins unchanged with %s words around and between edits",
  (size) => {
    const padding =
      size === "unbroken" ? "a".repeat(5000) + " " : "note ".repeat(size);
    const wrap = (text: string) =>
      padding +
      text +
      (padding ? (text.endsWith(" ") ? "" : " ") + padding : "");
    const join = (base: string, local: string, saved: string) =>
      plainText(
        joinComposerEdits(textDoc(base), textDoc(local), null, textDoc(saved))
          .content,
      );
    for (const [base, local, saved, expected] of [
      [
        "start fox end",
        "start lynx end",
        "start wolf end",
        "start wolf lynx end",
      ],
      ["fix teh bug", "fix the bug!", "fix the bug", "fix the bug!"],
      [
        "one two three",
        "one two three!",
        "one new two three",
        "one new two three!",
      ],
      [
        "cat middle end",
        "cat middle ending",
        "dog middle end",
        "dog middle ending",
      ],
      ["a b", "one two", "three four", "three four one two"],
      ["say ", "say the", "say then", "say then the"],
    ]) {
      expect(join(wrap(base), wrap(local), wrap(saved))).toBe(wrap(expected));
    }
    const start = wrap("start " + padding + "Monday " + padding + "end");
    const phrase = start + " please finish writing the release notes";
    expect(join(start, phrase, phrase + " now")).toBe(phrase + " now");
    expect(join(start, phrase + " now", phrase)).toBe(phrase + " now");

    const mine = "please " + start.replace("Monday", "Monday!") + " thanks";
    const peer = start.replace("end", "Tuesday");
    const expected = mine.replace("end", "Tuesday");
    expect(join(start, mine, peer)).toBe(expected);
    expect(join(start, peer, mine)).toBe(expected);
    expect(join(start, mine, "")).toBe("please ! thanks");
    for (const [before, after, leftover] of [
      ["see you Monday", "see you Tuesday", "Tuesday"],
      ["hello one", "hello two", "two"],
      ["fix server", "fix worker", "worker"],
      ["one two three", "one two three!", "!"],
      ["d01 d02", "d04 d01 d02c05", "d04 c05"],
    ])
      expect(join(wrap(before), wrap(after), "")).toBe(leftover);
  },
);

it.each([0, 3, 65, 220, 300, 1100, 1200, 5000, "unbroken"] as const)(
  "shares a replacement followed or preceded by more typing at size %s",
  (size) => {
    const words = (word: string) =>
      size === "unbroken"
        ? word.repeat(5000)
        : Array.from({ length: size }, (_, i) => word + String(i) + " ").join(
            "",
          ) + word;
    const original = words("start");
    const replacement = words("blue");
    for (const last of ["", "4", " notes"]) {
      const base = textDoc(original + last);
      const shared = replacement + last;
      for (const longer of [
        shared + " please",
        "please " + shared,
        "please " + shared + " now",
      ]) {
        for (const [local, saved] of [
          [shared, longer],
          [longer, shared],
        ]) {
          const joined = joinComposerEdits(
            base,
            textDoc(local),
            caret(2),
            textDoc(saved),
          );
          expect(plainText(joined.content)).toBe(longer);
          expect(joined.selection).toEqual(caret(longer.indexOf(local) + 2));
        }
      }
    }
  },
);

it("keeps the separator when both delete the middle and continue at opposite ends", () => {
  const original = textDoc("start old words end ");
  const first = textDoc("please start end ");
  const second = textDoc("start end  thanks");
  for (const [local, saved] of [
    [first, second],
    [second, first],
  ]) {
    const joined = joinComposerEdits(original, local, null, saved);
    expect(plainText(joined.content)).toBe("please start end  thanks");
  }
});

it.each([33, 100, 1000])(
  "keeps only the typed extensions of %i words after Send and all text before Send",
  (count) => {
    const words = Array.from({ length: count }, (_, i) => "word" + String(i));
    const original = words.join(" ") + " unchanged";
    const edited = words.map((word) => word + "x").join(" ") + " unchanged";
    const join = (peer: string) =>
      plainText(
        joinComposerEdits(
          textDoc(original),
          textDoc(edited),
          null,
          textDoc(peer),
        ).content,
      );
    expect(join("")).toBe("x".repeat(count));
    expect(join(original + "!")).toBe(edited + "!");
  },
);

it.each([
  ["file one", "file two", "file two."],
  ["talk to Jane", "talk to John", "talk to John!"],
  ["testing", "test", "please test soon"],
  ["launch", "relaunch", "please relaunch"],
])(
  "compares the complete correction of %s before joining a continuation",
  (base, short, long) => {
    for (const [local, saved] of [
      [short, long],
      [long, short],
    ]) {
      expect(
        plainText(
          joinComposerEdits(textDoc(base), textDoc(local), null, textDoc(saved))
            .content,
        ),
      ).toBe(long);
    }
  },
);

it("uses unchanged words between distant corrections when the search runs out of work", () => {
  const words = Array.from(
    { length: 5000 },
    (_, index) => "note" + String(index),
  );
  const before = words.join(" ");
  const mine = words
    .map((word, index) => (index % 10 === 0 ? word + "x" : word))
    .join(" ");
  const base = textDoc(before);
  const local = textDoc(mine);
  const afterSend = joinComposerEdits(base, local, null, textDoc(""));
  expect(plainText(afterSend.content)).toBe("x".repeat(500));
  const other = textDoc(before.replace("note2451 ", "updated "));
  const combined = joinComposerEdits(base, local, null, other);
  expect(plainText(combined.content)).toBe(
    mine.replace("note2451 ", "updated "),
  );
});

it("keeps a corrected word once with its marks and the paragraph above", () => {
  const original = doc("<p>Reference</p><p><strong>talk to Jane</strong></p>");
  const local = doc("<p>Reference</p><p><strong>talk to John</strong></p>");
  const saved = doc("<p>Reference</p><p><strong>talk to John!</strong></p>");
  expect(joinComposerEdits(original, local, null, saved).content).toEqual(
    saved,
  );
});

it("keeps the spaces in a replacement phrase after the previous draft was sent", () => {
  const joined = joinComposerEdits(
    textDoc("start0 start1"),
    textDoc("blue0 blue1"),
    null,
    textDoc(""),
  );
  expect(plainText(joined.content)).toBe("blue0 blue1");
});

it.each([
  ["call Jane", "call John"],
  ["testing", "test"],
  ["ask George", "email Alice"],
  ["old words", "new words"],
  ["send report", "send send report"],
])(
  "keeps both additions at opposite ends of a shared correction to %s",
  (original, corrected) => {
    const prefix = "please ";
    const left = prefix + corrected;
    const right = corrected + " today";
    for (const [local, saved, shift] of [
      [left, right, 0],
      [right, left, prefix.length],
    ] as const) {
      const result = joinComposerEdits(
        textDoc(original),
        textDoc(local),
        caret(3),
        textDoc(saved),
      );
      expect(plainText(result.content)).toBe(left + " today");
      expect(result.selection).toEqual(caret(3 + shift));
    }
  },
);

it("maps a caret across shared opposite-end additions with one separator", () => {
  const base = textDoc("old ");
  const front = textDoc("please new ");
  const today = textDoc("new today ");

  const frontWriter = joinComposerEdits(base, front, caret(12), today);
  expect(plainText(frontWriter.content)).toBe("please new today ");
  expect(frontWriter.selection).toEqual(caret(18));

  const atPrefixBoundary = joinComposerEdits(base, front, caret(11), today);
  expect(atPrefixBoundary.selection).toEqual(caret(11));

  const todayWriter = joinComposerEdits(base, today, caret(11), front);
  expect(plainText(todayWriter.content)).toBe("please new today ");
  expect(todayWriter.selection).toEqual(caret(18));
});

it("maps both writers around the start, interior and end of a retained multi-space separator", () => {
  const base = textDoc("old   ");
  const front = textDoc("please new   ");
  const today = textDoc("new   today   ");
  const joined = "please new   today   ";

  for (const [position, mapped] of [
    [11, 11],
    [12, 20],
    [13, 21],
    [14, 22],
  ] as const) {
    const result = joinComposerEdits(base, front, caret(position), today);
    expect(plainText(result.content)).toBe(joined);
    expect(result.selection).toEqual(caret(mapped));
  }

  for (const [position, mapped] of [
    [4, 11],
    [5, 12],
    [7, 14],
    [12, 19],
    [13, 20],
    [14, 21],
    [15, 22],
  ] as const) {
    const result = joinComposerEdits(base, today, caret(position), front);
    expect(plainText(result.content)).toBe(joined);
    expect(result.selection).toEqual(caret(mapped));
  }
});

it("preserves the formatting around a shared correction with additions at opposite ends", () => {
  const marked = (text: string) =>
    doc(`<p>Reference</p><p><strong>${text}</strong></p>`);
  const result = joinComposerEdits(
    marked("file one"),
    marked("file two today"),
    null,
    marked("please file two"),
  );
  expect(result.content).toEqual(marked("please file two today"));
});

it.each([99, 100, 1000])(
  "keeps only the extensions and the added word after Send for %i words",
  (count) => {
    const words = Array.from({ length: count }, (_, index) => `word${index}`);
    const extended = words.map((word) => `${word}x`);
    const base = textDoc(words.join(" "));

    const middle = Math.floor(count / 2);
    const suffixes = "x".repeat(count);
    for (const [split, expected] of [
      [0, "extra " + suffixes],
      [middle, suffixes.slice(0, middle) + " extra" + suffixes.slice(middle)],
      [count, suffixes + " extra"],
    ] as const) {
      const localWords = [...extended];
      localWords.splice(split, 0, "extra");
      const local = localWords.join(" ");
      const result = joinComposerEdits(
        base,
        textDoc(local),
        caret(local.length + 1),
        textDoc(""),
      );
      expect(plainText(result.content)).toBe(expected);
      expect(result.selection).toEqual(caret(expected.length + 1));
    }
  },
);

it("keeps the full edited block when one extended word is shortened", () => {
  const words = Array.from({ length: 100 }, (_, index) => `word${index}`);
  const localWords = words.map((word, index) =>
    index === 22 ? "wor" : `${word}x`,
  );
  localWords.splice(50, 0, "extra");
  const local = localWords.join(" ");

  expect(
    plainText(
      joinComposerEdits(
        textDoc(words.join(" ")),
        textDoc(local),
        null,
        textDoc(""),
      ).content,
    ),
  ).toBe(local);
});
