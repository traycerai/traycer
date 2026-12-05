import type { Schema } from "@tiptap/pm/model";
import { readArtifactMark } from "@/editor-core/read-artifact-document";
import * as Y from "yjs";
import { canonicalJsonStringify } from "@traycer/protocol/persistence/chat-sync/json";
import type { ChildPlacement } from "@/lib/editor/place-uncovered-body-changes";
import { isRecord } from "@/lib/editor/prosemirror-json";

type TextOperation =
  | { delete: number }
  | { retain: number }
  | { insert: string };

/** Map shared source character-item spans onto the equal seed text. A cut can
 * contain disjoint edits to one leaf; the characters between them stay live. */
function textChanges(base: Y.XmlText, local: Y.XmlText): TextOperation[] {
  if (base.doc === null) throw new Error("Expected integrated body text");
  const store = base.doc.store;
  const offsets = new Map<Y.Item, number>();
  let length = 0;
  for (const item of Y.getTypeChildren(base)) {
    if (item.deleted || !item.countable) continue;
    offsets.set(item, length);
    length += item.length;
  }
  const ops: TextOperation[] = [];
  let cursor = 0;
  for (const item of Y.getTypeChildren(local)) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
    let start = 0;
    while (start < item.length) {
      const clock = item.id.clock + start;
      const old =
        clock < Y.getState(store, item.id.client)
          ? Y.getItem(store, Y.createID(item.id.client, clock))
          : undefined;
      const count =
        old === undefined
          ? item.length - start
          : Math.min(item.length - start, old.id.clock + old.length - clock);
      const offset = old === undefined ? undefined : offsets.get(old);
      if (old === undefined || offset === undefined) {
        ops.push({ insert: item.content.str.slice(start, start + count) });
      } else {
        const at = offset + clock - old.id.clock;
        if (at > cursor) ops.push({ delete: at - cursor });
        ops.push({ retain: count });
        cursor = at + count;
      }
      start += count;
    }
  }
  if (cursor < length) ops.push({ delete: length - cursor });
  return ops;
}

function textRuns(schema: Schema, text: Y.XmlText) {
  const delta: unknown = text.toDelta();
  if (!Array.isArray(delta)) throw new Error("Unreadable text delta");
  return delta.map((op: unknown) => {
    if (!isRecord(op) || typeof op.insert !== "string")
      throw new Error("Unreadable text run");
    return {
      length: op.insert.length,
      marks: Object.entries(isRecord(op.attributes) ? op.attributes : {}).map(
        ([name, value]) => ({
          name,
          value,
          mark: readArtifactMark(schema, name, value),
        }),
      ),
    };
  });
}

function writeText(
  schema: Schema,
  base: Y.XmlText,
  local: Y.XmlText,
  seed: Y.XmlText,
): void {
  seed.applyDelta(textChanges(base, local));
  const original = textRuns(schema, seed);
  const desired = textRuns(schema, local);
  let i = 0;
  let j = 0;
  let position = 0;
  while (i < original.length && j < desired.length) {
    const left = original[i];
    const right = desired[j];
    const count = Math.min(left.length, right.length);
    const changes: Record<string, unknown> = {};
    for (const old of left.marks)
      if (!right.marks.some((next) => old.mark.eq(next.mark)))
        changes[old.name] = null;
    for (const next of right.marks)
      if (!left.marks.some((old) => old.mark.eq(next.mark)))
        changes[next.name] = next.value;
    if (Object.keys(changes).length > 0) seed.format(position, count, changes);
    position += count;
    left.length -= count;
    right.length -= count;
    if (left.length === 0) i++;
    if (right.length === 0) j++;
  }
}

function writeAttributes(
  base: Y.XmlElement,
  local: Y.XmlElement,
  seed: Y.XmlElement,
): void {
  const before = base.getAttributes();
  const after = local.getAttributes();
  for (const key of Object.keys(before))
    if (local.getAttribute(key) === undefined) seed.removeAttribute(key);
  for (const [key, value] of Object.entries(after)) {
    if (value === undefined) continue;
    const previous = base.getAttribute(key);
    if (
      previous === undefined ||
      (previous !== value &&
        canonicalJsonStringify(previous) !== canonicalJsonStringify(value))
    )
      seed.setAttribute(key, value);
  }
}

/** The planner emits survivors in seed order; a Yjs move is a deletion
 * followed by insertion of a fresh type. No writer-side alignment is needed. */
export function writeBodyChildren(
  schema: Schema,
  parent: Y.XmlFragment,
  plan: readonly ChildPlacement[],
): void {
  const retained = new Set(
    plan.flatMap((part) => (part.kind === "insert" ? [] : [part.seed])),
  );
  const old = parent.toArray();
  for (let index = old.length - 1; index >= 0; index--) {
    const child = old[index];
    if (
      !(child instanceof Y.XmlText || child instanceof Y.XmlElement) ||
      !retained.has(child)
    )
      parent.delete(index, 1);
  }
  for (const [index, part] of plan.entries()) {
    switch (part.kind) {
      case "insert":
        parent.insert(index, [part.local.clone()]);
        break;
      case "element":
        writeAttributes(part.base, part.local, part.seed);
        writeBodyChildren(schema, part.seed, part.children);
        break;
      case "text":
        writeText(schema, part.base, part.local, part.seed);
        break;
      case "keep":
        break;
    }
  }
}
