/**
 * The pool records each keyed task write in a top-level `commandLedger`
 * `Y.Map` of the room it writes, and the host carries rooms byte for byte. A
 * ledger arriving as its own Yjs update, in the root room or in an artifact
 * room, must leave the app's projection of the room as it was: the epic's
 * rows, tree and artifact list, and the artifact's body.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/runtime/legacy-epic-stream-adapter";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

const ROOM = "artifact-room-ledger";
const ARTIFACT = "art-ledger";
const LEDGER = "commandLedger";
const THREADS = "__tiptapcollab__threads";

function buildMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-ledger",
      title: "Epic ledger",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeDocStateVectorBase64(new Y.Doc()),
  };
}

function writeLedger(doc: Y.Doc, entries: readonly string[]): void {
  const ledger = doc.getMap<unknown>(LEDGER);
  for (const entry of entries)
    ledger.set(entry, { outcome: { kind: "done" }, atMs: 1_000 });
}

/** The update a doc produces by running `edit`, as the pool's write reaches the app. */
function deltaOf(doc: Y.Doc, edit: () => void): Uint8Array {
  const before = Y.encodeStateVector(doc);
  edit();
  return Y.encodeStateAsUpdate(doc, before);
}

describe("the app's projection of a room carrying a command ledger", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of opened.splice(0)) handle.dispose();
  });

  /** An open store seeded with the root room and the artifact room, and its means to change them. */
  async function openRig(epicId: string) {
    let callbacks: EpicStreamCallbacks | null = null;
    const factory: EpicStreamClientFactory = (_epicId, cbs) => {
      callbacks = cbs;
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      };
    };
    const handle = openStoreForTest({
      epicId,
      userId: null,
      factories: { streamClientFactory: factory, laneSelection: null },
      writeCommand: null,
    });
    opened.push(handle);
    const live = (): EpicStreamCallbacks => {
      if (callbacks === null) throw new Error("no legacy stream client");
      return callbacks;
    };
    const settle = async (): Promise<void> => {
      await handle.flush();
      await handle.flush();
    };

    // The root room: one artifact in the room, and the pool's own rows.
    const root = new Y.Doc();
    const artifacts = new Y.Map<unknown>();
    root.getMap<unknown>("epic").set("artifacts", artifacts);
    const entry = new Y.Map<unknown>();
    entry.set("id", ARTIFACT);
    entry.set("kind", "spec");
    entry.set("title", "Spec with a ledger");
    entry.set("parentId", null);
    entry.set("createdAt", 0);
    entry.set("updatedAt", 0);
    entry.set("artifactRoomId", ROOM);
    artifacts.set(ARTIFACT, entry);
    live().onConnectionStatus("open", null, false, null);
    live().onSnapshot(buildMeta(), Y.encodeStateAsUpdate(root));

    // The artifact room: a body and a comment thread, as the host seeds it.
    const room = new Y.Doc();
    room
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
      .insert(0, [new Y.XmlText("body words")]);
    const thread = new Y.Map<unknown>();
    thread.set("id", "thread-1");
    room.getArray<unknown>(THREADS).push([thread]);
    const release = handle.store.getState().acquireArtifactBodyLease(ARTIFACT);
    await settle();
    live().onArtifactRoomState(ROOM, "ready");
    live().onArtifactRoomSnapshot(
      ROOM,
      Y.encodeStateAsUpdate(room),
      encodeDocStateVectorBase64(room),
    );
    await settle();

    return {
      release,
      project: () => {
        const state = handle.store.getState();
        return {
          epic: state.epic,
          artifacts: state.artifacts,
          deletedArtifacts: state.deletedArtifacts,
          tree: state.tree,
          body: state.getArtifactFragment(ARTIFACT)?.toJSON() ?? null,
          availability: state.getArtifactBodyAvailability(ARTIFACT),
        };
      },
      async deliverLedger(): Promise<void> {
        live().onUpdate(
          deltaOf(root, () => writeLedger(root, ["entry-one", "entry-two"])),
        );
        const roomDelta = deltaOf(room, () =>
          writeLedger(room, ["entry-three"]),
        );
        live().onArtifactRoomUpdate(
          ROOM,
          roomDelta,
          encodeDocStateVectorBase64(room),
        );
        await settle();
      },
      /** The host's snapshot of the root again, as a reconnect delivers it: a full projection. */
      async resnapshot(): Promise<void> {
        live().onSnapshot(buildMeta(), Y.encodeStateAsUpdate(root));
        await settle();
      },
      /** An ordinary change to the epic: its title and the artifact's. */
      async rename(title: string): Promise<void> {
        live().onUpdate(
          deltaOf(root, () => {
            root.getMap<unknown>("epic").set("title", title);
            entry.set("title", title);
          }),
        );
        await settle();
      },
    };
  }

  it("is the projection of the room without it", async () => {
    const withLedger = await openRig("epic-command-ledger-compat");
    const control = await openRig("epic-command-ledger-control");
    const before = withLedger.project();
    expect(before.body).toContain("body words");
    expect(before.artifacts.byId[ARTIFACT]).toBeDefined();

    await withLedger.deliverLedger();
    expect(withLedger.project()).toEqual(before);

    // An ordinary change after the ledger lands projects as it does in a room
    // that never had one, so the projection does not depend on the ledger.
    await withLedger.rename("Renamed spec");
    await control.rename("Renamed spec");
    // The incremental path, before any full projection.
    expect(withLedger.project()).toEqual(control.project());
    await withLedger.resnapshot();
    await control.resnapshot();
    const renamed = control.project();
    expect(renamed.artifacts.byId[ARTIFACT]?.title).toBe("Renamed spec");
    expect(renamed.epic.title).toBe("Renamed spec");
    expect(withLedger.project()).toEqual(renamed);

    withLedger.release();
    control.release();
  });
});
