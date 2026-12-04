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
  readChatOpenExpectation,
  installChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { goBack } from "@/lib/commands/actions/history-navigation";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import {
  recoveryTiles,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useCloseRefusedAddressOpen } from "../use-close-refused-address-open";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};

/** The tile that observes the refusal in the hook-only tests. */
const OBSERVER_INSTANCE = "observer-tile";

const toastError = vi.spyOn(toast, "error");

beforeEach(() => {
  toastError.mockClear();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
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

/** Opens the chat at `ADDRESS` as a tile of the header tab `tabId`, opening that tab for the task first. */
function openChatTile(tabId: string, instanceId: string): void {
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
  close: () => void,
  held: boolean,
): { readonly rerender: (next: FatalErrorDetails | null) => void } {
  return mountObservedBy(OBSERVER_INSTANCE, fatalClose, close, held);
}

/** `mount`, for the tile `instanceId` observing the close. */
function mountObservedBy(
  instanceId: string,
  fatalClose: FatalErrorDetails | null,
  close: () => void,
  held: boolean,
): { readonly rerender: (next: FatalErrorDetails | null) => void } {
  const view = renderHook(
    (props: { readonly fatalClose: FatalErrorDetails | null }) =>
      useCloseRefusedAddressOpen({
        address: ADDRESS,
        instanceId,
        expectation: held ? readChatOpenExpectation(ADDRESS) : null,
        fatalClose: props.fatalClose,
        close,
      }),
    { initialProps: { fatalClose } },
  );
  return {
    rerender: (next) => {
      view.rerender({ fatalClose: next });
    },
  };
}

describe("a tile opened by address whose open the serving host refused", () => {
  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, "This agent could not be identified"],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, "Couldn't check this agent"],
  ])(
    "closes the tab, says why once, and the entry goes with the last tile at the address for %s",
    (code, notice) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      // Closing first: the expectation must still be held when the tab closes,
      // or the rebuilt session would open the chat the host just refused.
      let heldWhenClosed: unknown = "unread";
      const close = vi.fn(() => {
        heldWhenClosed = readChatOpenExpectation(ADDRESS);
        closeOwnTile("tab-1", "inst-1");
      });

      mount(fatal(code, null), close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(heldWhenClosed).not.toBeNull();
      expect(chatInstances()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError.mock.calls[0]?.[0]).toBe(notice);
    },
  );

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "closes the tab for %s once the expectation is checked too",
    (code) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      checkExpectation();
      const close = vi.fn(() => {
        closeOwnTile("tab-1", "inst-1");
      });

      mount(fatal(code, null), close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
    },
  );

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "never reissues for %s, whatever line the close names for chat.subscribe",
    (code) => {
      openChatTile("tab-1", "inst-1");
      fileExpectation();
      checkExpectation();
      const before = tokenHeld();

      mount(
        fatal(code, [methodAt("chat.subscribe", { major: 1, minor: 48 })]),
        vi.fn(() => {
          closeOwnTile("tab-1", "inst-1");
        }),
        true,
      );

      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(before).not.toBeNull();
    },
  );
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
    useEpicCanvasStore.getState().openTileInPane(
      "tab-x",
      second.id,
      makeOpenableNodeRef({
        id: ADDRESS.chatId,
        instanceId: "inst-background",
        type: "chat",
        name: "Fix the build",
        hostId: ADDRESS.hostId,
      }),
      { mode: "background", index: null },
    );
    openChatTile("tab-y", "inst-other-header-tab");
    useEpicCanvasStore.getState().setActiveTab("tab-x");
  }

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "leaves no tile at the address, in any pane or header tab, says why once, and drops the entry, for %s on the foreground session",
    (code) => {
      openInThreePlaces();
      fileExpectation();
      // The pane open minted the background tile's own instance id.
      expect(
        chatInstances()
          .map(([tabId]) => tabId)
          .sort(),
      ).toEqual(["tab-x", "tab-x", "tab-y"]);

      mount(
        fatal(code, null),
        vi.fn(() => {
          closeOwnTile("tab-x", "inst-foreground");
        }),
        true,
      );

      // Nothing at the address is left to be activated later: a tile that
      // stayed in a background tab would rebuild the session with no
      // expectation and open the chat the host refused.
      expect(chatInstances()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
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

    mount(
      fatal(CHAT_EXPECTATION_MISMATCH_CODE, null),
      vi.fn(() => {
        closeOwnTile("tab-x", "inst-foreground");
      }),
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
    openChatTile("tab-x", "inst-2");
    installChatOpenExpectation(
      ADDRESS,
      { ownerUserId: "owner-2", publicId: "agt-public-2" },
      "agt-public-2",
    );
    const replacement = readChatOpenExpectation(ADDRESS);
    expect(replacement?.token).not.toBe(refused?.token);
    const close = vi.fn();

    renderHook(() =>
      useCloseRefusedAddressOpen({
        address: ADDRESS,
        instanceId: OBSERVER_INSTANCE,
        expectation: refused,
        fatalClose: fatal(CHAT_EXPECTATION_MISMATCH_CODE, null),
        close,
      }),
    );

    expect(close).not.toHaveBeenCalled();
    expect(chatInstances()).toEqual([["tab-x", "inst-2"]]);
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
        const close = vi.fn();

        mount(incompatibleAt(line), close, true);

        expect(close).not.toHaveBeenCalled();
        expect(tokenHeld()).toBe(token);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("keeps the expectation when the incompatible method is another one, even at a line below 1.49", () => {
      const token = hold();
      const close = vi.fn();

      mount(
        fatal("INCOMPATIBLE", [methodAt("chat.send", { major: 1, minor: 3 })]),
        close,
        true,
      );

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when it lists no incompatible method at all", () => {
      const token = hold();
      const close = vi.fn();

      mount(fatal("INCOMPATIBLE", null), close, true);

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when chat.subscribe's line is at 1.49 or later", () => {
      const token = hold();
      const close = vi.fn();

      mount(incompatibleAt({ major: 1, minor: 49 }), close, true);

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("reads every listed method, and takes only chat.subscribe's line", () => {
      const token = hold();

      mount(
        fatal("INCOMPATIBLE", [
          methodAt("chat.send", { major: 1, minor: 3 }),
          methodAt("chat.subscribe", { major: 2, minor: 0 }),
        ]),
        vi.fn(),
        true,
      );

      expect(tokenHeld()).toBe(token);
    });
  });

  it("an unchecked expectation is kept as it is for a line verified below 1.49: nothing closes, nothing is said, nothing is reissued", () => {
    fileExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, true);

    expect(close).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues a checked expectation, with no close and no notice, for a line verified below 1.49", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, true);

    const after = readChatOpenExpectation(ADDRESS);
    expect(after).not.toBeNull();
    expect(after?.token).not.toBe(token);
    expect(after?.checked).toBe(true);
    expect(after?.expected).toEqual({
      ownerUserId: "owner-1",
      publicId: "agt-public-1",
    });
    expect(close).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues for the lowest minor on major 1 as well", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();

    mount(incompatibleAt({ major: 1, minor: 0 }), vi.fn(), true);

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
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, false);
    mount(fatal(code, null), close, false);

    expect(close).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a fatal close that is not a refusal of the expectation", () => {
    fileExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(fatal("SOME_OTHER_FATAL", null), close, true);

    expect(close).not.toHaveBeenCalled();
    expect(tokenHeld()).toBe(token);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing while the session has not closed", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(null, close, true);

    expect(close).not.toHaveBeenCalled();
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
    readonly background: string;
  } {
    openChatTile("tab-x", "inst-older");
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
    openChatTile("tab-x", "inst-foreground");
    const store = useEpicCanvasStore.getState();
    const canvas = store.canvasByTabId["tab-x"];
    const first =
      canvas === undefined ? undefined : collectPanes(canvas.root)[0];
    if (first === undefined) throw new Error("tab-x has no pane");
    const second = store.splitPaneEmptyRightInTab("tab-x", first.id);
    if (second === null) throw new Error("the split made no second pane");
    store.openTileInPane(
      "tab-x",
      second,
      makeOpenableNodeRef({
        id: ADDRESS.chatId,
        instanceId: "inst-background",
        type: "chat",
        name: "Fix the build",
        hostId: ADDRESS.hostId,
      }),
      { mode: "background", index: null },
    );
    const background = chatInstances().find(
      ([, instanceId]) =>
        instanceId !== "inst-foreground" && instanceId !== "inst-older",
    );
    if (background === undefined) throw new Error("no background tile");
    if (entry === "checked") checkExpectation();
    useEpicCanvasStore.getState().setActiveTab("tab-x");
    return { background: background[1] };
  }

  function refuseOnTheForegroundSession(): void {
    mountObservedBy(
      "inst-foreground",
      refusal,
      vi.fn(() => {
        closeOwnTile("tab-x", "inst-foreground");
      }),
      true,
    );
  }

  it.each(
    ENTRY_STATES.flatMap((entry) => [
      [entry, "the tile that observed the refusal", "inst-foreground"] as const,
      [entry, "a background tile at the address", "background"] as const,
    ]),
  )(
    "with the expectation %s, keeps no Back/Forward payload for %s: Back finds nothing and the instance does not come back",
    async (entry, _name, which) => {
      const { background } = openRefusedAddress(entry);
      const refused = which === "background" ? background : which;

      refuseOnTheForegroundSession();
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

      refuseOnTheForegroundSession();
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
      seedActiveEpicTabInTabsStore("tab-z");
      expect(
        tabCommandCoordinator.closeRefAfterConfirmed({
          kind: "epic",
          id: "tab-z",
        }),
      ).toBe(true);
      expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
        "inst-in-a-closed-tab",
      ]);

      refuseOnTheForegroundSession();
      await settled();

      expect(recoveryTiles()).toEqual([]);
    },
  );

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
    seedActiveEpicTabInTabsStore("tab-z");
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
      refuseOnTheForegroundSession();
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

  it.each(ENTRY_STATES)(
    "with the expectation %s, keeps the payload of an older instance of the chat closed before the open: Back still brings it back",
    async (entry) => {
      openRefusedAddress(entry);

      refuseOnTheForegroundSession();
      await settled();

      expect(closedChatPayloads()).toEqual([["tab-x", "inst-older"]]);
      stepBackOnto("tab-x", "inst-older");
      expect(chatInstances()).toEqual([["tab-x", "inst-older"]]);
    },
  );
});
