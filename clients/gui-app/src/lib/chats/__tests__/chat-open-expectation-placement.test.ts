/**
 * Ordinary arrivals at the address of a held open expectation, as a set. Real
 * canvas, tab and recovery stores, the real expectation module and the real
 * desktop projection; only the mounted-surface evidence is fed by the test.
 * Exact members are the ones whose surface showed the answered owner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { toast } from "sonner";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  readChatOpenExpectation,
  reissueCheckedChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { epicCanvasKey } from "@/lib/persist";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import {
  applyEpicCanvasDesktopProjection,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import {
  A,
  ADDRESS,
  B,
  EXPECTED,
  OTHER_TAB,
  OWNER_A,
  TAB,
  chatInstances,
  chatTile,
  chatTileOf,
  desktopWith,
  echoSnapshot,
  fileB,
  openChatInstances,
  paneOf,
} from "./placement-fixtures";

const OWNER_B = EXPECTED.ownerUserId;
const B2 = "inst-held-2";
const S = "inst-shared";
const U = "inst-unknown";
const H = "inst-historical";
const TAB_A = "tab-a";
const TAB_U = "tab-u";
const TAB_H = "tab-h";
const TAB_S = "tab-s";

/** Instances whose mounted body shows the answered owner when the entry is filed. */
const mounted = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-tile-surface-owner")
  >()),
  readChatTileSurfaceOwner: (tile: { readonly instanceId: string }) =>
    mounted.has(tile.instanceId) ? "owner-1" : null,
}));

const seen: { chatInstances: string[]; held: boolean }[] = [];
let observing = false;
useEpicCanvasStore.subscribe((state) => {
  if (!observing) return;
  seen.push({
    chatInstances: chatInstances(state),
    held: readChatOpenExpectation(ADDRESS) !== null,
  });
});

let toastError!: MockInstance<typeof toast.error>;
let bridgeCanvases: string[] = [];

function setBaseline(): void {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  for (const tab of [TAB, OTHER_TAB, TAB_A, TAB_U, TAB_H, TAB_S]) {
    store.openEpicTabWithId(tab, ADDRESS.epicId, "Task");
  }
}

function useBridge(): void {
  bridgeCanvases = [];
  setEpicCanvasDesktopProjectionBridge({
    update: (patch) => {
      bridgeCanvases.push(JSON.stringify(patch.canvasByTabId));
      return Promise.resolve();
    },
    readPendingLocalCanvases: () => new Map(),
    reconcileCanvases: (_incoming, correction) => {
      if (Object.keys(correction).length === 0) return;
      bridgeCanvases.push(JSON.stringify(correction));
    },
    flush: () => Promise.resolve(),
    dispose: () => undefined,
  });
}

/** Builds what the desktop sends by real actions, then returns the store to the baseline. */
function capture(build: () => void): DesktopPerWindowSnapshot {
  build();
  const snapshot = echoSnapshot();
  setBaseline();
  return snapshot;
}

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  toastError = vi.spyOn(toast, "error").mockImplementation(() => "toast");
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  mounted.clear();
  seen.length = 0;
  observing = false;
  setBaseline();
});

afterEach(() => {
  setEpicCanvasDesktopProjectionBridge(null);
  vi.restoreAllMocks();
  window.localStorage.clear();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("several ordinary arrivals in one desktop snapshot while an entry is held", () => {
  describe.each([false, true])("with the entry checked: %s", (checked) => {
    it("keeps every ordinary arrival, retires exactly the entry's members, and no reader sees an arrival under it", () => {
      useBridge();
      const snapshot = capture(() => {
        const store = useEpicCanvasStore.getState();
        store.openTileInTab(TAB, chatTile(B, null));
        store.openTileInTab(OTHER_TAB, chatTile(B2, null));
        store.openTileInTab(TAB_A, chatTile(A, OWNER_A));
        store.openTileInTab(TAB_U, chatTile(U, null));
        store.openTileInTab(TAB_H, chatTile(H, null));
      });
      const store = useEpicCanvasStore.getState();
      store.openTileInTab(TAB, chatTile(B, null));
      store.openTileInTab(OTHER_TAB, chatTile(B2, null));
      store.openTileInTab(TAB_H, chatTile(H, null));
      mounted.add(B).add(B2).add(H);
      fileB(checked);
      // H was admitted under the entry, then closed: it is history, not a member.
      store.closeCanvasTab(TAB_H, paneOf(TAB_H, H), H);
      mounted.delete(H);
      const sentBefore = bridgeCanvases.length;
      observing = true;

      applyEpicCanvasDesktopProjection(snapshot);

      observing = false;
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(openChatInstances()).toEqual([A, H, U].sort());
      expect(seen.length).toBeGreaterThan(0);
      for (const observed of seen) {
        const arrivals = observed.chatInstances.filter((id) =>
          [A, U, H].includes(id),
        );
        const members = observed.chatInstances.filter((id) =>
          [B, B2].includes(id),
        );
        expect(arrivals.length > 0 && members.length > 0).toBe(false);
        expect(observed.held && arrivals.length > 0).toBe(false);
      }
      const closed = useEpicCanvasStore.getState().closedTilePayloadsByTabId;
      for (const tab of [TAB, OTHER_TAB]) {
        expect(Object.keys(closed[tab] ?? {})).not.toContain(B);
      }
      expect(
        JSON.stringify(useTabRecoveryHistory.getState().entries),
      ).not.toContain(B);
      for (const id of [A, U, H]) {
        expect(isTileInstanceUnrestorable(id)).toBe(false);
      }
      const sent = bridgeCanvases.slice(sentBefore).join();
      expect(sent).not.toContain(`"${B}"`);
      expect(sent).not.toContain(`"${B2}"`);
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a tile retagged to another owner at the same address and instance", () => {
  it("is an arrival: it survives under its new tag and the entry's other member retires", () => {
    useBridge();
    const snapshot = capture(() => {
      const store = useEpicCanvasStore.getState();
      store.openTileInTab(TAB, chatTile(B, null));
      store.openTileInTab(TAB_S, chatTile(S, OWNER_A));
    });
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    store.openTileInTab(TAB_S, chatTile(S, OWNER_B));
    mounted.add(B).add(S);
    fileB(false);
    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();

    applyEpicCanvasDesktopProjection(snapshot);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([S]);
    const tile =
      useEpicCanvasStore.getState().canvasByTabId[TAB_S]?.tilesByInstanceId[S];
    expect(tile?.type === "chat" ? tile.ownerUserId : undefined).toBe(OWNER_A);
  });
});

describe("an admitted member moved to another pane with the same tag", () => {
  it("is the same occurrence: the entry is kept though its mounted proof is gone", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, OWNER_B));
    store.openTileInTab(
      TAB,
      chatTile("inst-bystander", null) /* second tile keeps the first pane */,
    );
    mounted.add(B);
    fileB(false);
    mounted.delete(B);

    store.splitPaneWithTab(TAB, {
      sourcePaneId: paneOf(TAB, B),
      tabId: B,
      targetPaneId: paneOf(TAB, B),
      position: "right",
    });

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
    expect(openChatInstances()).toContain(B);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a copy of a member tagged with the entry's owner", () => {
  it("is an ordinary arrival, not a member: the copy survives and the entry's tile retires with it", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, OWNER_B));
    mounted.add(B);
    fileB(false);

    const copyTab = store.duplicateTab(TAB);

    if (copyTab === null) throw new Error("the tab was not duplicated");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const copies = Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[copyTab]?.tilesByInstanceId ??
        {},
    );
    expect(copies).toHaveLength(1);
    expect(openChatInstances()).toEqual(copies);
  });
});

describe("a closed tile restored after the entry was forfeited", () => {
  it("is an ordinary arrival: it survives and takes nothing with it", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    mounted.add(B);
    fileB(false);
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    store.openTileInTab(TAB_H, chatTile(H, null));
    store.closeCanvasTab(TAB_H, paneOf(TAB_H, H), H);

    store.restoreClosedTilePreview(TAB_H, null, chatTile(H, null));

    expect(openChatInstances()).toEqual([A, H].sort());
  });
});

describe("a local edit pending in the desktop write queue while a snapshot retires the entry's members", () => {
  const LOCAL = "inst-local";
  const REMOTE = "inst-remote";
  type Where = "debounced" | "unrelated store change" | "in flight";

  /** B (TAB) and B2 (OTHER_TAB) are the members; the incoming layout carries both beside a foreign tile. */
  function baselineAndIncoming() {
    const incoming = capture(() => {
      const store = useEpicCanvasStore.getState();
      store.openTileInTab(TAB, chatTile(B, null));
      store.openTileInTab(TAB, chatTileOf(REMOTE, null, "chat-remote"));
      store.openTileInTab(OTHER_TAB, chatTile(B2, null));
      store.openTileInTab(TAB_A, chatTile(A, OWNER_A));
    });
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    store.openTileInTab(OTHER_TAB, chatTile(B2, null));
    mounted.add(B).add(B2);
    fileB(false);
    return incoming;
  }

  function tilesOf(tabId: string): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
  }

  it.each<Where>(["debounced", "unrelated store change", "in flight"])(
    "keeps the local winner on the overlapping tab and filters the members from both tabs, saved and reloaded (%s)",
    async (where) => {
      vi.useFakeTimers();
      const incoming = baselineAndIncoming();
      const desktop = desktopWith(echoSnapshot());
      try {
        const store = useEpicCanvasStore.getState();
        store.openTileInTab(TAB, chatTileOf(LOCAL, null, "chat-local"));
        const held = desktop.holdNextWrite();
        try {
          if (where === "in flight") {
            void desktop.bridge.flush();
            await held.started;
          }

          desktop.receive({ ...incoming, revision: 16 });
          if (where === "unrelated store change") {
            useEpicCanvasStore
              .getState()
              .openTileInTab(
                TAB_H,
                chatTileOf("inst-unrelated", null, "chat-unrelated"),
              );
          }

          expect(readChatOpenExpectation(ADDRESS)).toBeNull();
          expect(tilesOf(TAB)).toContain(LOCAL);
          expect(tilesOf(TAB)).not.toContain(B);
          expect(tilesOf(TAB)).not.toContain(REMOTE);
          expect(tilesOf(OTHER_TAB)).not.toContain(B2);
          expect(openChatInstances()).toContain(A);
        } finally {
          held.release();
        }
        await desktop.bridge.flush();

        expect(desktop.savedInstances(TAB)).toContain(LOCAL);
        expect(desktop.savedInstances(TAB)).not.toContain(REMOTE);
        for (const tab of [TAB, OTHER_TAB]) {
          expect(desktop.savedInstances(tab)).not.toContain(B);
          expect(desktop.savedInstances(tab)).not.toContain(B2);
        }
        expect(desktop.savedInstances(TAB_A)).toContain(A);

        setEpicCanvasDesktopProjectionBridge(null);
        setBaseline();
        applyEpicCanvasDesktopProjection(desktop.saved());
        expect(tilesOf(TAB)).toContain(LOCAL);
        expect(tilesOf(TAB)).not.toContain(REMOTE);
        expect(tilesOf(TAB_A)).toContain(A);
        expect(openChatInstances()).not.toContain(B);
        expect(openChatInstances()).not.toContain(B2);
        expect(openChatInstances()).toContain(A);
      } finally {
        desktop.bridge.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("does not bring the members back to a tab whose canvas was deleted locally", async () => {
    vi.useFakeTimers();
    const incoming = baselineAndIncoming();
    const desktop = desktopWith(echoSnapshot());
    try {
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: Object.fromEntries(
          Object.entries(state.canvasByTabId).filter(([id]) => id !== TAB),
        ),
      }));

      desktop.receive({ ...incoming, revision: 16 });
      await desktop.bridge.flush();

      expect(tilesOf(TAB)).not.toContain(B);
      expect(desktop.saved().canvasByTabId[TAB]).toBeUndefined();
      expect(desktop.savedInstances(OTHER_TAB)).not.toContain(B2);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });
});

describe("a hidden preserved tab holding a foreign-tagged tile at the address", () => {
  const OTHER_TASK_TAB = "tab-other-task";

  /** A is hidden with its canvas preserved; B's entry is filed by reference in TAB; returns B's instance id. */
  function holdBInTabBesideHiddenA(): string {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    store.setActiveTab(OTHER_TAB);
    store.closeTab(OTHER_TAB);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(OTHER_TAB);
    const install = installChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );
    if (install.kind !== "filed") throw new Error("the filing was refused");
    const { placement } = openTileReportingPlacement(
      {
        ...tileIntent(
          chatTile(B, null),
          { tabId: TAB },
          "explicit",
          "direct_ui",
        ),
        addressAuthority: chatPlacementAuthority({
          address: ADDRESS,
          token: install.token,
          ownerUserId: EXPECTED.ownerUserId,
          focusOnly: false,
          checkDestination: () => true,
        }),
      },
      commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    if (placement.kind !== "created") throw new Error("the open was refused");
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(install.token);
    return placement.instanceId;
  }

  it.each([
    {
      name: "setActiveTab",
      reveal: () => useEpicCanvasStore.getState().setActiveTab(OTHER_TAB),
    },
    {
      name: "openEpicTabInBackground",
      reveal: () => {
        // The hidden header is the task's recent tab and nothing of the task is active.
        const store = useEpicCanvasStore.getState();
        store.openEpicTabWithId(OTHER_TASK_TAB, "task-2", "Other");
        useEpicCanvasStore.setState((state) => ({
          mostRecentTabIdByEpicId: {
            ...state.mostRecentTabIdByEpicId,
            [ADDRESS.epicId]: OTHER_TAB,
          },
        }));
        expect(
          useEpicCanvasStore
            .getState()
            .openEpicTabInBackground(ADDRESS.epicId, undefined),
        ).toBe(OTHER_TAB);
      },
    },
  ])(
    "wins over the entry's tile in the reveal write itself, by $name",
    ({ reveal }) => {
      const bInstance = holdBInTabBesideHiddenA();
      const hiddenCanvas =
        useEpicCanvasStore.getState().canvasByTabId[OTHER_TAB];
      const heldCanvas = useEpicCanvasStore.getState().canvasByTabId[TAB];
      const observed: {
        instances: string[];
        held: boolean;
        revealed: boolean;
      }[] = [];
      const stop = useEpicCanvasStore.subscribe((state) => {
        observed.push({
          instances: chatInstances(state),
          held: readChatOpenExpectation(ADDRESS) !== null,
          revealed: state.openTabOrder.includes(OTHER_TAB),
        });
      });

      reveal();
      stop();

      const reveals = observed.filter((seen) => seen.revealed);
      expect(reveals[0]).toEqual({
        instances: [A],
        held: false,
        revealed: true,
      });
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(openChatInstances()).toEqual([A]);
      expect(openChatInstances()).not.toContain(bInstance);
      const after = useEpicCanvasStore.getState();
      expect(after.canvasByTabId[OTHER_TAB]).toBe(hiddenCanvas);
      expect(after.canvasByTabId[TAB]).not.toBe(heldCanvas);
    },
  );

  it("refuses to file the entry while the same tile sits in a tab that is still open in the background", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(OTHER_TAB);

    const install = installChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      EXPECTED.publicId,
    );

    expect(install.kind).toBe("refused");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("ends an unchecked entry when the header holding its last open member closes", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    mounted.add(B);
    fileB(false);

    store.closeTab(TAB);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("an admitted header hidden while a sibling stays open under a checked entry", () => {
  /** B (TAB) and B2 (OTHER_TAB) are admitted under one checked token; B2's header is then hidden. */
  function holdTwoAdmittedHeaders(b2Tag: string | null): string {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    store.openTileInTab(OTHER_TAB, chatTile(B2, b2Tag));
    mounted.add(B).add(B2);
    const token = fileB(true);
    store.closeTab(OTHER_TAB);
    // The hidden body is mounted nowhere: it proves nothing on its own.
    mounted.delete(B2);
    return token;
  }

  function reveal(): void {
    useEpicCanvasStore.getState().setActiveTab(OTHER_TAB);
  }

  it("keeps the exact original member on reveal, with its sibling and the token", () => {
    const token = holdTwoAdmittedHeaders(null);
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);

    reveal();

    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    expect(openChatInstances()).toEqual([B, B2].sort());
    const returned =
      useEpicCanvasStore.getState().canvasByTabId[OTHER_TAB]?.tilesByInstanceId[
        B2
      ];
    expect(returned?.type === "chat" ? returned.ownerUserId : "other").toBe(
      undefined,
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("treats a member retagged to the matching owner while hidden as an ordinary arrival: the sibling retires and the token clears", () => {
    holdTwoAdmittedHeaders(null);
    useEpicCanvasStore.setState((state) => {
      const canvas = state.canvasByTabId[OTHER_TAB];
      const tile = canvas?.tilesByInstanceId[B2];
      if (canvas === undefined || tile?.type !== "chat") {
        throw new Error("the hidden member is missing");
      }
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [OTHER_TAB]: {
            ...canvas,
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              [B2]: { ...tile, ownerUserId: OWNER_B },
            },
          },
        },
      };
    });
    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();

    reveal();

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([B2]);
  });

  it("treats a returning member as ordinary when the token was reissued while it was hidden: the sibling retires despite a matching tag and id", () => {
    const token = holdTwoAdmittedHeaders(OWNER_B);
    reissueCheckedChatOpenExpectation(ADDRESS, token);
    const reissued = readChatOpenExpectation(ADDRESS)?.token;
    expect(reissued).not.toBe(token);

    reveal();

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([B2]);
  });
});
