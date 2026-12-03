import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  bodyDoc,
  openProofScenario,
  textOf,
  type ProofBodyLane,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const SEED = "The lantern glows ";
const COLLEAGUE = "Tonight";
const POOL = {
  hostId: POOL_HOST_ID,
  minor: ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR,
};

type LastBatch = "answered" | "answer-lost" | "dropped";
type Rollout = "plain" | "colleague" | "reseed";

interface PendingEdit {
  readonly perform: (scenario: ProofScenario) => void;
  readonly savedLetters: string;
}

const INSERT_B: PendingEdit = {
  perform: (scenario) => scenario.typeLetter("B"),
  savedLetters: "AB",
};
const DELETE_A: PendingEdit = {
  perform: (scenario) => scenario.backspace(),
  savedLetters: "",
};

function open(label: string, poolCount: number): Promise<ProofScenario> {
  return openProofScenario({
    name: label,
    hosts: Array.from({ length: poolCount }, () => POOL),
    seed: [SEED],
    seedPosition: 10,
    openedByApp: new Map(),
  });
}

async function sendWithoutAnswer(
  scenario: ProofScenario,
  server: ProofServer,
  edit: (window: ProofScenario) => void,
): Promise<ProofBodyLane["updates"][number]> {
  const sent = server.received().length;
  server.answers = false;
  edit(scenario);
  await scenario.settle();
  const pending = server.received().slice(sent);
  expect(pending, "the edit reached the pool without an answer").toHaveLength(
    1,
  );
  const [batch] = pending;
  assertTestFixture(batch, "expected the last batch");
  expect(batch.docGuid).toBe(server.guid);
  return batch;
}

async function prepareLastBatch(
  scenario: ProofScenario,
  lastBatch: LastBatch,
  edit: PendingEdit,
): Promise<number> {
  const { first, artifactId } = scenario;
  first.answerPosition = 11;
  scenario.typeLetter("A");
  await scenario.settle();
  expect(textOf(first.doc, artifactId)).toEqual([`${SEED}A`]);
  expect(scenario.unsynced()).toBe(false);

  if (lastBatch === "answered") return 11;

  const batch = await sendWithoutAnswer(scenario, first, edit.perform);
  if (lastBatch === "answer-lost") Y.applyUpdate(first.doc, batch.update);
  expect(textOf(first.doc, artifactId)).toEqual([
    `${SEED}${lastBatch === "answer-lost" ? edit.savedLetters : "A"}`,
  ]);
  expect(scenario.unsynced()).toBe(true);
  return lastBatch === "answer-lost" ? 12 : 11;
}

interface Replacement {
  readonly position: number;
  readonly outageMs: number;
  readonly afterClose: string;
  readonly whileReplacing: string;
  readonly beforeSeed: string;
  readonly seedClientId: number;
  readonly rollout: Rollout;
}

async function replacePool(
  scenario: ProofScenario,
  old: ProofServer,
  replacement: Replacement,
): Promise<ProofServer> {
  const { artifactId } = scenario;
  const {
    position,
    outageMs,
    afterClose,
    whileReplacing,
    beforeSeed,
    seedClientId,
    rollout,
  } = replacement;
  const saved = textOf(old.doc, artifactId);
  const seed = bodyDoc(
    artifactId,
    saved.map((paragraph) =>
      rollout === "colleague" ? `${COLLEAGUE} ${paragraph}` : paragraph,
    ),
    seedClientId,
  );
  const sentBeforeClose = old.received().length;

  if (outageMs > 0) {
    // The bridge drains on zero-delay timeouts while the outage clock advances.
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
      advanceTimeDelta: 1,
    });
  }
  scenario.lose(old);
  for (const letter of afterClose) {
    scenario.typeLetter(letter);
    await scenario.settle();
  }
  if (outageMs > 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(outageMs);
    });
  }
  expect(
    old.received(),
    "no more letters reached the closed pool",
  ).toHaveLength(sentBeforeClose);
  expect(textOf(old.doc, artifactId)).toEqual(saved);

  const seedPosition = rollout === "colleague" ? position + 1 : position;
  scenario.replace(old);
  scenario.typeLetter(whileReplacing);
  const next = await scenario.openReplacement({
    seed,
    seedPosition,
    receiptFrom: old,
  });
  expect(next.guid).not.toBe(old.guid);
  scenario.typeLetter(beforeSeed);
  next.answers = rollout !== "reseed";
  next.answerPosition = seedPosition + 1;
  await scenario.settle();
  return next;
}

async function reseedBeforeAnswer(
  scenario: ProofScenario,
  pool: ProofServer,
): Promise<void> {
  const { artifactId } = scenario;
  const saved = textOf(pool.doc, artifactId);
  const firstGeneration = scenario.servedGeneration(pool);
  assertTestFixture(firstGeneration, "the successor served its first seed");
  expect(
    pool.received().length,
    "the successor's first batch is still awaiting an answer",
  ).toBeGreaterThan(0);

  scenario.typeLetter("F");
  await scenario.settle();
  scenario.lose(pool);
  scenario.typeLetter("G");
  await scenario.settle();
  const sentBeforeReseed = pool.received().length;

  scenario.reconnect(pool);
  scenario.typeLetter("H");
  await scenario.settle();
  expect(
    scenario.servedGeneration(pool),
    "a later seed on the same document",
  ).toBeGreaterThan(firstGeneration);
  expect(textOf(pool.doc, artifactId)).toEqual(saved);
  expect(
    pool.received().length,
    "the reconnected stream took a batch",
  ).toBeGreaterThan(sentBeforeReseed);

  scenario.typeLetter("I");
  pool.answers = true;
  await scenario.settle();
}

function expectSaved(
  scenario: ProofScenario,
  pool: ProofServer,
  letters: string,
  rollout: Rollout,
): void {
  const { artifactId } = scenario;
  expect.soft(scenario.unsynced(), "the editor reports saved").toBe(false);
  for (const [place, paragraphs] of [
    ["editor", scenario.shown()],
    ["new pool", textOf(pool.doc, artifactId)],
  ] as const) {
    if (rollout === "colleague") {
      const text = paragraphs?.join("\n") ?? "";
      expect.soft(text, place).toContain(COLLEAGUE);
      for (const letter of letters) expect.soft(text, place).toContain(letter);
    } else {
      expect.soft(paragraphs, place).toEqual([`${SEED}${letters}`]);
    }
  }
}

describe("continuous typing through pool rollouts", () => {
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

  const cases: ReadonlyArray<{
    readonly row: string;
    readonly lastBatch: LastBatch;
    readonly rollout: Rollout;
    readonly outageMs: number;
  }> = [
    { row: "1", lastBatch: "answered", rollout: "plain", outageMs: 0 },
    { row: "3", lastBatch: "dropped", rollout: "plain", outageMs: 0 },
    { row: "5/1", lastBatch: "answered", rollout: "reseed", outageMs: 0 },
    { row: "5/3", lastBatch: "dropped", rollout: "reseed", outageMs: 0 },
    { row: "4/1", lastBatch: "answered", rollout: "colleague", outageMs: 0 },
    { row: "4/3", lastBatch: "dropped", rollout: "colleague", outageMs: 0 },
    {
      row: "2/covered",
      lastBatch: "answer-lost",
      rollout: "plain",
      outageMs: 5000,
    },
    {
      row: "2/uncovered",
      lastBatch: "dropped",
      rollout: "plain",
      outageMs: 5000,
    },
  ];

  it.each(cases)(
    "row $row: $lastBatch, $rollout",
    async ({ row, lastBatch, rollout, outageMs }) => {
      const scenario = await open(`paragraph-${row.replace("/", "-")}`, 2);
      const position = await prepareLastBatch(scenario, lastBatch, INSERT_B);
      const next = await replacePool(scenario, scenario.first, {
        position,
        outageMs,
        afterClose: lastBatch === "answered" ? "BC" : "C",
        whileReplacing: "D",
        beforeSeed: "E",
        seedClientId: 7101,
        rollout,
      });
      if (rollout === "reseed") {
        await reseedBeforeAnswer(scenario, next);
      } else {
        next.answerPosition = position + (rollout === "colleague" ? 3 : 2);
        scenario.typeLetter("F");
        await scenario.settle();
      }

      expectSaved(
        scenario,
        next,
        rollout === "reseed" ? "ABCDEFGHI" : "ABCDEF",
        rollout,
      );
    },
  );

  it.each(["answer-lost", "dropped"] as const)(
    "row 2 deletion: %s",
    async (lastBatch) => {
      const scenario = await open(`paragraph-deletion-${lastBatch}`, 2);
      const position = await prepareLastBatch(scenario, lastBatch, DELETE_A);
      const next = await replacePool(scenario, scenario.first, {
        position,
        outageMs: 5000,
        afterClose: "C",
        whileReplacing: "D",
        beforeSeed: "E",
        seedClientId: 7101,
        rollout: "plain",
      });
      next.answerPosition = position + 2;
      scenario.typeLetter("F");
      await scenario.settle();

      expectSaved(scenario, next, "CDEF", "plain");
    },
  );

  it("row 6: two successive pools each drop a batch during drain", async () => {
    const scenario = await open("paragraph-two-rollouts", 3);
    const position = await prepareLastBatch(scenario, "dropped", INSERT_B);
    const middle = await replacePool(scenario, scenario.first, {
      position,
      outageMs: 0,
      afterClose: "C",
      whileReplacing: "D",
      beforeSeed: "E",
      seedClientId: 7101,
      rollout: "plain",
    });

    middle.answerPosition = position + 2;
    scenario.typeLetter("F");
    await scenario.settle();
    await sendWithoutAnswer(scenario, middle, (editor) =>
      editor.typeLetter("G"),
    );
    const last = await replacePool(scenario, middle, {
      position: position + 2,
      outageMs: 0,
      afterClose: "H",
      whileReplacing: "I",
      beforeSeed: "J",
      seedClientId: 7102,
      rollout: "plain",
    });
    last.answerPosition = position + 4;
    scenario.typeLetter("K");
    await scenario.settle();

    expectSaved(scenario, last, "ABCDEFGHIJK", "plain");
  });
});
