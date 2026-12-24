/**
 * Store integration for Phase 1.1's optimistic metadata overlay
 * (`beginRenameMutation` / `beginEpicTitleMutation` / `beginReparentMutation`
 * / `retirePendingMutation`). Drives a REAL `createOpenEpicStore` session
 * served over the lanes - so these assert the published projection, not a
 * mocked stand-in for it.
 */
import { describe, expect, it, vi } from "vitest";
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
  listedChatRecord,
  NO_LANE_STATE_CHANGES,
  type LanePermissionRole,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import {
  createMetadataOverlayStore,
  type MetadataOverlaySources,
} from "../runtime/metadata-overlay-store";
import type { PendingRename } from "../pending-metadata-overlay";
import { isRenameInFlight } from "../rename-in-flight";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";

function metadataOverlayFixture() {
  const scheduled: Array<() => void> = [];
  const reconciled = vi.fn();
  const sources: MetadataOverlaySources = {
    environment: {
      clock: { now: () => 0 },
      scheduler: {
        schedule: (_delayMs, callback) => {
          let canceled = false;
          scheduled.push(() => {
            if (!canceled) callback();
          });
          return {
            cancel: () => {
              canceled = true;
            },
          };
        },
        scheduleMicrotask: (callback) => callback(),
      },
      logger: {
        debug: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    republish: () => undefined,
    isProjectorAttached: () => true,
    hasFreshRootSnapshotForOpenCycle: () => true,
    recordPlaneServesNode: () => true,
    isDisposed: () => false,
    onReconciled: reconciled,
  };
  return { store: createMetadataOverlayStore(sources), reconciled, scheduled };
}

type ListedRow = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "publicId" | "ownerEpoch">;

function chatRecord(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: "c",
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: "A",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    // A registry answer (`epic.listChatRecords@1.1`) by default.
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

interface Session {
  readonly handle: OpenedStoreForTest;
  /** Serves a spec or ticket row on the records lane, titled "New <kind>". */
  readonly addArtifact: (
    kind: "spec" | "ticket",
    parentId: string | null,
  ) => Promise<string>;
  /** Lists a chat row, titled `title`. */
  readonly addChat: (title: string) => Promise<string>;
  /** The records lane serves the row again, titled `title`, one revision on. */
  readonly echoTitle: (id: string, title: string) => Promise<void>;
  /** The records lane serves the task's own title. */
  readonly setEpicTitle: (title: string) => Promise<void>;
}

function newSession(permissionRole: LanePermissionRole): Session {
  const driver: LaneSessionDriver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-test",
        title: "Epic test",
        permissionRole,
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: driver.factories,
    writeCommand: null,
  });
  driver.serve(laneTask({ title: "Epic test", permissionRole }));
  const kinds = new Map<string, "spec" | "ticket">();
  const parents = new Map<string, string | null>();
  const revisions = new Map<string, number>();
  let metaRevision = 0;
  const deliver = async (id: string, title: string): Promise<void> => {
    const kind = kinds.get(id);
    const parentId = parents.get(id);
    if (kind === undefined || parentId === undefined) {
      throw new Error("unknown artifact");
    }
    const revision = (revisions.get(id) ?? 0) + 1;
    revisions.set(id, revision);
    driver.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [
        laneArtifactRecord(
          kind === "ticket"
            ? { id, kind, title, parentId, revision, status: 0 }
            : { id, kind, title, parentId, revision },
        ),
      ],
    });
    await handle.flush();
  };
  return {
    handle,
    addArtifact: async (kind, parentId) => {
      const id = `${kind}-${crypto.randomUUID()}`;
      kinds.set(id, kind);
      parents.set(id, parentId);
      await deliver(id, `New ${kind}`);
      return id;
    },
    addChat: async (title) => {
      const chatId = `chat-${crypto.randomUUID()}`;
      handle.store.getState().applyChatRecords(
        [
          {
            ...listedChatRecord({
              chatId,
              title,
              parentChatId: null,
              ownerUserId: "user-a",
              originHostId: "host-1",
              docResident: true,
            }),
          },
        ],
        null,
      );
      await handle.flush();
      return chatId;
    },
    echoTitle: deliver,
    setEpicTitle: async (title) => {
      metaRevision += 1;
      driver.deliverStateDelta({
        ...NO_LANE_STATE_CHANGES,
        epicMeta: { revision: metaRevision, meta: { title, updatedAt: 1000 } },
      });
      await handle.flush();
    },
  };
}

describe("beginRenameMutation", () => {
  it("shows the optimistic title synchronously, before any RPC settles", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");

    expect(requestId).not.toBeNull();
    expect(handle.store.getState().tree.nodeById[id].title).toBe(
      "Renamed live",
    );
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed live",
    );
    handle.dispose();
  });

  it("retiring as FAILED deletes the entry and reveals the authoritative value", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");

    const retired = await handle.store
      .getState()
      .retirePendingMutation(requestId, "failed");

    expect(retired).toBe(true);
    // The authoritative doc row was never actually renamed, so a failed
    // retire reveals the ORIGINAL title.
    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    handle.dispose();
  });

  it("retiring as LANDED, with no doc echo yet, keeps showing the acked target (the row IS the projection, not stale)", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");

    const retired = await handle.store
      .getState()
      .retirePendingMutation(requestId, "landed");

    expect(retired).toBe(true);
    // The RPC acked, but the doc's row has not visibly caught up yet - the
    // landed-only chain keeps showing its last landed target.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed live",
    );
    handle.dispose();
  });

  it("no-ops against the DISPLAYED value, not the chain baseline - renaming back to the original while a landed rename awaits its echo stamps a real entry", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const first = await handle.store.getState().beginRenameMutation(id, "B");
    if (first === null) throw new Error("expected a request id");
    await handle.store.getState().retirePendingMutation(first, "landed");
    // Landed, no doc echo yet - display shows "B".
    expect(handle.store.getState().artifacts.byId[id].title).toBe("B");

    // Renaming back to the ORIGINAL title ("New spec") differs from what is
    // DISPLAYED ("B"), so this must stamp a real entry - a baseline compare
    // would have wrongly no-op'd here (baseline IS "New spec"), leaving the
    // UI stuck on "B" until a full round trip.
    const second = await handle.store
      .getState()
      .beginRenameMutation(id, "New spec");

    expect(second).not.toBeNull();
    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    handle.dispose();
  });

  it("once the doc echoes a landed mutation's target, the chain goes dead and is swept from the map", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");
    await handle.store.getState().retirePendingMutation(requestId, "landed");

    // The records lane echoes the host's own write of the acked value.
    await session.echoTitle(id, "Renamed live");

    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed live",
    );
    // The chain is dead now - a plain (non-overlay) rename on the SAME node
    // must not be blocked or shadowed by a stale entry.
    expect(
      await handle.store.getState().beginRenameMutation(id, "Plain rename"),
    ).not.toBeNull();
    handle.dispose();
  });

  it("retiring an unknown requestId is a no-op that returns false", async () => {
    const session = newSession("editor");
    const { handle } = session;

    expect(
      await handle.store.getState().retirePendingMutation("ghost", "failed"),
    ).toBe(false);
    handle.dispose();
  });

  it("a chat (registry-backed row shape) also gets the optimistic overlay", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const chatId = await session.addChat("New agent");

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(chatId, "New chat title");

    expect(requestId).not.toBeNull();
    expect(handle.store.getState().chats.byId[chatId].title).toBe(
      "New chat title",
    );
    handle.dispose();
  });

  it("baseline comes from the RAW union row, not the tree's display fallback - an UNTITLED row's rename applies", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const chatId = await session.addChat("");
    // The tree carries an "Untitled ..." display fallback for empty titles;
    // the raw row title is still "".
    expect(handle.store.getState().chats.byId[chatId].title).toBe("");

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(chatId, "Plan");

    // Before this fix, a baseline read off the tree's fallback string could
    // never match the row's actual "" title, so the patch silently never
    // applied.
    expect(requestId).not.toBeNull();
    expect(handle.store.getState().chats.byId[chatId].title).toBe("Plan");
    handle.dispose();
  });

  it("a second begin on the same node chains off the FIRST mutation's baseline, and survives retiring the first as LANDED", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const first = await handle.store.getState().beginRenameMutation(id, "B");
    if (first === null) throw new Error("expected a request id");
    const second = await handle.store.getState().beginRenameMutation(id, "C");
    if (second === null) throw new Error("expected a request id");

    // The row shows the LATEST stamped value while both are pending.
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

    // The host acks the FIRST rename's RPC ("B"). Retiring it as "landed"
    // (rather than deleting it outright) is exactly what keeps the still-
    // pending second entry anchored: the chain now has an explicit landed
    // target ("B") to anchor against, independent of whether the doc has
    // visibly echoed it yet.
    await handle.store.getState().retirePendingMutation(first, "landed");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

    // The doc now echoes the host's write of "B" - the row moves off the
    // ORIGINAL baseline ("New spec") but lands on the chain's own (now
    // landed) first target, so the still-pending second entry still applies.
    await session.echoTitle(id, "B");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

    // Finally the second's own RPC acks too and the doc echoes it - the
    // chain is now fully landed and caught up, so it goes dead.
    await handle.store.getState().retirePendingMutation(second, "landed");
    await session.echoTitle(id, "C");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");
    handle.dispose();
  });

  it("shows the LAST-STAMPED target when the NEWER entry acks first, not the older still-pending one - an out-of-order ACK must not walk the display backward", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const first = await handle.store.getState().beginRenameMutation(id, "B");
    if (first === null) throw new Error("expected a request id");
    const second = await handle.store.getState().beginRenameMutation(id, "C");
    if (second === null) throw new Error("expected a request id");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

    // The SECOND (newer) rename's RPC acks FIRST, while the first ("B") is
    // still pending. Filtering landed entries out of display selection (the
    // pre-fix behavior) would fall back to the still-pending "B" here -
    // regressing the newest thing the user asked for until "B" also settles.
    await handle.store.getState().retirePendingMutation(second, "landed");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

    // "B" acks too - the chain is now fully landed. Continuity across the
    // final settle: still "C", the last-stamped target.
    await handle.store.getState().retirePendingMutation(first, "landed");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("C");
    handle.dispose();
  });

  it("marks the node's rename in flight until a FAILED retire has revealed the authoritative title", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    expect(isRenameInFlight("epic-test", id)).toBe(false);

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");
    expect(isRenameInFlight("epic-test", id)).toBe(true);

    await handle.store.getState().retirePendingMutation(requestId, "failed");

    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    expect(isRenameInFlight("epic-test", id)).toBe(false);
    handle.dispose();
  });

  it("releases the in-flight mark on a LANDED retire, the acked title being the host's", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");

    await handle.store.getState().retirePendingMutation(requestId, "landed");

    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed live",
    );
    expect(isRenameInFlight("epic-test", id)).toBe(false);
    handle.dispose();
  });

  it("lets a stored viewer rename: a viewer role reads as editor", async () => {
    const session = newSession("viewer");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);

    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed by a viewer");

    expect(requestId).not.toBeNull();
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed by a viewer",
    );
    expect(isRenameInFlight("epic-test", id)).toBe(true);
    if (requestId !== null) {
      await handle.store.getState().retirePendingMutation(requestId, "failed");
    }
    handle.dispose();
  });

  it("returns null when the task states no access role - it grants no access", async () => {
    const session = newSession(null);
    const { handle } = session;
    const id = await session.addArtifact("spec", null);

    expect(
      await handle.store.getState().beginRenameMutation(id, "Nope"),
    ).toBeNull();
    // A refused stamp patched nothing, so nothing is left marked in flight.
    expect(isRenameInFlight("epic-test", id)).toBe(false);
    handle.dispose();
  });

  it("returns null when the requested title already equals the current value", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);

    expect(
      await handle.store.getState().beginRenameMutation(id, "New spec"),
    ).toBeNull();
    handle.dispose();
  });

  it("returns null for an unknown nodeId", async () => {
    const session = newSession("editor");
    const { handle } = session;

    expect(
      await handle.store.getState().beginRenameMutation("ghost", "Anything"),
    ).toBeNull();
    handle.dispose();
  });
});

describe("beginEpicTitleMutation", () => {
  it("shows the optimistic title in epic.title synchronously", async () => {
    const session = newSession("editor");
    const { handle } = session;
    await session.setEpicTitle("Original epic title");

    const requestId = await handle.store
      .getState()
      .beginEpicTitleMutation("New epic title");

    expect(requestId).not.toBeNull();
    expect(handle.store.getState().epic.title).toBe("New epic title");
    handle.dispose();
  });

  it("returns null when the value already matches", async () => {
    const session = newSession("editor");
    const { handle } = session;
    await session.setEpicTitle("Same title");

    expect(
      await handle.store.getState().beginEpicTitleMutation("Same title"),
    ).toBeNull();
    handle.dispose();
  });
});

describe("beginReparentMutation", () => {
  it("moves the node in the published tree", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const parent = await session.addArtifact("spec", null);
    const child = await session.addArtifact("ticket", null);

    const requestId = await handle.store
      .getState()
      .beginReparentMutation(child, parent);

    expect(requestId).not.toBeNull();
    const tree = handle.store.getState().tree;
    expect(tree.rootIds).not.toContain(child);
    expect(tree.childrenByParent[parent]).toContain(child);
    handle.dispose();
  });

  it("stale-parent case: a row whose RAW parentId points at a deleted node (tree promotes it to root) still reparents optimistically", async () => {
    const session = newSession("editor");
    const { handle } = session;
    // The raw doc parentId names a node that was never created - the tree
    // projector's `resolveEffectiveParent` cannot resolve it and promotes
    // this row to root, but the ARTIFACT'S OWN raw `parentId` field still
    // reads "deleted-parent" verbatim. The new baseline-capture contract
    // reads THAT raw value, not the tree's nulled effective parent.
    const orphan = await session.addArtifact("spec", "deleted-parent");
    const newParent = await session.addArtifact("spec", null);
    expect(handle.store.getState().tree.rootIds).toContain(orphan);
    expect(handle.store.getState().artifacts.byId[orphan].parentId).toBe(
      "deleted-parent",
    );

    const requestId = await handle.store
      .getState()
      .beginReparentMutation(orphan, newParent);

    expect(requestId).not.toBeNull();
    const tree = handle.store.getState().tree;
    expect(tree.rootIds).not.toContain(orphan);
    expect(tree.childrenByParent[newParent]).toContain(orphan);
    handle.dispose();
  });

  it("returns null for a cycle (parent is the node's own descendant)", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const root = await session.addArtifact("spec", null);
    const child = await session.addArtifact("ticket", root);

    // Dropping `root` onto its own child would create a cycle.
    expect(
      await handle.store.getState().beginReparentMutation(root, child),
    ).toBeNull();
    handle.dispose();
  });

  it("returns null for a cross-family move (artifact under a chat)", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const artifact = await session.addArtifact("spec", null);
    const chat = await session.addChat("New agent");

    expect(
      await handle.store.getState().beginReparentMutation(artifact, chat),
    ).toBeNull();
    handle.dispose();
  });

  it("returns null for a same-parent move (no-op)", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const parent = await session.addArtifact("spec", null);
    const child = await session.addArtifact("ticket", parent);

    expect(
      await handle.store.getState().beginReparentMutation(child, parent),
    ).toBeNull();
    handle.dispose();
  });

  it("lets a stored viewer move a node: a viewer role reads as editor", async () => {
    const session = newSession("viewer");
    const { handle } = session;
    const parent = await session.addArtifact("spec", null);
    const child = await session.addArtifact("ticket", null);

    const requestId = await handle.store
      .getState()
      .beginReparentMutation(child, parent);

    expect(requestId).not.toBeNull();
    const tree = handle.store.getState().tree;
    expect(tree.rootIds).not.toContain(child);
    expect(tree.childrenByParent[parent]).toContain(child);
    handle.dispose();
  });

  it("returns null when the task states no access role - it grants no access", async () => {
    const session = newSession(null);
    const { handle } = session;
    const parent = await session.addArtifact("spec", null);
    const child = await session.addArtifact("ticket", null);

    expect(
      await handle.store.getState().beginReparentMutation(child, parent),
    ).toBeNull();
    expect(handle.store.getState().tree.rootIds).toContain(child);
    handle.dispose();
  });
});

describe("dispose", () => {
  it("clears the pending mutation map", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");

    handle.dispose();

    // Nothing left to retire - dispose already cleared it.
    expect(
      await handle.store.getState().retirePendingMutation(requestId, "failed"),
    ).toBe(false);
  });
});

describe("detachTransport", () => {
  it("an un-landed entry survives detach, but its later 'landed' retire deletes instead of marking landed - the RPC still owns a terminal retire, but there is no attached projector left to keep it around for", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    const requestId = await handle.store
      .getState()
      .beginRenameMutation(id, "Renamed live");
    if (requestId === null) throw new Error("expected a request id");

    handle.detachTransport();

    // Still shown - detach only sweeps already-LANDED entries, and this one
    // never landed.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Renamed live",
    );

    // The RPC's own terminal retire arrives after detach. With no attached
    // projector, `retirePendingMutation` deletes rather than marking landed -
    // observable here only via the boolean return values below, since the
    // detached store no longer republishes a projection to inspect.
    expect(
      await handle.store.getState().retirePendingMutation(requestId, "landed"),
    ).toBe(true);
    // The first call already deleted the entry, so a second terminal retire
    // for the same requestId finds nothing left.
    expect(
      await handle.store.getState().retirePendingMutation(requestId, "failed"),
    ).toBe(false);

    handle.dispose();
  });
});

describe("landed-entry TTL", () => {
  it("expires an unknown outcome through the current landed TTL when no echo arrives", () => {
    const { store, reconciled, scheduled } = metadataOverlayFixture();
    const mutation: PendingRename = {
      kind: "rename",
      requestId: "unknown-ttl-request",
      nodeId: "artifact-1",
      title: "Renamed",
      baseline: "Original",
      landed: false,
    };

    store.stamp(mutation);
    expect(store.markUnknownOutcome(mutation.requestId)).toBe(true);
    expect(store.overlay().get(mutation.requestId)).toMatchObject({
      landed: true,
    });
    expect(scheduled).toHaveLength(1);

    scheduled[0]?.();

    expect(reconciled).toHaveBeenCalledWith(
      mutation.requestId,
      "superseded",
      "landed-overlay-ttl",
    );
    expect(store.overlay().has(mutation.requestId)).toBe(false);
  });

  it("reports landed TTL retirement with the exact superseded outcome and source", () => {
    const { store, reconciled, scheduled } = metadataOverlayFixture();
    const mutation: PendingRename = {
      kind: "rename",
      requestId: "ttl-request",
      nodeId: "artifact-1",
      title: "Renamed",
      baseline: "Original",
      landed: false,
    };

    store.stamp(mutation);
    expect(store.retire(mutation.requestId, "landed")).toBe(true);
    scheduled[0]?.();

    expect(reconciled).toHaveBeenCalledWith(
      "ttl-request",
      "superseded",
      "landed-overlay-ttl",
    );
  });

  it("reports authoritative echo reconciliation with the exact echo outcome and source", () => {
    const { store, reconciled } = metadataOverlayFixture();
    const mutation: PendingRename = {
      kind: "rename",
      requestId: "echo-request",
      nodeId: "artifact-1",
      title: "Renamed",
      baseline: "Original",
      landed: true,
    };

    store.stamp(mutation);
    store.collectDead([{ requestId: "echo-request", outcome: "echo" }], {
      artifacts: { byId: {}, allIds: [] },
      chats: { byId: {}, allIds: [] },
      epicTitle: null,
    });

    expect(reconciled).toHaveBeenCalledWith(
      "echo-request",
      "echo",
      "authoritative-projection",
    );
  });

  it("cancels an ambiguous TTL when explicitly retried, so only the fresh landed TTL can reconcile", () => {
    const { store, reconciled, scheduled } = metadataOverlayFixture();
    const mutation: PendingRename = {
      kind: "rename",
      requestId: "retry-request",
      nodeId: "artifact-1",
      title: "Renamed",
      baseline: "Original",
      landed: false,
    };

    store.stamp(mutation);
    expect(store.markUnknownOutcome(mutation.requestId)).toBe(true);
    expect(store.markUnknownOutcomeRetrying(mutation.requestId)).toBe(true);
    expect(store.retire(mutation.requestId, "landed")).toBe(true);
    expect(scheduled).toHaveLength(2);

    // This is the old ambiguous deadline. Its cancellation must make it a
    // no-op after the explicit retry and the fresh landed acknowledgement.
    scheduled[0]?.();
    expect(reconciled).not.toHaveBeenCalled();

    // The post-retry commit owns a new TTL and is the only expiry allowed to
    // supersede the retained overlay.
    scheduled[1]?.();
    expect(reconciled).toHaveBeenCalledWith(
      "retry-request",
      "superseded",
      "landed-overlay-ttl",
    );
  });

  it("a landed entry self-expires and row-wins once LANDED_MUTATION_TTL_MS passes with no echo - the bounded bridge for a peer's write-back to the baseline", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    vi.useFakeTimers();
    try {
      const baseline = handle.store.getState().artifacts.byId[id].title;
      const requestId = await handle.store
        .getState()
        .beginRenameMutation(id, "Renamed live");
      if (requestId === null) throw new Error("expected a request id");
      const key = writeFieldKey("rename", id);
      await handle.store.getState().retirePendingMutation(requestId, "landed");
      expect(handle.store.getState().artifacts.byId[id].title).toBe(
        "Renamed live",
      );
      expect(handle.store.getState().occupiedWriteFields[key]).toBe(true);

      // 1ms shy of the TTL: the ack still outranks the still-baseline row.
      vi.advanceTimersByTime(29_999);
      expect(handle.store.getState().artifacts.byId[id].title).toBe(
        "Renamed live",
      );
      expect(handle.store.getState().occupiedWriteFields[key]).toBe(true);

      // Past the TTL: the entry expires, the row falls back to whatever the
      // doc actually holds (still `baseline` - our echo never came), and a
      // second terminal retire for the same requestId proves it is gone.
      vi.advanceTimersByTime(1);
      expect(handle.store.getState().artifacts.byId[id].title).toBe(baseline);
      expect(handle.store.getState().occupiedWriteFields[key]).toBeUndefined();
      expect(
        await handle.store
          .getState()
          .retirePendingMutation(requestId, "failed"),
      ).toBe(false);

      const next = handle.store.getState().submitWriteCommand({
        kind: "rename-artifact",
        artifactId: id,
        title: "Eligible after expiry",
      });
      expect(next).not.toBe("busy");
      if (next === "busy") throw new Error("the expired field stayed busy");
      expect(await next).not.toBeNull();

      handle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is CHAIN-SCOPED: a landed entry re-arms instead of expiring while an un-landed sibling still anchors on it, and only expires once the chain drains", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    vi.useFakeTimers();
    try {
      const baseline = handle.store.getState().artifacts.byId[id].title;

      const r1 = await handle.store.getState().beginRenameMutation(id, "B");
      if (r1 === null) throw new Error("expected a request id");
      await handle.store.getState().retirePendingMutation(r1, "landed");
      expect(handle.store.getState().artifacts.byId[id].title).toBe("B");

      // A second, still-PENDING mutation chains off the same node. It relies
      // on r1's landed target as part of its anchor set.
      const r2 = await handle.store.getState().beginRenameMutation(id, "C");
      if (r2 === null) throw new Error("expected a request id");
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

      // r1's TTL fires here. Before the chain-scoped fix this deleted r1
      // outright, stripping r2's anchor set and reading r2's own future echo
      // as off-anchor supersession. Now it finds r2 unsettled and re-arms
      // instead - r2 keeps showing normally.
      vi.advanceTimersByTime(30_000);
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

      // r2 settles (terminal failure - the simplest way to drain it). r1 is
      // still landed and un-expired, so it keeps anchoring the display.
      await handle.store.getState().retirePendingMutation(r2, "failed");
      expect(handle.store.getState().artifacts.byId[id].title).toBe("B");

      // r1's RE-ARMED timer's next fire (another full TTL later) finds no
      // unsettled sibling left and finally expires it, converging on the
      // authoritative value.
      vi.advanceTimersByTime(30_000);
      expect(handle.store.getState().artifacts.byId[id].title).toBe(baseline);
      expect(
        await handle.store.getState().retirePendingMutation(r1, "failed"),
      ).toBe(false);

      handle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is TAIL-owned and chain-ATOMIC: an out-of-order ACK must not walk the display backward through the chain's history", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const id = await session.addArtifact("spec", null);
    vi.useFakeTimers();
    try {
      const baseline = handle.store.getState().artifacts.byId[id].title;

      const r1 = await handle.store.getState().beginRenameMutation(id, "B");
      if (r1 === null) throw new Error("expected a request id");
      const r2 = await handle.store.getState().beginRenameMutation(id, "C");
      if (r2 === null) throw new Error("expected a request id");
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

      // r2 - the chain TAIL, last STAMPED - acks first, out of order. Its
      // own expiry timer arms now, for t=30_000.
      await handle.store.getState().retirePendingMutation(r2, "landed");

      vi.advanceTimersByTime(10_000);
      // r1 acks ten seconds later. It is NOT the tail, so even once landed
      // it never owns the chain's deletion - only re-arming or standing
      // aside for the tail's timer.
      await handle.store.getState().retirePendingMutation(r1, "landed");
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

      // Just shy of r2's t=30_000 fire (20_000 more from t=10_000): still
      // the tail's target.
      vi.advanceTimersByTime(19_999);
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");

      // r2's timer fires at t=30_000. The whole chain is landed now and r2
      // is the tail, so it deletes BOTH entries atomically in one pass -
      // the display must never regress to r1's target "B" first, which
      // per-entry deletion (the pre-fix bug) would have done by deleting
      // only r2 here and leaving r1 to expire later.
      vi.advanceTimersByTime(1);
      expect(handle.store.getState().artifacts.byId[id].title).not.toBe("B");
      expect(handle.store.getState().artifacts.byId[id].title).toBe(baseline);

      expect(
        await handle.store.getState().retirePendingMutation(r1, "failed"),
      ).toBe(false);
      expect(
        await handle.store.getState().retirePendingMutation(r2, "failed"),
      ).toBe(false);

      handle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("chat-record revision guard protects a pending overlay chain from a delayed poll answer", () => {
  it("list P(rev1/A) -> push rev2/C -> delayed P lands -> C survives and the pending C->B overlay chain is not swept", async () => {
    const session = newSession("editor");
    const { handle } = session;
    const store = handle.store;

    store
      .getState()
      .applyChatRecords([chatRecord({ title: "A", revision: 1 })], null);
    // Captured BEFORE the push below - simulates a poll request dispatched
    // ahead of it, whose answer lands late.
    const fenceBeforePush = store.getState().peekChatIngestSeq();
    expect(store.getState().chats.byId.c.title).toBe("A");

    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: "epic-test",
        record: chatRecord({ title: "C", revision: 2 }),
      },
    ]);
    expect(store.getState().chats.byId.c.title).toBe("C");

    const requestId = await store.getState().beginRenameMutation("c", "B");
    if (requestId === null) throw new Error("expected a request id");
    expect(store.getState().chats.byId.c.title).toBe("B");

    // The delayed answer: fenced before the push, and still carrying the
    // row's now-stale revision.
    store
      .getState()
      .applyChatRecords(
        [chatRecord({ title: "A", revision: 1 })],
        fenceBeforePush,
      );

    // Rejected by the revision guard (item 2's monotonic merge) - the
    // authoritative row is still "C", so the pending chain stays ANCHORED on
    // its own baseline and the overlay keeps showing "B".
    expect(store.getState().chats.byId.c.title).toBe("B");

    // Proven not swept: the chain is still in the map to retire, and
    // retiring it reveals the authoritative "C" (never regressed to "A").
    expect(
      await store.getState().retirePendingMutation(requestId, "failed"),
    ).toBe(true);
    expect(store.getState().chats.byId.c.title).toBe("C");

    handle.dispose();
  });
});
