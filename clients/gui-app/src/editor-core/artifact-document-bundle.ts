import {
  getSchema,
  mergeAttributes,
  type AnyExtension,
  type JSONContent,
  type MarkdownRendererHelpers,
} from "@tiptap/core";
import {
  type Attrs,
  DOMParser,
  DOMSerializer,
  type Schema,
} from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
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
import { ArtifactReferenceNode } from "./nodes/reference/artifact-reference-node";

const lowlight = createLowlight(common);

function artifactLinkViews(schema: Schema): Plugin {
  const links = new WeakMap<HTMLElement, Attrs>();
  const render = DOMSerializer.fromSchema(schema).marks.link;
  return new Plugin({
    props: {
      markViews: {
        link(mark, view, inline) {
          const anchor = DOMSerializer.renderSpec(
            view.dom.ownerDocument,
            render(mark, inline),
          );
          links.set(anchor.dom, mark.attrs);
          return {
            ...anchor,
            destroy() {
              links.delete(anchor.dom);
            },
            // The popover changes navigation and focus as editing becomes
            // available. Text and selection changes must still reach the view.
            ignoreMutation: (mutation) =>
              mutation.type === "attributes" &&
              mutation.target === anchor.dom &&
              (mutation.attributeName === "tabindex" ||
                mutation.attributeName === "href"),
          };
        },
      },
      // A DOM edit spanning several marks can force a full reparse. Restore
      // our own anchors before Tiptap infers attributes from HTML (editable
      // links have no href). Pasted anchors follow the usual schema rules.
      domParser: new DOMParser(schema, [
        {
          tag: "a",
          mark: "link",
          getAttrs: (element) => links.get(element) ?? false,
        },
        ...DOMParser.fromSchema(schema).rules,
      ]),
    },
  });
}

export const artifactLinkExtension = Link.extend({
  addProseMirrorPlugins() {
    const plugins = this.parent?.() ?? [];
    for (const plugin of plugins) {
      const paste = plugin.props.handlePaste?.bind(plugin);
      if (!paste) continue;
      // Link-on-paste sees only the text and would swallow a picture next to a URL.
      plugin.props.handlePaste = (view, event, slice) => {
        const found = { image: false };
        slice.content.descendants((node) => {
          if (node.type.name === "image") found.image = true;
          return !found.image;
        });
        return !found.image && paste(view, event, slice);
      };
    }
    return [...plugins, artifactLinkViews(this.editor.schema)];
  },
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

/**
 * Reads and writes `++` as text. Tiptap takes the words between two `++` for
 * an underline and drops the signs, so "C++17 and C++20" was exported to PDF
 * as "C17 and C20". A page's Markdown has no form for an underline, on the
 * host either, so underlined words are written as plain words.
 */
const pageKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) =>
      extension.name === "underline"
        ? extension.extend({
            markdownTokenizer: {
              name: "underline",
              level: "inline",
              start: () => -1,
              tokenize: () => undefined,
            },
            renderMarkdown: (
              node: JSONContent,
              helpers: MarkdownRendererHelpers,
            ) => helpers.renderChildren(node),
          })
        : extension,
    );
  },
});

const extensions: AnyExtension[] = [
  pageKit.configure({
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
  // Last, so it is the last member of the inline group and changes no
  // default the schema picks for another node.
  ArtifactReferenceNode,
];

const schema = getSchema(extensions);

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

function snapshot(fragment: Y.XmlFragment): JSONContent {
  let json: unknown;
  try {
    json = readArtifactDocument(fragment, schema, {
      trackNode: undefined,
      // The schema has a node for every element the host writes, the
      // reference included, so export writes each one out.
      omitElements: new Set(),
    }).toJSON();
  } catch (cause: unknown) {
    throw new Error("Artifact document could not be serialized.", {
      cause,
    });
  }
  if (!isJsonContent(json)) {
    throw new Error("Artifact document could not be serialized.");
  }
  return json;
}

export const artifactDocumentBundle = {
  extensions,
  schema,
  markdownManager,
  snapshot,
  isJsonContent,
  markdown: {
    serialize(fragment: Y.XmlFragment): string {
      return markdownManager.serialize(snapshot(fragment));
    },
  },
};
