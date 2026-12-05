import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import * as Y from "yjs";

/** Evidence recorded by the held-window rule for a carry's source. */
export type ProvedBodyPlacement = "by-block" | "by-word";

type BodyChild = Y.XmlElement | Y.XmlText;

export interface ReplayBody {
  readonly doc: ProseMirrorNode;
  readonly fragment: Y.XmlFragment;
  readonly values: ReadonlyMap<BodyChild, ProseMirrorNode | Fragment>;
}

export type ChildPlacement =
  | { readonly kind: "keep"; readonly seed: BodyChild }
  | { readonly kind: "insert"; readonly local: BodyChild }
  | {
      readonly kind: "text";
      readonly base: Y.XmlText;
      readonly local: Y.XmlText;
      readonly seed: Y.XmlText;
    }
  | {
      readonly kind: "element";
      readonly base: Y.XmlElement;
      readonly local: Y.XmlElement;
      readonly seed: Y.XmlElement;
      readonly children: readonly ChildPlacement[];
    };

interface Values {
  readonly base: ReplayBody;
  readonly local: ReplayBody;
  readonly seed: ReplayBody;
  readonly keys: Map<BodyChild, string>;
}

function children(parent: Y.XmlFragment): BodyChild[] {
  return parent.toArray().map((child) => {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText)
      return child;
    throw new Error("Unreadable body child");
  });
}

function identity(child: BodyChild): string {
  const id = Y.createRelativePositionFromTypeIndex(child, 0, -1).type;
  if (id === null) throw new Error("Missing body element identity");
  return `${String(id.client)}:${String(id.clock)}`;
}

function sameValue(
  before: ReplayBody,
  a: BodyChild,
  after: ReplayBody,
  b: BodyChild,
): boolean {
  const left = before.values.get(a);
  const right = after.values.get(b);
  if (left === undefined || right === undefined)
    throw new Error("Unreadable body value");
  if (left instanceof Fragment)
    return right instanceof Fragment && left.eq(right);
  return !(right instanceof Fragment) && left.eq(right);
}

function valueKey(values: Values, body: ReplayBody, child: BodyChild): string {
  const cached = values.keys.get(child);
  if (cached !== undefined) return cached;
  const json: unknown = body.values.get(child)?.toJSON();
  if (!isJsonValue(json)) throw new Error("Unreadable body value");
  const key = canonicalJsonStringify(json);
  values.keys.set(child, key);
  return key;
}

function uniqueIndices(keys: readonly string[]): Map<string, number> {
  const indices = new Map<string, number>();
  keys.forEach((key, index) => indices.set(key, indices.has(key) ? -1 : index));
  return indices;
}

/** An identical sibling sequence establishes positional counterparts, including
 * duplicates. In a diverged sequence only an exact, unique child can be claimed. */
function seedSlots(
  values: Values,
  before: BodyChild[],
  seeded: BodyChild[],
): Map<number, number> {
  if (
    before.length === seeded.length &&
    before.every((child, index) =>
      sameValue(values.base, child, values.seed, seeded[index]),
    )
  )
    return new Map(before.map((_, index) => [index, index]));
  const keys = before.map((child) => valueKey(values, values.base, child));
  const seedKeys = seeded.map((child) => valueKey(values, values.seed, child));
  return uniqueSlots(keys, seedKeys);
}

function uniqueSlots(
  keys: readonly string[],
  seedKeys: readonly string[],
): Map<number, number> {
  const targets = uniqueIndices(seedKeys);
  const matches = new Map<number, number>();
  for (const [key, index] of uniqueIndices(keys)) {
    const target = targets.get(key);
    if (index >= 0 && target !== undefined && target >= 0)
      matches.set(index, target);
  }
  return matches;
}

/** In a diverged copy each basis block needs one exact counterpart, in authored order. */
export function containsUniqueBodyBasis(
  basis: ProseMirrorNode,
  seed: ProseMirrorNode,
): boolean {
  const keys = (body: ProseMirrorNode) =>
    body.content.content.map((node) => {
      const json: unknown = node.toJSON();
      if (!isJsonValue(json)) throw new Error("Unreadable body value");
      return canonicalJsonStringify(json);
    });
  const slots = uniqueSlots(keys(basis), keys(seed));
  let previous = -1;
  for (const target of slots.values()) {
    if (target <= previous) return false;
    previous = target;
  }
  return slots.size > 0 && slots.size === basis.childCount;
}

function authoredTreeEqual(
  values: Values,
  base: BodyChild,
  local: BodyChild,
): boolean {
  if (!sameValue(values.base, base, values.local, local)) return false;
  if (!(base instanceof Y.XmlElement && local instanceof Y.XmlElement))
    return true;
  const before = children(base);
  const after = children(local);
  return (
    before.length === after.length &&
    before.every(
      (child, index) =>
        identity(child) === identity(after[index]) &&
        authoredTreeEqual(values, child, after[index]),
    )
  );
}

function survivor(
  values: Values,
  base: BodyChild,
  local: BodyChild,
  seed: BodyChild,
): ChildPlacement {
  if (authoredTreeEqual(values, base, local)) return { kind: "keep", seed };
  if (
    base instanceof Y.XmlElement &&
    local instanceof Y.XmlElement &&
    seed instanceof Y.XmlElement
  )
    return {
      kind: "element",
      base,
      local,
      seed,
      children: planChildren(values, base, local, seed),
    };
  if (
    base instanceof Y.XmlText &&
    local instanceof Y.XmlText &&
    seed instanceof Y.XmlText
  ) {
    return { kind: "text", base, local, seed };
  }
  throw new Error("Incompatible body counterpart");
}

/** An unpaired authored run goes before its next surviving sibling. The trailing
 * run follows the last survivor, or the seed when neither side has an anchor. */
function planChildren(
  values: Values,
  base: Y.XmlFragment,
  local: Y.XmlFragment,
  seed: Y.XmlFragment,
): ChildPlacement[] {
  const before = children(base);
  const seeded = children(seed);
  const targets = seedSlots(values, before, seeded);
  const sourceSlots = new Map(
    before.map((child, index) => [identity(child), index]),
  );
  const placed: (ChildPlacement | null)[] = seeded.map((child) => ({
    kind: "keep",
    seed: child,
  }));
  for (const index of targets.values()) placed[index] = null;
  const additions = new Map<number, ChildPlacement[]>();
  let pending: ChildPlacement[] = [];
  let trailing = seeded.length;
  for (const child of children(local)) {
    const original = sourceSlots.get(identity(child));
    const target = original === undefined ? undefined : targets.get(original);
    if (original === undefined || target === undefined) {
      if (
        original === undefined ||
        !authoredTreeEqual(values, before[original], child)
      )
        pending.push({ kind: "insert", local: child });
      continue;
    }
    placed[target] = survivor(values, before[original], child, seeded[target]);
    if (pending.length > 0) {
      additions.set(target, pending);
      pending = [];
    }
    trailing = target + 1;
  }
  additions.set(trailing, [...pending, ...(additions.get(trailing) ?? [])]);
  const result: ChildPlacement[] = [];
  for (let index = 0; index <= placed.length; index++) {
    for (const added of additions.get(index) ?? []) result.push(added);
    const child = placed[index];
    if (child) result.push(child);
  }
  return result;
}

export function placeAuthoredBodyChanges(
  base: ReplayBody,
  local: ReplayBody,
  seed: ReplayBody,
): readonly ChildPlacement[] {
  return planChildren(
    { base, local, seed, keys: new Map() },
    base.fragment,
    local.fragment,
    seed.fragment,
  );
}
