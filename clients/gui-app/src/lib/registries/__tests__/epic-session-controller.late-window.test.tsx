/**
 * Two windows have one document open on a computer. The second window typed a
 * word that the computer confirmed, and another change of the first window is
 * a saved revision on the pool. The computer stops as planned and the second
 * window gets to the pool. It ends synced on the pool, with the other change
 * and its own word, each once, without a reload and without the computer
 * coming back. The pool sends what a pool sends: its copy at a position, with
 * a receipt that names its own document. The computer states its position after
 * each of its saves, also when the save changes nothing. The registry,
 * controller, stores and workers are the app's own; only the servers' frames
 * are scripted (`test-support/successor-body-rig.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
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
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  type ProofScenario,
  type ProofServer,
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

const BASE = ["published words", "other line"] as const;

describe("a window that gets to the pool after the computer stops", () => {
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

  let ordinal = 0;
  const open = (
    label: string,
    hosts: readonly { hostId: string; minor: number }[],
  ): Promise<ProofScenario> => {
    ordinal += 1;
    return openProofScenario({
      name: `late-${label}-${String(ordinal)}`,
      hosts,
      seed: BASE,
      seedPosition: 10,
      openedByApp: new Map(),
    });
  };
  const computerThenPool = [
    { hostId: COMPUTER_HOST_ID, minor: 5 },
    { hostId: POOL_HOST_ID, minor: 5 },
  ];

  /**
   * The person types `word`; the computer answers the batch with no position
   * (it never has one) and states `position` after its own save.
   */
  const typedAndConfirmed = async (
    scenario: ProofScenario,
    word: string,
    position: number,
  ): Promise<void> => {
    scenario.type(word);
    await scenario.settle();
    expect(
      scenario.first.received().length,
      `${word} was sent to the computer`,
    ).toBeGreaterThan(0);
    scenario.first.refresh(() => undefined, { publishedSeq: position });
    await scenario.settle();
  };

  /** The computer states a later position after a save that changes nothing. */
  const laterSave = async (
    scenario: ProofScenario,
    position: number,
  ): Promise<void> => {
    scenario.first.refresh(() => undefined, { publishedSeq: position });
    await scenario.settle();
  };

  /** The pool saved the revisions as text: its copy is a document of its own history. */
  let poolClient = 7700;
  const poolCopy = (
    scenario: ProofScenario,
    paragraphs: readonly string[],
  ): Y.Doc => {
    poolClient += 1;
    return bodyDoc(scenario.artifactId, [...paragraphs], poolClient);
  };
  const appendWords =
    (paragraph: number, words: string) => (fragment: Y.XmlFragment) => {
      const element = fragment.get(paragraph);
      if (!(element instanceof Y.XmlElement))
        throw new Error("expected a paragraph");
      const text = element.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("expected text");
      text.insert(text.length, ` ${words}`);
    };

  const occurrences = (scenario: ProofScenario, word: string): number =>
    (scenario.shown() ?? []).join("\n").split(word).length - 1;

  /** The window is on the pool, synced, and shows what the pool has. */
  const expectSyncedOnPool = (
    scenario: ProofScenario,
    pool: ProofServer,
    words: readonly string[],
  ): void => {
    expect(scenario.shownBy(), "the window shows the pool's document").toBe(
      POOL_HOST_ID,
    );
    expect(scenario.unsynced(), "reads synced").toBe(false);
    expect(scenario.shown(), "what the pool has").toEqual(
      textOf(pool.doc, scenario.artifactId),
    );
    for (const word of words)
      expect(occurrences(scenario, word), `${word} once`).toBe(1);
  };

  const arrive = async (
    scenario: ProofScenario,
    copy: Y.Doc,
    position: number,
    receipt: boolean,
  ): Promise<ProofServer> => {
    const pool = await scenario.moveToNext({
      seed: copy,
      seedPosition: position,
      ownReceipt: receipt,
    });
    await scenario.settle();
    return pool;
  };

  it("the other change is in another paragraph", async () => {
    const scenario = await open("paragraph", computerThenPool);
    await typedAndConfirmed(scenario, "vwa", 11);
    const copy = poolCopy(scenario, ["published words vwa", "other line vo"]);
    const pool = await arrive(scenario, copy, 13, true);

    expectSyncedOnPool(scenario, pool, ["vwa", "vo"]);
  });

  it("the other change is in the same line", async () => {
    const scenario = await open("line", computerThenPool);
    await typedAndConfirmed(scenario, "vwa", 11);
    const copy = poolCopy(scenario, ["published words vwa vo", "other line"]);
    const pool = await arrive(scenario, copy, 13, true);

    expectSyncedOnPool(scenario, pool, ["vwa", "vo"]);
  });

  it("the word is old: the computer stated a position that holds it long before it stopped", async () => {
    const scenario = await open("old", computerThenPool);
    await typedAndConfirmed(scenario, "vwa", 11);
    await laterSave(scenario, 14);
    await laterSave(scenario, 17);
    const copy = poolCopy(scenario, ["published words vwa", "other line vo"]);
    const pool = await arrive(scenario, copy, 18, true);

    expectSyncedOnPool(scenario, pool, ["vwa", "vo"]);
  });

  it("the window had closed the document before the stop", async () => {
    const scenario = await open("closed", computerThenPool);
    await typedAndConfirmed(scenario, "vwa", 11);
    scenario.closeTile();
    await scenario.settle();
    const copy = poolCopy(scenario, ["published words vwa", "other line vo"]);
    const pool = await arrive(scenario, copy, 13, true);
    scenario.openTile();
    await scenario.settle();

    expectSyncedOnPool(scenario, pool, ["vwa", "vo"]);
  });

  it("one window alone: an agent wrote the document on the pool, and the copy comes with no receipt", async () => {
    const scenario = await open("agent", computerThenPool);
    await typedAndConfirmed(scenario, "vwa", 11);
    const copy = poolCopy(scenario, [
      "published words vwa",
      "other line",
      "agent line",
    ]);
    const pool = await arrive(scenario, copy, 13, false);

    expectSyncedOnPool(scenario, pool, ["vwa", "agent line"]);
  });

  it.each([
    {
      title:
        "the computer was only out of reach and comes back with its document id",
      keepsItsDocumentId: true,
    },
    {
      title:
        "the computer was stopped and comes back with a new document id and the pool's copy",
      keepsItsDocumentId: false,
    },
  ])(
    "the window types one more word while it waits: $title, each word once",
    async ({ keepsItsDocumentId }) => {
      const scenario = await open("more", [
        ...computerThenPool,
        { hostId: COMPUTER_HOST_ID, minor: 5 },
      ]);
      await typedAndConfirmed(scenario, "vwa", 11);
      const copy = poolCopy(scenario, ["published words vwa", "other line vo"]);
      const pool = await arrive(scenario, copy, 13, true);
      scenario.tryType("vwb");
      await scenario.settle();

      // The computer comes back with the pool's copy, taken in through the cloud.
      const back = await scenario.moveToNext({
        seed: pool.doc,
        seedPosition: 16,
        sameAs: keepsItsDocumentId ? scenario.first : undefined,
        ownReceipt: false,
      });
      await scenario.settle();

      expect(scenario.unsynced(), "reads synced").toBe(false);
      expect(scenario.shown(), "what the computer has").toEqual(
        textOf(back.doc, scenario.artifactId),
      );
      for (const word of ["vwa", "vwb", "vo"])
        expect(occurrences(scenario, word), `${word} once`).toBe(1);
    },
  );

  describe("guards", () => {
    it("the window arrives before the other change is saved, which then reaches it on the pool", async () => {
      const scenario = await open("before-save", computerThenPool);
      await typedAndConfirmed(scenario, "vwa", 11);
      const pool = await arrive(
        scenario,
        poolCopy(scenario, ["published words vwa", "other line"]),
        12,
        true,
      );
      pool.refresh(appendWords(1, "vo"), { publishedSeq: 13 });
      await scenario.settle();

      expectSyncedOnPool(scenario, pool, ["vwa", "vo"]);
    });

    it("the window typed nothing: it shows the pool's copy and reads synced", async () => {
      const scenario = await open("nothing", computerThenPool);
      scenario.first.refresh(() => undefined, { publishedSeq: 11 });
      await scenario.settle();
      const copy = poolCopy(scenario, ["published words", "other line vo"]);
      const pool = await arrive(scenario, copy, 12, true);

      expectSyncedOnPool(scenario, pool, ["vo"]);
    });

    it("the window typed on the pool, closed the document, went back to the computer and opens it again: it shows the text", async () => {
      const scenario = await open("reopen", [
        { hostId: POOL_HOST_ID, minor: 5 },
        { hostId: COMPUTER_HOST_ID, minor: 5 },
      ]);
      scenario.first.answerPosition = 11;
      scenario.type("vwa");
      await scenario.settle();
      scenario.closeTile();
      await scenario.settle();
      const copy = new Y.Doc();
      copy.clientID = 7800;
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(scenario.first.doc));
      await scenario.moveToNext({ seed: copy, seedPosition: 12 });
      await scenario.settle();
      scenario.openTile();
      await scenario.settle();

      expect(scenario.shownBy(), "the computer").toBe(COMPUTER_HOST_ID);
      expect(scenario.shown(), "the text").toEqual(
        textOf(copy, scenario.artifactId),
      );
      expect(occurrences(scenario, "vwa"), "vwa once").toBe(1);
      expect(scenario.unsynced(), "reads synced").toBe(false);
    });

    it("a reload of the window opens the pool's copy synced", async () => {
      const scenario = await open("reload", [
        { hostId: POOL_HOST_ID, minor: 5 },
      ]);

      expect(scenario.shown()).toEqual([...BASE]);
      expect(scenario.unsynced()).toBe(false);
    });

    it("the pool's copy does not hold the confirmed word, the computer being killed before it saved: the word is not dropped and the window does not read synced without it on the pool", async () => {
      const scenario = await open("not-saved", computerThenPool);
      await typedAndConfirmed(scenario, "vwa", 11);
      const copy = poolCopy(scenario, ["published words", "other line vo"]);
      const pool = await arrive(scenario, copy, 12, true);

      expect(occurrences(scenario, "vwa"), "vwa is still in the window").toBe(
        1,
      );
      const poolHas = textOf(pool.doc, scenario.artifactId)
        .join("\n")
        .includes("vwa");
      expect(
        scenario.unsynced() || poolHas,
        "synced only when the pool has the word",
      ).toBe(true);
    });
  });
});
