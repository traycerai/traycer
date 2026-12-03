/**
 * The wait before a pool returns to a computer that is too old for a document
 * on the chain (stream minor 1), while the pool only lost its connection: the
 * task's status has not failed. The app is the real one; the servers' frames
 * are scripted by `test-support/successor-body-rig.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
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

const SEED = "published words";
const CONFIRMED_POSITION = 11;

describe("the wait with an old computer and a pool that lost only its connection", () => {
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

  /**
   * A document on the chain, a word the pool confirmed, a word it took and has
   * not answered, and the old computer's session opened for the return. The
   * pool's connection for the document then breaks; its task status does not
   * fail. A third word is typed in the break.
   */
  async function inTheBreak(label: string): Promise<{
    readonly scenario: ProofScenario;
    readonly old: ProofServer;
    readonly name: string;
  }> {
    ordinal += 1;
    const name = `${label}-${String(ordinal)}`;
    const scenario = await openProofScenario({
      name,
      hosts: [
        { hostId: POOL_HOST_ID, minor: 5 },
        { hostId: COMPUTER_HOST_ID, minor: 1 },
      ],
      seed: [SEED],
      seedPosition: 10,
      openedByApp: new Map(),
    });
    scenario.first.answerPosition = CONFIRMED_POSITION;
    scenario.type("vb");
    await scenario.settle();
    expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual([
      `${SEED} vb`,
    ]);
    // The pool takes the next word and does not answer it.
    scenario.first.answers = false;
    scenario.type("vc");
    await scenario.settle();
    expect(scenario.first.received()).toHaveLength(2);
    const old = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, ["old room words"], 7101),
      seedPosition: undefined,
    });
    await scenario.settle();
    scenario.first.stream()?.setStatus("reconnecting");
    await scenario.settle();
    scenario.type("vd");
    await scenario.settle();
    return { scenario, old, name };
  }

  function presentation(name: string): {
    readonly kind: string;
    readonly targetHostId: string;
  } {
    return getEpicSessionController().readTabSnapshot(
      `epic-${name}`,
      `tab-${name}`,
    ).presentation;
  }

  it("until the status fails the window stays on the pool, typeable, with no card and the words in the window; then the wait ends and the window goes to the computer, where the old document stays held", async () => {
    const { scenario, old, name } = await inTheBreak("old-then-fails");

    expect(scenario.shownBy(), "still the pool").toBe(POOL_HOST_ID);
    expect(presentation(name).kind).toBe("ready");
    expect(presentation(name).targetHostId).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} vb vc vd`]);
    expect(scenario.tryType("ve"), "typeable").toBe(true);
    await scenario.settle();
    expect(scenario.shown()).toEqual([`${SEED} vb vc vd ve`]);
    expect(scenario.unsynced(), "the words wait in the window").toBe(true);
    expect(old.received(), "nothing is sent to the old computer").toHaveLength(
      0,
    );
    expect(
      scenario.first.received(),
      "nothing more reaches the pool",
    ).toHaveLength(2);

    scenario.fail(scenario.first);
    await scenario.settle();

    expect(presentation(name).targetHostId, "the wait has ended").toBe(
      COMPUTER_HOST_ID,
    );
    expect(presentation(name).kind).not.toBe("failed");
    expect(scenario.shown()).toEqual([`${SEED} vb vc vd ve`]);
    expect(
      __getOpenEpicRegistryForTests().heldArtifactBody(
        `epic-${name}`,
        scenario.artifactId,
      ),
      "the old document stays held",
    ).not.toBeNull();
    expect(old.received(), "the old room takes nothing").toHaveLength(0);
    expect(textOf(old.doc, scenario.artifactId)).toEqual(["old room words"]);
  });

  it("when the connection comes back instead, the pool saves the words and the window stays there", async () => {
    const { scenario, old, name } = await inTheBreak("old-then-back");

    // The pool is back on the same session with the copy it had: it took no
    // word the window still holds.
    scenario.first.answers = true;
    scenario.first.answerPosition = CONFIRMED_POSITION + 1;
    scenario.restart(scenario.first, {
      minor: 5,
      seed: scenario.first.doc,
      seedPosition: CONFIRMED_POSITION,
    });
    await scenario.settle();

    expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual([
      `${SEED} vb vc vd`,
    ]);
    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(presentation(name).kind).toBe("ready");
    expect(presentation(name).targetHostId).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} vb vc vd`]);
    expect(scenario.unsynced(), "saved by the pool").toBe(false);
    expect(old.received(), "nothing is sent to the old computer").toHaveLength(
      0,
    );
  });
});
