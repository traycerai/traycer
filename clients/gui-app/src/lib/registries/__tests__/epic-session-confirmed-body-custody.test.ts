import { expect, it, onTestFinished } from "vitest";
import { act, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
} from "@/lib/registries/test-support/successor-body-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { proveAcknowledgedArchive } from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";
import { ruleOnOutgoingBody } from "@/stores/epics/open-epic/runtime/held-window-rule";
import { snapshotContainsBodyUpdate } from "@/stores/epics/open-epic/runtime/body-update-coverage";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { AcknowledgedBodyCarry } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";
import {
  editAsTheEditor,
  hostWrittenBodyDoc,
  shownBody,
} from "@/stores/epics/open-epic/test-support/host-copy-after-stop";

const ARTIFACT = "spec-confirmed-body-custody";
const BODY = artifactBodyFragmentName(ARTIFACT);

function makeArchive(
  base: Y.Doc,
  local: Y.Doc,
  sequence: number,
): AcknowledgedBodyCarry {
  const baseUpdate = Y.encodeStateAsUpdate(base);
  const localUpdate = Y.encodeStateAsUpdate(local);
  const rawUpdate = Y.encodeStateAsUpdate(local, Y.encodeStateVector(base));
  return {
    artifactId: ARTIFACT,
    binding: "confirmed-binding",
    attachment: "confirmed-attachment",
    cutId: `confirmed-cut-${String(sequence)}`,
    publishedSeq: null,
    source: {
      sourceDocGuid: "confirmed-doc-guid",
      includedLocalSequence: sequence,
      baseUpdate,
      localUpdate,
      rawUpdate,
    },
  };
}

function outgoing(archive: AcknowledgedBodyCarry) {
  return {
    hostId: "same-computer",
    requirement: {
      artifactId: ARTIFACT,
      sourceDocGuid: archive.source.sourceDocGuid,
      receipt: null,
      coveredUpdate: archive.source.localUpdate,
      publishedSeq: null,
      offered: false,
    },
    confirmed: [archive],
  };
}

it("proves the archived update's item clocks and delete set after later divergent work", () => {
  const base = hostWrittenBodyDoc(ARTIFACT, 8101, {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "remove me" }] },
      { type: "paragraph", content: [{ type: "text", text: "authored base" }] },
    ],
  });
  onTestFinished(() => base.destroy());
  const local = new Y.Doc();
  onTestFinished(() => local.destroy());
  local.clientID = 8102;
  Y.applyUpdate(local, Y.encodeStateAsUpdate(base));
  const fragment = local.getXmlFragment(BODY);
  fragment.delete(0, 1);
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected paragraph after delete");
  const line = paragraph.get(0);
  if (!(line instanceof Y.XmlText)) throw new Error("expected authored text");
  line.insert(line.length, " confirmed");
  const archive = makeArchive(base, local, 1);
  const decoded = Y.decodeUpdate(archive.source.rawUpdate);
  expect(decoded.structs.length).toBeGreaterThan(0);
  expect(decoded.ds.clients.size).toBeGreaterThan(0);

  const destination = new Y.Doc();
  onTestFinished(() => destination.destroy());
  destination.clientID = 8103;
  Y.applyUpdate(destination, archive.source.localUpdate);
  const destinationBody = destination.getXmlFragment(BODY);
  const destinationLine = destinationBody.get(0);
  if (!(destinationLine instanceof Y.XmlElement))
    throw new Error("expected destination paragraph");
  const text = destinationLine.get(0);
  if (!(text instanceof Y.XmlText))
    throw new Error("expected destination paragraph text");
  text.insert(text.length, " later-divergence");
  const proof = proveAcknowledgedArchive(ARTIFACT, [archive], {
    update: Y.encodeStateAsUpdate(destination),
    receipt: undefined,
  });
  assertTestFixture(proof, "expected an archive proof");
  const covered = Y.decodeSnapshot(Y.encodeSnapshot(Y.snapshot(destination)));
  expect(snapshotContainsBodyUpdate(covered, archive.source.rawUpdate)).toBe(
    true,
  );
  expect(proof.cuts.get(archive.cutId)).toBe(true);
});

it.each([
  {
    kind: "unique authored paragraph",
    destination: ["unique", "sibling", "new peer"],
    expected: "proved",
  },
  {
    kind: "ambiguous duplicate paragraph",
    destination: ["duplicate", "duplicate", "sibling", "new peer"],
    expected: "unproved",
  },
  {
    kind: "missing corresponding paragraph",
    destination: ["sibling", "new peer"],
    expected: "unproved",
  },
] as const)(
  "uses exact structural history for $kind",
  ({ destination, expected }) => {
    const base = hostWrittenBodyDoc(ARTIFACT, 8201, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "center" },
          content: [
            { type: "text", text: "authored base", marks: [{ type: "bold" }] },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "unrelated sibling" }],
        },
      ],
    });
    onTestFinished(() => base.destroy());
    const local = new Y.Doc();
    onTestFinished(() => local.destroy());
    local.clientID = 8202;
    Y.applyUpdate(local, Y.encodeStateAsUpdate(base));
    editAsTheEditor(local.getXmlFragment(BODY), (doc) => ({
      ...doc,
      content: [
        {
          ...doc.content?.[0],
          content: [
            {
              type: "text",
              text: "authored edited",
              marks: [{ type: "bold" }],
            },
          ],
        },
        doc.content?.[1] ?? {
          type: "paragraph",
          content: [{ type: "text", text: "unrelated sibling" }],
        },
      ],
    }));
    const archive = makeArchive(base, local, 1);
    const exactBodyDoc = new Y.Doc();
    onTestFinished(() => exactBodyDoc.destroy());
    Y.applyUpdate(exactBodyDoc, archive.source.localUpdate);
    const authoredContent = shownBody(
      exactBodyDoc.getXmlFragment(BODY),
    ).content;
    assertTestFixture(
      authoredContent?.[0],
      "expected archived authored paragraph",
    );
    const siblingContent = authoredContent[1];
    assertTestFixture(siblingContent, "expected archived sibling paragraph");
    const peerContent = {
      type: "paragraph",
      content: [{ type: "text", text: "new peer" }],
    };
    let selected: typeof authoredContent;
    if (destination[0] === "unique") {
      selected = [authoredContent[0], siblingContent, peerContent];
    } else if (destination[0] === "duplicate") {
      selected = [
        authoredContent[0],
        authoredContent[0],
        siblingContent,
        peerContent,
      ];
    } else {
      selected = [siblingContent, peerContent];
    }
    const seed = hostWrittenBodyDoc(ARTIFACT, 8203, {
      ...shownBody(exactBodyDoc.getXmlFragment(BODY)),
      content: selected,
    });
    onTestFinished(() => seed.destroy());
    const ruling = ruleOnOutgoingBody({
      artifactId: ARTIFACT,
      onChain: false,
      outgoing: outgoing(archive),
      copy: {
        hostId: "successor-computer",
        update: Y.encodeStateAsUpdate(seed),
        receipt: undefined,
        publishedSeq: undefined,
        documentMinor: 5,
      },
    });
    const archiveProof = proveAcknowledgedArchive(ARTIFACT, [archive], {
      update: Y.encodeStateAsUpdate(seed),
      receipt: undefined,
    });
    expect.soft(ruling.kind).toBe(expected);
    expect
      .soft(archiveProof?.cuts.get(archive.cutId) === true)
      .toBe(expected === "proved");
  },
);

it("retains an inherited acknowledged cut across A to pool to A until its original clocks catch up", async () => {
  const name = "confirmed-cut-inherited-pool-return";
  const scenario = await openProofScenario({
    name,
    hosts: [COMPUTER_HOST_ID, POOL_HOST_ID, COMPUTER_HOST_ID].map((hostId) => ({
      hostId,
      minor: 5,
    })),
    seed: ["authored base"],
    seedPosition: undefined,
    openedByApp: new Map(),
  });
  const registry = __getOpenEpicRegistryForTests();
  const artifactId = scenario.artifactId;
  scenario.first.answerPosition = undefined;
  scenario.type("confirmed");
  await scenario.settle();
  const sourceHandle = registry.peek(`epic-${name}`);
  assertTestFixture(sourceHandle, "expected original computer handle");
  const acknowledged =
    sourceHandle.readAcknowledgedBodyCarry?.(artifactId) ?? [];
  expect(acknowledged).toHaveLength(1);
  const original = acknowledged[0];
  assertTestFixture(original, "expected acknowledged original cut");

  const poolSeed = new Y.Doc();
  poolSeed.clientID = 8301;
  onTestFinished(() => poolSeed.destroy());
  Y.applyUpdate(poolSeed, original.source.baseUpdate);

  const pool = await scenario.moveToNext({
    seed: poolSeed,
    seedPosition: undefined,
  });
  pool.answers = false;
  await scenario.settle();
  expect(scenario.tryType("offered")).toBe(true);
  await scenario.settle();

  const returnSeed = new Y.Doc();
  returnSeed.clientID = 8302;
  onTestFinished(() => returnSeed.destroy());
  Y.applyUpdate(returnSeed, original.source.baseUpdate);
  const returned = await scenario.moveToNext({
    seed: returnSeed,
    seedPosition: undefined,
    sameAs: scenario.first,
  });
  await scenario.settle();
  expect(returned.hostId).toBe(COMPUTER_HOST_ID);
  expect(pool.hostId).toBe(POOL_HOST_ID);
  expect(textOf(returned.doc, artifactId)).toEqual(["authored base"]);
  expect(scenario.shown()).toEqual(["authored base confirmed offered"]);
  expect(scenario.unsynced()).toBe(true);
  const activeHandle = registry.peek(`epic-${name}`);
  assertTestFixture(activeHandle, "expected active returned handle");
  expect(activeHandle).not.toBe(sourceHandle);
  expect(registry.heldArtifactBody(`epic-${name}`, artifactId)?.source).toBe(
    sourceHandle,
  );
  const currentAcknowledged =
    sourceHandle.readAcknowledgedBodyCarry?.(artifactId) ?? [];
  expect(currentAcknowledged.map((entry) => entry.cutId)).toContain(
    original.cutId,
  );
  expect(returned.received()).toHaveLength(0);

  returned.refresh((fragment) => {
    const doc = fragment.doc;
    assertTestFixture(doc, "expected returned body's Y.Doc");
    Y.applyUpdate(doc, original.source.rawUpdate);
  }, {});
  await scenario.settle();
  expect(scenario.shown()).toEqual(["authored base confirmed offered"]);
  expect(returned.received()).toHaveLength(1);
  expect(textOf(returned.doc, artifactId)).toEqual([
    "authored base confirmed offered",
  ]);
  expect(scenario.shown()).toEqual(["authored base confirmed offered"]);
  expect(registry.heldArtifactBody(`epic-${name}`, artifactId)).toBeNull();
});

it("waits for an unpositioned delete-only archive catch-up before releasing held custody", async () => {
  onTestFinished(prepareHeldBodyReleaseWorld());
  const name = "confirmed-delete-only-custody";
  const epicId = `epic-${name}`;
  const epoch = `${name}-authority`;
  const guid = `${name}-successor-body`;
  const rig = await openReleaseRig({
    name,
    paragraphs: ["removed source block", "authored paragraph"],
    minors: { pool: 5, computer: 5 },
    staysOnComputer: true,
  });
  const {
    artifactId,
    transportSpy: { sessions, workers },
  } = rig;
  const registry = __getOpenEpicRegistryForTests();
  const source = registry.peek(epicId);
  const outgoing = sessions[0];
  assertTestFixture(source, "expected outgoing editor");
  assertPoolTaskLanes(outgoing, "expected outgoing transport");

  await rig.type(edits.removeParagraph(0));
  await rig.sameComputerAnswers();
  const acknowledged = source.readAcknowledgedBodyCarry?.(artifactId) ?? [];
  const archive = acknowledged[0];
  assertTestFixture(archive, "expected acknowledged deletion archive");
  const deletion = Y.decodeUpdate(archive.source.rawUpdate);
  expect(deletion.structs).toHaveLength(0);
  expect(deletion.ds.clients.size).toBeGreaterThan(0);
  rig.sameComputerAway();
  await rig.type(edits.append(0, "unoffered editor input"));
  const owedCuts = source.readOwedBodyCuts?.(artifactId) ?? [];
  const owed = owedCuts[0];
  assertTestFixture(owed, "expected unoffered input owed independently");

  act(() => outgoing.status.onSnapshot(poolStatusLaneSnapshot(epoch), true));
  await waitFor(() =>
    assertPoolTaskLanes(sessions[1], "waiting for successor session"),
  );
  const candidate = sessions[1];
  const worker = workers[1];
  assertTestFixture(candidate, "expected successor transport");
  assertPoolTaskLanes(candidate, "expected successor transport lanes");
  assertTestFixture(worker, "expected successor worker");
  act(() => {
    candidate.status.onConnectionStatus("open", null, null, null);
    candidate.state.onConnectionStatus("open", null, null, null);
    candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    candidate.state.onSnapshot({
      ...poolStateLaneSnapshot(epoch, "Synthetic task"),
      artifactRecords: [
        {
          kind: "spec",
          id: artifactId,
          folderName: `${artifactId}-folder`,
          title: "Synthetic artifact",
          createdAt: 1000,
          updatedAt: 1000,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
    });
  });
  await waitFor(() => {
    assertTestFixture(registry.peek(epicId), "waiting for successor handle");
    expect(registry.peek(epicId)).not.toBe(source);
    expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);
  });
  const successor = registry.peek(epicId);
  assertTestFixture(successor, "expected successor handle");
  const findLane = () =>
    candidate.bodyLanes.find(
      (lane) => lane.artifactId === artifactId && !lane.closed,
    );
  await waitFor(() =>
    assertTestFixture(findLane(), "waiting for successor body lane"),
  );
  const lane = findLane();
  assertTestFixture(lane, "expected successor body lane");
  const server = new Y.Doc();
  onTestFinished(() => server.destroy());
  const saved = server.getXmlFragment(artifactBodyFragmentName(artifactId));
  Y.applyUpdate(server, archive.source.baseUpdate);
  const peer = new Y.XmlElement("paragraph");
  peer.insert(0, [new Y.XmlText("unrelated peer paragraph")]);
  saved.insert(saved.length, [peer]);
  const seed = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: epoch,
    artifactId,
    docGuid: guid,
    stateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (seed.kind !== "doc") throw new Error("expected seed frame");
  act(() => {
    lane.callbacks.onConnectionStatus("open", null, null, null);
    lane.callbacks.onDoc(seed, Y.encodeStateAsUpdate(server));
  });
  await waitFor(() =>
    expect(successor.getBodyTarget?.(artifactId)?.docGuid).toBe(guid),
  );
  await act(async () => worker.flush());
  expect(paragraphTexts(saved)).toEqual([
    "removed source block",
    "authored paragraph",
    "unrelated peer paragraph",
  ]);
  expect(lane.updates).toHaveLength(0);
  const currentArchive = source.readAcknowledgedBodyCarry?.(artifactId) ?? [];
  expect(currentArchive[0]?.cutId).toBe(archive.cutId);
  expect(owed.isOwed()).toBe(true);
  expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);
  expect(source.store.getState().displayedWriterByArtifactId[artifactId]).toBe(
    "writable",
  );

  const uncoveredVector = encodeDocStateVectorBase64(server);
  Y.applyUpdate(server, archive.source.rawUpdate);
  expect(encodeDocStateVectorBase64(server)).toBe(uncoveredVector);
  const catchUp = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docUpdate",
    hasBinaryPayload: true,
    authorityEpoch: epoch,
    artifactId,
    docGuid: guid,
  });
  if (catchUp.kind !== "docUpdate") throw new Error("expected catch-up frame");
  act(() => lane.callbacks.onDocUpdate(catchUp, archive.source.rawUpdate));
  await act(async () => worker.flush());
  expect(paragraphTexts(saved)).toEqual([
    "authored paragraph",
    "unrelated peer paragraph",
  ]);

  await waitFor(() => expect(lane.updates.length).toBeGreaterThan(0));
  for (const write of lane.updates) Y.applyUpdate(server, write.update);
  const ack = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    artifactId,
    docGuid: guid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(server),
  });
  if (ack.kind !== "docAck") throw new Error("expected write ACK");
  act(() => lane.callbacks.onDocAck(ack));
  await act(async () => worker.flush());
  await waitFor(() =>
    expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull(),
  );
  expect(paragraphTexts(saved)).toEqual([
    "authored paragraph unoffered editor input",
    "unrelated peer paragraph",
  ]);
  expect(owed.isOwed()).toBe(false);
});
