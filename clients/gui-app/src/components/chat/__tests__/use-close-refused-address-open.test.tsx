import { cleanup, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type {
  FatalErrorDetails,
  IncompatibleMethodDetails,
} from "@traycer/protocol/framework/ws-protocol";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  __resetChatOpenExpectationsForTests,
  markChatOpenExpectationChecked,
  markChatOpenInstanceMatched,
  sealRefusedChatOpenExpectation,
  readChatOpenExpectation,
  installChatOpenExpectation,
  chatPlacementAuthority,
  type ChatOpenAddress,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { mountLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import { goBack } from "@/lib/commands/actions/history-navigation";
import {
  navigateNestedFocus,
  type PrepareNestedFocusTarget,
} from "@/lib/epic-nested-focus-navigation";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import {
  recoveryTiles,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import {
  tagMatchedChatTile,
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { tabItemId } from "@/stores/tabs/layout";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import { useCloseRefusedAddressOpen } from "../use-close-refused-address-open";
import {
  SAVED_BOT_MARK,
  savedMarkOf,
  tileSavedWithMark,
} from "@/components/task-bots/__tests__/chat-mark-fixture";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};

/** The tile that observes the refusal in the hook-only tests. */
const OBSERVER_INSTANCE = "observer-tile";

const toastError = vi.spyOn(toast, "error");

/**
 * Registered before an expectation is first filed, so it hears of a write
 * before the module's own watcher has recorded what the write opened.
 */
const beforeTheWatcher: {
  hook: ((state: EpicCanvasStore) => void) | null;
} = { hook: null };

useEpicCanvasStore.subscribe((state) => {
  const hook = beforeTheWatcher.hook;
  beforeTheWatcher.hook = null;
  hook?.(state);
});

beforeEach(() => {
  toastError.mockClear();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

/** The tile instances of the chat at `ADDRESS`, on every canvas, by tab. */
function chatInstances(): Array<readonly [string, string]> {
  return Object.entries(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    ([tabId, canvas]) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
        ref !== undefined &&
        ref.type === "chat" &&
        ref.id === ADDRESS.chatId &&
        ref.hostId === ADDRESS.hostId
          ? [[tabId, ref.instanceId] as const]
          : [],
      ),
  );
}

const OWNER = "owner-1";
const EXPECTED: ChatOpenExpectation = {
  ownerUserId: OWNER,
  publicId: "agt-public-1",
};

/**
 * Opens the chat at `ADDRESS` as a tile of the header tab `tabId` the way an
 * open by reference does: the entry is filed or joined, and the tile is placed
 * under that token's authority. The body is then mounted showing the owner, as
 * the evidence a later join beside it needs. Returns the instance the reducer
 * created.
 */
function openChatTile(tabId: string, instanceId: string): string {
  return openOwnedChatTile(tabId, instanceId, null);
}

function openOwnedChatTile(
  tabId: string,
  instanceId: string,
  tag: string | null,
): string {
  return placeUnderEntry(
    { tabId, instanceId, tag, expected: EXPECTED },
    (node, authority) =>
      openTileReportingPlacement(
        {
          ...chatTileIntent(
            { node, chatOwnerUserId: EXPECTED.ownerUserId },
            { tabId },
            "explicit",
            "direct_ui",
          ),
          addressAuthority: authority,
        },
        commitWithoutNavigation,
        { ...MANUAL_TILE_OPEN, provenance: "user" },
      ).placement,
  );
}

/** A tile opened with no expectation held, as one closed before an open is filed. */
function openPlainChatTile(tabId: string, instanceId: string): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(tabId, ADDRESS.epicId, "Task");
  store.openTileInTab(
    tabId,
    makeOpenableNodeRef({
      id: ADDRESS.chatId,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId: ADDRESS.hostId,
    }),
  );
}

/** {@link openChatTile}, as a background tab of the pane `paneId`. */
function openChatTileInPane(
  tabId: string,
  paneId: string,
  instanceId: string,
): string {
  return placeUnderEntry(
    { tabId, instanceId, tag: null, expected: EXPECTED },
    (node, authority) =>
      useEpicCanvasStore
        .getState()
        .placeTileInPaneFromSource(tabId, paneId, node, {
          mode: "background",
          index: null,
          source: "direct_ui",
          authority,
        }).placement,
  );
}

/** {@link openChatTile} under another owner's expectation. */
function openChatTileExpecting(
  tabId: string,
  instanceId: string,
  expected: ChatOpenExpectation,
): string {
  return placeUnderEntry(
    { tabId, instanceId, tag: null, expected },
    (node, authority) =>
      openTileReportingPlacement(
        {
          ...chatTileIntent(
            { node, chatOwnerUserId: expected.ownerUserId },
            { tabId },
            "explicit",
            "direct_ui",
          ),
          addressAuthority: authority,
        },
        commitWithoutNavigation,
        { ...MANUAL_TILE_OPEN, provenance: "user" },
      ).placement,
  );
}

function placeUnderEntry(
  target: {
    readonly tabId: string;
    readonly instanceId: string;
    readonly tag: string | null;
    readonly expected: ChatOpenExpectation;
  },
  place: (
    node: EpicCanvasTileRef,
    authority: ChatPlacementAuthority,
  ) => TilePlacement,
): string {
  const { tabId, instanceId, tag, expected } = target;
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(tabId, ADDRESS.epicId, "Task");
  const install = installChatOpenExpectation(
    ADDRESS,
    expected,
    expected.publicId ?? "",
  );
  if (install.kind !== "filed" && install.kind !== "joined") {
    throw new Error("the expectation was not filed");
  }
  const node = makeOpenableNodeRef({
    id: ADDRESS.chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: ADDRESS.hostId,
  });
  const placement = place(
    tag === null ? node : { ...node, ownerUserId: tag },
    chatPlacementAuthority({
      address: ADDRESS,
      token: install.token,
      ownerUserId: expected.ownerUserId,
      focusOnly: false,
      checkDestination: () => true,
    }),
  );
  if (placement.kind !== "created") throw new Error("no tile was created");
  mountLiveSurface({
    epicId: ADDRESS.epicId,
    chatId: ADDRESS.chatId,
    hostId: ADDRESS.hostId,
    instanceId: placement.instanceId,
    ownerTag: tag ?? undefined,
    shownOwnerUserId: expected.ownerUserId,
    viewerUserId: "user-test",
  });
  return placement.instanceId;
}

/**
 * The tabs strip holds every header tab the canvas has open, with `activeTabId`
 * on show, so closing one of them leaves the others in the strip.
 */
function seedEpicStripInTabsStore(activeTabId: string): void {
  const refs = useEpicCanvasStore
    .getState()
    .openTabOrder.map((id) => ({ kind: "epic", id }) as const);
  const items = refs.map((ref) => ({
    kind: "tab" as const,
    id: tabItemId(ref),
    ref,
  }));
  const active = refs.find((ref) => ref.id === activeTabId);
  if (active === undefined) throw new Error(`${activeTabId} is not open`);
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: tabItemId(active),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/** Closes the one tile `instanceId` of `tabId`, as the tile that observed the refusal closes itself. */
function closeOwnTile(tabId: string, instanceId: string): void {
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  store.closeCanvasTab(tabId, pane.id, instanceId);
}

function fileExpectation(): void {
  installChatOpenExpectation(
    ADDRESS,
    { ownerUserId: "owner-1", publicId: "agt-public-1" },
    "agt-public-1",
  );
}

function checkExpectation(): void {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  markChatOpenExpectationChecked(ADDRESS, entry.token);
}

function tokenHeld(): string | null {
  return readChatOpenExpectation(ADDRESS)?.token ?? null;
}

function fatal(
  code: string,
  incompatibleMethods: readonly IncompatibleMethodDetails[] | null,
): FatalErrorDetails {
  return {
    code,
    reason: "test",
    incompatibleMethods,
    upgradeGuidance: null,
  };
}

function methodAt(
  method: string,
  hostCanonical: SchemaVersion | null,
): IncompatibleMethodDetails {
  return {
    method,
    clientCanonical: { major: 1, minor: 49 },
    hostCanonical,
    blocking: hostCanonical === null ? "host-missing-method" : "no-bridge",
  };
}

/** The close of a session whose peer's `chat.subscribe` line is `hostCanonical`. */
function incompatibleAt(
  hostCanonical: SchemaVersion | null,
): FatalErrorDetails {
  return fatal("INCOMPATIBLE", [methodAt("chat.subscribe", hostCanonical)]);
}

function mount(
  fatalClose: FatalErrorDetails | null,
  retire: (members: ReadonlySet<string>) => void,
  held: boolean,
): { readonly rerender: (next: FatalErrorDetails | null) => void } {
  return mountObservedBy(OBSERVER_INSTANCE, fatalClose, retire, held);
}

/** What the view of the tab `tabId` passes: the members retired through the store, focus kept on that tab. */
function retireThrough(tabId: string): (members: ReadonlySet<string>) => void {
  return (members) => {
    useEpicCanvasStore
      .getState()
      .retireRefusedChatTiles(ADDRESS.epicId, members, tabId);
  };
}

/** `mount`, for the tile `instanceId` observing the close. */
function mountObservedBy(
  instanceId: string,
  fatalClose: FatalErrorDetails | null,
  retire: (members: ReadonlySet<string>) => void,
  held: boolean,
): { readonly rerender: (next: FatalErrorDetails | null) => void } {
  const view = renderHook(
    (props: { readonly fatalClose: FatalErrorDetails | null }) =>
      useCloseRefusedAddressOpen({
        poolIdentityMismatch: false,
        tagged: false,
        address: ADDRESS,
        instanceId,
        expectation: held ? readChatOpenExpectation(ADDRESS) : null,
        fatalClose: props.fatalClose,
        retire,
      }),
    { initialProps: { fatalClose } },
  );
  return {
    rerender: (next) => {
      view.rerender({ fatalClose: next });
    },
  };
}

describe("a pool identity refusal", () => {
  const expected = { ownerUserId: "owner-1", publicId: "agt-public-1" };

  it("clears the filing after its last fresh pool tile refuses", () => {
    const instanceId = openChatTileExpecting("tab-x", "last-fresh", expected);
    const held = readChatOpenExpectation(ADDRESS);
    expect(held).not.toBeNull();

    renderHook(() =>
      useCloseRefusedAddressOpen({
        address: ADDRESS,
        instanceId,
        expectation: held,
        fatalClose: fatal(CHAT_EXPECTATION_MISMATCH_CODE, null),
        retire: retireThrough("tab-x"),
        poolIdentityMismatch: true,
        tagged: false,
      }),
    );

    expect(chatInstances()).toEqual([]);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const replacement = installChatOpenExpectation(
      ADDRESS,
      { ownerUserId: "replacement-owner", publicId: null },
      "replacement",
    );
    expect(replacement.kind).toBe("filed");
  });

  it.each([
    [null, "This agent could not be identified"],
    [CHAT_EXPECTATION_MISMATCH_CODE, "This agent could not be identified"],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, null],
  ] as const)(
    "retires only the fresh pool tile and keeps its pending sibling on %s, saying %s",
    (code, notice) => {
      const fresh = openChatTileExpecting("tab-x", "inst-fresh", expected);
      const sibling = openChatTileExpecting("tab-y", "inst-sibling", expected);
      const held = readChatOpenExpectation(ADDRESS);
      expect(held).not.toBeNull();

      renderHook(() =>
        useCloseRefusedAddressOpen({
          address: ADDRESS,
          instanceId: fresh,
          expectation: held,
          fatalClose: code === null ? null : fatal(code, null),
          retire: retireThrough("tab-x"),
          poolIdentityMismatch: true,
          tagged: false,
        }),
      );

      expect(chatInstances()).toEqual([["tab-y", sibling]]);
      expect(readChatOpenExpectation(ADDRESS)).toBe(held);
      expect(toastError.mock.calls).toEqual(
        notice === null
          ? []
          : [[notice, { id: `address-open-refused:${held?.token}:${fresh}` }]],
      );
    },
  );

  it("keeps the original filing when a later reference supplies the public id", () => {
    const first = openChatTileExpecting("tab-x", "inst-first", {
      ...expected,
      publicId: null,
    });
    const held = readChatOpenExpectation(ADDRESS);
    const next = openChatTileExpecting("tab-y", "inst-next", expected);

    expect(chatInstances()).toEqual([
      ["tab-x", first],
      ["tab-y", next],
    ]);
    expect(readChatOpenExpectation(ADDRESS)).toBe(held);
  });

  it("preserves the matched owner's tile across a task header close and reopen", () => {
    const tabId = "tab-x";
    const instanceId = openChatTileExpecting(tabId, "inst-matched", expected);
    const held = readChatOpenExpectation(ADDRESS);
    if (held === null) throw new Error("no expectation");
    markChatOpenInstanceMatched(ADDRESS, held.token, instanceId);
    expect(
      tagMatchedChatTile({
        address: ADDRESS,
        token: held.token,
        instanceId,
        ownerUserId: expected.ownerUserId,
        isCurrent: () => tokenHeld() === held.token,
      }),
    ).toBe(true);
    seedEpicStripInTabsStore(tabId);

    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
    ).toBe(true);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(tabId, ADDRESS.epicId, "Task");

    expect(chatInstances()).toEqual([[tabId, instanceId]]);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        instanceId
      ],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
  });

  it("drops the mark a tab remembered before its owner was known", () => {
    const tabId = "tab-x";
    const instanceId = openChatTileExpecting(tabId, "inst-matched", expected);
    const held = readChatOpenExpectation(ADDRESS);
    if (held === null) throw new Error("no expectation");
    markChatOpenInstanceMatched(ADDRESS, held.token, instanceId);
    const storedTile = () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        instanceId
      ];
    const opened = storedTile();
    if (opened === undefined) throw new Error("no tile");
    const marked = tileSavedWithMark(opened, SAVED_BOT_MARK);
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: Object.fromEntries(
        Object.entries(state.canvasByTabId).map(([id, canvas]) => [
          id,
          canvas === undefined || id !== tabId
            ? canvas
            : {
                ...canvas,
                tilesByInstanceId: {
                  ...canvas.tilesByInstanceId,
                  [instanceId]: marked,
                },
              },
        ]),
      ),
    }));
    expect(savedMarkOf(storedTile())).toMatchObject({ kind: "bot" });

    expect(
      tagMatchedChatTile({
        address: ADDRESS,
        token: held.token,
        instanceId,
        ownerUserId: expected.ownerUserId,
        isCurrent: () => tokenHeld() === held.token,
      }),
    ).toBe(true);

    expect(savedMarkOf(storedTile())).toBeUndefined();
  });

  it("keeps the matched pool tile and its sibling on UNCONFIRMED", () => {
    const matched = openChatTileExpecting("tab-x", "inst-matched", expected);
    const sibling = openChatTileExpecting("tab-y", "inst-sibling", expected);
    const held = readChatOpenExpectation(ADDRESS);
    if (held === null) throw new Error("no expectation");
    markChatOpenInstanceMatched(ADDRESS, held.token, matched);

    renderHook(() =>
      useCloseRefusedAddressOpen({
        address: ADDRESS,
        instanceId: matched,
        expectation: held,
        fatalClose: fatal(CHAT_EXPECTATION_UNCONFIRMED_CODE, null),
        retire: retireThrough("tab-x"),
        poolIdentityMismatch: true,
        tagged: false,
      }),
    );

    expect(chatInstances()).toEqual([
      ["tab-x", matched],
      ["tab-y", sibling],
    ]);
    expect(readChatOpenExpectation(ADDRESS)).toBe(held);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a tile opened by address whose open the serving host refused", () => {
  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, ["This agent could not be identified"]],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, []],
  ])(
    "closes the tab, and the entry goes with the last tile at the address, for %s, saying %j",
    (code, notices) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      // The expectation is sealed in the step that retires its tiles: no tile
      // can be rebuilt on it, and none opens under it, once the call is made.
      let heldWhenRetired: unknown = "unread";
      const retire = vi.fn((members: ReadonlySet<string>) => {
        heldWhenRetired = readChatOpenExpectation(ADDRESS);
        retireThrough("tab-1")(members);
      });

      mountObservedBy("inst-1", fatal(code, null), retire, true);

      expect(retire).toHaveBeenCalledTimes(1);
      expect([...(retire.mock.calls[0]?.[0] ?? [])]).toEqual(["inst-1"]);
      expect(heldWhenRetired).toBeNull();
      expect(chatInstances()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError.mock.calls.map(([notice]) => notice)).toEqual(notices);
    },
  );

  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, 1],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, 0],
  ])(
    "closes the tab for %s once the expectation is checked too, with %i notice(s)",
    (code, notices) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      checkExpectation();
      const retire = vi.fn(retireThrough("tab-1"));

      mountObservedBy("inst-1", fatal(code, null), retire, true);

      expect(retire).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(notices);
    },
  );

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "never reissues for %s, whatever line the close names for chat.subscribe",
    (code) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      checkExpectation();
      const before = tokenHeld();

      mountObservedBy(
        "inst-1",
        fatal(code, [methodAt("chat.subscribe", { major: 1, minor: 48 })]),
        vi.fn(retireThrough("tab-1")),
        true,
      );

      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(before).not.toBeNull();
    },
  );
});

describe("the tiles a refusal retires, by the tag they carry", () => {
  /** The chat's tile `instanceId` in the header tab `tabId`, tagged with `owner` (untagged for `null`). */
  function openTaggedChatTile(
    tabId: string,
    instanceId: string,
    owner: string | null,
  ): void {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(tabId, ADDRESS.epicId, "Task");
    const node = makeOpenableNodeRef({
      id: ADDRESS.chatId,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId: ADDRESS.hostId,
    });
    store.openTileInTab(
      tabId,
      owner === null ? node : { ...node, ownerUserId: owner },
    );
  }

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "retires the untagged and the same-owner tiles of the address alike, in every header tab, with the observer, for %s",
    (code) => {
      openOwnedChatTile("tab-x", "inst-untagged", null);
      openOwnedChatTile("tab-y", "inst-same-owner", "owner-1");
      openOwnedChatTile("tab-z", "inst-observer", null);
      fileExpectation();
      const retire = vi.fn(retireThrough("tab-z"));

      mountObservedBy("inst-observer", fatal(code, null), retire, true);

      expect(retire).toHaveBeenCalledTimes(1);
      expect([...(retire.mock.calls[0]?.[0] ?? [])].sort()).toEqual([
        "inst-observer",
        "inst-same-owner",
        "inst-untagged",
      ]);
      expect(chatInstances()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    },
  );

  it.each([
    ["untagged", null],
    ["tagged with the expectation's owner", "owner-1"],
  ])(
    "adds the observer to the members when its live tag fits: %s, though the entry has not yet recorded it",
    (_name, owner) => {
      openOwnedChatTile("tab-x", "inst-other", null);
      const token = tokenHeld();
      if (token === null) throw new Error("no expectation is held");
      const sealed: { members: ReadonlySet<string> | null } = { members: null };
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-y", ADDRESS.epicId, "Task");
      // Told of the write that opens the observer, which admitted it already.
      beforeTheWatcher.hook = () => {
        sealed.members =
          sealRefusedChatOpenExpectation(ADDRESS, token, "inst-observer")
            ?.members ?? null;
      };

      openOwnedChatTile("tab-y", "inst-observer", owner);

      expect([...(sealed.members ?? [])].sort()).toEqual([
        "inst-observer",
        "inst-other",
      ]);
    },
  );

  it("leaves a tile tagged with another owner out of a seal: it forfeited the entry on arrival, and there is none to seal", () => {
    openOwnedChatTile("tab-x", "inst-other", null);
    const token = tokenHeld();
    if (token === null) throw new Error("no expectation is held");

    openTaggedChatTile("tab-y", "inst-foreign", "owner-other");

    expect(
      sealRefusedChatOpenExpectation(ADDRESS, token, "inst-foreign"),
    ).toBeNull();
    expect(chatInstances().map(([, instanceId]) => instanceId)).toEqual([
      "inst-foreign",
    ]);
  });
});

describe("a refusal of an address opened in more than one place", () => {
  /**
   * Chat tiles at `ADDRESS`: the foreground one in `tab-x`'s first pane, a
   * background tab of a second pane of that tab, and one in another header tab
   * of the task. Returns the foreground pane's tab ids for the close.
   */
  function openInThreePlaces(): void {
    openChatTile("tab-x", "inst-foreground");
    const store = useEpicCanvasStore.getState();
    const canvas = store.canvasByTabId["tab-x"];
    const first =
      canvas === undefined ? undefined : collectPanes(canvas.root)[0];
    if (first === undefined) throw new Error("tab-x has no pane");
    store.splitPaneEmptyRightInTab("tab-x", first.id);
    const split = useEpicCanvasStore.getState().canvasByTabId["tab-x"];
    const second =
      split === undefined
        ? undefined
        : collectPanes(split.root).find((pane) => pane.id !== first.id);
    if (second === undefined) throw new Error("the split made no second pane");
    openChatTileInPane("tab-x", second.id, "inst-background");
    openChatTile("tab-y", "inst-other-header-tab");
    useEpicCanvasStore.getState().setActiveTab("tab-x");
  }

  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, 1],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, 0],
  ])(
    "leaves no tile at the address, in any pane or header tab, and drops the entry, for %s on the foreground session, with %i notice(s)",
    (code, notices) => {
      openInThreePlaces();
      fileExpectation();
      // The pane open minted the background tile's own instance id.
      expect(
        chatInstances()
          .map(([tabId]) => tabId)
          .sort(),
      ).toEqual(["tab-x", "tab-x", "tab-y"]);

      mountObservedBy(
        "inst-foreground",
        fatal(code, null),
        vi.fn(retireThrough("tab-x")),
        true,
      );

      // Nothing at the address is left to be activated later: a tile that
      // stayed in a background tab would rebuild the session with no
      // expectation and open the chat the host refused.
      expect(chatInstances()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(notices);
    },
  );

  it("closes tiles of that address only: the same chat id on another host, and another chat of the host, stay", () => {
    openInThreePlaces();
    fileExpectation();
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      "tab-y",
      makeOpenableNodeRef({
        id: ADDRESS.chatId,
        instanceId: "inst-sibling-host",
        type: "chat",
        name: "Fix the build",
        hostId: "host-sibling",
      }),
    );
    store.openTileInTab(
      "tab-y",
      makeOpenableNodeRef({
        id: "chat-2",
        instanceId: "inst-other-chat",
        type: "chat",
        name: "Another chat",
        hostId: ADDRESS.hostId,
      }),
    );

    mountObservedBy(
      "inst-foreground",
      fatal(CHAT_EXPECTATION_MISMATCH_CODE, null),
      vi.fn(retireThrough("tab-x")),
      true,
    );

    expect(chatInstances()).toEqual([]);
    const left = Object.values(
      useEpicCanvasStore.getState().canvasByTabId["tab-y"]?.tilesByInstanceId ??
        {},
    ).map((ref) => ref?.instanceId);
    expect(left.sort()).toEqual(["inst-other-chat", "inst-sibling-host"]);
  });

  it("acts on nothing when the expectation it refused has been replaced at the address by then: no close, no tile closed, and the replacement stays", () => {
    openChatTile("tab-x", "inst-1");
    fileExpectation();
    const refused = readChatOpenExpectation(ADDRESS);
    // The refused expectation goes with its tile, and another open installs a
    // different one for a tile of its own.
    closeOwnTile("tab-x", "inst-1");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const second = openChatTileExpecting("tab-x", "inst-2", {
      ownerUserId: "owner-2",
      publicId: "agt-public-2",
    });
    const replacement = readChatOpenExpectation(ADDRESS);
    expect(replacement?.token).not.toBe(refused?.token);
    const retire = vi.fn();

    renderHook(() =>
      useCloseRefusedAddressOpen({
        poolIdentityMismatch: false,
        tagged: false,
        address: ADDRESS,
        instanceId: OBSERVER_INSTANCE,
        expectation: refused,
        fatalClose: fatal(CHAT_EXPECTATION_MISMATCH_CODE, null),
        retire,
      }),
    );

    expect(retire).not.toHaveBeenCalled();
    expect(chatInstances()).toEqual([["tab-x", second]]);
    expect(readChatOpenExpectation(ADDRESS)).toEqual(replacement);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("an INCOMPATIBLE close of a tile opened by address", () => {
  const checked = [
    ["an unchecked expectation", false],
    ["a checked expectation", true],
  ] as const;

  describe.each(checked)("on %s", (_title, isChecked) => {
    function hold(): string | null {
      fileExpectation();
      if (isChecked) checkExpectation();
      return tokenHeld();
    }

    it.each([
      ["names no host line for chat.subscribe (the method is missing)", null],
      ["names another major", { major: 2, minor: 0 }],
    ])(
      "keeps the expectation, and neither closes nor says anything, when it %s",
      (_t, line) => {
        const token = hold();
        const retire = vi.fn();

        mount(incompatibleAt(line), retire, true);

        expect(retire).not.toHaveBeenCalled();
        expect(tokenHeld()).toBe(token);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("keeps the expectation when the incompatible method is another one, even at a line below 1.49", () => {
      const token = hold();
      const retire = vi.fn();

      mount(
        fatal("INCOMPATIBLE", [methodAt("chat.send", { major: 1, minor: 3 })]),
        retire,
        true,
      );

      expect(retire).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when it lists no incompatible method at all", () => {
      const token = hold();
      const retire = vi.fn();

      mount(fatal("INCOMPATIBLE", null), retire, true);

      expect(retire).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when chat.subscribe's line is at 1.49 or later", () => {
      const token = hold();
      const retire = vi.fn();

      mount(incompatibleAt({ major: 1, minor: 49 }), retire, true);

      expect(retire).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("checks the chat.subscribe line after an unrelated method", () => {
      const token = hold();

      mount(
        fatal("INCOMPATIBLE", [
          methodAt("chat.send", { major: 1, minor: 3 }),
          methodAt("chat.subscribe", { major: 1, minor: 48 }),
        ]),
        vi.fn(),
        true,
      );

      if (isChecked) {
        expect(tokenHeld()).not.toBeNull();
        expect(tokenHeld()).not.toBe(token);
      } else expect(tokenHeld()).toBe(token);
    });
  });

  it("an unchecked expectation is kept as it is for a line verified below 1.49: nothing closes, nothing is said, nothing is reissued", () => {
    fileExpectation();
    const token = tokenHeld();
    const retire = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), retire, true);

    expect(retire).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues a checked expectation, with no close and no notice, for a line verified below 1.49", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const retire = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), retire, true);

    const after = readChatOpenExpectation(ADDRESS);
    expect(after).not.toBeNull();
    expect(after?.token).not.toBe(token);
    expect(after?.checked).toBe(true);
    expect(after?.expected).toEqual({
      ownerUserId: "owner-1",
      publicId: "agt-public-1",
    });
    expect(retire).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues for the lowest minor on major 1 as well", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();

    mount(incompatibleAt({ major: 1, minor: 0 }), vi.fn(), true);

    expect(tokenHeld()).not.toBeNull();
    expect(tokenHeld()).not.toBe(token);
  });

  it("reissues once: the rebuilt session, with no fatal close, asks for nothing more", () => {
    fileExpectation();
    checkExpectation();
    const view = mount(incompatibleAt({ major: 1, minor: 48 }), vi.fn(), true);
    const reissued = tokenHeld();

    view.rerender(null);

    expect(tokenHeld()).toBe(reissued);
  });
});

describe("a close that is not a refusal of the expectation", () => {
  it.each([
    CHAT_EXPECTATION_MISMATCH_CODE,
    CHAT_EXPECTATION_UNCONFIRMED_CODE,
    "INCOMPATIBLE",
  ])("does nothing for %s when no expectation is held", (code) => {
    const retire = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), retire, false);
    mount(fatal(code, null), retire, false);

    expect(retire).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a fatal close that is not a refusal of the expectation", () => {
    fileExpectation();
    const token = tokenHeld();
    const retire = vi.fn();

    mount(fatal("SOME_OTHER_FATAL", null), retire, true);

    expect(retire).not.toHaveBeenCalled();
    expect(tokenHeld()).toBe(token);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing while the session has not closed", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const retire = vi.fn();

    mount(null, retire, true);

    expect(retire).not.toHaveBeenCalled();
    expect(tokenHeld()).toBe(token);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("what a refused open leaves to restore", () => {
  const WINDOW_ID = "use-close-refused-address-open-window";
  const refusal = fatal(CHAT_EXPECTATION_MISMATCH_CODE, null);

  /**
   * Whether a peer had checked the expectation when the host refused: an
   * unchecked entry's instances are also retired when its last tile goes, a
   * checked one's only by the refusal itself.
   */
  type EntryState = "unchecked" | "checked";
  const ENTRY_STATES: readonly EntryState[] = ["unchecked", "checked"];

  beforeEach(() => {
    window.localStorage.clear();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useTabRecoveryHistory.setState({ entries: [], ready: true });
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  /** The retirement of an unchecked entry's instances is deferred out of the canvas notification. */
  async function settled(): Promise<void> {
    await Promise.resolve();
  }

  /** The preserved payloads of chat tiles at `ADDRESS`, by tab and instance. */
  function closedChatPayloads(): Array<readonly [string, string]> {
    return Object.entries(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId,
    ).flatMap(([tabId, payloads]) =>
      Object.values(payloads ?? {}).flatMap((payload) =>
        payload?.node.type === "chat" &&
        payload.node.id === ADDRESS.chatId &&
        payload.node.hostId === ADDRESS.hostId
          ? [[tabId, payload.node.instanceId] as const]
          : [],
      ),
    );
  }

  /** Steps Back onto the entry that names the closed tile `instanceId` of `tabId`. */
  function stepBackOnto(tabId: string, instanceId: string): void {
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === null || paneId === undefined) throw new Error("no pane");
    const landing = `/epics/${ADDRESS.epicId}/${tabId}?focusPaneId=${paneId}&focusTileInstanceId=${instanceId}`;
    window.localStorage.setItem(
      `traycer-gui-app:last-route:${WINDOW_ID}`,
      JSON.stringify({
        entries: [landing, `/epics/${ADDRESS.epicId}/${tabId}`],
        index: 1,
      }),
    );
    const history = createPersistentMemoryHistory(null, WINDOW_ID);
    vi.spyOn(history, "go").mockImplementation(() => undefined);
    goBack({ history });
  }

  /** A notification for the chat, routed as the app routes it: whether it found a tile to focus. */
  function routeNotification(): {
    readonly routed: boolean;
    readonly navigated: boolean;
  } {
    const navigate = vi.fn();
    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: ADDRESS.epicId, chatId: ADDRESS.chatId },
      1_000,
      { originHostId: ADDRESS.hostId, effectiveHostId: ADDRESS.hostId },
    );
    return { routed, navigated: navigate.mock.calls.length > 0 };
  }

  /** `tab-x` holds a bystander, the chat's foreground tile and, in a second pane, a background tile; a second tab holds one more; one older instance was closed before the entry was filed. */
  function openRefusedAddress(entry: EntryState): {
    readonly foreground: string;
    readonly background: string;
  } {
    openPlainChatTile("tab-x", "inst-older");
    closeOwnTile("tab-x", "inst-older");
    useEpicCanvasStore.getState().openTileInTab(
      "tab-x",
      makeOpenableNodeRef({
        id: "spec-bystander",
        instanceId: "inst-bystander",
        type: "spec",
        name: "Bystander",
        hostId: ADDRESS.hostId,
      }),
    );
    fileExpectation();
    const foreground = openChatTile("tab-x", "inst-foreground");
    const store = useEpicCanvasStore.getState();
    const canvas = store.canvasByTabId["tab-x"];
    const first =
      canvas === undefined ? undefined : collectPanes(canvas.root)[0];
    if (first === undefined) throw new Error("tab-x has no pane");
    const second = store.splitPaneEmptyRightInTab("tab-x", first.id);
    if (second === null) throw new Error("the split made no second pane");
    const background = openChatTileInPane("tab-x", second, "inst-background");
    if (entry === "checked") checkExpectation();
    useEpicCanvasStore.getState().setActiveTab("tab-x");
    return { foreground, background };
  }

  function refuseOnTheForegroundSession(foreground: string): void {
    mountObservedBy(foreground, refusal, vi.fn(retireThrough("tab-x")), true);
  }

  it.each(
    ENTRY_STATES.flatMap((entry) => [
      [entry, "the tile that observed the refusal", "foreground"] as const,
      [entry, "a background tile at the address", "background"] as const,
    ]),
  )(
    "with the expectation %s, keeps no Back/Forward payload for %s: Back finds nothing and the instance does not come back",
    async (entry, _name, which) => {
      const { foreground, background } = openRefusedAddress(entry);
      const refused = which === "background" ? background : foreground;

      refuseOnTheForegroundSession(foreground);
      await settled();

      expect(
        closedChatPayloads().map(([, instanceId]) => instanceId),
      ).not.toContain(refused);
      stepBackOnto("tab-x", refused);
      expect(chatInstances().map(([, instanceId]) => instanceId)).not.toContain(
        refused,
      );
    },
  );

  it.each(ENTRY_STATES)(
    "with the expectation %s, finds nothing for a notification of the chat: no payload to restore, no tile to focus, nowhere navigated",
    async (entry) => {
      openChatTile("tab-x", "inst-foreground");
      fileExpectation();
      if (entry === "checked") checkExpectation();

      refuseOnTheForegroundSession("inst-foreground");
      await settled();

      expect(closedChatPayloads()).toEqual([]);
      expect(routeNotification()).toEqual({ routed: false, navigated: false });
      expect(chatInstances()).toEqual([]);
    },
  );

  it.each(ENTRY_STATES)(
    "with the expectation %s, keeps no instance the task's closed tabs recovered: a tile at the address in a closed header tab is not restored with the task",
    async (entry) => {
      openChatTile("tab-x", "inst-foreground");
      openChatTile("tab-z", "inst-in-a-closed-tab");
      fileExpectation();
      if (entry === "checked") checkExpectation();
      seedEpicStripInTabsStore("tab-z");
      expect(
        tabCommandCoordinator.closeRefAfterConfirmed({
          kind: "epic",
          id: "tab-z",
        }),
      ).toBe(true);
      expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
        "inst-in-a-closed-tab",
      ]);

      refuseOnTheForegroundSession("inst-foreground");
      await settled();

      expect(recoveryTiles()).toEqual([]);
    },
  );

  it("still prunes the recovery payload of a closed header tab's member and forgets the unrestorable marks when the persisted write throws after the memory write", () => {
    openChatTile("tab-x", "inst-foreground");
    openChatTile("tab-z", "inst-in-a-closed-tab");
    fileExpectation();
    seedEpicStripInTabsStore("tab-z");
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "epic",
        id: "tab-z",
      }),
    ).toBe(true);
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-in-a-closed-tab",
    ]);
    const entry = readChatOpenExpectation(ADDRESS);
    if (entry === null) throw new Error("no expectation is held");
    const sealed = sealRefusedChatOpenExpectation(
      ADDRESS,
      entry.token,
      "inst-foreground",
    );
    if (sealed === null) throw new Error("the refusal was not sealed");
    const members = [...sealed.members];
    expect(members).toContain("inst-foreground");

    // The in-memory write lands, then the persisted write throws synchronously.
    const persisted = useEpicCanvasStore.persist.getOptions().storage;
    useEpicCanvasStore.persist.setOptions({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("the persisted write failed");
        },
        removeItem: () => undefined,
      },
    });
    try {
      expect(() =>
        useEpicCanvasStore
          .getState()
          .retireRefusedChatTiles(ADDRESS.epicId, sealed.members, "tab-x"),
      ).toThrow("the persisted write failed");
    } finally {
      useEpicCanvasStore.persist.setOptions({ storage: persisted });
    }

    expect(chatInstances()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
    expect(members.map(isTileInstanceUnrestorable)).toEqual(
      members.map(() => false),
    );
  });

  it("brings nothing back from a restore run inside the refusal's own closes, with the expectation checked: every instance is marked before the first one closes", async () => {
    const bystander = (instanceId: string) =>
      makeOpenableNodeRef({
        id: `spec-${instanceId}`,
        instanceId,
        type: "spec",
        name: "Bystander",
        hostId: ADDRESS.hostId,
      });
    // The observing tile in front; a background tile in another header tab;
    // one more in a header tab already closed, held by recovery history.
    openChatTile("tab-x", "inst-foreground");
    useEpicCanvasStore
      .getState()
      .openTileInTab("tab-x", bystander("inst-bystander-x"));
    openChatTile("tab-y", "inst-background");
    useEpicCanvasStore
      .getState()
      .openTileInTab("tab-y", bystander("inst-bystander-y"));
    openChatTile("tab-z", "inst-in-a-closed-tab");
    fileExpectation();
    checkExpectation();
    seedEpicStripInTabsStore("tab-z");
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "epic",
        id: "tab-z",
      }),
    ).toBe(true);
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-in-a-closed-tab",
    ]);
    // Both open tabs are in the strip, as a Back step restores into one only.
    useEpicCanvasStore.getState().setActiveTab("tab-y");
    useEpicCanvasStore.getState().setActiveTab("tab-x");
    // The moment each chat tile leaves a canvas, in the notification of the
    // close that took it, Back is stepped onto it, as a restore run from that
    // notification would.
    const leaving: string[] = [];
    const cameBack: string[] = [];
    const stopWatching = useEpicCanvasStore.subscribe((state, previous) => {
      for (const [tabId, canvas] of Object.entries(previous.canvasByTabId)) {
        for (const ref of Object.values(canvas?.tilesByInstanceId ?? {})) {
          if (
            ref?.type !== "chat" ||
            ref.id !== ADDRESS.chatId ||
            leaving.includes(ref.instanceId) ||
            state.canvasByTabId[tabId]?.tilesByInstanceId[ref.instanceId] !==
              undefined ||
            !state.openTabOrder.includes(tabId)
          ) {
            continue;
          }
          leaving.push(ref.instanceId);
          stepBackOnto(tabId, ref.instanceId);
          if (
            chatInstances().some(
              ([, instanceId]) => instanceId === ref.instanceId,
            )
          ) {
            cameBack.push(ref.instanceId);
          }
        }
      }
    });

    try {
      refuseOnTheForegroundSession("inst-foreground");
    } finally {
      stopWatching();
    }

    // Both the observer's own close and the sweep over the other header tab
    // were watched: the restore ran inside each.
    expect(leaving.sort()).toEqual(["inst-background", "inst-foreground"]);
    expect(cameBack).toEqual([]);
    expect(chatInstances()).toEqual([]);
    await settled();
    expect(chatInstances()).toEqual([]);
    expect(closedChatPayloads()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
  });

  it("retires every member in one observable step: off every canvas with its payload and the entry gone, its recovery entry pruned right after, and no restore run inside that notification brings one back", async () => {
    const bystander = (instanceId: string) =>
      makeOpenableNodeRef({
        id: `spec-${instanceId}`,
        instanceId,
        type: "spec",
        name: "Bystander",
        hostId: ADDRESS.hostId,
      });
    const store = useEpicCanvasStore.getState();
    // An older instance, closed before the expectation was filed: not a member.
    store.openTileInTab("tab-y", bystander("inst-bystander-y"));
    openPlainChatTile("tab-y", "inst-old");
    closeOwnTile("tab-y", "inst-old");
    fileExpectation();
    // A observes in front; B is at the address in another header tab; Z is in
    // a header tab already closed, held by recovery history.
    openChatTile("tab-x", "inst-a");
    useEpicCanvasStore
      .getState()
      .openTileInTab("tab-x", bystander("inst-bystander-x"));
    openChatTile("tab-y", "inst-b");
    openChatTile("tab-z", "inst-z");
    checkExpectation();
    seedEpicStripInTabsStore("tab-z");
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "epic",
        id: "tab-z",
      }),
    ).toBe(true);
    useEpicCanvasStore.getState().setActiveTab("tab-y");
    useEpicCanvasStore.getState().setActiveTab("tab-x");
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-z",
    ]);
    let notifications = 0;
    let inside: {
      readonly onCanvases: string[];
      readonly payloads: string[];
      readonly recovery: string[];
      readonly held: ChatOpenExpectationEntry | null;
      readonly afterRestore: string[];
    } | null = null;
    const stopWatching = useEpicCanvasStore.subscribe(() => {
      notifications += 1;
      if (inside !== null) return;
      const seen = {
        onCanvases: chatInstances().map(([, instanceId]) => instanceId),
        payloads: closedChatPayloads().map(([, instanceId]) => instanceId),
        recovery: recoveryTiles().map(({ tile }) => tile.instanceId),
        held: readChatOpenExpectation(ADDRESS),
      };
      stepBackOnto("tab-x", "inst-a");
      stepBackOnto("tab-y", "inst-b");
      inside = {
        ...seen,
        afterRestore: chatInstances().map(([, instanceId]) => instanceId),
      };
    });
    try {
      mountObservedBy("inst-a", refusal, vi.fn(retireThrough("tab-x")), true);
    } finally {
      stopWatching();
    }

    expect(notifications).toBe(1);
    expect(inside).toEqual({
      onCanvases: [],
      payloads: ["inst-old"],
      recovery: ["inst-z"],
      held: null,
      afterRestore: [],
    });
    await settled();
    expect(chatInstances()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
    expect(closedChatPayloads()).toEqual([["tab-y", "inst-old"]]);
  });

  it("leaves an expectation filed and a tile placed while it retires alone: a fresh token is not the refused one's", () => {
    const store = useEpicCanvasStore.getState();
    openChatTile("tab-x", "inst-a");
    store.openTileInTab(
      "tab-x",
      makeOpenableNodeRef({
        id: "spec-bystander",
        instanceId: "inst-bystander",
        type: "spec",
        name: "Bystander",
        hostId: ADDRESS.hostId,
      }),
    );
    fileExpectation();
    checkExpectation();
    const refusedToken = tokenHeld();
    let fresh: ChatOpenExpectationEntry | null = null;
    // Another open lands in the retirement's own call: it files an expectation
    // of its own and places a tile of it, in another header tab, before the
    // one write.
    const retire = vi.fn((members: ReadonlySet<string>) => {
      retireThrough("tab-x")(members);
      fresh = null;
      openChatTileExpecting("tab-y", "inst-c", {
        ownerUserId: "owner-2",
        publicId: "agt-public-2",
      });
      fresh = readChatOpenExpectation(ADDRESS);
    });

    mountObservedBy("inst-a", refusal, retire, true);

    expect(retire).toHaveBeenCalledTimes(1);
    expect(chatInstances()).toEqual([["tab-y", "inst-c"]]);
    expect(fresh).not.toBeNull();
    expect(readChatOpenExpectation(ADDRESS)).toEqual(fresh);
    expect(tokenHeld()).not.toBe(refusedToken);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it.each(ENTRY_STATES)(
    "with the expectation %s, keeps the payload of an older instance of the chat closed before the open: Back still brings it back",
    async (entry) => {
      const { foreground } = openRefusedAddress(entry);

      refuseOnTheForegroundSession(foreground);
      await settled();

      expect(closedChatPayloads()).toEqual([["tab-x", "inst-older"]]);
      stepBackOnto("tab-x", "inst-older");
      expect(chatInstances()).toEqual([["tab-x", "inst-older"]]);
    },
  );

  const router: KeybindingRouter = {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };

  /**
   * An expectation with two members: A observes the refusal in the
   * visible header tab `tab-x`, B sits in `tab-z`, a header tab already closed
   * whose recovery entry holds it.
   */
  function openMembersAtTheAddress(entry: EntryState): void {
    fileExpectation();
    openChatTile("tab-x", "inst-a");
    useEpicCanvasStore.getState().openTileInTab(
      "tab-x",
      makeOpenableNodeRef({
        id: "spec-bystander",
        instanceId: "inst-bystander",
        type: "spec",
        name: "Bystander",
        hostId: ADDRESS.hostId,
      }),
    );
    openChatTile("tab-z", "inst-b");
    seedEpicStripInTabsStore("tab-z");
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "epic",
        id: "tab-z",
      }),
    ).toBe(true);
    useEpicCanvasStore.getState().setActiveTab("tab-x");
    if (entry === "checked") checkExpectation();
    expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
      "inst-b",
    ]);
  }

  /** Whether `inst-a` has just left the canvas of `tab-x`, as `state` follows `previous`. */
  function observerTileLeft(
    state: EpicCanvasStore,
    previous: EpicCanvasStore,
  ): boolean {
    return (
      previous.canvasByTabId["tab-x"]?.tilesByInstanceId["inst-a"] !==
        undefined &&
      state.canvasByTabId["tab-x"]?.tilesByInstanceId["inst-a"] === undefined
    );
  }

  it("keeps no copy of a member from a header tab duplicated inside the canvas notification of the members leaving", async () => {
    openMembersAtTheAddress("unchecked");
    let duplicated: string | null = null;
    let duplicating = false;
    const stopWatching = useEpicCanvasStore.subscribe((state, previous) => {
      if (duplicating || !observerTileLeft(state, previous)) return;
      duplicating = true;
      duplicated = useEpicCanvasStore.getState().duplicateTab("tab-x");
    });
    try {
      mountObservedBy("inst-a", refusal, vi.fn(retireThrough("tab-x")), true);
    } finally {
      stopWatching();
    }
    await settled();

    expect(duplicated).not.toBeNull();
    expect(chatInstances()).toEqual([]);
    expect(closedChatPayloads()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
    expect(tokenHeld()).toBeNull();
  });

  it("keeps no copy of a member from a header tab duplicated inside the recovery-prune notification: the canvases are already written", async () => {
    openMembersAtTheAddress("unchecked");
    let duplicated: string | null = null;
    let duplicating = false;
    let onCanvasesInside: string[] | null = null;
    const stopWatching = useTabRecoveryHistory.subscribe((state, previous) => {
      if (duplicating || state.entries === previous.entries) return;
      duplicating = true;
      onCanvasesInside = chatInstances().map(([, instanceId]) => instanceId);
      duplicated = useEpicCanvasStore.getState().duplicateTab("tab-x");
    });
    try {
      mountObservedBy("inst-a", refusal, vi.fn(retireThrough("tab-x")), true);
    } finally {
      stopWatching();
    }
    await settled();

    expect(duplicated).not.toBeNull();
    expect(onCanvasesInside).toEqual([]);
    expect(chatInstances()).toEqual([]);
    expect(closedChatPayloads()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
    expect(tokenHeld()).toBeNull();
  });

  it.each(ENTRY_STATES)(
    "with the expectation %s, restores nothing for a member of a closed header tab when Reopen Closed Tab runs inside the canvas notification of the members leaving",
    async (entry) => {
      openMembersAtTheAddress(entry);
      const reopenings: Array<Promise<void>> = [];
      let onCanvasesInside: string[] | null = null;
      const stopWatching = useEpicCanvasStore.subscribe((state, previous) => {
        if (reopenings.length > 0 || !observerTileLeft(state, previous)) return;
        reopenings.push(reopenClosedTab(router));
        onCanvasesInside = chatInstances().map(([, instanceId]) => instanceId);
      });
      try {
        mountObservedBy("inst-a", refusal, vi.fn(retireThrough("tab-x")), true);
      } finally {
        stopWatching();
      }
      await Promise.all(reopenings);
      await settled();

      expect(reopenings).toHaveLength(1);
      expect(onCanvasesInside).toEqual([]);
      expect(chatInstances()).toEqual([]);
      expect(closedChatPayloads()).toEqual([]);
      expect(recoveryTiles()).toEqual([]);
      expect(tokenHeld()).toBeNull();
    },
  );

  it("marks the members it retires before the write and forgets them after, with no seal before it: Reopen Closed Tab inside the canvas notification restores nothing", async () => {
    openMembersAtTheAddress("checked");
    const reopenings: Array<Promise<void>> = [];
    let onCanvasesInside: string[] | null = null;
    let markedInside: boolean[] | null = null;
    const stopWatching = useEpicCanvasStore.subscribe((state, previous) => {
      if (reopenings.length > 0 || !observerTileLeft(state, previous)) return;
      markedInside = ["inst-a", "inst-b"].map(isTileInstanceUnrestorable);
      reopenings.push(reopenClosedTab(router));
      onCanvasesInside = chatInstances().map(([, instanceId]) => instanceId);
    });
    try {
      retireThrough("tab-x")(new Set(["inst-a", "inst-b"]));
    } finally {
      stopWatching();
    }
    await Promise.all(reopenings);
    await settled();

    expect(reopenings).toHaveLength(1);
    expect(markedInside).toEqual([true, true]);
    expect(onCanvasesInside).toEqual([]);
    expect(chatInstances()).toEqual([]);
    expect(closedChatPayloads()).toEqual([]);
    expect(recoveryTiles()).toEqual([]);
    expect(["inst-a", "inst-b"].map(isTileInstanceUnrestorable)).toEqual([
      false,
      false,
    ]);
  });
});

describe("the observer's focus when the active tile of a pane is refused", () => {
  const WINDOW_ID = "use-close-refused-address-open-focus-window";

  /** `tab-1`'s pane holds a sibling, then the chat, which is the active tile. */
  function seedPaneWithTheChatActive(): string {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-1", ADDRESS.epicId, "Task");
    store.openTileInTab(
      "tab-1",
      makeOpenableNodeRef({
        id: "spec-sibling",
        instanceId: "inst-sibling",
        type: "spec",
        name: "Sibling",
        hostId: ADDRESS.hostId,
      }),
    );
    openPlainChatTile("tab-1", "inst-a");
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.activePaneId;
    if (paneId === null || paneId === undefined) throw new Error("no pane");
    return paneId;
  }

  it("moves focus as an ordinary close of that tile moves it, and prepares the target before the route is touched", () => {
    window.localStorage.clear();
    /** What the view's `navigateNested` does with `prepare`, in order, on the route of `tab-1`. */
    const run = (prepare: PrepareNestedFocusTarget) => {
      const order: string[] = [];
      const history = createPersistentMemoryHistory(
        `/epics/${ADDRESS.epicId}/tab-1`,
        WINDOW_ID,
      );
      const navigate = vi.fn(() => {
        order.push("navigate");
        return Promise.resolve();
      });
      const target = navigateNestedFocus(
        {
          history,
          navigate,
          getLocation: () => ({
            pathname: `/epics/${ADDRESS.epicId}/tab-1`,
            search: {},
          }),
        },
        { epicId: ADDRESS.epicId, tabId: "tab-1" },
        () => {
          order.push("prepare");
          return prepare();
        },
        "automatic",
      );
      return { target, order, navigate };
    };

    const paneId = seedPaneWithTheChatActive();
    const ordinary = run(() =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabFocusTarget("tab-1", paneId, "inst-a"),
    );
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    window.localStorage.clear();
    const refusedPaneId = seedPaneWithTheChatActive();
    const refused = run(() =>
      useEpicCanvasStore
        .getState()
        .retireRefusedChatTiles(ADDRESS.epicId, new Set(["inst-a"]), "tab-1"),
    );

    expect(ordinary.target).toEqual({ paneId, tileInstanceId: "inst-sibling" });
    expect(refused.target).toEqual({
      paneId: refusedPaneId,
      tileInstanceId: "inst-sibling",
    });
    expect(refused.order).toEqual(["prepare", "navigate"]);
    expect(refused.navigate).toHaveBeenCalledTimes(1);
    expect(chatInstances()).toEqual([]);
  });
});
