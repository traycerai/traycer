/**
 * A second artifact drop while the first one's move is still unanswered is
 * refused before it expands the new parent.
 *
 * A live `createOpenEpicStore` (not the routing suite's store stub) drives the
 * real write-command queue, which is what knows the field is busy.
 */
import { shownWritePress } from "@/hooks/__tests__/shown-write-press";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { QueryClient } from "@tanstack/react-query";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import {
  openStoreForTest,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-1",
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

function newSession(
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): OpenedStoreForTest {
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
    epicId: "epic-1",
    userId: null,
    // The factories go to the COMPOSITION now, not the store:
    // `createOpenEpicStore` stopped constructing a runtime, so a
    // suite that used to hand it a `streamClientFactory` has nothing
    // to hand it. `handle.doc` still resolves because this harness
    // builds the runtime in THIS thread.
    factories: {
      streamClientFactory: factory,
      laneSelection: null,
    },
    writeCommand,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  const seed = Y.encodeStateAsUpdate(new Y.Doc());
  captured.value.onSnapshot(makeMeta(), seed);
  return handle;
}

const queryClient = new QueryClient();

describe("commitSidebarReparentDrop while the artifact's reparent is busy", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("refuses a stale artifact drop while its reparent is busy, before expanding the new parent", async () => {
    const handle = newSession(
      () => new Promise<{ readonly hostId: string }>(() => undefined),
    );
    const sourceId = createArtifactInDocForTests(handle.doc, "ticket", null);
    const firstParentId = createArtifactInDocForTests(handle.doc, "spec", null);
    const laterParentId = createArtifactInDocForTests(handle.doc, "spec", null);
    __getOpenEpicRegistryForTests().acquireMounted("epic-1", () => handle);

    const firstSubmission = handle.store.getState().submitWriteCommand({
      kind: "reparent-artifact",
      artifactId: sourceId,
      parentId: firstParentId,
    });
    if (firstSubmission === "busy")
      throw new Error("the first reparent unexpectedly found a busy field");
    const firstCommandId = await firstSubmission;
    expect(firstCommandId).not.toBeNull();
    expect(
      handle.store.getState().occupiedWriteFields[
        writeFieldKey("reparent", sourceId)
      ],
    ).toBe(true);
    expect(handle.store.getState().tree.nodeById[sourceId]?.parentId).toBe(
      firstParentId,
    );

    const expand = vi.spyOn(useEpicSidebarExpansionStore.getState(), "expand");
    expand.mockClear();
    await expect(
      commitSidebarReparentDrop({
        press: shownWritePress(),
        epicId: "epic-1",
        sourceNodeId: sourceId,
        newParentId: laterParentId,
        panelId: "artifacts",
        viewTabId: "tab-1",
        queryClient,
        hostBinding: null,
      }),
    ).resolves.toBeUndefined();

    expect(expand).not.toHaveBeenCalled();
    expect(handle.store.getState().tree.nodeById[sourceId]?.parentId).toBe(
      firstParentId,
    );
    expect(
      handle.store
        .getState()
        .writeCommands.filter(
          (command) =>
            command.intent.kind === "reparent-artifact" &&
            command.intent.artifactId === sourceId,
        ),
    ).toHaveLength(1);
  });
});
