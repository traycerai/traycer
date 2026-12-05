import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  type ProofScenario,
  type OpenedCopy,
} from "@/lib/registries/test-support/successor-body-rig";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const BASE = ["keep red words", "other line"] as const;

describe("an open document during a pool rollout", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
  });

  async function openRollout(
    name: string,
    copies: readonly OpenedCopy[],
  ): Promise<ProofScenario> {
    return openProofScenario({
      name,
      hosts: [0, ...copies].map(() => ({ hostId: POOL_HOST_ID, minor: 5 })),
      seed: BASE,
      seedPosition: 10,
      openedByApp: new Map(copies.map((copy, index) => [index + 1, copy])),
    });
  }

  function append(fragment: Y.XmlFragment, suffix: string): void {
    const paragraph = fragment.get(0);
    const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    text.insert(text.length, suffix);
  }

  it("keeps a carried edit once when the successor serves the same document again before answering", async () => {
    const name = "unanswered-reseed";
    const scenario = await openRollout(name, [
      {
        savedByPrevious: true,
        answers: false,
        seedPosition: 10,
        answerPosition: 11,
      },
    ]);
    const readGeneration = () =>
      __getOpenEpicRegistryForTests().peek(`epic-${name}`)?.store.getState()
        .artifactRooms.bodyGenerationByArtifactId?.[scenario.artifactId];

    scenario.first.answers = false;
    scenario.edit((fragment) => append(fragment, " before"));
    await scenario.settle();
    expect(scenario.first.received()).toHaveLength(1);
    expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual(BASE);

    scenario.lose(scenario.first);
    await scenario.settle();
    scenario.replace(scenario.first);
    await scenario.settle();

    const successor = scenario.servers().at(1);
    assertTestFixture(successor, "expected the successor");
    expect(successor.received()).toHaveLength(1);
    expect(scenario.shown()).toEqual([`${BASE[0]} before`, BASE[1]]);
    expect(scenario.unsynced()).toBe(true);

    const guid = successor.guid;
    const generation = readGeneration();
    assertTestFixture(generation, "expected the first successor generation");
    const continued = "abcdefghijklmnopqrstu";
    scenario.edit((fragment) => append(fragment, continued));
    await scenario.settle();

    scenario.lose(successor);
    await scenario.settle();
    scenario.reconnect(successor);
    await scenario.settle();
    expect(successor.guid).toBe(guid);
    expect(readGeneration()).toBeGreaterThan(generation);

    successor.answers = true;
    await scenario.settle();
    const expected = [`${BASE[0]} before${continued}`, BASE[1]];
    expect(scenario.shown()).toEqual(expected);
    expect(textOf(successor.doc, scenario.artifactId)).toEqual(expected);
    expect(scenario.unsynced()).toBe(false);
  });

  it.each(["saved", "unsaved"] as const)(
    "settles a %s named carry once after the runtime worker exits before its receipt",
    async (delivery) => {
      const scenario = await openProofScenario({
        name: `worker-exit-${delivery}`,
        hosts: [0, 1, 2].map(() => ({ hostId: COMPUTER_HOST_ID, minor: 5 })),
        seed: BASE,
        seedPosition: 10,
        openedByApp: new Map([
          [1, { paragraphs: BASE, seedPosition: 10, answers: false }],
          [
            2,
            {
              savedByPrevious: true,
              retainDocumentIdentity: true,
              seedPosition: 10,
              answerPosition: 11,
            },
          ],
        ]),
      });
      const server = scenario.first;
      server.answers = false;
      scenario.type("recovered");
      await scenario.settle();
      const originalWrites = server.received().length;
      expect(originalWrites).toBe(1);
      const originalGuid = server.guid;

      scenario.restart(server, {
        minor: 5,
        seed: server.doc,
        seedPosition: 10,
      });
      await scenario.settle();
      expect(server.guid).not.toBe(originalGuid);
      expect(server.received()).toHaveLength(originalWrites);
      const reopened = scenario.servers().at(1);
      assertTestFixture(reopened, "expected the fresh computer session");
      const replay = reopened.received();
      expect(replay).toHaveLength(1);
      const translated = replay.at(0);
      assertTestFixture(translated, "expected the named replay write");
      const expected = [`${BASE[0]} recovered`, BASE[1]];
      expect(scenario.shown()).toEqual(expected);
      expect(scenario.unsynced()).toBe(true);

      if (delivery === "saved") Y.applyUpdate(reopened.doc, translated.update);
      expect(textOf(reopened.doc, scenario.artifactId)).toEqual(
        delivery === "saved" ? expected : BASE,
      );
      scenario.retryAfterWorkerFault(reopened);
      await scenario.settle();

      const successor = scenario.servers().at(2);
      assertTestFixture(
        successor,
        "expected the recreated worker to open a server",
      );
      expect(successor.guid).toBe(reopened.guid);
      expect(textOf(successor.doc, scenario.artifactId)).toEqual(expected);
      expect(scenario.shown()).toEqual(expected);
      expect(scenario.unsynced()).toBe(false);
    },
  );

  it.each(["saved", "unsaved"] as const)(
    "keeps a %s same-GUID regrant edit once across a worker exit",
    async (delivery) => {
      const name = `worker-exit-same-guid-${delivery}`;
      const registry = __getOpenEpicRegistryForTests();
      const scenario = await openProofScenario({
        name,
        hosts: [0, 1].map(() => ({ hostId: COMPUTER_HOST_ID, minor: 5 })),
        seed: BASE,
        seedPosition: 10,
        openedByApp: new Map([
          [
            1,
            {
              savedByPrevious: true,
              retainDocumentIdentity: true,
              seedPosition: 10,
              answerPosition: 11,
            },
          ],
        ]),
      });
      const server = scenario.first;
      server.answers = false;
      const lane = server.stream();
      assertTestFixture(lane, "expected the original document stream");
      act(() => lane.doc(server.guid, server.doc, { readOnly: true }));
      await scenario.settle();
      const handle = registry.peek(`epic-${name}`);
      assertTestFixture(handle, "expected the mounted handle");
      expect(
        handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
          scenario.artifactId
        ],
      ).toBe(true);

      // Install a local transaction that raced with the read-only regrant. The
      // worker refuses it and keeps the old attachment as a replay basis.
      scenario.type("regranted");
      await scenario.settle();
      expect(server.received()).toHaveLength(0);
      const cut = handle.readOwedBodyCuts?.(scenario.artifactId).at(0);
      assertTestFixture(cut, "expected a renderer cut for the refused edit");
      const original = cut.capture();
      assertTestFixture(original, "expected the original authored bytes");

      act(() => lane.doc(server.guid, server.doc, { publishedSeq: 10 }));
      await scenario.settle();
      expect(server.received()).toHaveLength(1);
      const written = server.received().at(0);
      assertTestFixture(written, "expected the named replay write");
      expect(written.docGuid).toBe(original.sourceDocGuid);
      const clockRanges = (update: Uint8Array) =>
        Y.decodeUpdate(update).structs.map(({ id, length }) => [
          id.client,
          id.clock,
          length,
        ]);
      expect(clockRanges(written.update)).toEqual(
        clockRanges(original.rawUpdate),
      );
      if (delivery === "saved") Y.applyUpdate(server.doc, written.update);
      const expected = [`${BASE[0]} regranted`, BASE[1]];
      expect(textOf(server.doc, scenario.artifactId)).toEqual(
        delivery === "saved" ? expected : BASE,
      );
      expect(scenario.unsynced()).toBe(true);

      scenario.retryAfterWorkerFault(server);
      await scenario.settle();
      const successor = scenario.servers().at(1);
      assertTestFixture(successor, "expected a new worker on the same host");
      expect(successor.guid).toBe(server.guid);
      expect(textOf(successor.doc, scenario.artifactId)).toEqual(expected);
      expect(scenario.shown()).toEqual(expected);
      expect(scenario.unsynced()).toBe(false);
    },
  );

  it.each(["answered", "dropped"] as const)(
    "keeps typing once across two pool rollouts with the last batch %s",
    async (batch) => {
      const scenario = await openRollout(`two-rollouts-${batch}`, [
        { savedByPrevious: true, seedPosition: 11, answerPosition: 13 },
        { savedByPrevious: true, seedPosition: 13, answerPosition: 15 },
      ]);
      let typed = "";
      const letters =
        "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      const typeKey = () => {
        const letter = letters.charAt(typed.length);
        expect(letter).not.toBe("");
        scenario.edit((fragment) => append(fragment, letter));
        typed += letter;
      };
      for (const [drain, publishedSeq] of [11, 13].entries()) {
        const outgoing = scenario.servers().at(drain);
        assertTestFixture(outgoing, "expected the outgoing pool");
        outgoing.answerPosition = publishedSeq;
        const before = outgoing.received().length;
        outgoing.answers = batch === "answered";
        typeKey();
        await scenario.settle();
        expect(outgoing.received().slice(before)).toHaveLength(1);
        expect(scenario.unsynced()).toBe(batch !== "answered");
        outgoing.answers = false;
        scenario.lose(outgoing);
        await scenario.runWhile(1, typeKey);
        scenario.replace(outgoing);
        await scenario.runWhile(3, typeKey);
        await scenario.settle();

        const successor = scenario.servers().at(drain + 1);
        assertTestFixture(successor, "expected the replacement pool");
        expect(successor.guid).not.toBe(outgoing.guid);
        const expected = [`${BASE[0]}${typed}`, BASE[1]];
        expect(scenario.shown()).toEqual(expected);
        expect(textOf(successor.doc, scenario.artifactId)).toEqual(expected);
        expect(scenario.unsynced()).toBe(false);
      }
    },
  );

  it.each(["complete", "partial", "foreign", "missing"] as const)(
    "carries only the typing the replacement still needs (%s receipt)",
    async (receipt) => {
      const openedByApp = new Map<number, OpenedCopy>();
      const scenario = await openProofScenario({
        name: `lost-answer-${receipt}`,
        hosts: [0, 1].map(() => ({ hostId: POOL_HOST_ID, minor: 5 })),
        seed: BASE,
        seedPosition: 10,
        openedByApp,
      });
      const outgoing = scenario.first;
      outgoing.answerPosition = 11;
      scenario.type("confirmed");
      await scenario.settle();
      expect(scenario.unsynced()).toBe(false);
      const confirmed = textOf(outgoing.doc, scenario.artifactId);
      expect(confirmed).toEqual([`${BASE[0]} confirmed`, BASE[1]]);

      const before = outgoing.received().length;
      outgoing.answers = false;
      scenario.type("offered");
      await scenario.settle();
      const sent = outgoing.received().slice(before);
      expect(sent).toHaveLength(1);
      const offered = sent.at(0);
      assertTestFixture(offered, "expected one unanswered batch");
      expect(scenario.unsynced()).toBe(true);
      if (receipt === "complete") Y.applyUpdate(outgoing.doc, offered.update);
      const saved = textOf(outgoing.doc, scenario.artifactId);
      expect(saved).toEqual(
        receipt === "complete"
          ? [`${BASE[0]} confirmed offered`, BASE[1]]
          : confirmed,
      );
      openedByApp.set(1, {
        paragraphs: saved,
        seedPosition: receipt === "complete" ? 12 : 11,
        answerPosition: 13,
        ...(receipt === "missing"
          ? {}
          : {
              receiptFrom: {
                guid: receipt === "foreign" ? "other-guid" : outgoing.guid,
                doc: outgoing.doc,
              },
            }),
      });

      scenario.lose(outgoing);
      await scenario.settle();
      scenario.type("later");
      await scenario.settle();
      expect(outgoing.received()).toHaveLength(before + 1);
      scenario.replace(outgoing);
      await scenario.settle();

      const successor = scenario.servers().at(1);
      assertTestFixture(successor, "expected the replacement pool");
      const expected = [`${BASE[0]} confirmed offered later`, BASE[1]];
      expect(scenario.shown()).toEqual(expected);
      expect(textOf(successor.doc, scenario.artifactId)).toEqual(expected);
      expect(scenario.unsynced()).toBe(false);
    },
  );
});
