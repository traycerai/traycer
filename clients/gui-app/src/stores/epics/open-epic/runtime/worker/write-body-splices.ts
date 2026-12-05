import type { Schema } from "@tiptap/pm/model";
import { readArtifactMark } from "@/editor-core/read-artifact-document";
import * as Y from "yjs";
import { canonicalJsonStringify } from "@traycer/protocol/persistence/chat-sync/json";
import {
  bodyChildIdentity,
  type BodyBlockTarget,
  type ChildPlacement,
} from "@/lib/editor/place-uncovered-body-changes";
import { isRecord } from "@/lib/editor/prosemirror-json";

type TextOperation =
  | { delete: number }
  | { retain: number }
  | { insert: string };

/** Map shared source character-item spans onto the equal seed text. A cut can
 * contain disjoint edits to one leaf; the characters between them stay live. */
function textChanges(
  base: readonly Y.XmlText[],
  local: readonly Y.XmlText[],
): TextOperation[] {
  const doc = base[0].doc;
  if (doc === null) throw new Error("Expected integrated body text");
  const store = doc.store;
  const offsets = new Map<Y.Item, number>();
  let length = 0;
  for (const item of base.flatMap((leaf) => Y.getTypeChildren(leaf))) {
    if (item.deleted || !item.countable) continue;
    offsets.set(item, length);
    length += item.length;
  }
  const ops: TextOperation[] = [];
  let cursor = 0;
  for (const item of local.flatMap((leaf) => Y.getTypeChildren(leaf))) {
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
  let offset = 0;
  return delta.map((op: unknown) => {
    if (!isRecord(op) || typeof op.insert !== "string")
      throw new Error("Unreadable text run");
    const start = offset;
    offset += op.insert.length;
    return {
      text,
      start,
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

function applyTextChanges(
  seed: readonly Y.XmlText[],
  changes: readonly TextOperation[],
): void {
  let leaf = 0;
  let offset = 0;
  for (const change of changes) {
    if ("insert" in change) {
      seed[leaf].insert(offset, change.insert);
      offset += change.insert.length;
      continue;
    }
    let remaining = "delete" in change ? change.delete : change.retain;
    while (remaining > 0) {
      const target = seed[leaf];
      const count = Math.min(remaining, target.length - offset);
      if (count === 0) {
        if (++leaf === seed.length)
          throw new Error("Text change exceeds the seed");
        offset = 0;
        continue;
      }
      if ("delete" in change) target.delete(offset, count);
      else offset += count;
      remaining -= count;
    }
  }
}

function writeText(
  schema: Schema,
  base: readonly Y.XmlText[],
  local: readonly Y.XmlText[],
  seed: readonly Y.XmlText[],
): void {
  applyTextChanges(seed, textChanges(base, local));
  const original = seed.flatMap((leaf) => textRuns(schema, leaf));
  const desired = local.flatMap((leaf) => textRuns(schema, leaf));
  let i = 0;
  let j = 0;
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
    if (Object.keys(changes).length > 0)
      left.text.format(left.start, count, changes);
    left.start += count;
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

function recordClone(
  source: Y.XmlElement | Y.XmlText,
  clone: Y.XmlElement | Y.XmlText,
  translated: Map<string, BodyBlockTarget> | undefined,
): void {
  if (
    translated === undefined ||
    !(source instanceof Y.XmlElement) ||
    !(clone instanceof Y.XmlElement)
  )
    return;
  translated.set(bodyChildIdentity(source), {
    id: bodyChildIdentity(clone),
    kind: "write",
  });
  for (const [i, child] of source.toArray().entries()) {
    const inserted = clone.get(i);
    if (child instanceof Y.XmlElement && inserted instanceof Y.XmlElement)
      recordClone(child, inserted, translated);
  }
}

function recordPeerMatch(
  part: Extract<ChildPlacement, { kind: "keep" }>,
  translated: Map<string, BodyBlockTarget> | undefined,
): void {
  if (
    part.coalesced instanceof Y.XmlElement &&
    part.seed instanceof Y.XmlElement
  )
    translated?.set(bodyChildIdentity(part.coalesced), {
      id: bodyChildIdentity(part.seed),
      kind: "peer-match",
    });
}

/** The planner emits survivors in seed order; a Yjs move is a deletion
 * followed by insertion of a fresh type. No writer-side alignment is needed. */
export function writeBodyChildren(
  schema: Schema,
  parent: Y.XmlFragment,
  plan: readonly ChildPlacement[],
  translated: Map<string, BodyBlockTarget> | undefined,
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
      case "insert": {
        const clone = part.local.clone();
        parent.insert(index, [clone]);
        recordClone(part.local, clone, translated);
        break;
      }
      case "element":
        writeAttributes(part.base, part.local, part.seed);
        writeBodyChildren(schema, part.seed, part.children, translated);
        translated?.set(bodyChildIdentity(part.local), {
          id: bodyChildIdentity(part.seed),
          kind: "write",
        });
        break;
      case "text":
        writeText(schema, [part.base], [part.local], [part.seed]);
        break;
      case "text-run":
        writeText(schema, part.base, part.local, part.leaves);
        break;
      case "keep":
        recordPeerMatch(part, translated);
        break;
    }
  }
}
