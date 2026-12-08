import type { AttributeSpec, NodeType, Schema } from "@tiptap/pm/model";
import {
  HOST_ARTIFACT_DOCUMENT_MARKS,
  HOST_ARTIFACT_DOCUMENT_NODES,
  type ArtifactDocumentNodeContract,
} from "@traycer/protocol/persistence/epic/artifact-document-contract";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  prosemirrorJSONToYDoc,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { describe, expect, it, onTestFinished } from "vitest";
import type * as Y from "yjs";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import {
  artifactProofSchema,
  artifactReplaySchema,
} from "../artifact-replay-schema";

const editorSchema = artifactDocumentBundle.schema;

function nodeAttributes(schema: Schema, name: string): string[] {
  return Object.keys(schema.nodes[name]?.spec.attrs ?? {});
}

function markAttributes(schema: Schema, name: string): string[] {
  return Object.keys(schema.marks[name]?.spec.attrs ?? {});
}

function attributeDefaults(
  attrs: Readonly<Record<string, AttributeSpec>> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attrs ?? {}).map(([name, spec]) => [name, spec.default]),
  );
}

function replayNode(name: string): NodeType | undefined {
  return Object.hasOwn(artifactReplaySchema.nodes, name)
    ? artifactReplaySchema.nodes[name]
    : undefined;
}

function hostNode(name: string): ArtifactDocumentNodeContract | undefined {
  return Object.hasOwn(HOST_ARTIFACT_DOCUMENT_NODES, name)
    ? HOST_ARTIFACT_DOCUMENT_NODES[name]
    : undefined;
}

describe("artifactReplaySchema", () => {
  it("declares every node, mark and attribute the host contract lists", () => {
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      expect(
        Object.hasOwn(artifactReplaySchema.nodes, name),
        `host node "${name}" needs a replay declaration`,
      ).toBe(true);
      const type = replayNode(name);
      expect({ name, inline: type?.isInline, atom: type?.isAtom }).toEqual({
        name,
        inline: contract.inline,
        atom: contract.atom,
      });
      expect(nodeAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(Object.keys(contract.attributes)),
      );
    }
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      expect(
        Object.hasOwn(artifactReplaySchema.marks, name),
        `host mark "${name}" needs a replay declaration`,
      ).toBe(true);
      expect(markAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(Object.keys(attributes)),
      );
    }
  });

  // An element the host wrote carries every attribute whose value is not
  // null; one the app wrote lacks each attribute the editor does not declare.
  // A proof decodes both with this schema, so a missing attribute must read
  // as the host's default or the two copies of one block differ.
  it("gives each attribute it adds the host's default", () => {
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      const editor = editorSchema.nodes[name]?.spec.attrs ?? {};
      const replay = attributeDefaults(replayNode(name)?.spec.attrs);
      for (const [attribute, hostDefault] of Object.entries(
        contract.attributes,
      ))
        if (!Object.hasOwn(editor, attribute))
          expect({ node: name, attribute, default: replay[attribute] }).toEqual(
            { node: name, attribute, default: hostDefault },
          );
    }
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      const editor = editorSchema.marks[name]?.spec.attrs ?? {};
      const replay = attributeDefaults(
        artifactReplaySchema.marks[name]?.spec.attrs,
      );
      for (const [attribute, hostDefault] of Object.entries(attributes))
        if (!Object.hasOwn(editor, attribute))
          expect({ mark: name, attribute, default: replay[attribute] }).toEqual(
            { mark: name, attribute, default: hostDefault },
          );
    }
    expect(replayNode("uiPreviewBlock")?.spec.attrs?.isCompleteHtml).toEqual({
      default: true,
    });
  });

  // Where both declare an attribute, replay keeps the editor's default. That
  // is safe while the app writes the attribute whenever the host would: the
  // app omits only a null value, so an editor default of null must not meet
  // a host default that is not null.
  it("keeps the editor's default only where an app-written element reads as the host's", () => {
    const unsafe: string[] = [];
    const differing: string[] = [];
    const check = (
      label: string,
      editor: Readonly<Record<string, AttributeSpec>> | undefined,
      host: Readonly<Record<string, unknown>>,
    ) => {
      for (const [attribute, spec] of Object.entries(editor ?? {})) {
        if (!Object.hasOwn(host, attribute)) continue;
        const hostDefault = host[attribute];
        if (spec.default === hostDefault) continue;
        if (hostDefault !== null && (spec.default ?? null) === null)
          unsafe.push(`${label}.${attribute}`);
        else differing.push(`${label}.${attribute}`);
      }
    };
    for (const [name, contract] of Object.entries(HOST_ARTIFACT_DOCUMENT_NODES))
      check(name, editorSchema.nodes[name]?.spec.attrs, contract.attributes);
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    ))
      check(name, editorSchema.marks[name]?.spec.attrs, attributes);

    expect(unsafe).toEqual([]);
    // The editor gives these a value where the host's default is null. The
    // app then always writes them, so both copies carry the same value.
    expect(differing).toEqual([
      "heading.level",
      "orderedList.start",
      "taskItem.checked",
      "tableCell.colspan",
      "tableCell.rowspan",
      "tableHeader.colspan",
      "tableHeader.rowspan",
    ]);
  });

  it("keeps every editor node, mark and attribute", () => {
    for (const name of Object.keys(editorSchema.nodes)) {
      expect(nodeAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(nodeAttributes(editorSchema, name)),
      );
    }
    for (const name of Object.keys(editorSchema.marks)) {
      expect(markAttributes(artifactReplaySchema, name)).toEqual(
        expect.arrayContaining(markAttributes(editorSchema, name)),
      );
    }
  });

  // Pins the difference so that a contract change shows up in review. When
  // the host adds a node or an attribute the editor lacks, this list grows.
  it("adds to the editor schema only what the host writes beyond it", () => {
    const additions: string[] = [];
    for (const name of Object.keys(artifactReplaySchema.nodes)) {
      if (!Object.hasOwn(editorSchema.nodes, name)) {
        additions.push(`node ${name}`);
        continue;
      }
      const editor = new Set(nodeAttributes(editorSchema, name));
      for (const attribute of nodeAttributes(artifactReplaySchema, name))
        if (!editor.has(attribute))
          additions.push(`node attribute ${name}.${attribute}`);
    }
    for (const name of Object.keys(artifactReplaySchema.marks)) {
      if (!Object.hasOwn(editorSchema.marks, name)) {
        additions.push(`mark ${name}`);
        continue;
      }
      const editor = new Set(markAttributes(editorSchema, name));
      for (const attribute of markAttributes(artifactReplaySchema, name))
        if (!editor.has(attribute))
          additions.push(`mark attribute ${name}.${attribute}`);
    }

    expect(additions).toEqual(["node attribute uiPreviewBlock.isCompleteHtml"]);
  });

  // The editor declares the host's reference (`mention`) from the contract,
  // so replay keeps the editor's declaration, with the host's defaults.
  it("reads a host reference with the editor's declaration of it", () => {
    expect(Object.hasOwn(editorSchema.nodes, "mention")).toBe(true);
    expect(replayNode("mention")?.spec).toBe(editorSchema.nodes.mention.spec);
    expect(attributeDefaults(replayNode("mention")?.spec.attrs)).toEqual(
      hostNode("mention")?.attributes,
    );
  });
});

describe("artifactProofSchema", () => {
  it("declares on each node and mark exactly the attributes the host contract lists, but for an image's transient pasteId", () => {
    for (const [name, contract] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_NODES,
    )) {
      expect(nodeAttributes(artifactProofSchema, name).sort()).toEqual(
        Object.keys(contract.attributes)
          .filter((attribute) => !(name === "image" && attribute === "pasteId"))
          .sort(),
      );
    }
    for (const [name, attributes] of Object.entries(
      HOST_ARTIFACT_DOCUMENT_MARKS,
    )) {
      expect(markAttributes(artifactProofSchema, name).sort()).toEqual(
        Object.keys(attributes).sort(),
      );
    }
  });

  it("has replay's nodes and marks, with replay's content and defaults", () => {
    expect(Object.keys(artifactProofSchema.nodes)).toEqual(
      Object.keys(artifactReplaySchema.nodes),
    );
    expect(Object.keys(artifactProofSchema.marks)).toEqual(
      Object.keys(artifactReplaySchema.marks),
    );
    for (const [name, type] of Object.entries(artifactProofSchema.nodes)) {
      const replay = artifactReplaySchema.nodes[name];
      expect(type.spec.content).toBe(replay.spec.content);
      expect(type.spec.group).toBe(replay.spec.group);
      expect(type.isInline).toBe(replay.isInline);
      expect(type.isAtom).toBe(replay.isAtom);
      for (const [attribute, spec] of Object.entries(type.spec.attrs ?? {}))
        expect(spec.default).toEqual(replay.spec.attrs?.[attribute]?.default);
    }
  });

  // Pins what the proofs leave out, so a change shows up in review. The list
  // is derived from the contract, not kept by hand: an attribute leaves it
  // when the host starts declaring it, and one only the editor declares
  // joins it.
  it("leaves out only the attributes the host does not keep, and an image's transient pasteId", () => {
    const left: string[] = [];
    for (const name of Object.keys(artifactReplaySchema.nodes)) {
      const kept = new Set(nodeAttributes(artifactProofSchema, name));
      for (const attribute of nodeAttributes(artifactReplaySchema, name))
        if (!kept.has(attribute)) left.push(`node ${name}.${attribute}`);
    }
    for (const name of Object.keys(artifactReplaySchema.marks)) {
      const kept = new Set(markAttributes(artifactProofSchema, name));
      for (const attribute of markAttributes(artifactReplaySchema, name))
        if (!kept.has(attribute)) left.push(`mark ${name}.${attribute}`);
    }

    expect(left).toEqual([
      "node orderedList.type",
      "node image.pasteId",
      "node tableHeader.align",
      "node tableCell.align",
      "mark link.rel",
      "mark link.class",
      "mark link.title",
    ]);
  });

  it("a body holding an owed image (pasteId) proves equal to a seed whose image has no pasteId", () => {
    const name = artifactBodyFragmentName("spec-proof-owed-image");
    const body = (attrs: Record<string, unknown>): Y.Doc =>
      prosemirrorJSONToYDoc(
        artifactReplaySchema,
        {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: {
                src: "images/shot.png",
                alt: "shot.png",
                attachmentHash: "b".repeat(64),
                mediaType: "image/png",
                ...attrs,
              },
            },
          ],
        },
        name,
      );
    const read = (doc: Y.Doc, schema: Schema) =>
      yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(name), schema);
    const owed = body({ pasteId: "paste-1" });
    const seed = body({});
    const otherImage = body({ src: "images/other.png" });
    onTestFinished(() => {
      for (const doc of [owed, seed, otherImage]) doc.destroy();
    });

    expect(
      read(owed, artifactProofSchema).eq(read(seed, artifactProofSchema)),
    ).toBe(true);
    // The pasteId is the only difference ignored: another image still differs.
    expect(
      read(otherImage, artifactProofSchema).eq(read(seed, artifactProofSchema)),
    ).toBe(false);
    expect(
      read(owed, artifactReplaySchema).eq(read(seed, artifactReplaySchema)),
    ).toBe(false);
  });

  it("reads an app-written body the same as the host's copy without an attribute the host does not keep, and tells apart one it does keep", () => {
    const name = artifactBodyFragmentName("spec-proof-schema");
    const table = (cell: Record<string, unknown>): Y.Doc =>
      prosemirrorJSONToYDoc(
        artifactReplaySchema,
        {
          type: "doc",
          content: [
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      attrs: cell,
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "c1" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        name,
      );
    const read = (doc: Y.Doc, schema: Schema) =>
      yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(name), schema);
    const app = table({ colwidth: [240], align: "center" });
    const host = table({ colwidth: [240] });
    const hostWithoutWidth = table({});
    onTestFinished(() => {
      for (const doc of [app, host, hostWithoutWidth]) doc.destroy();
    });

    expect(
      read(app, artifactReplaySchema).eq(read(host, artifactReplaySchema)),
    ).toBe(false);
    expect(
      read(app, artifactProofSchema).eq(read(host, artifactProofSchema)),
    ).toBe(true);
    expect(
      read(app, artifactProofSchema).eq(
        read(hostWithoutWidth, artifactProofSchema),
      ),
    ).toBe(false);
  });
});
