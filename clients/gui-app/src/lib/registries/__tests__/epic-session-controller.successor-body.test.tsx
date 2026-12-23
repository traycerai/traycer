/**
 * Does the new server's copy hold what the old one confirmed? One document
 * moves from server to server while the window is open on it. The app is the
 * real one; the servers' frames are scripted at the minor each stream
 * negotiated (`test-support/successor-body-rig.ts`).
 *
 * Each case says what the window shows, what each server was sent, and what
 * each server's copy is in the end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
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
  firstParagraphText,
  OTHER_COMPUTER_HOST_ID,
  openProofScenario,
  replaceWord,
  setBoldFirst,
  textOf,
  typeAtEnd,
  type OpenedCopy,
  type ProofHost,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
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
const pool = (minor: number): ProofHost => ({
  hostId: POOL_HOST_ID,
  minor,
});
const computer = (minor: number): ProofHost => ({
  hostId: COMPUTER_HOST_ID,
  minor,
});
const otherComputer = (minor: number): ProofHost => ({
  hostId: OTHER_COMPUTER_HOST_ID,
  minor,
});

let ordinal = 0;
/** The document the window opens on `hosts[0]`, at `seedPosition` when it is on the chain. */
function open(
  label: string,
  hosts: readonly ProofHost[],
  seedPosition: number | undefined,
): Promise<ProofScenario> {
  return openWithAppSessions(label, hosts, seedPosition, new Map());
}

/** The same, with sessions the app opens by itself and the copy each serves. */
function openWithAppSessions(
  label: string,
  hosts: readonly ProofHost[],
  seedPosition: number | undefined,
  openedByApp: ReadonlyMap<number, OpenedCopy>,
): Promise<ProofScenario> {
  ordinal += 1;
  return openProofScenario({
    name: `${label}-${String(ordinal)}`,
    hosts,
    seed: [SEED],
    seedPosition,
    openedByApp,
  });
}

describe("the successor holds what the old server confirmed", () => {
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
    vi.useRealTimers();
  });

  /**
   * The person types each word in turn and the server takes and answers it, at
   * the position given (none for a server that cannot state one). Each word is
   * one batch.
   */
  async function confirmWords(
    scenario: ProofScenario,
    server: ProofServer,
    words: readonly {
      readonly word: string;
      readonly position: number | undefined;
    }[],
  ): Promise<void> {
    for (const [index, { word, position }] of words.entries()) {
      server.answerPosition = position;
      scenario.type(word);
      await scenario.settle();
      expect(server.received()).toHaveLength(index + 1);
      expect(textOf(server.doc, scenario.artifactId)).toEqual([
        `${SEED} ${words
          .slice(0, index + 1)
          .map((entry) => entry.word)
          .join(" ")}`,
      ]);
    }
  }

  /** Every batch any computer of the scenario was sent. */
  function sentToComputers(scenario: ProofScenario): readonly unknown[] {
    return scenario
      .servers()
      .filter((server) => server.hostId !== POOL_HOST_ID)
      .flatMap((server) => server.received());
  }

  describe("never: the document is on the chain and the computer is below minor 2", () => {
    it("a window that owes nothing does not follow the computer's old text, and what is typed is saved by the pool", async () => {
      const scenario = await open(
        "never-owes-nothing",
        [pool(5), computer(1)],
        10,
      );
      const { artifactId } = scenario;
      const old = await scenario.moveToNext({
        seed: bodyDoc(artifactId, ["old room words"], 7001),
        seedPosition: undefined,
      });
      await scenario.settle();

      expect(scenario.shown()).toEqual([SEED]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      scenario.type("vq1");
      await scenario.settle();

      expect(textOf(scenario.first.doc, artifactId)).toEqual([`${SEED} vq1`]);
      expect(scenario.shown()).toEqual([`${SEED} vq1`]);
      expect(old.received()).toHaveLength(0);
      expect(textOf(old.doc, artifactId)).toEqual(["old room words"]);
      expect(scenario.unsynced()).toBe(false);
    });

    it("a window with a confirmed word does not move to it, whatever its text is", async () => {
      const scenario = await open(
        "never-confirmed",
        [pool(5), computer(1)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: 11 },
      ]);
      // The old room serves exactly the confirmed text: by text alone it holds.
      const old = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7002),
        seedPosition: undefined,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      scenario.type("vc");
      await scenario.settle();

      expect(textOf(scenario.first.doc, artifactId)).toEqual([`${SEED} vb vc`]);
      expect(scenario.shown()).toEqual([`${SEED} vb vc`]);
      expect(old.received()).toHaveLength(0);
      expect(textOf(old.doc, artifactId)).toEqual([`${SEED} vb`]);
    });

    it("while the pool is reconnecting, the document stays on screen from the pool's copy and the typed words stay in the window", async () => {
      const scenario = await open(
        "never-pool-lost",
        [pool(5), computer(1)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: 11 },
      ]);
      const old = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7012),
        seedPosition: undefined,
      });
      await scenario.settle();
      scenario.lose(scenario.first);
      await scenario.settle();

      scenario.type("vc");
      await scenario.settle();

      expect(old.received()).toHaveLength(0);
      expect(scenario.shown()).toEqual([`${SEED} vb vc`]);
      expect(scenario.unsynced()).toBe(true);
      expect(scenario.first.received()).toHaveLength(1);
      expect(textOf(scenario.first.doc, artifactId)).toEqual([`${SEED} vb`]);
    });
  });

  describe("never: the pool is replaced while the document is open", () => {
    it("a typed word with no answer stays with the pool's copy, the computer is sent nothing, and the window reads unsynced", async () => {
      const scenario = await openWithAppSessions(
        "never-replaced",
        [pool(5), computer(1), computer(1)],
        10,
        new Map([[2, { paragraphs: [`${SEED} vb`], seedPosition: undefined }]]),
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: 11 },
      ]);
      // The pool takes the next word and the window never gets its answer.
      scenario.first.answers = false;
      scenario.type("vc");
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(2);

      await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7021),
        seedPosition: undefined,
      });
      scenario.replace(scenario.first);
      await scenario.settle();

      expect(sentToComputers(scenario)).toHaveLength(0);
      expect(scenario.shown()).toEqual([`${SEED} vb vc`]);
      expect(scenario.unsynced()).toBe(true);
    });
  });

  describe("holds and behind, by position", () => {
    it("a later position from the old server counts for the words it confirmed before, on a refresh", async () => {
      const scenario = await open("later-refresh", [pool(5), computer(5)], 10);
      const { artifactId } = scenario;
      // The pool answers vb with no position: its copy holds a merge of its own.
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: undefined },
      ]);
      // Once the merge is saved it states a position again, on the same document.
      // Another writer has rewritten the copy meanwhile: vb is gone.
      scenario.first.refresh((fragment) => replaceWord(fragment, "vb", "vz"), {
        publishedSeq: 12,
      });
      await scenario.settle();

      // The computer's copy is that revision: it states 12 and its text has no vb.
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vz`], 7003),
        seedPosition: 12,
      });
      await scenario.settle();

      expect(scenario.shown()).toEqual([`${SEED} vz`]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
      expect(textOf(next.doc, artifactId)).toEqual([`${SEED} vz`]);
    });

    it("a later position on the old server's answer to a later word counts for the word before it", async () => {
      const scenario = await open("later-answer", [pool(5), computer(5)], 10);
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: undefined },
        { word: "vc", position: 12 },
      ]);
      // Another writer has since rewritten the paragraph: neither word is in the text.
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vq`], 7013),
        seedPosition: 12,
      });
      await scenario.settle();

      expect(scenario.shown()).toEqual([`${SEED} vq`]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
    });

    it("sends both locally acknowledged computer edits to a pool revision missing them", async () => {
      const scenario = await open("computer-later", [computer(5), pool(5)], 10);
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: undefined },
        { word: "vc", position: undefined },
      ]);
      // The pool's copy is at 12 and has neither word.
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vq`], 7014),
        seedPosition: 12,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(scenario.shown()).toEqual([`${SEED} vq vb vc`]);
      expect(textOf(next.doc, artifactId)).toEqual(scenario.shown());
      expect(next.received()).toHaveLength(1);
      expect(scenario.unsynced()).toBe(false);
    });

    describe("a computer names the edits its saved version holds", () => {
      const typed = ["vb", "vc"].map((word) => ({ word, position: undefined }));

      /** Repeats the batches `indexes` of what `server` took, saved at 12. */
      function nameSaved(
        server: ProofServer,
        indexes: readonly number[],
      ): void {
        const stream = server.stream();
        assertTestFixture(stream, "expected an open document stream");
        const batches = server.received();
        stream.docUpdate(
          server.guid,
          Y.mergeUpdates(indexes.map((index) => batches[index].update)),
          { publishedSeq: 12 },
        );
      }

      it("puts none of them back on the pool's copy after a merge rewrote the line", async () => {
        const scenario = await open("named-all", [computer(5), pool(5)], 10);
        await confirmWords(scenario, scenario.first, typed);
        const shown = scenario.shown();
        nameSaved(scenario.first, [0, 1]);
        await scenario.settle();
        expect(scenario.shown()).toEqual(shown);

        const next = await scenario.moveToNext({
          seed: bodyDoc(scenario.artifactId, [`${SEED} vq`], 7101),
          seedPosition: 12,
        });
        await scenario.settle();

        expect(scenario.shownBy()).toBe(POOL_HOST_ID);
        expect(scenario.shown()).toEqual([`${SEED} vq`]);
        expect(next.received()).toHaveLength(0);
        expect(scenario.unsynced()).toBe(false);
      });

      it("still puts the edit after them back, once", async () => {
        const scenario = await open("named-first", [computer(5), pool(5)], 10);
        await confirmWords(scenario, scenario.first, typed);
        nameSaved(scenario.first, [0]);
        await scenario.settle();

        const next = await scenario.moveToNext({
          seed: bodyDoc(scenario.artifactId, [`${SEED} vb`], 7102),
          seedPosition: 12,
        });
        await scenario.settle();

        expect(scenario.shown()).toEqual([`${SEED} vb vc`]);
        expect(textOf(next.doc, scenario.artifactId)).toEqual([
          `${SEED} vb vc`,
        ]);
        expect(next.received()).toHaveLength(1);
      });

      it("puts back none of their half-typed lines when another person's words are in the line too", async () => {
        const written =
          "Start words here. Written by A while offline. Final words here.";
        const scenario = await open("two-people", [computer(5), pool(5)], 10);
        const { first, artifactId } = scenario;
        // A merge replaces the line, as the computer's own merge does.
        const merge = async (words: string, seq: number): Promise<void> => {
          first.refresh(
            (fragment) => {
              const text = firstParagraphText(fragment);
              text.delete(0, text.length);
              text.insert(0, words);
            },
            { publishedSeq: seq },
          );
          await scenario.settle();
        };
        const insert = async (at: number, words: string): Promise<void> => {
          scenario.edit((fragment) =>
            firstParagraphText(fragment).insert(at, words),
          );
          await scenario.settle();
        };
        const fromA = "Written by A while offline.";
        await merge(fromA, 11);
        await insert(fromA.length, " Final words ");
        expect(scenario.shown()).toEqual([`${fromA} Final words `]);
        // The merge that kept both people's words replaced the line again.
        await merge(`${fromA} Final words `, 12);
        await insert(0, "Start words");
        await merge(`Start words${fromA} Final words `, 13);
        await insert("Start words".length, " here. ");
        expect(scenario.shown()).toEqual([
          `Start words here. ${fromA} Final words `,
        ]);
        nameSaved(first, [0, 1, 2]);
        await scenario.settle();

        const next = await scenario.moveToNext({
          seed: bodyDoc(artifactId, [written], 7107),
          seedPosition: 14,
        });
        await scenario.settle();
        expect(scenario.shownBy()).toBe(POOL_HOST_ID);
        expect(scenario.shown()).toEqual([written]);
        expect(next.received()).toHaveLength(0);
      });

      it("counts them again after the connection was lost", async () => {
        const scenario = await open("named-back", [computer(5), pool(5)], 10);
        await confirmWords(scenario, scenario.first, typed);
        scenario.lose(scenario.first);
        await scenario.settle();
        scenario.reconnect(scenario.first);
        await scenario.settle();
        nameSaved(scenario.first, [0, 1]);
        await scenario.settle();

        await scenario.moveToNext({
          seed: bodyDoc(scenario.artifactId, [`${SEED} vq`], 7103),
          seedPosition: 12,
        });
        await scenario.settle();
        expect(scenario.shown()).toEqual([`${SEED} vq`]);
      });

      it("puts none back when the computer restarts, nor on the pool's copy after it", async () => {
        const merged = [`${SEED} vq`];
        const scenario = await openWithAppSessions(
          "named-restart",
          [computer(5), computer(5), pool(5)],
          10,
          new Map([[1, { seedPosition: 12, paragraphs: merged }]]),
        );
        await confirmWords(scenario, scenario.first, typed);
        nameSaved(scenario.first, [0, 1]);
        await scenario.settle();
        scenario.restart(scenario.first, {
          minor: 5,
          seed: bodyDoc(scenario.artifactId, merged, 7105),
          seedPosition: 12,
        });
        await scenario.settle();
        expect(scenario.shown()).toEqual(merged);
        const restarted = scenario.servers()[1];
        expect(restarted.received()).toHaveLength(0);

        const next = await scenario.moveToNext({
          seed: bodyDoc(scenario.artifactId, merged, 7106),
          seedPosition: 12,
        });
        await scenario.settle();
        expect(scenario.shownBy()).toBe(POOL_HOST_ID);
        expect(scenario.shown()).toEqual(merged);
        expect(next.received()).toHaveLength(0);
      });

      it.each(["named", "not named"] as const)(
        "tells a deletion that was %s from one another writer's change lists",
        async (answer) => {
          const scenario = await open(
            `named-delete-${answer === "named"}`,
            [computer(5), pool(5)],
            10,
          );
          const { first, artifactId } = scenario;
          scenario.edit((fragment) =>
            fragment.doc?.transact(() => replaceWord(fragment, "words", "")),
          );
          await scenario.settle();
          expect(first.received()).toHaveLength(1);
          if (answer === "named") nameSaved(first, [0]);
          else
            first.refresh((fragment) => typeAtEnd(fragment, "vz"), {
              publishedSeq: 12,
            });
          await scenario.settle();

          const next = await scenario.moveToNext({
            seed: bodyDoc(artifactId, ["published words vz"], 7104),
            seedPosition: 12,
          });
          await scenario.settle();
          if (answer === "named")
            expect(scenario.shown()).toEqual(["published words vz"]);
          expect(next.received()).toHaveLength(answer === "named" ? 0 : 1);
        },
      );
    });

    it("a copy at an earlier position is behind, even with the same text, and holds once it reaches the position", async () => {
      const scenario = await open(
        "earlier-position",
        [pool(5), computer(5)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: 12 },
      ]);
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7004),
        seedPosition: 10,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(next.received()).toHaveLength(0);

      // The computer's copy reaches position 12 with no change of text.
      next.refresh(() => undefined, { publishedSeq: 12 });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
      expect(textOf(next.doc, artifactId)).toEqual([`${SEED} vb`]);
      expect(textOf(scenario.first.doc, artifactId)).toEqual([`${SEED} vb`]);
    });
  });

  describe("minimum published position requests during computer return", () => {
    function positionRequests(server: ProofServer) {
      const lane = server.stream();
      assertTestFixture(lane, "expected the computer's open body stream");
      return lane.clientFrames.filter(
        ({ envelope }) => envelope.kind === "needPublishedSeq",
      );
    }

    it("requests the missing floor on the live binding, and waits for a positioned body frame as proof", async () => {
      const scenario = await open(
        "minimum-position-request",
        [pool(6), computer(6)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "return-word", position: 11 },
      ]);
      const candidate = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [SEED], 7301),
        seedPosition: 10,
      });
      await scenario.settle();

      expect(candidate.minor).toBe(6);
      expect(positionRequests(candidate)).toEqual([
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: candidate.guid,
            minPublishedSeq: 11,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      candidate.refresh((fragment) => typeAtEnd(fragment, "return-word"), {
        publishedSeq: 11,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.shown()).toEqual([`${SEED} return-word`]);
    });

    it("raises the request with the pool floor and reoffers it after the candidate binding changes", async () => {
      const scenario = await openWithAppSessions(
        "minimum-position-floor-rise",
        [pool(6), computer(6), computer(6)],
        10,
        new Map([[2, { paragraphs: [SEED], seedPosition: 10 }]]),
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "first-word", position: 11 },
      ]);
      scenario.first.answers = false;
      scenario.first.answerPosition = 12;
      scenario.type("second-word");
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(2);

      const candidate = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [SEED], 7311),
        seedPosition: 10,
      });
      await scenario.settle();
      const originalGuid = candidate.guid;

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(positionRequests(candidate)).toEqual([
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: originalGuid,
            minPublishedSeq: 11,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);

      scenario.first.answers = true;
      await scenario.settle();
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(positionRequests(candidate)).toEqual([
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: originalGuid,
            minPublishedSeq: 11,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: originalGuid,
            minPublishedSeq: 12,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);

      scenario.restart(candidate, {
        minor: 6,
        seed: bodyDoc(artifactId, [SEED], 7321),
        seedPosition: 10,
      });
      await scenario.settle();

      expect(candidate.guid).not.toBe(originalGuid);
      const freshComputer = scenario.servers().at(2);
      assertTestFixture(freshComputer, "expected replacement computer session");
      const freshGuid = freshComputer.guid;
      expect(positionRequests(freshComputer)).toEqual([
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: freshGuid,
            minPublishedSeq: 12,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      const requestsBeforeReconnect = positionRequests(freshComputer);
      scenario.lose(freshComputer);
      await scenario.settle();
      expect(positionRequests(freshComputer)).toEqual(requestsBeforeReconnect);

      scenario.reconnect(freshComputer);
      await scenario.settle();
      expect(positionRequests(freshComputer)).toEqual([
        ...requestsBeforeReconnect,
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: freshGuid,
            minPublishedSeq: 12,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      freshComputer.refresh(
        (fragment) => typeAtEnd(fragment, "first-word second-word"),
        { publishedSeq: 12 },
      );
      await scenario.settle();
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.shown()).toEqual([`${SEED} first-word second-word`]);
      scenario.type("current-write");
      await scenario.settle();
      expect(freshComputer.received()).toHaveLength(1);
      expect(textOf(freshComputer.doc, artifactId)).toEqual([
        `${SEED} first-word second-word current-write`,
      ]);
    });

    it("keeps the existing 30-second pool-send pause when a request has no answer", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1 });
      const scenario = await open(
        "minimum-position-pause-limit",
        [pool(6), computer(6)],
        10,
      );
      const { artifactId } = scenario;
      scenario.first.answers = false;
      scenario.first.answerPosition = 10;
      scenario.type("first-word");
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(1);

      const earliestPauseStart = Date.now();
      const candidate = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [SEED], 7331),
        seedPosition: 9,
      });
      await scenario.settle();
      const latestPauseStart = Date.now();
      expect(positionRequests(candidate)).toEqual([
        {
          envelope: {
            kind: "needPublishedSeq",
            artifactId,
            docGuid: candidate.guid,
            minPublishedSeq: 10,
            hasBinaryPayload: false,
          },
          binaryPayload: null,
        },
      ]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);

      scenario.first.answers = true;
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(1);
      scenario.type("queued-word");
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(1);
      expect(Date.now()).toBeLessThan(earliestPauseStart + 30_000);

      await act(async () => {
        const untilLatestDeadline = Math.max(
          0,
          latestPauseStart + 30_000 - Date.now(),
        );
        await vi.advanceTimersByTimeAsync(untilLatestDeadline + 1);
      });
      await scenario.settle();
      expect(scenario.first.received()).toHaveLength(2);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    });

    it("does not send the new request to a peer that negotiated minor 5", async () => {
      const scenario = await open(
        "minimum-position-old-peer",
        [pool(5), computer(5)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "return-word", position: 11 },
      ]);
      const candidate = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [SEED], 7341),
        seedPosition: 10,
      });
      await scenario.settle();

      expect(candidate.minor).toBe(5);
      expect(positionRequests(candidate)).toEqual([]);
      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    });
  });

  describe("a receipt that contradicts the position", () => {
    it("a copy at position 11 with a receipt for an edit confirmed at 12 is behind, and holds once it states 12", async () => {
      const scenario = await open(
        "receipt-contradicts",
        [pool(5), computer(5)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: 12 },
      ]);
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7017),
        seedPosition: 11,
        receiptFrom: scenario.first,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(POOL_HOST_ID);
      expect(next.received()).toHaveLength(0);

      next.refresh(() => undefined, { publishedSeq: 12 });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
      expect(textOf(next.doc, artifactId)).toEqual([`${SEED} vb`]);
    });
  });

  describe("never: a chain document that is closed when the pool is lost", () => {
    it("the old room's text is not the document and takes nothing; the same computer at minor 5 opens it and takes typing", async () => {
      const scenario = await openWithAppSessions(
        "never-closed",
        [pool(5), computer(1), computer(1), computer(5)],
        10,
        new Map([
          [2, { paragraphs: ["old room words"], seedPosition: undefined }],
          [3, { paragraphs: [SEED], seedPosition: 12 }],
        ]),
      );
      const { artifactId } = scenario;
      scenario.closeTile();
      // The computer comes back at minor 1, then the pool is replaced.
      await scenario.moveToNext({
        seed: bodyDoc(artifactId, ["old room words"], 7018),
        seedPosition: undefined,
      });
      scenario.replace(scenario.first);
      await scenario.settle();

      // The person opens the document again.
      scenario.openTile();
      await scenario.settle();

      // The window is on the computer's session and asked it for the document.
      const served = scenario.servers().at(-1);
      assertTestFixture(served, "expected a computer session");
      expect(served.hostId).toBe(COMPUTER_HOST_ID);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(served.stream()).not.toBeNull();
      // Nothing shown is a right outcome; the old room's text is not.
      expect(scenario.shown() ?? []).not.toContainEqual("old room words");
      scenario.tryType("vq1");
      await scenario.settle();
      expect(sentToComputers(scenario)).toHaveLength(0);
      expect(textOf(served.doc, artifactId)).toEqual(["old room words"]);

      // The same computer comes back with a current build and a copy from the chain.
      scenario.lose(served);
      scenario.restart(served, {
        minor: 5,
        seed: bodyDoc(artifactId, [SEED], 7019),
        seedPosition: 12,
      });
      await scenario.settle();

      const currentComputer = scenario.servers().at(3);
      assertTestFixture(currentComputer, "expected current computer session");
      expect(scenario.shown()).toEqual([SEED]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      scenario.type("vq2");
      await scenario.settle();
      expect(sentToComputers(scenario)).toHaveLength(1);
      expect(currentComputer.received()).toHaveLength(1);
      expect(textOf(currentComputer.doc, artifactId)).toEqual([`${SEED} vq2`]);
    });
  });

  describe("replaying edits against independent body content", () => {
    it("an independently saved identical paragraph needs no additional write", async () => {
      const scenario = await open(
        "no-confirmed-position",
        [pool(5), computer(5)],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: undefined },
      ]);
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vb`], 7011),
        seedPosition: 20,
        receiptFrom: scenario.first,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
      expect(textOf(next.doc, artifactId)).toEqual([`${SEED} vb`]);
    });

    it("keeps the peer’s marked paragraph alone when it holds the plain authored paragraph’s words", async () => {
      const scenario = await open("marks", [pool(5), computer(5)], undefined);
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vb", position: undefined },
      ]);
      const marked = bodyDoc(artifactId, [`${SEED} vb`], 7005);
      setBoldFirst(
        marked.getXmlFragment(artifactBodyFragmentName(artifactId)),
        9,
        true,
      );
      const peer = textOf(marked, artifactId);
      const next = await scenario.moveToNext({
        seed: marked,
        seedPosition: undefined,
        receiptFrom: scenario.first,
      });
      await scenario.settle();

      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.shown()).toEqual(peer);
      expect(textOf(next.doc, artifactId)).toEqual(peer);
      expect(next.received()).toHaveLength(0);
    });

    it.each([
      {
        label: "minor-1 room document",
        hosts: [pool(1), computer(1)],
        start: undefined,
        ack: undefined,
        clientId: 7006,
      },
      {
        label: "minor-3 computer with no position",
        hosts: [pool(5), computer(3)],
        start: 10,
        ack: 11,
        clientId: 7008,
      },
    ])(
      "places the missing word on a $label",
      async ({ label, hosts, start, ack, clientId }) => {
        const timeouts = captureTimeouts([5_000], "store.ts");
        try {
          const scenario = await open(label, hosts, start);
          const { artifactId } = scenario;
          await confirmWords(scenario, scenario.first, [
            { word: "vb", position: ack },
          ]);
          const next = await scenario.moveToNext({
            seed: bodyDoc(artifactId, [SEED], clientId),
            seedPosition: undefined,
          });
          await scenario.settle();
          expect(timeouts.fire(5_000)).toBe(1);
          await scenario.settle();
          expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
          expect(scenario.shown()).toEqual([`${SEED} vb`]);
          expect(textOf(next.doc, artifactId)).toEqual(scenario.shown());
          expect(next.received()).toHaveLength(1);
          expect(scenario.unsynced()).toBe(false);
        } finally {
          timeouts.restore();
        }
      },
    );
  });

  describe("an acknowledged edit returns through an unanswered pool write", () => {
    /**
     * The document is on the chain: the first computer's seed states a position.
     * It confirms `vw` with no position and dies. Another person writes
     * `vu` on the pool, which never had `vw`. The computer in `returning` serves
     * `copy`, with no position. Its receipt names what the first computer had
     * when `holdsConfirmed`.
     */
    async function returnWithCopy(
      returning: ProofHost,
      copy: readonly string[],
      {
        holdSuccessorAck,
        holdsConfirmed,
      }: {
        readonly holdSuccessorAck: boolean;
        readonly holdsConfirmed: boolean;
      },
    ) {
      const scenario = await open(
        `returns-${returning.hostId}`,
        [computer(5), pool(5), returning],
        10,
      );
      const { artifactId } = scenario;
      await confirmWords(scenario, scenario.first, [
        { word: "vw", position: undefined },
      ]);
      const epicId = `epic-returns-${returning.hostId}-${String(ordinal)}`;
      const sourceHandle = __getOpenEpicRegistryForTests().peek(epicId);
      assertTestFixture(
        sourceHandle,
        "expected the confirming computer handle",
      );
      const confirmed = sourceHandle
        .readAcknowledgedBodyCarry?.(artifactId)
        .at(0);
      assertTestFixture(confirmed, "expected the acknowledged source cut");
      scenario.lose(scenario.first);
      const poolServer = await scenario.moveToNext({
        seed: bodyDoc(artifactId, [`${SEED} vu`], 7015),
        seedPosition: undefined,
      });
      poolServer.answers = false;
      await scenario.settle();
      const back = await scenario.moveToNext({
        seed: bodyDoc(artifactId, copy, 7016),
        seedPosition: undefined,
        receiptFrom: holdsConfirmed ? scenario.first : undefined,
        sameAs:
          returning.hostId === COMPUTER_HOST_ID ? scenario.first : undefined,
      });
      back.answers = !holdSuccessorAck;
      await scenario.settle();
      return {
        scenario,
        poolServer,
        back,
        artifactId,
        epicId,
        sourceHandle,
        confirmed,
      };
    }

    it("keeps an independent merged copy that holds the acknowledged word alone, with nothing written", async () => {
      const copy = [`${SEED} vw vu`];
      const { scenario, poolServer, back, artifactId, epicId, sourceHandle } =
        await returnWithCopy(computer(5), copy, {
          holdSuccessorAck: true,
          holdsConfirmed: true,
        });

      expect(scenario.shown()).toEqual(copy);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(back.received()).toHaveLength(0);
      expect(poolServer.received()).toHaveLength(1);
      expect(textOf(back.doc, artifactId)).toEqual(copy);
      expect(sourceHandle.readAcknowledgedBodyCarry?.(artifactId)).toEqual([]);
      expect(
        __getOpenEpicRegistryForTests().heldArtifactBody(epicId, artifactId),
      ).toBeNull();
    });

    it("places the acknowledged edit by LCS on a copy missing the confirmed word", async () => {
      const copy = [SEED];
      const expected = [`${SEED} vw`];
      const {
        scenario,
        poolServer,
        back,
        artifactId,
        epicId,
        sourceHandle,
        confirmed,
      } = await returnWithCopy(computer(5), copy, {
        holdSuccessorAck: true,
        holdsConfirmed: false,
      });

      expect(scenario.shown()).toEqual(expected);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      const acknowledgedBefore =
        sourceHandle.readAcknowledgedBodyCarry?.(artifactId) ?? [];
      expect(acknowledgedBefore.map(({ cutId }) => cutId)).toContain(
        confirmed.cutId,
      );
      expect(back.received()).toHaveLength(1);
      expect(poolServer.received()).toHaveLength(1);
      expect(textOf(back.doc, artifactId)).toEqual(copy);

      back.answers = true;
      await scenario.settle();
      expect(textOf(back.doc, artifactId)).toEqual(expected);
      expect(scenario.shown()).toEqual(expected);
      const acknowledgedAfter =
        sourceHandle.readAcknowledgedBodyCarry?.(artifactId) ?? [];
      expect(acknowledgedAfter.map(({ cutId }) => cutId)).not.toContain(
        confirmed.cutId,
      );
      expect(
        __getOpenEpicRegistryForTests().heldArtifactBody(epicId, artifactId),
      ).toBeNull();
    });

    it("keeps the same merged copy alone on a different computer", async () => {
      const { scenario, back } = await returnWithCopy(
        otherComputer(5),
        [`${SEED} vw vu`],
        { holdSuccessorAck: false, holdsConfirmed: true },
      );

      expect(scenario.shownBy()).toBe(OTHER_COMPUTER_HOST_ID);
      expect(scenario.shown()).toEqual([`${SEED} vw vu`]);
      expect(textOf(back.doc, scenario.artifactId)).toEqual(scenario.shown());
      expect(back.received()).toHaveLength(0);
    });
  });

  describe("nothing changes for a window that owes nothing and goes to a current computer", () => {
    it("guard: at minor 2 it follows the computer's copy at once, onto an older copy too", async () => {
      const scenario = await open("minor-2", [pool(5), computer(2)], 10);
      const { artifactId } = scenario;
      const next = await scenario.moveToNext({
        seed: bodyDoc(artifactId, ["older words"], 7010),
        seedPosition: undefined,
      });
      await scenario.settle();

      expect(scenario.shown()).toEqual(["older words"]);
      expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
      expect(scenario.unsynced()).toBe(false);
      expect(next.received()).toHaveLength(0);
    });
  });
});
