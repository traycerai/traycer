import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
} from "@traycer-clients/shared/draft-take-operations";
import {
  landingDraftContentFingerprint,
  parseMirroredDraftRow,
} from "@traycer-clients/shared/landing-send-operations";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftTakeSlot } from "./draft-takes";

interface Unit {
  readonly letter: string;
  readonly node: JsonContent;
}

interface Hunk {
  readonly baseFrom: number;
  readonly baseTo: number;
  readonly from: number;
  readonly to: number;
}

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function isPlainParagraphDoc(doc: JsonContent): boolean {
  return (doc.content ?? []).every((block) => block.type === "paragraph");
}

export function docHasInput(value: unknown): boolean {
  if (!isJsonContent(value, 0)) return false;
  for (const block of value.content ?? []) {
    if (block.type !== "paragraph") return true;
    for (const node of block.content ?? []) {
      if (node.type !== "text") return true;
      if ((node.text ?? "").length > 0) return true;
    }
  }
  return false;
}

function units(doc: JsonContent, atoms: Map<string, string>): Unit[] {
  const result: Unit[] = [];
  for (const [index, block] of (doc.content ?? []).entries()) {
    if (index > 0) {
      result.push({ letter: "\n", node: block });
    }
    for (const node of block.content ?? []) {
      if (node.type === "text") {
        for (const letter of node.text ?? "") {
          result.push({ letter, node });
        }
      } else {
        const key = JSON.stringify(node);
        const letter =
          atoms.get(key) ?? String.fromCodePoint(0xf0000 + atoms.size);
        atoms.set(key, letter);
        result.push({ letter, node });
      }
    }
  }
  return result;
}

function diffHunks(
  a: readonly string[],
  b: readonly string[],
  offset: number,
): Hunk[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) {
    return m === 0
      ? []
      : [{ baseFrom: offset, baseTo: offset, from: offset, to: offset + m }];
  }
  if (m === 0 || n * m > 4_000_000) {
    return [
      { baseFrom: offset, baseTo: offset + n, from: offset, to: offset + m },
    ];
  }
  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * stride + j] =
        a[i] === b[j]
          ? (dp[(i + 1) * stride + j + 1] ?? 0) + 1
          : Math.max(
              dp[(i + 1) * stride + j] ?? 0,
              dp[i * stride + j + 1] ?? 0,
            );
    }
  }
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (open !== null) {
        hunks.push(open);
        open = null;
      }
      i++;
      j++;
      continue;
    }
    const cur: Hunk = open ?? {
      baseFrom: offset + i,
      baseTo: offset + i,
      from: offset + j,
      to: offset + j,
    };
    if (
      i < n &&
      (j === m ||
        (dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0))
    ) {
      i++;
      open = { ...cur, baseTo: offset + i };
    } else {
      j++;
      open = { ...cur, to: offset + j };
    }
  }
  if (open !== null) hunks.push(open);
  return hunks;
}

function textChanges(base: readonly string[], side: readonly string[]): Hunk[] {
  const limit = Math.min(base.length, side.length);
  let lead = 0;
  while (lead < limit && base[lead] === side[lead]) lead++;
  let tail = 0;
  while (tail < limit - lead && base.at(-1 - tail) === side.at(-1 - tail))
    tail++;
  return diffHunks(
    base.slice(lead, base.length - tail),
    side.slice(lead, side.length - tail),
    lead,
  );
}

function appendUnit(paragraph: JsonContent, part: Unit): void {
  const children = (paragraph.content ??= []);
  const previous = children.at(-1);
  if (part.node.type !== "text") {
    children.push(part.node);
  } else if (
    previous?.type === "text" &&
    jsonValuesEqual(previous.marks, part.node.marks)
  ) {
    previous.text = (previous.text ?? "") + part.letter;
  } else {
    children.push({ ...part.node, text: part.letter });
  }
}

function buildDocFromUnits(
  parts: readonly Unit[],
  template: JsonContent,
): JsonContent {
  let paragraph: JsonContent = {
    ...template.content?.[0],
    type: "paragraph",
    content: [],
  };
  const blocks = [paragraph];
  for (const part of parts) {
    if (part.node.type === "paragraph") {
      paragraph = { ...part.node, content: [] };
      blocks.push(paragraph);
      continue;
    }
    appendUnit(paragraph, part);
  }
  return { ...template, content: blocks };
}

function additionIndices(
  base: readonly string[],
  local: readonly string[],
): number[] {
  const words = (letters: readonly string[]) =>
    letters
      .join("")
      .match(/\s*[^\s\u{f0000}-\u{ffffd}]+|[\u{f0000}-\u{ffffd}]|\s+/gu) ?? [];
  const original = words(base);
  const ours = words(local);
  const offsets = [0];
  for (const word of ours) {
    offsets.push((offsets.at(-1) ?? 0) + Array.from(word).length);
  }
  const indices: number[] = [];
  for (const change of textChanges(original, ours)) {
    const start = offsets[change.from] ?? 0;
    const before = Array.from(
      original.slice(change.baseFrom, change.baseTo).join(""),
    );
    const after = local.slice(start, offsets[change.to] ?? local.length);
    const edits = textChanges(before, after);
    const replaced =
      edits.some((h) => h.baseTo > h.baseFrom) &&
      edits.some((h) => h.to > h.from);
    let fromWord = 0;
    while (
      replaced &&
      before[fromWord] === after[fromWord] &&
      fromWord < after.length &&
      /\s/u.test(after[fromWord] ?? "")
    ) {
      fromWord++;
    }
    for (const { from, to } of replaced
      ? [{ from: fromWord, to: after.length }]
      : edits) {
      for (let index = from; index < to; index++) {
        indices.push(start + index);
      }
    }
  }
  const first = indices.findIndex((idx) => local[idx] !== "\n");
  return first > 0 ? indices.slice(first) : indices;
}

function subtractSubmittedDoc(
  submitted: JsonContent,
  unseen: JsonContent,
): JsonContent {
  if (jsonValuesEqual(submitted, unseen)) return EMPTY_DOC;
  if (!isPlainParagraphDoc(submitted) || !isPlainParagraphDoc(unseen)) {
    const sentBlocks = submitted.content ?? [];
    const remaining = (unseen.content ?? []).filter(
      (block) => !sentBlocks.some((sent) => jsonValuesEqual(sent, block)),
    );
    return remaining.length === 0
      ? EMPTY_DOC
      : { ...unseen, content: remaining };
  }
  const atoms = new Map<string, string>();
  const before = units(submitted, atoms);
  const ours = units(unseen, atoms);
  const kept = additionIndices(
    before.map((u) => u.letter),
    ours.map((u) => u.letter),
  )
    .map((idx) => ours[idx])
    .filter((u): u is Unit => u !== undefined);
  return kept.length === 0 ? EMPTY_DOC : buildDocFromUnits(kept, unseen);
}

function payloadFingerprintWithoutContent(
  row: Readonly<Record<string, unknown>>,
): string {
  const {
    composerMode: _composerMode,
    content: _content,
    draftId: _draftId,
    draftEditId: _draftEditId,
    selection: _selection,
    resetEpoch: _resetEpoch,
    revision: _revision,
    lastTouchedAt: _lastTouchedAt,
    hostRevision: _hostRevision,
    numberedBy: _numberedBy,
    generation: _generation,
    syncedGeneration: _syncedGeneration,
    ownerHostId: _ownerHostId,
    origin: _origin,
    publication: _publication,
    supersedes: _supersedes,
    supersedesRevision: _supersedesRevision,
    desktopEditBase: _desktopEditBase,
    desktopEditStart: _desktopEditStart,
    returnedDraftDeliveries: _returnedDraftDeliveries,
    chatTitle: _chatTitle,
    epicTitle: _epicTitle,
    ...rest
  } = row;
  return landingDraftContentFingerprint(rest);
}

function isCleanNewerHostDraft(
  unseen: Readonly<Record<string, unknown>>,
  submitted: Readonly<Record<string, unknown>>,
): boolean {
  const unseenRev =
    typeof unseen.hostRevision === "number" ? unseen.hostRevision : 0;
  const subRev =
    typeof submitted.hostRevision === "number" ? submitted.hostRevision : 0;
  return unseenRev > subRev && unseen.generation === unseen.syncedGeneration;
}

export function subtractSubmittedDraftRow(
  unseen: Readonly<Record<string, unknown>>,
  submitted: Readonly<Record<string, unknown>>,
  kind: DraftTakeAddress["kind"],
): Record<string, unknown> | null {
  if (kind !== "chat-composer" || isCleanNewerHostDraft(unseen, submitted)) {
    return { ...unseen };
  }
  if (
    !isJsonContent(unseen.content, 0) ||
    !isJsonContent(submitted.content, 0)
  ) {
    return { ...unseen };
  }
  const remainder = subtractSubmittedDoc(submitted.content, unseen.content);
  if (
    !docHasInput(remainder) &&
    payloadFingerprintWithoutContent(unseen) ===
      payloadFingerprintWithoutContent(submitted)
  ) {
    return null;
  }
  return {
    ...unseen,
    content: remainder,
    desktopEditBase: undefined,
    desktopEditStart: undefined,
    desktopUnseenJoin: undefined,
  };
}

function joinPlainUnits(
  baseUnits: readonly Unit[],
  localUnits: readonly Unit[],
  savedUnits: readonly Unit[],
  template: JsonContent,
): JsonContent {
  const before = baseUnits.map((u) => u.letter);
  const ours = localUnits.map((u) => u.letter);
  const theirs = savedUnits.map((u) => u.letter);
  const mine = textChanges(before, ours);
  const peer = textChanges(before, theirs);
  const mineAt = new Map(mine.map((h) => [h.baseFrom, h]));
  const peerAt = new Map(peer.map((h) => [h.baseFrom, h]));
  const out: Unit[] = [];
  let localRemoved = 0;
  let savedRemoved = 0;
  for (let at = 0; at <= before.length; at++) {
    const savedHunk = peerAt.get(at);
    if (savedHunk !== undefined) {
      for (let i = savedHunk.from; i < savedHunk.to; i++) {
        const unit = savedUnits[i];
        if (unit !== undefined) out.push(unit);
      }
      savedRemoved = Math.max(savedRemoved, savedHunk.baseTo);
    }
    const localHunk = mineAt.get(at);
    if (localHunk !== undefined) {
      for (let i = localHunk.from; i < localHunk.to; i++) {
        const unit = localUnits[i];
        if (unit !== undefined) out.push(unit);
      }
      localRemoved = Math.max(localRemoved, localHunk.baseTo);
    }
    if (at === before.length) break;
    if (at >= localRemoved && at >= savedRemoved) {
      const unit = baseUnits[at];
      if (unit !== undefined) out.push(unit);
    }
  }
  return buildDocFromUnits(out, template);
}

export function preserveUnseenSiblingSlot(
  slot: DraftTakeSlot,
  current: DraftTakeSlot | null,
  edit: AuthoredDraftEdit,
): DraftTakeSlot {
  if (
    ("before" in edit && edit.before !== undefined) ||
    edit.address.kind !== "chat-composer" ||
    current === null ||
    slot.row === null
  ) {
    return slot;
  }
  const incoming = parseMirroredDraftRow(edit.row);
  const held = parseMirroredDraftRow(current.row);
  const admitted = parseMirroredDraftRow(slot.row);
  if (incoming === null || held === null || admitted === null) return slot;
  const unseenSibling =
    current.draftId !== edit.draftId ||
    (current.editId !== null &&
      (incoming.draftEditId ?? null) !== current.editId);
  if (
    !unseenSibling ||
    !isJsonContent(incoming.desktopEditBase, 0) ||
    !isJsonContent(incoming.content, 0) ||
    !isJsonContent(held.content, 0) ||
    !isPlainParagraphDoc(incoming.desktopEditBase) ||
    !isPlainParagraphDoc(incoming.content) ||
    !isPlainParagraphDoc(held.content)
  ) {
    return slot;
  }
  const atoms = new Map<string, string>();
  const joined = joinPlainUnits(
    units(incoming.desktopEditBase, atoms),
    units(incoming.content, atoms),
    units(held.content, atoms),
    held.content,
  );
  return {
    ...slot,
    row: JSON.stringify({
      ...admitted,
      content: joined,
      desktopUnseenJoin: true,
    }),
  };
}
