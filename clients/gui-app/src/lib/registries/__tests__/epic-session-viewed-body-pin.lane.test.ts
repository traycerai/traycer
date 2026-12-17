/**
 * A body viewed on a handle that reads its artifacts through the index lane
 * holds the artifact's row pin: the writer waits for the record, and takes it
 * from the pin's answer with no other frame. The store's pin is one holder
 * among the tiles': the wire names the id once, and it is released only when
 * the last holder is.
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
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openReleaseRig,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { setTestArtifactIndexLane } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import {
  closeReleaseWorld,
  line,
  openReleaseWorld,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

const COMPUTER_MINOR = 6;

interface Viewed {
  readonly rig: ReleaseRig;
  readonly lane: FakeEpicIndexLane;
  readonly epicId: string;
  readonly artifactId: string;
}

/** The window shows the artifact on a computer that reads the index lane. */
async function viewedOnLane(
  name: string,
  mode: "sync" | "queued",
): Promise<Viewed> {
  const artifactId = `spec-${name}`;
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode });
  lane.upsert([entryOf(artifactId, { kind: "spec" })]);
  setTestArtifactIndexLane({
    serves: (client) =>
      client.getMethodSchemaVersion("artifact.subscribe")?.minor ===
      COMPUTER_MINOR,
    streamClientFor: () => lane,
  });
  const rig = await openReleaseRig({
    name,
    paragraphs: line(),
    minors: { pool: 5, computer: COMPUTER_MINOR },
    staysOnComputer: true,
  });
  return { rig, lane, epicId: `epic-${name}`, artifactId };
}

function indexOf(viewed: Viewed) {
  const session = getEpicSessionController().readArtifactIndexSession(
    viewed.epicId,
  );
  if (session === null) throw new Error("the computer has no index session");
  return session;
}

function writerOf(viewed: Viewed) {
  return __getOpenEpicRegistryForTests().peek(viewed.epicId)?.store.getState()
    .displayedWriterByArtifactId[viewed.artifactId];
}

describe("a body viewed on a handle that reads the index lane", () => {
  it("holds the artifact's pin while viewed, waits for its record, and gets its writer from the pin's answer alone", async () => {
    const viewed = await viewedOnLane("viewed-body-pin", "queued");
    const index = indexOf(viewed);

    expect(
      indexPinOf(index.store.getState(), viewed.artifactId),
    ).not.toBeNull();
    expect(writerOf(viewed), "no writer before the record answers").not.toBe(
      "writable",
    );

    act(() => viewed.lane.flush());

    await waitFor(() => expect(writerOf(viewed)).toBe("writable"));
    viewed.rig.closeTile();
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), viewed.artifactId)).toBeNull(),
    );
  });

  it("names the artifact once on the wire, with a tile's pin beside the store's, and releases it with the last holder", async () => {
    const viewed = await viewedOnLane("viewed-body-shared-pin", "sync");
    const index = indexOf(viewed);
    const release = index.acquirePin(viewed.artifactId, "row");
    await waitFor(() =>
      expect(
        indexPinOf(index.store.getState(), viewed.artifactId)?.answer,
      ).toBeTruthy(),
    );

    const pinned = () =>
      viewed.lane.sessions
        .flatMap((session) => session.sentOfKind("pin"))
        .flatMap((frame) => frame.pins.map((pin) => pin.artifactId));
    const unpinned = () =>
      viewed.lane.sessions
        .flatMap((session) => session.sentOfKind("unpin"))
        .flatMap((frame) => frame.artifactIds);

    viewed.rig.closeTile();
    expect(
      indexPinOf(index.store.getState(), viewed.artifactId),
      "the tile's pin still holds it",
    ).not.toBeNull();
    expect(unpinned()).not.toContain(viewed.artifactId);
    release();

    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), viewed.artifactId)).toBeNull(),
    );
    expect(
      pinned().filter((id) => id === viewed.artifactId),
      "named once on the wire",
    ).toHaveLength(1);
    expect(unpinned().filter((id) => id === viewed.artifactId)).toHaveLength(1);
  });
});

describe("two views of a body on a handle that reads the index lane", () => {
  it("keeps the remaining view's record hold, and gives it its writer when the pin answers, after the first view is stopped twice", async () => {
    const viewed = await viewedOnLane("viewed-body-double-stop", "queued");
    const index = indexOf(viewed);
    const handle = __getOpenEpicRegistryForTests().peek(viewed.epicId);
    if (handle === null) throw new Error("the task is not open");
    // Only the two views below show the body, and its pin has no answer yet.
    viewed.rig.closeTile();
    const stopFirst = handle.observeMountedBody?.(viewed.artifactId, "spec");
    const stopSecond = handle.observeMountedBody?.(viewed.artifactId, "spec");
    onTestFinished(() => stopSecond?.());
    expect(writerOf(viewed)).not.toBe("writable");

    stopFirst?.();
    stopFirst?.();

    expect(
      indexPinOf(index.store.getState(), viewed.artifactId),
      "the remaining view still holds the pin",
    ).not.toBeNull();
    act(() => viewed.lane.flush());
    await waitFor(() => expect(writerOf(viewed)).toBe("writable"));
  });
});

describe("a handle whose client's method support lands after its store was built", () => {
  it("tells the store when the lane is refused, so a writer waiting on a record that will never come proceeds on the projection", async () => {
    let served = true;
    setTestArtifactIndexLane({
      serves: () => served,
      streamClientFor: () =>
        new FakeEpicIndexLane({ autoConnect: false, mode: "sync" }),
    });
    const name = "method-support-refuses-lane";
    const epicId = `epic-${name}`;
    const artifactId = `spec-${name}`;
    await openReleaseRig({
      name,
      paragraphs: line(),
      minors: { pool: 5, computer: COMPUTER_MINOR },
      staysOnComputer: true,
    });
    const writer = () =>
      __getOpenEpicRegistryForTests().peek(epicId)?.store.getState()
        .displayedWriterByArtifactId[artifactId];
    expect(writer(), "waiting on the lane").not.toBe("writable");

    served = false;
    act(() => {
      for (const record of fakeDurableStreamTransports().records)
        record.changeMethodSupport();
    });

    await waitFor(() => expect(writer()).toBe("writable"));
  });
});
