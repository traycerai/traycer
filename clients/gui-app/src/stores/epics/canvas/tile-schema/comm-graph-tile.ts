// Recompute the id from the epic on load for one graph across hosts.
// The graph can use different relays, so new tiles use a placeholder host.
import { v4 as uuidv4 } from "uuid";
import type { DesktopJsonValue } from "@/lib/windows/types";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEW_CHOICES,
} from "@/lib/comm-graph/office/office-view-vocabulary";
import { TILE_KIND_COMM_GRAPH } from "../tile-kinds";
import type {
  CommGraphTileCamera,
  CommGraphTileRef,
  CommGraphTileViewState,
  OfficeViewChoice,
} from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

export const COMM_GRAPH_TILE_NAME = "Office";

/**
 * Neutral starting viewport; the canvas fits the graph on first layout.
 * Start in Office mode for readability. Graph shows the same data.
 */
export const DEFAULT_COMM_GRAPH_VIEW: CommGraphTileViewState = {
  x: 0,
  y: 0,
  zoom: 1,
  mode: "office",
  // NOT a view id. A tile nobody has chosen a view for follows the Settings
  // default, and writing one here would freeze the default at creation time
  // for every tile ever opened.
  officeView: null,
  officeAutoView: null,
  // Nothing measured, so no Settings-default generation to attribute it to.
  officeAutoGeneration: null,
  officeCameraView: null,
  // A null office camera lets the office canvas fit itself on first layout.
  officeCamera: null,
};

/**
 * Compare the caller's camera to decide whether to auto-fit. Graph uses
 * x, y and zoom directly. Office projects its own camera into those fields,
 * using defaults for null. Toggling modes does not imply framing, and
 * switching to a different layout resets the Office camera.
 */
export function isDefaultCommGraphView(view: CommGraphTileViewState): boolean {
  return (
    view.x === DEFAULT_COMM_GRAPH_VIEW.x &&
    view.y === DEFAULT_COMM_GRAPH_VIEW.y &&
    view.zoom === DEFAULT_COMM_GRAPH_VIEW.zoom
  );
}

export function commGraphTileId(epicId: string): string {
  return `comm-graph:${epicId}`;
}

export function makeCommGraphTileRef(epicId: string): CommGraphTileRef {
  return {
    id: commGraphTileId(epicId),
    instanceId: uuidv4(),
    type: TILE_KIND_COMM_GRAPH,
    name: COMM_GRAPH_TILE_NAME,
    hostId: UNKNOWN_HOST_PLACEHOLDER,
    epicId,
    view: DEFAULT_COMM_GRAPH_VIEW,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * What a PERSISTED tile falls back to when its view is unreadable.
 *
 * The mode deliberately differs from {@link DEFAULT_COMM_GRAPH_VIEW}: a tile
 * saved before the office existed rendered the node graph, so reopening it on
 * the floor would change what a person already had open. Only a tile created
 * NOW starts on the floor.
 */
const PERSISTED_COMM_GRAPH_VIEW: CommGraphTileViewState = {
  ...DEFAULT_COMM_GRAPH_VIEW,
  mode: "graph",
};

/** Unknown modes fall back to Graph so the canvas remains usable. */
function readCommGraphViewMode(value: unknown): CommGraphTileViewState["mode"] {
  return value === "office" ? "office" : "graph";
}

/** Read known view IDs, including retired layouts the picker omits. */
function readOfficeViewId(value: unknown): OfficeViewId | null {
  if (typeof value !== "string") return null;
  return OFFICE_VIEW_IDS.find((id) => id === value) ?? null;
}

function readOfficeViewChoice(value: unknown): OfficeViewChoice | null {
  if (value === "auto") return "floor";
  if (value === "towers" || value === "city") {
    return "building";
  }
  return OFFICE_VIEW_CHOICES.find((id) => id === value) ?? null;
}

/**
 * Keep a legacy Auto generation only with a readable outcome and a finite,
 * nonnegative stamp.
 */
function readOfficeGeneration(
  value: unknown,
  officeAutoView: OfficeViewId | null,
): number | null {
  if (officeAutoView === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

/**
 * Whether a field was a real choice this build cannot honour.
 *
 * An absent field and a persisted `null` are the SAME thing - never chosen -
 * and neither is a degrade: a tile saved before views existed keeps the
 * framing its owner gave it. A value that is present and unreadable is one a
 * newer build wrote, and the camera saved beside it frames a view this one
 * cannot draw.
 */
function degradesFrom(persisted: unknown, read: string | null): boolean {
  return persisted !== undefined && persisted !== null && read === null;
}

/**
 * The office's own camera as persisted, or `null` for anything unusable.
 *
 * Stricter than the three loose fields beside it, which fall back per number:
 * this one is all-or-nothing, because a HALF-read office camera is worse than
 * none. `null` means "nobody framed the office" and auto-fits; a camera with
 * one salvaged coordinate frames somewhere nobody asked for and counts as
 * user-framed while doing it. A zoom of zero or less is refused for the same
 * reason the shared zoom is: it renders a canvas nothing can recover from.
 */
function readOfficeCamera(value: unknown): CommGraphTileCamera | null {
  if (!isRecord(value)) return null;
  const { x, y, zoom } = value;
  if (typeof x !== "number" || !Number.isFinite(x)) return null;
  if (typeof y !== "number" || !Number.isFinite(y)) return null;
  if (typeof zoom !== "number" || !Number.isFinite(zoom)) return null;
  if (zoom <= 0) return null;
  return { x, y, zoom };
}

/** Whether a camera is the one every renderer reads as "fit yourself". */
export function isNeutralCamera(camera: CommGraphTileCamera): boolean {
  return (
    camera.x === DEFAULT_COMM_GRAPH_VIEW.x &&
    camera.y === DEFAULT_COMM_GRAPH_VIEW.y &&
    camera.zoom === DEFAULT_COMM_GRAPH_VIEW.zoom
  );
}

function isRetiredOfficeView(value: unknown): boolean {
  return value === "auto" || value === "towers" || value === "city";
}

export function parseCommGraphTileViewState(
  value: unknown,
): CommGraphTileViewState {
  if (!isRecord(value)) return PERSISTED_COMM_GRAPH_VIEW;
  const zoom = readFiniteNumber(value.zoom, PERSISTED_COMM_GRAPH_VIEW.zoom);
  const officeView = readOfficeViewChoice(value.officeView);
  // Preserve legacy Auto metadata only for readable records. It no longer
  // selects a layout or governs whether the office renders.
  const officeViewDegraded = degradesFrom(value.officeView, officeView);
  const officeAutoView = officeViewDegraded
    ? null
    : readOfficeViewId(value.officeAutoView);
  const officeAutoGeneration = readOfficeGeneration(
    value.officeAutoGeneration,
    officeAutoView,
  );
  const officeCameraView = readOfficeViewId(value.officeCameraView);
  // A retired layout's camera cannot frame its replacement.
  const stale =
    isRetiredOfficeView(value.officeView) ||
    isRetiredOfficeView(value.officeCameraView) ||
    degradesFrom(value.officeView, officeView) ||
    degradesFrom(value.officeCameraView, officeCameraView);
  const mode = readCommGraphViewMode(value.mode);
  const camera: CommGraphTileCamera = {
    // Stale Office views leave Graph coordinates intact unless migrating.
    x: readFiniteNumber(value.x, PERSISTED_COMM_GRAPH_VIEW.x),
    y: readFiniteNumber(value.y, PERSISTED_COMM_GRAPH_VIEW.y),
    // A persisted zoom of 0 (or negative) would render an invisible canvas the
    // user cannot recover from, so it degrades to the default rather than
    // failing the whole tile.
    zoom: zoom <= 0 ? DEFAULT_COMM_GRAPH_VIEW.zoom : zoom,
  };
  // An absent officeCamera marks older records. Explicit null preserves
  // a reset and must never resurrect a camera. In Office mode the old
  // non-neutral coordinates are Floor pixels. Reset Graph even if Office
  // is stale, since reading those pixels as Graph units can pan off-screen.
  const migrates =
    value.officeCamera === undefined &&
    mode === "office" &&
    !isNeutralCamera(camera);
  const officeCamera = migrates ? camera : readOfficeCamera(value.officeCamera);
  // Stamp migrated cameras as Floor so other views can discard the framing.
  const framedView: OfficeViewId | null = migrates ? "floor" : officeCameraView;
  return {
    x: migrates ? DEFAULT_COMM_GRAPH_VIEW.x : camera.x,
    y: migrates ? DEFAULT_COMM_GRAPH_VIEW.y : camera.y,
    zoom: migrates ? DEFAULT_COMM_GRAPH_VIEW.zoom : camera.zoom,
    mode,
    officeView,
    officeAutoView,
    officeAutoGeneration,
    // A retired or unknown layout invalidates the camera and its view ID.
    officeCameraView: stale ? null : framedView,
    officeCamera: stale ? null : officeCamera,
  };
}

function parseCommGraphTileRef(value: unknown): CommGraphTileRef | null {
  if (!isRecord(value)) return null;
  if (value.type !== TILE_KIND_COMM_GRAPH) return null;
  if (typeof value.epicId !== "string" || value.epicId.length === 0) {
    return null;
  }
  return {
    id: commGraphTileId(value.epicId),
    instanceId: readTileInstanceId(value.instanceId),
    type: TILE_KIND_COMM_GRAPH,
    // Replace saved labels with the current tile name on load.
    name: COMM_GRAPH_TILE_NAME,
    hostId:
      typeof value.hostId === "string" && value.hostId.length > 0
        ? value.hostId
        : UNKNOWN_HOST_PLACEHOLDER,
    epicId: value.epicId,
    view: parseCommGraphTileViewState(value.view),
  };
}

function serializeCommGraphTileRef(ref: CommGraphTileRef): DesktopJsonValue {
  return {
    id: ref.id,
    instanceId: ref.instanceId,
    type: ref.type,
    name: ref.name,
    hostId: ref.hostId,
    epicId: ref.epicId,
    view: {
      x: ref.view.x,
      y: ref.view.y,
      zoom: ref.view.zoom,
      mode: ref.view.mode,
      officeView: ref.view.officeView,
      officeAutoView: ref.view.officeAutoView,
      officeAutoGeneration: ref.view.officeAutoGeneration,
      officeCameraView: ref.view.officeCameraView,
      // Written field by field rather than handed over whole: the stored
      // shape is the wire format, and a spread would carry anything a future
      // `CommGraphTileCamera` gained into persistence unreviewed.
      officeCamera:
        ref.view.officeCamera === null
          ? null
          : {
              x: ref.view.officeCamera.x,
              y: ref.view.officeCamera.y,
              zoom: ref.view.officeCamera.zoom,
            },
    },
  };
}

export const commGraphTileSchema: TileSchema<CommGraphTileRef> = {
  parse: parseCommGraphTileRef,
  serialize: serializeCommGraphTileRef,
  isRecordBacked: false,
};
