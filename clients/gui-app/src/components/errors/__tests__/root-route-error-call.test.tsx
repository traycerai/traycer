// What a crash screen does to a running voice call, through the real router.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Outlet, RouterProvider } from "@tanstack/react-router";
import { createAppRouter } from "@/router";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const crash = vi.hoisted((): { at: "root" | "page" } => ({ at: "root" }));

vi.mock("@/routes/root-route-components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/routes/root-route-components")>()),
  RootComponent: () => {
    if (crash.at === "root") throw new Error("boom from the root route");
    return <Outlet />;
  },
}));

vi.mock("@/components/settings/settings-layout", () => ({
  SettingsLayout: () => {
    throw new Error("boom from a page");
  },
}));

const end = vi.fn();

beforeEach(() => {
  // React and the route boundary both log the thrown error.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  useVoiceSessionStore.setState({
    phase: "live",
    driver: { start: vi.fn(), startLanding: vi.fn(), end, setMuted: vi.fn() },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  end.mockReset();
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});

describe("a crash screen and a running call", () => {
  it("ends the call when the root route crashes", async () => {
    crash.at = "root";
    const router = createAppRouter("/", null);

    render(<RouterProvider router={router} />);

    expect(await screen.findByTestId("app-error-screen")).toBeTruthy();
    expect(end).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("keeps the call going when a page below the root crashes", async () => {
    crash.at = "page";
    const router = createAppRouter("/settings", null);

    render(<RouterProvider router={router} />);

    expect(await screen.findByTestId("app-error-screen")).toBeTruthy();
    expect(end).not.toHaveBeenCalled();
  });
});
