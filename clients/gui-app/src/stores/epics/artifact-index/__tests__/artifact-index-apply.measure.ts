/**
 * What the app's main thread spends applying the two largest loads the index
 * lane sends: 200 rows, as the two full 100-row `range` frames the session's
 * pages ask for, and a full `pins` frame (128 answers at the content grade,
 * file kind, each with an object reference and a six step ancestor chain). Each frame goes through the real stream client (its
 * parse), the adapter's generation fence and the session's sparse store.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexAncestor,
  type EpicIndexSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  indexStreamClientFactory,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  artifactReadMarksPort,
  useArtifactReadMarksStore,
} from "@/stores/epics/artifact-read-marks-store";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "../artifact-index-session";
import { indexLevelOf, indexPinOf } from "../artifact-index-store";
import { canonicalIndexLevelKey } from "../artifact-index-store";

const WARMUP = 20;
const ITERATIONS = 300;
/** A generous ceiling: the figure is reported, the budget only catches a collapse. */
const BUDGET_MS = 25;

function median(samples: readonly number[]): number {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function ancestorChain(): EpicIndexAncestor[] {
  return [
    {
      step: "artifact",
      id: "root-doc",
      kind: "spec",
      title: "Plan",
      folderName: "plan",
    },
    { step: "folder", path: "design", name: "design" },
    { step: "folder", path: "design/screens", name: "screens" },
    {
      step: "artifact",
      id: "board",
      kind: "canvas",
      title: "Board",
      folderName: "board",
    },
    { step: "folder", path: "assets", name: "assets" },
    {
      step: "artifact",
      id: "set",
      kind: "html",
      title: "Set",
      folderName: "set",
    },
  ];
}

/** Sessions a test opened, disposed after it so none keeps listening to the shared marks store. */
const openedSessions: ArtifactIndexSession[] = [];

function setup(entries: readonly FakeIndexEntry[]) {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  let clock = 0;
  const session = createArtifactIndexSession({
    epicId: "epic-1",
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: artifactReadMarksPort("epic-1"),
    schedule: (task) => tasks.push(task),
    now: () => {
      clock += 1;
      return clock;
    },
  });
  openedSessions.push(session);
  const settle = (): void => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
      task();
    }
  };
  return { lane, session, settle };
}

/** The median time to deliver each group of frames, a group being one sample. */
function timeFrames(
  groups: readonly (readonly EpicIndexSubscribeServerFrameV10[])[],
  deliver: (frame: EpicIndexSubscribeServerFrameV10) => void,
): number {
  const samples: number[] = [];
  for (const [index, group] of groups.entries()) {
    const startedAt = performance.now();
    for (const frame of group) deliver(frame);
    const elapsed = performance.now() - startedAt;
    if (index >= WARMUP) samples.push(elapsed);
  }
  return median(samples);
}

describe("artifact index apply", () => {
  beforeEach(() => {
    localStorage.clear();
    useArtifactReadMarksStore.setState({ marksByEpic: {} });
  });

  afterEach(() => {
    for (const session of openedSessions.splice(0)) session.dispose();
  });

  it("applies 200 rows as two full range frames, one per 100-row page", () => {
    const { lane, session, settle } = setup(
      rootEntries(EPIC_INDEX_MAX_ROWS_PER_RANGE),
    );
    session
      .holdLevel(ROOT_LEVEL)
      .setWindow({ start: 0, end: EPIC_INDEX_MAX_ROWS_PER_RANGE });
    settle();
    const watched = lane.session.sentOfKind("watch")[0].levels[0].levelId;
    const generation = lane.session.connection?.latestGeneration ?? 1;
    const rows = Array.from(
      { length: EPIC_INDEX_MAX_ROWS_PER_RANGE },
      (_, index) => ({
        row: "artifact" as const,
        artifact: entryOf(`row-${index}`, {
          title: `Artifact ${index}`,
          relativePath: `folder/row-${index}`,
          updatedAt: index,
        }).artifact,
        childCount: index % 7,
        unread: "none" as const,
        activity: String(1_000 + index),
      }),
    );
    const page = (index: number, start: number) => ({
      kind: "range" as const,
      hasBinaryPayload: false as const,
      authorityEpoch: lane.authorityEpoch,
      generation,
      levelId: watched,
      revision: `rev-${index}`,
      total: rows.length,
      start,
      rows: rows.slice(start, start + 100),
    });
    const groups = Array.from({ length: WARMUP + ITERATIONS }, (_, index) => [
      page(index, 0),
      page(index, 100),
    ]);

    const ms = timeFrames(groups, (frame) =>
      lane.session.deliverUnparsed(frame),
    );

    const level = indexLevelOf(
      session.store.getState(),
      canonicalIndexLevelKey(ROOT_LEVEL),
    );
    // The first read covers a page past the total (planned before the total
    // was known), which holds no rows.
    const pages = level?.ranges.filter(
      (range) => range.start < EPIC_INDEX_MAX_ROWS_PER_RANGE,
    );
    expect(level?.revision).toBe(`rev-${WARMUP + ITERATIONS - 1}`);
    expect(pages?.map((range) => range.revision)).toEqual([
      `rev-${WARMUP + ITERATIONS - 1}`,
      `rev-${WARMUP + ITERATIONS - 1}`,
    ]);
    expect(pages?.map((range) => range.rows.length)).toEqual([100, 100]);
    const titles = pages?.map((range) => {
      const last = range.rows[range.rows.length - 1];
      return last.row === "artifact" ? last.artifact.title : null;
    });
    expect(titles).toEqual(["Artifact 99", "Artifact 199"]);
    console.warn(
      `range frames, 200 rows as two pages: median ${ms.toFixed(3)} ms over ${ITERATIONS}`,
    );
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("applies one full pins frame", () => {
    const { lane, session, settle } = setup([]);
    const ids = Array.from(
      { length: EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME },
      (_, index) => `file-${index}`,
    );
    for (const id of ids) session.acquirePin(id, "content");
    settle();
    const generation = lane.session.connection?.latestGeneration ?? 1;
    const answers = ids.map((id, index) => {
      const artifact = entryOf(id, {
        kind: "file",
        title: `File ${index}`,
        parentId: "set",
        relativePath: `assets/${id}.txt`,
      }).artifact;
      return {
        artifactId: id,
        grade: "content" as const,
        answer: {
          state: "live" as const,
          row: {
            artifact,
            childCount: 0,
            unread: "none" as const,
            activity: String(2_000 + index),
            ancestors: ancestorChain(),
          },
          content: {
            coverage: "confirmed" as const,
            refs: {
              refs: "object" as const,
              object: {
                sha256: "b".repeat(64),
                byteLength: 1_024 + index,
                mediaType: "text/plain",
                status: "published" as const,
              },
            },
          },
        },
      };
    });
    const frames = Array.from({ length: WARMUP + ITERATIONS }, () => [
      {
        kind: "pins" as const,
        hasBinaryPayload: false as const,
        authorityEpoch: lane.authorityEpoch,
        generation,
        answers,
      },
    ]);

    const ms = timeFrames(frames, (frame) =>
      lane.session.deliverUnparsed(frame),
    );

    expect(indexPinOf(session.store.getState(), ids[0])?.answer).toMatchObject({
      state: "live",
    });
    console.warn(
      `pins frame, 128 answers: median ${ms.toFixed(3)} ms over ${ITERATIONS}`,
    );
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
