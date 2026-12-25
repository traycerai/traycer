import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useKeptRunSettings } from "@/hooks/composer/use-kept-run-settings";
import { useAuthStore } from "@/stores/auth/auth-store";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: "work",
};

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  });
}

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", profile: null });
});

describe("the agent a New bot box keeps", () => {
  it("is dropped when another account signs in, and does not come back", () => {
    signIn("alice");
    const box = renderHook<ChatRunSettings | null, ChatRunSettings | null>(
      useKeptRunSettings,
      { initialProps: SETTINGS },
    );
    box.rerender(null);
    expect(box.result.current).toEqual(SETTINGS);

    signIn("bob");
    expect(box.result.current).toBeNull();

    signIn("alice");
    expect(box.result.current).toBeNull();
  });
});
