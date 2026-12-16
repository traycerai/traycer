import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { MockMethodHandler } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostRpcRegistry } from "@/lib/host";
import { DEFAULT_RAIL, railStackId } from "@/lib/layout/rail";
import { applyRail } from "@/lib/layout/rail-view";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import { fixtureTreeSlice } from "./chat-tree-fixture-session";

/**
 * The host side of a new task's first moments on the Start Page fixture
 * (`?ack=held`), released by the spec one step at a time:
 *
 * - `acknowledge()` answers the held `epic.create`. The host registers the
 *   task's session with no snapshot yet just before it answers, as a host that
 *   opened the task would;
 * - `grantOwnership()` answers the desktop ownership claim the placed tab
 *   sends to the main process. Until then the app's session controller
 *   acquires nothing, and once it is granted it adopts the warm handle;
 * - `deliverSnapshot()` delivers the first snapshot: the bot the create named,
 *   and no artifacts, or with `&artifact=1` one spec, `SNAPSHOT_ARTIFACT_ID`.
 *
 * Nothing else about the task is answered, so until the grant the tab has no
 * session handle.
 */
export interface NewTaskRealScreenApi {
  /** The ids the held `epic.create` named, once it reached the host. */
  readonly created: () => { epicId: string; chatId: string } | null;
  readonly acknowledge: () => void;
  /** Whether the held `epic.create` has been answered. */
  readonly answered: () => boolean;
  readonly grantOwnership: () => void;
  readonly deliverSnapshot: () => void;
  /**
   * Resolves once the task surface's code is here, as it is on a Start Page
   * that has been open a moment. A Send before then keeps the draft until it
   * is (`TopLevelTabHost`).
   */
  readonly taskSurfaceLoaded: () => Promise<void>;
}

declare global {
  interface Window {
    __newTaskRealScreen?: NewTaskRealScreenApi;
  }
}

/**
 * `?stack=terminals`: Terminals joins Bots and Artifacts in their one stack,
 * a rail the person arranged, not the shipped one (Terminals alone).
 */
export function stackTerminalsUnderBots(): void {
  const stack = railStackId(["railBots", "railArtifacts", "railTerminals"]);
  applyRail(
    DEFAULT_RAIL.map((entry) =>
      entry.kind === "stack" &&
      entry.id === railStackId(["railBots", "railArtifacts"])
        ? { ...entry, id: stack }
        : entry,
    ),
  );
  useLayoutStore
    .getState()
    .setRegionValues("railTerminals", { shown: "shown" });
}

/** The one artifact a first snapshot holds under `&artifact=1`. */
export const SNAPSHOT_ARTIFACT_ID = "new-task-artifact";

export function installNewTaskRealScreen(input: {
  readonly hostId: string;
  readonly userId: string;
  readonly snapshotArtifact: boolean;
}): {
  readonly createHandler: MockMethodHandler<HostRpcRegistry, "epic.create">;
} {
  const acknowledged = Promise.withResolvers<void>();
  const granted = Promise.withResolvers<void>();
  let answered = false;
  // On desktop the controller acquires a tab's session only once the main
  // process grants the window its claim; the spec holds that grant.
  setDesktopEpicOwnershipBridge(
    createDesktopWindowsBridgeForTests(
      {
        claims: [],
        releases: [],
        focusRequests: [],
        perWindowUpdates: [] as DesktopPerWindowStatePatch[],
      },
      () => granted.promise.then(() => ({ ok: true as const })),
    ),
  );
  let created: { epicId: string; chatId: string } | null = null;
  let session: {
    readonly handle: OpenEpicStoreHandle;
    readonly callbacks: EpicStreamCallbacks;
  } | null = null;

  const openSession = (epicId: string): void => {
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
    const handle = openStoreForTestAtHost(
      {
        epicId,
        userId: input.userId,
        factories: { streamClientFactory: factory, laneSelection: null },
        writeCommand: null,
      },
      input.hostId,
    );
    if (captured.value === null) throw new Error("stream factory not invoked");
    handleHostIds.set(handle, input.hostId);
    getOpenEpicRegistry().acquire(epicId, () => handle);
    session = { handle, callbacks: captured.value };
  };

  const requireCreated = (): { epicId: string; chatId: string } => {
    if (created === null) throw new Error("no epic.create reached the host");
    return created;
  };

  window.__newTaskRealScreen = {
    created: () => created,
    acknowledge: () => {
      acknowledged.resolve();
    },
    answered: () => answered,
    grantOwnership: () => {
      granted.resolve();
    },
    taskSurfaceLoaded: preloadEpicSurface,
    deliverSnapshot: () => {
      const { epicId, chatId } = requireCreated();
      if (session === null) throw new Error("the session is not open");
      const now = Date.now();
      session.callbacks.onSnapshot(
        snapshotMeta(epicId, input.userId),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
      const artifacts: ReadonlyArray<ArtifactProjection> =
        input.snapshotArtifact
          ? [
              {
                id: SNAPSHOT_ARTIFACT_ID,
                kind: "spec",
                title: "Project plan",
                layout: "file",
                folderName: SNAPSHOT_ARTIFACT_ID,
                parentId: null,
                artifactRoomId: `${SNAPSHOT_ARTIFACT_ID}-room`,
                createdAt: now,
                updatedAt: now,
                status: null,
                createdManually: false,
              },
            ]
          : [];
      session.handle.store.setState({
        tree: fixtureTreeSlice([
          {
            id: chatId,
            parentId: null,
            title: "Inspect project",
            type: "chat",
            createdAt: now,
            updatedAt: now,
          },
          ...artifacts.map((artifact) => ({
            id: artifact.id,
            parentId: null,
            title: artifact.title,
            type: artifact.kind,
            createdAt: now,
            updatedAt: now,
          })),
        ]),
        artifacts: {
          allIds: artifacts.map((artifact) => artifact.id),
          byId: Object.fromEntries(
            artifacts.map((artifact) => [artifact.id, artifact]),
          ),
        },
        chats: {
          allIds: [chatId],
          byId: {
            [chatId]: {
              id: chatId,
              title: "Inspect project",
              parentId: null,
              createdAt: now,
              updatedAt: now,
              userId: input.userId,
              ownedByViewer: true,
              hostId: input.hostId,
              isTitleEditedByUser: false,
              // A task's first chat is its bot, as the host that made it says.
              chatKind: "bot",
              docResident: false,
              pendingMove: false,
              archivedAt: null,
              settings: null,
            },
          },
        },
      });
    },
  };

  return {
    createHandler: async (request) => {
      if (request.chat === null || request.chat === undefined) {
        throw new Error("the Start Page create named no chat");
      }
      created = { epicId: request.epic.id, chatId: request.chat.chatId };
      await acknowledged.promise;
      openSession(request.epic.id);
      answered = true;
      return { roomInfo: null, task: null, initialTurnStarted: false };
    },
  };
}

function snapshotMeta(epicId: string, userId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Untitled task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: userId,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  };
}
