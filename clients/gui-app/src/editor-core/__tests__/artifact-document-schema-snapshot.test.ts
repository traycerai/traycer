import { describe, expect, it } from "vitest";

import { artifactDocumentBundle } from "../artifact-document-bundle";

interface TypeShape {
  readonly kind: "node" | "mark";
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly inline: boolean;
  readonly atom: boolean;
  readonly group: string | null;
  readonly content: string | null;
}

const NO_ATTRS: Readonly<Record<string, unknown>> = {};

function node(
  group: string | null,
  content: string | null,
  attrs: Readonly<Record<string, unknown>>,
  // The spec's own `inline` and `atom` flags; `plain` sets neither.
  shape: "plain" | "inline" | "atom" | "inline atom",
): TypeShape {
  return {
    kind: "node",
    attrs,
    inline: shape === "inline" || shape === "inline atom",
    atom: shape === "atom" || shape === "inline atom",
    group,
    content,
  };
}

function mark(attrs: Readonly<Record<string, unknown>>): TypeShape {
  return {
    kind: "mark",
    attrs,
    inline: false,
    atom: false,
    group: null,
    content: null,
  };
}

const NULL_CELL = { colspan: 1, rowspan: 1, colwidth: null, align: null };

// The document schema before the `mention` node was added.
const SCHEMA_BEFORE_MENTION: Readonly<Record<string, TypeShape>> = {
  doc: node(null, "block+", NO_ATTRS, "plain"),
  paragraph: node("block", "inline*", NO_ATTRS, "plain"),
  blockquote: node("block", "block+", NO_ATTRS, "plain"),
  bulletList: node("block list", "listItem+", NO_ATTRS, "plain"),
  hardBreak: node("inline", null, NO_ATTRS, "inline"),
  heading: node("block", "inline*", { level: 1 }, "plain"),
  horizontalRule: node("block", null, NO_ATTRS, "plain"),
  listItem: node(null, "paragraph block*", NO_ATTRS, "plain"),
  orderedList: node(
    "block list",
    "listItem+",
    { start: 1, type: null },
    "plain",
  ),
  text: node("inline", null, NO_ATTRS, "plain"),
  taskList: node("block list", "taskItem+", NO_ATTRS, "plain"),
  taskItem: node(null, "paragraph block*", { checked: false }, "plain"),
  image: node(
    "block",
    null,
    {
      src: null,
      alt: null,
      attachmentHash: null,
      mediaType: null,
    },
    "plain",
  ),
  table: node("block", "tableRow+", NO_ATTRS, "plain"),
  tableRow: node(null, "(tableCell | tableHeader)*", NO_ATTRS, "plain"),
  tableHeader: node(null, "block+", NULL_CELL, "plain"),
  tableCell: node(null, "block+", NULL_CELL, "plain"),
  mermaidBlock: node("block", null, { code: "" }, "atom"),
  uiPreviewBlock: node(
    "block",
    null,
    { htmlContent: "", title: "UI Preview" },
    "atom",
  ),
  codeBlock: node("block", "text*", { language: null }, "plain"),
  link: mark({
    href: null,
    target: null,
    rel: null,
    class: null,
    title: null,
  }),
  bold: mark(NO_ATTRS),
  code: mark(NO_ATTRS),
  italic: mark(NO_ATTRS),
  strike: mark(NO_ATTRS),
  underline: mark(NO_ATTRS),
  threadAnchor: mark({ threadId: null }),
};

const MENTION_ATTRS = [
  "contextType",
  "id",
  "epicId",
  "label",
  "path",
  "relPath",
  "artifactId",
  "artifactType",
];

function describeSchema(): Record<string, TypeShape> {
  const { schema } = artifactDocumentBundle;
  const shapes: Record<string, TypeShape> = {};
  const record = (
    kind: "node" | "mark",
    name: string,
    spec: {
      readonly attrs?: Readonly<Record<string, { readonly default?: unknown }>>;
      readonly inline?: boolean;
      readonly atom?: boolean;
      readonly group?: string;
      readonly content?: string;
    },
  ): void => {
    const attrs: Record<string, unknown> = {};
    for (const [attrName, attr] of Object.entries(spec.attrs ?? {})) {
      attrs[attrName] = attr.default;
    }
    shapes[name] = {
      kind,
      attrs,
      inline: spec.inline ?? false,
      atom: spec.atom ?? false,
      group: spec.group ?? null,
      content: spec.content ?? null,
    };
  };
  for (const [name, type] of Object.entries(schema.nodes)) {
    record("node", name, type.spec);
  }
  for (const [name, type] of Object.entries(schema.marks)) {
    record("mark", name, type.spec);
  }
  return shapes;
}

describe("artifact document schema", () => {
  it("is the schema from before, plus one inline atom `mention` node and the image node's `pasteId` attribute", () => {
    const expected: Record<string, TypeShape> = {
      ...SCHEMA_BEFORE_MENTION,
      image: node(
        "block",
        null,
        {
          src: null,
          alt: null,
          attachmentHash: null,
          mediaType: null,
          pasteId: null,
        },
        "plain",
      ),
      mention: node(
        "inline",
        null,
        Object.fromEntries(MENTION_ATTRS.map((name) => [name, null])),
        "inline atom",
      ),
    };

    expect(describeSchema()).toEqual(expected);
  });
});
