import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostUpdateWaitingSessions } from "@/components/host/host-update-waiting-sessions";
import {
  agentSessionFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { EMPTY_FOCUS_MODEL } from "@/lib/home-focus/build-focus-model";
import type { NotificationPayload } from "@/lib/notifications";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  routeNotification:
    vi.fn<
      (
        navigate: unknown,
        payload: NotificationPayload,
        receivedAt: number,
        context: object,
      ) => boolean
    >(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/notifications", () => ({
  routeNotificationForHost: mocks.routeNotification,
}));
vi.mock("@/hooks/home-focus/use-focus-model", () => ({
  useFocusModel: () => EMPTY_FOCUS_MODEL,
}));

const HOST_ID = "host-a";

afterEach(() => {
  cleanup();
  mocks.routeNotification.mockReset();
});

describe("HostUpdateWaitingSessions", () => {
  it("lists the working agents and the terminals, and no idle agent", () => {
    render(
      <HostUpdateWaitingSessions
        hostId={HOST_ID}
        sessions={{
          agents: [
            agentSessionFixture({ name: "Planner", working: true }),
            agentSessionFixture({ sessionId: "chat-2", name: "Reviewer" }),
          ],
          terminals: [terminalSessionFixture({})],
        }}
        disabled={false}
        onNavigate={vi.fn()}
      />,
    );

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["Planner", "build"]);
  });

  it("routes to a listed chat and reports the navigation", () => {
    mocks.routeNotification.mockReturnValue(true);
    const onNavigate = vi.fn();
    render(
      <HostUpdateWaitingSessions
        hostId={HOST_ID}
        sessions={{
          agents: [agentSessionFixture({ working: true })],
          terminals: [],
        }}
        disabled={false}
        onNavigate={onNavigate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Planner" }));

    expect(mocks.routeNotification).toHaveBeenCalledWith(
      mocks.navigate,
      { kind: "chat", epicId: "task-1", chatId: "chat-1" },
      expect.any(Number),
      { originHostId: HOST_ID, effectiveHostId: HOST_ID },
    );
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when the reported agents are all idle", () => {
    const { container } = render(
      <HostUpdateWaitingSessions
        hostId={HOST_ID}
        sessions={{ agents: [agentSessionFixture({})], terminals: [] }}
        disabled={false}
        onNavigate={vi.fn()}
      />,
    );

    expect(container.childElementCount).toBe(0);
  });

  it("shows the running sessions this window knows of when no list was reported", () => {
    render(
      <HostUpdateWaitingSessions
        hostId={HOST_ID}
        sessions={null}
        disabled={false}
        onNavigate={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("region", { name: "Running sessions" }),
    ).toBeDefined();
  });
});
