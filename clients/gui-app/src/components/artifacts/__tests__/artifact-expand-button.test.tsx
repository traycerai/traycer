import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const route = vi.hoisted(() => vi.fn());

// Where Return goes is the chat's suite's to show; here it is what gets out
// of the way first.
vi.mock("@/lib/notifications", () => ({ routeNotificationForHost: route }));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-1",
}));

const mobileViewport = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobileViewport.value,
  isMobileViewport: () => mobileViewport.value,
}));

function renderButton(): void {
  render(
    <TooltipProvider>
      <ArtifactExpansion title="Doc" commentsInline>
        <ArtifactExpandButton />
      </ArtifactExpansion>
    </TooltipProvider>,
  );
}

describe("ArtifactExpandButton", () => {
  afterEach(() => {
    cleanup();
    mobileViewport.value = false;
  });

  it("offers Expand in the desktop layout", () => {
    renderButton();
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
  });

  it("offers no Expand in the mobile layout", () => {
    mobileViewport.value = true;
    renderButton();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
  });
});

describe("<ArtifactExpansion /> during a call", () => {
  afterEach(() => {
    cleanup();
    route.mockReset();
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  it("comes down when Return is pressed on it, showing the conversation under it", () => {
    renderButton();
    act(() =>
      useVoiceSessionStore
        .getState()
        .sessionConnecting(
          { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
          "CI bot",
        ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));

    fireEvent.click(screen.getByTestId("header-call-return"));

    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
    expect(screen.queryByTestId("header-call-control")).toBeNull();
    expect(route).toHaveBeenCalledOnce();
  });
});
