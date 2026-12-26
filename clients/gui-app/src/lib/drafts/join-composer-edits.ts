import type { JsonContent } from "@traycer/protocol/common/registry";
import { draftWithBoxBelow } from "@/components/chat/composer/draft-with-box-below";
import { contentHasInput } from "@/lib/composer/composer-content";
import {
  joinTypedText,
  textChanges,
  type JoinStep,
} from "@/lib/editor/join-typed-text";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

interface Unit {
  readonly letter: string;
  readonly node: JsonContent;
  readonly position: number;
}

// The editor counts UTF-16 positions, a chip as one and paragraph boundaries
// as two. The text join counts Unicode characters. Keep the source node with
// each character so marks and attachments survive in either direction.
function units(doc: JsonContent, atoms: Map<string, string>): Unit[] {
  const result: Unit[] = [];
  let position = 1;
  for (const [index, block] of (doc.content ?? []).entries()) {
    if (index > 0) {
      result.push({ letter: "\n", node: block, position });
      position += 2;
    }
    for (const node of block.content ?? []) {
      if (node.type === "text") {
        for (const letter of node.text ?? "") {
          result.push({ letter, node, position });
          position += letter.length;
        }
      } else {
        const key = JSON.stringify(node);
        const letter =
          atoms.get(key) ?? String.fromCodePoint(0xf0000 + atoms.size);
        atoms.set(key, letter);
        result.push({ letter, node, position });
        position++;
      }
    }
  }
  return result;
}

function width({ node, letter }: Unit): number {
  if (node.type === "paragraph") return 2;
  return node.type === "text" ? letter.length : 1;
}

/** A sent draft is gone, including all unchanged words and attachments. */
function additions(base: string[], local: string[]): JoinStep[] {
  const changes = textChanges(base, local);
  // A replacement can share a letter with the old word ("one" -> "two").
  // Do not carve that letter out of the middle of the replacement.
  const runs = changes.flatMap<JoinStep>(({ from, to }) =>
    local
      .slice(from, to)
      .map((_, index) => ({ kind: "add", local: from + index })),
  );
  const sharedWords = new Set(base.join("").match(/\S+/gu));
  const first = changes.at(0);
  const last = changes.at(-1);
  if (
    first &&
    last &&
    changes.some((h) => h.baseFrom < h.baseTo) &&
    runs.length &&
    first.from === 0 &&
    last.to === local.length &&
    !local
      .join("")
      .match(/\S+/gu)
      ?.some((word) => sharedWords.has(word))
  )
    return local.map((_, index) => ({ kind: "add", local: index }));
  return runs;
}

const letters = (items: Unit[]) => items.map((item) => item.letter);

function sameReplacement(shorter: Unit[], longer: Unit[]): boolean {
  if (
    shorter.length !== longer.length &&
    (shorter.length === 0 || !/\s/u.test(longer[shorter.length].letter))
  )
    return false;
  return shorter.every(({ letter }, index) => letter === longer[index].letter);
}

// Two identical edits of a word count once, even when one writer has
// already gone on typing in another part of the draft.
function withSharedEdits(before: Unit[], ours: Unit[], theirs: Unit[]): Unit[] {
  const base = letters(before);
  const mine = textChanges(base, letters(ours));
  const peer = new Map(
    textChanges(base, letters(theirs)).map((change) => [
      change.baseFrom,
      change,
    ]),
  );
  const result: Unit[] = [];
  let start = 0;
  for (const change of mine) {
    const other = peer.get(change.baseFrom);
    if (!other || other.baseTo !== change.baseTo) continue;
    const local = ours.slice(change.from, change.to);
    const saved = theirs.slice(other.from, other.to);
    const shorter = local.length < saved.length ? local : saved;
    const longer = shorter === local ? saved : local;
    if (!sameReplacement(shorter, longer)) continue;
    for (let i = start; i < change.baseFrom; i++) result.push(before[i]);
    for (const part of shorter) result.push(part);
    start = change.baseTo;
  }
  return result.concat(before.slice(start));
}

export function joinComposerEdits(
  base: JsonContent | undefined,
  local: JsonContent,
  selection: DraftSelection | null,
  saved: JsonContent,
): { content: JsonContent; selection: DraftSelection | null } {
  if (jsonValuesEqual(local, saved) || jsonValuesEqual(base, saved))
    return { content: local, selection };
  if (jsonValuesEqual(local, base)) return { content: saved, selection: null };
  if (
    !base ||
    [base, local, saved].some((doc) =>
      doc.content?.some((block) => block.type !== "paragraph"),
    )
  )
    return draftWithBoxBelow(saved, local, selection);
  const atoms = new Map<string, string>();
  const original = units(base, atoms);
  const ours = units(local, atoms);
  const theirs = units(saved, atoms);
  const before = contentHasInput(saved)
    ? withSharedEdits(original, ours, theirs)
    : original;
  const steps = contentHasInput(saved)
    ? joinTypedText(letters(before), letters(ours), letters(theirs))
    : additions(letters(before), letters(ours));
  return assemble(steps, { before, ours, theirs }, saved, selection);
}

function assemble(
  steps: JoinStep[],
  { before, ours, theirs }: { before: Unit[]; ours: Unit[]; theirs: Unit[] },
  saved: JsonContent,
  selection: DraftSelection | null,
) {
  let paragraph: JsonContent = {
    ...saved.content?.[0],
    type: "paragraph",
    content: [],
  };
  const blocks = [paragraph];
  let position = 1;
  const positions = new Map<number, number>();
  for (const step of steps) {
    if (step.kind === "remove") continue;
    const own =
      step.kind === "space" || step.local === null
        ? undefined
        : ours[step.local];
    let part: Unit;
    if (step.kind === "space")
      part = { node: { type: "text" }, letter: " ", position };
    else if (step.kind === "add") part = ours[step.local];
    else {
      part = theirs[step.saved];
      if (
        own &&
        step.base !== null &&
        !jsonValuesEqual(before[step.base].node.marks, own.node.marks)
      )
        part = own;
    }
    if (own) {
      if (!positions.has(own.position)) positions.set(own.position, position);
      positions.set(own.position + width(own), position + width(part));
    }
    position += width(part);
    const { node, letter } = part;
    if (node.type === "paragraph") {
      paragraph = { ...node, content: [] };
      blocks.push(paragraph);
      continue;
    }
    appendInline(paragraph, node, letter);
  }
  const at = (offset: number) => positions.get(offset) ?? position;
  return {
    content: { ...saved, content: blocks },
    selection: selection && { from: at(selection.from), to: at(selection.to) },
  };
}

function appendInline(
  paragraph: JsonContent,
  node: JsonContent,
  letter: string,
): void {
  const children = (paragraph.content ??= []);
  const previous = children.at(-1);
  if (node.type !== "text") children.push(node);
  else if (
    previous?.type === "text" &&
    jsonValuesEqual(previous.marks, node.marks)
  )
    previous.text = (previous.text ?? "") + letter;
  else children.push({ ...node, text: letter });
}
