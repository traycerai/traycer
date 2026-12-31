/**
 * Selector / hook layer over `useEpicCanvasStore`. Per-id selector
 * factories are documented in `selector_usage_readme.md`: construct once
 * per id with `useMemo(() => makeSelectX(id), [id])`, then pass that
 * selector to `useEpicCanvasStore`. Re-exported from `store.ts` so existing
 * import sites keep working.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { EpicNodeRecord } from "@/lib/artifacts/node-display";
import {
  type EpicCanvasTileRef,
  type EpicCanvasState,
  type EpicViewTab,
  type TileLayoutNode,
  type TilePane,
} from "./types";
import { isTileRefRecordBacked } from "./tile-schema";
import { browserSessionTileId } from "./tile-schema/browser-tile";
import { collectPanes, findPaneById } from "./tile-tree";
import { EMPTY_CANVAS } from "./canvas-state";
import {
  findPaneTabByContentId,
  findPaneTabForRef,
  type TileIdentity,
} from "./actions";
import { EMPTY_RECORDS } from "./canvas-desktop-projection";
import {
  resolveTabIdForEpic,
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "./store";

export function useOpenEpicTabs(): ReadonlyArray<EpicViewTab> {
  return useEpicCanvasStore(
    useShallow((state) =>
      state.openTabOrder.flatMap((tabId) => {
        const tab = state.tabsById[tabId];
        return tab === undefined ? [] : [tab];
      }),
    ),
  );
}

export function useActiveTabId(): string | null {
  return useEpicCanvasStore((state) => state.activeTabId);
}

export function useActiveEpicId(): string | null {
  return useEpicCanvasStore((state) => {
    if (state.activeTabId === null) return null;
    return state.tabsById[state.activeTabId]?.epicId ?? null;
  });
}

/**
 * Distinct epic ids that currently have at least one open tab, in tab order.
 * Imperative read (not a hook) shared by app-level reconcilers that walk the
 * open set on store/registry events - keeps the openTabOrder→epicId derivation
 * in one place instead of each provider re-deriving it.
 */
export function collectOpenEpicIds(): ReadonlyArray<string> {
  const state = useEpicCanvasStore.getState();
  const seen = new Set<string>();
  return state.openTabOrder
    .map((tabId) => state.tabsById[tabId])
    .flatMap((tab) => {
      if (tab === undefined || seen.has(tab.epicId)) return [];
      seen.add(tab.epicId);
      return [tab.epicId];
    });
}

/**
 * Best-available display name for an epic from its open tabs, preferring the
 * active/MRU tab via `resolveTabIdForEpic` so it matches what the strip
 * highlights (a naive first-in-order walk could surface a stale name when the
 * epic has several tabs). Imperative read shared by app-level reconcilers.
 * Returns `null` when the epic has no open tab with a non-empty name.
 */
export function epicTabName(epicId: string): string | null {
  const state = useEpicCanvasStore.getState();
  const tabId = resolveTabIdForEpic(state, epicId);
  if (tabId === null) return null;
  const name = state.tabsById[tabId]?.name ?? "";
  return name.length > 0 ? name : null;
}

export function makeSelectEpicTab(tabId: string | undefined) {
  return (state: EpicCanvasStore): EpicViewTab | null => {
    if (tabId === undefined) return null;
    return state.tabsById[tabId] ?? null;
  };
}

export function useEpicTab(tabId: string | undefined): EpicViewTab | null {
  const selector = useMemo(() => makeSelectEpicTab(tabId), [tabId]);
  return useEpicCanvasStore(selector);
}

export function makeSelectEpicArtifactRecords(epicId: string | undefined) {
  return (state: EpicCanvasStore): ReadonlyArray<EpicNodeRecord> => {
    if (epicId === undefined) return EMPTY_RECORDS;
    return state.artifactTreeByEpicId[epicId] ?? EMPTY_RECORDS;
  };
}

export function useEpicArtifactRecords(
  epicId: string | undefined,
): ReadonlyArray<EpicNodeRecord> {
  const selector = useMemo(
    () => makeSelectEpicArtifactRecords(epicId),
    [epicId],
  );
  return useEpicCanvasStore(selector);
}

/**
 * Whether `ref`'s backing artifact record is still live: not a record-backed
 * kind at all (terminal, workspace-file, git-diff - nothing to go stale),
 * still within the optimistic-create window (`pendingCreateArtifactIds`,
 * before a just-created record has projected), or `hasLiveRecord` finds it.
 *
 * Share the pending-create exemption across open-tile cleanup and preview
 * reopen. Inject `hasLiveRecord` because cleanup has live React data while
 * reopen looks up the session by epic ID. A missing local row cannot
 * establish that a chat bound to a different host was deleted.
 *
 * `isCloudKnown` is the same shape, added for the SAME-host counterpart of
 * the cross-host exemption above: a chat can be
 * bound to THIS device's active host and still have no local record - a
 * leased identity that never adopted its rows - which is a different chat
 * than one this host's registry has genuinely tombstoned. `epic.listCloudChats`
 * already excludes locally-tombstoned rows (the host-side filter is the
 * source of truth for "deleted"; this predicate does not re-derive it), so
 * "still cloud-known" is sufficient here without a separate local-tombstone
 * check.
 */
export interface TileRefLivenessCheck {
  readonly hasLiveRecord: (id: string) => boolean;
  readonly isCloudKnown: (id: string) => boolean;
  /** Whether a chat with no record is gone, as far as the caller's act needs (`chatGoneFact`). */
  readonly isChatGone: (id: string) => boolean;
}

/**
 * Whether this ref's record is HOST-AUTHORITATIVE - owned by one host's own
 * registry rather than by the shared epic document.
 *
 * The two populations answer "my projection does not have this row"
 * differently, and that is the whole distinction the cross-host exemption
 * turns on. A doc-shared record (an artifact) is replicated to every
 * participant, so its absence is evidence of deletion wherever it is observed.
 * A host-authoritative record is only ever complete on its OWN host, so its
 * absence from another device's projection is evidence of nothing at all.
 *
 * Exported so both liveness gates read the same predicate rather than each
 * spelling the ref-type list out - the comment on each says they must move
 * together, and this is what makes that structural instead of aspirational.
 */
export function isHostAuthoritativeRef(ref: EpicCanvasTileRef): boolean {
  return ref.type === "chat";
}

export function isTileRefRecordLive(
  ref: EpicCanvasTileRef,
  pendingCreateArtifactIds: ReadonlySet<string>,
  liveness: TileRefLivenessCheck,
  projectionHostId: string | null,
): boolean {
  const { hasLiveRecord, isCloudKnown } = liveness;
  if (!isTileRefRecordBacked(ref)) return true;
  // With no projection host yet, a disabled record query cannot classify a
  // ref as same-host or cross-host and therefore cannot prove it disappeared.
  if (isHostAuthoritativeRef(ref) && projectionHostId === null) return true;
  // A remote chat can lack a local record. Match tab-group-view.tsx so
  // the renderer can mount it even when the local projection omits it.
  if (
    isHostAuthoritativeRef(ref) &&
    projectionHostId !== null &&
    ref.hostId !== projectionHostId
  ) {
    return true;
  }
  if (pendingCreateArtifactIds.has(ref.id)) return true;
  if (hasLiveRecord(ref.id)) return true;
  if (ref.type !== "chat") return false;
  if (isCloudKnown(ref.id)) return true;
  return !liveness.isChatGone(ref.id);
}

export function makeSelectEpicCanvas(tabId: string | undefined) {
  return (state: EpicCanvasStore): EpicCanvasState => {
    if (tabId === undefined) return EMPTY_CANVAS;
    return state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
  };
}

export function useEpicCanvas(tabId: string | undefined): EpicCanvasState {
  const selector = useMemo(() => makeSelectEpicCanvas(tabId), [tabId]);
  return useEpicCanvasStore(selector);
}

export function makeSelectActiveEpicArtifactId(tabId: string | undefined) {
  const selectRef = makeSelectActiveEpicArtifactRef(tabId);
  return (state: EpicCanvasStore): string | null =>
    selectRef(state)?.id ?? null;
}

export function useActiveEpicArtifactId(
  tabId: string | undefined,
): string | null {
  const selector = useMemo(
    () => makeSelectActiveEpicArtifactId(tabId),
    [tabId],
  );
  return useEpicCanvasStore(selector);
}

/**
 * Share the active-pane lookup across record-backed and renderer-only tiles.
 */
function activeTileRef(
  state: EpicCanvasStore,
  tabId: string | undefined,
): EpicCanvasTileRef | null {
  if (tabId === undefined) return null;
  const canvas = state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
  if (canvas.activePaneId === null) return null;
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  if (pane === null || pane.activeTabId === null) return null;
  return canvas.tilesByInstanceId[pane.activeTabId] ?? null;
}

/**
 * The active tile as the pane holds it, with NO record-backed filtering - for
 * a reader that needs to know what the user is looking at whatever its kind
 * (a terminal, browser, diff or PR tile included). Navigation and persistence
 * must keep using {@link makeSelectActiveEpicArtifactRef}.
 */
export function makeSelectActiveTileRef(tabId: string | undefined) {
  return (state: EpicCanvasStore): EpicCanvasTileRef | null =>
    activeTileRef(state, tabId);
}

export function useActiveTileRef(
  tabId: string | undefined,
): EpicCanvasTileRef | null {
  const selector = useMemo(() => makeSelectActiveTileRef(tabId), [tabId]);
  return useEpicCanvasStore(selector);
}

/**
 * Same active-tile resolution and filtering as
 * {@link makeSelectActiveEpicArtifactId}, but returns the ref itself rather
 * than just its id - callers that need to discriminate the active tile's
 * kind (e.g. "chat" vs an artifact for support-context capture) would
 * otherwise have to re-walk the pane tree.
 */
export function makeSelectActiveEpicArtifactRef(tabId: string | undefined) {
  return (state: EpicCanvasStore): EpicCanvasTileRef | null => {
    const active = activeTileRef(state, tabId);
    if (active === null) return null;
    // Only record-backed tiles are resolvable artifacts. Renderer-only tiles -
    // workspace file, git-diff, comm-graph, and the PR detail/diff pair -
    // carry synthetic ids that cannot be restored from artifact records, so
    // they must never become the persisted `lastFocusedArtifactId` (route
    // sync writes whatever this returns). `isTileRefRecordBacked` covers
    // every one of them and any future kind.
    if (!isTileRefRecordBacked(active)) return null;
    return active;
  };
}

export function useActiveEpicArtifactRef(
  tabId: string | undefined,
): EpicCanvasTileRef | null {
  const selector = useMemo(
    () => makeSelectActiveEpicArtifactRef(tabId),
    [tabId],
  );
  return useEpicCanvasStore(selector);
}

/**
 * Select a boolean per node so only nodes whose active state changes
 * need to rerender when the active ID changes.
 */
export function makeSelectIsActiveEpicArtifact(
  tabId: string | undefined,
  nodeId: string,
) {
  const selectActiveId = makeSelectActiveEpicArtifactId(tabId);
  return (state: EpicCanvasStore): boolean => selectActiveId(state) === nodeId;
}

export function useIsActiveEpicArtifact(
  tabId: string | undefined,
  nodeId: string,
): boolean {
  const selector = useMemo(
    () => makeSelectIsActiveEpicArtifact(tabId, nodeId),
    [tabId, nodeId],
  );
  return useEpicCanvasStore(selector);
}

/**
 * Whether `tileId` is the tile showing in `tabId`'s active pane - the
 * NON-record-backed counterpart to {@link makeSelectIsActiveEpicArtifact}.
 *
 * Renderer-only tiles (workspace file, git-diff, PR detail) are deliberately
 * invisible to `makeSelectActiveEpicArtifactId`, which returns `null` for them
 * so their synthetic ids never reach the persisted `lastFocusedArtifactId`.
 * They still need to light up their own list row, and their ids ARE stable
 * (derived from host + coordinates), so matching on the tile id directly is
 * safe here in a way that persisting it would not be. Resolved browser tiles
 * also match their session/tab identity because rebind preserves a pending id.
 *
 * `null` tileId means "this row has no tile" (an unknown-base PR) and is never
 * active. When `hostId` is provided, the active ref must match both id and
 * owner host so two fleet terminals that share a terminalId do not highlight
 * together. `hostId: null` preserves id-only matching for PR/published-chat
 * rows. Select a boolean per row so an active ID change need not
 * rerender the whole list.
 */
export function makeSelectIsActiveTile(
  tabId: string | undefined,
  tileId: string | null,
  hostId: string | null,
) {
  return (state: EpicCanvasStore): boolean => {
    if (tileId === null) return false;
    const active = activeTileRef(state, tabId);
    if (active === null) return false;
    const contentId =
      active.type === "browser-session" && active.pending === undefined
        ? browserSessionTileId(active)
        : active.id;
    if (active.id !== tileId && contentId !== tileId) return false;
    if (hostId === null) return true;
    return active.hostId === hostId;
  };
}

export function useIsActiveTile(
  tabId: string | undefined,
  tileId: string | null,
  hostId: string | null,
): boolean {
  const selector = useMemo(
    () => makeSelectIsActiveTile(tabId, tileId, hostId),
    [tabId, tileId, hostId],
  );
  return useEpicCanvasStore(selector);
}

export function makeSelectIsActivePane(
  tabId: string | undefined,
  paneId: string,
) {
  return (state: EpicCanvasStore): boolean => {
    if (tabId === undefined) return false;
    return (state.canvasByTabId[tabId]?.activePaneId ?? null) === paneId;
  };
}

export function useIsActivePane(
  tabId: string | undefined,
  paneId: string,
): boolean {
  const selector = useMemo(
    () => makeSelectIsActivePane(tabId, paneId),
    [tabId, paneId],
  );
  return useEpicCanvasStore(selector);
}

interface TabActivation {
  readonly isActive: boolean;
  readonly isPreview: boolean;
  readonly isGloballyActive: boolean;
}

const TAB_ACTIVATION_NONE: TabActivation = {
  isActive: false,
  isPreview: false,
  isGloballyActive: false,
};

/**
 * Use `useTabActivation` for shallow comparison. Keep flags out of the
 * strip's map dependencies so activation changes don't rebuild every tab
 * and its menu while the tab list is structurally unchanged.
 */
export function makeSelectTabActivation(
  tabId: string | undefined,
  paneId: string,
  tileTabId: string,
) {
  return (state: EpicCanvasStore): TabActivation => {
    if (tabId === undefined) return TAB_ACTIVATION_NONE;
    const canvas = state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
    const pane = findPaneById(canvas.root, paneId);
    if (pane === null) return TAB_ACTIVATION_NONE;
    const isActive = pane.activeTabId === tileTabId;
    return {
      isActive,
      isPreview: pane.previewTabId === tileTabId,
      isGloballyActive: isActive && canvas.activePaneId === paneId,
    };
  };
}

export function useTabActivation(
  tabId: string | undefined,
  paneId: string,
  tileTabId: string,
): TabActivation {
  const selector = useMemo(
    () => makeSelectTabActivation(tabId, paneId, tileTabId),
    [tabId, paneId, tileTabId],
  );
  return useEpicCanvasStore(useShallow(selector));
}

const EMPTY_TILE_REFS: ReadonlyArray<EpicCanvasTileRef> = [];

/**
 * A pane's tab payloads in strip order, subscribed with shallow comparison.
 * Tile payloads live in `tilesByInstanceId` (decoupled from the tree), so a
 * pane view resolves its OWN refs here and re-renders only when one of them
 * changes - payload churn in other panes never touches it.
 */
export function usePaneTabRefs(
  tabId: string | undefined,
  pane: TilePane,
): ReadonlyArray<EpicCanvasTileRef> {
  const selector = useMemo(
    () =>
      (state: EpicCanvasStore): ReadonlyArray<EpicCanvasTileRef> => {
        if (tabId === undefined) return EMPTY_TILE_REFS;
        const canvas = state.canvasByTabId[tabId];
        if (canvas === undefined) return EMPTY_TILE_REFS;
        const refs = pane.tabInstanceIds.flatMap((instanceId) => {
          const ref = canvas.tilesByInstanceId[instanceId];
          return ref === undefined ? [] : [ref];
        });
        return refs.length === 0 ? EMPTY_TILE_REFS : refs;
      },
    [pane, tabId],
  );
  return useEpicCanvasStore(useShallow(selector));
}

/**
 * Every open tab payload across `panes` in tree order, subscribed with shallow
 * comparison. Used by the side-by-side merged single-pane view so all tabs from
 * every underlying pane render in one strip without mutating the split tree.
 */
export function useMergedPaneTabRefs(
  tabId: string | undefined,
  panes: ReadonlyArray<TilePane>,
): ReadonlyArray<EpicCanvasTileRef> {
  const selector = useMemo(
    () =>
      (state: EpicCanvasStore): ReadonlyArray<EpicCanvasTileRef> => {
        if (tabId === undefined) return EMPTY_TILE_REFS;
        const canvas = state.canvasByTabId[tabId];
        if (canvas === undefined) return EMPTY_TILE_REFS;
        const refs = panes.flatMap((pane) =>
          pane.tabInstanceIds.flatMap((instanceId) => {
            const ref = canvas.tilesByInstanceId[instanceId];
            return ref === undefined ? [] : [ref];
          }),
        );
        return refs.length === 0 ? EMPTY_TILE_REFS : refs;
      },
    [panes, tabId],
  );
  return useEpicCanvasStore(useShallow(selector));
}

export function getCanvasRootForTab(tabId: string): TileLayoutNode | null {
  return useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null;
}

const EMPTY_CONTENT_IDS: ReadonlySet<string> = new Set();

/**
 * Content ids of every tile open in `tabId`'s canvas - the "what is already
 * on screen here" question, for surfaces that offer to open something.
 *
 * Reads `tilesByInstanceId` rather than walking the pane tree: the store keeps
 * the two in step (every payload has a tree tab and vice versa, see
 * `reconcileCanvasInvariants`), so the payload map is the cheaper half of the
 * same fact. Background strip tabs count as open - they are a click away, not
 * somewhere else.
 *
 * Content ids, not instance ids: the same chat can be open in two tiles, and
 * a caller asking "is this chat open" wants one answer.
 */
export function useOpenTileContentIds(
  tabId: string | undefined,
): ReadonlySet<string> {
  const tiles = useEpicCanvas(tabId).tilesByInstanceId;
  return useMemo(() => {
    const ids = Object.values(tiles).flatMap((ref) =>
      ref === undefined ? [] : [ref.id],
    );
    return ids.length === 0 ? EMPTY_CONTENT_IDS : new Set(ids);
  }, [tiles]);
}

const EMPTY_CHAT_KEYS: ReadonlySet<string> = new Set();

/**
 * Chats open as a tile ANYWHERE in this window - every view tab IN THE HEADER
 * STRIP, every pane, background strip tabs included (a click away, not
 * somewhere else) - as `chatDraftKey`s of the chat in its tab's task. The
 * drafts list reads it to mark a row `Open`, which is a question about the
 * whole window rather than the tab the popover happens to be in. The task is
 * part of the key because two tasks can each hold a chat with the same id.
 */
export function selectOpenChatDraftKeys(
  state: EpicCanvasStore,
): ReadonlySet<string> {
  const keys = collectOpenChatDraftKeyList(state);
  return keys.length === 0 ? EMPTY_CHAT_KEYS : new Set(keys);
}

// The list form exists for the hook below: `useShallow` compares an ARRAY
// element-wise, so the memoized Set is rebuilt only when the keys really move.
// SORTED for exactly that reason - the walk yields traversal order, so
// dragging a tab within its pane (or between panes) would otherwise hand the
// shallow compare a permuted array with identical membership and mint a new
// Set on a change the answer does not depend on.
//
// Driven by `openTabOrder`, NOT by the `canvasByTabId` map: `closeTab` drops
// the tab from the order and deliberately keeps its canvas so reopening can
// restore it, so a walk over the map badges chats in tabs the user closed.
// Background tabs are unaffected - they are still in the order.
function collectOpenChatDraftKeyList(
  state: EpicCanvasStore,
): ReadonlyArray<string> {
  const keys = new Set<string>();
  for (const tabId of state.openTabOrder) {
    const canvas = state.canvasByTabId[tabId];
    const epicId = state.tabsById[tabId]?.epicId;
    if (canvas === undefined || epicId === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const ref = canvas.tilesByInstanceId[instanceId];
        if (ref === undefined || ref.type !== "chat") continue;
        keys.add(chatDraftKey({ epicId, chatId: ref.id }));
      }
    }
  }
  return [...keys].sort();
}

/** {@link selectOpenChatDraftKeys} as a hook, stable by CONTENTS across renders. */
export function useOpenChatDraftKeys(): ReadonlySet<string> {
  const keys = useEpicCanvasStore(useShallow(collectOpenChatDraftKeyList));
  return useMemo(
    () => (keys.length === 0 ? EMPTY_CHAT_KEYS : new Set(keys)),
    [keys],
  );
}

/**
 * Locate an open tab for a REF in `tabId`'s canvas - id and bound host both,
 * the same identity `openTile` dedups on. Host-bound kinds (a chat, a shell's
 * output) can have two tabs sharing one id across a cross-host clone, and
 * "activate the one already open" must not hand back the other machine's.
 */
export function findOpenTileInTab(
  tabId: string,
  node: TileIdentity,
): { paneId: string; instanceId: string } | null {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const found = findPaneTabForRef(canvas, node);
  if (found === null) return null;
  return { paneId: found.pane.id, instanceId: found.instanceId };
}

/**
 * Locate an open tab by content id in `tabId`'s canvas. Returns the holding
 * pane's id plus the tab's `instanceId` (activation/close key on instanceId).
 *
 * Id only: for host-bound kinds prefer {@link findOpenTileInTab}, which also
 * matches the host.
 */
export function findOpenArtifactInTab(
  tabId: string,
  artifactId: string,
): { paneId: string; instanceId: string } | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const found = findPaneTabByContentId(canvas, artifactId);
  if (found === null) return null;
  return { paneId: found.pane.id, instanceId: found.instanceId };
}
