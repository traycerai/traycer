import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * A cursor's place in a document's structure rather than in one Yjs doc: the
 * child indexes down to the block, and the offset inside it. Carries no text.
 */
interface TextPosition {
  readonly path: readonly number[];
  readonly offset: number;
}

interface CursorEnds<Position> {
  readonly anchor: Position;
  readonly head: Position;
}

/** Beside the `cursor` field, which holds positions of the sender's own doc. */
const CURSOR_TEXT_FIELD = "cursorText";

/**
 * The body's presence as the caret plugin uses it. Each computer builds its
 * own Yjs doc of a document, so another computer's cursor names items this
 * doc does not have. What is published therefore also says where the cursor
 * is in the text, and what is read is given in this doc's own positions.
 *
 * Read again at every redraw: a cursor that arrives before the text it stands
 * in moves to its place once that text arrives.
 */
export function caretAwareness(
  awareness: Awareness,
  fragment: Y.XmlFragment,
): Awareness {
  return new Proxy(awareness, {
    get(target, key, receiver: Awareness) {
      if (key === "getStates") return () => drawableStates(target, fragment);
      // Field writes call this.setLocalState. Keep both cursor representations
      // in the same awareness update, including when the editor releases it.
      if (key === "setLocalStateField")
        return target.setLocalStateField.bind(receiver);
      if (key === "setLocalState") {
        return (state: Record<string, unknown> | null): void => {
          if (state === null) return target.setLocalState(null);
          target.setLocalState({
            ...state,
            [CURSOR_TEXT_FIELD]: cursorText(state.cursor, fragment),
          });
        };
      }
      const member: unknown = Reflect.get(target, key, target);
      if (typeof member !== "function") return member;
      const bound: unknown = member.bind(target);
      return bound;
    },
  });
}

/**
 * Publishes the cursor's place again when an edit elsewhere in the document
 * moved it, which leaves the position in the sender's own doc unchanged.
 */
export function refreshCursorText(
  awareness: Awareness,
  fragment: Y.XmlFragment,
): void {
  const state = awareness.getLocalState();
  if (state === null || !isRecord(state.cursor)) return;
  const next = cursorText(state.cursor, fragment);
  const last = readEnds(state[CURSOR_TEXT_FIELD]);
  if (next === null && last === null) return;
  if (
    next !== null &&
    last !== null &&
    samePosition(next.anchor, last.anchor) &&
    samePosition(next.head, last.head)
  )
    return;
  awareness.setLocalStateField(CURSOR_TEXT_FIELD, next);
}

function drawableStates(
  awareness: Awareness,
  fragment: Y.XmlFragment,
): Awareness["states"] {
  const states: Awareness["states"] = new Map();
  for (const [clientId, state] of awareness.getStates()) {
    const text = readEnds(state[CURSOR_TEXT_FIELD]);
    // Windows on one computer share a doc, whose own positions are exact.
    const resolves =
      text === null ||
      clientId === awareness.clientID ||
      cursorText(state.cursor, fragment) !== null;
    states.set(
      clientId,
      resolves ? state : { ...state, cursor: ownCursor(text, fragment) },
    );
  }
  return states;
}

/** Where a published cursor is in the text; `null` when this doc lacks it. */
function cursorText(
  cursor: unknown,
  fragment: Y.XmlFragment,
): CursorEnds<TextPosition> | null {
  if (!isRecord(cursor)) return null;
  const anchor = textPosition(cursor.anchor, fragment);
  const head = textPosition(cursor.head, fragment);
  return anchor === null || head === null ? null : { anchor, head };
}

function ownCursor(
  text: CursorEnds<TextPosition>,
  fragment: Y.XmlFragment,
): CursorEnds<Y.RelativePosition> | null {
  const anchor = ownPosition(text.anchor, fragment);
  const head = ownPosition(text.head, fragment);
  return anchor === null || head === null ? null : { anchor, head };
}

function textPosition(
  position: unknown,
  fragment: Y.XmlFragment,
): TextPosition | null {
  if (!isRecord(position) || fragment.doc === null) return null;
  const absolute = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(position),
    fragment.doc,
  );
  if (absolute === null) return null;
  const { type, index } = absolute;
  const holder: unknown = type instanceof Y.XmlText ? type.parent : type;
  if (!(holder instanceof Y.XmlFragment)) return null;
  const children = holder.toArray();
  let offset = 0;
  if (type instanceof Y.XmlText) {
    for (const child of children) {
      if (child === type) break;
      offset += lengthOf(child);
    }
    offset += index;
  } else {
    for (const child of children.slice(0, index)) offset += lengthOf(child);
  }
  const path = pathTo(holder, fragment);
  return path === null ? null : { path, offset };
}

function pathTo(
  holder: Y.XmlFragment,
  fragment: Y.XmlFragment,
): number[] | null {
  const path: number[] = [];
  let block = holder;
  while (block !== fragment) {
    const parent: unknown = block.parent;
    if (!(block instanceof Y.XmlElement) || !(parent instanceof Y.XmlFragment))
      return null;
    const index = parent.toArray().indexOf(block);
    // A deleted block stands nowhere in the text.
    if (index < 0) return null;
    path.unshift(index);
    block = parent;
  }
  return path;
}

/** The place in this doc. Past the block's end is its end; no block, no place. */
function ownPosition(
  { path, offset }: TextPosition,
  fragment: Y.XmlFragment,
): Y.RelativePosition | null {
  let block = fragment;
  for (const index of path) {
    const child: unknown = block.toArray()[index];
    if (!(child instanceof Y.XmlElement)) return null;
    block = child;
  }
  let target: Y.XmlFragment | Y.XmlText = block;
  let index = 0;
  let left = offset;
  for (const [at, child] of block.toArray().entries()) {
    const length = lengthOf(child);
    if (child instanceof Y.XmlText) {
      target = child;
      index = Math.min(left, length);
      if (left <= length) break;
    } else {
      target = block;
      index = left === 0 ? at : at + 1;
      if (left === 0) break;
    }
    left -= length;
  }
  return Y.createRelativePositionFromTypeIndex(target, index, -1);
}

/** What a child takes up in its block's offsets: an element counts as one. */
function lengthOf(child: unknown): number {
  return child instanceof Y.XmlText ? child.length : 1;
}

/** Another computer wrote it, so nothing about its shape is taken for granted. */
function readEnds(value: unknown): CursorEnds<TextPosition> | null {
  if (!isRecord(value)) return null;
  const anchor = readPosition(value.anchor);
  const head = readPosition(value.head);
  return anchor === null || head === null ? null : { anchor, head };
}

function readPosition(value: unknown): TextPosition | null {
  if (!isRecord(value)) return null;
  const { path, offset } = value;
  return Array.isArray(path) && path.every(isIndex) && isIndex(offset)
    ? { path, offset }
    : null;
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function samePosition(left: TextPosition, right: TextPosition): boolean {
  return (
    left.offset === right.offset &&
    left.path.length === right.path.length &&
    left.path.every((index, depth) => index === right.path[depth])
  );
}
