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

/** `n` keys typed at the end of one paragraph, captured as a held display's
 * carries are: sequential cuts with their authored cut ref, one work. */
function heldCarries(n: number) {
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
    t.insert(t.length, String.fromCharCode(97 + (index % 26)));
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
  readonly structs: readonly string[];
  readonly deletes: readonly string[];
}

/** Stage the same `n` carries on a fresh copy of the seed, in `chunks`. */
function stageInChunks(
  seedKind: Seed,
  n: number,
  chunks: readonly number[],
): Staged & { typed: string } {
  const { base, typed, carries } = heldCarries(n);
  const seed =
    seedKind === "rebuilt"
      ? withParagraph(doc(rebuiltSeedClient, null), "published words")
      : doc(nativeSeedClient, base);
  const candidate = doc(401, Y.encodeStateAsUpdate(seed));
  const batch = new BodyCarryBatch(
    artifactId,
    { candidate, authority: Y.snapshot(seed), attempt: new BodyCarryAttempt() },
    inspectBodyCarrySources(
      artifactId,
      carries.map(({ source }) => source),
    ).intervals,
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

/** Client ids are random: name each client by the order it first appears. */
function canonical(update: Uint8Array | null): Omit<Staged, "text" | "placed"> {
  if (update === null)
    return { newClients: 0, clocks: [], structs: [], deletes: [] };
  const decoded = Y.decodeUpdate(update);
  const ordinals = new Map<number, number>();
  const ordinal = (client: number) => {
    const known = ordinals.get(client);
    if (known !== undefined) return known;
    ordinals.set(client, ordinals.size);
    return ordinals.size - 1;
  };
  const structs = decoded.structs.map((struct) => {
    const content =
      struct instanceof Y.Item
        ? JSON.stringify(struct.content.getContent())
        : "gc";
    return `${ordinal(struct.id.client)}:${struct.id.clock}+${struct.length}=${content}`;
  });
  const deletes = [...decoded.ds.clients].flatMap(([client, items]) =>
    items.map((item) => `${ordinal(client)}:${item.clock}+${item.len}`),
  );
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  const fresh = [...sv].filter(
    ([client]) =>
      client !== writerClient &&
      client !== nativeSeedClient &&
      client !== rebuiltSeedClient,
  );
  return {
    newClients: fresh.length,
    clocks: fresh.map(([, clock]) => clock).sort((a, b) => a - b),
    structs,
    deletes,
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

for (const seed of ["rebuilt", "native"] as const)
  for (const n of [10, 30])
    for (const { label, chunks } of variants(n))
      it(`${n} keys staged ${label} on a ${seed} seed place as one stage does`, () => {
        const once = stageInChunks(seed, n, [n]);
        const stepped = stageInChunks(seed, n, chunks);
        expect(once.text).toBe(once.typed);
        expect(once.placed).toBe(n);
        expect(stepped.text).toBe(once.text);
        expect(stepped.placed).toBe(n);
        expect(stepped.newClients).toBe(once.newClients);
        expect(stepped.clocks).toEqual(once.clocks);
        expect(stepped.structs).toEqual(once.structs);
        expect(stepped.deletes).toEqual(once.deletes);
      });
