import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { act } from "@testing-library/react";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  CALL_RESPONSE_PARSERS,
  isWorkerToMainFrame,
  type RuntimeWorkerCallRequest,
  type RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import * as workerFactorySlot from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { prepareHeldBodyReleaseWorld } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

function leaf(root: Y.XmlFragment, index: number): Y.XmlText {
  const block = root.get(index);
  const text = block instanceof Y.XmlElement ? block.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("expected paragraph text");
  return text;
}

function clocks(update: Uint8Array) {
  return Y.decodeUpdate(update).structs.map(({ id, length }) => [
    id.client,
    id.clock,
    length,
  ]);
}

function independentSeed(
  artifactId: string,
  paragraphs: readonly string[],
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = 471;
  onTestFinished(() => doc.destroy());
  doc.getXmlFragment(artifactBodyFragmentName(artifactId)).push(
    paragraphs.map((value) => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(value)]);
      return p;
    }),
  );
  return doc;
}

async function holdFirstNamedWrite(
  name: string,
  paragraphs: readonly string[],
) {
  const scenario = await openProofScenario({
    name,
    hosts: [0, 1].map(() => ({ hostId: COMPUTER_HOST_ID, minor: 5 })),
    seed: paragraphs,
    seedPosition: 10,
    openedByApp: new Map([
      [
        1,
        {
          savedByPrevious: true,
          retainDocumentIdentity: true,
          seedPosition: 10,
          answerPosition: 11,
          answers: false,
        },
      ],
    ]),
  });
  const server = scenario.first;
  server.answers = false;
  const guid = server.guid;
  scenario.type("key");
  await scenario.settle();
  const original = server.received().at(0);
  assertTestFixture(original, "expected the initial native write");
  scenario.restart(server, {
    minor: 5,
    seed: independentSeed(scenario.artifactId, paragraphs),
    seedPosition: 10,
  });
  await scenario.settle();
  expect(server.guid).not.toBe(guid);
  expect(server.received()).toHaveLength(2);
  const first = server.received().at(1);
  assertTestFixture(first, "expected W1 to reach the old host transport");
  expect(first.docGuid).toBe(server.guid);
  const originalClients = new Set(
    clocks(original.update).map(([client]) => client),
  );
  const translatedClients = clocks(first.update).map(([client]) => client);
  expect(translatedClients.length).toBeGreaterThan(0);
  expect(translatedClients.some((client) => originalClients.has(client))).toBe(
    false,
  );
  expect(textOf(server.doc, scenario.artifactId)).toEqual(paragraphs);
  expect(scenario.unsynced()).toBe(true);
  return { scenario, server, w1: first.update };
}

function independentEdit(
  scenario: ProofScenario,
  server: ProofServer,
  index: number,
  word: string,
): Uint8Array {
  const peer = new Y.Doc();
  peer.clientID = 473;
  onTestFinished(() => peer.destroy());
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(server.doc));
  const before = Y.encodeStateVector(peer);
  const text = leaf(
    peer.getXmlFragment(artifactBodyFragmentName(scenario.artifactId)),
    index,
  );
  text.insert(text.length, word);
  return Y.encodeStateAsUpdate(peer, before);
}

async function replaceWorker(
  name: string,
  scenario: ProofScenario,
  server: ProofServer,
): Promise<ProofServer> {
  const registry = __getOpenEpicRegistryForTests();
  const original = registry.peek(`epic-${name}`);
  assertTestFixture(original, "expected original handle");
  scenario.retryAfterWorkerFault(server);
  await scenario.settle();
  const replacement = scenario.servers().at(1);
  assertTestFixture(
    replacement,
    "expected replacement to open the same authority",
  );
  expect(registry.peek(`epic-${name}`)).not.toBe(original);
  expect(replacement.guid).toBe(server.guid);
  return replacement;
}

async function acknowledge(
  scenario: ProofScenario,
  server: ProofServer,
): Promise<void> {
  const lane = server.stream();
  assertTestFixture(lane, "expected replacement artifact lane");
  act(() => lane.docAck(server.guid, server.doc, { publishedSeq: 11 }));
  await scenario.settle();
}

it.each(["saved-w1", "peer-lookalike"] as const)(
  "uses exact W1 coverage after actual worker replacement (%s)",
  async (seedKind) => {
    const name = `first-write-${seedKind}`;
    const { scenario, server, w1 } = await holdFirstNamedWrite(name, ["base"]);
    const lookalike = seedKind === "peer-lookalike";
    const saved = lookalike ? independentEdit(scenario, server, 0, " key") : w1;
    Y.applyUpdate(server.doc, saved);
    expect(textOf(server.doc, scenario.artifactId)).toEqual(["base key"]);
    if (lookalike) expect(clocks(saved)).not.toEqual(clocks(w1));

    const replacement = await replaceWorker(name, scenario, server);
    if (lookalike) {
      const retry = replacement.received().at(0);
      assertTestFixture(retry, "peer clocks cannot cover the authored key");
      Y.applyUpdate(replacement.doc, retry.update);
      await acknowledge(scenario, replacement);
      expect(clocks(retry.update)).toEqual(clocks(w1));
      expect(textOf(replacement.doc, scenario.artifactId)).toEqual([
        "base key key",
      ]);
      expect(scenario.shown()).toEqual(["base key key"]);
    } else {
      expect(replacement.received()).toEqual([]);
      expect(textOf(replacement.doc, scenario.artifactId)).toEqual([
        "base key",
      ]);
      expect(scenario.shown()).toEqual(["base key"]);
    }
    expect(scenario.unsynced()).toBe(false);
  },
  20_000,
);

it.each(["old-first", "old-last"] as const)(
  "keeps one key when the old worker's already-sent frame arrives %s",
  async (order) => {
    const name = `delayed-first-write-${order}`;
    const { scenario, server, w1 } = await holdFirstNamedWrite(name, [
      "base",
      "peer",
    ]);
    const peer = independentEdit(scenario, server, 1, " changed");
    Y.applyUpdate(server.doc, peer);
    const replacement = await replaceWorker(name, scenario, server);
    const retry = replacement.received().at(0);
    assertTestFixture(retry, "expected a write from the new worker");
    expect(textOf(replacement.doc, scenario.artifactId)).toEqual([
      "base",
      "peer changed",
    ]);
    for (const bytes of order === "old-first"
      ? [w1, retry.update]
      : [retry.update, w1])
      Y.applyUpdate(replacement.doc, bytes);
    await acknowledge(scenario, replacement);

    expect(replacement.doc.store.pendingStructs).toBeNull();
    expect(replacement.doc.store.pendingDs).toBeNull();
    expect(textOf(replacement.doc, scenario.artifactId)).toEqual([
      "base key",
      "peer changed",
    ]);
    expect(scenario.shown()).toEqual(["base key", "peer changed"]);
    expect(clocks(retry.update)).toEqual(clocks(w1));
    expect(scenario.unsynced()).toBe(false);
  },
  20_000,
);

async function sendWorkerOnlyEdit(
  target: RuntimeWorkerLike,
  input: RuntimeWorkerCallRequest<"body/update">,
): Promise<RuntimeWorkerCallResponse<"body/update">> {
  const response =
    Promise.withResolvers<RuntimeWorkerCallResponse<"body/update">>();
  const callId = 9_870_001;
  const receive = (event: BridgeMessageEventLike): void => {
    const frame = event.data;
    if (
      !isWorkerToMainFrame(frame) ||
      frame.frame !== "result" ||
      frame.callId !== callId
    )
      return;
    const result =
      frame.result.outcome === "ok"
        ? CALL_RESPONSE_PARSERS["body/update"](frame.result.value)
        : null;
    if (result === null)
      response.reject(new Error("expected real worker edit admission"));
    else response.resolve(result);
  };
  target.addEventListener("message", receive);
  try {
    act(() =>
      target.postMessage(
        {
          frame: "call",
          callId,
          call: { kind: "body/update", request: input },
        },
        [],
      ),
    );
    return await response.promise;
  } finally {
    target.removeEventListener("message", receive);
  }
}

it.each(["receipt", "discard"] as const)(
  "releases registry custody of a real worker-only archive on %s",
  async (outcome) => {
    const name = `worker-only-archive-${outcome}`;
    const epicId = `epic-${name}`;
    const registry = __getOpenEpicRegistryForTests();
    const worker: { current: RuntimeWorkerLike | null } = { current: null };
    const setFactory = workerFactorySlot.__setEpicRuntimeWorkerFactoryForTests;
    const intercept = vi.spyOn(
      workerFactorySlot,
      "__setEpicRuntimeWorkerFactoryForTests",
    );
    intercept.mockImplementation((factory) => {
      setFactory(
        factory === null
          ? null
          : () => {
              const runtime = factory();
              worker.current = runtime;
              return runtime;
            },
      );
    });
    let scenario: ProofScenario;
    try {
      scenario = await openProofScenario({
        name,
        hosts: [{ hostId: COMPUTER_HOST_ID, minor: 5 }],
        seed: ["base"],
        seedPosition: 10,
        openedByApp: new Map(),
      });
    } finally {
      intercept.mockRestore();
    }
    const server = scenario.first;
    const handle = registry.peek(epicId);
    assertTestFixture(handle, "expected current real handle");
    const target = handle.getBodyTarget?.(scenario.artifactId);
    const binding = handle.getBodyWriteBinding?.();
    const runtime = worker.current;
    assertTestFixture(target, "expected worker body target");
    assertTestFixture(binding, "expected current write binding");
    assertTestFixture(runtime, "expected the successor's real worker");

    const update = independentEdit(scenario, server, 0, " archived");
    server.answers = false;
    const admitted = await sendWorkerOnlyEdit(runtime, {
      docKey: scenario.artifactId,
      docGuid: target.docGuid,
      attachment: target.attachment,
      binding,
      localSequence: 31_001,
      update,
    });
    expect(admitted.admission?.kind).toBe("worker-owned");
    await scenario.settle();
    expect(handle.readOwedBodyCuts?.(scenario.artifactId)).toEqual([]);
    expect(server.received()).toHaveLength(1);

    scenario.restart(server, {
      minor: 5,
      seed: independentSeed(scenario.artifactId, ["base"]),
      seedPosition: 10,
    });
    await scenario.settle();
    expect(handle.readOwedBodyCuts?.(scenario.artifactId)).toEqual([]);
    expect(registry.hasBodyProgress(epicId, scenario.artifactId)).toBe(true);
    expect(scenario.unsynced()).toBe(true);
    expect(server.received()).toHaveLength(2);
    expect(textOf(server.doc, scenario.artifactId)).toEqual(["base"]);
    expect(scenario.shown()).toEqual(["base archived"]);

    if (outcome === "receipt") {
      server.answers = true;
    } else {
      act(() => registry.drainUnsyncedEdits(epicId));
    }
    await scenario.settle();
    expect(registry.hasBodyProgress(epicId, scenario.artifactId)).toBe(false);
    expect(scenario.unsynced()).toBe(false);
    expect(textOf(server.doc, scenario.artifactId)).toEqual(
      outcome === "receipt" ? ["base archived"] : ["base"],
    );
  },
  20_000,
);
