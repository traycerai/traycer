import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useEpicRecordLifecycleMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { SET_CLOUD_CHAT_VISIBILITY_METHOD } from "@/hooks/epic/use-chat-sharing-support";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { renderHook } from "@testing-library/react";
import {
  openChatSession,
  renderChatTree,
  renderChatTreeObservingDrags,
  rootChats,
} from "./chat-tree-test-support";

/**
 * A chat row's Rename, Delete and "Share with task" where the host a write
 * would be sent to cannot take it: shown disabled, nothing sent.
 *
 * The real `ChatTreePanelBody` over a real epic store and the real selection
 * authority store. Only the two mutations' network calls are replaced, so the
 * request each control would send is a spy.
 */

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostClientForHostIdMock(
    importOriginal,
  ),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () => (await import("./chat-tree-host-mocks")).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () => (await import("./chat-tree-host-mocks")).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (await import("./chat-tree-host-mocks")).notificationIndicatorsMock(
      importOriginal,
    ),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).cloudChatQueriesMock(importOriginal),
);

const sends = vi.hoisted(() => ({
  rename: vi.fn(),
  deleteChat: vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-mutations")
    >();
  return {
    ...actual,
    useEpicRenameChat: () => ({ mutateAsync: sends.rename, isPending: false }),
    useEpicDeleteChat: () => ({
      mutateAsync: sends.deleteChat,
      isPending: false,
    }),
  };
});

/** The seeded chats' owner, as `chat-tree-test-support` writes it. */
const OWNER = "host-a";
const STAND_IN = "host-stand-in";
const CHAT = "c0";

/** A stand-in computer that takes owner-gone archive and delete, not rename. */
function giveStandIn(): void {
  recordNegotiatedHostManifest(STAND_IN, {
    "epic.setChatArchived": { major: 1, minor: 1 },
    "epic.deleteChat": { major: 1, minor: 2 },
    "epic.renameChat": { major: 1, minor: 1 },
  });
}

let session: OpenedStoreForTest | null = null;

function openTask(sessionHostId: string): void {
  session = openChatSession(rootChats(2));
  handleHostIds.set(session, sessionHostId);
  renderChatTree(session);
}

beforeEach(() => {
  sends.rename.mockReset();
  sends.rename.mockResolvedValue({});
  sends.deleteChat.mockReset();
  sends.deleteChat.mockResolvedValue({
    deleted: true,
    publicationChatId: null,
  });
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  cleanup();
  if (session !== null) handleHostIds.delete(session);
  session?.dispose();
  session = null;
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  // A bot this file deleted stays recorded as leaving until the task stops
  // listing it, which these fixtures never project.
  useBotLeavingStore.setState(useBotLeavingStore.getInitialState(), true);
});

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

async function openMoreMenu(): Promise<void> {
  await userEvent
    .setup()
    .click(screen.getByTestId(`epic-sidebar-more-${CHAT}`));
}

function openContextMenu(): void {
  fireEvent.contextMenu(screen.getByTestId(`epic-sidebar-item-${CHAT}`), {
    clientX: 40,
    clientY: 12,
  });
}

/** The three controls, in whichever menu is open (`context-` prefix or not). */
async function entries(kind: "more" | "context"): Promise<{
  rename: HTMLElement;
  delete: HTMLElement;
  share: HTMLElement | null;
}> {
  const prefix = kind === "more" ? "epic-sidebar-" : "epic-sidebar-context-";
  const shareId =
    kind === "more"
      ? `epic-sidebar-share-item-${CHAT}`
      : `epic-sidebar-context-share-${CHAT}`;
  return {
    rename: await screen.findByTestId(`${prefix}rename-${CHAT}`),
    delete: await screen.findByTestId(`${prefix}delete-${CHAT}`),
    share: screen.queryByTestId(shareId),
  };
}

describe("a task served by Traycer cloud, the chat's computer offline", () => {
  beforeEach(() => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { [OWNER]: "offline" },
    });
    openTask(POOL_HOST_ID);
  });

  it("shows Rename, Delete and Share with task disabled in the more menu", async () => {
    await openMoreMenu();
    const menu = await entries("more");

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);
    if (menu.share === null) throw new Error("Share with task is not shown");
    expect(isDisabled(menu.share)).toBe(true);
  });

  it("shows Rename, Delete and Share with task disabled in the context menu", async () => {
    openContextMenu();
    const menu = await entries("context");

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);
    if (menu.share === null) throw new Error("Share with task is not shown");
    expect(isDisabled(menu.share)).toBe(true);
  });

  it("opens no editor from the Rename entry or a double-click, and sends no rename", async () => {
    const user = userEvent.setup();
    await openMoreMenu();
    await user.click((await entries("more")).rename);
    fireEvent.doubleClick(screen.getByTestId(`epic-sidebar-item-${CHAT}`));

    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${CHAT}`),
    ).toBeNull();
    expect(sends.rename).not.toHaveBeenCalled();
  });

  it("opens no delete confirmation and sends no delete", async () => {
    await openMoreMenu();
    await userEvent.setup().click((await entries("more")).delete);

    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(sends.deleteChat).not.toHaveBeenCalled();
  });
});

describe("a task served by Traycer cloud, a stand-in computer ready", () => {
  beforeEach(() => {
    giveStandIn();
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { [OWNER]: "offline", [STAND_IN]: "ready" },
    });
    openTask(POOL_HOST_ID);
  });

  it("enables Delete and sends it to the stand-in, which takes owner-gone deletes", async () => {
    const user = userEvent.setup();
    await openMoreMenu();
    const { delete: del } = await entries("more");
    expect(isDisabled(del)).toBe(false);

    await user.click(del);
    await screen.findByText(/Delete .*Title c0/);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(sends.deleteChat).toHaveBeenCalledExactlyOnceWith({
        epicId: "epic-chat-tree",
        chatId: CHAT,
        hostId: OWNER,
      });
    });
    // The call's destination is the lifecycle client's answer for this owner.
    const { result } = renderHook(() =>
      useEpicRecordLifecycleMutationClient("epic.deleteChat"),
    );
    expect(result.current.servingHostId({ hostId: OWNER })).toBe(STAND_IN);
  });

  it("keeps Rename disabled: a rename is never routed to a stand-in", async () => {
    await openMoreMenu();
    const { rename } = await entries("more");

    expect(isDisabled(rename)).toBe(true);
    await userEvent.setup().click(rename);
    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${CHAT}`),
    ).toBeNull();
    expect(sends.rename).not.toHaveBeenCalled();
  });
});

async function renameTo(title: string): Promise<void> {
  const user = userEvent.setup();
  await openMoreMenu();
  const { rename } = await entries("more");
  expect(isDisabled(rename)).toBe(false);

  await user.click(rename);
  const input = await screen.findByTestId(`epic-sidebar-rename-input-${CHAT}`);
  await user.clear(input);
  await user.type(input, `${title}{Enter}`);
}

describe.each([
  ["team computer", "teamComputers"],
  ["cloud sandbox", "sandboxes"],
] as const)(
  "a task served by Traycer cloud, the chat's %s is up and not dialed",
  (_name, field) => {
    beforeEach(() => {
      mountWriteGateFleet({
        servedBy: "cloud",
        computers: {},
        [field]: { [OWNER]: "connecting" },
      });
      openTask(POOL_HOST_ID);
    });

    it("enables Delete", async () => {
      await openMoreMenu();
      expect(isDisabled((await entries("more")).delete)).toBe(false);
    });

    it("enables Rename and sends it to the computer", async () => {
      await renameTo("Renamed");

      await waitFor(() => {
        expect(sends.rename).toHaveBeenCalledExactlyOnceWith({
          epicId: "epic-chat-tree",
          chatId: CHAT,
          title: "Renamed",
          hostId: OWNER,
        });
      });
    });
  },
);

describe("a task served by Traycer cloud, the chat's team computer is dead", () => {
  it("shows Rename and Delete disabled and opens no editor", async () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: {},
      teamComputers: { [OWNER]: "offline" },
    });
    openTask(POOL_HOST_ID);
    await openMoreMenu();
    const menu = await entries("more");
    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);

    await userEvent.setup().click(menu.rename);
    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${CHAT}`),
    ).toBeNull();
    expect(sends.rename).not.toHaveBeenCalled();
  });
});

describe("a task served by a computer, the chat's computer online", () => {
  beforeEach(() => {
    mountWriteGateFleet({
      servedBy: { computer: OWNER },
      computers: { [OWNER]: "ready" },
    });
    openTask(OWNER);
  });

  it("renames through the owner", async () => {
    const user = userEvent.setup();
    await openMoreMenu();
    const { rename } = await entries("more");
    expect(isDisabled(rename)).toBe(false);

    await user.click(rename);
    const input = await screen.findByTestId(
      `epic-sidebar-rename-input-${CHAT}`,
    );
    await user.clear(input);
    await user.type(input, "Renamed{Enter}");

    await waitFor(() => {
      expect(sends.rename).toHaveBeenCalledExactlyOnceWith({
        epicId: "epic-chat-tree",
        chatId: CHAT,
        title: "Renamed",
        hostId: OWNER,
      });
    });
  });

  it("enables Delete and sends it to the owner", async () => {
    const user = userEvent.setup();
    await openMoreMenu();
    const { delete: del } = await entries("more");
    expect(isDisabled(del)).toBe(false);

    await user.click(del);
    await screen.findByText(/Delete .*Title c0/);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(sends.deleteChat).toHaveBeenCalledExactlyOnceWith({
        epicId: "epic-chat-tree",
        chatId: CHAT,
        hostId: OWNER,
      });
    });
  });

  it("offers Share with task only while the computer answers it", async () => {
    await openMoreMenu();
    expect((await entries("more")).share).toBeNull();
    cleanup();

    recordNegotiatedHostManifest(OWNER, {
      [SET_CLOUD_CHAT_VISIBILITY_METHOD]: { major: 1, minor: 1 },
    });
    renderChatTree(openedSession());
    await openMoreMenu();
    expect((await entries("more")).share).not.toBeNull();
  });
});

describe("a task served by a computer, the chat's computer offline", () => {
  beforeEach(() => {
    mountWriteGateFleet({
      servedBy: { computer: STAND_IN },
      computers: { [OWNER]: "offline", [STAND_IN]: "ready" },
    });
    openTask(STAND_IN);
  });

  it("disables Rename and Delete with no stand-in for them, and opens no editor", async () => {
    const user = userEvent.setup();
    await openMoreMenu();
    const menu = await entries("more");
    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);

    await user.click(menu.rename);
    fireEvent.doubleClick(screen.getByTestId(`epic-sidebar-item-${CHAT}`));

    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${CHAT}`),
    ).toBeNull();
    expect(sends.rename).not.toHaveBeenCalled();
  });
});

describe("a task served by a computer, dragging a chat", () => {
  it.each([
    [
      "drags only as a mention while the chat's computer is off",
      "offline",
      true,
    ],
    [
      "drags as a move while the chat's computer is not yet dialed",
      "connecting",
      false,
    ],
  ] as const)("%s", (_name, ownerState, mentionOnly) => {
    mountWriteGateFleet({
      servedBy: { computer: STAND_IN },
      computers: { [OWNER]: ownerState, [STAND_IN]: "ready" },
    });
    session = openChatSession(rootChats(2));
    handleHostIds.set(session, STAND_IN);
    const starts: unknown[] = [];
    renderChatTreeObservingDrags(session, (event) => {
      starts.push(event.active.data.current?.mentionOnly);
    });

    // The row is picked up by the keyboard, which dnd-kit announces. With the
    // chat's computer off its move cannot be sent, so what it can be dropped
    // on is a message box only; while the computer is not yet dialed the move
    // is still on.
    fireEvent.keyDown(screen.getByTestId(`epic-sidebar-item-${CHAT}`), {
      code: "Space",
      key: " ",
    });

    expect(document.body.textContent.includes("Picked up")).toBe(true);
    expect(starts).toEqual([mentionOnly]);
  });
});

describe("a task served by a computer, the chat's computer not yet dialed", () => {
  it("leaves Rename enabled and sends it to the owner", async () => {
    mountWriteGateFleet({
      servedBy: { computer: STAND_IN },
      computers: { [OWNER]: "connecting", [STAND_IN]: "ready" },
    });
    openTask(STAND_IN);
    const user = userEvent.setup();
    await openMoreMenu();
    const { rename } = await entries("more");
    expect(isDisabled(rename)).toBe(false);

    await user.click(rename);
    const input = await screen.findByTestId(
      `epic-sidebar-rename-input-${CHAT}`,
    );
    await user.clear(input);
    await user.type(input, "Renamed{Enter}");

    await waitFor(() => {
      expect(sends.rename).toHaveBeenCalledExactlyOnceWith({
        epicId: "epic-chat-tree",
        chatId: CHAT,
        title: "Renamed",
        hostId: OWNER,
      });
    });
  });
});

function openedSession(): OpenedStoreForTest {
  if (session === null) throw new Error("no open task");
  return session;
}
