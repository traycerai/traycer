// The held-edit pass cases: a run of N keys typed at the end of one paragraph,
// each key a renderer edit whose cut has a basis chain one frame longer than
// the previous key's. `defineHeldEditPassCases` registers them for the sizes
// a file runs: the push test at 20 and 100, the nightly measurement at 300.
// The file that calls it registers the counting mocks first.
import type { SessionRecords } from "../../session-records";
import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  captureRendererBodyCut,
  AcknowledgedBodyCutReader,
  type RendererBodyBasis,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { stageBodyObligation } from "../stage-artifact-body-replay";
import { OwedBodyWork, BodyCarryAttempt } from "../owed-body-work";
import { stageBodyCarries } from "../stage-body-carries";
import { measure, zero, type Counts } from "./held-edit-pass-counters";

const artifactId = "pass-artifact";
const bodyName = artifactBodyFragmentName(artifactId);
const guid = "pass-history";
const baseText = "lorem ipsum dolor sit amet ".repeat(80);
const writerClient = 101;
const nativeSeedClient = 201;
const rebuiltSeedClient = 202;

function doc(client: number, seed: Uint8Array | null): Y.Doc {
  const d = new Y.Doc({ guid });
  d.clientID = client;
  if (seed) Y.applyUpdate(d, seed);
  return d;
}

function textOf(d: Y.Doc): string {
  return d
    .getXmlFragment(bodyName)
    .toArray()
    .map((p) => (p instanceof Y.XmlElement ? p.toJSON() : ""))
    .join("|");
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

function heldTyping(n: number): Typing {
  const source = withParagraph(doc(writerClient, null), baseText);
  const baseState = Y.encodeStateAsUpdate(source);
  let chain: RendererBodyBasis = { update: baseState, previous: null };
  const edits = Array.from({ length: n }, (_, index) => {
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
    const typed = raw;
    chain = { update: typed, previous: basis };
    const cut: RendererBodyCutRef = {
      artifactId,
      binding: "binding",
      attachment: "old",
      cutId: `binding:${sequence}`,
      sequence,
      capture: () => captureRendererBodyCut(guid, sequence, basis, typed),
      captureWith: (reader) => reader.capture(guid, sequence, basis, typed),
      state: () => "recoverable",
      isOwed: () => true,
      workerAttachment: () => null,
      retire: () => {},
    };
    return {
      source: { docGuid: guid, attachment: "old" },
      sequence,
      update: typed,
      cut,
    };
  });
  return { source, baseState, edits };
}
interface Typing {
  readonly source: Y.Doc;
  readonly baseState: Uint8Array;
  readonly edits: {
    readonly source: { docGuid: string; attachment: string };
    readonly sequence: number;
    readonly update: Uint8Array;
    readonly cut: RendererBodyCutRef;
  }[];
}
/**
 * `prefixed`: a rebuilt copy that holds the first half of the held keys, on a
 * host that says so.
 */
type Seed = "native" | "rebuilt" | "prefixed";

function seedFor(kind: Seed, typing: Typing): Y.Doc {
  if (kind === "native") return doc(nativeSeedClient, typing.baseState);
  const landed =
    kind === "prefixed"
      ? Array.from({ length: typing.edits.length / 2 }, (_, index) =>
          String.fromCharCode(97 + (index % 26)),
        ).join("")
      : "";
  return withParagraph(doc(rebuiltSeedClient, null), baseText + landed);
}

/** What the host says of the document the keys were typed in. */
function recordsFor(kind: Seed, typing: Typing): SessionRecords | undefined {
  if (kind !== "prefixed") return undefined;
  const saved = doc(502, typing.baseState);
  for (const { update } of typing.edits.slice(0, typing.edits.length / 2))
    Y.applyUpdate(saved, update);
  return new Map([[guid, [Y.snapshot(saved)]]]);
}

function structIds(update: Uint8Array): string[] {
  return Y.decodeUpdate(update)
    .structs.map((s) => `${s.id.client}:${s.id.clock}`)
    .sort();
}

/** Writers in the staged update that are neither the typist nor the seed. */
function foreignClients(update: Uint8Array) {
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  return [...sv].filter(
    ([client]) =>
      client !== writerClient &&
      client !== nativeSeedClient &&
      client !== rebuiltSeedClient,
  );
}

interface Observed {
  counts: Counts;
  update: Uint8Array;
}

function checkResult(run: {
  typing: Typing;
  authority: Y.Doc;
  update: Uint8Array;
  kind: Seed;
  n: number;
  passes: number;
}) {
  const { typing, authority, update, kind, n, passes } = run;
  const served = doc(501, Y.encodeStateAsUpdate(authority));
  if (update.byteLength > 0) Y.applyUpdate(served, update);
  expect(served.store.pendingStructs).toBeNull();
  expect(served.store.pendingDs).toBeNull();
  const typed = textOf(typing.source);
  // Each key exactly once, in order.
  expect(textOf(served)).toBe(typed);
  const owed = kind === "prefixed" ? n - n / 2 : n;
  expect(typed.length).toBe(textOf(authority).length + owed);
  const foreign = foreignClients(update);
  if (kind === "native") expect(foreign).toHaveLength(0);
  else if (kind === "prefixed") {
    // The first half is already in the seed, so one Yjs client holds the rest.
    expect(foreign).toHaveLength(1);
    expect(foreign.reduce((keys, [, clock]) => keys + clock, 0)).toBe(
      n - n / 2,
    );
  } else {
    // One Yjs client per staging pass, holding every key once.
    expect(foreign).toHaveLength(passes);
    expect(foreign.reduce((keys, [, clock]) => keys + clock, 0)).toBe(n);
  }
}

function install(
  typing: Typing,
  kind: Seed,
  work: InstanceType<typeof OwedBodyWork>,
): Observed & { authority: Y.Doc; fresh: Y.Doc } {
  const authority = seedFor(kind, typing);
  const fresh = doc(401, Y.encodeStateAsUpdate(authority));
  const records = recordsFor(kind, typing);
  const { value, counts: observed } = measure(() =>
    stageBodyObligation({
      key: artifactId,
      fresh,
      work,
      binding: "binding",
      authority: Y.snapshot(authority),
      sources: [],
      edits: typing.edits,
      target: { docGuid: guid, attachment: "fresh", hold: "fresh-hold" },
      previous: null,
      records,
    }),
  );
  if (value === null) throw new Error("nothing staged");
  expect(fresh.store.pendingStructs).toBeNull();
  expect(fresh.store.pendingDs).toBeNull();
  return { counts: observed, update: value.update, authority, fresh };
}

function carries(
  work: InstanceType<typeof OwedBodyWork>,
  edits: Typing["edits"],
) {
  const reader = new AcknowledgedBodyCutReader();
  return edits.map(({ cut }) => {
    const captured = cut.captureWith?.(reader) ?? cut.capture();
    if (!captured) throw new Error("cut");
    return { work, sourceBinding: cut.binding, source: captured };
  });
}

function carry(typing: Typing, kind: Seed, retained: boolean) {
  const authority = seedFor(kind, typing);
  const fresh = doc(401, Y.encodeStateAsUpdate(authority));
  const records = recordsFor(kind, typing);
  const work = new OwedBodyWork();
  const half = typing.edits.length / 2;
  const batches = retained
    ? [typing.edits.slice(0, half), typing.edits.slice(half)]
    : [typing.edits];
  const updates: Uint8Array[] = [];
  const total = zero();
  for (const edits of batches) {
    const attempt = new BodyCarryAttempt();
    const batch = carries(work, edits);
    const { value, counts: observed } = measure(() =>
      stageBodyCarries(
        artifactId,
        {
          candidate: fresh,
          authority: Y.snapshot(authority),
          attempt,
          records,
        },
        batch,
      ),
    );
    expect(value.unplacedCarries).toHaveLength(0);
    if (value.update !== null) updates.push(value.update);
    // The binding now retains these writes: the next batch places per edit.
    attempt.offered();
    for (const key of Object.keys(total) as (keyof Counts)[])
      total[key] += observed[key];
  }
  return { counts: total, update: Y.mergeUpdates(updates), authority };
}

/** Absolute bound: Q(N) <= c * N + slack. The constants are the per-key counts
 * observed after the change at N = 300, which the nightly measurement runs
 * (native: 1 merge call and input, 13 merged bytes, 3 to 4 snapshots, 16 to
 * 24 containment checks; rebuilt: 2 merge calls, 3 to 3.5 inputs, 54 to 63
 * merged bytes, 5 to 5.5 snapshots), with about 1.5x headroom. */
interface Limits {
  mergeCalls: number;
  mergeInputs: number;
  mergeInBytes: number;
  snapshots: number;
  containment: number | null;
}
const nativeLimits: Limits = {
  mergeCalls: 2,
  mergeInputs: 2,
  mergeInBytes: 20,
  snapshots: 6,
  containment: 36,
};
// The rebuilt seed's correspondence list is still quadratic, so only the
// containment count is recorded there.
const rebuiltLimits: Limits = {
  mergeCalls: 3,
  mergeInputs: 5,
  mergeInBytes: 95,
  snapshots: 8,
  containment: null,
};
const slack = 20;

/**
 * Linear growth keeps each count per key the same at every size; quadratic
 * growth multiplies it by 5 from 20 to 100 keys and by 3 from 100 to 300.
 * Per key, a count may grow by at most 6/5 from one size to the next: 6x from
 * 20 to 100 keys and 3.6x from 100 to 300. The check multiplies integers, so
 * the bound is exact.
 */
const growth = { numerator: 6, denominator: 5 };

function assertLinear(
  label: string,
  sizes: readonly number[],
  by: Record<number, Counts>,
  limits: Limits,
) {
  for (const key of Object.keys(limits) as (keyof Limits)[]) {
    const limit = limits[key];
    if (limit === null) continue;
    for (const [index, small] of sizes.entries()) {
      const large = sizes.at(index + 1);
      if (large !== undefined)
        expect
          .soft(
            by[large][key] * small * growth.denominator,
            `${label} ${key} per key: ${String(by[large][key])} / ${String(large)} against 6/5 of ${String(by[small][key])} / ${String(small)}`,
          )
          .toBeLessThanOrEqual(by[small][key] * large * growth.numerator);
    }
    for (const n of sizes)
      expect
        .soft(by[n][key], `${label} ${key} at ${String(n)}`)
        .toBeLessThanOrEqual(limit * n + slack);
  }
}

/**
 * Each staging pass writes its translations under a random 32-bit Yjs client
 * id, drawn from `crypto.getRandomValues`, and the id's varint takes 1 to 5
 * bytes wherever a struct names it. Two sizes measured under ids of different
 * widths differ per key by the width alone. Every draw here is a distinct id
 * of one width, so merged bytes are exact; `drawIds` sets the ids a case needs.
 */
let idDraws: MockInstance<Crypto["getRandomValues"]> | null = null;

function drawIds(next: () => number): void {
  idDraws?.mockImplementation((array) => {
    if (array instanceof Uint32Array)
      for (let index = 0; index < array.length; index++) array[index] = next();
    return array;
  });
}

function drawDistinctFiveByteIds(): void {
  let id = 0xf000_0000;
  drawIds(() => id++);
}

export function defineHeldEditPassCases(all: readonly number[]): void {
  beforeEach(() => {
    idDraws = vi.spyOn(crypto, "getRandomValues");
    drawDistinctFiveByteIds();
  });
  afterEach(() => {
    idDraws?.mockRestore();
    idDraws = null;
  });
  // The prefixed seed runs up to 100 keys, also in the nightly measure.
  const sizesFor = (kind: Seed) =>
    kind === "prefixed" ? all.filter((n) => n <= 100) : all;
  for (const kind of ["native", "rebuilt", "prefixed"] as const) {
    const limits = kind === "native" ? nativeLimits : rebuiltLimits;
    const sizes = sizesFor(kind);

    it(`install on a ${kind} seed is linear and writes every key once`, () => {
      const by: Record<number, Counts> = {};
      for (const n of sizes) {
        const typing = heldTyping(n);
        const run = install(typing, kind, new OwedBodyWork());
        by[n] = run.counts;
        checkResult({
          typing,
          authority: run.authority,
          update: run.update,
          kind,
          n,
          passes: 1,
        });
      }
      assertLinear(`install ${kind}`, sizes, by, limits);
    });

    for (const retained of [false, true]) {
      it(`carry on a ${kind} seed${retained ? " after the binding retains writes" : ""} is linear and writes every key once`, () => {
        const by: Record<number, Counts> = {};
        for (const n of sizes) {
          const typing = heldTyping(n);
          const run = carry(typing, kind, retained);
          by[n] = run.counts;
          checkResult({
            typing,
            authority: run.authority,
            update: run.update,
            kind,
            n,
            passes: retained ? 2 : 1,
          });
        }
        assertLinear(
          `carry ${kind}${retained ? " retained" : ""}`,
          sizes,
          by,
          limits,
        );
      });
    }

    it(`a repeat install on a ${kind} seed is linear and keeps the first pass's ids`, () => {
      const by: Record<number, Counts> = {};
      for (const n of sizes) {
        const typing = heldTyping(n);
        const work = new OwedBodyWork();
        const first = install(typing, kind, work);
        const second = install(typing, kind, work);
        by[n] = second.counts;
        checkResult({
          typing,
          authority: second.authority,
          update: second.update,
          kind,
          n,
          passes: 1,
        });
        expect(structIds(second.update)).toEqual(structIds(first.update));
      }
      assertLinear(`repeat ${kind}`, sizes, by, limits);
    });
  }

  for (const kind of ["native", "rebuilt", "prefixed"] as const) {
    const sizes = sizesFor(kind);
    it(`the install on a ${kind} seed visits each earlier write a fixed number of times`, () => {
      for (const n of sizes) {
        const run = install(heldTyping(n), kind, new OwedBodyWork());
        // Before this pass every key visited every earlier write: n(n-1)/2.
        expect(run.counts.visits, `visits at ${n}`).toBeLessThanOrEqual(2 * n);
        // On a rebuilt seed each write is still one visit; `canReuse` makes two
        // containment checks in it, so the count is 2(n-1) for n-1 visits.
        if (kind !== "prefixed")
          expect(run.counts.visits, `visits at ${n}`).toBe(
            kind === "native" ? n - 1 : 2 * (n - 1),
          );
      }
    });

    for (const retained of [false, true])
      it(`the carry on a ${kind} seed${retained ? " after the binding retains writes" : ""} visits at most two predecessors per key`, () => {
        for (const n of sizes) {
          const run = carry(heldTyping(n), kind, retained);
          expect(run.counts.visits, `visits at ${n}`).toBeLessThanOrEqual(
            2 * n,
          );
        }
      });
  }

  // The gate once measured the 20-key pass under a 3-byte id and the 100-key
  // pass under a 5-byte id: 840 and 5394 bytes, 42.0 and 53.9 per key.
  it("carry bytes on a rebuilt seed differ per key only by the id's width", () => {
    const threeByte = 0x10_0000;
    const fiveByte = 0xf000_0000;
    const measureFrom = (first: Record<number, number>) => {
      const by: Record<number, Counts> = {};
      for (const n of [20, 100]) {
        let id = first[n];
        drawIds(() => id++);
        by[n] = carry(heldTyping(n), "rebuilt", false).counts;
      }
      return by;
    };
    const three = measureFrom({ 20: threeByte, 100: threeByte });
    const five = measureFrom({ 20: fiveByte, 100: fiveByte });
    const mixed = measureFrom({ 20: threeByte, 100: fiveByte });
    // Under one width the bytes per key meet the bound like every other count.
    assertLinear("carry rebuilt, 3-byte ids", [20, 100], three, rebuiltLimits);
    assertLinear("carry rebuilt, 5-byte ids", [20, 100], five, rebuiltLimits);
    // Each pass's bytes follow its own id's width, and nothing else does.
    for (const n of [20, 100]) {
      const width = n === 20 ? three : five;
      expect(mixed[n]).toEqual(width[n]);
      expect({ ...three[n], mergeInBytes: 0 }).toEqual({
        ...five[n],
        mergeInBytes: 0,
      });
      expect(three[n].mergeInBytes).toBeLessThan(five[n].mergeInBytes);
    }
    // So a 3-byte draw at 20 keys against a 5-byte draw at 100 keys breaks a
    // bound that holds for either width alone.
    expect(mixed[100].mergeInBytes).toBeGreaterThan(6 * mixed[20].mergeInBytes);
  });
}
