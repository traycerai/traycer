// A comment attached from a canvas or an HTML page, the task it is on, and a
// stand-in for the artifact's own surface: the real task session, canvas store
// and comment registry.
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
import { attachedElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  registerCommentEditor,
  type AttachedCommentPlace,
} from "@/lib/comments/comment-editor-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

const BROWSER_SOURCE = {
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.com",
  pageUrl: "https://example.com/",
  pageTitle: "Example Domain",
};

export const CANVAS_ARTIFACT_ID = "artifact-checkout";
export const HTML_ARTIFACT_ID = "artifact-report";

export const PAY_BUTTON = attachedElement({
  selector: "#pay",
  tagName: "button",
  elementId: "pay",
  textPreview: "Pay now",
  tid: "tid-pay",
});

function commentRecord(input: {
  readonly annotationId: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly boardPath: string;
}): CanvasAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId: input.annotationId,
    source: {
      kind: "canvas",
      artifactId: input.artifactId,
      artifactTitle: input.artifactTitle,
      boardPath: input.boardPath,
      canvasPage: null,
    },
    capturedAt: 1,
    comment: "Make this bigger",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [PAY_BUTTON],
    imageFileName: null,
    imageHash: null,
    droppedElementCount: 0,
  };
}

export const CANVAS_COMMENT = commentRecord({
  annotationId: "comment-on-canvas",
  artifactId: CANVAS_ARTIFACT_ID,
  artifactTitle: "Checkout",
  boardPath: "boards/payment.html",
});

export const HTML_COMMENT = commentRecord({
  annotationId: "comment-on-page",
  artifactId: HTML_ARTIFACT_ID,
  artifactTitle: "Report",
  boardPath: "index.html",
});

/** A comment from the built-in browser, which has no artifact to open. */
export const PAGE_NOTE: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "comment-in-browser",
  ...BROWSER_SOURCE,
  source: { kind: "browser", ...BROWSER_SOURCE },
  capturedAt: 1,
  comment: "Check the header",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "browser.png",
  imageHash: "hash-browser",
  droppedElementCount: 0,
};

/** The chip's button: it is named for the artifact it opens. */
export const CANVAS_CHIP_NAME = /^Open in Checkout:/;
export const HTML_CHIP_NAME = /^Open in Report:/;

function artifact(
  id: string,
  kind: "canvas" | "html",
  title: string,
): ArtifactProjection {
  return {
    id,
    kind,
    title,
    folderName: "",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
  };
}

const ARTIFACTS = [
  artifact(CANVAS_ARTIFACT_ID, "canvas", "Checkout"),
  artifact(HTML_ARTIFACT_ID, "html", "Report"),
];

/**
 * What the task's open session holds of its records: all of them, all but the
 * deleted canvas, or none yet.
 */
export function showTaskRecords(
  epicId: string,
  records: "loaded" | "canvas-deleted" | "loading",
): void {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) throw new Error("the task has no session");
  const listed = ARTIFACTS.filter((entry) => {
    if (records === "loading") return false;
    return records === "loaded" || entry.id !== CANVAS_ARTIFACT_ID;
  });
  handle.store.setState({
    snapshotLoaded: records !== "loading",
    artifactRecordMode:
      records === "loading"
        ? null
        : {
            pair: "state1",
            authorityEpoch: "epoch-1",
            replicaGeneration: 1,
            cycle: 1,
          },
    artifacts: {
      byId: Object.fromEntries(listed.map((entry) => [entry.id, entry])),
      allIds: listed.map((entry) => entry.id),
    },
  });
}

/**
 * The task open on its chat, with its records loaded. The caller resets the
 * canvas store and disposes the session.
 */
export function openTaskWithChat(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly userId: string;
}) {
  const canvas = useEpicCanvasStore.getState();
  const viewTabId = canvas.openEpicTab(input.epicId, "Task");
  canvas.openTileInTab(viewTabId, {
    id: input.chatId,
    instanceId: "instance-chat",
    type: "chat",
    name: "Chat",
    hostId: "test-host",
  });
  const handle = openStoreForTest({
    epicId: input.epicId,
    userId: input.userId,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  getOpenEpicRegistry().acquireMounted(input.epicId, () => handle);
  showTaskRecords(input.epicId, "loaded");
  return { viewTabId, handle };
}

/** The tabs of each pane of the task's view. */
export function paneTabs(viewTabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return paneLayout(canvas).map((pane) => pane.tabs);
}

/** The tiles of the task's view that show what `id` names. */
export function tilesOf(viewTabId: string, id: string): EpicCanvasTileRef[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile !== undefined && tile.id === id ? [tile] : [],
  );
}

export function onlyTileOf(viewTabId: string, id: string): EpicCanvasTileRef {
  const tiles = tilesOf(viewTabId, id);
  const tile = tiles.at(0);
  if (tile === undefined || tiles.length !== 1) {
    throw new Error(`expected one tile, found ${String(tiles.length)}`);
  }
  return tile;
}

export interface ArtifactSurface {
  /** Each place the surface was asked to show, in order. */
  readonly places: AttachedCommentPlace[];
  readonly dispose: () => void;
}

/** The artifact's surface, on screen in `tileInstanceId`. */
export function showArtifactSurface(tile: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly tileInstanceId: string;
}): ArtifactSurface {
  const places: AttachedCommentPlace[] = [];
  const dispose = registerCommentEditor({
    ...tile,
    isActive: true,
    isOnScreen: true,
    reveal: () => false,
    revealAttached: (place) => {
      places.push(place);
      return "shown";
    },
  });
  return { places, dispose };
}
