/**
 * A body held for the person is adopted onto the computer's session when the
 * task returns from the pool. Where the computer's session reads its artifacts
 * through the index lane, its projection holds no artifact row, and the
 * artifact's record is its row pin (`artifactRecordOf`). Servers' frames are
 * scripted on `epic-session-held-body-release-rig.ts`; the pool is read
 * through its projection and the computer through a fake index lane.
 */
import { act, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { setTestArtifactIndexLane } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  A,
  B,
  closeReleaseWorld,
  line,
  openReleaseWorld,
  typeOnPool,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

/** The computer reads through the lane, and the pool through its projection. */
const COMPUTER_MINOR = 6;
const POSITION = 72;

interface Scenario {
  readonly rig: ReleaseRig;
  readonly lane: FakeEpicIndexLane;
  readonly epicId: string;
  readonly artifactId: string;
}

/**
 * The window typed a word on the pool and the pool answered it, then left. The
 * computer's lane holds the artifact as `kind` (or does not, for `null`).
 */
async function poolHasLeft(
  name: string,
  kind: EpicIndexArtifact["kind"] | null,
  mode: "sync" | "queued",
  computerReadsLane: boolean,
): Promise<Scenario> {
  const artifactId = `spec-${name}`;
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode });
  if (kind !== null) lane.upsert([entryOf(artifactId, { kind })]);
  setTestArtifactIndexLane({
    serves: (client) =>
      computerReadsLane &&
      client.getMethodSchemaVersion("artifact.subscribe")?.minor ===
        COMPUTER_MINOR,
    streamClientFor: () => lane,
  });
  const rig = await openReleaseRig({
    name,
    paragraphs: line(),
    minors: { pool: 5, computer: COMPUTER_MINOR },
    staysOnComputer: false,
  });
  rig.otherWindowTypesOnPool(A);
  await typeOnPool(rig, edits.append(0, B));
  await rig.poolAnswers(POSITION, undefined);
  await rig.poolLeaves();
  return { rig, lane, epicId: `epic-${name}`, artifactId };
}

/** What the computer's projection holds of the artifact when its seed arrives. */
type Projection = "no rows" | "listed" | "listed as a ticket" | "tombstoned";

const PROJECTED_RECORD = {
  title: "Doc",
  folderName: "doc",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
} as const;

/**
 * The computer's seed arrives with the window's unsent word typed before it.
 * By default the computer's projection holds no artifact row, as a state@2
 * session's.
 */
function computerSeedsWithTyping(scenario: Scenario): Promise<void> {
  return computerSeedsHolding(scenario, "no rows", () => undefined);
}

async function computerSeedsHolding(
  scenario: Scenario,
  projection: Projection,
  installed: (handle: OpenEpicStoreHandle) => void,
): Promise<void> {
  const { rig, epicId, artifactId } = scenario;
  const registry = __getOpenEpicRegistryForTests();
  await rig.computerSeeds({
    paragraphs: line(A, B),
    position: POSITION,
    makeBody: makeBodyFromUpdate(rig.poolSavedUpdate()),
    typedBeforeSeed: (fragment) => {
      const handle = registry.peek(epicId);
      if (handle !== null) installed(handle);
      const store = handle?.store;
      if (projection === "no rows") {
        store?.setState({ artifacts: { byId: {}, allIds: [] } });
      } else if (projection === "tombstoned") {
        store?.setState({
          artifacts: { byId: {}, allIds: [] },
          deletedArtifacts: {
            byId: {
              [artifactId]: {
                id: artifactId,
                kind: "spec",
                title: "Doc",
                deletedAt: "2026-12-04T00:00:00.000Z",
                status: null,
              },
            },
            allIds: [artifactId],
          },
        });
      } else if (projection === "listed as a ticket") {
        store?.setState({
          artifacts: {
            byId: {
              [artifactId]: {
                ...PROJECTED_RECORD,
                id: artifactId,
                kind: "ticket",
              },
            },
            allIds: [artifactId],
          },
        });
      }
      edits.append(0, "vn2c")(fragment);
    },
  });
}

describe("a held body adopted onto a computer that reads the index lane", () => {
  it("is adopted once the lane answers the artifact live, though the projection holds no row", async () => {
    const scenario = await poolHasLeft(
      "lane-record-adopt",
      "spec",
      "sync",
      true,
    );

    await computerSeedsWithTyping(scenario);

    await scenario.rig.reaches({
      text: line(A, B, "vn2c"),
      order: "exact",
    });
    expect(scenario.rig.snapshot()).toMatchObject({ computerWrites: 1 });
  });

  it("waits while the pin has no answer, and is adopted once it answers live of the same kind", async () => {
    const scenario = await poolHasLeft(
      "lane-record-pending",
      "spec",
      "queued",
      true,
    );

    await computerSeedsWithTyping(scenario);

    expect(scenario.rig.snapshot()).toMatchObject({
      computerWrites: 0,
      held: "pool",
    });
    expect(recordOf(scenario)).toEqual({ state: "pending" });

    act(() => scenario.lane.flush());

    await scenario.rig.reaches({ text: line(A, B, "vn2c"), order: "exact" });
    expect(scenario.rig.snapshot()).toMatchObject({ computerWrites: 1 });
  });

  it("is not adopted when the source's own projection changes its kind after the hold, where the source reads its projection", async () => {
    const scenario = await poolHasLeft(
      "lane-record-source-kind",
      "spec",
      "sync",
      true,
    );
    let sourceRecord: unknown = "the body was never held";

    await computerSeedsHolding(scenario, "no rows", () => {
      const held = __getOpenEpicRegistryForTests().heldArtifactBody(
        scenario.epicId,
        scenario.artifactId,
      );
      if (held === null) return;
      sourceRecord = held.sourceRecord;
      const record =
        held.source.store.getState().artifacts.byId[scenario.artifactId];
      held.source.projection.apply(
        {
          artifacts: {
            byId: {
              ...held.source.store.getState().artifacts.byId,
              [scenario.artifactId]: { ...record, kind: "ticket" },
            },
            allIds: held.source.store.getState().artifacts.allIds,
          },
        },
        3_000_000,
      );
    });
    await scenario.rig.drive();

    expect(sourceRecord, "the pool reads its projection").toBeNull();
    expect(scenario.rig.snapshot()).toMatchObject({
      computerWrites: 0,
      held: "pool",
    });
  });

  it("is not adopted onto a record answered live as another kind than the source's", async () => {
    const scenario = await poolHasLeft(
      "lane-record-kind",
      "ticket",
      "sync",
      true,
    );

    await computerSeedsWithTyping(scenario);
    await scenario.rig.drive();

    expect(recordOf(scenario)).toEqual({ state: "live", kind: "ticket" });
    expect(scenario.rig.snapshot()).toMatchObject({
      computerWrites: 0,
      held: "pool",
    });
  });

  describe("the displayed writer once adopted", () => {
    async function adopted(name: string): Promise<Scenario> {
      const scenario = await poolHasLeft(name, "spec", "sync", true);
      await computerSeedsWithTyping(scenario);
      await scenario.rig.reaches({ text: line(A, B, "vn2c"), order: "exact" });
      // A tile showing the artifact holds its pin, as the placement's hold
      // has been released by now.
      const index = getEpicSessionController().readArtifactIndexSession(
        scenario.epicId,
      );
      if (index === null) throw new Error("the computer has no index session");
      const release = index.acquirePin(scenario.artifactId, "row");
      onTestFinished(release);
      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "live", kind: "spec" }),
      );
      expect(writerOf(scenario)).toBe("writable");
      return scenario;
    }

    it("is revoked when the pin answers another kind", async () => {
      const scenario = await adopted("lane-record-writer-kind");
      const values = writerValues(scenario);

      act(() =>
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]),
      );

      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "live", kind: "ticket" }),
      );
      expect(values).toContain("lost");
    });

    it("is revoked when the pin answers deleted", async () => {
      const scenario = await adopted("lane-record-writer-deleted");

      act(() => scenario.lane.remove([markerOf(scenario.artifactId)]));

      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
    });

    // A revocation is the transition from one kind to another: the next frame
    // with the room ready writes `writable` again, so every value is read.
    it.each([
      ["the same kind", "spec", false],
      ["another kind", "ticket", true],
    ] as const)(
      "after a gap with no answer, is judged against what it last acted on: the lane returns %s",
      async (_name, returns, revoked) => {
        const scenario = await adopted(`lane-record-gap-${returns}`);
        const values = writerValues(scenario);

        act(() => scenario.lane.session.drop());
        expect(recordOf(scenario)).toEqual({ state: "pending" });
        expect(values, "a gap revokes nothing").not.toContain("lost");
        act(() => {
          scenario.lane.upsert([
            entryOf(scenario.artifactId, { kind: returns }),
          ]);
          scenario.lane.session.connect();
        });

        await waitFor(() =>
          expect(recordOf(scenario)).toEqual({ state: "live", kind: returns }),
        );
        expect(values.includes("lost")).toBe(revoked);
        expect(scenario.rig.snapshot()).toMatchObject({ computerWrites: 1 });
      },
    );

    // Pending keeps a writer as it was, and a record that was deleted is not
    // a record the writer was granted on: the way back is a live answer of the
    // granted kind, nothing else.
    it("stays lost through a gap with no answer after a deletion, and is writable again when the pin returns live of the granted kind", async () => {
      const scenario = await adopted("lane-record-granted-return");
      act(() => scenario.lane.remove([markerOf(scenario.artifactId)]));
      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
      const values = writerValues(scenario);

      act(() => scenario.lane.session.drop());

      expect(recordOf(scenario)).toEqual({ state: "pending" });
      expect(writerOf(scenario)).toBe("lost");
      expect(values, "a gap restores nothing").not.toContain("writable");
      act(() => {
        scenario.lane.upsert([entryOf(scenario.artifactId, { kind: "spec" })]);
        scenario.lane.session.connect();
      });

      await waitFor(() => expect(writerOf(scenario)).toBe("writable"));
    });

    it("stays lost when, after a deletion and a gap with no answer, the pin returns live of another kind than the writer was granted on", async () => {
      const scenario = await adopted("lane-record-granted-other-kind");
      act(() => scenario.lane.remove([markerOf(scenario.artifactId)]));
      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
      const values = writerValues(scenario);
      act(() => scenario.lane.session.drop());

      act(() => {
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]);
        scenario.lane.session.connect();
      });

      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "live", kind: "ticket" }),
      );
      expect(values).not.toContain("writable");
      expect(writerOf(scenario)).toBe("lost");
    });

    it("is revoked while the pin has no answer when the computer revokes access", async () => {
      const scenario = await adopted("lane-record-pending-revocation");
      act(() => scenario.lane.session.drop());
      expect(recordOf(scenario)).toEqual({ state: "pending" });
      expect(writerOf(scenario)).toBe("writable");

      await scenario.rig.computerRevokesAccess();

      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
    });

    // A row the computer no longer lists, with no deletion marker, answers
    // `unknown`: it is no evidence of the granted kind, nor of another.
    it("stays lost through an answer with no row, and through a live answer of another kind after it, and is writable again on the granted kind", async () => {
      const scenario = await adopted("lane-record-unknown-keeps-lost");
      act(() =>
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]),
      );
      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
      const values = writerValues(scenario);

      act(() => scenario.lane.forget([scenario.artifactId]));

      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "unknown" }),
      );
      expect(writerOf(scenario)).toBe("lost");
      act(() =>
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]),
      );
      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "live", kind: "ticket" }),
      );
      expect(writerOf(scenario)).toBe("lost");
      expect(values, "nothing but the granted kind restores it").not.toContain(
        "writable",
      );
      act(() =>
        scenario.lane.upsert([entryOf(scenario.artifactId, { kind: "spec" })]),
      );

      await waitFor(() => expect(writerOf(scenario)).toBe("writable"));
    });

    it("keeps the kind it was granted on through an answer with no row, so a live answer of another kind after it revokes", async () => {
      const scenario = await adopted("lane-record-unknown-keeps-grant");

      act(() => scenario.lane.forget([scenario.artifactId]));
      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "unknown" }),
      );
      expect(writerOf(scenario)).toBe("writable");
      act(() =>
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]),
      );

      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
    });

    it("is revoked when the subscription ends the moment the adopted writer is installed, before anything has recorded its record, and the lane returns another kind", async () => {
      const scenario = await poolHasLeft(
        "lane-record-gap-install",
        "spec",
        "sync",
        true,
      );
      const values: (string | undefined)[] = [];
      let dropped = false;
      await computerSeedsHolding(scenario, "no rows", (handle) => {
        const stop = handle.store.subscribe((state) => {
          const value = state.displayedWriterByArtifactId[scenario.artifactId];
          values.push(value);
          if (value !== "writable" || dropped) return;
          dropped = true;
          scenario.lane.session.drop();
        });
        onTestFinished(stop);
      });
      expect(dropped, "the subscription ended at the install").toBe(true);

      const index = getEpicSessionController().readArtifactIndexSession(
        scenario.epicId,
      );
      if (index === null) throw new Error("the computer has no index session");
      act(() => {
        scenario.lane.upsert([
          entryOf(scenario.artifactId, { kind: "ticket" }),
        ]);
        scenario.lane.session.connect();
      });
      onTestFinished(index.acquirePin(scenario.artifactId, "row"));

      await waitFor(() =>
        expect(recordOf(scenario)).toEqual({ state: "live", kind: "ticket" }),
      );
      expect(values).toContain("lost");
    });

    it("after a gap with no answer, is revoked when the lane returns a deletion", async () => {
      const scenario = await adopted("lane-record-gap-deleted");

      act(() => scenario.lane.session.drop());
      expect(recordOf(scenario)).toEqual({ state: "pending" });
      expect(writerOf(scenario), "a gap revokes nothing").toBe("writable");
      act(() => {
        scenario.lane.remove([markerOf(scenario.artifactId)]);
        scenario.lane.session.connect();
      });

      await waitFor(() => expect(writerOf(scenario)).toBe("lost"));
      expect(scenario.rig.snapshot()).toMatchObject({ computerWrites: 1 });
    });
  });
});

/** The artifact's record as the computer's index session answers it now. */
function recordOf(scenario: Scenario) {
  const session = getEpicSessionController().readArtifactIndexSession(
    scenario.epicId,
  );
  if (session === null) throw new Error("the computer has no index session");
  const view = readArtifactPin(session, scenario.artifactId, "row");
  switch (view.state) {
    case "live":
      return { state: "live", kind: view.row.artifact.kind };
    case "deleted":
      return { state: "deleted" };
    case "unknownId":
      return { state: "unknown" };
    case "pending":
      return { state: "pending" };
  }
}

function writerOf(scenario: Scenario) {
  return __getOpenEpicRegistryForTests().peek(scenario.epicId)?.store.getState()
    .displayedWriterByArtifactId[scenario.artifactId];
}

describe("a held body adopted onto a computer that sends artifact rows", () => {
  it("is adopted onto a listed record of the source's kind", async () => {
    const scenario = await poolHasLeft(
      "proj-record-adopt",
      null,
      "sync",
      false,
    );

    await computerSeedsHolding(scenario, "listed", () => undefined);

    await scenario.rig.reaches({ text: line(A, B, "vn2c"), order: "exact" });
    expect(scenario.rig.snapshot()).toMatchObject({ computerWrites: 1 });
  });

  it.each([
    ["listed as a ticket", "listed as a ticket"],
    ["tombstoned", "tombstoned"],
  ] as const)(
    "is not adopted onto a record the projection %s",
    async (_name, projection) => {
      const scenario = await poolHasLeft(
        `proj-record-${projection.replaceAll(" ", "-")}`,
        null,
        "sync",
        false,
      );

      await computerSeedsHolding(scenario, projection, () => undefined);
      await scenario.rig.drive();

      expect(scenario.rig.snapshot()).toMatchObject({
        computerWrites: 0,
        held: "pool",
      });
    },
  );
});

/** Every value the computer's displayed writer takes from now on. */
function writerValues(scenario: Scenario): (string | undefined)[] {
  const values: (string | undefined)[] = [];
  const stop = __getOpenEpicRegistryForTests()
    .peek(scenario.epicId)
    ?.store.subscribe((state) => {
      values.push(state.displayedWriterByArtifactId[scenario.artifactId]);
    });
  onTestFinished(() => stop?.());
  return values;
}
