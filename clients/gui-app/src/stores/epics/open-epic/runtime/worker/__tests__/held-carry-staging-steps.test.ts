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
import { BodyCarryBatch } from "../stage-body-carries";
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
  return { base, typed: leaf(source).toJSON(), carries };
}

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
