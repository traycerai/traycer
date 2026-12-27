/**
 * An open by reference carries the placement authority of one token. The
 * guarded placement re-reads it synchronously, so a token that is no longer
 * the one held at the address refuses the creation before anything publishes.
 */
import { act } from "@testing-library/react";
import { toast } from "sonner";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  deferOccupiedChatOpenExpectation,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  reissueCheckedChatOpenExpectation,
  subscribeChatOpenExpectations,
  type ChatOpenExpectationInstall,
} from "@/lib/chats/chat-open-expectations";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import {
  ADDRESS,
  B,
  EXPECTED,
  OTHER_TAB,
  OWNER_A,
  TAB,
  chatTile,
  chatTileOf,
  fileAt,
  openChatInstances,
  paneOf,
} from "@/lib/chats/__tests__/placement-fixtures";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { wasTileOpenRequested } from "../tile-open-provenance";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileIntent, type TileOpenIntent } from "../intent";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
  type OpenTileOptions,
} from "../open-tile";

/** Instances whose mounted body shows the answered owner. */
const mounted = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/chats/chat-tile-surface-owner")
    >();
  return {
    ...actual,
    readChatTileSurfaceOwner: (
      ...args: Parameters<typeof actual.readChatTileSurfaceOwner>
    ) =>
      mounted.has(args[0].instanceId)
        ? EXPECTED.ownerUserId
        : actual.readChatTileSurfaceOwner(...args),
  };
});

/**
 * Rejects (or fails) the ruling of a write that carries a deferred filing,
 * after the filing seated provisionally; every other write is ruled as usual.
 */
const filingRuling = vi.hoisted(() => ({
  mode: "pass" as "pass" | "refuse" | "throw",
}));
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    ...actual,
    ruleCanvasWritesWith: (
      rule: Parameters<typeof actual.ruleCanvasWritesWith>[0],
    ) =>
      actual.ruleCanvasWritesWith((previous, candidate, receipt) => {
        if (receipt?.filing !== undefined && filingRuling.mode === "refuse") {
          return "refused";
        }
        if (receipt?.filing !== undefined && filingRuling.mode === "throw") {
          throw new Error("the ruling failed");
        }
        return rule(previous, candidate, receipt);
      }),
  };
});

const layout = vi.hoisted(() => ({ twoTilesFit: false }));
vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => layout.twoTilesFit,
}));

const OPEN_OPTIONS: OpenTileOptions = {
  ...MANUAL_TILE_OPEN,
  provenance: "user",
};
const CREATED = "inst-created";
const ORDINARY = "inst-ordinary";
const REFUSED = "inst-refused-fresh";
const TAB_FOREIGN = "tab-foreign";
const TAB_ARRIVAL = "tab-arrival";
const FOREIGN = "inst-foreign";

/**
 * The authority of `token`: `isCurrent` alone reads the token, and `allows`
 * only checks the exact target (any placement the reducer reports here), so removing the guarded
 * `isCurrent` read turns a stale token into a created tile.
 */
function authorityOf(token: string): ChatPlacementAuthority {
  return {
    address: ADDRESS,
    token,
    isCurrent: () => readChatOpenExpectation(ADDRESS)?.token === token,
    allows: () => true,
  };
}

function openByReference(
  authority: ChatPlacementAuthority,
  instanceId: string,
): TileOpenIntent {
  return {
    ...tileIntent(
      chatTile(instanceId, null),
      { tabId: TAB },
      "explicit",
      "direct_ui",
    ),
    addressAuthority: authority,
  };
}

function panesOfTab() {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB];
  if (canvas === undefined) throw new Error("no canvas");
  return collectPanes(canvas.root);
}

/** The entry ends as a forfeit ends it: a tile of another owner arrives, then leaves. */
function retireHeldEntry(): void {
  const store = useEpicCanvasStore.getState();
  store.openTileInTab(TAB, chatTile(FOREIGN, OWNER_A));
  store.closeCanvasTab(TAB, paneOf(TAB, FOREIGN), FOREIGN);
}

/**
 * Runs `run` with the canvas store's persistence failing synchronously on each
 * write it publishes, restoring the storage afterwards. Returns how many writes
 * tried to persist, so a test can show the failure really was injected.
 */
function runWithFailingPersistence(run: () => void): number {
  const { persist } = useEpicCanvasStore;
  const original = persist.getOptions().storage;
  if (original === undefined) throw new Error("the store has no storage");
  let attempts = 0;
  const injected = new Error("storage quota exceeded");
  persist.setOptions({
    storage: {
      ...original,
      setItem: () => {
        attempts += 1;
        throw injected;
      },
    },
  });
  try {
    run();
  } catch (error) {
    // The publication still has to settle its filing and its ruling.
    if (error !== injected) throw error;
  } finally {
    persist.setOptions({ storage: original });
  }
  return attempts;
}

beforeEach(() => {
  layout.twoTilesFit = false;
  mounted.clear();
  filingRuling.mode = "pass";
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB, ADDRESS.epicId, "Task");
});

afterEach(() => {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a creation under a token that no longer holds the address", () => {
  it("is refused with nothing published when the entry is gone", () => {
    const t1 = fileAt(ADDRESS);
    const authority = authorityOf(t1);
    retireHeldEntry();
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    useEpicCanvasStore.getState().openTileInTab(TAB, chatTile(ORDINARY, null));

    const { placement } = openTileReportingPlacement(
      openByReference(authority, CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(openChatInstances()).toEqual([ORDINARY]);
  });

  it("is refused and leaves T2 and its tiles as they were when T2 now holds the address", () => {
    const t1 = fileAt(ADDRESS);
    const authority = authorityOf(t1);
    retireHeldEntry();
    const t2 = fileAt(ADDRESS);
    expect(t2).not.toBe(t1);
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTileOf(ORDINARY, OWNER_A, "chat-other"));
    const before = useEpicCanvasStore.getState().canvasByTabId[TAB];

    const { placement } = openTileReportingPlacement(
      openByReference(authority, CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(t2);
    expect(useEpicCanvasStore.getState().canvasByTabId[TAB]).toBe(before);
  });

  it("is refused when the token is swapped by the navigation callback of the same open", () => {
    const t1 = fileAt(ADDRESS);
    const authority = authorityOf(t1);
    let t2: string | null = null;

    const { placement } = openTileReportingPlacement(
      openByReference(authority, CREATED),
      (epicId, tabId, prepare, provenance) => {
        retireHeldEntry();
        t2 = fileAt(ADDRESS);
        return commitWithoutNavigation(epicId, tabId, prepare, provenance);
      },
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(openChatInstances()).toEqual([]);
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(t2);
  });

  it("does not let an ordinary write nested in the placement inherit the receipt", () => {
    const t1 = fileAt(ADDRESS);
    const authority = authorityOf(t1);

    openTileReportingPlacement(
      openByReference(authority, CREATED),
      (epicId, tabId, prepare, provenance) => {
        useEpicCanvasStore
          .getState()
          .openTileInTab(TAB, chatTile(ORDINARY, OWNER_A));
        return commitWithoutNavigation(epicId, tabId, prepare, provenance);
      },
      OPEN_OPTIONS,
    );

    expect(openChatInstances()).toContain(ORDINARY);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("a creation under the current token in a closed header tab", () => {
  it("is refused with nothing placed", () => {
    const authority = authorityOf(fileAt(ADDRESS));
    useEpicCanvasStore.setState((state) => ({
      openTabOrder: state.openTabOrder.filter((tabId) => tabId !== TAB),
    }));

    const { placement } = openTileReportingPlacement(
      openByReference(authority, CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(openChatInstances()).toEqual([]);
  });
});

describe("the store openers' placement receipt", () => {
  const OPENERS = [
    {
      opener: "the tab opener",
      open: (_paneId: string, authority: ChatPlacementAuthority) =>
        useEpicCanvasStore
          .getState()
          .placeTileInTabFromSource(TAB, chatTile(CREATED, null), "direct_ui", {
            preview: false,
            authority,
          }),
    },
    {
      opener: "the pane opener",
      open: (paneId: string, authority: ChatPlacementAuthority) =>
        useEpicCanvasStore
          .getState()
          .placeTileInPaneFromSource(TAB, paneId, chatTile(CREATED, null), {
            mode: "permanent",
            index: null,
            source: "direct_ui",
            authority,
          }),
    },
    {
      opener: "the split opener",
      open: (paneId: string, authority: ChatPlacementAuthority) =>
        useEpicCanvasStore
          .getState()
          .placeSplitPaneWithNode(TAB, paneId, "right", {
            node: chatTile(CREATED, null),
            authority,
          }),
    },
  ];

  it.each(OPENERS)(
    "is returned by $opener for the instance it created",
    ({ open }) => {
      useEpicCanvasStore.getState().openTileInTab(
        TAB,
        makeOpenableNodeRef({
          id: "spec-beside",
          instanceId: "inst-beside",
          type: "spec",
          name: "Spec",
          hostId: ADDRESS.hostId,
        }),
      );
      const token = fileAt(ADDRESS);

      const { placement, receipt } = open(
        paneOf(TAB, "inst-beside"),
        authorityOf(token),
      );

      if (placement.kind !== "created") throw new Error("nothing was created");
      expect(receipt).toMatchObject({
        address: ADDRESS,
        token,
        instanceId: placement.instanceId,
      });
    },
  );
});

describe("a refused creation under a stale token", () => {
  it("evicts no preview, focuses nothing and wakes no tile when the token goes stale inside the write", () => {
    const authority = authorityOf(fileAt(ADDRESS));
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTileOf(ORDINARY, null, "chat-other"));
    const paneId = paneOf(TAB, ORDINARY);
    store.restorePreviewInTab(TAB, paneId, ORDINARY);
    const write = vi.spyOn(
      useEpicCanvasStore.getState(),
      "placeTileInPaneFromSource",
    );

    const { target, placement } = openTileReportingPlacement(
      {
        ...openByReference(authority, CREATED),
        gesture: "single",
      },
      (epicId, tabId, prepare, provenance) => {
        retireHeldEntry();
        return commitWithoutNavigation(epicId, tabId, prepare, provenance);
      },
      OPEN_OPTIONS,
    );

    expect(write).toHaveBeenCalledTimes(1);
    expect(placement).toEqual({ kind: "authority-refused" });
    expect(target).toBeNull();
    expect(wasTileOpenRequested(CREATED)).toBe(false);
    const preview = panesOfTab().find((pane) => pane.id === paneId);
    expect(preview?.previewTabId).toBe(ORDINARY);
    expect(openChatInstances()).toEqual([ORDINARY]);
    expect(preview?.tabInstanceIds).toEqual([ORDINARY]);
  });

  it("is terminal for an explicit split whose token goes stale inside the write: one split attempt, no pane fallback", () => {
    const authority = authorityOf(fileAt(ADDRESS));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTileOf(ORDINARY, null, "chat-other"));
    const paneId = paneOf(TAB, ORDINARY);
    const store = useEpicCanvasStore.getState();
    const split = vi.spyOn(store, "placeSplitPaneWithNode");
    const fallback = vi.spyOn(store, "placeTileInPaneFromSource");

    const { placement } = openTileReportingPlacement(
      {
        ...openByReference(authority, CREATED),
        placement: { kind: "split", paneId, edge: "right" },
      },
      (epicId, tabId, prepare, provenance) => {
        retireHeldEntry();
        return commitWithoutNavigation(epicId, tabId, prepare, provenance);
      },
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(split).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(openChatInstances()).toEqual([ORDINARY]);
  });

  it("assigns no mobile secondary slot when the token goes stale inside the write, and the primary tile survives", () => {
    const authority = authorityOf(fileAt(ADDRESS));
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTileOf(ORDINARY, null, "chat-other"));
    layout.twoTilesFit = true;
    const live = useEpicCanvasStore.getState();
    const slots = live.mobileSecondaryTileByTabId;
    const place = live.placeTileInBackgroundTabFromSource;
    const write = vi
      .spyOn(live, "placeTileInBackgroundTabFromSource")
      .mockImplementation((...args) => {
        retireHeldEntry();
        return place(...args);
      });

    const { placement } = openTileReportingPlacement(
      openByReference(authority, CREATED),
      commitWithoutNavigation,
      {
        ...OPEN_OPTIONS,
        mobileTarget: { tabId: TAB, slot: "secondary" },
      },
    );

    expect(write).toHaveBeenCalledTimes(1);
    expect(placement).toEqual({ kind: "authority-refused" });
    expect(useEpicCanvasStore.getState().mobileSecondaryTileByTabId).toBe(
      slots,
    );
    expect(wasTileOpenRequested(CREATED)).toBe(false);
    expect(openChatInstances()).toEqual([ORDINARY]);
  });
});

describe("a creation under the current token", () => {
  it.each([undefined, "another-chat"])(
    "retires the minted member and expectation when a foreign chat with public ID %s arrives",
    (publicId) => {
      const authority = authorityOf(fileAt(ADDRESS));

      const { placement } = openTileReportingPlacement(
        openByReference(authority, CREATED),
        commitWithoutNavigation,
        OPEN_OPTIONS,
      );

      if (placement.kind !== "created") throw new Error("the open was refused");
      expect(openChatInstances()).toEqual([placement.instanceId]);

      const foreignChat = chatTile(FOREIGN, OWNER_A);
      if (foreignChat.type !== "chat") throw new Error("expected a chat tile");
      useEpicCanvasStore.getState().openTileInTab(TAB, {
        ...foreignChat,
        ...(publicId === undefined ? {} : { publicId }),
      });

      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(openChatInstances()).toEqual([FOREIGN]);
    },
  );
});

describe("an open under the held token that lands on its own member", () => {
  it("focuses the member under the exact authority, promotes its preview and creates nothing", () => {
    const authority = authorityOf(fileAt(ADDRESS));
    const first = openTileReportingPlacement(
      openByReference(authority, CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );
    if (first.placement.kind !== "created") throw new Error("not created");
    const member = first.placement.instanceId;
    const paneId = paneOf(TAB, member);
    useEpicCanvasStore.getState().restorePreviewInTab(TAB, paneId, member);
    const previewPane = () => panesOfTab().find((pane) => pane.id === paneId);
    expect(previewPane()?.previewTabId).toBe(member);

    const { placement } = openTileReportingPlacement(
      openByReference(authority, ORDINARY),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toMatchObject({
      kind: "focused-existing",
      instanceId: member,
    });
    expect(previewPane()?.previewTabId).toBeNull();
    expect(openChatInstances()).toEqual([member]);
  });
});

describe("an explicit split that cannot nest deeper", () => {
  it("falls back to a tab in that pane when the open carries no authority, as it always did", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(ORDINARY, null));
    let paneId = paneOf(TAB, ORDINARY);
    for (let depth = 0; depth < 8; depth += 1) {
      const node = makeOpenableNodeRef({
        id: `spec-${depth}`,
        instanceId: `inst-spec-${depth}`,
        type: "spec",
        name: "Spec",
        hostId: ADDRESS.hostId,
      });
      const split = store.splitPaneWithNode(
        TAB,
        paneId,
        depth % 2 === 0 ? "right" : "bottom",
        node,
      );
      if (split.kind !== "created") break;
      paneId = paneOf(TAB, node.instanceId);
    }
    const panesBefore = panesOfTab().length;

    const { placement } = openTileReportingPlacement(
      {
        ...tileIntent(
          chatTileOf(CREATED, null, "chat-other"),
          { tabId: TAB },
          "explicit",
          "direct_ui",
        ),
        placement: { kind: "split", paneId, edge: "bottom" },
      },
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    if (placement.kind !== "created") throw new Error("the open was refused");
    expect(paneOf(TAB, placement.instanceId)).toBe(paneId);
    expect(panesOfTab()).toHaveLength(panesBefore);
  });
});

describe("a fresh filing over a proven occupant in another header tab", () => {
  type Deferred = Extract<ChatOpenExpectationInstall, { kind: "deferred" }>;

  /** B is mounted and proven in OTHER_TAB; the open lands in TAB under a deferred filing. */
  function prepareDeferred(): Deferred {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task");
    store.openEpicTabWithId(TAB_FOREIGN, ADDRESS.epicId, "Task");
    store.openTileInTab(OTHER_TAB, chatTile(B, null));
    mounted.add(B);
    const prepared = deferOccupiedChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );
    if (prepared?.kind !== "deferred") throw new Error("not deferred");
    return prepared;
  }

  function deferredAuthority(prepared: Deferred): ChatPlacementAuthority {
    return chatPlacementAuthority({
      address: ADDRESS,
      token: null,
      ownerUserId: EXPECTED.ownerUserId,
      focusOnly: false,
      deferredFiling: prepared.filing,
      checkDestination: () => true,
    });
  }

  it("seats the token in the write that creates the tile: no reader sees the new instance without it", () => {
    const prepared = prepareDeferred();
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const observed: { instances: string[]; token: string | null }[] = [];
    const stop = useEpicCanvasStore.subscribe(() => {
      observed.push({
        instances: openChatInstances(),
        token: readChatOpenExpectation(ADDRESS)?.token ?? null,
      });
    });

    const { placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );
    stop();

    if (placement.kind !== "created") throw new Error("the open was refused");
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(prepared.filing.token);
    const withNew = observed.filter((seen) =>
      seen.instances.includes(placement.instanceId),
    );
    expect(withNew.length).toBeGreaterThan(0);
    for (const seen of withNew) expect(seen.token).toBe(prepared.filing.token);
  });

  it("lets one of two prepared filings seat: the second is refused and displaces nothing", () => {
    const first = prepareDeferred();
    const second = deferOccupiedChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );
    if (second?.kind !== "deferred") throw new Error("not deferred");
    const opened = openTileReportingPlacement(
      openByReference(deferredAuthority(first), CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );
    expect(opened.placement.kind).toBe("created");
    const instances = openChatInstances();

    const { placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(second), ORDINARY),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(first.filing.token);
    expect(second.filing.wasSeated()).toBe(false);
    expect(openChatInstances()).toEqual(instances);
  });

  it.each([
    {
      name: "a competing explicit token filed while navigation prepares",
      inject: (): string | null => {
        const install = installChatOpenExpectation(
          ADDRESS,
          EXPECTED,
          EXPECTED.publicId,
        );
        return install.kind === "filed" ? install.token : null;
      },
    },
    {
      name: "an unknown ordinary arrival at the address",
      inject: (): string | null => {
        useEpicCanvasStore
          .getState()
          .openTileInTab(TAB_FOREIGN, chatTile(ORDINARY, null));
        return null;
      },
    },
    {
      name: "a foreign-tagged ordinary arrival at the address",
      inject: (): string | null => {
        useEpicCanvasStore
          .getState()
          .openTileInTab(TAB_FOREIGN, chatTile(ORDINARY, OWNER_A));
        return null;
      },
    },
    {
      name: "B's proof invalidated before the prepare runs",
      inject: (): string | null => {
        mounted.delete(B);
        return null;
      },
    },
  ])("refuses with $name and leaves what stood as it was", ({ inject }) => {
    const prepared = prepareDeferred();
    let standing: string | null = null;
    let instancesAfterInject: string[] | null = null;

    const { target, placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), REFUSED),
      (epicId, tabId, prepare, provenance) => {
        standing = inject();
        instancesAfterInject = openChatInstances();
        return commitWithoutNavigation(epicId, tabId, prepare, provenance);
      },
      OPEN_OPTIONS,
    );

    expect(placement).toEqual({ kind: "authority-refused" });
    expect(target).toBeNull();
    expect(prepared.filing.wasSeated()).toBe(false);
    expect(readChatOpenExpectation(ADDRESS)?.token ?? null).toBe(standing);
    expect(openChatInstances()).toEqual(instancesAfterInject);
    expect(wasTileOpenRequested(REFUSED)).toBe(false);
  });

  it("seeds an ordinary matching arrival that was proven after the prepare as a member with the reducer's instance", () => {
    const prepared = prepareDeferred();
    const arrival = "inst-arrival";
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ARRIVAL, ADDRESS.epicId, "Task");
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ARRIVAL, chatTileOf(arrival, null, ADDRESS.chatId));
    mounted.add(arrival);

    const { placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );

    if (placement.kind !== "created") throw new Error("the open was refused");
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(prepared.filing.token);
    expect(openChatInstances()).toEqual(
      [B, arrival, placement.instanceId].sort(),
    );

    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_FOREIGN, chatTile(FOREIGN, OWNER_A));

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([FOREIGN]);
  });

  it.each(["refuse", "throw"] as const)(
    "rolls the provisional seat back when the ruling %ss after it: nothing is announced, published or woken",
    (mode) => {
      const prepared = prepareDeferred();
      const announced = vi.fn();
      const stop = subscribeChatOpenExpectations(announced);
      const before = useEpicCanvasStore.getState().canvasByTabId;
      filingRuling.mode = mode;
      const open = () =>
        openTileReportingPlacement(
          openByReference(deferredAuthority(prepared), REFUSED),
          commitWithoutNavigation,
          OPEN_OPTIONS,
        );

      if (mode === "throw") expect(open).toThrow("the ruling failed");
      else expect(open().placement).toEqual({ kind: "authority-refused" });
      stop();

      expect(announced).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(prepared.filing.wasSeated()).toBe(false);
      expect(useEpicCanvasStore.getState().canvasByTabId).toBe(before);
      expect(wasTileOpenRequested(REFUSED)).toBe(false);
    },
  );

  it("announces only the forfeit when a contradictory arrival lands from a synchronous canvas observer before the create's own announcement", () => {
    const prepared = prepareDeferred();
    const announced = vi.fn();
    const stop = subscribeChatOpenExpectations(announced);
    let injected = false;
    const unobserve = useEpicCanvasStore.subscribe(() => {
      if (
        injected ||
        readChatOpenExpectation(ADDRESS)?.token !== prepared.filing.token
      )
        return;
      injected = true;
      useEpicCanvasStore
        .getState()
        .openTileInTab(TAB_FOREIGN, chatTile(FOREIGN, OWNER_A));
    });

    openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );
    unobserve();
    stop();

    expect(injected).toBe(true);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(announced).toHaveBeenCalledTimes(1);
    expect(openChatInstances()).toEqual([FOREIGN]);
  });

  it("announces the seated filing exactly once even when persistence throws on the publication", () => {
    const prepared = prepareDeferred();
    const announced = vi.fn();
    const stop = subscribeChatOpenExpectations(announced);

    const attempts = runWithFailingPersistence(() => {
      openTileReportingPlacement(
        openByReference(deferredAuthority(prepared), CREATED),
        commitWithoutNavigation,
        OPEN_OPTIONS,
      );
    });
    stop();

    expect(attempts).toBeGreaterThan(0);
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(prepared.filing.token);
    expect(openChatInstances()).toHaveLength(2);
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it("still prunes and publishes a ruling-triggered forfeit exactly once, saying nothing, when persistence throws", () => {
    const prepared = prepareDeferred();
    const { placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), CREATED),
      commitWithoutNavigation,
      OPEN_OPTIONS,
    );
    if (placement.kind !== "created") throw new Error("the open was refused");
    const announced = vi.fn();
    const stop = subscribeChatOpenExpectations(announced);
    const notice = vi.spyOn(toast, "error").mockImplementation(() => "toast");

    const attempts = runWithFailingPersistence(() => {
      useEpicCanvasStore
        .getState()
        .openTileInTab(TAB_FOREIGN, chatTile(FOREIGN, OWNER_A));
    });
    stop();

    expect(attempts).toBeGreaterThan(0);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([FOREIGN]);
    expect(announced).toHaveBeenCalledTimes(1);
    expect(notice).not.toHaveBeenCalled();
    expect(isTileInstanceUnrestorable(placement.instanceId)).toBe(false);
  });

  it("refuses when B's real authenticated baseline is invalidated by a connection epoch move, with its snapshot still loaded", () => {
    const viewer = "user-test";
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: viewer, username: viewer },
        profile: { userId: viewer, userName: viewer, email: "u@example.com" },
      });
    });
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task");
    store.openTileInTab(OTHER_TAB, chatTile(B, null));
    mountLiveSurface({
      epicId: ADDRESS.epicId,
      chatId: ADDRESS.chatId,
      hostId: ADDRESS.hostId,
      instanceId: B,
      ownerTag: undefined,
      shownOwnerUserId: EXPECTED.ownerUserId,
      viewerUserId: viewer,
    });
    const prepared = deferOccupiedChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );
    if (prepared?.kind !== "deferred") throw new Error("not deferred");
    const handle = __getChatSessionRegistryForTests().peek(
      ADDRESS.epicId,
      { chatId: ADDRESS.chatId, tileInstanceId: B },
      ADDRESS.hostId,
    );
    if (handle === null) throw new Error("B's session is not registered");

    const { target, placement } = openTileReportingPlacement(
      openByReference(deferredAuthority(prepared), REFUSED),
      (epicId, tabId, prepare, provenance) => {
        // The prepare runs inside the same act as the epoch write, before
        // React can re-render the mounted body and retract its own proof.
        let committed: NestedFocusTarget | null = null;
        act(() => {
          handle.store.setState({
            connectionEpoch: handle.store.getState().connectionEpoch + 1,
          });
          committed = commitWithoutNavigation(
            epicId,
            tabId,
            prepare,
            provenance,
          );
        });
        return committed;
      },
      OPEN_OPTIONS,
    );

    expect(handle.store.getState().snapshotLoaded).toBe(true);
    expect(placement).toEqual({ kind: "authority-refused" });
    expect(target).toBeNull();
    expect(prepared.filing.wasSeated()).toBe(false);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([B]);
    expect(wasTileOpenRequested(REFUSED)).toBe(false);
  });
});

describe("an open by reference from the mobile secondary slot", () => {
  const OCCUPANT = "inst-occupant";
  const NEW_BACKGROUND = "inst-mobile-new";
  const STALE_BACKGROUND = "inst-mobile-stale";

  /** TAB is active with ORDINARY primary and a different chat already in the secondary slot. */
  function occupySecondary(): void {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTileOf(ORDINARY, null, "chat-other"));
    store.openTileInBackgroundTab(
      TAB,
      chatTileOf(OCCUPANT, null, "chat-occupant"),
    );
    store.setMobileSecondaryTile(TAB, {
      instanceId: OCCUPANT,
      transient: false,
    });
    store.setActiveTab(TAB);
    layout.twoTilesFit = true;
  }

  const fromSecondary: OpenTileOptions = {
    ...OPEN_OPTIONS,
    mobileTarget: { tabId: TAB, slot: "secondary" },
  };

  it("shows a created tile under a deferred filing in the secondary slot, wakes it, and keeps the primary", () => {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task");
    store.openTileInTab(OTHER_TAB, chatTile(B, null));
    mounted.add(B);
    const prepared = deferOccupiedChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );
    if (prepared?.kind !== "deferred") throw new Error("not deferred");
    occupySecondary();
    const authority = chatPlacementAuthority({
      address: ADDRESS,
      token: null,
      ownerUserId: EXPECTED.ownerUserId,
      focusOnly: false,
      deferredFiling: prepared.filing,
      checkDestination: () => true,
    });

    const { placement } = openTileReportingPlacement(
      openByReference(authority, NEW_BACKGROUND),
      commitWithoutNavigation,
      fromSecondary,
    );

    if (placement.kind !== "created") throw new Error("the open was refused");
    const state = useEpicCanvasStore.getState();
    expect(state.mobileSecondaryTileByTabId[TAB]?.instanceId).toBe(
      placement.instanceId,
    );
    expect(wasTileOpenRequested(placement.instanceId)).toBe(true);
    const canvas = state.canvasByTabId[TAB];
    expect(
      canvas === undefined ? null : selectMobileTile(canvas)?.ref.instanceId,
    ).toBe(ORDINARY);
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(prepared.filing.token);
  });

  it("keeps the old secondary slot and wakes nothing when the token is replaced between the create and the slot assignment", () => {
    occupySecondary();
    const first = fileAt(ADDRESS);
    const authority = authorityOf(first);
    let replacedWith: string | null = null;
    const stop = useEpicCanvasStore.subscribe((state) => {
      const created = Object.values(
        state.canvasByTabId[TAB]?.tilesByInstanceId ?? {},
      ).some((tile) => tile?.instanceId === STALE_BACKGROUND);
      if (!created || replacedWith !== null) return;
      expect(readChatOpenExpectation(ADDRESS)?.token).toBe(first);
      markChatOpenExpectationChecked(ADDRESS, first);
      reissueCheckedChatOpenExpectation(ADDRESS, first);
      replacedWith = readChatOpenExpectation(ADDRESS)?.token ?? null;
    });

    const { placement } = openTileReportingPlacement(
      openByReference(authority, STALE_BACKGROUND),
      commitWithoutNavigation,
      fromSecondary,
    );
    stop();

    expect(replacedWith).not.toBeNull();
    expect(replacedWith).not.toBe(first);
    expect(placement).toEqual({ kind: "authority-refused" });
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(replacedWith);
    const state = useEpicCanvasStore.getState();
    expect(state.mobileSecondaryTileByTabId[TAB]?.instanceId).toBe(OCCUPANT);
    expect(openChatInstances()).toContain(STALE_BACKGROUND);
    expect(wasTileOpenRequested(STALE_BACKGROUND)).toBe(false);
  });
});
