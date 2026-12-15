/**
 * A planned return from the pool to the computer, and the window's network
 * breaks for some seconds, to the pool and to the computer alike: all of the
 * pool's connections of the window break together, the task's lanes as well
 * as each document's. The person goes on typing. The network comes back, and
 * the two connections return a moment apart, in either order. The window ends
 * on the computer, synced, with every word once and the other person's words
 * in, without a reload. The pool answers with a position; the computer's
 * answer has none, and its copy takes in the pool's saves later. Servers are
 * scripted (`test-support/epic-session-wait-rig.ts`).
 */
import { describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  openWaitRig,
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  HOST_STARTING_BUDGET_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import {
  createNetworkWait,
  expectEndedOnComputer,
  type NetworkWait,
} from "@/lib/registries/test-support/epic-session-wait-rig-network";

const ANSWERED = " a01";
const UNANSWERED = " u02";
const IN_THE_BREAK = " b03";
const AFTER = " c04";

type Order = "the computer first" | "the pool first";
const ORDERS: readonly Order[] = ["the computer first", "the pool first"];

describe("the window's network breaks during a planned return", () => {
  useWaitRigHooks();

  /**
   * The pool answered `a01` of each document; the return has begun and the
   * computer's connection is not up. `u02` was sent from the first `sending`
   * documents and not answered.
   */
  const returning = async (
    name: string,
    options: { documents: number; sending: number },
  ): Promise<{
    rig: WaitRig;
    computer: WaitRigComputer;
    wait: NetworkWait;
    ids: string[];
  }> => {
    const rig = await openWaitRig({
      name,
      documentCount: options.documents,
      openDocumentCount: options.documents,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      withoutPositionCount: 0,
      statesPositions: { pool: true, computer: true },
    });
    const ids = rig.documents.map((d) => d.artifactId);
    const computer = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: false,
    });
    const wait = createNetworkWait(rig, computer);
    for (const id of ids) {
      rig.insert(id, ANSWERED);
      await rig.flush();
      expect(rig.poolTakes(id), "a01, sent").toBe(1);
      expect(await wait.poolAnswers(id), "a01, answered").toBe(true);
    }
    for (const id of ids.slice(0, options.sending)) {
      rig.insert(id, UNANSWERED);
      await rig.flush();
      expect(rig.poolLaneOf(id).updates.length, "u02, sent").toBe(2);
    }
    return { rig, computer, wait, ids };
  };

  const typeEverywhere = async (
    rig: WaitRig,
    ids: readonly string[],
    word: string,
  ): Promise<void> => {
    for (const id of ids) rig.insert(id, word);
    await rig.flush();
  };

  /** The network is back: the two connections return in the order given. */
  const networkBack = async (
    wait: NetworkWait,
    order: Order,
  ): Promise<void> => {
    if (order === "the computer first") {
      await wait.computerBack();
      await wait.poolBack();
    } else {
      await wait.poolBack();
      await wait.computerBack();
    }
  };

  const expectAllWords = (rig: WaitRig, ids: readonly string[]): void => {
    for (const id of ids) {
      const sending = id === ids[0];
      expectEndedOnComputer(
        rig,
        id,
        [ANSWERED, ...(sending ? [UNANSWERED] : []), IN_THE_BREAK, AFTER],
        true,
      );
    }
  };

  describe.each(ORDERS)("%s", (order) => {
    it("one word sent and unanswered, one typed in the break, one typed after: the window ends on the computer, synced, each word once", async () => {
      const { rig, wait, ids } = await returning(`first-${order}`, {
        documents: 1,
        sending: 1,
      });
      wait.breaks();
      await typeEverywhere(rig, ids, IN_THE_BREAK);
      await networkBack(wait, order);
      await typeEverywhere(rig, ids, AFTER);
      await wait.finishOnComputer();

      expectAllWords(rig, ids);
    });

    it("another person typed in the same line on the pool while the network was away", async () => {
      const { rig, wait, ids } = await returning(`line-${order}`, {
        documents: 1,
        sending: 1,
      });
      wait.breaks();
      await typeEverywhere(rig, ids, IN_THE_BREAK);
      wait.otherPersonTypes(ids[0], "in the line", " vo");
      await networkBack(wait, order);
      await typeEverywhere(rig, ids, AFTER);
      await wait.finishOnComputer();

      expectAllWords(rig, ids);
      expect(rig.shown(ids[0]).join("\n")).toContain(" vo");
    });

    it("another person typed in another paragraph on the pool while the network was away", async () => {
      const { rig, wait, ids } = await returning(`paragraph-${order}`, {
        documents: 1,
        sending: 1,
      });
      wait.breaks();
      await typeEverywhere(rig, ids, IN_THE_BREAK);
      wait.otherPersonTypes(ids[0], "in a paragraph", "the other paragraph");
      await networkBack(wait, order);
      await typeEverywhere(rig, ids, AFTER);
      await wait.finishOnComputer();

      expectAllWords(rig, ids);
      expect(rig.shown(ids[0])).toContain("the other paragraph");
    });

    it("two documents are open and only one has a word sent and unanswered", async () => {
      const { rig, wait, ids } = await returning(`two-${order}`, {
        documents: 2,
        sending: 1,
      });
      wait.breaks();
      await typeEverywhere(rig, ids, IN_THE_BREAK);
      await networkBack(wait, order);
      await typeEverywhere(rig, ids, AFTER);
      await wait.finishOnComputer();

      expectAllWords(rig, ids);
    });
  });

  it("the pool's copy comes some seconds after its other connections, with the word it saved: the window stays on the pool and takes keys meanwhile, then ends on the computer with each word once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rig, wait, ids } = await returning("copy-later", {
      documents: 1,
      sending: 1,
    });
    wait.breaks();
    await typeEverywhere(rig, ids, IN_THE_BREAK);
    await wait.poolTasksBack();
    await wait.computerBack();
    await typeEverywhere(rig, ids, AFTER);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(rig.servingHostId(), "the window stays on the pool").toBe(
      POOL_HOST_ID,
    );
    await wait.poolDocumentsBack();
    await wait.finishOnComputer();

    expectAllWords(rig, ids);
  });

  describe("guards", () => {
    it("the window owes nothing when the network breaks: it moves with no extra wait", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { rig, computer, wait, ids } = await returning("owes-nothing", {
        documents: 1,
        sending: 0,
      });
      wait.breaks();
      await wait.computerBack();
      await rig.computerTakesPoolSaveAt(computer, ids[0], 11);

      await waitFor(() => expect(rig.servingHostId()).toBe("host-a"));
    });

    it("the person types at every moment, and what is typed in the break arrives once", async () => {
      const { rig, computer, wait, ids } = await returning("every-moment", {
        documents: 1,
        sending: 1,
      });
      const [id] = ids;
      wait.breaks();
      rig.type(id, " k01");
      await wait.computerBack();
      rig.type(id, " k02");
      await wait.poolBack();
      rig.type(id, " k03");
      await rig.flush();
      await wait.finishOnComputer();
      rig.type(id, " k04");
      await rig.flush();
      await rig.computerServes(computer, id);

      expectEndedOnComputer(
        rig,
        id,
        [ANSWERED, UNANSWERED, " k01", " k02", " k03", " k04"],
        true,
      );
    });
  });
});

describe("a window on a computer that loses its serving peer", () => {
  useWaitRigHooks();
  const EPIC = "epic-computer-gone";
  const TAB = "tab-computer-gone";

  /** The window shows computer A's session; nothing else is scripted yet. */
  async function openOnComputer(pool: "ready" | "offline" | "disabled") {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: ["host-a"],
      pool,
    });
    const controller = getEpicSessionController();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    openTestEpicTab(TAB, EPIC, "Computer gone");
    controller.attachSurface(EPIC, TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    seedLanes(spy.sessions.at(0), "outgoing-epoch", "Computer gone");
    await waitFor(() =>
      expect(controller.readTabSnapshot(EPIC, TAB).presentation.kind).toBe(
        "ready",
      ),
    );
    const registry = __getOpenEpicRegistryForTests();
    return {
      authority,
      controller,
      spy,
      registry,
      displayed: registry.peek(EPIC),
    };
  }

  it("keeps the displayed session behind `establishing` while no server serves, whether the authority reads connecting or offline", async () => {
    const { authority, controller, registry, displayed } =
      await openOnComputer("offline");
    const seen: string[] = [];
    const stop = controller.subscribe(() => {
      seen.push(controller.readTabSnapshot(EPIC, TAB).presentation.kind);
    });

    act(() => {
      authority.goCold("host-a");
    });
    expect(authority.snapshot().noPeerPresentation).toBe("connecting");
    expect(controller.readTabSnapshot(EPIC, TAB).presentation).toMatchObject({
      kind: "establishing",
      targetHostId: null,
    });
    expect(registry.peek(EPIC)).toBe(displayed);

    act(() => {
      authority.advance(HOST_STARTING_BUDGET_MS);
    });
    expect(authority.snapshot().noPeerPresentation).toBe("offline");
    expect(controller.readTabSnapshot(EPIC, TAB).presentation).toMatchObject({
      kind: "establishing",
      targetHostId: null,
    });
    expect(registry.peek(EPIC)).toBe(displayed);
    stop();
    expect(seen).not.toContain("failed");
  });

  it("fails at once when the authority presents nothing, as without Traycer cloud", async () => {
    const { authority, controller, registry, displayed } =
      await openOnComputer("disabled");

    act(() => {
      authority.goCold("host-a");
    });
    expect(authority.snapshot().noPeerPresentation).toBeNull();
    expect(controller.readTabSnapshot(EPIC, TAB).presentation).toMatchObject({
      kind: "failed",
      targetHostId: null,
    });
    expect(registry.peek(EPIC)).toBe(displayed);
  });

  it("presents a definite refusal of the pool at once, and no attempt is pending", async () => {
    const { authority, controller, spy } = await openOnComputer("ready");
    act(() => {
      authority.goCold("host-a");
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const refused = spy.sessions.at(1);
    assertPoolTaskLanes(refused, "expected the pool candidate's lanes");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    act(() =>
      refused.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "EPIC_NOT_FOUND",
            reason: "EPIC_NOT_FOUND",
            retryable: false,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      ),
    );

    const presentation = controller.readTabSnapshot(EPIC, TAB).presentation;
    expect(presentation).toMatchObject({
      kind: "failed",
      targetHostId: POOL_HOST_ID,
    });
    expect(presentation).not.toMatchObject({ successorPending: true });
  });
});

describe("a task fails over to another ready computer", () => {
  useWaitRigHooks();

  it("goes from the local computer to a ready remote, with no session on the pool in between", async () => {
    const epicId = "failover-while-serving";
    const tabId = "failover-while-serving-tab";
    const own = "host-l";
    const remote = "host-q";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: own, kind: "local", teamOwned: false, route: "direct" },
        { hostId: remote, kind: "remote", teamOwned: false, route: "relay" },
      ],
      localHostId: own,
      readyComputers: [own],
      authenticatedSessions: true,
    });
    openTestEpicTab(tabId, epicId, "Failover task");
    controller.attachSurface(epicId, tabId);
    setEpicSurfaceVisibility(epicId, tabId, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    expect(registry.peek(epicId)?.hostId).toBe(own);

    authority.connectComputer(remote);
    expect(
      authority.snapshot().servingPeer,
      "the local computer keeps serving while the remote is ready",
    ).toEqual({ kind: "computer", hostId: own });
    expect(spy.sessions).toHaveLength(1);
    authority.loseSession(own);
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));

    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: remote,
    });
    expect(spy.sessions, "one move, and none through the pool").toHaveLength(2);
    setEpicSurfaceVisibility(epicId, tabId, false);
  });
});
