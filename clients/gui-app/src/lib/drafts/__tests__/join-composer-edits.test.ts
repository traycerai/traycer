import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import { describe, expect, it } from "vitest";
import { joinComposerEdits } from "../join-composer-edits";

function text(
  value: string,
  marks: JsonContent["marks"] | undefined,
): JsonContent {
  return marks === undefined
    ? { type: "text", text: value }
    : { type: "text", text: value, marks };
}

function paragraph(...content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function doc(...content: JsonContent[]): JsonContent {
  return { type: "doc", content: [paragraph(...content)] };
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
    const base = doc(text("start fox end", undefined));
    const local = doc(text("start lynx end", undefined));
    const saved = doc(text("start wolf end", undefined));

    const joined = joinComposerEdits(base, local, caret(11), saved);

    expect(plainText(joined.content)).toBe("start wolf lynx end");
    expect(joined.selection).toEqual(caret(16));
  });

  it("applies the same correction just once even if typing continued", () => {
    const joined = joinComposerEdits(
      doc(text("fix teh bug", undefined)),
      doc(text("fix the bug!", undefined)),
      caret(13),
      doc(text("fix the bug", undefined)),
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
    const base = doc(text("🙂 one two three", undefined));
    const local = doc(
      text("🙂 one ", undefined),
      text("local", [{ type: "italic" }]),
      file,
      text(" two three!", undefined),
    );
    const saved = doc(
      text("🙂 one two ", undefined),
      text("REMOTE", [{ type: "bold" }]),
      image,
      text(" three", undefined),
    );

    const joined = joinComposerEdits(base, local, caret(25), saved);
    const inline = joined.content.content?.[0]?.content ?? [];

    expect(plainText(joined.content)).toBe("🙂 one local two REMOTE three!");
    expect(inline).toContainEqual(file);
    expect(inline).toContainEqual(image);
    expect(inline).toContainEqual(text("local", [{ type: "italic" }]));
    expect(inline).toContainEqual(text("REMOTE", [{ type: "bold" }]));
    expect(joined.selection).toEqual(caret(33));
  });

  it("does not duplicate the same saved edit when it is reconciled again", () => {
    const base = doc(text("one two three", undefined));
    const local = doc(text("one two three!", undefined));
    const saved = doc(text("one new two three", undefined));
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
    const base = doc(text("one two three", undefined));
    const local = doc(text("one two three!", undefined));
    const cleared = doc();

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
        doc(text(before, undefined)),
        doc(text(after, undefined)),
        caret(1),
        doc(),
      );
      expect(plainText(joined.content)).toBe(expected);
    },
  );

  it("keeps the caret at the start when the other device replaces the first word", () => {
    const joined = joinComposerEdits(
      doc(text("cat middle end", undefined)),
      doc(text("cat middle ending", undefined)),
      caret(1),
      doc(text("dog middle end", undefined)),
    );
    expect(plainText(joined.content)).toBe("dog middle ending");
    expect(joined.selection).toEqual(caret(1));
  });

  it("keeps only the unsent paragraph after deleting a draft with a code block, once across a later revision", () => {
    const base: JsonContent = {
      type: "doc",
      content: [
        { type: "codeBlock", content: [text("const count = 1;", undefined)] },
        paragraph(text("sent paragraph", undefined)),
      ],
    };
    const local: JsonContent = {
      type: "doc",
      content: [
        { type: "codeBlock", content: [text("const count = 1;", undefined)] },
        paragraph(text("sent paragraph", undefined)),
        paragraph(text("unsent paragraph", undefined)),
      ],
    };
    const first = joinComposerEdits(base, local, caret(48), doc());
    expect(first.content.content).toEqual([
      paragraph(text("unsent paragraph", undefined)),
    ]);

    const newer = {
      type: "doc",
      content: [{ type: "codeBlock", content: [text("new code", undefined)] }],
    };
    const latest = {
      type: "doc",
      content: [
        { type: "codeBlock", content: [text("latest code", undefined)] },
      ],
    };
    const added = joinComposerEdits(base, local, caret(48), newer);
    const updated = joinComposerEdits(
      newer,
      added.content,
      added.selection,
      latest,
    );
    expect(updated.content.content).toEqual([
      ...latest.content,
      paragraph(text("unsent paragraph", undefined)),
    ]);
  });
});
