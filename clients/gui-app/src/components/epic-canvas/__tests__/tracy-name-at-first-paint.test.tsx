import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstCanvasFallback } from "../first-canvas-fallback";
import { ScopeContext } from "../first-chat-pending";
import { MobileCurrentTileBar } from "../mobile/mobile-current-tile-bar";
import { LONG_PRESS_MS } from "@/hooks/ui/use-long-press";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import { markRenameInFlight } from "@/stores/epics/open-epic/rename-in-flight";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => true,
  isMobileViewport: () => true,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));
// Stands in for the chat body, which this suite never mounts.
vi.mock(import("@/lib/chats/chat-tile-surface-owner"), async (original) => ({
  ...(await original()),
  readChatTileSurfaceOwner: () => "user-1",
}));
const session = vi.hoisted(() => ({
  handle: null as OpenedStoreForTest | null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => session.handle,
  useOpenEpicHandle: () => session.handle,
}));
const OWN_TASK = assistantTaskIdFor("user-1");
const OTHER_TASK = assistantTaskIdFor("user-2");
const SURFACES = ["fallback", "bar"] as const;
type Surface = (typeof SURFACES)[number] | "header";
function chatTile(name: string, kind: "bot" | "agent"): EpicCanvasTileRef {
  return {
    id: "chat-1",
    instanceId: "inst-1",
    type: "chat",
    name,
    hostId: "host-A",
    chatMark: kind === "bot" ? { kind, appearance: null } : { kind },
  };
}
function handle(): OpenedStoreForTest {
  if (session.handle === null) throw new Error("no session");
  return session.handle;
}
function savedName(): string | undefined {
  return useEpicCanvasStore.getState().canvasByTabId["tab-1"]
    ?.tilesByInstanceId["inst-1"]?.name;
}

function show(surface: Surface, epicId: string, tile: EpicCanvasTileRef): void {
  const canvas = useEpicCanvasStore.getState();
  canvas.openEpicTabWithId("tab-1", epicId, "Task");
  // The fixed chat pane, without which the assistant's task draws a skeleton.
  canvas.fixChatPaneInTab("tab-1", tile, () => true);
  const scope = {
    strips: new Map(),
    epicId,
    tabId: "tab-1",
    initial: true,
    selections: new Map<string, string | null>(),
    mounted: () => undefined,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      {surface !== "fallback" ? (
        <MobileCurrentTileBar
          epicId={epicId}
          tabId="tab-1"
          tile={tile}
          inHeader={surface === "header"}
          onSwitch={null}
          onLeadingSlotElement={undefined}
          trailing={null}
        />
      ) : (
        <ScopeContext value={scope}>
          <FirstCanvasFallback />
        </ScopeContext>
      )}
    </QueryClientProvider>,
  );
}
function row(title: string, chatKind: "bot" | "agent" | undefined) {
  const listed = listedChatRecord({
    chatId: "chat-1",
    title,
    parentChatId: null,
    ownerUserId: "user-1",
    originHostId: "host-A",
    docResident: false,
  });
  // With no stated kind and no parent, a row reads as a bot.
  return chatRowAhead(
    listed,
    chatKind === undefined
      ? { chatKind, parentChatId: "art-1", parentKind: "artifact" }
      : { chatKind },
  );
}
function record(title: string, chatKind: "bot" | "agent" | undefined): void {
  act(() => listChatRecords(handle(), [row(title, chatKind)]));
}
const titleElement = () => screen.getByTestId("mobile-current-tile-title");
function expectPlaceholder(): void {
  const title = titleElement();
  expect(title.getAttribute("data-slot")).toBe("skeleton");
  expect(title.getAttribute("aria-busy")).toBe("true");
  expect(title.textContent).toBe("Loading chat");
  expect(title.closest("button, input")).toBeNull();
  expect(screen.queryByText("Untitled agent")).toBeNull();
}
beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "Person", email: "p@example.test" },
      { userId: "user-1", username: "Person" },
      [],
    );
  session.handle = openStoreForTest({
    epicId: "epic-1",
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle().store.setState({ permissionRole: "editor" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useMobileHeaderStore.setState(useMobileHeaderStore.getInitialState(), true);
  handle().dispose();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});

describe.each(SURFACES)("a phone chat's name on the %s", (surface) => {
  it.each([
    ["Untitled agent", "Tracy"],
    ["Coach", "Coach"],
  ])("draws Tracy's chat saved as %s as %s, unsaved", (name, shown) => {
    show(surface, OWN_TASK, chatTile(name, "bot"));
    expect(titleElement().textContent).toBe(shown);
    expect(savedName()).toBe(name);
  });

  it.each([
    ["an ordinary chat", "epic-1", "bot"],
    ["Tracy's worker", OWN_TASK, "agent"],
    ["another person's assistant", OTHER_TASK, "bot"],
    ["a signed-out viewer", OWN_TASK, "bot"],
  ] as const)("holds a placeholder for %s", (who, epicId, kind) => {
    if (who === "a signed-out viewer") useAuthStore.getState().setSignedOut();
    show(surface, epicId, chatTile("Untitled agent", kind));
    expectPlaceholder();
    expect(savedName()).toBe("Untitled agent");
  });
  const state = (patch: Partial<OpenEpicState>) => () =>
    act(() => handle().store.setState(patch));
  it.each([
    ["an unnamed bot", () => record("", "bot"), "New bot"],
    ["an unnamed worker", () => record("", "agent"), "Untitled worker"],
    ["an unnamed chat", () => record("", undefined), "Untitled agent"],
    ["no row", state({ chatRecordListAuthoritative: true }), "Untitled agent"],
    ["a failed list", state({ chatRecordListFailed: true }), "Untitled agent"],
    ["no host", state({ hostTransportStatus: "closed" }), "Untitled agent"],
  ])("ends the placeholder with %s", (_case, arrive, shown) => {
    show(surface, "epic-1", chatTile("Untitled agent", "agent"));
    expectPlaceholder();
    arrive();
    expect(titleElement().textContent).toBe(shown);
  });

  it("shows a projected title on the bar, never on the fallback", () => {
    show(surface, "epic-1", chatTile("Untitled agent", "agent"));
    expectPlaceholder();
    record("Standup", "bot");
    if (surface === "bar") expect(titleElement().textContent).toBe("Standup");
    else {
      expectPlaceholder();
      expect(screen.queryByText("Standup")).toBeNull();
    }
  });
});

it("never shows another owner's namesake projected title on the fallback", () => {
  show("fallback", "epic-1", chatTile("Untitled agent", "agent"));
  expectPlaceholder();
  act(() =>
    listChatRecords(handle(), [
      listedChatRecord({
        chatId: "chat-1",
        title: "Teammate's secret",
        parentChatId: null,
        ownerUserId: "user-2",
        originHostId: "host-A",
        docResident: false,
      }),
    ]),
  );
  expectPlaceholder();
  expect(screen.queryByText("Teammate's secret")).toBeNull();
});
const holdForRename = () => {
  const release = markRenameInFlight("epic-1", "chat-1");
  record("Standup", "bot");
  return () => act(release);
};
const holdDrawnAhead = () => {
  const ahead = chatsAheadOf([row("Standup", "bot")], true, "user-1");
  if (ahead === null) throw new Error("the row is the viewer's own");
  act(() =>
    handle()
      .store.getState()
      .showChatsAhead(ahead, {
        word: () => "open",
        subscribe: () => () => undefined,
      }),
  );
  return () => record("Standup", "bot");
};
const holdOwnerWithheld = () => {
  installChatOpenExpectation(
    { epicId: "epic-1", chatId: "chat-1", hostId: "host-A" },
    { ownerUserId: "user-1", publicId: null },
    "chat-1",
  );
  record("Standup", "bot");
  return () => {
    cleanup();
    __resetChatOpenExpectationsForTests();
    show("bar", "epic-1", chatTile("Untitled agent", "bot"));
  };
};

describe("the phone saving a chat's resolved title", () => {
  it.each([
    ["a rename in flight", holdForRename, "Standup"],
    ["the chat being drawn ahead", holdDrawnAhead, "Standup"],
    ["its owner being withheld", holdOwnerWithheld, "Untitled agent"],
  ] as const)(
    "waits out %s, then the next cold start reads it",
    (_guard, hold, drawn) => {
      show("bar", "epic-1", chatTile("Untitled agent", "bot"));
      const release = hold();
      expect(titleElement().textContent).toBe(drawn);
      expect(savedName()).toBe("Untitled agent");
      release();
      expect(savedName()).toBe("Standup");
      cleanup();
      handle().store.setState({ chats: { allIds: [], byId: {} } });
      show("fallback", "epic-1", chatTile("Untitled agent", "bot"));
      expect(titleElement().textContent).toBe("Standup");
    },
  );
});

it("holds the placeholder in the phone's header, still opening the tabs", () => {
  const slot = document.body.appendChild(document.createElement("div"));
  useMobileHeaderStore.setState({ frontTabSlot: slot });
  vi.useFakeTimers();
  show("header", "epic-1", chatTile("Untitled agent", "agent"));
  const tab = screen.getByTestId("mobile-front-tab");
  const skeleton = tab.querySelector('[data-slot="skeleton"]');
  expect(skeleton?.getAttribute("aria-busy")).toBe("true");
  expect(skeleton?.textContent).toBe("Loading chat");
  expect(tab.getAttribute("aria-label")).toBe("Loading chat, switch tab");
  expect(document.body.innerHTML).not.toContain("Untitled agent");
  const press = { button: 0, ctrlKey: false, pointerType: "touch" };
  fireEvent.pointerDown(tab, press);
  fireEvent.pointerUp(tab, press);
  fireEvent.click(tab);
  expect(tab.getAttribute("aria-expanded")).toBe("true");
  fireEvent.pointerDown(tab, press);
  act(() => {
    vi.advanceTimersByTime(LONG_PRESS_MS);
  });
  expect(screen.queryByTestId("mobile-front-tab-title-input")).toBeNull();
  record("Standup", "bot");
  expect(tab.textContent).toBe("Standup");
  expect(tab.getAttribute("aria-label")).toBe("Standup, switch tab");
});
