import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const richNodeTypes = new Set([
  "codeBlock",
  "mermaidBlock",
  "uiPreviewBlock",
  "image",
]);
const key = new PluginKey<DecorationSet>("retain-rich-node-view");

/** Decorations carry no DOM attributes; their identity guides view reconciliation. */
export const RetainRichNodeView = Extension.create({
  name: "retainRichNodeView",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr) =>
            (tr.getMeta(key) as DecorationSet | undefined) ??
            DecorationSet.empty,
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

interface Block {
  readonly node: ProseMirrorNode;
  readonly pos: number;
  readonly index: number;
}

function blocks(doc: ProseMirrorNode): Block[] {
  const result: Block[] = [];
  doc.forEach((node, pos, index) => {
    result.push({ node, pos, index });
  });
  return result;
}

function counterpart(source: Block, next: Block[]): Block | undefined {
  const sameType = next.filter((item) => item.node.type === source.node.type);
  const equal = sameType.filter((item) => item.node.eq(source.node));
  if (equal.length === 1) return equal[0];
  if (sameType.length === 1) return sameType[0];
  return undefined;
}

/** Keep an unambiguous rich view from being skipped when siblings move. */
export function retainMovedRichNode(
  editor: Editor,
  state: EditorState,
): EditorState {
  if (key.getState(state) === undefined) return state;
  const previous = blocks(editor.state.doc);
  const next = blocks(state.doc);
  const rich = previous.filter((item) =>
    richNodeTypes.has(item.node.type.name),
  );
  const moved = rich.flatMap((source) => {
    const target = counterpart(source, next);
    return target === undefined || target.index === source.index
      ? []
      : [{ source, target }];
  });
  const selected = moved.length === 1 ? moved[0] : undefined;
  if (selected === undefined) return state;
  const { target } = selected;
  const token = {};
  const decorations = next
    .filter((item) => item !== target)
    .map((item) =>
      Decoration.node(
        item.pos,
        item.pos + item.node.nodeSize,
        {},
        { handoff: token },
      ),
    );
  return state.apply(
    state.tr.setMeta(key, DecorationSet.create(state.doc, decorations)),
  );
}
