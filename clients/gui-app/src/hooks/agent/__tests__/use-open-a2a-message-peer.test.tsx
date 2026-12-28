import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import type { TabActivationIntent } from "@/lib/tab-navigation/intents";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openTileReportingPlacement: vi.fn(() => ({
    target: null,
    placement: { kind: "not-placed" },
  })),
  activateTabIntent:
    vi.fn<
      (
        navigate: unknown,
        intent: TabActivationIntent,
        extra: unknown,
      ) => boolean
    >(),
  navigateToTabIntent:
    vi.fn<(navigate: unknown, intent: unknown, options: unknown) => void>(),
}));

vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({ hostIds: [], resolved: false }),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTileReportingPlacement: mocks.openTileReportingPlacement,
  }),
}));

vi.mock("@/lib/epic-selectors", () => ({
  useMaybeOpenEpicId: () => "epic-current",
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return {
    ...actual,
    activateTabIntent: mocks.activateTabIntent,
    navigateToTabIntent: mocks.navigateToTabIntent,
  };
});

function peer(overrides: Partial<AgentMessagePeer>): AgentMessagePeer {
  return {
    epicId: "epic-current",
    agentId: "agent-1",
    hostId: "host-1",
    title: "Agent One",
    surface: "gui",
    bot: null,
    ...overrides,
  };
}

describe("useOpenA2AMessagePeer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activateTabIntent.mockReturnValue(true);
  });

  it("opens a same-task peer through the current task's tile navigation only", () => {
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(peer({}), "Agent One", null);

    expect(mocks.openTileReportingPlacement).toHaveBeenCalledTimes(1);
    expect(mocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({ target: { epicId: "epic-current" } }),
      "user",
    );
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
  });

  it("activates the OTHER task at the top level with the tile prepared, and does not also open a tile here", () => {
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(
      peer({ epicId: "epic-2", hostId: "host-2", agentId: "agent-2" }),
      "Cross Name",
      null,
    );

    expect(mocks.openTileReportingPlacement).not.toHaveBeenCalled();
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
    const call = mocks.activateTabIntent.mock.calls.at(0);
    if (call === undefined) throw new Error("activateTabIntent was not called");
    const [navigate, intent, extra] = call;
    expect(navigate).toBe(mocks.navigate);
    expect(extra).toBeUndefined();
    expect(intent).toMatchObject({
      kind: "open-epic",
      epicId: "epic-2",
      includeNestedFocus: true,
      preparation: {
        kind: "open-tile",
        gesture: "explicit",
        node: {
          id: "agent-2",
          type: "chat",
          name: "Cross Name",
          hostId: "host-2",
        },
      },
    });
  });
});
