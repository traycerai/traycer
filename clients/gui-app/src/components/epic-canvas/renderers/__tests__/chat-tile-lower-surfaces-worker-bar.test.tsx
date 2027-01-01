import {
  makeRoleChangeRig,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  type RoleChangeRig,
} from "@/components/chat-role-change/__tests__/role-change-rig";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { restingSurfaceProps } from "@/components/chat/composer/__tests__/chat-lower-surfaces-resting-props";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { AGENT_CHAT_NOTICE } from "@/lib/bots-in-tasks/chat-powers";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

/**
 * The bar in a worker's chat, over the task's real store and the real role
 * change gates: what it offers, in what order, and what its Stop does.
 */

vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));

const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const unkinded = roleChangeChat("worker", {
  createdAt: 2,
  parentChatId: "parent",
  parentKind: "chat",
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function handleOf(rig: RoleChangeRig) {
  const handle = getOpenEpicRegistry().peek(rig.epicId);
  if (handle === null) throw new Error("the task is not open");
  return handle;
}

function setRole(rig: RoleChangeRig, role: "owner" | null): void {
  act(() => {
    handleOf(rig).store.setState({
      permissionRole: role,
      confirmedPermissionRole: role,
    });
  });
}

interface BarState {
  readonly turn: "running" | "stopping" | null;
  readonly stopDisabled: boolean;
  readonly onStopTurn: (() => string | null) | null;
  readonly isViewer: boolean;
}

const RESTING: BarState = {
  turn: null,
  stopDisabled: false,
  onStopTurn: () => null,
  isViewer: false,
};

function props(
  rig: RoleChangeRig,
  state: BarState,
): ChatLowerInteractionSurfacesProps {
  const resting = restingSurfaceProps({
    epicId: rig.epicId,
    viewTabId: "view-tab",
    chatId: "worker",
    hostId: ROLE_CHANGE_HOST_ID,
  });
  return {
    ...resting,
    access: {
      ...resting.access,
      messageInput: false,
      isViewer: state.isViewer,
    },
    turn: {
      ...resting.turn,
      activeTurnStatus: state.turn,
      stopDisabled: state.stopDisabled,
      onStopTurn: state.onStopTurn,
    },
  };
}

/** The task open with `chats` listed, and the bar of "worker" drawn. */
async function mountBar(
  chats: readonly ChatRecordSummaryV116[],
  state: BarState,
) {
  const rig = await makeRoleChangeRig(chats);
  rig.host.setSupported(rig.epicId, {
    kind: "supported",
    changes: [
      { from: "agent", to: "thread" },
      { from: "agent", to: "bot" },
    ],
    undo: true,
  });
  renderHook(() => useEpicSyncChatRecords(rig.epicId), {
    wrapper: rig.wrapper,
  });
  await waitFor(() => expect(rig.chatRecord("worker")).toBeDefined());
  setRole(rig, "owner");
  const bar = (next: BarState) => (
    <TooltipProvider delayDuration={0}>
      <TabHostProvider hostId={ROLE_CHANGE_HOST_ID}>
        <ChatLowerInteractionSurfaces {...props(rig, next)} />
      </TabHostProvider>
    </TooltipProvider>
  );
  const view = render(bar(state), { wrapper: rig.wrapper });
  return {
    rig,
    redraw: (next: BarState) => view.rerender(bar(next)),
  };
}

function barElement(): HTMLElement {
  const notice = screen.getByText(AGENT_CHAT_NOTICE).parentElement;
  if (notice === null) throw new Error("no bar");
  return notice;
}

/** The bar's buttons, by name, in the order they stand. */
function buttons(): readonly string[] {
  return within(barElement())
    .queryAllByRole("button")
    .map(
      (button) =>
        button.getAttribute("aria-label") ?? button.textContent.trim(),
    );
}

const offers = (names: readonly string[]): Promise<void> =>
  waitFor(() => expect(buttons()).toEqual(names));

const stop = (): HTMLElement => screen.getByTestId("chat-stop-button");

describe("the bar in a worker's chat", () => {
  it("offers both role changes, then Message and a Stop that stops the turn", async () => {
    const onStopTurn = vi.fn(() => null);
    await mountBar([bot, worker], {
      ...RESTING,
      turn: "running",
      onStopTurn,
    });

    await offers(["Make thread…", "Make bot…", "Message parent", "Stop"]);
    expect(screen.getByRole("button", { name: "Stop" })).toBe(stop());
    expect(stop().hasAttribute("data-stop-turn")).toBe(true);
    await userEvent.setup().click(stop());
    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("draws no Stop for a resting worker", async () => {
    await mountBar([bot, worker], RESTING);

    await offers(["Make thread…", "Make bot…", "Message parent"]);
  });

  it("gives a chat the host calls an agent the same bar before its kind arrives", async () => {
    await mountBar([bot, unkinded], { ...RESTING, turn: "running" });

    await offers(["Message parent", "Stop"]);
    expect(stop().hasAttribute("data-stop-turn")).toBe(true);
  });

  it("holds only an empty second row when there is nothing to press", async () => {
    const { rig } = await mountBar([worker], RESTING);
    setRole(rig, null);

    await waitFor(() => expect(buttons()).toEqual([]));
    const parts = [...barElement().children];
    expect(parts.map((part) => part.tagName)).toEqual(["svg", "SPAN", "DIV"]);
    expect(parts[2].childNodes).toHaveLength(0);
    expect(parts[2].classList.contains("empty:hidden")).toBe(true);
  });

  it("offers no Make thread while the worker has no place to be one", async () => {
    await mountBar(
      [{ ...bot, archived: true, archivedAt: 50 }, worker],
      RESTING,
    );

    await waitFor(() => expect(buttons()).toContain("Make bot…"));
    expect(buttons()).not.toContain("Make thread…");
  });

  it("offers no role change on another person's worker", async () => {
    const { rig } = await mountBar([bot, worker], {
      ...RESTING,
      turn: "running",
      isViewer: true,
    });
    await waitFor(() => expect(buttons()).toContain("Make bot…"));

    act(() => {
      handleOf(rig).store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            worker: { ...chats.byId.worker, ownedByViewer: false },
          },
        },
      }));
    });

    await offers(["Message parent"]);
  });

  it.each([
    {
      when: "the stop is not allowed",
      state: { ...RESTING, turn: "running", stopDisabled: true } as const,
      name: "Stop",
    },
    {
      when: "nothing can carry the stop",
      state: { ...RESTING, turn: "running", onStopTurn: null } as const,
      name: "Stop",
    },
    {
      when: "the turn is stopping",
      state: { ...RESTING, turn: "stopping", stopDisabled: true } as const,
      name: "Stopping",
    },
  ])("keeps Stop drawn and off while $when", async ({ state, name }) => {
    await mountBar([bot, worker], state);

    const button = await screen.findByRole("button", { name });
    expect(button).toBe(stop());
    expect(button).toHaveProperty("disabled", true);
  });

  it.each([
    ["Make thread…", "Make thread"],
    ["Make bot…", "Make bot"],
  ])("%s opens the question for that change", async (entry, confirm) => {
    await mountBar([bot, worker], RESTING);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: entry }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: confirm })).toBeTruthy();
  });

  it("closes an open question for good when the person loses the right to edit", async () => {
    const { rig } = await mountBar([bot, worker], RESTING);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Make bot…" }));
    await screen.findByRole("dialog");

    setRole(rig, null);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    setRole(rig, "owner");

    await waitFor(() => expect(buttons()).toContain("Make bot…"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
