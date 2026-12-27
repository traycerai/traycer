import type { Mark, Schema } from "@tiptap/pm/model";
import { readArtifactMark } from "@/editor-core/read-artifact-document";
import * as Y from "yjs";
import { canonicalJsonStringify } from "@traycer/protocol/persistence/chat-sync/json";
import {
  bodyChildIdentity,
  bodyTextOperations,
  type TextOperation,
  type BodyBlockTarget,
  type ChildPlacement,
} from "@/lib/editor/place-uncovered-body-changes";
import { joinTypedText } from "@/lib/editor/join-typed-text";
import { isRecord } from "@/lib/editor/prosemirror-json";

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
      content: op.insert,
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
  applyTextChanges(seed, bodyTextOperations(base, local));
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

type CharacterMarks = ReadonlyMap<string, { value: unknown; mark: Mark }>;

interface MarkedCharacter {
  readonly text: Y.XmlText;
  readonly offset: number;
  readonly character: string;
  readonly marks: CharacterMarks;
}

function markedCharacters(
  schema: Schema,
  leaves: readonly Y.XmlText[],
): MarkedCharacter[] {
  return leaves
    .flatMap((leaf) => textRuns(schema, leaf))
    .flatMap(({ text, start, content, marks }) => {
      const values = new Map(
        marks.map(({ name, value, mark }) => [name, { value, mark }]),
      );
      let offset = start;
      return Array.from(content, (character) => {
        const at = offset;
        offset += character.length;
        return { text, offset: at, character, marks: values };
      });
    });
}

/** What the writer changed in one character's marks and the seed lacks. */
function markChanges(
  base: CharacterMarks,
  local: CharacterMarks,
  seed: CharacterMarks,
): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  for (const name of base.keys())
    if (!local.has(name) && seed.has(name)) changed[name] = null;
  for (const [name, { value, mark }] of local)
    if (!base.get(name)?.mark.eq(mark) && !seed.get(name)?.mark.eq(mark))
      changed[name] = value;
  return changed;
}

function applyAuthoredPrefix(
  {
    base,
    local,
    leaves,
  }: Omit<Extract<ChildPlacement, { kind: "joined-run" }>, "kind" | "seed">,
  original: string,
  saved: string,
): boolean {
  const missing = original.length - saved.length;
  if (missing <= 0 || !original.startsWith(saved)) return false;
  const changes = bodyTextOperations(base, local);
  const tail = changes.at(-1);
  if (!tail || !("retain" in tail) || tail.retain < missing) return false;
  tail.retain -= missing;
  applyTextChanges(leaves, changes);
  return true;
}

/** Text both changed: the seed's characters stay, with their identities, and
 * the writer's additions, deletions and marks are written among them. */
function writeJoinedText(
  schema: Schema,
  {
    base,
    local,
    leaves: seed,
  }: Omit<Extract<ChildPlacement, { kind: "joined-run" }>, "kind" | "seed">,
  keepAuthoredRanges: boolean,
): void {
  const noMarks: CharacterMarks = new Map();
  const ours = markedCharacters(schema, local);
  const before = markedCharacters(schema, base);
  const theirs = markedCharacters(schema, seed);
  const characters = (list: readonly MarkedCharacter[]): string[] =>
    list.map(({ character }) => character);
  const steps = joinTypedText(
    characters(before),
    characters(ours),
    characters(theirs),
  );
  // A text diff can reuse letters from a word that was replaced in full.
  // Keep its authored ranges only when trimming an unchanged suffix produces
  // exactly the same text as the normal join.
  if (
    keepAuthoredRanges &&
    [base, local, seed].every((run) => run.length === 1) &&
    [before, ours, theirs].every((list) => list.every((c) => !c.marks.size))
  ) {
    const joined = steps
      .map((step) => {
        if (step.kind === "remove") return "";
        if (step.kind === "space") return " ";
        return step.kind === "add"
          ? ours[step.local].character
          : theirs[step.saved].character;
      })
      .join("");
    const original = characters(before).join("");
    const saved = characters(theirs).join("");
    if (
      joined ===
        characters(ours)
          .join("")
          .slice(0, saved.length - original.length) &&
      applyAuthoredPrefix({ base, local, leaves: seed }, original, saved)
    )
      return;
  }
  let place = { text: seed[0], offset: 0 };
  const writes: (() => void)[] = [];
  let added = { text: "", marks: noMarks };
  const flush = (): void => {
    if (added.text === "") return;
    const { text, marks } = added;
    const { text: leaf, offset } = place;
    const values = Object.fromEntries(
      [...marks].map(([name, { value }]) => [name, value]),
    );
    writes.push(() => leaf.insert(offset, text, values));
    added = { text: "", marks: noMarks };
  };
  for (const step of steps) {
    if (step.kind === "add" || step.kind === "space") {
      const next =
        step.kind === "add"
          ? ours[step.local]
          : { character: " ", marks: noMarks };
      if (!sameMarks(added.marks, next.marks)) flush();
      added = { text: added.text + next.character, marks: next.marks };
      continue;
    }
    flush();
    const { text, offset, character, marks } = theirs[step.saved];
    place = { text, offset: offset + character.length };
    if (step.kind === "remove") {
      writes.push(() => text.delete(offset, character.length));
    } else if (step.local !== null) {
      const changed = markChanges(
        step.base === null ? noMarks : before[step.base].marks,
        ours[step.local].marks,
        marks,
      );
      if (Object.keys(changed).length > 0)
        writes.push(() => text.format(offset, character.length, changed));
    }
  }
  flush();
  // From the end, so that no write moves the place of one still to come.
  for (const write of writes.toReversed()) write();
}

function sameMarks(left: CharacterMarks, right: CharacterMarks): boolean {
  return (
    left.size === right.size &&
    [...left].every(([name, { mark }]) => right.get(name)?.mark.eq(mark))
  );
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
    own: true,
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
  {
    translated,
    keepAuthoredRanges,
  }: {
    translated: Map<string, BodyBlockTarget> | undefined;
    keepAuthoredRanges: boolean;
  },
): void {
  const retained = new Set(
    plan.flatMap((part) => ("seed" in part ? [part.seed] : [])),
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
      case "element": {
        writeAttributes(part.base, part.local, part.seed);
        writeBodyChildren(schema, part.seed, part.children, {
          translated,
          keepAuthoredRanges,
        });
        translated?.set(bodyChildIdentity(part.local), {
          id: bodyChildIdentity(part.seed),
          kind: "write",
        });
        break;
      }
      case "insert-text":
        part.seed.insert(part.at, part.text, {});
        break;
      case "text":
        writeText(schema, [part.base], [part.local], [part.seed]);
        break;
      case "text-run":
        writeText(schema, part.base, part.local, part.leaves);
        break;
      case "joined-run":
        writeJoinedText(schema, part, keepAuthoredRanges);
        break;
      case "typed-run": {
        const leaf = new Y.XmlText();
        parent.insert(index, [leaf]);
        // A new leaf has no saved character identities to preserve.
        writeJoinedText(schema, { ...part, leaves: [leaf] }, false);
        break;
      }
      case "keep":
        recordPeerMatch(part, translated);
        break;
    }
  }
}
