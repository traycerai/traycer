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
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  bodyDoc,
  openProofScenario,
  textOf,
  type OpenedCopy,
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

describe("an open document reconnects after another editor saves", () => {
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

  it.each([true, false])(
    "the latest peer revision carries the peer receipt, earlier local save %s",
    async (earlierSave) => {
      const openedByApp = new Map<number, OpenedCopy>();
      const scenario = await openProofScenario({
        name: earlierSave
          ? "peer-receipt-earlier-save"
          : "peer-receipt-first-write",
        hosts: [
          { hostId: POOL_HOST_ID, minor: 5 },
          { hostId: POOL_HOST_ID, minor: 5 },
        ],
        seed: BASE,
        seedPosition: earlierSave ? 9 : 10,
        openedByApp,
      });

      const expectedBase = earlierSave ? "keep red words saved-word" : BASE[0];
      if (earlierSave) {
        scenario.first.answerPosition = 10;
        scenario.type("saved-word");
        await scenario.settle();
        expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual([
          expectedBase,
          BASE[1],
        ]);
        expect(scenario.unsynced()).toBe(false);
      }

      const newCopy = [expectedBase, "other line vo"];
      const peer = bodyDoc(scenario.artifactId, newCopy, 6860);
      const receiptFrom = { guid: "peer-editor-guid", doc: peer };
      expect(receiptFrom.guid).not.toBe(scenario.first.guid);
      openedByApp.set(1, {
        paragraphs: newCopy,
        seedPosition: 11,
        answerPosition: 12,
        receiptFrom,
      });

      const previousWrites = scenario.first.received().length;
      scenario.first.answers = false;
      scenario.type("vda");
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(previousWrites + 1);
      await breaksAndComesBack(scenario);
      await scenario.settle();

      const server = newSession(scenario);
      const words = (paragraphs: string[] | null) =>
        paragraphs?.join(" ").split(/\s+/);
      const carriedWords = earlierSave
        ? ["saved-word", "vda", "vo"]
        : ["vda", "vo"];
      expect(words(textOf(server.doc, scenario.artifactId))).toEqual(
        expect.arrayContaining(carriedWords),
      );
      expect(scenario.unsynced()).toBe(false);

      scenario.type("later-key");
      await scenario.settle();
      const expectedWords = [...carriedWords, "later-key"];
      expect(words(textOf(server.doc, scenario.artifactId))).toEqual(
        expect.arrayContaining(expectedWords),
      );
      expect(words(scenario.shown())).toEqual(
        expect.arrayContaining(expectedWords),
      );
      expect(scenario.unsynced()).toBe(false);
    },
  );
});
