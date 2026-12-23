import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { browserTabId } from "@/lib/browser-tab-identity";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  registerSweepHarness,
  settle,
  sweepTree,
} from "./settings-cloud-sweep-support";

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const ACCOUNT = "user-me";

function Window(): ReactNode {
  return createElement(
    "div",
    null,
    createElement(SettingsEnvironmentPickPersistLifecycleBridge),
    createElement(EnvironmentSidebarGroupTop, {
      label: "Environment",
      globalScope: usePersonalHostScope(),
      mode: {
        kind: "modal",
        activeSection: "providers",
        onSelect: () => undefined,
      },
      variant: "rail",
    }),
  );
}

registerSweepHarness("phone");
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useAuthStore.getState().setSignedOutUnclassified();
});

describe("Settings' stored pick, served by Traycer cloud", () => {
  it("drops a saved Local pick naming Traycer cloud on restore, and the Environment trigger shows the default configuration", async () => {
    window.localStorage.setItem(
      settingsEnvironmentPickKey(ACCOUNT, browserTabId()),
      JSON.stringify({
        state: {
          pick: {
            kind: "local",
            hostId: POOL_HOST_ID,
            hostName: "Unnamed host",
          },
          host: null,
        },
        version: 1,
      }),
    );
    render(sweepTree(createElement(Window)));

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        signedOutCause: null,
        namedRetirementAccountId: null,
        profile: {
          userId: ACCOUNT,
          userName: ACCOUNT,
          email: "me@example.com",
        },
        contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
      });
    });
    await settle();

    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(trigger.textContent).toContain("Personal");
    expect(trigger.textContent).not.toContain("Unnamed host");
  });
});
