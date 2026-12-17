/**
 * `epic-projector.ts`'s incremental-vs-full projection fork: with a pending
 * metadata mutation in flight, an ordinary records-lane commit must still take
 * the FULL projection path so the overlay stays applied instead of the row
 * snapping back to the served value for one frame.
 */
import { describe, expect, it } from "vitest";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

interface Session {
  readonly handle: OpenedStoreForTest;
  /** Serves `kind` rows, then re-serves a row's title at the next revision. */
  readonly addRow: (kind: "spec" | "ticket") => Promise<string>;
  readonly serveTitle: (id: string, title: string) => Promise<void>;
}

function newSession(): Session {
  const driver: LaneSessionDriver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-test",
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: driver.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  driver.serve(laneTask({ title: "Epic test", permissionRole: "editor" }));
  const kinds = new Map<string, "spec" | "ticket">();
  const revisions = new Map<string, number>();
  let rowSeq = 0;
  const deliver = async (
    id: string,
    kind: "spec" | "ticket",
    title: string,
  ): Promise<void> => {
    const revision = (revisions.get(id) ?? 0) + 1;
    revisions.set(id, revision);
    driver.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [
        laneArtifactRecord(
          kind === "ticket"
            ? { id, kind, title, parentId: null, revision, status: 0 }
            : { id, kind, title, parentId: null, revision },
        ),
      ],
    });
    await handle.flush();
  };
  return {
    handle,
    addRow: async (kind) => {
      const id = `row-${++rowSeq}`;
      kinds.set(id, kind);
      await deliver(id, kind, `New ${kind}`);
      return id;
    },
    serveTitle: async (id, title) => {
      const kind = kinds.get(id);
      if (kind === undefined) throw new Error("unknown row");
      await deliver(id, kind, title);
    },
  };
}

describe("projector full-projection fallback while a mutation is pending", () => {
  it("an UNRELATED artifact's commit still shows the pending row's overlay", async () => {
    const { handle, addRow, serveTitle } = newSession();
    const renamed = await addRow("spec");
    const other = await addRow("ticket");

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(renamed, "Optimistic title");
    if (requestId === null) throw new Error("expected a request id");
    expect(handle.store.getState().artifacts.byId[renamed].title).toBe(
      "Optimistic title",
    );

    // An ordinary commit on a DIFFERENT node. With no pending mutation this
    // would take the incremental path, which recomputes rows purely from the
    // served rows and would drop the overlay for `renamed`.
    await serveTitle(other, "Other renamed");

    expect(handle.store.getState().artifacts.byId[other].title).toBe(
      "Other renamed",
    );
    // The overlay must still be applied - this is the fallback under test.
    expect(handle.store.getState().artifacts.byId[renamed].title).toBe(
      "Optimistic title",
    );
    handle.dispose();
  });

  it("reference stabilization: an untouched bystander row keeps its === identity through the full-projection fallback", async () => {
    const { handle, addRow, serveTitle } = newSession();
    const renamed = await addRow("spec");
    const other = await addRow("ticket");
    const bystander = await addRow("spec");
    const bystanderBefore = handle.store.getState().artifacts.byId[bystander];

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(renamed, "Optimistic title");
    if (requestId === null) throw new Error("expected a request id");

    // The full-projection fallback path (`stabilizeProjectedSlices` in the
    // projector) must reconcile against the previously published state, not
    // hand every consumer a fresh row reference just because a pending
    // mutation forced the full-projection path.
    await serveTitle(other, "Other renamed");

    expect(handle.store.getState().artifacts.byId[bystander]).toBe(
      bystanderBefore,
    );
    handle.dispose();
  });

  it("a commit that lands the pending row's OWN authoritative value keeps showing the overlay's chain rules", async () => {
    const { handle, addRow, serveTitle } = newSession();
    const id = await addRow("spec");

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Optimistic title");
    if (requestId === null) throw new Error("expected a request id");

    // The host's own echo reaching the records lane for THIS row while the
    // mutation is still pending: a commit during that window is not rare, it
    // is what the mutation's own write produces.
    await serveTitle(id, "Optimistic title");

    // Still shows the optimistic title. Under the "landed" contract this is
    // genuinely row-wins (the mutation was never marked landed, so
    // authoritative matching its target does not "anchor" it) - it just so
    // happens the authoritative value the projector shows IS the same
    // string, because that's what the echo served.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Optimistic title",
    );
    handle.dispose();
  });

  it("once the overlay empties, the next commit resumes the incremental path without error", async () => {
    const { handle, addRow, serveTitle } = newSession();
    const id = await addRow("spec");
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Optimistic title");
    if (requestId === null) throw new Error("expected a request id");
    await handle.store.getState().retirePendingMutation(requestId, "failed");

    await serveTitle(id, "Plain rename");

    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Plain rename",
    );
    handle.dispose();
  });
});
