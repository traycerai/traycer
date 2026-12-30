import { expect, it } from "vitest";
import { artifactDocumentBundle as bundle } from "@/editor-core/artifact-document-bundle";
import { READERS } from "@/editor-core/__tests__/artifact-ingest-readers";
import { exported, paragraph, text } from "./export-fixtures";

it.each([
  { mark: "bold", value: "!", bytes: "&#97;**!**&#98;" },
  { mark: "italic", value: " hi ", bytes: "&#97;*&#32;hi&#32;*&#98;" },
  { mark: "strike", value: " ", bytes: "&#97;~~&#32;~~&#98;" },
])(
  "retains the $mark span before the exporter separates spaces",
  ({ mark, value, bytes }) => {
    const block = paragraph(text("a"), text(value, mark), text("b"));
    expect(exported(block)).toBe(bytes);
    const original = bundle.schema.nodeFromJSON({
      type: "doc",
      content: [block],
    });
    for (const reader of READERS) {
      const stored = reader.stored(bytes);
      expect(bundle.schema.nodeFromJSON(stored).eq(original), reader.name).toBe(
        true,
      );
      expect(exported(...(stored.content ?? []))).toBe(bytes);
    }
  },
);

it("keeps the edge repair inside the enclosing heading, list and quote", () => {
  const content = [text("中"), text("。", "bold")];
  const item = { type: "listItem", content: [paragraph(...content)] };
  const blocks = [
    { type: "heading", attrs: { level: 2 }, content },
    { type: "bulletList", content: [item] },
    { type: "blockquote", content: [paragraph(...content)] },
  ];
  const md = exported(...blocks);
  expect(md).toBe("## &#20013;**。**\n\n- &#20013;**。**\n\n> &#20013;**。**");
  for (const reader of READERS)
    expect(exported(...(reader.stored(md).content ?? []))).toBe(md);
});
