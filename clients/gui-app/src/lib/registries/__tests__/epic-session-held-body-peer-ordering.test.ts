import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const seed = ["anchor", "alpha", "bravo"];
const local = ["new", "anchor", "alpha local-a", "bravo local-b"];
const merged = ["new", "anchor", "alpha local-a", "PEER bravo local-b"];
const peerClientId = 6001;

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

function insert(
  fragment: Y.XmlFragment,
  paragraphIndex: number,
  offset: number,
  text: string,
): void {
  const paragraph = fragment.get(paragraphIndex);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected paragraph");
  const leaf = paragraph.get(0);
  if (!(leaf instanceof Y.XmlText)) throw new Error("expected paragraph text");
  leaf.insert(offset, text);
}

function release(deliver: (() => void) | undefined): void {
  if (deliver === undefined) throw new Error("expected a held bridge frame");
  deliver();
}

function interceptCarry(artifactId: string, peerDelivery: "hold" | "forward") {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  if (spawn === null) throw new Error("expected the rig worker factory");

  const prepared: { attempt?: string; deliver?: () => void } = {};
  const peer: { deliver?: () => void } = {};
  const commits: (string | undefined)[] = [];
  const writes: Uint8Array[] = [];
  const cancels: (string | undefined)[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepares = new Map<number, string | undefined>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const request = message.call.request;
          if (request.admission === "prepare") {
            prepares.set(message.callId, request.attemptId);
            if (request.update !== null) writes.push(request.update.slice());
          }
          if (request.admission === "commit") commits.push(request.attemptId);
          if (request.admission === "cancel") cancels.push(request.attemptId);
        }
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event) => {
          const frame = event.data;
          if (isWorkerToMainFrame(frame)) {
            if (frame.frame === "result" && prepares.has(frame.callId)) {
              const attempt = prepares.get(frame.callId);
              prepares.delete(frame.callId);
              if (
                prepared.deliver === undefined &&
                frame.result.outcome === "ok" &&
                "admitted" in frame.result.value &&
                frame.result.value.admitted
              ) {
                prepared.attempt = attempt;
                prepared.deliver = () => listener(event);
                return;
              }
            }
            if (
              peerDelivery === "hold" &&
              peer.deliver === undefined &&
              frame.frame === "event" &&
              frame.event.kind === "body/doc-in" &&
              frame.event.docKey === artifactId &&
              Y.decodeUpdate(frame.event.update).structs.some(
                (item) => item.id.client === peerClientId,
              )
            ) {
              peer.deliver = () => listener(event);
              return;
            }
          }
          listener(event);
        });
      },
    };
  });

  return { prepared, peer, commits, cancels, writes };
}

async function openPeerCarry(name: string, peerDelivery: "hold" | "forward") {
  const rig = await openReleaseRig({
    name,
    paragraphs: seed,
    staysOnComputer: false,
    minors: { pool: 7, computer: 7 },
  });
  rig.typeWithoutSending((root) => {
    if (root.doc === null) throw new Error("expected source editor doc");
    root.doc.transact(() => {
      edits.insertParagraph(0, "new")(root);
      edits.append(2, "local-a")(root);
      edits.append(3, "local-b")(root);
    });
  });
  await rig.send();
  await rig.poolAnswers(72, 0);
  rig.serversRecordWhatArrived("answered");

  const bridge = interceptCarry(rig.artifactId, peerDelivery);
  let successor: OpenEpicStoreHandle | undefined;
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: seed,
    position: 71,
    afterSeedBeforeReact: (handle) => {
      successor = handle;
    },
  });
  await rig.computerEdits(() => {}, 72, "now");
  await vi.waitFor(async () => {
    await rig.drive();
    expect(bridge.prepared.deliver).toBeTypeOf("function");
  });
  expect(bridge.prepared.attempt).toEqual(expect.any(String));
  expect(bridge.commits).toEqual([]);
  const { held, shown } = rig.snapshot();
  expect(held).not.toBeNull();
  expect(shown).toEqual(local);

  const renderer = (): Y.XmlFragment => {
    const fragment = successor?.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    if (fragment === null || fragment === undefined)
      throw new Error("expected successor renderer body");
    return fragment;
  };
  const oldSuccessor = renderer().doc;
  if (oldSuccessor === null) throw new Error("expected successor renderer doc");
  expect(paragraphTexts(renderer())).toEqual(seed);

  const peer = new Y.Doc();
  peer.clientID = peerClientId;
  onTestFinished(() => peer.destroy());
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(oldSuccessor));
  const oldVector = Y.encodeStateVector(peer);
  const typeOnPeer = async () => {
    const fragment = peer.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(paragraphTexts(fragment)).toEqual(seed);
    insert(fragment, 2, 0, "PEER ");
    const update = Y.encodeStateAsUpdate(peer, oldVector);
    await rig.computerEdits(
      (root) => {
        if (root.doc === null) throw new Error("expected served doc");
        Y.applyUpdate(root.doc, update);
      },
      73,
      "now",
    );
  };

  return { rig, bridge, renderer, typeOnPeer };
}

it("preserves the peer key when the worker is ahead of the committing renderer", async () => {
  const { rig, bridge, renderer, typeOnPeer } = await openPeerCarry(
    "held-peer-worker-first",
    "hold",
  );

  await typeOnPeer();
  // The worker emits body/doc-in after integrating the peer update.
  expect(bridge.peer.deliver).toBeTypeOf("function");
  expect(paragraphTexts(renderer())).toEqual(seed);
  expect(bridge.commits).toEqual([]);

  release(bridge.prepared.deliver);
  await vi.waitFor(async () => {
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({ held: null, shown: local });
  });
  expect(bridge.commits).toEqual([expect.any(String)]);
  expect(rig.computerSaved()).toEqual(merged);

  release(bridge.peer.deliver);
  await rig.reaches({ order: "exact", text: merged });
}, 10_000);

it("merges a peer key typed against the old successor after the commit posts", async () => {
  const { rig, bridge, typeOnPeer } = await openPeerCarry(
    "held-peer-after-commit",
    "forward",
  );

  release(bridge.prepared.deliver);
  await rig.reaches({ order: "exact", text: local });
  expect(bridge.commits).toEqual([expect.any(String)]);

  await typeOnPeer();
  await rig.reaches({ order: "exact", text: merged });
}, 10_000);

it("restages when the renderer receives the peer key before the prepare reply", async () => {
  const { rig, bridge, renderer, typeOnPeer } = await openPeerCarry(
    "held-peer-renderer-first",
    "forward",
  );

  await typeOnPeer();
  expect(paragraphTexts(renderer())).toEqual(["anchor", "alpha", "PEER bravo"]);
  expect(rig.snapshot().held).not.toBeNull();
  expect(bridge.commits).toEqual([]);

  release(bridge.prepared.deliver);
  await vi.waitFor(async () => {
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  });
  const { computer, shown } = rig.snapshot();
  expect(shown).toEqual(computer);
  expect(computer).toEqual([
    "new",
    "anchor",
    "alpha local-a",
    "PEER bravo local-b",
  ]);
  expect(bridge.writes).toHaveLength(2);
  expect(bridge.writes[1]).not.toEqual(bridge.writes[0]);
  expect(bridge.cancels).toEqual([bridge.prepared.attempt]);
  expect(bridge.commits).toEqual([expect.any(String)]);
  expect(bridge.commits).not.toContain(bridge.prepared.attempt);
}, 10_000);

// The acknowledged source prefix is the base for later typing in either
// paragraph. A peer can edit that paragraph or its unchanged neighbour.
function acknowledgedPrefixCases() {
  const cases = [];
  for (const paragraphs of [["base"], ["left", "right"]]) {
    for (const localIndex of paragraphs.keys()) {
      for (const peerIndex of paragraphs.keys()) {
        for (const order of ["peer first", "carry first"] as const) {
          const name =
            paragraphs.length === 1
              ? order
              : `${order}, local ${localIndex}, peer ${peerIndex}`;
          cases.push({ name, order, paragraphs, localIndex, peerIndex });
        }
      }
    }
  }
  return cases;
}

it.each(acknowledgedPrefixCases())(
  "places a key typed during the hold in the unique equal successor paragraph ($name)",
  async ({ name, order, paragraphs, localIndex, peerIndex }) => {
    const rig = await openReleaseRig({
      name: `unique-paragraph-${name.replaceAll(" ", "-")}`,
      paragraphs,
      staysOnComputer: false,
      minors: { pool: 7, computer: 7 },
    });
    const saved = paragraphs.map((text, i) =>
      i === localIndex ? `${text} saved` : text,
    );
    const authored = saved.map((text, i) =>
      i === localIndex ? `${text} local` : text,
    );
    await rig.type(edits.append(localIndex, "saved"));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    const bridge = interceptCarry(rig.artifactId, "forward");
    await rig.computerSeeds({ paragraphs, position: 71 });
    expect(rig.snapshot().held).not.toBeNull();
    await rig.type(edits.append(localIndex, "local"));
    await rig.computerEdits(edits.append(localIndex, "saved"), 72, "now");

    const peer = new Y.Doc();
    onTestFinished(() => peer.destroy());
    peer.clientID = peerClientId;
    Y.applyUpdate(peer, rig.computerSavedUpdate());
    const fragment = peer.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(paragraphTexts(fragment)).toEqual(saved);
    const beforePeer = Y.encodeStateVector(peer);
    insert(fragment, peerIndex, 0, "PEER ");
    const peerEdit = edits.applyUpdate(Y.encodeStateAsUpdate(peer, beforePeer));

    await rig.computerEdits(() => {}, 72, "now");
    await vi.waitFor(() =>
      expect(bridge.prepared.deliver).toBeTypeOf("function"),
    );
    expect(bridge.commits).toEqual([]);
    if (order === "peer first") await rig.computerEdits(peerEdit, 73, "now");
    release(bridge.prepared.deliver);
    if (order === "carry first") {
      await rig.reaches({ text: authored, order: "exact" });
      await rig.computerEdits(peerEdit, 73, "now");
    }
    // No server says what arrived, so a line the peer changed first is left
    // alone and the writer's own line stands below it.
    const ownLine = order === "peer first" && localIndex === peerIndex;
    const expected = authored.flatMap((text, index) => {
      if (index !== peerIndex) return [text];
      return ownLine ? [`PEER ${saved[index]}`, text] : [`PEER ${text}`];
    });
    await rig.reaches({ text: expected, order: "exact" });
    expect(bridge.commits).toHaveLength(1);
  },
);
