import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import * as shared from "./main-owns-retirement.fixture";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/components/layout-editor/ghost-region", () => ({
  GhostRegionPicture: () => null,
}));
vi.mock("@/components/layout-editor/region-quick-verbs", () => ({
  LayoutRegionContextMenu: () => null,
}));
vi.mock("@/components/layout/header/rate-limit-icon", () => ({
  RateLimitIconButton: () => null,
}));
vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: () => null,
}));
vi.mock("@/components/notifications/notifications-bell", () => ({
  NotificationsBell: () => null,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

const TOKEN = "account-a-token";

async function openAccountWindow(
  host: MockRunnerHost,
  preferences: DesktopStateTestBridge,
  authSession: shared.WindowAuthSession,
) {
  const opened = await shared.openWindow(host, preferences, authSession);
  const { HeaderIdentity } =
    await import("@/components/layout/header/header-actions");
  const { RunnerHostProvider } =
    await import("@/providers/runner-host-provider");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { AuthSessionExpiredToastBridge } =
    await import("@/providers/auth-session-expired-toast-bridge");
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={host}>
        <TooltipProvider>
          <AuthSessionExpiredToastBridge />
          <HeaderIdentity showAppSettings={false} hostsSignOutConfirm={false} />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return { opened, chrome: within(view.container) };
}

describe("account presentation after a failed sign-in", () => {
  shared.setupMainRetirementSuite();

  it.each(["signed-in", "unverified"] as const)(
    "restores the acting window to the sibling's %s presentation before authn recovers",
    async (status) => {
      toastError.mockClear();
      const host = shared.makeHost();
      const file = await shared.bindFile(host, false);
      await host.tokenStore.signIn(
        { token: TOKEN, refreshToken: "account-a-refresh" },
        shared.ACCOUNT_A,
      );
      const verification = Promise.withResolvers<{ kind: "network-error" }>();
      vi.spyOn(host, "validateAuthTokenIdentity").mockImplementation(() =>
        status === "signed-in"
          ? verification.promise
          : Promise.resolve({ kind: "network-error" }),
      );
      vi.spyOn(host.deviceFlow, "start").mockResolvedValue(null);
      if (status === "signed-in") shared.seedProvisional(host, "user-1");

      const session = new DesktopAuthSession();
      session.set({
        ...shared.signedInSnapshot(TOKEN, shared.PROFILE_A),
        status,
      });
      const main = await DesktopStateTestMain.createWithSession(session);
      const bus = shared.createBus(session);
      await shared.seedDistinct(main, "user-1", "saved-a");

      const acting = await openAccountWindow(host, main.bridge, bus.api());
      const sibling = await openAccountWindow(
        host,
        main.openWindow("window-2"),
        bus.api(),
      );
      const pair = {
        host,
        main,
        session,
        bus,
        file,
        first: acting.opened,
        second: sibling.opened,
      };
      shared.pairs.push(pair);
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const role = status === "signed-in" ? "Open user menu" : "Sign in";
        const siblingLabel = sibling.chrome.getByRole("button", {
          name: role,
        }).textContent;
        expect(
          acting.chrome.getByRole("button", { name: role }).textContent,
        ).toBe(siblingLabel);
        expect(shared.windowFace(acting.opened)).toEqual({
          status,
          userId: "user-1",
        });

        await act(async () => {
          await acting.opened.service.signIn();
        });

        expect(shared.windowFace(acting.opened)).toEqual(
          shared.windowFace(sibling.opened),
        );
        expect(
          acting.chrome.getByRole("button", { name: role }).textContent,
        ).toBe(siblingLabel);
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          "Could not start sign-in. Please try again.",
          { id: "auth-session:sign-in-failed", cancel: null },
        );
        expect(await shared.credentialsUser(file.environment)).toBe("user-1");
        expect(await shared.accountPresent(main, "user-1")).toBe(true);

        await act(async () => {
          expect(await acting.opened.service.signOut()).toBe(true);
        });
        expect(
          acting.chrome.getByRole("button", { name: "Sign in" }),
        ).toBeTruthy();
        expect(
          acting.chrome.queryByRole("button", { name: "Open user menu" }),
        ).toBeNull();
      } finally {
        verification.resolve({ kind: "network-error" });
        dispose();
      }
    },
  );
});
