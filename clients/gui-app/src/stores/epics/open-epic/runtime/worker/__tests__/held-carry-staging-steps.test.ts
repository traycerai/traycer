// Staging a held run in steps places it as one stage of every carry would:
// the same text, the same new clients with the same clocks, the same structs.
import { expect, it } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  AcknowledgedBodyCutReader,
  type RendererBodyBasis,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { BodyCarryAttempt, OwedBodyWork } from "../owed-body-work";
import {
  BodyCarryBatch,
  extendBodyCarryBatch,
  stageBodyCarries,
  tryHeldDeletion,
} from "../stage-body-carries";
import { NO_SESSION_RECORDS, type SessionRecords } from "../../session-records";
import { inspectBodyCarrySources } from "../body-carry-source-reader";

const artifactId = "steps-artifact";
const bodyName = artifactBodyFragmentName(artifactId);
const guid = "steps-history";
const writerClient = 101;
const nativeSeedClient = 201;
const rebuiltSeedClient = 202;

function doc(client: number, seed: Uint8Array | null): Y.Doc {
  const d = new Y.Doc({ guid });
  d.clientID = client;
  if (seed) Y.applyUpdate(d, seed);
  return d;
}

function withParagraph(d: Y.Doc, text: string): Y.Doc {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  d.getXmlFragment(bodyName).insert(0, [p]);
  return d;
}

function leaf(d: Y.Doc): Y.XmlText {
  const p = d.getXmlFragment(bodyName).get(0);
  if (!(p instanceof Y.XmlElement)) throw new Error("paragraph");
  const t = p.get(0);
  if (!(t instanceof Y.XmlText)) throw new Error("text");
  return t;
}

/** `n` steps at the end of one paragraph, each a typed character or "<" for a
 * backspace, captured as a held display's carries are: sequential cuts with
 * their authored cut ref, one work. */
function heldCarries(n: number, script: readonly string[] | null) {
  const source = withParagraph(doc(writerClient, null), "published words");
  const base = Y.encodeStateAsUpdate(source);
  let chain: RendererBodyBasis = { update: base, previous: null };
  const cuts: RendererBodyCutRef[] = [];
  for (let index = 0; index < n; index++) {
    const sequence = index + 1;
    const basis = chain;
    let raw: Uint8Array = new Uint8Array();
    const record = (u: Uint8Array) => {
      raw = u;
    };
    source.on("update", record);
    const t = leaf(source);
    const step = script?.[index] ?? String.fromCharCode(97 + (index % 26));
    if (step === "<") t.delete(t.length - 1, 1);
    else t.insert(t.length, step);
    source.off("update", record);
    const update = raw;
    chain = { update, previous: basis };
    cuts.push({
      artifactId,
      binding: "binding",
      attachment: "old",
      cutId: `binding:${sequence}`,
      sequence,
      readHeld: () => ({ docGuid: guid, basis, update }),
      capture: () => null,
      captureWith: (reader) => reader.capture(guid, sequence, basis, update),
      state: () => "recoverable",
      isOwed: () => true,
      workerAttachment: () => null,
      retire: () => {},
    });
  }
  const reader = new AcknowledgedBodyCutReader();
  const work = new OwedBodyWork();
  const carries = cuts.map((cut) => {
    const captured = reader.captureCut(cut);
    if (captured === null) throw new Error("capture");
    return { work, sourceBinding: "binding", source: captured, authored: cut };
  });
  return { base, source, typed: leaf(source).toJSON(), carries };
}

it("skips speculative replay for typing, but checks a deletion even at the end", () => {
  const typed = Array<string>(1100).fill("a");
  const { carries } = heldCarries(typed.length + 1, [...typed, "<"]);
  const records: SessionRecords = new Map([[guid, []]]);
  let replays = 0;
  const replay = () => ++replays;
  tryHeldDeletion(records, carries.slice(0, -1), replay);
  tryHeldDeletion(new Map([[guid, [Y.emptySnapshot]]]), carries, replay);
  expect(replays).toBe(0);
  tryHeldDeletion(records, carries, replay);
  expect(replays).toBe(1);
});

it("skips a backlog too large for one statement unless earlier deletes could bridge it", () => {
  const count = 1100;
  const {
    carries: [template],
  } = heldCarries(1, null);
  const source = withParagraph(doc(writerClient, null), "ab".repeat(count));
  const text = leaf(source);
  const updates: Uint8Array[] = [];
  source.on("update", (update: Uint8Array) => updates.push(update));
  for (let i = count - 1; i >= 0; i--) text.delete(2 * i, 1);
  const carries = updates.map((update, index) => ({
    ...template,
    source: {
      ...template.source,
      includedLocalSequence: index + 1,
      rawUpdate: update,
    },
    authored: {
      ...template.authored,
      readHeld: () => ({
        docGuid: guid,
        basis: { previous: null, update: template.source.baseUpdate },
        update,
      }),
    },
  }));
  const records: SessionRecords = new Map([
    [guid, []],
    ["second", []],
  ]);
  let replays = 0;
  const replay = () => ++replays;
  tryHeldDeletion(records, carries, replay);
  expect(replays).toBe(0);
  const split = carries.map((carry, index) =>
    index < count / 2
      ? carry
      : {
          ...carry,
          source: { ...carry.source, sourceDocGuid: "second" },
        },
  );
  tryHeldDeletion(records, split, replay);
  expect(replays).toBe(1);
  text.delete(0, count);
  template.work.noteTyped(
    "binding",
    { ...template.source, includedLocalSequence: 0 },
    updates[count],
  );
  tryHeldDeletion(records, carries, replay);
  expect(replays).toBe(2);
  source.destroy();
});

type Seed = "native" | "rebuilt";

interface Staged {
  readonly text: string;
  readonly placed: number;
  readonly newClients: number;
  readonly clocks: readonly number[];
  /** One description per client, sorted: its structs and its deletes. */
  readonly clients: readonly string[];
}

/** Stage the same `n` carries on a fresh copy of the seed, in `chunks`. */
function stageInChunks(
  seedKind: Seed,
  chunks: readonly number[],
  script: readonly string[] | null,
): Staged & { typed: string } {
  const n = chunks.reduce((sum, size) => sum + size, 0);
  const { base, typed, carries } = heldCarries(n, script);
  const seed =
    seedKind === "rebuilt"
      ? withParagraph(doc(rebuiltSeedClient, null), "published words")
      : doc(nativeSeedClient, base);
  const candidate = doc(401, Y.encodeStateAsUpdate(seed));
  const authority = Y.snapshot(seed);
  const batch = new BodyCarryBatch(
    artifactId,
    { candidate, authority, attempt: new BodyCarryAttempt() },
    inspectBodyCarrySources(
      artifactId,
      carries.map(({ source }) => source),
    ).intervals,
    authority,
  );
  let at = 0;
  for (const size of chunks) {
    batch.stage(carries.slice(at, at + size));
    at += size;
  }
  const result = batch.result();
  const served = doc(501, Y.encodeStateAsUpdate(seed));
  if (result.update !== null) Y.applyUpdate(served, result.update);
  expect(served.store.pendingStructs).toBeNull();
  expect(served.store.pendingDs).toBeNull();
  return {
    ...canonical(result.update),
    typed,
    text: leaf(served).toJSON(),
    placed: result.placedCarries.length,
  };
}

/**
 * `place` refuses a carry the candidate cannot hold, here a candidate with
 * pending structs: a later key's structs reached it before the key they
 * follow. The first stage then reports that carry unplaced, and extending a
 * batch with it reports "partial". Nothing is sent, so the next attempt
 * stages every owed key again on a clean candidate.
 */
it("reports a carry the candidate cannot hold as unplaced, and an extension with it as partial", () => {
  const { base, source, carries } = heldCarries(3, null);
  const seed = doc(nativeSeedClient, base);
  const candidate = doc(401, Y.encodeStateAsUpdate(seed));
  const authority = Y.snapshot(seed);
  const attempt = new BodyCarryAttempt();
  const batch = new BodyCarryBatch(
    artifactId,
    { candidate, authority, attempt },
    inspectBodyCarrySources(
      artifactId,
      carries.map(({ source: cut }) => cut),
    ).intervals,
    authority,
  );
  batch.stage([carries[0]]);
  expect(batch.result().placedCarries).toEqual([carries[0]]);

  const afterB = doc(303, base);
  Y.applyUpdate(afterB, carries[0].source.localUpdate);
  Y.applyUpdate(afterB, carries[1].source.localUpdate);
  Y.applyUpdate(
    candidate,
    Y.encodeStateAsUpdate(source, Y.encodeStateVector(afterB)),
  );
  expect(candidate.store.pendingStructs).not.toBeNull();
  const firstStage = stageBodyCarries(
    artifactId,
    { candidate, authority, attempt },
    [carries[1]],
  );
  expect(firstStage.unplacedCarries).toEqual([carries[1]]);

  expect(
    extendBodyCarryBatch(artifactId, batch, [carries[0]], [carries[1]]),
  ).toBe("partial");
  const left = batch.result();
  expect(left.unplacedCarries).toContain(carries[1]);
  expect(left.placedCarries).not.toContain(carries[1]);

  const retry = stageBodyCarries(
    artifactId,
    {
      candidate: doc(402, Y.encodeStateAsUpdate(seed)),
      authority,
      attempt: new BodyCarryAttempt(),
    },
    [carries[0], carries[1]],
  );
  expect(retry.placedCarries).toEqual([carries[0], carries[1]]);
  const retried = doc(502, base);
  if (retry.update !== null) Y.applyUpdate(retried, retry.update);
  expect(retried.getXmlFragment(bodyName).toJSON()).toBe(
    "<paragraph>published wordsab</paragraph>",
  );
});

it.each([false, true])(
  "keeps the authored line after a skipped deletion (split after backspace: %s)",
  (split) => {
    const { carries } = heldCarries(2, ["<", " held"]);
    const seed = withParagraph(
      doc(rebuiltSeedClient, null),
      "peer published words",
    );
    const candidate = new Y.Doc({ guid: "served" });
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(seed));
    const authority = Y.snapshot(seed);
    const batch = new BodyCarryBatch(
      artifactId,
      {
        candidate,
        authority,
        attempt: new BodyCarryAttempt(),
        records: NO_SESSION_RECORDS,
      },
      inspectBodyCarrySources(
        artifactId,
        carries.map(({ source }) => source),
      ).intervals,
      authority,
    );
    if (split) {
      batch.stage([carries[0]]);
      expect(batch.extends([carries[1]])).toBe(true);
      batch.stage([carries[1]]);
    } else batch.stage(carries);
    const result = batch.result();
    expect(result.placedCarries).toHaveLength(2);
    if (result.update !== null) Y.applyUpdate(seed, result.update);
    expect(seed.getXmlFragment(bodyName).toJSON()).toBe(
      "<paragraph>peer published words</paragraph><paragraph>published word held</paragraph>",
    );
  },
);

it("starts over where the next key deletes a held one no server told of", () => {
  const { carries } = heldCarries(3, ["a", "b", "<"]);
  const [a, b, backspace] = carries;
  const seed = withParagraph(doc(rebuiltSeedClient, null), "published words");
  const authority = Y.snapshot(seed);
  function heldTwo(records: SessionRecords) {
    const candidate = new Y.Doc({ guid: "served" });
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(seed));
    const batch = new BodyCarryBatch(
      artifactId,
      { candidate, authority, attempt: new BodyCarryAttempt(), records },
      inspectBodyCarrySources(
        artifactId,
        carries.map(({ source }) => source),
      ).intervals,
      authority,
    );
    batch.stage([a, b]);
    return batch;
  }
  expect(heldTwo(NO_SESSION_RECORDS).extends([backspace])).toBe(false);
  const nothingArrived = new Map([[guid, [Y.emptySnapshot]]]);
  expect(heldTwo(nothingArrived).extends([backspace])).toBe(true);

  const candidate = new Y.Doc({ guid: "served" });
  Y.applyUpdate(candidate, Y.encodeStateAsUpdate(seed));
  const attempt = new BodyCarryAttempt();
  stageBodyCarries(artifactId, { candidate, authority, attempt }, carries);
  expect(leaf(candidate).toJSON()).toBe("published wordsa");
});

it("starts over where the next key deletes a letter no held edit typed", () => {
  const { carries } = heldCarries(3, ["a", "<", "<"]);
  const seed = withParagraph(doc(rebuiltSeedClient, null), "published words");
  const authority = Y.snapshot(seed);
  function heldTwo(records: SessionRecords) {
    const candidate = new Y.Doc({ guid: "served" });
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(seed));
    const batch = new BodyCarryBatch(
      artifactId,
      { candidate, authority, attempt: new BodyCarryAttempt(), records },
      inspectBodyCarrySources(
        artifactId,
        carries.map(({ source }) => source),
      ).intervals,
      authority,
    );
    batch.stage(carries.slice(0, 2));
    return batch;
  }
  expect(heldTwo(NO_SESSION_RECORDS).extends([carries[2]])).toBe(false);
  const nothingArrived = new Map([[guid, [Y.emptySnapshot]]]);
  expect(heldTwo(nothingArrived).extends([carries[2]])).toBe(true);
});

/**
 * Client ids are random and Yjs orders clients by id, so nothing here depends
 * on the order clients appear in: each client is described by its own sorted
 * structs and deletes, and the descriptions are sorted.
 */
function canonical(update: Uint8Array | null): Omit<Staged, "text" | "placed"> {
  if (update === null) return { newClients: 0, clocks: [], clients: [] };
  const decoded = Y.decodeUpdate(update);
  const structs = new Map<number, string[]>();
  for (const struct of decoded.structs) {
    const content =
      struct instanceof Y.Item
        ? JSON.stringify(struct.content.getContent())
        : "gc";
    const list = structs.get(struct.id.client) ?? [];
    list.push(`${struct.id.clock}+${struct.length}=${content}`);
    structs.set(struct.id.client, list);
  }
  const deletes = new Map<number, string[]>();
  for (const [client, items] of decoded.ds.clients)
    deletes.set(
      client,
      items.map((item) => `${item.clock}+${item.len}`),
    );
  const clients = [...new Set([...structs.keys(), ...deletes.keys()])]
    .map((client) => {
      const own = [...(structs.get(client) ?? [])].sort().join(",");
      const dropped = [...(deletes.get(client) ?? [])].sort().join(",");
      return `structs[${own}] deletes[${dropped}]`;
    })
    .sort();
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  const fresh = [...sv].filter(
    ([client]) =>
      client !== writerClient &&
      client !== nativeSeedClient &&
      client !== rebuiltSeedClient,
  );
  return {
    newClients: fresh.length,
    clocks: fresh.map(([, clock]) => clock).sort((x, y) => x - y),
    clients,
  };
}

const variants = (
  n: number,
): readonly { label: string; chunks: number[] }[] => [
  ...(n === 10
    ? [
        { label: "3+7", chunks: [3, 7] },
        { label: "1+9", chunks: [1, 9] },
      ]
    : [
        { label: "10+20", chunks: [10, 20] },
        { label: "1+29", chunks: [1, 29] },
      ]),
  { label: "per key", chunks: Array.from({ length: n }, () => 1) },
];

function expectSameAsOnce(
  stepped: Staged,
  once: Staged & { typed: string },
  n: number,
) {
  expect(once.text).toBe(once.typed);
  expect(once.placed).toBe(n);
  expect(stepped.text).toBe(once.text);
  expect(stepped.placed).toBe(n);
  expect(stepped.newClients).toBe(once.newClients);
  expect(stepped.clocks).toEqual(once.clocks);
  expect(stepped.clients).toEqual(once.clients);
}

for (const seed of ["rebuilt", "native"] as const)
  for (const n of [10, 30])
    for (const { label, chunks } of variants(n))
      it(`${n} keys staged ${label} on a ${seed} seed place as one stage does`, () => {
        const once = stageInChunks(seed, [n], null);
        expectSameAsOnce(stageInChunks(seed, chunks, null), once, n);
      });

const scripts: Record<string, readonly string[]> = {
  "a backspace at the start": ["<", "a", "b", "c", "d", "e", "f", "g"],
  "a backspace in the middle": ["a", "b", "c", "<", "d", "e", "f", "g"],
  "a backspace at the end": ["a", "b", "c", "d", "e", "f", "g", "<"],
  "two backspaces in a row": ["a", "b", "c", "d", "e", "<", "<", "f"],
  "a delete and a retype": ["a", "b", "<", "<", "x", "y", "<", "z"],
};

for (const seed of ["rebuilt", "native"] as const)
  for (const [name, script] of Object.entries(scripts))
    for (const { label, chunks } of [
      { label: "3+5", chunks: [3, 5] },
      { label: "per key", chunks: Array.from({ length: 8 }, () => 1) },
    ])
      it(`${name}, staged ${label} on a ${seed} seed, places as one stage does`, () => {
        const once = stageInChunks(seed, [8], script);
        const stepped = stageInChunks(seed, chunks, script);
        expectSameAsOnce(stepped, once, 8);
      });
