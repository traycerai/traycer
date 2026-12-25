import { act, renderHook } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  reissueCheckedChatOpenExpectation,
  useChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
/** Every mounted tile here shows the answered owner of its chat's open (a later filing's tile shows the later owner). */
const laterOwnerInstances = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-tile-surface-owner")
  >()),
  readChatTileSurfaceOwner: (tile: { readonly instanceId: string }) =>
    laterOwnerInstances.has(tile.instanceId) ? "owner-2" : "owner-1",
}));

const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
const TAB = "tab-1";
const OTHER_TAB = "tab-2";

beforeEach(() => {
  laterOwnerInstances.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB, ADDRESS.epicId, "Task");
});

afterEach(() => {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function chatTile(instanceId: string, hostId: string): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: ADDRESS.chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId,
  });
}

/** Closes the tile `instanceId` wherever it sits on `tabId`'s canvas. */
function closeTile(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a canvas");
  for (const pane of collectPanes(canvas.root)) {
    if (!pane.tabInstanceIds.includes(instanceId)) continue;
    useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
    return;
  }
  throw new Error(`no open tile ${instanceId}`);
}

/**
 * A later expectation at the address: the first one's tile `inst-1` closes and
 * takes its entry, and another open installs a different one for a tile of its
 * own. Returns the later token.
 */
function installLaterExpectation(): string {
  laterOwnerInstances.add("inst-2");
  closeTile(TAB, "inst-1");
  useEpicCanvasStore
    .getState()
    .openTileInTab(TAB, chatTile("inst-2", "host-1"));
  installChatOpenExpectation(
    ADDRESS,
    { ...EXPECTED, ownerUserId: "owner-2" },
    "agt-public-1",
  );
  return tokenOf(ADDRESS);
}

function tokenOf(address: ChatOpenAddress): string {
  const entry = readChatOpenExpectation(address);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

describe("filing an open expectation", () => {
  it("keeps an equal entry and its token, so opening the same agent again does not resubscribe an open tile", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    installChatOpenExpectation(ADDRESS, { ...EXPECTED }, "agt-public-1");

    expect(tokenOf(ADDRESS)).toBe(first);
  });

  it("files an expectation unchecked", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
  });

  it("keeps the token and what was checked when an equal expectation is filed again", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);
    markChatOpenExpectationChecked(ADDRESS, first);

    installChatOpenExpectation(ADDRESS, { ...EXPECTED }, "agt-public-1");

    expect(tokenOf(ADDRESS)).toBe(first);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);
  });

  it("keys an expectation by task, chat and host, so another host's tile for the chat id holds none", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    expect(
      readChatOpenExpectation({ ...ADDRESS, hostId: "host-sibling" }),
    ).toBeNull();
    expect(
      readChatOpenExpectation({ ...ADDRESS, epicId: "task-2" }),
    ).toBeNull();
  });
});

describe("installing an open expectation for an open about to be placed", () => {
  it("files it unchecked when none is held, as after the tile that held it closed", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    closeTile(TAB, "inst-1");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();

    expect(
      installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1").kind,
    ).toBe("filed");

    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      expected: EXPECTED,
      askedText: "agt-public-1",
      checked: false,
    });
  });

  it("keeps an equal entry as it is: its token, its asked text and what was checked", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    const held = readChatOpenExpectation(ADDRESS);

    expect(
      installChatOpenExpectation(ADDRESS, { ...EXPECTED }, "another spelling"),
    ).toEqual({ kind: "joined", address: ADDRESS, token: tokenOf(ADDRESS) });

    expect(readChatOpenExpectation(ADDRESS)).toEqual(held);
    expect(held?.checked).toBe(true);
  });

  it("keeps an entry as it is when the same public id is installed in another letter case, and keeps the spelling it was filed with", () => {
    const filed = { ownerUserId: "owner-1", publicId: "agt-Abc" };
    installChatOpenExpectation(ADDRESS, filed, "agt-Abc");
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    const held = readChatOpenExpectation(ADDRESS);

    expect(
      installChatOpenExpectation(
        ADDRESS,
        { ...filed, publicId: "AGT-abc" },
        "AGT-abc",
      ),
    ).toEqual({ kind: "joined", address: ADDRESS, token: tokenOf(ADDRESS) });

    expect(readChatOpenExpectation(ADDRESS)).toEqual(held);
    expect(held).toMatchObject({
      expected: filed,
      askedText: "agt-Abc",
      checked: true,
    });
  });

  it.each([
    ["another owner", { ...EXPECTED, ownerUserId: "owner-2" }],
    ["another public id", { ...EXPECTED, publicId: "agt-public-2" }],
  ])("refuses, and changes nothing, when %s is held", (_name, installed) => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    const held = readChatOpenExpectation(ADDRESS);

    expect(
      installChatOpenExpectation(ADDRESS, installed, "agt-public-2"),
    ).toEqual({ kind: "refused" });

    expect(readChatOpenExpectation(ADDRESS)).toEqual(held);
  });
});

describe("marking an open expectation checked", () => {
  it("marks the expectation of that token, and tells its readers", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const { result } = renderHook(() => useChatOpenExpectation(ADDRESS));
    expect(result.current?.checked).toBe(false);

    act(() => {
      markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    });

    expect(result.current?.checked).toBe(true);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);
  });

  it("marks nothing for another token: an earlier expectation's open does not check a later one", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const earlier = tokenOf(ADDRESS);
    installLaterExpectation();

    markChatOpenExpectationChecked(ADDRESS, earlier);

    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
  });

  it("marks nothing for an address that holds no expectation", () => {
    markChatOpenExpectationChecked(ADDRESS, "expectation-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("keeps the mark when the expectation's tile stays open, and drops it with the entry when the last tile closes", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("reissuing a checked open expectation", () => {
  function fileChecked(): string {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const token = tokenOf(ADDRESS);
    markChatOpenExpectationChecked(ADDRESS, token);
    return token;
  }

  it("gives the entry a new token, keeping what it expects, what was asked and that it was checked, and tells its readers", () => {
    const first = fileChecked();
    const { result } = renderHook(() => useChatOpenExpectation(ADDRESS));
    expect(result.current?.token).toBe(first);

    act(() => {
      reissueCheckedChatOpenExpectation(ADDRESS, first);
    });

    expect(result.current?.token).not.toBe(first);
    expect(readChatOpenExpectation(ADDRESS)).toEqual({
      expected: EXPECTED,
      askedText: "agt-public-1",
      token: result.current?.token,
      checked: true,
    });
  });

  it("reissues an entry once: the old token no longer names it", () => {
    const first = fileChecked();
    reissueCheckedChatOpenExpectation(ADDRESS, first);
    const second = tokenOf(ADDRESS);

    reissueCheckedChatOpenExpectation(ADDRESS, first);

    expect(tokenOf(ADDRESS)).toBe(second);
  });

  it("does not reissue an unchecked expectation: a session pinned for its first check keeps the pin", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    reissueCheckedChatOpenExpectation(ADDRESS, first);

    expect(tokenOf(ADDRESS)).toBe(first);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
  });

  it("does not reissue for another token: a later expectation is not the one the closed session held", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    const earlier = fileChecked();
    const later = installLaterExpectation();
    markChatOpenExpectationChecked(ADDRESS, later);

    reissueCheckedChatOpenExpectation(ADDRESS, earlier);

    expect(tokenOf(ADDRESS)).toBe(later);
  });

  it("reissues nothing for an address that holds no expectation", () => {
    reissueCheckedChatOpenExpectation(ADDRESS, "expectation-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("keeps a reissued entry's tile bookkeeping: it is dropped when the last tile closes", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    reissueCheckedChatOpenExpectation(ADDRESS, fileChecked());
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("an open expectation while its tile is open", () => {
  it("is dropped when the last tile at its address closes, so a later ordinary open states nothing", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("is kept when one of two tiles at its address closes: the same task open in two tabs", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task again");
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile("inst-2", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
    closeTile(OTHER_TAB, "inst-2");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("is kept on a tab switch: the tile stays on its canvas while the active tab changes", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(OTHER_TAB, "task-2", "Other");
    useEpicCanvasStore.getState().setActiveTab(TAB);
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    useEpicCanvasStore.getState().setActiveTab(OTHER_TAB);
    useEpicCanvasStore.getState().setActiveTab(TAB);

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });

  it("waits for a tile not opened yet, and survives an unrelated canvas change meanwhile", () => {
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    useEpicCanvasStore.getState().openTileInTab(
      TAB,
      makeOpenableNodeRef({
        id: "another-chat",
        instanceId: "inst-other",
        type: "chat",
        name: "Another",
        hostId: "host-1",
      }),
    );
    closeTile(TAB, "inst-other");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });

  it("is dropped only at its own address: another host's tile closing leaves it", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-sibling", "host-sibling"));
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-sibling");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });
});

describe("an open expectation on the assistant's screen", () => {
  it("counts the bot's chat as drawn with another tile in front of it on the saved canvas", () => {
    const userId = "user-1";
    const assistantId = assistantTaskIdFor(userId);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: "Person", email: "person@example.test" },
        { userId, username: "Person" },
        [],
      );
    const session = newEmptyEpicSessionForUser(assistantId, "host-1", userId);
    session.handle.store.setState({
      chats: {
        allIds: [ADDRESS.chatId],
        byId: {
          [ADDRESS.chatId]: {
            ...chatProjection(ADDRESS.chatId, {
              userId,
              hostId: ADDRESS.hostId,
            }),
            chatKind: "bot",
          },
        },
      },
    });
    getOpenEpicRegistry().acquire(assistantId, () => session.handle);
    onTestFinished(() => {
      getOpenEpicRegistry().release(assistantId, "discard", null);
      useAuthStore.getState().setSignedOut();
    });
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB, assistantId, "Tracy");
    store.openTileInTab(OTHER_TAB, chatTile("inst-bot", ADDRESS.hostId));
    store.openTileInTab(
      OTHER_TAB,
      makeOpenableNodeRef({
        id: "spec-1",
        instanceId: "inst-spec",
        type: "spec",
        name: "Spec",
        hostId: ADDRESS.hostId,
      }),
    );

    // The chat's tile shows `owner-1`, so it stands in another owner's way.
    expect(
      installChatOpenExpectation(
        { ...ADDRESS, epicId: assistantId },
        { ...EXPECTED, ownerUserId: "owner-2" },
        "agt-public-1",
      ),
    ).toEqual({ kind: "refused" });
  });
});
