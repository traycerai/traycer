/**
 * A task moves away from the team computer its window shows it through. That
 * computer refuses it from then on, so the window goes on through the pool, and
 * back once the task is back. The app is the real one; the servers' frames are
 * scripted by `test-support/successor-body-rig.ts`.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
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
  openProofScenario,
  snapshotCoverage,
  textOf,
  type ProofScenario,
  typeAtEnd,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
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
/** The minor whose window says which earlier edits it placed. */
const MINOR = 8;

describe("a task that moved away from the window's team computer", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let ordinal = 0;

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
    vi.useRealTimers();
  });

  /** What the servers of a scenario say, in the order the window meets them. */
  const MANY = [COMPUTER_HOST_ID, POOL_HOST_ID, COMPUTER_HOST_ID, POOL_HOST_ID];

  /** The window is on the computer, which has saved " v1" at 11. */
  async function onComputer(): Promise<ProofScenario> {
    ordinal += 1;
    const scenario = await openProofScenario({
      name: `moved-${String(ordinal)}`,
      hosts: MANY.map((hostId) => ({ hostId, minor: MINOR })),
      seed: [SEED],
      seedPosition: 10,
      openedByApp: new Map(),
    });
    scenario.first.answerPosition = 11;
    scenario.type("v1");
    await scenario.settle();
    return scenario;
  }

  /** The computer takes a word and does not get to save it. */
  async function takes(scenario: ProofScenario, word: string): Promise<void> {
    scenario.first.answerPosition = undefined;
    scenario.type(word);
    await scenario.settle();
    expect(textOf(scenario.first.doc, scenario.artifactId)[0]).toContain(word);
  }

  /** The task has moved: the computer refuses it, and its connection ends. */
  async function refused(scenario: ProofScenario): Promise<void> {
    scenario.lose(scenario.first);
    await scenario.settle();
  }

  const follow = (scenario: ProofScenario) => () => {
    expect(
      getEpicSessionController().followMovedTask(
        scenario.epicId,
        COMPUTER_HOST_ID,
      ),
    ).toBe(true);
  };
  const back = (scenario: ProofScenario) => () =>
    getEpicSessionController().movedTaskIsBack(scenario.epicId);
  const away = (scenario: ProofScenario) =>
    getEpicSessionController().readMovedAwayFrom(scenario.epicId);
  const presentation = (scenario: ProofScenario) =>
    getEpicSessionController().readTabSnapshot(
      scenario.epicId,
      scenario.epicId.replace("epic-", "tab-"),
    ).presentation;
  const saysOf = ({ guid, doc }: ProofServer) => snapshotCoverage(guid, doc);

  /** What the cloud was given last: its text, and which edits that holds. */
  interface Published {
    readonly text: string;
    readonly position: number;
    readonly arrived: readonly ArtifactSeedCoverage[];
  }

  async function goesOnInCloud(
    scenario: ProofScenario,
    { text, position, arrived }: Published,
  ): Promise<ProofServer> {
    const pool = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [text], 7101),
      seedPosition: position,
      arrived,
      movedBy: follow(scenario),
    });
    pool.answerPosition = position + 1;
    await scenario.settle();
    return pool;
  }

  it("goes on through the pool with the words the computer never took", async () => {
    const scenario = await onComputer();
    const arrived = [saysOf(scenario.first)];
    await refused(scenario);
    scenario.type("v2");
    await scenario.settle();
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1`,
      position: 11,
      arrived,
    });

    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1 v2`]);
    expect(presentation(scenario).kind).toBe("ready");
    expect(scenario.unsynced()).toBe(false);
  });

  it("brings the words the computer took and never saved, once", async () => {
    const scenario = await onComputer();
    const arrived = [saysOf(scenario.first)];
    await takes(scenario, "v2");
    await refused(scenario);
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1`,
      position: 11,
      arrived,
    });

    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1 v2`]);
  });

  it("brings no word twice that the computer saved just before the move, unheard", async () => {
    const scenario = await onComputer();
    await takes(scenario, "v2");
    const arrived = [saysOf(scenario.first)];
    await refused(scenario);
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1 v2`,
      position: 12,
      arrived,
    });

    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1 v2`]);
    expect(pool.received()).toHaveLength(0);
  });

  it("leaves the words out where someone deleted them after the computer saved them, unheard", async () => {
    const scenario = await onComputer();
    await takes(scenario, "v2");
    const arrived = [saysOf(scenario.first)];
    await refused(scenario);
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1`,
      position: 13,
      arrived,
    });

    expect(scenario.shown()).toEqual([`${SEED} v1`]);
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1`]);
  });

  it("returns to the computer once the task is back, with every word once", async () => {
    const scenario = await onComputer();
    const arrived = [saysOf(scenario.first)];
    await refused(scenario);
    scenario.type("v2");
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1`,
      position: 11,
      arrived,
    });
    scenario.type("v3");
    await scenario.settle();

    const computer = await scenario.moveToNext({
      seed: pool.doc,
      seedPosition: 12,
      receiptFrom: pool,
      arrived: [...arrived, saysOf(pool)],
      movedBy: back(scenario),
    });
    await scenario.settle();
    expect(away(scenario)).toBeNull();
    expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
    scenario.type("v4");
    await scenario.settle();
    const all = [`${SEED} v1 v2 v3 v4`];
    expect(scenario.shown()).toEqual(all);
    expect(textOf(computer.doc, scenario.artifactId)).toEqual(all);
  });

  it("keeps words typed just before the way back until the cloud has saved them, then shows them once", async () => {
    const scenario = await onComputer();
    const arrived = [saysOf(scenario.first)];
    await refused(scenario);
    const pool = await goesOnInCloud(scenario, {
      text: `${SEED} v1`,
      position: 11,
      arrived,
    });
    // Taken by the pool, and saved by nobody yet.
    pool.answerPosition = undefined;
    scenario.type("v2");
    await scenario.settle();
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1 v2`]);

    const computer = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [`${SEED} v1`], 7301),
      seedPosition: 11,
      arrived,
      movedBy: back(scenario),
    });
    await scenario.settle();
    const all = [`${SEED} v1 v2`];
    expect(scenario.shown(), "on screen all the while").toEqual(all);
    expect(scenario.unsynced(), "not counted as saved").toBe(true);

    // The pool saves, and the computer takes that version in.
    computer.arrived = [...arrived, saysOf(pool)];
    computer.refresh((fragment) => typeAtEnd(fragment, "v2"), {
      publishedSeq: 12,
    });
    await scenario.settle();
    expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
    expect(scenario.shown()).toEqual(all);
    expect(textOf(computer.doc, scenario.artifactId)).toEqual(all);
    expect(scenario.unsynced()).toBe(false);
  });

  it("keeps the words while the pool takes none, and sends them once it does", async () => {
    const scenario = await onComputer();
    const arrived = [saysOf(scenario.first)];
    await takes(scenario, "v2");
    await refused(scenario);
    const pool = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [`${SEED} v1`], 7101),
      seedPosition: 11,
      arrived,
      movedBy: follow(scenario),
    });
    pool.answers = false;
    await scenario.settle();
    expect(scenario.unsynced()).toBe(true);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);
    scenario.lose(pool);
    await scenario.settle();
    expect(scenario.unsynced()).toBe(true);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);

    pool.answers = true;
    pool.answerPosition = 12;
    scenario.reconnect(pool);
    await scenario.settle();
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} v1 v2`]);
    expect(scenario.shown()).toEqual([`${SEED} v1 v2`]);
    expect(scenario.unsynced()).toBe(false);
  });

  it.each([
    ["fails", "fail"],
    ["refuses the person", "refuse"],
  ] as const)(
    "stays as it was, with its words and without a card, when the pool %s halfway, and brings them on the next try",
    async (_how, ends) => {
      const scenario = await onComputer();
      const arrived = [saysOf(scenario.first)];
      await takes(scenario, "v2");
      await refused(scenario);
      scenario.type("v3");
      await scenario.settle();
      const kinds = new Set<string>();
      onTestFinished(
        getEpicSessionController().subscribe(() =>
          kinds.add(presentation(scenario).kind),
        ),
      );
      vi.useFakeTimers({ shouldAdvanceTime: true });
      act(follow(scenario));
      scenario[ends](await scenario.opensInVain());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
      });
      vi.useRealTimers();
      await scenario.settle();
      expect(away(scenario)).toBeNull();
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.shown()).toEqual([`${SEED} v1 v2 v3`]);
      expect(scenario.unsynced()).toBe(true);

      const pool = await goesOnInCloud(scenario, {
        text: `${SEED} v1`,
        position: 11,
        arrived,
      });
      const all = [`${SEED} v1 v2 v3`];
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(scenario.shown()).toEqual(all);
      expect(textOf(pool.doc, scenario.artifactId)).toEqual(all);
      expect([...kinds]).not.toContain("failed");
    },
  );
});
