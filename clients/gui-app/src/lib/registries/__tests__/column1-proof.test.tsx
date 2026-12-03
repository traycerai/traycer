/**
 * Column 1, piece `proof`: does the new server hold what the old one
 * confirmed? One document moves from the pool to a computer while the window
 * is open on it. The app is the real one; the servers' frames are scripted at
 * the minor each stream negotiated (`test-support/column1-proof-rig.ts`).
 *
 * Each case says what the window shows, what each server was sent, and what
 * each server's copy is in the end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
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
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openOnPool,
  replaceLastWord,
  setBoldFirst,
  serverRefresh,
  textOf,
  typeAtEnd,
  type ProofScenario,
  type ProofScenarioOptions,
} from "@/lib/registries/test-support/column1-proof-rig";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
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

const SEED = "published words";
// The chain: the pool states the position its copy derives from.
const CHAIN = { poolMinor: 5, poolSeedPosition: 10 } as const;
// A document still in its room: no server states a position.
const ROOM = { poolMinor: 1, poolSeedPosition: undefined } as const;

let ordinal = 0;
function scenarioOptions(
  label: string,
  shape: Pick<ProofScenarioOptions, "poolMinor" | "poolSeedPosition">,
  computerMinor: number,
): ProofScenarioOptions {
  ordinal += 1;
  return {
    name: `${label}-${String(ordinal)}`,
    ...shape,
    computerMinor,
    poolSeed: [SEED],
  };
}

describe("column 1, proof: the successor holds what the old server confirmed", () => {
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

  /** The person types a word, and the pool takes and answers it. */
  async function confirmedOnPool(
    scenario: ProofScenario,
    word: string,
    answerPosition: number | undefined,
  ): Promise<void> {
    scenario.pool.answerPosition = answerPosition;
    scenario.type(word);
    await scenario.settle();
    expect(scenario.pool.lane.updates).toHaveLength(1);
    expect(textOf(scenario.pool.doc, scenario.artifactId)).toEqual([
      `${SEED} ${word}`,
    ]);
  }

  describe("never: the document is on the chain and the computer is below minor 2", () => {
    it("a window that owes nothing does not follow the computer's old text, and what is typed is saved by the pool", async () => {
      const scenario = await openOnPool(
        scenarioOptions("never-owes-nothing", CHAIN, 1),
      );
      const { artifactId } = scenario;
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, ["old room words"], 7001),
        undefined,
      );
      await scenario.settle();

      expect(scenario.shown()).toEqual([SEED]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      scenario.type("vq1");
      await scenario.settle();

      expect(textOf(scenario.pool.doc, artifactId)).toEqual([`${SEED} vq1`]);
      expect(scenario.shown()).toEqual([`${SEED} vq1`]);
      expect(computer.lane.updates).toHaveLength(0);
      expect(textOf(computer.doc, artifactId)).toEqual(["old room words"]);
      expect(scenario.unsynced()).toBe(false);
    });

    it("a window with a confirmed word does not move to it, whatever its text is", async () => {
      const scenario = await openOnPool(
        scenarioOptions("never-confirmed", CHAIN, 1),
      );
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", 11);
      // The old room serves exactly the confirmed text: by text alone it holds.
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [`${SEED} vb`], 7002),
        undefined,
      );
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      scenario.type("vc");
      await scenario.settle();

      expect(textOf(scenario.pool.doc, artifactId)).toEqual([`${SEED} vb vc`]);
      expect(scenario.shown()).toEqual([`${SEED} vb vc`]);
      expect(computer.lane.updates).toHaveLength(0);
      expect(textOf(computer.doc, artifactId)).toEqual([`${SEED} vb`]);
    });
  });

  describe("holds and behind, by position", () => {
    it("a later position from the old server counts for the words it confirmed before", async () => {
      const scenario = await openOnPool(
        scenarioOptions("later-position", CHAIN, 5),
      );
      const { artifactId } = scenario;
      // The pool answers vb with no position: its copy holds a merge of its own.
      await confirmedOnPool(scenario, "vb", undefined);
      // Once the merge is saved it states a position again, on the same document.
      // The copy has meanwhile been rewritten by another writer: vb is gone.
      serverRefresh(
        scenario.pool,
        artifactId,
        (fragment) => replaceLastWord(fragment, "vb", "vz"),
        { publishedSeq: 12 },
      );
      await scenario.settle();

      // The computer's copy is that revision: it states 12 and its text has no vb.
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [`${SEED} vz`], 7003),
        12,
      );
      await scenario.settle();

      expect(scenario.shown()).toEqual([`${SEED} vz`]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
      expect(textOf(computer.doc, artifactId)).toEqual([`${SEED} vz`]);
    });

    it("a copy at an earlier position is behind, even with the same text, and holds once it reaches the position", async () => {
      const scenario = await openOnPool(
        scenarioOptions("earlier-position", CHAIN, 5),
      );
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", 12);
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [`${SEED} vb`], 7004),
        10,
      );
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(computer.lane.updates).toHaveLength(0);

      // The computer's copy reaches position 12 with no change of text.
      serverRefresh(computer, artifactId, () => undefined, {
        publishedSeq: 12,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
      expect(textOf(computer.doc, artifactId)).toEqual([`${SEED} vb`]);
      expect(textOf(scenario.pool.doc, artifactId)).toEqual([`${SEED} vb`]);
    });
  });

  describe("holds and behind, by the same text", () => {
    it("guard: a confirmed word with no position and a copy that states one hold by same text", async () => {
      const scenario = await openOnPool(
        scenarioOptions("no-confirmed-position", CHAIN, 5),
      );
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", undefined);
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [`${SEED} vb`], 7011),
        20,
      );
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
      expect(textOf(computer.doc, artifactId)).toEqual([`${SEED} vb`]);
    });

    it("guard: the same characters with other marks are behind", async () => {
      const scenario = await openOnPool(scenarioOptions("marks", ROOM, 1));
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", undefined);
      const marked = bodyDoc(artifactId, [`${SEED} vb`], 7005);
      setBoldFirst(
        marked.getXmlFragment(artifactBodyFragmentName(artifactId)),
        9,
        true,
      );
      const computer = await scenario.openComputer(marked, undefined);
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(computer.lane.updates).toHaveLength(0);

      // The computer's copy loses the marks: the same content holds.
      serverRefresh(
        computer,
        artifactId,
        (fragment) => setBoldFirst(fragment, 9, false),
        {},
      );
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
    });

    it("guard: a document in its room, and a computer at minor 1, work by same text", async () => {
      const scenario = await openOnPool(scenarioOptions("room", ROOM, 1));
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", undefined);
      // Behind: the computer has not read the pool's word.
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [SEED], 7006),
        undefined,
      );
      await scenario.settle();
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(computer.lane.updates).toHaveLength(0);

      // It reads it: the same text holds.
      serverRefresh(
        computer,
        artifactId,
        (fragment) => typeAtEnd(fragment, "vb"),
        {},
      );
      await scenario.settle();

      expect(scenario.shown()).toEqual([`${SEED} vb`]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
    });

    it("guard: a computer at minor 3 with a chain document and no positions is behind by text, then holds by text", async () => {
      const scenario = await openOnPool(scenarioOptions("minor-3", CHAIN, 3));
      const { artifactId } = scenario;
      await confirmedOnPool(scenario, "vb", 11);
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, [SEED], 7008),
        undefined,
      );
      await scenario.settle();
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(computer.lane.updates).toHaveLength(0);

      serverRefresh(
        computer,
        artifactId,
        (fragment) => typeAtEnd(fragment, "vb"),
        {},
      );
      await scenario.settle();

      expect(scenario.shown()).toEqual([`${SEED} vb`]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
    });
  });

  describe("nothing changes for a window that owes nothing and goes to a current computer", () => {
    it("guard: at minor 2 it follows the computer's copy at once, onto an older copy too", async () => {
      const scenario = await openOnPool(scenarioOptions("minor-2", CHAIN, 2));
      const { artifactId } = scenario;
      const computer = await scenario.openComputer(
        bodyDoc(artifactId, ["older words"], 7010),
        undefined,
      );
      await scenario.settle();

      expect(scenario.shown()).toEqual(["older words"]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(computer.lane.updates).toHaveLength(0);
    });
  });
});
