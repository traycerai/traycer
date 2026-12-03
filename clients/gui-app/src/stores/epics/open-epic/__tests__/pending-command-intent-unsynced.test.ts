/**
 * A command intent the app still holds is unconfirmed work.
 *
 * The registry that answers "does this window hold unsynced words" is the one
 * the quit gate, the window close and the update door all ask. A window whose
 * only unconfirmed work is a queued rename, delete, move, status change or
 * Epic title has no document divergence (`isDirty` is false), so a registry
 * that reads dirtiness alone says "nothing to lose" while the intent lives
 * only in this renderer.
 *
 * A terminal refusal the person has already been shown has no write left to
 * lose, so it must not make the app ask.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-pending-intent";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function writeGateOpenSnapshotMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Epic test",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

type WriteAnswer = Promise<{ readonly hostId: string }>;

/**
 * A mounted, write-ready session with one ticket in its document and no
 * document divergence, whose host answers every write with `answer`.
 */
function openCleanSession(answer: () => WriteAnswer): {
  readonly handle: OpenedStoreForTest;
  readonly artifactId: string;
  readonly otherParentId: string;
} {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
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
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: answer,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onConnectionStatus("open", null, false, null);
  captured.value.onSnapshot(
    writeGateOpenSnapshotMeta(),
    Y.encodeStateAsUpdate(new Y.Doc()),
  );
  const artifactId = createArtifactInDocForTests(handle.doc, "ticket", null);
  const otherParentId = createArtifactInDocForTests(handle.doc, "spec", null);
  // Seeding the document made it dirty; every case here is about the absence
  // of document divergence, so the session starts clean.
  handle.store.setState({ isDirty: false, unsyncedQueueSize: 0 });
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  return { handle, artifactId, otherParentId };
}

function intentsFor(
  artifactId: string,
  otherParentId: string,
): ReadonlyArray<EpicWriteCommandIntent> {
  return [
    { kind: "rename-artifact", artifactId, title: "Renamed" },
    { kind: "delete-artifact", artifactId },
    { kind: "reparent-artifact", artifactId, parentId: otherParentId },
    {
      kind: "update-artifact-status",
      artifactId,
      artifactType: "ticket",
      status: 2,
    },
    { kind: "update-epic-title", title: "Renamed epic", updatedAt: 1 },
  ];
}

const INTENT_KINDS: ReadonlyArray<EpicWriteCommandIntent["kind"]> = [
  "rename-artifact",
  "delete-artifact",
  "reparent-artifact",
  "update-artifact-status",
  "update-epic-title",
];

async function enqueue(
  handle: OpenedStoreForTest,
  intent: EpicWriteCommandIntent,
): Promise<void> {
  const commandId = await handle.store.getState().enqueueWriteCommand(intent);
  // A refused enqueue must not masquerade as the case passing or failing.
  expect(commandId).not.toBeNull();
  await handle.flush();
}

describe("a command intent the app still holds", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it.each(INTENT_KINDS)(
    "a window whose only unconfirmed work is a pending %s is listed as unsynced",
    async (kind) => {
      const { handle, artifactId, otherParentId } = openCleanSession(
        () => new Promise<{ readonly hostId: string }>(() => {}),
      );
      const intent = intentsFor(artifactId, otherParentId).find(
        (one) => one.kind === kind,
      );
      if (intent === undefined) throw new Error(`no intent for ${kind}`);
      await enqueue(handle, intent);

      expect(handle.store.getState().isDirty).toBe(false);
      expect(handle.store.getState().writeCommands).toHaveLength(1);
      const registry = __getOpenEpicRegistryForTests();
      expect(registry.getUnsyncedEdits().map((row) => row.epicId)).toEqual([
        EPIC_ID,
      ]);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    },
  );

  // GUARD (passes today): a refusal the person has been shown is not owed
  // anything, so a window holding only that must not make the app ask.
  it("a window whose only record is a terminal refusal is not listed as unsynced", async () => {
    const { handle, artifactId } = openCleanSession(() =>
      Promise.reject(new Error("the host refused this command")),
    );
    await enqueue(handle, {
      kind: "rename-artifact",
      artifactId,
      title: "Renamed",
    });
    await expect
      .poll(() =>
        handle.store
          .getState()
          .writeCommands.map((record) => record.resolution?.kind),
      )
      .toEqual(["rejected"]);

    const registry = __getOpenEpicRegistryForTests();
    expect(registry.getUnsyncedEdits()).toEqual([]);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
  });

  // GUARD (passes today): with no intent and no divergence the registry is
  // empty, so the new rows above are witnessed by the intent and nothing else.
  it("a clean window with no intent is not listed as unsynced", () => {
    openCleanSession(() => new Promise<{ readonly hostId: string }>(() => {}));
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).toEqual([]);
  });
});
