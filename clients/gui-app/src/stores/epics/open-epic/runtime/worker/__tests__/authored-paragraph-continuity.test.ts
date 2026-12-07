import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createArtifactRoomTier,
  type ArtifactBodyReplaySource,
} from "../../artifact-room-tier";
import { encodeDocStateVectorBase64 } from "../../dirty-watermark";
import { createRendererRuntimeEnvironment } from "../../runtime-environment";
import { isUncoveredBodyCarry } from "../body-carry-coverage";
import { captureBodyProgress } from "../capture-body-progress";
import { BodyCarryAttempt, OwedBodyWork } from "../owed-body-work";
import {
  captureRendererBodyCut,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import {
  stageBodyCarries,
  type StagedBodyCarryBatch,
} from "../stage-body-carries";
import type { OpenEpicBodyCarryPlacement } from "../../../store";

const artifactId = "artifact";
const bodyName = artifactBodyFragmentName(artifactId);
const sourceGuid = "source-doc";
const sourceBinding = "source-binding";
const target = {
  attachment: "destination-attachment",
  docGuid: "destination-doc",
  hold: "destination-hold",
};
const original = "Published text";
const first = "Published text firstword";
const final = "Published text firstword secondword";

type Paragraph = readonly [slot: string, text: string];
type Body = readonly Paragraph[];

interface Triple {
  readonly name: string;
  readonly base: Body;
  readonly middle: Body;
  readonly local: Body;
  readonly peer: Body;
  readonly uncontested?: readonly string[];
  readonly expectedOrder?: readonly string[];
}

interface ReplayResult {
  readonly texts: string[];
  readonly reversedMatches: boolean;
  readonly peer: {
    slot: string;
    text: string;
    index: number;
    actual: string;
  }[];
  readonly placements: { placed: boolean; write: boolean }[];
}

function elementAt(doc: Y.Doc, index: number): Y.XmlElement {
  const value = doc.getXmlFragment(bodyName).get(index);
  if (!(value instanceof Y.XmlElement)) throw new Error("Expected a paragraph");
  return value;
}

function paragraphText(paragraph: Y.XmlElement): string {
  if (paragraph.nodeName === "paragraph" && paragraph.length === 0) return "";
  const value = paragraph.get(0);
  if (!(value instanceof Y.XmlText)) throw new Error("Expected paragraph text");
  return String(value);
}

function bodyElements(doc: Y.Doc): Y.XmlElement[] {
  return Array.from(
    { length: doc.getXmlFragment(bodyName).length },
    (_, index) => elementAt(doc, index),
  );
}

function bodyText(doc: Y.Doc): string[] {
  return bodyElements(doc).map(paragraphText);
}

function writeVersion(doc: Y.Doc, previous: Body, next: Body): void {
  const fragment = doc.getXmlFragment(bodyName);
  const nextSlots = new Set(next.map(([slot]) => slot));
  const retained = new Map(previous);
  doc.transact(() => {
    for (let index = previous.length - 1; index >= 0; index--) {
      if (!nextSlots.has(previous[index][0])) fragment.delete(index, 1);
    }
    for (const [index, [slot, text]] of next.entries()) {
      const old = retained.get(slot);
      if (old === undefined) {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.push([new Y.XmlText(text)]);
        fragment.insert(index, [paragraph]);
      } else if (old !== text) {
        const leaf = elementAt(doc, index).get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("Expected text");
        if (text.startsWith(old))
          leaf.insert(old.length, text.slice(old.length));
        else {
          leaf.delete(0, old.length);
          leaf.insert(0, text);
        }
      }
    }
  });
}

function authoredHistory(base: Body, revisions: readonly Body[]) {
  const doc = new Y.Doc({ guid: sourceGuid });
  doc.clientID = 104;
  try {
    writeVersion(doc, [], base);
    const initial = Y.encodeStateAsUpdate(doc);
    const source = (
      baseUpdate: Uint8Array,
      localUpdate: Uint8Array,
      includedLocalSequence: number,
    ): ArtifactBodyReplaySource => ({
      sourceDocGuid: sourceGuid,
      baseUpdate,
      localUpdate,
      includedLocalSequence,
    });
    let previous = base;
    let before = initial;
    const successive = revisions.map((revision, index) => {
      writeVersion(doc, previous, revision);
      const after = Y.encodeStateAsUpdate(doc);
      const cut = source(before, after, index + 1);
      previous = revision;
      before = after;
      return cut;
    });
    return { combined: source(initial, before, revisions.length), successive };
  } finally {
    doc.destroy();
  }
}

function sourceHistory(triple: Triple) {
  return authoredHistory(triple.base, [triple.middle, triple.local]);
}

function makeAuthority(peer: Body): Y.Doc {
  const doc = new Y.Doc({ guid: target.docGuid });
  doc.clientID = 105;
  writeVersion(doc, [], peer);
  return doc;
}

function stage<C extends Parameters<typeof stageBodyCarries>[2][number]>(
  authority: Y.Doc,
  carry: C,
) {
  const doc = new Y.Doc({ guid: authority.guid });
  try {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(authority));
    return stageBodyCarries(artifactId, doc, [carry]);
  } finally {
    doc.destroy();
  }
}

function apply(doc: Y.Doc, update: Uint8Array | null): void {
  if (update !== null) Y.applyUpdate(doc, update);
}

function runReplay(
  triple: Triple,
  sources: readonly ArtifactBodyReplaySource[],
): ReplayResult {
  const authority = makeAuthority(triple.peer);
  const reversed = new Y.Doc();
  try {
    const frames = [Y.encodeStateAsUpdate(authority)];
    const peer = bodyElements(authority);
    const retained = new Map(
      triple.peer.map(([slot, text], index) => [peer[index], { slot, text }]),
    );
    const work = new OwedBodyWork();
    const placements = sources.map((source) => {
      const staged = stage(authority, { source, sourceBinding, work });
      apply(authority, staged.update);
      if (staged.update !== null) frames.push(staged.update);
      return {
        placed: staged.placedCarries.length === 1,
        write: staged.update !== null,
      };
    });
    const result = bodyElements(authority);
    for (const frame of frames.reverse()) Y.applyUpdate(reversed, frame);
    return {
      texts: result.map(paragraphText),
      reversedMatches:
        Y.equalSnapshots(Y.snapshot(authority), Y.snapshot(reversed)) &&
        JSON.stringify(bodyText(authority)) ===
          JSON.stringify(bodyText(reversed)),
      peer: result.flatMap((block, index) => {
        const seed = retained.get(block);
        return seed === undefined
          ? []
          : [{ ...seed, index, actual: paragraphText(block) }];
      }),
      placements,
    };
  } finally {
    authority.destroy();
    reversed.destroy();
  }
}

const namedTriple: Triple = {
  name: "peer independently reached the authored endpoint",
  base: [["slot", original]],
  middle: [["slot", first]],
  local: [["slot", final]],
  peer: [["slot", final]],
};

function generatedTriples(): Triple[] {
  const triples: Triple[] = [];
  for (let before = 0; before < 4; before++) {
    for (let after = 0; before + after < 4; after++) {
      const leading = Array.from({ length: before }, (_, i): Paragraph => [
        "left-" + i,
        "Left anchor " + i,
      ]);
      const trailing = Array.from({ length: after }, (_, i): Paragraph => [
        "right-" + i,
        "Right anchor " + i,
      ]);
      const around = (text: string | null): Body => [
        ...leading,
        ...(text === null ? [] : [["slot", text] as const]),
        ...trailing,
      ];
      const source = {
        base: around(original),
        middle: around(first),
        local: around(final),
      };
      triples.push(
        { ...source, name: "peer edit", peer: around("Peer changed slot") },
        { ...source, name: "peer final", peer: around(final) },
        { ...source, name: "peer first", peer: around(first) },
        {
          ...source,
          name: "equal basis",
          peer: around(original),
          uncontested: ["slot"],
        },
      );
      if (before + after > 0)
        triples.push({ ...source, name: "peer deletion", peer: around(null) });
      if (before > 0 && before + after < 3) {
        triples.push({
          ...source,
          name: "peer insertion before unchanged anchor",
          peer: [
            ["peer-new", "Peer added paragraph"],
            ...around("Peer changed slot"),
          ],
        });
      }
      if (before + after > 0 && before + after < 4) {
        const newCut = {
          base: around(null),
          middle: around(first),
          local: around(final),
        };
        triples.push(
          { ...newCut, name: "authored insertion", peer: around(null) },
          {
            ...newCut,
            name: "concurrent insertion",
            peer: around("Peer added paragraph"),
          },
          { ...newCut, name: "equal concurrent insert", peer: around(final) },
        );
      }
    }
  }
  const fixed: Paragraph = ["anchor", "Unchanged separator"];
  const droppable: Paragraph = ["drop", "Delete this paragraph"];
  const changedDrop: Paragraph = ["drop", "Peer rewrote the deleted paragraph"];
  const base: Body = [droppable, fixed, ["slot", original]];
  const middle: Body = [fixed, ["slot", original]];
  const local: Body = [fixed, ["slot", final]];
  triples.push(
    {
      name: "uncontested authored delete then edit",
      base,
      middle,
      local,
      peer: [droppable, fixed, ["slot", "Peer changed slot"]],
      uncontested: ["drop"],
    },
    {
      name: "conflicting authored delete then edit",
      base,
      middle,
      local,
      peer: [changedDrop, fixed, ["slot", "Peer changed slot"]],
    },
  );
  return triples;
}

type ParagraphHistory = readonly [
  name: string,
  base: string | null,
  middle: string | null,
  local: string | null,
  peer: string | null,
];

function pairedParagraphHistories(): Triple[] {
  const histories: readonly ParagraphHistory[] = [
    ["peer edit", original, first, final, "Peer changed slot"],
    ["peer final", original, first, final, final],
    ["peer first", original, first, final, first],
    ["equal basis", original, first, final, original],
    ["peer deletion", original, first, final, null],
    ["authored insertion", null, first, final, null],
    ["concurrent insertion", null, first, final, "Peer added paragraph"],
    ["equal concurrent insert", null, first, final, final],
    ["peer matched insertion", null, first, final, first],
    ["uncontested authored delete", original, null, null, original],
    ["conflicting authored delete", original, null, null, "Peer changed slot"],
    ["late uncontested edit", original, original, final, original],
    ["early peer match", original, first, first, first],
    ["peer-only edit", original, original, original, "Peer changed slot"],
  ];
  const paragraph = (slot: string, text: string | null): Body =>
    text === null ? [] : [[slot, slot + " " + text]];
  return histories.flatMap(([leftName, ...left]) =>
    histories.map(([rightName, ...right]) => {
      const version = (index: number): Body => [
        ...paragraph("left", left[index]),
        ["separator", "Unchanged separator"],
        ...paragraph("right", right[index]),
      ];
      const uncontested: string[] = [];
      if (left[0] === left[3]) uncontested.push("left");
      if (right[0] === right[3]) uncontested.push("right");
      return {
        name: leftName + " / " + rightName,
        base: version(0),
        middle: version(1),
        local: version(2),
        peer: version(3),
        uncontested,
      };
    }),
  );
}

function collapseAdjacent(texts: readonly string[]): string[] {
  return texts.filter(
    (value, index) => index === 0 || value !== texts[index - 1],
  );
}

function choices(length: number, count: number, start: number): number[][] {
  if (count === 0) return [[]];
  return Array.from({ length: length - start - count + 1 }, (_, offset) => {
    const index = start + offset;
    return choices(length, count - 1, index + 1).map((rest) => [
      index,
      ...rest,
    ]);
  }).flat();
}

function oracleEdgeScore(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  const sizes = Array.from({ length }, (_, index) => index + 1);
  const prefix = sizes.filter((n) => right.startsWith(left.slice(0, n))).length;
  const suffix = sizes.filter((n) => right.endsWith(left.slice(-n))).length;
  return Math.min(length, prefix + suffix);
}

function brutePairs(basis: readonly string[], peer: readonly string[]) {
  const count = Math.min(basis.length, peer.length);
  let bestExact = -1;
  let bestEdges = -1;
  let pairing = new Map<number, number>();
  for (const left of choices(basis.length, count, 0)) {
    for (const right of choices(peer.length, count, 0)) {
      let exact = 0;
      let edges = 0;
      for (const [pair, index] of left.entries()) {
        if (basis[index] === peer[right[pair]]) exact++;
        else edges += oracleEdgeScore(basis[index], peer[right[pair]]);
      }
      if (exact > bestExact || (exact === bestExact && edges > bestEdges)) {
        bestExact = exact;
        bestEdges = edges;
        pairing = new Map(left.map((index, pair) => [index, right[pair]]));
      }
    }
  }
  return pairing;
}

function alphabetWords(length: number): string[][] {
  if (length === 0) return [[]];
  return alphabetWords(length - 1).flatMap((prefix) =>
    ["a", "bc"].map((letter) => [...prefix, letter]),
  );
}

function alignedHistory(
  left: readonly string[],
  right: readonly string[],
  includeExact: boolean,
): Triple {
  const basis = left.map((word, i) => word + "-" + String(i) + "-basis");
  const peer = right.map((word, i) =>
    includeExact && word === "a"
      ? basis[(i + 1) % basis.length]
      : word + "+" + String(i) + "+peer",
  );
  const pairs = brutePairs(basis, peer);
  const slots = new Map(
    [...pairs].map(([from, to]) => [to, "slot-" + String(from)]),
  );
  const local = basis.map((text) => text + " mine again");
  const expectedOrder: string[] = [];
  const uncontested: string[] = [];
  let cursor = 0;
  for (const [index, text] of local.entries()) {
    const paired = pairs.get(index);
    if (paired !== undefined) {
      expectedOrder.push(...peer.slice(cursor, paired));
      if (peer[paired] === basis[index])
        uncontested.push("slot-" + String(index));
      else expectedOrder.push(peer[paired]);
      cursor = paired + 1;
    }
    expectedOrder.push(text);
  }
  expectedOrder.push(...peer.slice(cursor));
  return {
    name: left.join(",") + " against " + right.join(","),
    base: basis.map((text, i) => ["slot-" + String(i), text]),
    middle: basis.map((text, i) => ["slot-" + String(i), text + " mine"]),
    local: local.map((text, i) => ["slot-" + String(i), text]),
    peer: peer.map((text, i) => [slots.get(i) ?? "peer-" + String(i), text]),
    uncontested,
    expectedOrder,
  };
}

function deletionHistories(): Triple[] {
  const first = ["first", "First"] as const;
  const last = ["last", "Last"] as const;
  const extra = ["extra", "Peer addition"] as const;
  const histories = [
    {
      name: "delete one of several",
      base: [first, last],
      middle: [first, last],
      local: [last],
    },
    { name: "delete all", base: [first, last], middle: [last], local: [] },
    { name: "delete last remaining", base: [last], middle: [last], local: [] },
  ];
  return histories.flatMap((history) => {
    const deleted = history.base.filter(
      ([slot]) => !history.local.some(([kept]) => kept === slot),
    );
    const changedSlot = deleted[0][0];
    const changed: Body = history.base.map(([slot, text]) => [
      slot,
      slot === changedSlot ? text + " peer edit" : text,
    ]);
    const variants: readonly (readonly [string, Body])[] = [
      ["unchanged", history.base],
      ["changed", changed],
      ["with an insertion", [extra, ...history.base]],
    ];
    return variants.map(([variant, peer]) => {
      const unchanged = new Map(history.base);
      const uncontested: string[] = deleted.flatMap(([slot]) =>
        peer.some(
          ([peerSlot, text]) =>
            peerSlot === slot && unchanged.get(slot) === text,
        )
          ? [slot]
          : [],
      );
      const expected = peer
        .filter(([slot]) => !uncontested.includes(slot))
        .map(([, text]) => text);
      return {
        ...history,
        name: history.name + " against " + variant,
        peer,
        uncontested,
        expectedOrder: expected.length === 0 ? [""] : expected,
      };
    });
  });
}

function complementaryDeletions(size: number): Triple[] {
  const base: Body = Array.from({ length: size }, (_, i) => [
    "slot-" + String(i),
    "Paragraph " + String(i),
  ]);
  const masks = Array.from({ length: (1 << size) - 1 }, (_, i) => i + 1);
  const remaining = (deleted: number): Body =>
    base.filter((_, index) => (deleted & (1 << index)) === 0);
  return masks.flatMap((authored) =>
    masks.flatMap((peer) => {
      if ((authored & peer) !== 0) return [];
      const surviving = remaining(authored | peer).map(([, text]) => text);
      return [
        {
          name:
            "authored deletion " +
            String(authored) +
            " and peer deletion " +
            String(peer),
          base,
          middle: remaining(authored & (authored - 1)),
          local: remaining(authored),
          peer: remaining(peer),
          uncontested: base.flatMap(([slot], index) =>
            (authored & (1 << index)) !== 0 ? [slot] : [],
          ),
          expectedOrder: surviving.length === 0 ? [""] : surviving,
        },
      ];
    }),
  );
}

const gapVariants = [
  ["append", "before"],
  ["append", "after"],
  ["prepend", "before"],
  ["prepend", "after"],
  ["middle", "before"],
  ["middle", "after"],
] as const;

function gapPairingHistories(): Triple[] {
  return gapVariants.flatMap((left) =>
    [[], ...gapVariants.map((right) => [right])].map((rest) => {
      const base: Paragraph[] = [];
      const middle: Paragraph[] = [];
      const local: Paragraph[] = [];
      const peer: Paragraph[] = [];
      const expectedOrder: string[] = [];
      for (const [index, [edit, position]] of [left, ...rest].entries()) {
        const [start, end] = index === 0 ? ["Draft", "text"] : ["Notes", "end"];
        const slot = start;
        const basis = start + " " + end;
        const variant = (word: string): string => {
          if (edit === "append") return basis + " " + word;
          if (edit === "prepend") return word + " " + basis;
          return start + " " + word + " " + end;
        };
        const theirs = variant("peer");
        const ours = variant("mine again");
        const extra = "§ unrelated " + String(index) + " §";
        const insertion = [slot + "-extra", extra] as const;
        base.push([slot, basis]);
        middle.push([slot, variant("mine")]);
        local.push([slot, ours]);
        if (position === "before") {
          peer.push(insertion, [slot, theirs]);
          expectedOrder.push(extra, theirs, ours);
        } else {
          peer.push([slot, theirs], insertion);
          expectedOrder.push(theirs, ours, extra);
        }
      }
      return {
        name: [left, ...rest].flat().join(" "),
        base,
        middle,
        local,
        peer,
        expectedOrder,
      };
    }),
  );
}

function insertionsByGap(body: Body, basis: ReadonlyMap<string, string>) {
  const positions = new Map<string | undefined, Paragraph[]>();
  let after: string | undefined;
  for (const paragraph of body) {
    const [slot] = paragraph;
    if (basis.has(slot)) {
      after = slot;
      continue;
    }
    const additions = positions.get(after);
    if (additions === undefined) positions.set(after, [paragraph]);
    else additions.push(paragraph);
  }
  return positions;
}

function placementOrderViolations(
  triple: Triple,
  replay: ReplayResult,
  basis: ReadonlyMap<string, string>,
): string[] {
  const errors: string[] = [];
  const peerText = new Map(triple.peer);
  const peerPositions = new Map(
    replay.peer.map(({ slot, index }) => [slot, index]),
  );
  const peerIndices = new Set(peerPositions.values());
  for (const [slot, text] of triple.local) {
    const original = basis.get(slot);
    const other = peerText.get(slot);
    if (
      original === undefined ||
      other === undefined ||
      original === text ||
      original === other ||
      text === other
    )
      continue;
    const peerIndex = peerPositions.get(slot);
    if (
      peerIndex === undefined ||
      replay.texts[peerIndex + 1] !== text ||
      peerIndices.has(peerIndex + 1)
    )
      errors.push(
        JSON.stringify([other, text]) + " must be adjacent in that order",
      );
  }

  return [
    ...errors,
    ...insertionOrderViolations(triple, replay, basis, peerPositions),
  ];
}

function insertionOrderViolations(
  triple: Triple,
  replay: ReplayResult,
  basis: ReadonlyMap<string, string>,
  peerPositions: ReadonlyMap<string, number>,
): string[] {
  const errors: string[] = [];
  const peerIndices = new Set(peerPositions.values());
  const peerInsertions = insertionsByGap(triple.peer, basis);
  for (const [gap, additions] of insertionsByGap(triple.local, basis)) {
    const other = peerInsertions.get(gap);
    const lastPeer = other?.at(-1);
    if (other === undefined || lastPeer === undefined) continue;
    const lastPeerIndex = peerPositions.get(lastPeer[0]);
    if (lastPeerIndex === undefined) continue;
    for (const [, text] of additions) {
      const authored = replay.texts.flatMap((value, index) =>
        value === text && !peerIndices.has(index) ? [index] : [],
      );
      if (authored.length === 0 && other.some(([, value]) => value === text))
        continue;
      if (
        authored.length === 0 ||
        authored.some((index) => index <= lastPeerIndex)
      )
        errors.push(
          text + " must follow peer additions ending in " + lastPeer[1],
        );
    }
  }
  return errors;
}

/**
 * Slots whose peer paragraph is the writer's own middle state. Placed key by
 * key, the head already holds the writer's words up to there, so the slot is
 * completed in place. One aggregate cut has no middle state and keeps the
 * peer's paragraph beside the writer's.
 */
function ownPrefixSlots(triple: Triple): Set<string> {
  const base = new Map(triple.base);
  const middle = new Map(triple.middle);
  const local = new Map(triple.local);
  return new Set(
    triple.peer.flatMap(([slot, text]) => {
      const own = middle.get(slot);
      const final = local.get(slot);
      return own === text &&
        own !== base.get(slot) &&
        final !== undefined &&
        final !== own
        ? [slot]
        : [];
    }),
  );
}

/** The aggregate's peer-then-writer pair for a completed slot, read as one. */
function withoutLandedPrefix(
  texts: readonly string[],
  triple: Triple,
  completed: ReadonlySet<string>,
): string[] {
  const middle = new Map(triple.middle);
  const local = new Map(triple.local);
  const pairs = [...completed].map((slot) => [
    middle.get(slot),
    local.get(slot),
  ]);
  return texts.filter(
    (text, index) =>
      !pairs.some(([own, final]) => text === own && texts[index + 1] === final),
  );
}

function violations(
  triple: Triple,
  replay: ReplayResult,
  completed: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  if (!replay.reversedMatches) errors.push("opposite delivery order diverges");
  const base = new Map(triple.base);
  const authored = triple.local.filter(
    ([slot, text]) => base.get(slot) !== text,
  );
  const expectedPeer = triple.peer.filter(
    ([slot]) =>
      !triple.uncontested?.includes(slot) ||
      triple.local.some(([localSlot]) => localSlot === slot),
  );
  const actualPeer = replay.peer.map(({ slot, actual }) => [slot, actual]);
  const expectedPeerText = expectedPeer.map(([slot, text]) => [
    slot,
    triple.uncontested?.includes(slot) || completed.has(slot)
      ? (triple.local.find(([localSlot]) => localSlot === slot)?.[1] ?? text)
      : text,
  ]);
  if (JSON.stringify(actualPeer) !== JSON.stringify(expectedPeerText))
    errors.push("peer item, text or order changed");
  if (
    triple.expectedOrder !== undefined &&
    JSON.stringify(replay.texts) !== JSON.stringify(triple.expectedOrder)
  )
    errors.push("authored paragraph is out of order");
  for (const [, text] of authored) {
    const occurrences = replay.texts.flatMap((value, index) =>
      value === text ? [index] : [],
    );
    if (occurrences.length === 0) errors.push("missing authored text " + text);
    for (const index of occurrences.slice(1)) {
      const pair = replay.peer.find(
        ({ index: peerIndex, actual }) =>
          actual === text && (peerIndex === index - 1 || peerIndex === index),
      );
      if (replay.texts[index - 1] !== text || pair === undefined)
        errors.push("unexpected repetition of " + text);
    }
  }
  if (replay.placements.some(({ placed }) => !placed))
    errors.push("cut still unplaced");
  const beside = {
    ...triple,
    local: triple.local.filter(([slot]) => !completed.has(slot)),
  };
  return [...errors, ...placementOrderViolations(beside, replay, base)];
}

function expectReplayHistories(triples: readonly Triple[]): void {
  const failures = triples.flatMap((triple) => {
    const source = sourceHistory(triple);
    const completed = ownPrefixSlots(triple);
    const one = runReplay(triple, [source.combined]);
    const two = runReplay(triple, source.successive);
    const errors = [
      ...violations(triple, one, new Set()).map((error) => "one cut: " + error),
      ...violations(triple, two, completed).map(
        (error) => "two cuts: " + error,
      ),
    ];
    if (
      JSON.stringify(
        collapseAdjacent(withoutLandedPrefix(one.texts, triple, completed)),
      ) !== JSON.stringify(collapseAdjacent(two.texts))
    )
      errors.push("one- and two-cut results differ");
    if (errors.length === 0) return [];
    return [{ ...triple, one, two, errors }];
  });
  if (failures.length > 0)
    console.error(
      JSON.stringify({
        generatedTriples: triples.length,
        failingTriples: failures.length,
        failures,
      }),
    );
  expect(
    failures.slice(0, 5),
    failures.length + " failing generated triples",
  ).toEqual([]);
}

describe("authored paragraph continuity across body writes", () => {
  it("covers 81 deterministic editor histories with one through four paragraphs", () => {
    const triples = generatedTriples();
    expect(triples).toHaveLength(81);
    expectReplayHistories(triples);
  });

  it("covers all 196 ordered pairs of independent paragraph histories", () => {
    const triples = pairedParagraphHistories();
    expect(triples).toHaveLength(196);
    expectReplayHistories(triples);
  });

  it("covers 42 placements beside recognisably edited peer paragraphs", () => {
    const triples = gapPairingHistories();
    expect(triples).toHaveLength(42);
    expectReplayHistories(triples);
  });

  it("matches the exhaustive ordered pairing oracle on 420 small gaps", () => {
    const basis = [1, 2, 3].flatMap(alphabetWords);
    const peer = [1, 2, 3, 4].flatMap(alphabetWords);
    const triples = basis.flatMap((left) =>
      peer.map((right) => alignedHistory(left, right, false)),
    );
    expect(triples).toHaveLength(420);
    expectReplayHistories(triples);
  });

  it("matches the exhaustive exact-first oracle on 420 additional gaps", () => {
    const basis = [1, 2, 3].flatMap(alphabetWords);
    const peer = [1, 2, 3, 4].flatMap(alphabetWords);
    const triples = basis.flatMap((left) =>
      peer.map((right) => alignedHistory(left, right, true)),
    );
    expect(triples).toHaveLength(420);
    expectReplayHistories(triples);
  });

  it("only replaces uncontested deletions and persists a real empty paragraph", () => {
    const triples = deletionHistories();
    expect(triples).toHaveLength(9);
    expectReplayHistories(triples);
  });

  it("replays all 14 complementary deletion histories across two and three paragraphs", () => {
    const triples = [2, 3].flatMap(complementaryDeletions);
    expect(triples).toHaveLength(14);
    expectReplayHistories(triples);
  });

  it("retypes after raw Undo without preserving a replay-created blank", () => {
    const draft = ["draft", "Draft"] as const;
    const next = ["next", "Next"] as const;
    const realBlank = ["peer-blank", ""] as const;
    const history = {
      base: [draft],
      middle: [],
      local: [next],
      uncontested: ["draft"],
    };
    expectReplayHistories([
      {
        ...history,
        name: "raw Undo then retype",
        peer: [draft],
        expectedOrder: ["Next"],
      },
      {
        ...history,
        name: "raw Undo then retype beside a peer blank",
        peer: [realBlank, draft],
        expectedOrder: ["", "Next"],
      },
    ]);
  });

  it("retains the replay-created paragraph after a peer writes in it", () => {
    const draft: Body = [["draft", "Draft"]];
    const { successive } = authoredHistory(draft, [[], [["next", "Next"]]]);
    const authority = makeAuthority(draft);
    const work = new OwedBodyWork();
    try {
      const stageCut = (source: ArtifactBodyReplaySource) => {
        const staged = stage(authority, { source, sourceBinding, work });
        expect(staged.placedCarries).toHaveLength(1);
        expect(staged.update).not.toBeNull();
        apply(authority, staged.update);
      };
      stageCut(successive[0]);
      expect(bodyText(authority)).toEqual([""]);
      const blank = elementAt(authority, 0);
      blank.push([new Y.XmlText("Peer wrote here")]);
      stageCut(successive[1]);
      expect(elementAt(authority, 0)).toBe(blank);
      expect(bodyText(authority)).toEqual(["Peer wrote here", "Next"]);
    } finally {
      authority.destroy();
    }
  });

  it("keeps both authored variants beside their own peer in equal-size gaps", () => {
    expectReplayHistories([
      {
        name: "B",
        base: [
          ["one", "Draft"],
          ["two", "Draft details"],
        ],
        middle: [
          ["one", "Draft m"],
          ["two", "Draft details m"],
        ],
        local: [
          ["one", "Draft mine"],
          ["two", "Draft details mine"],
        ],
        peer: [
          ["one", "Overview"],
          ["two", "Draft details peer"],
        ],
        expectedOrder: [
          "Overview",
          "Draft mine",
          "Draft details peer",
          "Draft details mine",
        ],
      },
      {
        name: "A",
        base: [
          ["one", "shared first"],
          ["two", "shared second tail"],
          ["anchor", "anchor"],
        ],
        middle: [
          ["one", "shared first m"],
          ["two", "shared second tail m"],
          ["anchor", "anchor"],
        ],
        local: [
          ["one", "shared first mine"],
          ["two", "shared second tail mine"],
          ["anchor", "anchor"],
        ],
        peer: [
          ["one", "Peer rewrote first"],
          ["two", "shared second tail!"],
          ["anchor", "anchor"],
        ],
        expectedOrder: [
          "Peer rewrote first",
          "shared first mine",
          "shared second tail!",
          "shared second tail mine",
          "anchor",
        ],
      },
    ]);
  });

  it("keeps an unrelated introduction before the peer and authored draft", () => {
    expectReplayHistories([
      {
        name: "intro before edited Draft and anchored Tail",
        base: [
          ["draft", "Draft"],
          ["tail", "Tail"],
        ],
        middle: [
          ["draft", "Draft m"],
          ["tail", "Tail"],
        ],
        local: [
          ["draft", "Draft mine"],
          ["tail", "Tail"],
        ],
        peer: [
          ["intro", "New intro"],
          ["draft", "Draft peer"],
          ["tail", "Tail"],
        ],
        expectedOrder: ["New intro", "Draft peer", "Draft mine", "Tail"],
      },
    ]);
  });

  it("uses the earliest best match on a tie and keeps matches inside anchors", () => {
    const draft = {
      base: [["draft", "Draft"]] as const,
      middle: [["draft", "Draft m"]] as const,
      local: [["draft", "Draft mine"]] as const,
    };
    const tail = ["tail", "Tail"] as const;
    expectReplayHistories([
      {
        ...draft,
        name: "two later peer paragraphs tie",
        peer: [
          ["intro", "New intro"],
          ["draft", "Draft left"],
          ["two", "Draft right"],
        ],
        expectedOrder: ["New intro", "Draft left", "Draft mine", "Draft right"],
      },
      {
        name: "similarity lies beyond the unchanged tail",
        base: [...draft.base, tail],
        middle: [...draft.middle, tail],
        local: [...draft.local, tail],
        peer: [["draft", "New intro"], tail, ["extra", "Draft peer"]],
        expectedOrder: ["New intro", "Draft mine", "Tail", "Draft peer"],
      },
    ]);
  });

  it("falls back on zero shared Unicode code points", () => {
    expectReplayHistories([
      {
        name: "distinct emoji have no shared character",
        base: [["slot", "😀a"]],
        middle: [["slot", "my"]],
        local: [["slot", "my text"]],
        peer: [
          ["slot", "xyz"],
          ["extra", "😁z"],
        ],
        expectedOrder: ["xyz", "my text", "😁z"],
      },
    ]);
  });

  it("prefers exact content while retaining each paired peer paragraph's identity", () => {
    const draft = {
      base: [["draft", "Draft"]] as const,
      middle: [["draft", "Draft m"]] as const,
      local: [["draft", "Draft mine"]] as const,
      uncontested: ["draft"],
    };
    expectReplayHistories([
      {
        ...draft,
        name: "exact Draft after another peer paragraph",
        peer: [
          ["extra", "Overview"],
          ["draft", "Draft"],
        ],
        expectedOrder: ["Overview", "Draft mine"],
      },
      {
        ...draft,
        name: "unchanged positional paragraph and related extra",
        peer: [
          ["draft", "Draft"],
          ["extra", "Draft peer"],
        ],
        expectedOrder: ["Draft mine", "Draft peer"],
      },
      {
        name: "exact Draft and related Alpha after a peer addition",
        base: [
          ["alpha", "Alpha"],
          ["draft", "Draft"],
        ],
        middle: [
          ["alpha", "Alpha m"],
          ["draft", "Draft m"],
        ],
        local: [
          ["alpha", "Alpha mine"],
          ["draft", "Draft mine"],
        ],
        peer: [
          ["extra", "New"],
          ["alpha", "Alpha peer"],
          ["draft", "Draft"],
        ],
        uncontested: ["draft"],
        expectedOrder: ["New", "Alpha peer", "Alpha mine", "Draft mine"],
      },
      {
        name: "exact Hi beats a longer paragraph sharing its whole prefix",
        base: [["hi", "Hi"]],
        middle: [["hi", "Hi m"]],
        local: [["hi", "Hi mine"]],
        peer: [
          ["extra", "Hi there friend"],
          ["hi", "Hi"],
        ],
        uncontested: ["hi"],
        expectedOrder: ["Hi there friend", "Hi mine"],
      },
      {
        ...draft,
        name: "earliest duplicated exact Draft retains its identity",
        peer: [
          ["draft", "Draft"],
          ["extra", "Draft"],
        ],
        expectedOrder: ["Draft mine", "Draft"],
      },
    ]);
  });

  it("places a conflicting edit before unrelated peer additions", () => {
    expectReplayHistories([
      {
        name: "peer edit followed by a peer addition",
        base: [["slot", "red cat"]],
        middle: [["slot", "red f"]],
        local: [["slot", "red fox"]],
        peer: [
          ["slot", "rouge"],
          ["peer-addition", "dog"],
        ],
        expectedOrder: ["rouge", "red fox", "dog"],
      },
    ]);
  });

  it.each([
    {
      name: "finishes the authored paragraph beside a competing edit",
      peerText: "Peer changed slot",
      combinedText: ["Peer changed slot", final],
      successiveText: ["Peer changed slot", final],
      combinedWrite: true,
      firstWrite: true,
    },
    {
      name: "finishes the authored paragraph beside an independently equal endpoint",
      peerText: final,
      combinedText: [final],
      successiveText: [final, final],
      combinedWrite: false,
      firstWrite: true,
    },
    {
      name: "completes the matched paragraph after an earlier zero-byte peer match",
      peerText: first,
      combinedText: [first, final],
      successiveText: [final],
      combinedWrite: true,
      firstWrite: false,
    },
  ])(
    "$name",
    ({ peerText, combinedText, successiveText, combinedWrite, firstWrite }) => {
      const triple = { ...namedTriple, peer: [["slot", peerText] as const] };
      const { combined, successive } = sourceHistory(triple);
      const peer = [
        { slot: "slot", text: peerText, index: 0, actual: peerText },
      ];
      const one = runReplay(triple, [combined]);
      expect(one.texts).toEqual(combinedText);
      expect(one.peer).toEqual(peer);
      expect(one.placements).toEqual([{ placed: true, write: combinedWrite }]);
      const two = runReplay(triple, successive);
      expect(two.texts).toEqual(successiveText);
      expect(two.peer).toEqual([{ ...peer[0], actual: successiveText[0] }]);
      expect(two.placements).toEqual([
        { placed: true, write: firstWrite },
        { placed: true, write: true },
      ]);
    },
  );

  it("preserves a seed-proved peer match while other paragraphs write", () => {
    const base: Body = [
      ["left", "A"],
      ["right", "B"],
    ];
    const authority = makeAuthority([
      ["left", "A1"],
      ["right", "B"],
    ]);
    const work = new OwedBodyWork();
    const { successive } = authoredHistory(base, [
      [
        ["left", "A1"],
        ["right", "B1"],
      ],
      [
        ["left", "A1"],
        ["right", "B2"],
      ],
      [
        ["left", "A2"],
        ["right", "B2"],
      ],
      [
        ["left", "A3"],
        ["right", "B2"],
      ],
    ]);
    const applyCut = (source: ArtifactBodyReplaySource) => {
      const staged = stage(authority, { source, sourceBinding, work });
      expect(staged.placedCarries).toHaveLength(1);
      expect(staged.update).not.toBeNull();
      apply(authority, staged.update);
    };
    try {
      const peer = elementAt(authority, 0);
      const peerText = peer.get(0);
      const right = elementAt(authority, 1);
      applyCut(successive[0]);
      expect(bodyText(authority)).toEqual(["A1", "B1"]);
      applyCut(successive[1]);
      expect(bodyText(authority)).toEqual(["A1", "B2"]);
      applyCut(successive[2]);
      expect(bodyText(authority)).toEqual(["A2", "B2"]);
      applyCut(successive[3]);
      expect(bodyText(authority)).toEqual(["A3", "B2"]);
      expect(bodyElements(authority)).toEqual([peer, right]);
      expect(peer.get(0)).toBe(peerText);
    } finally {
      authority.destroy();
    }
  });

  it.each([
    {
      interval: "first captured edit",
      single: true,
      start: 0,
      end: 0,
      reads: 1,
      expected: ["L2", "R2"],
    },
    {
      interval: "both edits",
      single: false,
      start: 0,
      end: 1,
      reads: 1,
      expected: ["L2", "R2"],
    },
    {
      interval: "second edit",
      single: false,
      start: 1,
      end: 1,
      reads: 1,
      expected: ["L2", "R2"],
    },
    {
      interval: "later captured edit",
      single: true,
      start: 2,
      end: 2,
      reads: 0,
      expected: ["L2", "R2"],
    },
  ])(
    "credits the $interval interval only on its proved destination",
    ({ start, end, expected, single, reads }) => {
      const version = (left: string, right: string): Body => [
        ["left", left],
        ["right", right],
      ];
      const { successive } = authoredHistory(version("L", "R"), [
        version("L1", "R"),
        version("L1", "R1"),
        version("L2", "R2"),
      ]);
      const content = version("L1", "R1");
      const credited = makeAuthority(content);
      const independent = new Y.Doc();
      independent.clientID = 106;
      writeVersion(independent, [], content);
      const work = new OwedBodyWork();
      try {
        for (const authority of [credited, independent]) {
          for (const source of successive.slice(0, 2)) {
            const result = stage(authority, { source, sourceBinding, work });
            expect(result.placedCarries).toHaveLength(1);
            expect(result.update).toBeNull();
          }
        }
        const readBasis = vi.fn(() => successive[start].baseUpdate);
        const readEndpoint = vi.fn(() => successive[end].localUpdate);
        const interval = {
          ...successive[end],
          ...(single
            ? {
                rawUpdate: Y.diffUpdate(
                  successive[end].localUpdate,
                  Y.encodeStateVectorFromUpdate(successive[start].baseUpdate),
                ),
              }
            : {}),
          get baseUpdate() {
            return readBasis();
          },
          get localUpdate() {
            return readEndpoint();
          },
        };
        const snapshot = Y.snapshot(credited);
        work.creditArchive(sourceBinding, interval, snapshot);
        expect(readBasis).toHaveBeenCalledTimes(reads);
        expect(readEndpoint).toHaveBeenCalledTimes(reads);
        for (const authority of [credited, independent]) {
          const result = stage(authority, {
            source: successive[2],
            sourceBinding,
            work,
          });
          expect(result.placedCarries).toHaveLength(1);
          apply(authority, result.update);
        }
        expect(bodyText(credited)).toEqual(expected);
        expect(bodyText(independent)).toEqual(expected);
      } finally {
        credited.destroy();
        independent.destroy();
      }
    },
  );

  it("drops peer alignment when the source binding is released", () => {
    const triple = { ...namedTriple, peer: [["slot", first] as const] };
    const { successive } = sourceHistory(triple);
    const authority = makeAuthority(triple.peer);
    const work = new OwedBodyWork();
    try {
      const peer = elementAt(authority, 0);
      const matched = stage(authority, {
        source: successive[0],
        sourceBinding,
        work,
      });
      expect(matched.placedCarries).toHaveLength(1);
      expect(matched.update).toBeNull();
      expect(work.hasBinding(sourceBinding)).toBe(true);
      work.discard(sourceBinding);
      expect(work.hasBinding(sourceBinding)).toBe(false);
      const rebound = stage(authority, {
        source: successive[1],
        sourceBinding: "replacement-binding",
        work,
      });
      expect(rebound.placedCarries).toHaveLength(1);
      expect(rebound.update).not.toBeNull();
      apply(authority, rebound.update);
      expect(bodyText(authority)).toEqual([final]);
      expect(elementAt(authority, 0)).toBe(peer);
    } finally {
      authority.destroy();
    }
  });

  it("preserves a peer match behind an unrelated write in the same offer", () => {
    const base: Body = [
      ["left", "A"],
      ["right", "B"],
    ];
    const authority = makeAuthority([
      ["left", "A1"],
      ["right", "B"],
    ]);
    const candidate = new Y.Doc({ guid: authority.guid });
    const work = new OwedBodyWork();
    const { successive } = authoredHistory(base, [
      [
        ["left", "A"],
        ["right", "B1"],
      ],
      [
        ["left", "A1"],
        ["right", "B1"],
      ],
      [
        ["left", "A2"],
        ["right", "B1"],
      ],
    ]);
    try {
      const peer = elementAt(authority, 0);
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(authority));
      const staged = stageBodyCarries(
        artifactId,
        {
          candidate,
          authority: Y.snapshot(authority),
          attempt: new BodyCarryAttempt(),
        },
        successive.map((source) => ({ source, sourceBinding, work })),
      );
      expect(staged.placedCarries).toHaveLength(3);
      expect(staged.update).not.toBeNull();
      apply(authority, staged.update);
      expect(bodyText(authority)).toEqual(["A2", "B1"]);
      expect(elementAt(authority, 0)).toBe(peer);
    } finally {
      candidate.destroy();
      authority.destroy();
    }
  });

  it("retires each captured cut only after the covering write's current ACK", async () => {
    const authority = makeAuthority(namedTriple.peer);
    const writes: Uint8Array[] = [];
    const tier = createArtifactRoomTier({
      environment: createRendererRuntimeEnvironment(),
      session: {
        transportStatus: () => "open",
        permissionRole: () => "owner",
        writeGateRole: () => "owner",
        isWritableRole: () => true,
        hasFreshRootSnapshotForOpenCycle: () => true,
        canSendBodyWrites: () => true,
        degradedReason: () => null,
      },
      send: (request) => {
        if (request.kind === "room-update") writes.push(request.update);
        return { kind: "sent" };
      },
      onDivergenceChanged: () => undefined,
      isDisposed: () => false,
      budget: null,
    });
    try {
      const onCovered = vi.fn();
      const work = new OwedBodyWork();
      const { successive } = sourceHistory(namedTriple);
      const cuts = successive.map((source): RendererBodyCutRef => {
        const raw = Y.diffUpdate(
          source.localUpdate,
          Y.encodeStateVectorFromUpdate(source.baseUpdate),
        );
        const capture = captureRendererBodyCut(
          sourceGuid,
          source.includedLocalSequence,
          { update: source.baseUpdate, previous: null },
          raw,
        );
        return {
          artifactId,
          binding: sourceBinding,
          cutId: "cut-" + source.includedLocalSequence,
          attachment: "source-attachment",
          sequence: source.includedLocalSequence,
          capture: () => capture,
          isOwed: () => true,
          state: () => "recoverable",
          workerAttachment: () => null,
          retire: vi.fn(),
        };
      });
      const bodies = cuts.map((cut, index) => ({
        artifactId,
        cutId: cut.cutId,
        source: successive[index],
        rendererCuts: [cut],
      }));
      const captures = await Promise.all(
        cuts.map(async (cut, index) => {
          const origin = {
            pinBodyCarry: () => ({
              binding: sourceBinding,
              manifest: Promise.resolve({
                bodies: [bodies[index]],
                bodyComplete: true,
                complete: true,
              }),
              isBindingCurrent: () => true,
              isCurrent: () => true,
            }),
          };
          const result = await captureBodyProgress({
            work,
            artifactId,
            binding: "destination-binding",
            target,
            cuts: [cut],
            signal: new AbortController().signal,
            onCovered,
            getOrigin: () => origin,
            retainedSources: [origin],
            retireCoveredSource: vi.fn(),
          });
          if (result.kind !== "captured")
            throw new Error("Expected a captured cut");
          expect(result.placements).toHaveLength(1);
          return result;
        }),
      );
      const stageCut = (candidate: Y.Doc, index: number) =>
        stage(candidate, captures[index].placements[0]);
      const submit = (
        staged: StagedBodyCarryBatch<OpenEpicBodyCarryPlacement>,
        index: number,
      ) => {
        const settled = tier
          .acceptExternalCarry(
            {
              artifactId,
              docGuid: target.docGuid,
              binding: "destination-binding",
              target,
              generation: 1,
              update: staged.update,
              seedSnapshot: staged.seedSnapshot,
            },
            () => true,
          )
          .then((accepted) => {
            if (accepted) {
              for (const carry of staged.placedCarries) carry.covered();
              captures[index].covered();
            }
            return accepted;
          });
        // Fixture teardown can reject an outstanding offer after a failed assertion.
        void settled.catch(() => undefined);
        return settled;
      };
      const isOwed = (index: number) =>
        isUncoveredBodyCarry(work, sourceBinding, bodies[index]);
      const ack = (docGuid: string) =>
        tier.applyCoverage(
          artifactId,
          encodeDocStateVectorBase64(authority),
          docGuid,
          undefined,
        );

      tier.acquireSync(artifactId);
      tier.applySnapshot({
        artifactRoomId: artifactId,
        snapshotBytes: Y.encodeStateAsUpdate(authority),
        hostStateVectorBase64: encodeDocStateVectorBase64(authority),
        seed: "full",
        docGuid: target.docGuid,
      });
      const peer = elementAt(authority, 0);
      const cut1 = stageCut(authority, 0);
      expect(cut1.update).not.toBeNull();
      const settled1 = submit(cut1, 0);
      expect(writes).toHaveLength(1);
      Y.applyUpdate(authority, writes[0]);
      expect(bodyText(authority)).toEqual([final, first]);
      const translated = elementAt(authority, 1);

      const cut2 = stageCut(authority, 1);
      expect(
        cut2.update,
        "the peer's equal text cannot cover the unfinished authored paragraph",
      ).not.toBeNull();
      const settled2 = submit(cut2, 1);
      expect(writes).toHaveLength(1);
      expect(onCovered).not.toHaveBeenCalled();
      expect(bodies.map((_, index) => isOwed(index))).toEqual([true, true]);
      ack("superseded-guid");
      await Promise.resolve();
      expect(onCovered).not.toHaveBeenCalled();

      ack(target.docGuid);
      expect(await settled1).toBe(true);
      expect(onCovered).toHaveBeenCalledExactlyOnceWith([cuts[0]]);
      expect(bodies.map((_, index) => isOwed(index))).toEqual([false, true]);
      expect(writes).toHaveLength(2);
      expect(bodyText(authority)).toEqual([final, first]);

      Y.applyUpdate(authority, writes[1]);
      expect(bodyText(authority)).toEqual([final, final]);
      expect(elementAt(authority, 0)).toBe(peer);
      expect(elementAt(authority, 1)).toBe(translated);
      expect(onCovered).toHaveBeenCalledTimes(1);
      ack(target.docGuid);
      expect(await settled2).toBe(true);
      expect(onCovered.mock.calls).toEqual([[[cuts[0]]], [[cuts[1]]]]);
      expect(bodies.map((_, index) => isOwed(index))).toEqual([false, false]);
      expect(writes).toHaveLength(2);
    } finally {
      tier.dispose();
      authority.destroy();
    }
  });
});
