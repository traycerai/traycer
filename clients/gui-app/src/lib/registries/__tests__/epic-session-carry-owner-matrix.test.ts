import { act } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  CALL_RESPONSE_PARSERS,
  isWorkerToMainFrame,
  type ArtifactBodyCarryManifest,
  type RuntimeWorkerCallRequest,
  type RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { encodeBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { OwedBodyWork } from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
import { captureRendererBodyCut } from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import { stageBodyCarries } from "@/stores/epics/open-epic/runtime/worker/stage-body-carries";
import * as replayModule from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

async function sendWorkerOnlyEdit(
  target: RuntimeWorkerLike,
  request: RuntimeWorkerCallRequest<"body/update">,
): Promise<RuntimeWorkerCallResponse<"body/update">> {
  const answer =
    Promise.withResolvers<RuntimeWorkerCallResponse<"body/update">>();
  const callId = 9_870_001;
  const receive = ({ data }: BridgeMessageEventLike) => {
    if (
      !isWorkerToMainFrame(data) ||
      data.frame !== "result" ||
      data.callId !== callId
    )
      return;
    const parsed =
      data.result.outcome === "ok"
        ? CALL_RESPONSE_PARSERS["body/update"](data.result.value)
        : null;
    if (parsed === null)
      answer.reject(new Error("expected a real worker admission"));
    else answer.resolve(parsed);
  };
  target.addEventListener("message", receive);
  try {
    act(() =>
      target.postMessage(
        { frame: "call", callId, call: { kind: "body/update", request } },
        [],
      ),
    );
    return await answer.promise;
  } finally {
    target.removeEventListener("message", receive);
  }
}

function added(
  bodies: ArtifactBodyCarryManifest["bodies"],
  inputs: ReadonlyMap<string, Uint8Array>,
): string[][] {
  return bodies.map(({ source }) => {
    const before = new Y.Doc();
    const after = new Y.Doc();
    try {
      Y.applyUpdate(before, source.baseUpdate);
      Y.applyUpdate(after, source.localUpdate);
      return [...inputs].flatMap(([key, update]) =>
        Y.snapshotContainsUpdate(Y.snapshot(after), update) &&
        !Y.snapshotContainsUpdate(Y.snapshot(before), update)
          ? [key]
          : [],
      );
    } finally {
      before.destroy();
      after.destroy();
    }
  });
}

async function openOwnerSource(name: string) {
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["alpha", "bravo", "charlie"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
  });
  const { artifactId } = rig;
  const source = registry.peek(epicId);
  const target = source?.getBodyTarget?.(artifactId);
  const binding = source?.getBodyWriteBinding?.();
  const worker = rig.transportSpy.workers.at(0);
  const runtime = worker?.composedRuntime();
  const lane = rig.transportSpy.sessions[0]?.bodyLanes.find(
    (body) => body.artifactId === artifactId && !body.closed,
  );
  assertTestFixture(source, "expected current source");
  assertTestFixture(target, "expected current source target");
  assertTestFixture(binding, "expected current source binding");
  assertTestFixture(worker, "expected source worker");
  assertTestFixture(runtime, "expected live source runtime");
  assertTestFixture(lane, "expected source lane");
  const seed = rig.saveSourceSeed(91);
  const authority = new Y.Doc();
  onTestFinished(() => authority.destroy());
  Y.applyUpdate(authority, seed.update);
  const acknowledge = async (wireIndex: number, position: number) => {
    const sent = lane.updates.at(wireIndex);
    assertTestFixture(sent, "expected a real wire frame");
    Y.applyUpdate(authority, sent.update);
    await act(async () => {
      lane.callbacks.onDocAck({
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: lane.authorityEpoch,
        artifactId,
        docGuid: target.docGuid,
        publishedSeq: position,
        coverageStateVectorBase64: encodeBase64(Y.encodeStateVector(authority)),
      });
      await worker.flush();
    });
    await rig.send();
  };
  const readWorker = () =>
    runtime.readArtifactBodyCarryManifest({ artifactId });
  const addInvisiblePeerHistory = async () => {
    const peer = new Y.Doc();
    try {
      Y.applyUpdate(peer, seed.update);
      const previous = Y.encodeStateVector(peer);
      const body = peer.getXmlFragment(artifactBodyFragmentName(artifactId));
      const lastBlock = body.get(2);
      const leaf =
        lastBlock instanceof Y.XmlElement ? lastBlock.get(0) : undefined;
      if (!(leaf instanceof Y.XmlText)) throw new Error("expected source text");
      peer.transact(() => {
        leaf.insert(0, "x");
        leaf.delete(0, 1);
      });
      await act(async () => {
        lane.callbacks.onDocUpdate(
          {
            kind: "docUpdate",
            hasBinaryPayload: true,
            authorityEpoch: lane.authorityEpoch,
            artifactId,
            docGuid: target.docGuid,
          },
          Y.encodeStateAsUpdate(peer, previous),
        );
        await worker.flush();
      });
      await rig.send();
    } finally {
      peer.destroy();
    }
  };
  const rollbackSeed = async () => {
    await act(async () => {
      lane.callbacks.onDoc(
        {
          kind: "doc",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId,
          docGuid: target.docGuid,
          publishedSeq: 91,
          stateVectorBase64: encodeBase64(
            Y.encodeStateVectorFromUpdate(seed.update),
          ),
        },
        seed.update,
      );
      await worker.flush();
    });
    await rig.send();
  };
  return {
    artifactId,
    epicId,
    registry,
    source,
    target,
    binding,
    worker,
    runtime,
    lane,
    seed,
    rig,
    acknowledge,
    readWorker,
    addInvisiblePeerHistory,
    rollbackSeed,
  };
}

it.each(["renderer-first", "worker-first"] as const)(
  "offers only worker-owned edits through a mixed source and partial ACK (%s)",
  async (order) => {
    const fixture = await openOwnerSource(order);
    const {
      artifactId,
      source,
      target,
      binding,
      worker,
      lane,
      seed,
      rig,
      acknowledge,
      readWorker,
    } = fixture;
    const inputs = new Map<string, Uint8Array>();
    const workerEdit = async () => {
      const doc = new Y.Doc();
      onTestFinished(() => doc.destroy());
      Y.applyUpdate(doc, seed.update);
      const before = Y.encodeStateVector(doc);
      edits.append(
        1,
        "worker",
      )(doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
      const update = Y.encodeStateAsUpdate(doc, before);
      inputs.set("worker", update);
      const answer = await sendWorkerOnlyEdit(worker.createWorker(), {
        docKey: artifactId,
        docGuid: target.docGuid,
        attachment: target.attachment,
        binding,
        localSequence: 31_001,
        update,
      });
      expect(answer.admission?.kind).toBe("worker-owned");
      await rig.send();
    };
    const rendererEdit = async () => {
      rig.typeWithoutSending(edits.append(0, "renderer"));
      await rig.send();
      const cut = source.readOwedBodyCuts?.(artifactId).at(0);
      const capture = cut?.capture();
      assertTestFixture(cut, "expected actual renderer ownership");
      assertTestFixture(
        capture,
        "expected the pretransaction basis and renderer delta",
      );
      inputs.set("renderer", capture.rawUpdate);
    };
    const rendererFirst = order === "renderer-first";
    await (rendererFirst ? rendererEdit() : workerEdit());
    const first = added(readWorker().bodies, inputs);
    await (rendererFirst ? workerEdit() : rendererEdit());
    const mixed = added(readWorker().bodies, inputs);
    expect(lane.updates).toHaveLength(1);
    await acknowledge(0, 92);
    const afterFirst = added(readWorker().bodies, inputs);
    expect(lane.updates).toHaveLength(2);
    await acknowledge(1, 93);
    const afterSecond = added(readWorker().bodies, inputs);
    expect(source.readOwedBodyCuts?.(artifactId)).toEqual([]);
    expect({ first, mixed, afterFirst, afterSecond }).toEqual({
      first: rendererFirst ? [] : [["worker"]],
      mixed: [["worker"]],
      afterFirst: rendererFirst ? [["worker"]] : [],
      afterSecond: [],
    });
  },
);

it("carries two same-display renderer identities separately after both source ACKs", async () => {
  const { artifactId, source, lane, rig, acknowledge, readWorker } =
    await openOwnerSource("renderer-ack-custody");
  rig.typeWithoutSending(edits.append(0, "first"));
  await rig.send();
  rig.typeWithoutSending(edits.append(2, "second"));
  await rig.send();
  const refs = source.readOwedBodyCuts?.(artifactId);
  assertTestFixture(refs, "expected renderer cuts");
  expect(refs).toHaveLength(2);
  const expected = refs.map(({ cutId, sequence }) => [cutId, sequence]);
  const readArchive = () =>
    source
      .readAcknowledgedBodyCarry?.(artifactId)
      .map(({ cutId, source }) => [cutId, source.includedLocalSequence]);
  expect(lane.updates).toHaveLength(1);
  await acknowledge(0, 92);
  const partial = readArchive();
  expect(source.readOwedBodyCuts?.(artifactId)).toEqual([refs[1]]);
  expect(lane.updates).toHaveLength(2);
  await acknowledge(1, 93);
  const full = readArchive();
  expect(source.readOwedBodyCuts?.(artifactId)).toEqual([]);
  expect(readWorker().bodies).toEqual([]);
  expect(partial).toEqual(expected.slice(0, 1));
  expect(full).toEqual(expected);
});

it("offers only the worker-owned delta through a same-GUID rollback and named regrant", async () => {
  const {
    artifactId,
    source,
    target,
    binding,
    worker,
    runtime,
    lane,
    seed,
    rig,
    readWorker,
    addInvisiblePeerHistory,
    rollbackSeed,
  } = await openOwnerSource("owner-named-rollback");
  await addInvisiblePeerHistory();
  rig.typeWithoutSending(edits.append(0, "renderer"));
  await rig.send();
  const ref = source.readOwedBodyCuts?.(artifactId).at(0);
  const renderer = ref?.capture();
  assertTestFixture(ref, "expected original renderer owner");
  assertTestFixture(renderer, "expected original renderer capture");
  const authored = new Y.Doc();
  onTestFinished(() => authored.destroy());
  Y.applyUpdate(authored, seed.update);
  const before = Y.encodeStateVector(authored);
  edits.append(
    1,
    "worker",
  )(authored.getXmlFragment(artifactBodyFragmentName(artifactId)));
  const update = Y.encodeStateAsUpdate(authored, before);
  const answer = await sendWorkerOnlyEdit(worker.createWorker(), {
    docKey: artifactId,
    docGuid: target.docGuid,
    attachment: target.attachment,
    binding,
    localSequence: 31_001,
    update,
  });
  expect(answer.admission?.kind).toBe("worker-owned");
  await rig.send();

  const observe = runtime.readArtifactBodyOwedSources.bind(runtime);
  const namedOffers: ArtifactBodyCarryManifest["bodies"][] = [];
  vi.spyOn(runtime, "readArtifactBodyOwedSources").mockImplementation((key) => {
    const sources = observe(key);
    if (key === artifactId && sources.length > 0) {
      namedOffers.push(
        sources.map((source) => ({ artifactId, cutId: source.cutId, source })),
      );
    }
    return sources;
  });
  const working = readWorker().bodies;
  const writesBeforeReseed = lane.updates.length;
  await rollbackSeed();
  const next = source.getDisplayedBodyTarget?.(artifactId);
  expect(next?.docGuid).toBe(target.docGuid);
  expect(next?.attachment).not.toBe(target.attachment);
  expect(rig.snapshot().shown).toEqual([
    "alpha renderer",
    "bravo worker",
    "charlie",
  ]);
  const reoffer = namedOffers.at(0);
  assertTestFixture(
    reoffer,
    "expected named grant to read original worker-owned edit",
  );
  const inputs = new Map([
    ["renderer", renderer.rawUpdate],
    ["worker", update],
  ]);
  expect(added(reoffer, inputs)).toEqual([["worker"]]);
  expect(reoffer.map(({ cutId }) => cutId)).toEqual(
    working.map(({ cutId }) => cutId),
  );

  const successorWrite = lane.updates.at(writesBeforeReseed);
  assertTestFixture(
    successorWrite,
    "expected the real replacement-attachment batch",
  );
  const authority = new Y.Doc();
  onTestFinished(() => authority.destroy());
  Y.applyUpdate(authority, seed.update);
  Y.applyUpdate(authority, successorWrite.update);
  expect(
    paragraphTexts(
      authority.getXmlFragment(artifactBodyFragmentName(artifactId)),
    ),
  ).toEqual(["alpha renderer", "bravo worker", "charlie"]);
});

it("places an earlier renderer insertion before a worker-only removal on named regrant", async () => {
  const {
    artifactId,
    source,
    target,
    binding,
    worker,
    runtime,
    lane,
    seed,
    rig,
    addInvisiblePeerHistory,
    rollbackSeed,
  } = await openOwnerSource("owner-worker-removes-renderer");
  await addInvisiblePeerHistory();
  rig.typeWithoutSending((body) => {
    const added = new Y.XmlElement("paragraph");
    added.insert(0, [new Y.XmlText("temporary")]);
    body.insert(1, [added]);
  });
  await rig.send();
  const [ref] = source.readOwedBodyCuts?.(artifactId) ?? [];
  assertTestFixture(ref, "expected original renderer insertion owner");
  expect(rig.snapshot().shown).toEqual([
    "alpha",
    "temporary",
    "bravo",
    "charlie",
  ]);

  const replica = runtime.encodeArtifactBodyColdState(artifactId);
  assertTestFixture(replica, "expected worker to hold the admitted paragraph");
  const authored = new Y.Doc();
  onTestFinished(() => authored.destroy());
  Y.applyUpdate(authored, replica.update);
  const before = Y.encodeStateVector(authored);
  const fragment = authored.getXmlFragment(
    artifactBodyFragmentName(artifactId),
  );
  expect(paragraphTexts(fragment)).toEqual([
    "alpha",
    "temporary",
    "bravo",
    "charlie",
  ]);
  fragment.delete(1, 1);
  const update = Y.encodeStateAsUpdate(authored, before);
  const answer = await sendWorkerOnlyEdit(worker.createWorker(), {
    docKey: artifactId,
    docGuid: target.docGuid,
    attachment: target.attachment,
    binding,
    localSequence: 31_001,
    update,
  });
  expect(answer.admission?.kind).toBe("worker-owned");
  await rig.send();

  const writesBeforeReseed = lane.updates.length;
  await rollbackSeed();
  const next = source.getDisplayedBodyTarget?.(artifactId);
  expect(next?.docGuid).toBe(target.docGuid);
  expect(next?.attachment).not.toBe(target.attachment);
  const authority = new Y.Doc();
  onTestFinished(() => authority.destroy());
  Y.applyUpdate(authority, seed.update);
  for (const { update } of lane.updates.slice(writesBeforeReseed))
    Y.applyUpdate(authority, update);
  const offered = paragraphTexts(
    authority.getXmlFragment(artifactBodyFragmentName(artifactId)),
  );
  expect(rig.snapshot().shown).toEqual(["alpha", "bravo", "charlie"]);
  expect(offered).toEqual(["alpha", "bravo", "charlie"]);
});

it("clears a backed-up worker owner on partial successor ACK while its renderer sibling stays owed", async () => {
  const {
    artifactId,
    epicId,
    registry,
    source,
    target,
    binding,
    worker,
    lane,
    seed,
    rig,
    readWorker,
    addInvisiblePeerHistory,
    rollbackSeed,
  } = await openOwnerSource("owner-partial-successor");
  await addInvisiblePeerHistory();
  const authored = new Y.Doc();
  onTestFinished(() => authored.destroy());
  Y.applyUpdate(authored, seed.update);
  const before = Y.encodeStateVector(authored);
  edits.append(
    1,
    "worker",
  )(authored.getXmlFragment(artifactBodyFragmentName(artifactId)));
  const update = Y.encodeStateAsUpdate(authored, before);
  expect(
    (
      await sendWorkerOnlyEdit(worker.createWorker(), {
        docKey: artifactId,
        docGuid: target.docGuid,
        attachment: target.attachment,
        binding,
        localSequence: 31_001,
        update,
      })
    ).admission?.kind,
  ).toBe("worker-owned");
  await rig.send();
  const [owner] = readWorker().bodies;
  assertTestFixture(owner.cutId, "expected exact worker owner");
  await rollbackSeed();
  expect(source.getDisplayedBodyTarget?.(artifactId)?.attachment).not.toBe(
    target.attachment,
  );
  expect(rig.snapshot().shown).toEqual(["alpha", "bravo worker", "charlie"]);
  expect(registry.hasBodyProgress(epicId, artifactId)).toBe(true);
  expect(readWorker().bodies.map(({ cutId }) => cutId)).toContain(owner.cutId);

  const metadata = new Y.Doc();
  onTestFinished(() => metadata.destroy());
  metadata.getMap("external-body-metadata").set("reader", true);
  await act(async () => {
    lane.callbacks.onDocUpdate(
      {
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId,
        docGuid: target.docGuid,
      },
      Y.encodeStateAsUpdate(metadata),
    );
    await worker.flush();
  });
  await rig.send();
  rig.typeWithoutSending(edits.append(2, "renderer"));
  await rig.send();
  const [ref] = source.readOwedBodyCuts?.(artifactId) ?? [];
  assertTestFixture(ref, "expected independent renderer sibling");

  rig.closeTile();
  rig.sameComputerAway();
  const peer = paragraphBodyDoc(
    artifactId,
    ["alpha", "bravo", "charlie"],
    44_002,
  );
  onTestFinished(() => peer.destroy());
  const pool = await rig.openPoolFromComputer({
    ...seed,
    update: Y.encodeStateAsUpdate(peer),
  });
  expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
  await pool.deliverSeed();
  await rig.send();
  expect(pool.writes()).toBe(1);
  await pool.acknowledgeWrites();
  await rig.send();
  const after = readWorker().bodies.map(({ cutId }) => cutId);
  expect(pool.saved()).toEqual(["alpha", "bravo worker", "charlie"]);
  expect(ref.isOwed()).toBe(true);
  expect(registry.bodyCarrySources(epicId)).toContain(source);
  expect(registry.bodyProgressForTests(epicId, artifactId)).toMatchObject({
    placing: false,
  });
  await rig.send();
  expect(pool.writes()).toBe(1);
  expect(after).toEqual([]);
});

const mixedOrders = [
  "RR",
  "RW",
  "WR",
  "WW",
  "RRR",
  "RRW",
  "RWR",
  "RWW",
  "WRR",
  "WRW",
  "WWR",
  "WWW",
];
const generatedOrders = mixedOrders.flatMap((owners) =>
  owners.length === 2
    ? [{ owners, ackBeforeThird: false }]
    : [
        { owners, ackBeforeThird: false },
        { owners, ackBeforeThird: true },
      ],
);

it.each(generatedOrders)(
  "offers each remaining owner exactly once for $owners (middle ACK $ackBeforeThird)",
  async ({ owners, ackBeforeThird }) => {
    const name = `owner-matrix-${owners.toLowerCase()}-${String(ackBeforeThird)}`;
    const {
      artifactId,
      source,
      target,
      binding,
      worker,
      lane,
      seed,
      rig,
      acknowledge,
      readWorker,
    } = await openOwnerSource(name);
    const inputs = new Map<string, Uint8Array>();
    const pending = new Set<string>();
    const renderedOwners = new Map<number, string>();
    const identities = new Map<string, string>();
    const observations: {
      readonly step: string;
      readonly expectedWorker: string[][];
      readonly offeredWorker: string[][];
      readonly expectedRenderer: string[];
      readonly offeredRenderer: string[];
    }[] = [];

    function record(step: string) {
      const entries = readWorker().bodies;
      const offeredWorker = added(entries, inputs);
      for (const [index, item] of entries.entries()) {
        const labels = offeredWorker[index];
        if (
          labels.length !== 1 ||
          labels[0][0] !== "W" ||
          item.cutId === undefined
        )
          continue;
        const key = labels[0];
        const previous = identities.get(key);
        if (previous === undefined) identities.set(key, item.cutId);
        else expect(item.cutId).toBe(previous);
      }
      const expectedWorker = [...pending]
        .filter((key) => key[0] === "W")
        .map((key) => [key]);
      const expectedRenderer = [...pending].filter((key) => key[0] === "R");
      const offeredRenderer = (source.readOwedBodyCuts?.(artifactId) ?? []).map(
        (ref) => renderedOwners.get(ref.sequence) ?? "unrecognized",
      );
      observations.push({
        step,
        expectedWorker,
        offeredWorker,
        expectedRenderer,
        offeredRenderer,
      });
    }

    async function add(index: number) {
      const owner = owners[index];
      const key = `${owner}${index + 1}`;
      const edit = edits.append(index, key);
      if (owner === "R") {
        rig.typeWithoutSending(edit);
        await rig.send();
        const ref = source.readOwedBodyCuts?.(artifactId).at(-1);
        const capture = ref?.capture();
        assertTestFixture(ref, "expected new renderer owner");
        assertTestFixture(capture, "expected captured renderer delta");
        inputs.set(key, capture.rawUpdate);
        renderedOwners.set(ref.sequence, key);
      } else {
        const authored = new Y.Doc();
        try {
          Y.applyUpdate(authored, seed.update);
          const before = Y.encodeStateVector(authored);
          edit(authored.getXmlFragment(artifactBodyFragmentName(artifactId)));
          const update = Y.encodeStateAsUpdate(authored, before);
          inputs.set(key, update);
          const answer = await sendWorkerOnlyEdit(worker.createWorker(), {
            docKey: artifactId,
            docGuid: target.docGuid,
            attachment: target.attachment,
            binding,
            localSequence: 31_001 + index,
            update,
          });
          expect(answer.admission?.kind).toBe("worker-owned");
        } finally {
          authored.destroy();
        }
        await rig.send();
      }
      pending.add(key);
      record(`ingress ${key}`);
    }

    async function cover(wireIndex: number, positions: number[]) {
      const batch = lane.updates.at(wireIndex);
      assertTestFixture(batch, "expected a submitted authority batch");
      const state = new Y.Doc();
      try {
        Y.applyUpdate(state, seed.update);
        for (const { update } of lane.updates.slice(0, wireIndex + 1))
          Y.applyUpdate(state, update);
        for (const index of positions) {
          const key = `${owners[index]}${index + 1}`;
          const update = inputs.get(key);
          assertTestFixture(update, "expected owner’s captured update");
          expect(Y.snapshotContainsUpdate(Y.snapshot(state), update)).toBe(
            true,
          );
          pending.delete(key);
        }
        for (const key of pending) {
          const update = inputs.get(key);
          assertTestFixture(update, "expected pending owner’s captured update");
          expect(Y.snapshotContainsUpdate(Y.snapshot(state), update)).toBe(
            false,
          );
        }
      } finally {
        state.destroy();
      }
      await acknowledge(wireIndex, 92 + wireIndex);
      record(`ACK ${wireIndex + 1}`);
    }

    await add(0);
    await add(1);
    if (owners.length === 3 && !ackBeforeThird) await add(2);
    expect(lane.updates).toHaveLength(1);
    await cover(0, [0]);
    if (ackBeforeThird) await add(2);
    await cover(1, owners.length === 3 && !ackBeforeThird ? [1, 2] : [1]);
    if (ackBeforeThird) await cover(2, [2]);
    const mismatches = observations.filter(
      ({ expectedWorker, offeredWorker, expectedRenderer, offeredRenderer }) =>
        JSON.stringify(expectedWorker) !== JSON.stringify(offeredWorker) ||
        JSON.stringify(expectedRenderer) !== JSON.stringify(offeredRenderer),
    );
    expect(mismatches).toEqual([]);
  },
);

const orderedOracleArtifact = "ordered-cut-oracle";
const orderedOracleBody = artifactBodyFragmentName(orderedOracleArtifact);
type OrderedOracleEdit = {
  readonly translated: boolean;
  readonly peerAfter: boolean;
};

function oracleParagraph(value: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(value)]);
  return node;
}

function oracleTextAt(doc: Y.Doc, index: number): Y.XmlText {
  const node = doc.getXmlFragment(orderedOracleBody).get(index);
  if (!(node instanceof Y.XmlElement)) throw new Error("expected paragraph");
  const text = node.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected paragraph text");
  return text;
}

function oracleBody(doc: Y.Doc): string[] {
  return doc
    .getXmlFragment(orderedOracleBody)
    .toArray()
    .map((_, index) => String(oracleTextAt(doc, index)));
}

function oracleUpdate(doc: Y.Doc, edit: () => void): Uint8Array {
  const vector = Y.encodeStateVector(doc);
  edit();
  return Y.encodeStateAsUpdate(doc, vector);
}

function expectedOrderedBody(edits: readonly OrderedOracleEdit[]): string[] {
  const result = ["alpha", "bravo", "charlie"];
  for (const [index, edit] of edits.entries()) {
    result[index] += `-${String(index + 1)}`;
    if (edit.peerAfter) result[2] = `peer-${result[2]}`;
  }
  return result;
}

function placeOrderedHistory(edits: readonly OrderedOracleEdit[]) {
  const seed = new Y.Doc({ guid: "ordered-target" });
  seed.clientID = 90_100;
  seed
    .getXmlFragment(orderedOracleBody)
    .insert(0, ["alpha", "bravo", "charlie"].map(oracleParagraph));
  const seedUpdate = Y.encodeStateAsUpdate(seed);
  const source = new Y.Doc({ guid: seed.guid });
  source.clientID = seed.clientID;
  Y.applyUpdate(source, seedUpdate);
  const target = new Y.Doc({ guid: seed.guid });
  Y.applyUpdate(target, seedUpdate);
  const work = new OwedBodyWork();
  const authoredUpdates: {
    readonly update: Uint8Array;
    readonly native: boolean;
  }[] = [];

  for (const [index, edit] of edits.entries()) {
    const author = edit.translated
      ? new Y.Doc({ guid: `ordered-fork-${String(index)}` })
      : source;
    if (edit.translated) {
      author.clientID = 91_000 + index;
      author
        .getXmlFragment(orderedOracleBody)
        .insert(0, oracleBody(source).map(oracleParagraph));
    }
    const before = Y.encodeStateAsUpdate(author);
    const raw = oracleUpdate(author, () =>
      oracleTextAt(author, index).insert(
        oracleTextAt(author, index).length,
        `-${String(index + 1)}`,
      ),
    );
    const cut = captureRendererBodyCut(
      author.guid,
      index + 1,
      { previous: null, update: before },
      raw,
    );
    if (edit.translated) author.destroy();

    const staged = stageBodyCarries(orderedOracleArtifact, target, [
      {
        source: cut,
        sourceBinding: "ordered-oracle-binding",
        work,
      },
    ]);
    expect(staged.unplacedCarries).toEqual([]);
    expect(staged.placedCarries).toHaveLength(1);
    if (staged.update !== null) Y.applyUpdate(target, staged.update);
    if (edit.translated && staged.update !== null)
      Y.applyUpdate(source, staged.update);
    authoredUpdates.push({ update: raw, native: !edit.translated });
    if (index < edits.length - 1) {
      if (edit.peerAfter) {
        const peerUpdate = oracleUpdate(target, () =>
          oracleTextAt(target, 2).insert(0, "peer-"),
        );
        Y.applyUpdate(source, peerUpdate);
      }
    }
    const reader = new Y.Doc({ guid: target.guid });
    Y.applyUpdate(reader, Y.encodeStateAsUpdate(target));
    expect(Y.equalSnapshots(Y.snapshot(reader), Y.snapshot(target))).toBe(true);
    reader.destroy();
  }

  const result = {
    actual: oracleBody(target),
    expected: expectedOrderedBody(edits),
    authoredUpdatesPresent: authoredUpdates.map(({ update }) =>
      Y.snapshotContainsUpdate(Y.snapshot(target), update),
    ),
    expectedNative: authoredUpdates.map(({ native }) => native),
  };
  seed.destroy();
  source.destroy();
  target.destroy();
  return result;
}

function oracleMasks(count: number): readonly number[] {
  return Array.from({ length: 1 << count }, (_, mask) => mask);
}

const orderedOracleCases = ([2, 3] as const).flatMap((count) =>
  oracleMasks(count).flatMap((translatedMask) =>
    oracleMasks(count - 1).map((peerMask) => ({
      count,
      edits: Array.from({ length: count }, (_, index): OrderedOracleEdit => ({
        translated: (translatedMask & (1 << index)) !== 0,
        peerAfter: (peerMask & (1 << index)) !== 0,
      })),
      translatedMask,
      peerMask,
    })),
  ),
);

describe("ordered native and translated captured edits", () => {
  it.each(orderedOracleCases)(
    "matches the independent body oracle for $count cuts (translated=$translatedMask, peer=$peerMask)",
    ({ edits }) => {
      const result = placeOrderedHistory(edits);
      expect(result.actual).toEqual(result.expected);
      expect(result.authoredUpdatesPresent).toEqual(result.expectedNative);
    },
  );
});

const deletionArtifact = "owner-matrix-identical-delete";

function identicalDeleteRaw(seedUpdate: Uint8Array): Uint8Array {
  const author = new Y.Doc();
  Y.applyUpdate(author, seedUpdate);
  const first = author
    .getXmlFragment(artifactBodyFragmentName(deletionArtifact))
    .get(0);
  if (!(first instanceof Y.XmlElement))
    throw new Error("expected first paragraph");
  const leaf = first.get(0);
  if (!(leaf instanceof Y.XmlText))
    throw new Error("expected first paragraph text");
  const start = String(leaf).indexOf(" old");
  if (start < 0) throw new Error("expected original deletion target");
  const vector = Y.encodeStateVector(author);
  leaf.delete(start, 4);
  const raw = Y.encodeStateAsUpdate(author, vector);
  author.destroy();
  return raw;
}

function makeDeleteCut(
  baseUpdate: Uint8Array,
  raw: Uint8Array,
  options: {
    readonly sourceGuid: string;
    readonly sequence: number;
    readonly invisibleClient: number | null;
  },
) {
  const { sourceGuid, sequence, invisibleClient } = options;
  const author = new Y.Doc({ guid: sourceGuid });
  author.clientID = invisibleClient ?? 92_000 + sequence;
  Y.applyUpdate(author, baseUpdate);
  if (invisibleClient !== null) {
    const invisible = author
      .getXmlFragment(artifactBodyFragmentName(deletionArtifact))
      .get(1);
    if (!(invisible instanceof Y.XmlElement))
      throw new Error("expected anchor");
    const leaf = invisible.get(0);
    if (!(leaf instanceof Y.XmlText)) throw new Error("expected anchor text");
    author.transact(() => {
      leaf.insert(0, "x");
      leaf.delete(0, 1);
    });
  }
  const base = Y.encodeStateAsUpdate(author);
  const source = captureRendererBodyCut(
    sourceGuid,
    sequence,
    { previous: null, update: base },
    raw,
  );
  author.destroy();
  return { source, raw, base };
}

function deletionTexts(doc: Y.Doc): string[] {
  return paragraphTexts(
    doc.getXmlFragment(artifactBodyFragmentName(deletionArtifact)),
  );
}

const deletionOwnerOrders = [
  { name: "native to native", owners: ["N", "N"] as const },
  { name: "translated to native", owners: ["T", "N"] as const },
  { name: "translated to translated", owners: ["T", "T"] as const },
];

const deletionControls = deletionOwnerOrders.flatMap((scenario) =>
  [false, true].map((fork) => ({ ...scenario, fork })),
);

interface DeleteObservation {
  readonly before: string[];
  readonly after: string[];
  readonly wrote: boolean;
}

function addForkPeer(target: Y.Doc, seedUpdate: Uint8Array): void {
  const peer = new Y.Doc({ guid: target.guid });
  Y.applyUpdate(peer, seedUpdate);
  peer.clientID = 93_002;
  const paragraph = peer
    .getXmlFragment(artifactBodyFragmentName(deletionArtifact))
    .get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected peer paragraph");
  const leaf = paragraph.get(0);
  if (!(leaf instanceof Y.XmlText)) throw new Error("expected peer text");
  leaf.insert(leaf.length, " peer");
  Y.applyUpdate(
    target,
    Y.encodeStateAsUpdate(peer, Y.encodeStateVectorFromUpdate(seedUpdate)),
  );
  peer.destroy();
}

function placeDuplicateDeletes(
  owners: readonly ["N" | "T", "N" | "T"],
  seedUpdate: Uint8Array,
  raw: Uint8Array,
  target: Y.Doc,
): {
  readonly observations: DeleteObservation[];
  readonly rawUpdates: Uint8Array[];
  readonly translations: number;
} {
  const work = new OwedBodyWork();
  const rawUpdates: Uint8Array[] = [];
  const observations: DeleteObservation[] = [];
  const translationSpy = vi.spyOn(replayModule, "stageArtifactBodyReplay");
  for (const [index, owner] of owners.entries()) {
    const basis =
      index > 0 && (owners[0] === "T" || owner === "T")
        ? Y.encodeStateAsUpdate(target)
        : seedUpdate;
    const captured = makeDeleteCut(basis, raw, {
      sourceGuid:
        owner === "N" ? target.guid : `translated-delete-${String(index)}`,
      sequence: index + 1,
      invisibleClient: owner === "T" ? 93_100 + index : null,
    });
    rawUpdates.push(captured.raw);
    const before = deletionTexts(target);
    const staged = stageBodyCarries(deletionArtifact, target, [
      {
        source: { ...captured.source, workerUpdate: captured.raw },
        sourceBinding: "identical-delete-binding",
        work,
      },
    ]);
    expect(staged.unplacedCarries).toEqual([]);
    expect(staged.placedCarries).toHaveLength(1);
    if (staged.update !== null) Y.applyUpdate(target, staged.update);
    observations.push({
      before,
      after: deletionTexts(target),
      wrote: staged.update !== null,
    });
  }
  const translations = translationSpy.mock.calls.length;
  translationSpy.mockRestore();
  return { observations, rawUpdates, translations };
}

function expectedDeleteTexts(
  owners: readonly ["N" | "T", "N" | "T"],
  fork: boolean,
): string[] {
  if (!fork) return ["hello", "anchor"];
  if (owners[0] === "T") return ["hello peer", "hello", "anchor"];
  return ["hello peer", "anchor"];
}

function expectedDeleteTranslations(
  owners: readonly ["N" | "T", "N" | "T"],
  fork: boolean,
): number {
  if (owners[0] === "N") return 0;
  if (owners[1] === "T" && fork) return 2;
  return 1;
}

it.each(deletionControls)(
  "retains duplicate delete context on $name (fork=$fork)",
  ({ owners, fork }) => {
    const seed = paragraphBodyDoc(
      deletionArtifact,
      ["hello old", "anchor"],
      93_001,
    );
    const seedUpdate = Y.encodeStateAsUpdate(seed);
    const raw = identicalDeleteRaw(seedUpdate);
    const target = new Y.Doc({ guid: seed.guid });
    Y.applyUpdate(target, seedUpdate);
    if (fork) addForkPeer(target, seedUpdate);

    const { observations, rawUpdates, translations } = placeDuplicateDeletes(
      owners,
      seedUpdate,
      raw,
      target,
    );
    const expected = expectedDeleteTexts(owners, fork);
    expect(rawUpdates[0]).toEqual(rawUpdates[1]);
    expect(translations).toBe(expectedDeleteTranslations(owners, fork));
    expect(observations[0]?.before).toEqual(
      fork ? ["hello old peer", "anchor"] : ["hello old", "anchor"],
    );
    expect(observations[1]?.before).toEqual(observations[0]?.after);
    if (owners[0] === "N" || (!fork && owners[1] === "T"))
      expect(observations[1]?.wrote).toBe(false);
    expect(observations[1]?.after).toEqual(expected);
    expect(deletionTexts(target)).toEqual(expected);
    seed.destroy();
    target.destroy();
  },
);
