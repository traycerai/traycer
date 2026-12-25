/**
 * Held edits in a document that others keep changing, on a server that takes
 * two seconds to say which of them arrived.
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";

/** While set, the app finds no place for an edit in the document. */
const replay = vi.hoisted((): { findsNoPlace: () => boolean } => ({
  findsNoPlace: () => false,
}));
vi.mock(
  "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
      >();
    return {
      ...original,
      stageArtifactBodyReplay: (
        ...args: Parameters<typeof original.stageArtifactBodyReplay>
      ) =>
        replay.findsNoPlace()
          ? { kind: "unplaced" as const }
          : original.stageArtifactBodyReplay(...args),
    };
  },
);

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  vi.restoreAllMocks();
  replay.findsNoPlace = () => false;
  reset?.();
  reset = null;
});

/** Timers as long as the app's wait for an answer run on the test's seconds. */
function runLongWaitsOn(now: () => number): () => void {
  const { setTimeout, clearTimeout } = globalThis;
  const waits = new Map<unknown, { due: number; end: () => void }>();
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    end: () => void,
    ms: number | undefined,
  ) => {
    if (ms !== SESSION_RECORDS_WAIT_MS) return setTimeout(end, ms);
    const timer = setTimeout(() => undefined, 0);
    waits.set(timer, { due: now() + ms / 1000, end });
    return timer;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
    waits.delete(timer);
    clearTimeout(timer);
  });
  return () => {
    for (const [timer, { due, end }] of waits) {
      if (due > now()) continue;
      waits.delete(timer);
      act(end);
    }
  };
}

/**
 * The person typed `there`, which arrived. Then they typed `held`, and with
 * `deletes` they deleted `words` before it, and the connection was gone before
 * that was sent. Someone else types once in each second for which `isTyping`
 * holds. Until `blockedUntil` nothing can be placed, because of `blockedBy`.
 * Gives the second in which `held` was placed, and the lines the
 * person wrote in.
 */
async function placeInBusyDocument({
  name,
  deletes,
  blockedUntil,
  blockedBy,
  isTyping,
  peerParagraph,
}: {
  readonly name: string;
  readonly deletes: boolean;
  readonly blockedUntil: number;
  readonly blockedBy: "composing" | "no place found";
  readonly isTyping: (second: number) => boolean;
  readonly peerParagraph?: number;
}): Promise<{ second: number; lines: readonly string[] }> {
  let second = 0;
  const isBlocked = (by: typeof blockedBy) =>
    by === blockedBy && second < blockedUntil;
  replay.findsNoPlace = () => isBlocked("no place found");
  const rig = await openReleaseRig({
    name: `busy-document-${name}`,
    paragraphs: ["published words", "other line"],
    staysOnComputer: false,
    minors: { pool: 7, computer: 7 },
    editorDrain: () => !isBlocked("composing"),
  });
  await rig.type(edits.append(0, "there"));
  rig.serversRecordWhatArrived("sent");
  const endLongWaits = runLongWaitsOn(() => second);
  let waiting: { due: number; deliver: () => void }[] = [];
  rig.transportSpy.deliverSessionRecords = (deliver) => {
    waiting.push({ due: second + 2, deliver });
  };
  if (deletes) rig.typeWithoutSending(edits.remove(0, "words"));
  rig.typeWithoutSending(edits.append(0, "held"));
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["published words there", "other line"],
    position: 72,
  });

  const isPlaced = () =>
    rig.computerSaved().some((line) => line.includes("held"));
  for (; second < 90 && !isPlaced(); second += 1) {
    if (isTyping(second))
      await rig.computerEdits(
        edits.append(peerParagraph ?? 1, `p${second}`),
        73 + second,
        "now",
      );
    const due = waiting.filter((answer) => answer.due <= second);
    waiting = waiting.filter((answer) => answer.due > second);
    for (const { deliver } of due) act(deliver);
    endLongWaits();
    await rig.drive();
  }
  return { second, lines: rig.computerSaved().slice(0, -1) };
}

it("places held edits exactly at the first pause as long as an answer takes", async () => {
  const { second, lines } = await placeInBusyDocument({
    name: "pause",
    deletes: true,
    blockedUntil: 0,
    blockedBy: "composing",
    isTyping: (at) => at < 10,
  });

  expect(lines).toEqual(["published there held"]);
  expect(second).toBeGreaterThan(10);
  expect(second).toBeLessThan(15);
}, 20_000);

it("places held words after a minute when others never pause, without what an answer named", async () => {
  const { second, lines } = await placeInBusyDocument({
    name: "words",
    deletes: false,
    blockedUntil: 0,
    blockedBy: "composing",
    isTyping: () => true,
  });

  expect(lines).toEqual(["published words there held"]);
  expect(second).toBeGreaterThan(55);
  expect(second).toBeLessThan(66);
}, 20_000);

it.each(["composing", "no place found"] as const)(
  "counts that minute from the first question, also when an answer came and nothing could be placed (%s)",
  async (blockedBy) => {
    const { second, lines } = await placeInBusyDocument({
      name: `blocked-${blockedBy === "composing" ? "composing" : "place"}`,
      deletes: true,
      blockedUntil: 40,
      blockedBy,
      isTyping: (at) => at >= 40 || at % 8 === 0,
    });

    expect(lines).toEqual(["published there held"]);
    expect(second).toBeGreaterThan(55);
    expect(second).toBeLessThan(66);
  },
  20_000,
);

it("applies a held deletion in an unchanged line after that minute when others only edited another line", async () => {
  const { lines } = await placeInBusyDocument({
    name: "deletion-unchanged-line",
    deletes: true,
    blockedUntil: 0,
    blockedBy: "composing",
    isTyping: () => true,
  });

  expect(lines).toEqual(["published there held"]);
}, 20_000);

it("repeats no held deletion after that minute when someone else changed the same line", async () => {
  const { lines } = await placeInBusyDocument({
    name: "deletion-same-line",
    deletes: true,
    blockedUntil: 0,
    blockedBy: "composing",
    isTyping: () => true,
    peerParagraph: 0,
  });

  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain("published words there");
  expect(lines[1]).toBe("published there held");
}, 20_000);
