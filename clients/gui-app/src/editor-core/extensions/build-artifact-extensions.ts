import {
  Extension,
  type AnyExtension,
  type Editor,
  type NodeViewRenderer,
} from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  yCursorPlugin,
  ySyncPluginKey,
  yUndoPluginKey,
} from "@tiptap/y-tiptap";
import { rebindableCollaborationPlugin } from "../artifact-collaboration-rebind";
import {
  canApplyBodyEdit,
  isUnsyncedExitFenceHeld,
} from "@/lib/windows/unsynced-exit-fence";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Placeholder } from "@tiptap/extensions";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { CollabUser } from "../awareness/derive-collab-user";
import {
  caretAwareness,
  refreshCursorText,
} from "../awareness/cursor-text-position";
import { holdEditorPresence } from "../awareness/editor-presence";
import { FencePromotionExtension } from "../nodes/shared/fence-promotion-extension";
import {
  artifactDocumentBundle,
  createArtifactMarkdownExtension,
} from "../artifact-document-bundle";
import { CommentDecorationsExtension } from "./comment-decorations-extension";
import { CommentShortcutExtension } from "./comment-shortcut-extension";
import { MarkdownClipboard } from "./markdown-clipboard-extension";
import { ArtifactFindExtension } from "./artifact-find-extension";
import { MermaidNodeView } from "../nodes/mermaid/mermaid-node-view";
import { WireframeNodeView } from "../nodes/wireframe/wireframe-node-view";
import { ArtifactImageNodeView } from "../nodes/image/artifact-image-node-view";
import { ArtifactCodeBlockNodeView } from "../nodes/code-block/artifact-code-block-node-view";

const artifactNodeViews = new Map<string, () => NodeViewRenderer>([
  [
    "mermaidBlock",
    () =>
      ReactNodeViewRenderer(MermaidNodeView, {
        // The embedded source editor owns events and DOM updates inside the atom.
        stopEvent: () => true,
        ignoreMutation: () => true,
      }),
  ],
  [
    "uiPreviewBlock",
    () =>
      ReactNodeViewRenderer(WireframeNodeView, {
        stopEvent: () => true,
        ignoreMutation: () => true,
      }),
  ],
  ["image", () => ReactNodeViewRenderer(ArtifactImageNodeView)],
  ["codeBlock", () => ReactNodeViewRenderer(ArtifactCodeBlockNodeView)],
]);

const ArtifactCollaboration = Collaboration.extend({
  addCommands() {
    const commands = this.parent?.();
    // Collaborative history mutates Yjs directly, before a PM transaction.
    return {
      ...commands,
      undo: () => (props) =>
        !isUnsyncedExitFenceHeld() && (commands?.undo?.()(props) ?? false),
      redo: () => (props) =>
        !isUnsyncedExitFenceHeld() && (commands?.redo?.()(props) ?? false),
    };
  },
  addProseMirrorPlugins() {
    const plugins = this.parent?.() ?? [];
    return [
      ...plugins.map((plugin) => {
        if (plugin.spec.key === ySyncPluginKey)
          return rebindableCollaborationPlugin(plugin, "sync");
        if (plugin.spec.key === yUndoPluginKey)
          return rebindableCollaborationPlugin(plugin, "undo");
        return plugin;
      }),
      new Plugin({
        filterTransaction: (transaction) =>
          !transaction.docChanged ||
          isChangeOrigin(transaction) ||
          canApplyBodyEdit(),
      }),
    ];
  },
});

/**
 * `@tiptap/extension-collaboration-caret` only reads `provider.awareness` off
 * the object it's given - the full Hocuspocus provider surface is not used
 * here because awareness is owned by the per-epic store and shipped through
 * the host stream. `fragment` is the body the carets stand in.
 */
export interface ArtifactAwarenessProvider {
  awareness: Awareness;
  readonly fragment: Y.XmlFragment;
}

interface EditorPresenceLease {
  release: () => void;
  readonly provider: ArtifactAwarenessProvider;
}

const presenceLeases = new WeakMap<Editor, EditorPresenceLease>();

/** Transfer this editor's presence after its successor binding is installed. */
export function transferArtifactEditorPresence(
  editor: Editor,
  awareness: Awareness,
  user: CollabUser,
): void {
  const lease = presenceLeases.get(editor);
  if (lease === undefined) return;
  const release = holdEditorPresence(awareness, user);
  const releasePrevious = lease.release;
  lease.release = release;
  lease.provider.awareness = awareness;
  releasePrevious();
}

interface CaretStorage {
  users: Array<{ clientId: number; [key: string]: unknown }>;
}

export const artifactCaretAwarenessKey = new PluginKey<Awareness>(
  "artifactCaretAwareness",
);

export function createArtifactCaretAwarenessPlugin(
  awareness: Awareness,
  fragment: Y.XmlFragment,
  user: object,
  storage: CaretStorage,
): Plugin {
  return new Plugin({
    key: artifactCaretAwarenessKey,
    state: {
      init: () => awareness,
      apply: (_transaction, value) => value,
    },
    view: () => {
      const update = () => {
        storage.users = Array.from(
          awareness.getStates(),
          ([clientId, state]) => {
            const value: unknown = state.user;
            return typeof value === "object" && value !== null
              ? { ...value, clientId }
              : { clientId };
          },
        );
      };
      awareness.setLocalStateField("user", user);
      update();
      awareness.on("update", update);
      return {
        update: () => refreshCursorText(awareness, fragment),
        destroy: () => {
          awareness.off("update", update);
          storage.users = [];
        },
      };
    },
  });
}

const ArtifactCollaborationCaret = CollaborationCaret.extend({
  addProseMirrorPlugins() {
    const provider: unknown = this.options.provider;
    const user: unknown = this.options.user;
    if (
      typeof provider !== "object" ||
      provider === null ||
      !("awareness" in provider) ||
      !(provider.awareness instanceof Awareness) ||
      !("fragment" in provider) ||
      !(provider.fragment instanceof Y.XmlFragment) ||
      typeof user !== "object" ||
      user === null
    )
      throw new Error("Invalid artifact collaboration caret configuration");
    const options = this.options;
    const { awareness, fragment } = provider;
    const caret = caretAwareness(awareness, fragment);
    const cursor: unknown = yCursorPlugin(caret, {
      cursorBuilder: (value: Record<string, unknown>) => options.render(value),
      selectionBuilder: (value: Record<string, unknown>) =>
        options.selectionRender(value),
    });
    if (!(cursor instanceof Plugin))
      throw new Error("Invalid collaboration cursor plugin");
    // The cursor first: what it publishes already says where in the text it is.
    return [
      rebindableCollaborationPlugin(cursor, "cursor"),
      rebindableCollaborationPlugin(
        createArtifactCaretAwarenessPlugin(
          awareness,
          fragment,
          user,
          this.storage,
        ),
        "awareness",
      ),
    ];
  },
});

export interface BuildArtifactExtensionsParams {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
  readonly user: CollabUser;
  /**
   * Wired by tiles whose artifact type supports comments (spec / ticket /
   * story / review). `null` for unsupported tiles (chat) - the shortcut
   * extension still mounts but no-ops on the keystroke.
   */
  readonly onCommentShortcut: ((editor: Editor) => boolean) | null;
  /**
   * Empty-document hint rendered by the `Placeholder` extension. Shown only
   * while the doc is empty AND the editor is editable (Tiptap default), so
   * viewers and streamed agent docs never see it. The visual comes from the
   * `.tc-editor-prose .is-editor-empty::before` rule in `styles/editor.css`.
   */
  readonly placeholderText: string | (() => string);
  /**
   * Hint rendered inside an empty leading level-1 heading - the Notion-style
   * "title line" a hand-created artifact opens on (see
   * `seedArtifactTitleHeading`). Distinct from `placeholderText` (the body
   * hint) so the title line prompts for a title, not a description.
   */
  readonly titlePlaceholderText: string | (() => string);
}

/**
 * Placeholder text for a given empty node: the title hint for the doc's
 * leading level-1 heading (the "title line"), else the body hint. Exported for
 * unit tests; the live wiring passes this to `Placeholder`'s function form.
 */
export function resolveArtifactPlaceholderText(params: {
  readonly nodeTypeName: string;
  readonly headingLevel: number | null;
  readonly pos: number;
  readonly titlePlaceholderText: string;
  readonly placeholderText: string;
}): string {
  const isLeadingTitleHeading =
    params.pos === 0 &&
    params.nodeTypeName === "heading" &&
    params.headingLevel === 1;
  return isLeadingTitleHeading
    ? params.titlePlaceholderText
    : params.placeholderText;
}

/**
 * Opinionated Tiptap extension bundle for Traycer artifact editors
 * (specs, ticket reviews, stories). Opinionated means: collaboration is
 * required - there is no non-collab variant; the Yjs undo manager replaces
 * Tiptap's history; markdown is the canonical serialization; and the node
 * vocabulary is fixed (headings, lists, task lists, tables, code blocks
 * with syntax highlighting, horizontal rules, blockquotes, inline code).
 *
 * Consumers pass in the doc + fragment + awareness + user; the returned
 * array can be handed straight to `useEditor({ extensions })`.
 */
export function buildArtifactExtensions(
  params: BuildArtifactExtensionsParams,
): AnyExtension[] {
  const {
    doc,
    fragment,
    awareness,
    user,
    onCommentShortcut,
    placeholderText,
    titlePlaceholderText,
  } = params;
  const provider: ArtifactAwarenessProvider = { awareness, fragment };
  // The caret publishes `user` but never withdraws it; this editor's share of
  // the body's presence ends when it is destroyed.
  const EditorPresence = Extension.create({
    name: "editorPresence",
    onBeforeCreate() {
      presenceLeases.set(this.editor, {
        release: holdEditorPresence(awareness, user),
        provider,
      });
    },
    onDestroy() {
      try {
        presenceLeases.get(this.editor)?.release();
      } catch {
        // Presence observers must not prevent the editor view from closing.
      }
      presenceLeases.delete(this.editor);
    },
  });

  const editorOnlyExtensions: AnyExtension[] = [
    // Cmd+C / Cmd+X -> Markdown (via the `Markdown` manager above) instead of
    // ProseMirror's default textContent, which drops `#` / `-` / `1.` / fences
    // and double-spaces every block. Registered right after `Markdown` so the
    // manager its serializer reads is already in storage.
    MarkdownClipboard,
    ArtifactCollaboration.configure({ document: doc, fragment }),
    ArtifactCollaborationCaret.configure({
      provider,
      user: { name: user.name, color: user.color },
    }),
    EditorPresence,
    // Promotion plugin watches for `codeBlock(language=mermaid|wireframe)`
    // (from live typing, paste, or streamed content) and swaps each into
    // the corresponding rich atom after a ~400ms idle window.
    FencePromotionExtension,
    // Inline-decoration plugin painting active / hover / resolved / draft
    // visual state over `threadAnchor` ranges. Driven by the React layer via
    // `applyCommentDecorationSnapshot(editor, ...)` so the persisted doc
    // never carries UI-only attrs.
    CommentDecorationsExtension,
    // Tile-local find paints search matches and tracks the active match in
    // ProseMirror document positions rather than mounted DOM text.
    ArtifactFindExtension,
    // Global Cmd+Opt+M shortcut to start a comment draft from the current
    // selection. Mounted on every artifact editor; tiles that don't support
    // comments pass `onCommentShortcut: null` so the keystroke is a no-op.
    CommentShortcutExtension.configure({ onTrigger: onCommentShortcut }),
    Placeholder.configure({
      placeholder: ({ node, pos }) =>
        resolveArtifactPlaceholderText({
          nodeTypeName: node.type.name,
          headingLevel:
            typeof node.attrs.level === "number" ? node.attrs.level : null,
          pos,
          titlePlaceholderText:
            typeof titlePlaceholderText === "function"
              ? titlePlaceholderText()
              : titlePlaceholderText,
          placeholderText:
            typeof placeholderText === "function"
              ? placeholderText()
              : placeholderText,
        }),
    }),
  ];

  // The template's bare `Markdown` is replaced by one configured with a
  // private `marked`: this function runs once per editor, so each editor's
  // tokenizer registrations live and die with it instead of accumulating on
  // the module singleton (see `createArtifactMarkdownExtension`).
  return artifactDocumentBundle.extensions.flatMap((extension) => {
    if (extension.name === "markdown") {
      return [createArtifactMarkdownExtension(), ...editorOnlyExtensions];
    }
    // Body replay uses the same document schema without loading the
    // interactive node views or their application dependencies.
    const addNodeView = artifactNodeViews.get(extension.name);
    return [
      addNodeView === undefined ? extension : extension.extend({ addNodeView }),
    ];
  });
}

/**
 * Class applied to the ProseMirror content root via `editorProps.attributes`.
 * The `tc-editor-prose` suffix scopes the workspace-specific tweaks
 * (task-list bullet reset, table borders, code-block chrome) shipped from
 * `styles/editor.css`.
 */
export const ARTIFACT_EDITOR_CONTENT_CLASS =
  "prose prose-sm sm:prose-base dark:prose-invert md-prose max-w-none focus:outline-none tc-editor-prose";
