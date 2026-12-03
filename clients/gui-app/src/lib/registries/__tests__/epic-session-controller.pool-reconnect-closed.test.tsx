/**
 * The connection to the pool breaks while an edit is sent and not answered, and
 * it comes back as a new session: a new authority epoch, and a new document id
 * for the same document. The old session never saves the edit, so the window is
 * the only one that has it. It sends it to the new copy, once, also when the
 * person had closed the document before the break.
 *
 * The registry, controller, stores and workers are the app's own; only the
 * servers' frames are scripted (`test-support/successor-body-rig.ts`).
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
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  openProofScenario,
  textOf,
  typeAtEnd,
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

const BASE = ["keep red words", "other line"] as const;

type Change = (fragment: Y.XmlFragment) => void;
const typesAWord: Change = (fragment) => typeAtEnd(fragment, "vda");
const deletesAWord: Change = (fragment) => {
  const paragraph = fragment.get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
  text.delete("keep".length, " red".length);
};

const EDITS = [
  {
    edit: "a typed word",
    change: typesAWord,
    result: ["keep red words vda", "other line"],
  },
  {
    edit: "a deletion",
    change: deletesAWord,
    result: ["keep words", "other line"],
  },
] as const;

describe("the pool's connection breaks with an edit unanswered, and comes back with a new document id", () => {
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
  });

  /** The edit is sent on the first session, which takes nothing and answers nothing. */
  async function sentAndNotAnswered(
    change: Change,
    newCopy: readonly string[],
  ): Promise<ProofScenario> {
    ordinal += 1;
    const scenario = await openProofScenario({
      name: `pool-reconnect-${String(ordinal)}`,
      hosts: [
        { hostId: POOL_HOST_ID, minor: 5 },
        { hostId: POOL_HOST_ID, minor: 5 },
      ],
      seed: BASE,
      seedPosition: 10,
      openedByApp: new Map([
        [1, { paragraphs: newCopy, seedPosition: 11, answerPosition: 12 }],
      ]),
    });
    scenario.first.answers = false;
    scenario.edit(change);
    await scenario.settle();
    expect(scenario.first.received(), "the edit was sent").toHaveLength(1);
    return scenario;
  }

  async function breaksAndComesBack(scenario: ProofScenario): Promise<void> {
    scenario.lose(scenario.first);
    await scenario.settle();
    scenario.replace(scenario.first);
  }

  function newSession(scenario: ProofScenario): ProofServer {
    const server = scenario.servers().at(1);
    assertTestFixture(server, "expected the new pool session");
    expect(server.guid, "a new document id").not.toBe(scenario.first.guid);
    return server;
  }

  describe.each(EDITS)("$edit", ({ change, result }) => {
    it("the document was closed before the break and stays closed: the new copy gets the edit", async () => {
      const scenario = await sentAndNotAnswered(change, BASE);
      scenario.closeTile();
      await scenario.settle();
      await breaksAndComesBack(scenario);
      await scenario.settle();

      const server = newSession(scenario);
      expect(textOf(server.doc, scenario.artifactId)).toEqual(result);
      expect(server.received(), "sent once").toHaveLength(1);
      expect(scenario.unsynced(), "reads synced").toBe(false);
    });

    it("the person opens it again after that: it shows the edit, and nothing is sent twice", async () => {
      const scenario = await sentAndNotAnswered(change, BASE);
      scenario.closeTile();
      await scenario.settle();
      await breaksAndComesBack(scenario);
      await scenario.settle();
      scenario.openTile();
      await scenario.settle();

      const server = newSession(scenario);
      expect(scenario.shown()).toEqual(result);
      expect(textOf(server.doc, scenario.artifactId)).toEqual(result);
      expect(server.received(), "sent once").toHaveLength(1);
      expect(scenario.unsynced(), "reads synced").toBe(false);
    });

    it("the person opens it again before the new session is there: the new copy gets the edit once", async () => {
      const scenario = await sentAndNotAnswered(change, BASE);
      scenario.closeTile();
      await scenario.settle();
      scenario.lose(scenario.first);
      await scenario.settle();
      scenario.openTile();
      await scenario.settle();
      scenario.replace(scenario.first);
      await scenario.settle();

      const server = newSession(scenario);
      expect(scenario.shown()).toEqual(result);
      expect(textOf(server.doc, scenario.artifactId)).toEqual(result);
      expect(scenario.unsynced(), "reads synced").toBe(false);
    });

    it("the document stays open: the new copy gets the edit once", async () => {
      const scenario = await sentAndNotAnswered(change, BASE);
      await breaksAndComesBack(scenario);
      await scenario.settle();

      const server = newSession(scenario);
      expect(scenario.shown()).toEqual(result);
      expect(textOf(server.doc, scenario.artifactId)).toEqual(result);
      expect(scenario.unsynced(), "reads synced").toBe(false);
    });
  });

  describe("another person's change is saved in the new copy", () => {
    const OTHER = [BASE[0], "other line vo"] as const;
    it.each([
      { tile: "closed", closed: true },
      { tile: "open", closed: false },
    ])(
      "a typed word, the document $tile: the new copy gets the word and the window reads synced",
      async ({ closed }) => {
        const scenario = await sentAndNotAnswered(typesAWord, OTHER);
        if (closed) scenario.closeTile();
        await scenario.settle();
        await breaksAndComesBack(scenario);
        await scenario.settle();

        const server = newSession(scenario);
        const text = textOf(server.doc, scenario.artifactId).join("\n");
        expect(text.split("vda"), "vda is on the new copy once").toHaveLength(
          2,
        );
        expect(text.split("vo"), "vo is still there once").toHaveLength(2);
        expect(scenario.unsynced(), "reads synced").toBe(false);
      },
    );
  });
});
