import {
  EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH,
  epicIndexSelectionPositionKey,
  type EpicIndexSelection,
} from "@traycer/protocol/host/epic/index-questions";
import {
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
  type EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";

export interface ArtifactSelectionLevel {
  readonly position: EpicIndexPosition;
  /** Position keys from the root through this level. */
  readonly chain: readonly string[];
  readonly artifactCount: number | null;
  /** Every artifact offset in this level is current and held. */
  readonly complete: boolean;
  /** Folder and artifact rows can both open levels. */
  readonly allRowsCurrent: boolean;
}

export interface ArtifactSelectionLayout {
  readonly levels: ReadonlyMap<string, ArtifactSelectionLevel>;
  /** Current rows only. A stale copy cannot prove a move or disappearance. */
  readonly rows: ReadonlyMap<string, readonly string[]>;
  /** A current opening row or level answer confirms these levels are empty. */
  readonly emptyPositions: ReadonlySet<string>;
  /** The lane has yet to draw levels again after the authority changed. */
  readonly retainMissing: boolean;
}

interface ArtifactPick {
  readonly selected: boolean;
  readonly chain: readonly string[];
}

export interface ArtifactIndexSelectionState {
  readonly epicId: string;
  readonly active: boolean;
  readonly layout: ArtifactSelectionLayout;
  readonly positions: ReadonlyMap<string, ArtifactSelectionLevel>;
  readonly picks: ReadonlyMap<string, ArtifactPick>;
  readonly selection: EpicIndexSelection;
}

export type OnlySelectedArtifact =
  | { readonly artifactId: string }
  | { readonly position: EpicIndexPosition };

export type ArtifactIndexSelectionAction =
  | { readonly type: "enter" }
  | { readonly type: "cancel" }
  | { readonly type: "selectAll" }
  | { readonly type: "deselectAll" }
  | { readonly type: "layout"; readonly layout: ArtifactSelectionLayout }
  | { readonly type: "collapse"; readonly positionKey: string }
  | { readonly type: "collapseAll" }
  | {
      readonly type: "toggle";
      readonly id: string;
      readonly chain: readonly string[];
    };

const EMPTY_SELECTION: EpicIndexSelection = {
  positions: [],
  include: [],
  exclude: [],
};

const EMPTY_LAYOUT: ArtifactSelectionLayout = {
  levels: new Map(),
  rows: new Map(),
  emptyPositions: new Set(),
  retainMissing: false,
};

const utf8 = new TextEncoder();
// A JSON-escaped code unit can occupy six bytes. The actual envelope includes
// the quotes and every other field in the request.
const LARGEST_CURSOR = "\0".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH);

function selectionFits(epicId: string, selection: EpicIndexSelection): boolean {
  const summary = { epicId, selection, cursor: LARGEST_CURSOR };
  const exportOpen = {
    epicId,
    selection: { kind: "selection", selection, includeNested: false },
  };
  return (
    utf8.encode(JSON.stringify(summary)).length <=
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES &&
    utf8.encode(JSON.stringify(exportOpen)).length <=
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES
  );
}

export function createArtifactIndexSelection(
  epicId: string,
): ArtifactIndexSelectionState {
  return {
    epicId,
    active: false,
    layout: EMPTY_LAYOUT,
    positions: new Map(),
    picks: new Map(),
    selection: EMPTY_SELECTION,
  };
}

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((key, index) => key === right[index])
  );
}

function levelKeyOf(chain: readonly string[]): string | undefined {
  return chain.at(-1);
}

export function isArtifactIndexRowSelected(
  state: ArtifactIndexSelectionState,
  id: string,
  positionKey: string,
): boolean {
  return state.picks.get(id)?.selected ?? state.positions.has(positionKey);
}

export function artifactIndexSelectedCount(
  state: ArtifactIndexSelectionState,
): number {
  let total = state.selection.include.length - state.selection.exclude.length;
  for (const level of state.positions.values())
    total += level.artifactCount ?? 0;
  return Math.max(0, total);
}

export function artifactIndexAllSelected(
  state: ArtifactIndexSelectionState,
): boolean {
  return (
    state.layout.levels.size > 0 &&
    state.selection.exclude.length === 0 &&
    [...state.layout.levels.keys()].every((key) => state.positions.has(key))
  );
}

export function artifactIndexOnlySelected(
  state: ArtifactIndexSelectionState,
  selectedCount: number,
): OnlySelectedArtifact | null {
  if (selectedCount !== 1) return null;
  if (state.selection.include.length === 1) {
    return { artifactId: state.selection.include[0] };
  }
  // A position hint names the first artifact offset. With exclusions the
  // surviving row can be elsewhere, so the summary resolves its id.
  if (state.selection.exclude.length > 0) return null;
  for (const level of state.positions.values()) {
    if (level.artifactCount === 1) return { position: level.position };
  }
  return null;
}

function withSelection(
  state: ArtifactIndexSelectionState,
  positions: ArtifactIndexSelectionState["positions"],
  picks: ArtifactIndexSelectionState["picks"],
  checkBudget: boolean,
): ArtifactIndexSelectionState {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const [id, pick] of picks) (pick.selected ? include : exclude).push(id);
  include.sort();
  exclude.sort();
  const sameSelection =
    positions.size === state.positions.size &&
    [...positions.keys()].every((key) => state.positions.has(key)) &&
    sameKeys(include, state.selection.include) &&
    sameKeys(exclude, state.selection.exclude);
  if (sameSelection) return { ...state, positions, picks };
  const selection: EpicIndexSelection = {
    positions: [...positions]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([, level]) => level.position),
    include,
    exclude,
  };
  if (checkBudget && !selectionFits(state.epicId, selection)) return state;
  return { ...state, positions, picks, selection };
}

/**
 * Whether a level the layout no longer lays out may come back, so the
 * selection keeps it: the nearest level laid out above it still has the
 * ancestry the level was selected under, and may yet list it again.
 */
function missingLevelCanReturn(
  layout: ArtifactSelectionLayout,
  chain: readonly string[],
): boolean {
  if (chain.some((key) => layout.emptyPositions.has(key))) return false;
  for (let index = chain.length - 2; index >= 0; index -= 1) {
    const ancestor = layout.levels.get(chain[index]);
    if (ancestor !== undefined)
      return (
        sameKeys(ancestor.chain, chain.slice(0, index + 1)) &&
        (!ancestor.allRowsCurrent || layout.retainMissing)
      );
  }
  return layout.retainMissing;
}

function reconcileLayout(
  state: ArtifactIndexSelectionState,
  layout: ArtifactSelectionLayout,
): ArtifactIndexSelectionState {
  if (state.layout === layout) return state;
  const positions = new Map<string, ArtifactSelectionLevel>();
  for (const [key, previous] of state.positions) {
    const next = layout.levels.get(key);
    if (next !== undefined) {
      positions.set(key, {
        ...next,
        artifactCount: next.artifactCount ?? previous.artifactCount,
      });
    } else if (missingLevelCanReturn(layout, previous.chain)) {
      positions.set(key, previous);
    }
  }

  const picks = new Map<string, ArtifactPick>();
  for (const [id, pick] of state.picks) {
    const seen = layout.rows.get(id);
    const chain = seen ?? pick.chain;
    const key = levelKeyOf(chain);
    if (key === undefined) continue;
    const level = layout.levels.get(key);
    if (level === undefined && !missingLevelCanReturn(layout, chain)) continue;
    if (seen === undefined && level?.complete) continue;
    if (pick.selected === positions.has(key)) continue;
    picks.set(id, { selected: pick.selected, chain });
  }
  return withSelection({ ...state, layout }, positions, picks, false);
}

function togglePick(
  state: ArtifactIndexSelectionState,
  id: string,
  chain: readonly string[],
): ArtifactIndexSelectionState {
  const key = levelKeyOf(chain);
  // A selected level the selection keeps while it is not laid out still
  // takes picks.
  if (
    key === undefined ||
    (!state.layout.levels.has(key) && !state.positions.has(key))
  ) {
    return state;
  }
  const picks = new Map(state.picks);
  const levelSelected = state.positions.has(key);
  const selected = !isArtifactIndexRowSelected(state, id, key);
  if (selected === levelSelected) picks.delete(id);
  else picks.set(id, { selected, chain });
  const next = withSelection(state, state.positions, picks, true);
  return next === state || next.active ? next : { ...next, active: true };
}

/**
 * Without the rows picked one by one that have ended. The other picks, the
 * levels selected whole and the selection mode stay.
 */
export function withoutEndedArtifactPicks(
  state: ArtifactIndexSelectionState,
  ended: ReadonlySet<string>,
): ArtifactIndexSelectionState {
  const picks = new Map(
    [...state.picks].filter(([id, pick]) => !pick.selected || !ended.has(id)),
  );
  return picks.size === state.picks.size
    ? state
    : withSelection(state, state.positions, picks, false);
}

/** Only the levels, and the picks in levels, whose chain `keep` accepts. */
function withChains(
  state: ArtifactIndexSelectionState,
  keep: (chain: readonly string[]) => boolean,
): ArtifactIndexSelectionState {
  const positions = new Map(
    [...state.positions].filter(([, level]) => keep(level.chain)),
  );
  const picks = new Map(
    [...state.picks].filter(([, pick]) => keep(pick.chain)),
  );
  return withSelection(state, positions, picks, false);
}

/**
 * Without the picked `roots` and everything selected under them: deleting a
 * root deletes its whole subtree.
 */
export function withoutDeletedArtifactRoots(
  state: ArtifactIndexSelectionState,
  roots: ReadonlySet<string>,
): ArtifactIndexSelectionState {
  const levels = new Set(
    [...roots].map((artifactId) =>
      epicIndexSelectionPositionKey({ kind: "artifact", artifactId }),
    ),
  );
  return withoutEndedArtifactPicks(
    withChains(state, (chain) => !chain.some((key) => levels.has(key))),
    roots,
  );
}

export function artifactIndexSelectionReducer(
  state: ArtifactIndexSelectionState,
  action: ArtifactIndexSelectionAction,
): ArtifactIndexSelectionState {
  switch (action.type) {
    case "enter":
      return state.active ? state : { ...state, active: true };
    case "cancel":
      return {
        ...createArtifactIndexSelection(state.epicId),
        layout: state.layout,
      };
    case "selectAll":
      return withSelection(state, state.layout.levels, new Map(), true);
    case "deselectAll":
      return withSelection(state, new Map(), new Map(), false);
    case "layout":
      return reconcileLayout(state, action.layout);
    case "collapse":
      return withChains(state, (chain) => !chain.includes(action.positionKey));
    case "collapseAll":
      return withChains(state, (chain) => chain.length === 1);
    case "toggle":
      return togglePick(state, action.id, action.chain);
  }
}
