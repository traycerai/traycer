import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { readArtifactDocument } from "@/editor-core/read-artifact-document";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactReplaySchema } from "../runtime/worker/artifact-replay-schema";

type BodyBinding = Parameters<typeof updateYFragment>[3];

function documentJson(node: ProseMirrorNode): JsonContent {
  const json: unknown = node.toJSON();
  if (!isJsonContent(json, 0)) throw new Error("expected a document");
  return json;
}

/**
 * `document` as the host writes it into a body. It is written with the
 * editor binding's writer and the replay schema, which declares every
 * attribute the host's schema does. The host's writer and the binding both
 * write each declared attribute whose value is not null, so the elements and
 * their attributes are the host's. A link differs only in carrying its
 * `rel`, `class` and `title` as null, which reads the same.
 */
export function hostWrittenBodyDoc(
  artifactId: string,
  clientId: number,
  document: JsonContent,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const binding: BodyBinding = { mapping: new Map(), isOMark: new Map() };
  updateYFragment(
    doc,
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)),
    artifactReplaySchema.nodeFromJSON(document),
    binding,
  );
  return doc;
}

/**
 * The person's change to a body, made as the app's editor makes it: the
 * editor schema reads the body, and the binding's own update path writes the
 * changed document back. So an attribute only the editor declares is written,
 * and one only the host declares is removed from an element the change
 * rewrites, as in the window.
 */
export function editAsTheEditor(
  fragment: Y.XmlFragment,
  change: (body: JsonContent) => JsonContent,
): void {
  const schema = artifactDocumentBundle.schema;
  const doc = fragment.doc;
  if (doc === null) throw new Error("expected the body's document");
  const binding: BodyBinding = { mapping: new Map(), isOMark: new Map() };
  const current = readArtifactDocument(fragment, schema, {
    trackNode: (element, node) => {
      binding.mapping.set(element, node);
    },
    omitElements: new Set(),
  });
  updateYFragment(
    doc,
    fragment,
    schema.nodeFromJSON(change(documentJson(current))),
    binding,
  );
}

/** What a window shows of `fragment`, as the editor schema reads it. */
export function shownBody(fragment: Y.XmlFragment): JsonContent {
  return documentJson(
    yXmlFragmentToProseMirrorRootNode(fragment, artifactDocumentBundle.schema),
  );
}

/** `document` as a window shows it. */
export function asShown(document: JsonContent): JsonContent {
  return documentJson(artifactDocumentBundle.schema.nodeFromJSON(document));
}

const words = (text: string): JsonContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

type CellAttributes = Readonly<Record<string, unknown>>;
const NONE: CellAttributes = {};
const WIDE: CellAttributes = { colwidth: [240] };
const CENTERED: CellAttributes = { align: "center" };

function cell(
  type: "tableHeader" | "tableCell",
  text: string,
  attrs: CellAttributes,
): JsonContent {
  return { type, attrs: { ...attrs }, content: [words(text)] };
}

function withTable(
  cells: readonly [
    CellAttributes,
    CellAttributes,
    CellAttributes,
    CellAttributes,
  ],
): JsonContent {
  return {
    type: "doc",
    content: [
      words("published words"),
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              cell("tableHeader", "h1", cells[0]),
              cell("tableHeader", "h2", cells[1]),
            ],
          },
          {
            type: "tableRow",
            content: [
              cell("tableCell", "c1", cells[2]),
              cell("tableCell", "c2", cells[3]),
            ],
          },
        ],
      },
    ],
  };
}

function withLink(target: string | null): JsonContent {
  return {
    type: "doc",
    content: [
      words("published words"),
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "a link",
            marks: [
              { type: "link", attrs: { href: "https://example.com", target } },
            ],
          },
          { type: "text", text: " after" },
        ],
      },
    ],
  };
}

function withWireframe(title: string): JsonContent {
  return {
    type: "doc",
    content: [
      words("published words"),
      {
        type: "uiPreviewBlock",
        attrs: { htmlContent: "<p>Preview</p>", title },
      },
    ],
  };
}

function withList(numbering: string | null): JsonContent {
  return {
    type: "doc",
    content: [
      words("published words"),
      {
        type: "orderedList",
        attrs:
          numbering === null ? { start: 1 } : { start: 1, type: numbering },
        content: [{ type: "listItem", content: [words("one")] }],
      },
    ],
  };
}

export interface HostCopyShape {
  readonly name: string;
  /** Distinct per shape, for client ids and names. */
  readonly index: number;
  /** The body the computer served before the person's change. */
  readonly served: JsonContent;
  /** The body after the person's change, as the window shows it. */
  readonly edited: JsonContent;
  /** The host's copy of `edited` after the computer stops and starts again. */
  readonly hostCopy: JsonContent;
}

export const PLAIN_TABLE = withTable([NONE, NONE, NONE, NONE]);
export const RESIZED_TABLE = withTable([WIDE, NONE, WIDE, NONE]);

/**
 * A person's value set in the window, and the host's copy of the body after
 * a clean stop and a restart of the computer. Each `hostCopy` is what the
 * host served in that run (`row1-file-roundtrip/host-restart-probe`, internal
 * 6699a30f): the host keeps a column width, a link target and a wireframe
 * title in its copy, though its file cannot carry them, and drops a table
 * cell's alignment and an ordered list's numbering type, which only this
 * app's editor declares. A pasted table with an aligned column sets the
 * alignment.
 */
export const HOST_COPY_SHAPES: readonly HostCopyShape[] = [
  {
    name: "a resized column",
    index: 0,
    served: PLAIN_TABLE,
    edited: RESIZED_TABLE,
    hostCopy: RESIZED_TABLE,
  },
  {
    name: "a link carrying a target",
    index: 1,
    served: withLink(null),
    edited: withLink("_blank"),
    hostCopy: withLink("_blank"),
  },
  {
    name: "a wireframe with a changed title",
    index: 2,
    served: withWireframe("UI Preview"),
    edited: withWireframe("Login screen"),
    hostCopy: withWireframe("Login screen"),
  },
  {
    name: "a table column aligned by a paste",
    index: 3,
    served: PLAIN_TABLE,
    edited: withTable([NONE, CENTERED, NONE, CENTERED]),
    hostCopy: PLAIN_TABLE,
  },
  {
    name: "an ordered list numbered by letter",
    index: 4,
    served: withList(null),
    edited: withList("a"),
    hostCopy: withList(null),
  },
];

/**
 * `shape.edited` as a window writes it: every element written by the app's
 * editor binding with the editor schema. The computer holds such a body as
 * the window wrote it until it stops; its copy after a restart is
 * `shape.hostCopy`.
 */
export function bodyWrittenInApp(
  artifactId: string,
  clientId: number,
  shape: HostCopyShape,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const binding: BodyBinding = { mapping: new Map(), isOMark: new Map() };
  updateYFragment(
    doc,
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)),
    artifactDocumentBundle.schema.nodeFromJSON(shape.edited),
    binding,
  );
  return doc;
}
