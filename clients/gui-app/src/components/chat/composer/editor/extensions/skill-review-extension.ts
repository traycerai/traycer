import { Node as TiptapNode } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import {
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  Selection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";

import {
  SKILL_REVIEW_NODE_TYPE,
  skillReviewNode,
  type SkillReview,
} from "@/lib/composer/skill-review";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    skillReview: {
      /** Puts `review` in the place of the attached one, or takes it off the message. */
      changeSkillReview: (review: SkillReview | null) => ReturnType;
    };
  }
}

const TAKEN_OFF_META = "skillReviewTakenOff";

/** The attached skills and where they stand in `doc`; null for none. */
export function skillReviewIn(
  doc: ProseMirrorNode,
): { readonly node: ProseMirrorNode; readonly pos: number } | null {
  let found: { node: ProseMirrorNode; pos: number } | null = null;
  doc.forEach((node, pos) => {
    if (node.type.name === SKILL_REVIEW_NODE_TYPE) found = { node, pos };
  });
  return found;
}

/**
 * Skills attached to a message for an agent to review. The box draws them as a
 * card over its text (`SkillReviewCard`), so the node itself shows nothing.
 */
export const SkillReviewNode = TiptapNode.create({
  name: SKILL_REVIEW_NODE_TYPE,
  group: "block",
  content: "paragraph",
  atom: true,
  isolating: true,
  selectable: false,
  draggable: false,

  addAttributes() {
    return {
      environmentId: { default: "", rendered: false },
      environmentName: { default: "", rendered: false },
      skills: { default: [], rendered: false },
    };
  },

  // Without the content's place, so the names are not on the page. Nothing
  // parses it back: a paste brings no attachment.
  renderHTML() {
    return ["div", { "data-composer-skill-review": "", hidden: "" }];
  },

  addCommands() {
    return {
      changeSkillReview:
        (review) =>
        ({ tr, state, dispatch }) => {
          const held = skillReviewIn(tr.doc);
          if (held === null) return false;
          if (dispatch === undefined) return true;
          const end = held.pos + held.node.nodeSize;
          if (review === null)
            tr.delete(held.pos, end).setMeta(TAKEN_OFF_META, true);
          else
            tr.replaceWith(
              held.pos,
              end,
              state.schema.nodeFromJSON(skillReviewNode(review)),
            );
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      // Out of a code block that ends the text. The caret can't stand on what
      // follows, so it needs a line of its own there.
      ArrowDown: ({ editor }) => {
        const { doc, selection } = editor.state;
        const { $from, empty } = selection;
        return (
          empty &&
          $from.parent.type.spec.code === true &&
          $from.parentOffset === $from.parent.content.size &&
          doc.nodeAt($from.after())?.type === this.type &&
          editor.commands.exitCode()
        );
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("composerSkillReview"),
        props: {
          transformCopied: (slice) =>
            new Slice(
              withoutSkillReview(slice.content),
              slice.openStart,
              slice.openEnd,
            ),
        },
        appendTransaction: (transactions, before, after) => {
          if (transactions.some(takesItOnPurpose)) return null;
          const held = skillReviewIn(before.doc);
          return held === null ? null : keepLast(held.node, after);
        },
      }),
    ];
  },
});

/**
 * Keeps the attachment last, under at least one line, whatever the person does
 * to the text. They can't see it there: Select all and typing would take it
 * along, and what is added at the document's end would go below it.
 */
function keepLast(
  held: ProseMirrorNode,
  { doc, schema, tr }: EditorState,
): Transaction | null {
  const placed = skillReviewIn(doc);
  if (placed === null) {
    // A list or a quote made of the whole text takes it in.
    doc.descendants((node, pos) => {
      if (node.type.name !== SKILL_REVIEW_NODE_TYPE) return true;
      tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
      return false;
    });
    return tr.insert(tr.doc.content.size, held);
  }
  if (doc.childCount === 1) {
    tr.insert(0, schema.nodes.paragraph.create());
    return tr.setSelection(Selection.atStart(tr.doc));
  }
  if (doc.lastChild === placed.node) return null;
  tr.delete(placed.pos, placed.pos + placed.node.nodeSize);
  return tr.insert(tr.doc.content.size, placed.node);
}

/** Its own ×, another document set in the box (Tiptap marks each), or an undo of either. */
function takesItOnPurpose(transaction: Transaction): boolean {
  return (
    transaction.getMeta(TAKEN_OFF_META) === true ||
    transaction.getMeta("preventUpdate") !== undefined ||
    isHistoryTransaction(transaction)
  );
}

function withoutSkillReview(content: Fragment): Fragment {
  const kept: ProseMirrorNode[] = [];
  content.forEach((node) => {
    if (node.type.name !== SKILL_REVIEW_NODE_TYPE) kept.push(node);
  });
  return Fragment.from(kept);
}
