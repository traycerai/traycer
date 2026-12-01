import {
  getSchema,
  mergeAttributes,
  type AnyExtension,
  type JSONContent,
} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import {
  Table,
  TableRow,
  TableHeader,
  TableCell,
} from "@tiptap/extension-table";
import { createLowlight, common } from "lowlight";
import type * as Y from "yjs";
import { createIsolatedMarked } from "@/lib/markdown/isolated-marked";
import { MermaidNode } from "./nodes/mermaid/mermaid-node";
import { WireframeNode } from "./nodes/wireframe/wireframe-node";
import { ThreadAnchor } from "./extensions/thread-anchor";
import { ArtifactImageNode } from "./nodes/image/artifact-image-node";
import { ArtifactCodeBlock } from "./nodes/code-block/artifact-code-block";
import { BlockBreakAsText } from "./extensions/block-break-as-text";
import { readArtifactDocument } from "./read-artifact-document";

const lowlight = createLowlight(common);

export const artifactLinkExtension = Link.extend({
  renderHTML({ HTMLAttributes }) {
    const rawHref =
      typeof HTMLAttributes.href === "string" ? HTMLAttributes.href : "";
    const normalizedHref = rawHref.trim();
    const viewer = this.editor?.isEditable === false;
    return [
      "a",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        // Chromium's middle-click navigation cannot be reliably cancelled at
        // auxclick time. The mark remains the URL source of truth. Viewer hash
        // links retain native navigation; editable links use caret ownership
        // and have no focusable descendant inside the contentEditable root.
        href: viewer && normalizedHref.startsWith("#") ? normalizedHref : null,
        "data-link-href": rawHref,
        role: "link",
        tabindex: viewer ? "0" : null,
      }),
      0,
    ];
  },
}).configure({
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  HTMLAttributes: {
    target: null,
    rel: null,
  },
});

/**
 * The Markdown extension configured with its own private `marked`.
 *
 * `@tiptap/markdown` registers one tokenizer per extension into whatever
 * `marked` it is given and never unregisters them, and its default is the
 * module-level singleton - so every editor built on the bare extension stayed
 * reachable for the life of the window (see `createIsolatedMarked`). Anything
 * that creates an editor or a manager must call this and get a FRESH instance;
 * the shared `extensions` array below is a schema template, not an editor
 * configuration.
 */
export function createArtifactMarkdownExtension(): AnyExtension {
  return Markdown.configure({ marked: createIsolatedMarked() });
}

const extensions: AnyExtension[] = [
  StarterKit.configure({
    undoRedo: false,
    codeBlock: false,
    link: false,
  }),
  // Contributes no schema. Present so the template lists the whole document
  // bundle; editors swap it for `createArtifactMarkdownExtension()`.
  Markdown,
  artifactLinkExtension,
  TaskList,
  TaskItem.configure({ nested: true }),
  ArtifactImageNode,
  Table.configure({ resizable: true }),
  TableRow,
  TableHeader,
  TableCell,
  MermaidNode,
  WireframeNode,
  ArtifactCodeBlock.configure({ lowlight }),
  // A line holding only `<br>` reads as text, as the host stores it.
  BlockBreakAsText,
  // Inline mark anchoring artifact comment threads. It belongs in the shared
  // document schema so editor and export serialization cannot drift.
  ThreadAnchor,
];

const schema = getSchema(extensions);

/**
 * Elements the host writes that this schema has no node for, and that export
 * leaves out of the file rather than failing on.
 *
 * The host turns a raw reference in agent-written Markdown (`spec:…`,
 * `ticket:…`, `file:…` and the like) into an inline `mention` element. Export
 * always produced the file without it: the binding's reader deleted the
 * element it could not build. Leaving it out of the decoded copy keeps that
 * file content and no longer writes to the body. Writing the reference out as
 * text would change the exported file and is not decided here.
 */
const EXPORT_OMITTED_ELEMENTS: ReadonlySet<string> = new Set(["mention"]);
// One long-lived manager for export/import; its private `marked` keeps its
// tokenizer registrations off the module singleton like the editors do.
const markdownManager = new MarkdownManager({
  extensions,
  marked: createIsolatedMarked(),
});

function isJsonContent(value: unknown): value is JSONContent {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  if (typeof value.type !== "string") return false;
  if (!("content" in value) || value.content === undefined) return true;
  return Array.isArray(value.content) && value.content.every(isJsonContent);
}

export const artifactDocumentBundle = {
  extensions,
  schema,
  markdownManager,
  markdown: {
    serialize(fragment: Y.XmlFragment): string {
      let json: unknown;
      try {
        json = readArtifactDocument(fragment, schema, {
          trackNode: undefined,
          omitElements: EXPORT_OMITTED_ELEMENTS,
        }).toJSON();
      } catch (cause: unknown) {
        throw new Error("Artifact document could not be serialized.", {
          cause,
        });
      }
      if (!isJsonContent(json)) {
        throw new Error("Artifact document could not be serialized.");
      }
      return markdownManager.serialize(json);
    },
  },
};
