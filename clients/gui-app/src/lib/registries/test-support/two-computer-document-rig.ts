/**
 * A task that two of the person's computers can serve and no pool, open in
 * one window with one document that both computers hold.
 *
 * The registry, the session controller, the stores and the runtime workers
 * are the app's own. Scripted are the two computers' frames, and nothing else:
 *   - the first computer serves the task and the document, takes every write
 *     its lane is sent and answers when the test says so;
 *   - a write a computer took is in the other computers' copies too, as the
 *     cloud's copy brings it there;
 *   - the first computer stops when the test says so, and the second serves.
 * The computers' copies hold the same text. They either share one history of
 * edits or each have a history of their own, as computers that each built
 * their copy from the saved text do.
 * The rig has no tile of its own: the test mounts the real one, and a
 * computer's document lane opens when that tile asks for the body.
 */
import { expect, onTestFinished, vi } from "vitest";
import { act } from "@testing-library/react";
import * as Y from "yjs";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  type EpicSessionPresentationState,
} from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  closeTestEpicTab,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  type CapturedPoolBodyLane,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  deliverPositionedDoc,
  deliverPositionedDocAck,
  documentParagraphs,
  openTaskLanes,
  WAIT_RIG_BASE_TEXT,
  waitForWorkerOutcome,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { useAuthStore } from "@/stores/auth/auth-store";

export const FIRST_COMPUTER_ID = "host-a";
export const SECOND_COMPUTER_ID = "host-b";
/** A computer that is switched off until the test starts it. */
export const THIRD_COMPUTER_ID = "host-c";

/** The position both copies stand at before anyone types. */
const FIRST_POSITION = 5;

type Computer = "first" | "second" | "third";

const COMPUTER_IDS = {
  first: FIRST_COMPUTER_ID,
  second: SECOND_COMPUTER_ID,
  third: THIRD_COMPUTER_ID,
} as const;

/** What the app still keeps of a task besides the session it shows. */
export interface KeptWork {
  /** The task counts as having changes no computer has. */
  readonly unsynced: boolean;
  /** Sessions the app replaced and still keeps for what they hold. */
  readonly keptSessions: number;
  /** Of those, the ones kept as a source of document changes to place. */
  readonly keptAsSources: number;
  /** Documents shown from a replaced session's text. */
  readonly heldDocuments: readonly string[];
}

export const NOTHING_KEPT: KeptWork = {
  unsynced: false,
  keptSessions: 0,
  keptAsSources: 0,
  heldDocuments: [],
};

/**
 * What the first computer is to the app. Listed, the app has it among its
 * computers, holds a client for it, and reads who owns a session on it from
 * that listing; `"this computer"` is the one the app itself runs on. Not
 * listed, the app has no client for either computer, as in the suites that
 * script only the selection.
 */
export type FirstComputerKind =
  | "not listed"
  | "another computer"
  | "this computer";

/** Whether the computers' copies of the document share their edits' ids. */
export type DocumentCopies =
  | "share one history"
  | "each have a history of their own";

/** The user of `createRequestContextFixture`'s default identity. */
const LISTED_USER_ID = "user-fixture-1";

/** How long the rig waits for the app to open a session or a lane. */
const STEP_LIMIT_MS = 3000;

/** `step`, or an error that names it when the app never gets there. */
function within<T>(step: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const limit = setTimeout(() => {
      reject(new Error(`The app never reached: ${what}`));
    }, STEP_LIMIT_MS);
    step.then(
      (value) => {
        clearTimeout(limit);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(limit);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export interface TwoComputerRig {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string;
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
  /** The host that serves the tab's session now. */
  servingHostId(): string | null;
  presentation(): EpicSessionPresentationState;
  /** Drives every worker until it has nothing more to do. */
  flush(): Promise<void>;
  /**
   * Every session the app opened, in order: whose it is, whether its task
   * lanes are still open, and how many document lanes it asked for.
   */
  sessions(): string[];
  /** The paragraphs of a computer's copy of the document. */
  holds(computer: Computer): string[];
  /**
   * The Yjs client ids present in the first and second computers' copies of
   * the document, and any client id they have in common.
   */
  histories(): {
    readonly first: readonly number[];
    readonly second: readonly number[];
    readonly common: readonly number[];
  };
  /**
   * The position of the last answer the app got to a write, and the position
   * each computer stated when it last served the document.
   */
  positions(): string;
  /** Whether the app has asked a computer for the document and still does. */
  asksForDocument(computer: Computer): boolean;
  /** What the app still keeps of the task besides the session it shows. */
  kept(): KeptWork;
  /** The person closes the task's tab. */
  closeTask(): Promise<void>;
  /** The first computer serves the document to the tile that asked for it. */
  firstComputerServesBody(): Promise<void>;
  /**
   * The first computer takes what its lane was sent and answers it; the
   * second computer's copy has it too. Returns how many writes it took.
   */
  firstComputerSaves(): Promise<number>;
  /**
   * The first computer takes what its lane was sent, and the cloud's copy
   * brings it to the other computers, but its answer never reaches the app.
   * Returns how many writes it took.
   */
  firstComputerSavesWithoutAnswering(): Promise<number>;
  /**
   * The first computer's connections break, as when it is shutting down:
   * the task's lanes and the document's lane read "reconnecting". It still
   * serves the task as far as the app knows.
   */
  firstComputerLosesConnection(): void;
  /**
   * The first computer is gone: its session is lost and it refuses to be
   * dialled. Whatever its lane was sent and it never took is saved nowhere.
   */
  firstComputerStops(): Promise<void>;
  /**
   * The app's list of computers no longer has the first computer, as while
   * the app's own computer is stopped. Only for a listed first computer.
   */
  firstComputerLeavesList(): void;
  /**
   * The first computer's version falls below the app's minimum (`2.0.0`), as
   * when the minimum is raised while the person is typing. Only for a listed
   * first computer.
   */
  firstComputerVersionFallsBelowMinimum(): void;
  /**
   * The first computer's version falls below the app's minimum (`2.0.0`) and
   * its directory row drops its owner (`null`). Only for a listed first
   * computer.
   */
  firstComputerVersionFallsBelowMinimumWithoutOwner(): void;
  /**
   * The first computer updates back to the app's minimum version (`2.0.0`).
   * Only for a listed first computer.
   */
  firstComputerUpdatesToMinimum(): void;
  /**
   * The first computer's public key changes under the same id while still
   * owned by the same person. Only for a listed remote first computer.
   */
  firstComputerRotatesIdentity(): void;
  /**
   * The first computer changes to another owner (and public key) under the
   * same id. Only for a listed remote first computer.
   */
  firstComputerChangesOwner(): void;
  /**
   * Another account signs in on the window.
   */
  anotherAccountSignsIn(): void;
  /**
   * The app loads the task again from nothing, as when the person presses
   * the retry of a failed load.
   */
  appLoadsTaskAgain(): void;
  /** The first computer serves the task's records to the session it has. */
  firstComputerServesTaskAgain(): Promise<void>;
  /** The app's worker for the session it shows dies. */
  appWorkerDies(): void;
  /** The person presses Retry on the task's failed session. */
  personRetriesTask(): Promise<void>;
  /** The first computer opens the task for the app's newest session. */
  firstComputerOpensTaskAgain(): Promise<void>;
  /**
   * The app makes its connection set-up anew, as it does when its own
   * computer goes missing: a new client for every computer. Only for a listed
   * first computer.
   */
  appSetsUpConnectionsAnew(): void;
  /**
   * The second computer opens the task for the app's newest session. The app
   * may have given up an earlier session on it and begun another.
   */
  secondComputerOpensTask(): Promise<void>;
  /** The second computer serves its copy of the document. */
  secondComputerServesBody(): Promise<void>;
  /** The second computer takes what its lane was sent and answers it. */
  secondComputerSaves(): Promise<number>;
  /** The second computer is gone, as the first was; a started third serves. */
  secondComputerStops(): Promise<void>;
  /** The third computer is switched on and the app can reach it. */
  thirdComputerStarts(): void;
  thirdComputerOpensTask(): Promise<void>;
  thirdComputerServesBody(): Promise<void>;
  thirdComputerSaves(): Promise<number>;
}

export async function openOnTwoComputers(
  name: string,
  firstComputer: FirstComputerKind,
  copies: DocumentCopies,
): Promise<TwoComputerRig> {
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  const artifactId = `spec-${name}`;
  const listed = firstComputer !== "not listed";
  const local = firstComputer === "this computer";
  const userId = listed ? LISTED_USER_ID : "synthetic-user";
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
  // The app's list of computers, and one client that reaches each by its id,
  // as the app's own binding gives the session controller.
  const LISTED_OWNER: RemoteHostDirectoryEntry["owner"] = {
    kind: "user",
    id: LISTED_USER_ID,
  };
  const remoteRow = (
    hostId: string,
    publicKey: string,
    appVersion: string,
    owner: RemoteHostDirectoryEntry["owner"],
  ): RemoteHostDirectoryEntry => ({
    ...mockRemoteHostEntry,
    hostId,
    label: hostId,
    version: appVersion,
    publicKey,
    pqPublicKey: null,
    owner,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion,
      lastSeenAt: null,
    },
  });
  const rows = new Map<string, HostDirectoryEntry>([
    [
      FIRST_COMPUTER_ID,
      local
        ? {
            ...mockLocalHostEntry,
            hostId: FIRST_COMPUTER_ID,
            version: "2.0.0",
            owner: LISTED_OWNER,
          }
        : remoteRow(FIRST_COMPUTER_ID, "pubkey-a", "2.0.0", LISTED_OWNER),
    ],
    [
      SECOND_COMPUTER_ID,
      remoteRow(SECOND_COMPUTER_ID, "pubkey-b", "2.0.0", LISTED_OWNER),
    ],
  ]);
  // The app's connection set-up: one client for its list of computers and a
  // requester per computer off it. The app makes all of it anew when its own
  // computer goes missing or comes back.
  const setUpConnections = (activeUserId: string): void => {
    const appClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `request-${name}`,
        handlers: {},
      }),
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) => rows.get(hostId) ?? null,
    });
    appClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: activeUserId,
          username: activeUserId,
          providerHandle: null,
        },
      }),
    );
    const requesters = new Map<string, HostClient<HostRpcRegistry>>();
    const defaults = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment({
      ...defaults,
      openTransport: (hostId) => {
        const row = rows.get(hostId) ?? null;
        if (
          row !== null &&
          hostDirectoryEntryNeedsUpdate(row, MINIMUM_HOST_VERSION)
        ) {
          throw new Error(`Host ${hostId} is below the minimum version`);
        }
        return defaults.openTransport(hostId);
      },
      resolveHostClient: (hostId) => {
        const known = requesters.get(hostId);
        if (known !== undefined) return known;
        const requester = appClient.createRequesterForHostId(hostId);
        requesters.set(hostId, requester);
        return requester;
      },
      hostListed: (hostId) => rows.has(hostId),
    });
  };
  if (listed) setUpConnections(LISTED_USER_ID);
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  const workerDies = tapRuntimeWorkerFatals();
  const remote = (hostId: string) => ({
    hostId,
    kind: "remote" as const,
    teamOwned: false,
    route: "relay" as const,
  });
  const fleet = [
    local
      ? {
          hostId: FIRST_COMPUTER_ID,
          kind: "local" as const,
          teamOwned: false,
          route: "direct" as const,
        }
      : remote(FIRST_COMPUTER_ID),
    remote(SECOND_COMPUTER_ID),
  ];
  const authority: SelectionAuthorityFixture = mountTestSelectionAuthority({
    hosts: fleet,
    ...(local ? { localHostId: FIRST_COMPUTER_ID } : {}),
    readyComputers: [FIRST_COMPUTER_ID, SECOND_COMPUTER_ID],
    authenticatedSessions: true,
    pool: "disabled",
  });

  const written = (clientID: number): Y.Doc => {
    const doc = new Y.Doc();
    doc.clientID = clientID;
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(WAIT_RIG_BASE_TEXT)]);
    doc
      .getXmlFragment(artifactBodyFragmentName(artifactId))
      .insert(0, [paragraph]);
    return doc;
  };
  const seed = written(7000);
  const history = Y.encodeStateAsUpdate(seed);
  seed.destroy();
  const copyOf = (clientID: number): Y.Doc => {
    if (copies === "each have a history of their own") {
      const own = written(clientID);
      onTestFinished(() => own.destroy());
      return own;
    }
    const doc = new Y.Doc();
    Y.applyUpdate(doc, history);
    doc.clientID = clientID;
    onTestFinished(() => doc.destroy());
    return doc;
  };
  /** Makes `to` read as `from` does, by its own edits. */
  const bringText = (to: Y.Doc, from: Y.Doc): void => {
    const wanted = documentParagraphs(artifactId, from);
    const fragment = to.getXmlFragment(artifactBodyFragmentName(artifactId));
    const canDiffInPlace =
      fragment.length === wanted.length &&
      wanted.every((_, index) => {
        const paragraph = fragment.get(index);
        return (
          paragraph instanceof Y.XmlElement &&
          paragraph.length === 1 &&
          paragraph.get(0) instanceof Y.XmlText
        );
      });
    if (!canDiffInPlace) {
      to.transact(() => {
        if (fragment.length > 0) fragment.delete(0, fragment.length);
        fragment.insert(
          0,
          wanted.map((line) => {
            const paragraph = new Y.XmlElement("paragraph");
            paragraph.insert(0, [new Y.XmlText(line)]);
            return paragraph;
          }),
        );
      });
      return;
    }
    const currentParagraphs = documentParagraphs(artifactId, to);
    wanted.forEach((next, index) => {
      const paragraph = fragment.get(index);
      const text =
        paragraph instanceof Y.XmlElement && paragraph.length === 1
          ? paragraph.get(0)
          : null;
      if (!(text instanceof Y.XmlText))
        throw new Error("the rig brings over plain paragraphs only");
      const now = currentParagraphs[index] ?? "";
      let same = 0;
      while (
        same < now.length &&
        same < next.length &&
        now[same] === next[same]
      )
        same += 1;
      let tail = 0;
      while (
        tail < now.length - same &&
        tail < next.length - same &&
        now[now.length - 1 - tail] === next[next.length - 1 - tail]
      )
        tail += 1;
      to.transact(() => {
        text.delete(same, now.length - same - tail);
        text.insert(same, next.slice(same, next.length - tail));
      });
    });
  };
  const computers = {
    first: {
      index: 0,
      epoch: `${name}-first`,
      doc: copyOf(8000),
      took: 0,
      lane: null as CapturedPoolBodyLane | null,
    },
    second: {
      index: 1,
      epoch: `${name}-second`,
      doc: copyOf(9000),
      took: 0,
      lane: null as CapturedPoolBodyLane | null,
    },
    third: {
      index: 2,
      epoch: `${name}-third`,
      doc: copyOf(9500),
      took: 0,
      lane: null as CapturedPoolBodyLane | null,
    },
  };
  const everyCopy = [
    computers.first.doc,
    computers.second.doc,
    computers.third.doc,
  ];
  let position = FIRST_POSITION;
  let lastAnswer: number | null = null;
  const seeds: string[] = [];
  const guidOf = (computer: Computer): string =>
    `${computers[computer].epoch}-guid-${artifactId}`;

  const flush = async (): Promise<void> => {
    for (let pass = 0; pass < 6; pass += 1) {
      await act(async () => {
        if (!vi.isFakeTimers()) {
          for (const worker of spy.workers) await worker.flush();
          return;
        }
        const pending = { done: false };
        const flushed = Promise.all(
          spy.workers.map((worker) => worker.flush()),
        ).finally(() => {
          pending.done = true;
        });
        for (let tick = 0; !pending.done; tick += 1) {
          if (tick === 100)
            throw new Error("the rig's worker pipe did not settle");
          await vi.advanceTimersByTimeAsync(1);
        }
        await flushed;
      });
    }
  };

  const opened = new Set<Computer>();
  let newestOpened = -1;
  /** `stopping` is gone; the selection moves to `next`. */
  const stops = async (stopping: Computer, next: Computer): Promise<void> => {
    let { servingPeer } = authority.goCold(COMPUTER_IDS[stopping]);
    // The app first tries to start its own computer again; the selection
    // moves on once that try has failed, which the fixture's does at once.
    for (
      let pass = 0;
      pass < 5 &&
      (servingPeer?.kind !== "computer" ||
        servingPeer.hostId !== COMPUTER_IDS[next]);
      pass += 1
    ) {
      await Promise.resolve();
      servingPeer = authority.advance(0).servingPeer;
    }
    expect(servingPeer).toEqual({
      kind: "computer",
      hostId: COMPUTER_IDS[next],
    });
  };

  const opensTask = async (computer: Computer): Promise<void> => {
    const served = computers[computer];
    // A session newer than every one a computer has opened already.
    await within(
      spy.waitForSession(newestOpened + 1),
      `a session on the ${computer} computer`,
    );
    if (newestOpened >= 0) {
      // The app may have given up an earlier session and begun another.
      await flush();
    }
    served.index = spy.sessions.length - 1;
    newestOpened = served.index;
    const session = spy.sessions.at(served.index);
    assertTestFixture(session, `expected the ${computer} computer's session`);
    openTaskLanes(session, served.epoch, [artifactId], []);
    opened.add(computer);
    await flush();
  };

  const servesBody = async (computer: Computer): Promise<void> => {
    const served = computers[computer];
    const worker = spy.workers.at(served.index);
    assertTestFixture(worker, `expected the ${computer} computer's worker`);
    const lane = await within(
      waitForWorkerOutcome(
        spy.waitForBodyLane(
          served.index,
          artifactId,
          (candidate) => !candidate.closed,
        ),
        worker,
      ),
      `the document's lane on the ${computer} computer`,
    );
    if (lane.authorityEpoch !== served.epoch)
      throw new Error(`expected the ${computer} computer's document lane`);
    served.lane = lane;
    served.took = 0;
    seeds.push(
      `the ${computer} computer served "${documentParagraphs(artifactId, served.doc).join(" / ")}" at position ${String(position)}`,
    );
    act(() => {
      lane.callbacks.onConnectionStatus("open", null, null, null);
      deliverPositionedDoc(lane, served.epoch, {
        docGuid: guidOf(computer),
        doc: served.doc,
        publishedSeq: position,
        readOnly: undefined,
      });
    });
    await flush();
  };

  const saves = async (
    computer: Computer,
    answers: boolean,
  ): Promise<number> => {
    const served = computers[computer];
    const { lane } = served;
    assertTestFixture(
      lane,
      `expected the ${computer} computer's document lane`,
    );
    let taken = 0;
    // Each answer lets the next batch out, so serve until a pass is quiet.
    for (let pass = 0; pass < 20; pass += 1) {
      await flush();
      const fresh = lane.updates.slice(served.took);
      if (fresh.length === 0) break;
      served.took = lane.updates.length;
      taken += fresh.length;
      for (const { update } of fresh) {
        Y.applyUpdate(served.doc, update);
        // The cloud's copy brings a saved write to the other computers too.
        for (const copy of everyCopy) {
          if (copy === served.doc) continue;
          if (copies === "share one history") Y.applyUpdate(copy, update);
          else bringText(copy, served.doc);
        }
      }
      position += 1;
      if (!answers) continue;
      const answered = position;
      lastAnswer = answered;
      act(() => {
        deliverPositionedDocAck(lane, served.epoch, {
          docGuid: guidOf(computer),
          coverageStateVectorBase64: encodeDocStateVectorBase64(served.doc),
          publishedSeq: answered,
        });
      });
    }
    await flush();
    return taken;
  };

  openTestEpicTab(tabId, epicId, "Two-computer task");
  const firstReady = spy.waitForSession(0);
  const detachSurface = controller.attachSurface(epicId, tabId);
  let tabClosed = false;
  // The person is looking at the task, so the app does not park it.
  setEpicSurfaceVisibility(epicId, tabId, true);
  onTestFinished(() => {
    setEpicSurfaceVisibility(epicId, tabId, false);
    if (!tabClosed) {
      tabClosed = true;
      detachSurface();
      closeTestEpicTab(tabId);
    }
  });
  await within(firstReady, "a session on the first computer");
  await opensTask("first");
  const firstWorker = spy.workers.at(0);
  assertTestFixture(firstWorker, "expected the first computer's worker");
  await waitForWorkerOutcome(
    new Promise<void>((resolve) => {
      if (registry.peek(epicId) !== null) {
        resolve();
        return;
      }
      let unsubscribe = (): void => undefined;
      unsubscribe = registry.subscribe(() => {
        if (registry.peek(epicId) === null) return;
        unsubscribe();
        resolve();
      });
    }),
    firstWorker,
  );
  expect(registry.peek(epicId)?.hostId).toBe(FIRST_COMPUTER_ID);

  return {
    epicId,
    tabId,
    artifactId,
    controller,
    spy,
    servingHostId: () => registry.peek(epicId)?.hostId ?? null,
    presentation: () => controller.readTabSnapshot(epicId, tabId).presentation,
    flush,
    sessions: () =>
      spy.sessions.map((session, index) => {
        const computer = (["first", "second", "third"] as const).find(
          (each) => computers[each].index === index && opened.has(each),
        );
        const whose =
          computer === undefined
            ? "a session no computer opened"
            : `${computer} computer`;
        let lanes = "task lanes open";
        if (session.status === null || session.state === null)
          lanes = "task lanes not opened";
        else if (session.statusClosed && session.stateClosed)
          lanes = "task lanes closed";
        const documents = session.bodyLanes.filter((lane) => !lane.closed);
        return `${String(index)}: ${whose}, ${lanes}, ${String(documents.length)} of ${String(session.bodyLanes.length)} document lanes open`;
      }),
    holds: (computer) =>
      documentParagraphs(artifactId, computers[computer].doc),
    histories: () => {
      const clientsOf = (doc: Y.Doc): number[] =>
        [...Y.decodeStateVector(Y.encodeStateVector(doc)).entries()]
          .filter(([, clock]) => clock > 0)
          .map(([client]) => client)
          .sort((a, b) => a - b);
      const first = clientsOf(computers.first.doc);
      const second = clientsOf(computers.second.doc);
      const secondSet = new Set(second);
      return {
        first,
        second,
        common: first.filter((client) => secondSet.has(client)),
      };
    },
    firstComputerServesBody: () => servesBody("first"),
    positions: () =>
      [
        `last answer to the app at position ${String(lastAnswer)}`,
        ...seeds,
      ].join("; "),
    asksForDocument: (computer) =>
      opened.has(computer) &&
      (spy.sessions
        .at(computers[computer].index)
        ?.bodyLanes.some((lane) => !lane.closed) ??
        false),
    kept: () => ({
      unsynced: registry.hasUnsyncedEdits(epicId),
      keptSessions: registry.retainedCountForTests(epicId),
      keptAsSources: registry.bodyCarrySources(epicId).length,
      heldDocuments: registry
        .heldArtifactBodies(epicId)
        .map((body) => body.artifactId),
    }),
    closeTask: async () => {
      act(() => {
        setEpicSurfaceVisibility(epicId, tabId, false);
        if (!tabClosed) {
          tabClosed = true;
          detachSurface();
          closeTestEpicTab(tabId);
        }
      });
      await flush();
    },
    firstComputerSaves: () => saves("first", true),
    firstComputerSavesWithoutAnswering: () => saves("first", false),
    firstComputerLosesConnection: () => {
      const session = spy.sessions.at(0);
      assertTestFixture(session, "expected the first computer's session");
      act(() => {
        session.status?.onConnectionStatus("reconnecting", null, null, null);
        session.state?.onConnectionStatus("reconnecting", null, null, null);
        for (const lane of session.bodyLanes) {
          if (!lane.closed)
            lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
        }
      });
    },
    firstComputerStops: () => stops("first", "second"),
    firstComputerLeavesList: () => {
      if (!listed) throw new Error("The app does not list the first computer");
      rows.delete(FIRST_COMPUTER_ID);
      // The app hears of a changed row from its directory; here the
      // controller is woken through the selection it also listens to.
      authority.advance(0);
    },
    firstComputerVersionFallsBelowMinimum: () => {
      if (!listed) throw new Error("The app does not list the first computer");
      rows.set(
        FIRST_COMPUTER_ID,
        local
          ? {
              ...mockLocalHostEntry,
              hostId: FIRST_COMPUTER_ID,
              version: "1.5.4",
              owner: LISTED_OWNER,
            }
          : remoteRow(FIRST_COMPUTER_ID, "pubkey-a", "1.5.4", LISTED_OWNER),
      );
      authority.advance(0);
    },
    firstComputerVersionFallsBelowMinimumWithoutOwner: () => {
      if (!listed) throw new Error("The app does not list the first computer");
      rows.set(
        FIRST_COMPUTER_ID,
        local
          ? {
              ...mockLocalHostEntry,
              hostId: FIRST_COMPUTER_ID,
              version: "1.5.4",
              owner: null,
            }
          : remoteRow(FIRST_COMPUTER_ID, "pubkey-a", "1.5.4", null),
      );
      authority.advance(0);
    },
    firstComputerUpdatesToMinimum: () => {
      if (!listed) throw new Error("The app does not list the first computer");
      rows.set(
        FIRST_COMPUTER_ID,
        local
          ? {
              ...mockLocalHostEntry,
              hostId: FIRST_COMPUTER_ID,
              version: "2.0.0",
              owner: LISTED_OWNER,
            }
          : remoteRow(FIRST_COMPUTER_ID, "pubkey-a", "2.0.0", LISTED_OWNER),
      );
      authority.advance(0);
    },
    firstComputerRotatesIdentity: () => {
      if (!listed || local)
        throw new Error("Identity rotation requires a listed remote computer");
      rows.set(
        FIRST_COMPUTER_ID,
        remoteRow(FIRST_COMPUTER_ID, "pubkey-a-rotated", "2.0.0", LISTED_OWNER),
      );
      authority.advance(0);
    },
    firstComputerChangesOwner: () => {
      if (!listed || local)
        throw new Error("Owner change requires a listed remote computer");
      rows.set(
        FIRST_COMPUTER_ID,
        remoteRow(FIRST_COMPUTER_ID, "pubkey-other-owner", "2.0.0", {
          kind: "user",
          id: "other-owner",
        }),
      );
      authority.advance(0);
    },
    anotherAccountSignsIn: () => {
      const otherUser = "user-fixture-2";
      useAuthStore.setState({
        status: "signed-in",
        profile: { userId: otherUser, userName: otherUser, email: otherUser },
        contextMetadata: { userId: otherUser, username: otherUser },
      });
      if (listed) setUpConnections(otherUser);
      authority.advance(0);
    },
    appLoadsTaskAgain: () => {
      act(() => registry.requestFreshSnapshot(epicId));
    },
    appWorkerDies: () => {
      const dies = workerDies.at(newestOpened);
      assertTestFixture(dies, "expected the shown session's worker");
      act(() => dies());
    },
    personRetriesTask: async () => {
      act(() => controller.retry(epicId));
      await flush();
    },
    firstComputerOpensTaskAgain: () => opensTask("first"),
    firstComputerServesTaskAgain: async () => {
      const session = spy.sessions.at(computers.first.index);
      assertTestFixture(session, "expected the first computer's session");
      openTaskLanes(session, computers.first.epoch, [artifactId], []);
      await flush();
    },
    appSetsUpConnectionsAnew: () => {
      if (!listed) throw new Error("The app does not list the first computer");
      setUpConnections(LISTED_USER_ID);
    },
    secondComputerOpensTask: () => opensTask("second"),
    secondComputerServesBody: () => servesBody("second"),
    secondComputerSaves: () => saves("second", true),
    secondComputerStops: () => stops("second", "third"),
    thirdComputerStarts: () => {
      authority.publishFleet(
        [...fleet, remote(THIRD_COMPUTER_ID)],
        local ? FIRST_COMPUTER_ID : null,
      );
      // Starting it takes the task from nobody.
      expect(authority.connectComputer(THIRD_COMPUTER_ID).servingPeer).toEqual({
        kind: "computer",
        hostId: SECOND_COMPUTER_ID,
      });
    },
    thirdComputerOpensTask: () => opensTask("third"),
    thirdComputerServesBody: () => servesBody("third"),
    thirdComputerSaves: () => saves("third", true),
  };
}
